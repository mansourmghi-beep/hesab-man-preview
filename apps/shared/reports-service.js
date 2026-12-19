/**
 * Authenticated read-only report transport shared by mobile and desktop.
 * Dates enter as strict Jalali strings and are converted to Gregorian DATE
 * values for PostgreSQL. Numeric database values are preserved as returned
 * (often decimal strings) to avoid JavaScript precision loss.
 */
import { jalaliToGregorian, gregorianToJalali, compareJalaliDates } from '../../packages/accounting-core/dates.js';
import { getSupabaseClient } from './supabase-client.js';
import { listLocalEntities } from './offline-repository.js';
import { listLocalInvoices } from './invoice-service.js';
import { listProducts } from './product-service.js';
import { calculateSalesProfit, calculateCashFlow } from '../../packages/accounting-core/reports.js';
import { calculateInvoiceDiscount } from '../../packages/accounting-core/discounts.js';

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


export function buildLocalSalesProfitByProductReport({ invoices = [], items = [], products = [], startDate, endDate } = {}) {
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
  const settledSales = inPeriod.filter(invoice => invoice.invoice_kind === 'sale' && invoice.status === 'settled');
  const includedSaleIds = new Set(settledSales.map(invoice => String(invoice.id)));
  const returns = inPeriod.filter(invoice =>
    invoice.invoice_kind === 'sale_return' && includedSaleIds.has(String(invoice.original_invoice_id)) &&
    ['posted', 'partially_paid', 'settled'].includes(invoice.status)
  );
  const productsById = new Map(products.map(product => [String(product.id), product]));
  const aggregate = new Map();
  const getRow = (item) => {
    const id = String(item.product_id);
    const product = productsById.get(id);
    if (!aggregate.has(id)) aggregate.set(id, {
      product_id: id,
      product_name: item.product_name_snapshot || product?.name || 'کالای نامشخص',
      category_name: product?.categoryName || 'بدون دسته‌بندی',
      sales_toman: 0,
      returns_toman: 0,
      cost_of_goods_sold_toman: 0,
      returned_cost_toman: 0,
      quantity_sold: 0,
      quantity_returned: 0,
      missing_cost_lines: 0
    });
    return aggregate.get(id);
  };
  for (const invoice of settledSales) {
    const lines = itemsByInvoice.get(String(invoice.id)) || [];
    if (!lines.length) continue;
    const calculation = calculateInvoiceDiscount({
      items: lines.map(line => ({
        quantity: line.quantity,
        unitPrice: line.unit_price_toman,
        lineDiscount: line.line_discount_toman || 0
      })),
      invoiceDiscount: invoice.discount_toman || 0
    });
    lines.forEach((line, index) => {
      const row = getRow(line);
      const calculated = calculation.lines[index];
      row.sales_toman += calculated.finalAmount;
      row.quantity_sold += Number(line.quantity);
      const cost = line.cost_amount_toman;
      if (cost === null || cost === undefined || !Number.isSafeInteger(Number(cost)) || Number(cost) < 0) {
        row.missing_cost_lines++;
      } else row.cost_of_goods_sold_toman += Number(cost);
    });
  }
  for (const invoice of returns) {
    const lines = itemsByInvoice.get(String(invoice.id)) || [];
    for (const line of lines) {
      const row = getRow(line);
      row.returns_toman += Number(line.line_total_toman || 0);
      row.quantity_returned += Number(line.quantity || 0);
      const cost = line.cost_amount_toman;
      if (cost === null || cost === undefined || !Number.isSafeInteger(Number(cost)) || Number(cost) < 0) {
        row.missing_cost_lines++;
      } else row.returned_cost_toman += Number(cost);
    }
  }
  return Object.freeze([...aggregate.values()].map(row => Object.freeze({
    ...row,
    net_sales_toman: row.sales_toman - row.returns_toman,
    gross_profit_toman: row.missing_cost_lines
      ? null
      : row.sales_toman - row.returns_toman - row.cost_of_goods_sold_toman + row.returned_cost_toman,
    report_source: 'local_device'
  })));
}

