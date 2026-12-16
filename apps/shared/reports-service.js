/**
 * Authenticated read-only report transport shared by mobile and desktop.
 * Dates enter as strict Jalali strings and are converted to Gregorian DATE
 * values for PostgreSQL. Numeric database values are preserved as returned
 * (often decimal strings) to avoid JavaScript precision loss.
 */
import { jalaliToGregorian, compareJalaliDates } from '../../packages/accounting-core/dates.js';
import { getSupabaseClient } from './supabase-client.js';
import { listLocalEntities } from './offline-repository.js';
import { listLocalInvoices } from './invoice-service.js';
import { listProducts } from './product-service.js';
import { calculateSalesProfit } from '../../packages/accounting-core/reports.js';

function requiredStoreId(context) {
  const value = String(context?.storeId ?? '').trim();
  if (!value) throw new TypeError('report_context_store_id_required');
  return value;
}

export function toGregorianReportDate(value, field = 'report_date') {
  try {
    return jalaliToGregorian(value).iso;
  } catch (error) {
    throw new TypeError(field + '_invalid', { cause: error });
  }
}

function reportPeriod(startDate, endDate) {
  const from = toGregorianReportDate(startDate, 'report_start_date');
  const to = toGregorianReportDate(endDate, 'report_end_date');
  if (compareJalaliDates(startDate, endDate) > 0) {
    throw new RangeError('report_start_after_end');
  }
  return { p_from: from, p_to: to };
}


function isOffline(options = {}) {
  return options.offline === true || globalThis.navigator?.onLine === false;
}

function withinReportPeriod(issuedAt, from, to) {
  const date = String(issuedAt || '').slice(0, 10);
  return Boolean(date && date >= from && date <= to);
}

/** Pure projection used by the offline report path and its tests. */
export function buildLocalSalesGrossProfitReport({ invoices = [], items = [], startDate, endDate } = {}) {
  const period = reportPeriod(startDate, endDate);
  const inPeriod = invoices.filter(invoice =>
    !invoice.deleted && withinReportPeriod(invoice.issued_at, period.p_from, period.p_to)
  );
  const itemsByInvoice = new Map();
  for (const item of items) {
    const key = String(item.invoice_id || '');
    if (!itemsByInvoice.has(key)) itemsByInvoice.set(key, []);
    itemsByInvoice.get(key).push(item);
  }
  const saleRows = inPeriod.filter(invoice =>
    invoice.invoice_kind === 'sale' && invoice.status === 'settled'
  );
  const returnRows = inPeriod.filter(invoice =>
    invoice.invoice_kind === 'sale_return' && Boolean(invoice.original_invoice_id) &&
    ['posted', 'partially_paid', 'settled'].includes(invoice.status)
  );
  let missingCostLines = 0;
  const sales = saleRows.map(invoice => {
    const lines = itemsByInvoice.get(String(invoice.id)) || [];
    const costTotal = lines.reduce((sum, line) => {
      const rawCost = line.cost_amount_toman;
      const cost = Number(rawCost);
      if (rawCost === null || rawCost === undefined || !Number.isSafeInteger(cost) || cost < 0) {
        missingCostLines++;
        return sum;
      }
      return sum + cost;
    }, 0);
    return { id: invoice.id, total: invoice.total_toman, costTotal, status: invoice.status, settled: true };
  });
  const saleReturns = returnRows.map(invoice => {
    const lines = itemsByInvoice.get(String(invoice.id)) || [];
    if (!lines.length) missingCostLines++;
    const costTotal = lines.reduce((sum, line) => {
      const rawCost = line.cost_amount_toman;
      const cost = Number(rawCost);
      if (rawCost === null || rawCost === undefined || !Number.isSafeInteger(cost) || cost < 0) {
        missingCostLines++;
        return sum;
      }
      return sum + cost;
    }, 0);
    return {
      id: invoice.id,
      originalInvoiceId: invoice.original_invoice_id,
      total: invoice.total_toman,
      costTotal,
      status: invoice.status
    };
  });
  const report = calculateSalesProfit({ sales, saleReturns });
  return Object.freeze([Object.freeze({
    sales_total_toman: report.settledSales,
    sales_returns_total_toman: report.salesReturns,
    net_sales_toman: report.netSales,
    gross_profit_toman: missingCostLines ? null : report.grossProfit,
    missing_cost_sale_lines: missingCostLines,
    offline: true,
    report_source: 'local_device'
  })]);
}