export function buildLocalSalesProfitByCategoryReport(productRows = []) {
  const groups = new Map();
  for (const product of productRows) {
    const name = product.category_name || 'بدون دسته‌بندی';
    const current = groups.get(name) || {
      category_name: name, sales_toman: 0, returns_toman: 0,
      net_sales_toman: 0, cost_of_goods_sold_toman: 0,
      returned_cost_toman: 0, gross_profit_toman: 0,
      product_count: 0, missing_cost_lines: 0
    };
    current.sales_toman += product.sales_toman;
    current.returns_toman += product.returns_toman;
    current.net_sales_toman += product.net_sales_toman;
    current.cost_of_goods_sold_toman += product.cost_of_goods_sold_toman;
    current.returned_cost_toman += product.returned_cost_toman;
    current.product_count++;
    current.missing_cost_lines += product.missing_cost_lines;
    if (product.gross_profit_toman === null) current.gross_profit_toman = null;
    else if (current.gross_profit_toman !== null) current.gross_profit_toman += product.gross_profit_toman;
    groups.set(name, current);
  }
  return Object.freeze([...groups.values()].map(row => Object.freeze({
    ...row, report_source: 'local_device'
  })));
}

async function localSalesProfitByProduct(context, startDate, endDate, options = {}) {
  const [invoices, itemRows, products] = await Promise.all([
    listLocalInvoices(context, { db: options.db }),
    listLocalEntities({ storeId: requiredStoreId(context), entityTable: 'invoice_items' }, { db: options.db }),
    localInventoryProducts(context, options)
  ]);
  return buildLocalSalesProfitByProductReport({
    invoices, items: itemRows.map(row => row.payload), products, startDate, endDate
  });
}

async function localInventoryProducts(context, options = {}) {
  return listProducts(context, { db: options.db, includeInactive: false });
}


async function localRows(context, entityTable, options = {}) {
  const rows = await listLocalEntities({
    storeId: requiredStoreId(context),
    entityTable
  }, { db: options.db });
  return rows.map(record => ({
    ...record.payload,
    pendingSync: Boolean(record.pendingSync),
    deleted: Boolean(record.deleted)
  }));
}

function uniqueRowsById(rows) {
  const byId = new Map();
  for (const row of rows) {
    if (row?.id !== undefined && row?.id !== null) byId.set(String(row.id), row);
  }
  return [...byId.values()];
}

function toLocalCashflowEvent(payment) {
  if (!payment || payment.deleted) return null;
  let type = null;
  if (payment.target_type === 'store_expense') type = 'expense_payment';
  else if (payment.target_type === 'staff') type = 'staff_payment';
  else {
    const kinds = {
      receipt: 'sale_receipt',
      debt_collection: 'sale_receipt',
      supplier_payment: 'supplier_payment',
      refund_out: 'sale_refund',
      refund_in: 'purchase_return_receipt',
      expense_payment: 'expense_payment',
      staff_payment: 'staff_payment',
      other_income: 'other_income',
      other_expense: 'other_expense'
    };
    type = kinds[payment.payment_kind] || null;
  }
  const paidAt = payment.paid_at || payment.paidAt;
  const amount = Number(payment.amount_toman);
  if (!type || !payment.id || !paidAt || !Number.isSafeInteger(amount) || amount <= 0) return null;
  const date = String(paidAt).slice(0, 10);
  let jalaliDate;
  try { jalaliDate = gregorianToJalali(date).iso; } catch { return null; }
  const method = payment.method || 'other';
  const status = payment.status && ['cleared', 'pending', 'bounced', 'cancelled'].includes(payment.status)
    ? payment.status
    : (payment.is_cleared === false || method === 'cheque' ? 'pending' : 'cleared');
  return Object.freeze({ id: String(payment.id), date: jalaliDate, type, amount, method, status });
}

/** Pure staff position projection for offline and deterministic testing. */
export function buildLocalStaffPositionReport({ staff = [], transactions = [], payments = [], personalExpenses = [] } = {}) {
  const rows = staff.filter(person => !person.deleted).map(person => {
    const id = String(person.id);
    const entries = transactions.filter(row => !row.deleted && String(row.staff_id) === id);
    let obligations = 0;
    const paymentById = new Map(payments.filter(row => row?.id != null).map(row => [String(row.id), row]));
    let cleared = 0;
    let pending = 0;
    for (const row of entries) {
      const amount = Number(row.amount_toman || 0);
      if (!Number.isSafeInteger(amount) || amount < 0) continue;
      if (row.entry_type === 'deduction') obligations -= amount;
      else if (['salary', 'commission', 'bonus', 'benefit'].includes(row.entry_type)) obligations += amount;
      else if (row.entry_type === 'payment') {
        const payment = paymentById.get(String(row.payment_id || ''));
        if (payment?.is_cleared === true) cleared += amount;
        else if (payment?.is_cleared === false && payment.method === 'cheque') pending += amount;
      }
    }
    // Unsynced independent payments have not yet produced a staff_transactions
    // payment row, so include only their pending outbox commands here.
    const linkedPaymentIds = new Set(entries.filter(row => row.entry_type === 'payment').map(row => String(row.payment_id || '')));
    const queuedStaffPayments = payments.filter(row =>
      !row.deleted && row.pendingSync && row.target_type === 'staff' && String(row.target_id) === id && !linkedPaymentIds.has(String(row.id))
    );
    for (const payment of queuedStaffPayments) {
      const amount = Number(payment.amount_toman || 0);
      if (!Number.isSafeInteger(amount) || amount <= 0) continue;
      if (payment.is_cleared === false && payment.method === 'cheque') pending += amount;
      else if (payment.is_cleared !== false) cleared += amount;
    }
    const personal = personalExpenses.filter(row => !row.deleted && String(row.staff_id) === id)
      .reduce((sum, row) => { const value = Number(row.amount_toman || 0); return Number.isSafeInteger(value) && value > 0 ? sum + value : sum; }, 0);
    return Object.freeze({
      staff_id: id,
      net_obligations_toman: obligations,
      cleared_payments_toman: cleared,
      payable_balance_toman: Math.max(0, obligations - cleared),
      advance_balance_toman: Math.max(0, cleared - obligations),
      pending_cheques_toman: pending,
      personal_expenses_toman: personal,
      report_source: 'local_device'
    });
  });
  return Object.freeze(rows);
}

export function buildLocalCashflowBreakdownReport(events, startDate, endDate) {
  const result = calculateCashFlow({ events, startDate, endDate });
  const byType = new Map(result.byType.map(row => [row.type, {
    type: row.type, inflows_toman: row.inflows, outflows_toman: row.outflows,
    event_count: row.count, pending_cheques_toman: 0
  }]));
  for (const event of events) {
    if (event.status !== 'pending' || event.method !== 'cheque' ||
        ['sale_receipt', 'purchase_return_receipt', 'other_income'].includes(event.type)) continue;
    const row = byType.get(event.type) || {
      type: event.type, inflows_toman: 0, outflows_toman: 0,
      event_count: 0, pending_cheques_toman: 0
    };
    row.pending_cheques_toman += Number(event.amount || 0);
    byType.set(event.type, row);
  }
  return Object.freeze([...byType.values()].map(row => Object.freeze({
    ...row, report_source: 'local_device'
  })));
}

export function buildLocalCashflowPeriodReport(events, startDate, endDate, group = 'day') {
  if (!['day', 'month'].includes(group)) throw new TypeError('cashflow_group_invalid');
  reportPeriod(startDate, endDate);
  const filtered = events.filter(event =>
    compareJalaliDates(event.date, startDate) >= 0 &&
    compareJalaliDates(event.date, endDate) <= 0
  );
  const buckets = new Map();
  for (const event of filtered) {
    const key = group === 'month' ? event.date.slice(0, 7) + '/01' : event.date;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(event);
  }
  return Object.freeze([...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, rows]) => {
    const result = calculateCashFlow({ events: rows });
    return Object.freeze({
      period_start: toGregorianReportDate(key),
      cash_inflow_toman: result.inflows,
      cash_outflow_toman: result.outflows,
      net_cashflow_toman: result.netCashFlow,
      pending_cheques_toman: result.pendingCheques,
      report_source: 'local_device'
    });
  }));
}

async function localCashflowEvents(context, options = {}) {
  const [canonical, invoiceCommands, independentCommands] = await Promise.all([
    localRows(context, 'payments', options),
    localRows(context, 'payment_commands', options),
    localRows(context, 'independent_payment_commands', options)
  ]);
  const pending = [...invoiceCommands, ...independentCommands].filter(row => row.pendingSync);
  const merged = uniqueRowsById([...pending, ...canonical]);
  return Object.freeze(merged.map(toLocalCashflowEvent).filter(Boolean));
}


export function buildLocalExpenseCategoryReport(expenses = [], startDate, endDate) {
  const period = reportPeriod(startDate, endDate);
  const groups = new Map();
  for (const expense of expenses) {
    if (expense.deleted || !withinReportPeriod(expense.incurred_at, period.p_from, period.p_to)) continue;
    const category = expense.category || 'بدون دسته‌بندی';
    const current = groups.get(category) || { category, expense_count: 0, total_expenses_toman: 0 };
    const value = Number(expense.amount_toman);
    if (!Number.isSafeInteger(value) || value < 0) continue;
    current.expense_count++;
    current.total_expenses_toman += value;
    groups.set(category, current);
  }
  return Object.freeze([...groups.values()].map(row => Object.freeze({
    ...row, report_source: 'local_device'
  })));
}