export function buildLocalInventoryStockReport(products = []) {
  return Object.freeze(products.map(product => Object.freeze({
    product_id: product.id,
    product_name: product.name,
    sku: product.sku || null,
    barcode: product.barcode || null,
    category_name: product.categoryName || null,
    quantity: product.stock,
    inventory_value_toman: product.inventoryValue,
    average_cost_toman: product.averageCost,
    pending_sync: Boolean(product.pendingSync),
    report_source: 'local_device'
  })));
}

export function buildLocalInventoryCategoryReport(products = []) {
  const groups = new Map();
  for (const product of products) {
    const name = product.categoryName || 'بدون دسته‌بندی';
    const current = groups.get(name) || { category_name: name, product_count: 0, quantity: 0, inventory_value_toman: 0 };
    current.product_count += 1;
    current.quantity += Number(product.stock || 0);
    current.inventory_value_toman += Number(product.inventoryValue || 0);
    groups.set(name, current);
  }
  return Object.freeze([...groups.values()].map(row => Object.freeze({
    ...row, report_source: 'local_device'
  })));
}

async function localSalesGrossProfitReport(context, startDate, endDate, options = {}) {
  const storeId = requiredStoreId(context);
  const [invoices, itemRows] = await Promise.all([
    listLocalInvoices(context, { db: options.db }),
    listLocalEntities({ storeId, entityTable: 'invoice_items' }, { db: options.db })
  ]);
  return buildLocalSalesGrossProfitReport({
    invoices,
    items: itemRows.map(row => row.payload),
    startDate,
    endDate
  });
}

async function localInventoryProducts(context, options = {}) {
  return listProducts(context, { db: options.db, includeInactive: false });
}

async function callReport(rpcName, args, { supabase } = {}) {
  const client = supabase || await getSupabaseClient();
  if (!client || typeof client.rpc !== 'function') throw new Error('authenticated_supabase_client_required');
  const { data, error } = await client.rpc(rpcName, args);
  if (error) {
    const wrapped = new Error('report_rpc_failed:' + rpcName);
    wrapped.cause = error;
    wrapped.code = error.code || null;
    throw wrapped;
  }
  if (data == null) return [];
  if (!Array.isArray(data)) throw new TypeError('report_rpc_expected_rows:' + rpcName);
  return Object.freeze(data.map(row => Object.freeze({ ...row })));
}

function argsForPeriod(context, startDate, endDate) {
  return {
    p_store_id: requiredStoreId(context),
    ...reportPeriod(startDate, endDate)
  };
}

export async function loadCashflowPeriodReport(context, startDate, endDate, group = 'day', options = {}) {
  if (!['day', 'month'].includes(group)) throw new TypeError('cashflow_group_invalid');
  return callReport('cashflow_period_report', {
    ...argsForPeriod(context, startDate, endDate),
    p_group: group
  }, options);
}

export async function loadCashflowBreakdownReport(context, startDate, endDate, options = {}) {
  return callReport('cashflow_breakdown_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadCashflowExpenseStatusReport(context, startDate, endDate, options = {}) {
  return callReport('cashflow_expense_status_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadExpenseCategoryReport(context, startDate, endDate, options = {}) {
  return callReport('expense_category_period_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadInventoryStockReport(context, options = {}) {
  if (isOffline(options)) return buildLocalInventoryStockReport(await localInventoryProducts(context, options));
  return callReport('inventory_stock_report', { p_store_id: requiredStoreId(context) }, options);
}

export async function loadInventoryCategoryReport(context, options = {}) {
  if (isOffline(options)) return buildLocalInventoryCategoryReport(await localInventoryProducts(context, options));
  return callReport('inventory_category_report', { p_store_id: requiredStoreId(context) }, options);
}

export async function loadSalesGrossProfitReport(context, startDate, endDate, options = {}) {
  if (isOffline(options)) return localSalesGrossProfitReport(context, startDate, endDate, options);
  return callReport('sales_gross_profit_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadSalesProfitByProductReport(context, startDate, endDate, options = {}) {
  return callReport('sales_profit_by_product_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadSalesProfitByCategoryReport(context, startDate, endDate, options = {}) {
  return callReport('sales_profit_by_category_report', argsForPeriod(context, startDate, endDate), options);
}


export async function loadStaffPositionReport(context, options = {}) {
  return callReport('staff_position_report', {
    p_store_id: requiredStoreId(context)
  }, options);
}