export function buildLocalCashflowExpenseStatusReport(expenses = [], payments = [], startDate, endDate) {
  const period = reportPeriod(startDate, endDate);
  const rows = [];
  for (const expense of expenses) {
    if (expense.deleted || !withinReportPeriod(expense.incurred_at, period.p_from, period.p_to)) continue;
    const amount = Number(expense.amount_toman);
    if (!Number.isSafeInteger(amount) || amount < 0) continue;
    const linked = payments.filter(payment =>
      !payment.deleted && (
        (payment.target_type === 'store_expense' && String(payment.target_id) === String(expense.id)) ||
        (expense.payment_id && String(payment.id) === String(expense.payment_id))
      )
    );
    const cleared = linked.filter(payment => payment.is_cleared !== false)
      .reduce((sum, payment) => sum + Math.max(0, Number(payment.amount_toman || 0)), 0);
    const pending = linked.filter(payment => payment.method === 'cheque' && payment.is_cleared === false)
      .reduce((sum, payment) => sum + Math.max(0, Number(payment.amount_toman || 0)), 0);
    rows.push(Object.freeze({
      expense_id: String(expense.id),
      title: expense.title || '',
      category: expense.category || 'بدون دسته‌بندی',
      amount_toman: amount,
      cleared_payments_toman: cleared,
      pending_cheques_toman: pending,
      outstanding_toman: Math.max(0, amount - cleared),
      status: cleared >= amount ? 'settled' : pending > 0 ? 'pending_cheque' : 'unpaid',
      report_source: 'local_device'
    }));
  }
  return Object.freeze(rows);
}

async function localExpensePayments(context, options = {}) {
  const [canonical, queued] = await Promise.all([
    localRows(context, 'payments', options),
    localRows(context, 'independent_payment_commands', options)
  ]);
  return uniqueRowsById([...queued.filter(row => row.pendingSync), ...canonical]);
}

async function localStaffPosition(context, options = {}) {
  const [staff, transactions, transactionCommands, payments, independentCommands, personalExpenses, personalCommands] = await Promise.all([
    localRows(context, 'staff', options),
    localRows(context, 'staff_transactions', options),
    localRows(context, 'staff_transaction_commands', options),
    localRows(context, 'payments', options),
    localRows(context, 'independent_payment_commands', options),
    localRows(context, 'staff_personal_expenses', options),
    localRows(context, 'staff_personal_expense_commands', options)
  ]);
  return buildLocalStaffPositionReport({
    staff,
    transactions: [...transactions, ...transactionCommands.filter(row => row.pendingSync)],
    payments: [...payments, ...independentCommands.filter(row => row.pendingSync)],
    personalExpenses: [...personalExpenses, ...personalCommands.filter(row => row.pendingSync)]
  });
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
  if (isOffline(options)) return buildLocalCashflowPeriodReport(await localCashflowEvents(context, options), startDate, endDate, group);
  return callReport('cashflow_period_report', { ...argsForPeriod(context, startDate, endDate), p_group: group }, options);
}

export async function loadCashflowBreakdownReport(context, startDate, endDate, options = {}) {
  if (isOffline(options)) return buildLocalCashflowBreakdownReport(await localCashflowEvents(context, options), startDate, endDate);
  return callReport('cashflow_breakdown_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadCashflowExpenseStatusReport(context, startDate, endDate, options = {}) {
  if (isOffline(options)) {
    const [expenses, payments] = await Promise.all([localRows(context, 'store_expenses', options), localExpensePayments(context, options)]);
    return buildLocalCashflowExpenseStatusReport(expenses, payments, startDate, endDate);
  }
  return callReport('cashflow_expense_status_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadExpenseCategoryReport(context, startDate, endDate, options = {}) {
  if (isOffline(options)) return buildLocalExpenseCategoryReport(await localRows(context, 'store_expenses', options), startDate, endDate);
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
  if (isOffline(options)) return localSalesProfitByProduct(context, startDate, endDate, options);
  return callReport('sales_profit_by_product_report', argsForPeriod(context, startDate, endDate), options);
}

export async function loadSalesProfitByCategoryReport(context, startDate, endDate, options = {}) {
  if (isOffline(options)) return buildLocalSalesProfitByCategoryReport(await localSalesProfitByProduct(context, startDate, endDate, options));
  return callReport('sales_profit_by_category_report', argsForPeriod(context, startDate, endDate), options);
}


export async function loadStaffPositionReport(context, options = {}) {
  if (isOffline(options)) {
    if (!['owner', 'admin', 'manager'].includes(context?.role)) throw new Error('payroll_role_requires_manager');
    return localStaffPosition(context, options);
  }
  return callReport('staff_position_report', { p_store_id: requiredStoreId(context) }, options);
}
