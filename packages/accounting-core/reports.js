/**
 * حساب من ۲۱ – گزارش‌ها، گردش نقدینگی و مانده‌ها
 *
 * Pure report projections. These functions never create payments or infer
 * cash movement from an obligation. The caller supplies posted records and
 * the settlement result calculated by the payment core.
 */
import { addToman, parseToman } from './money.js';
import { dateInPeriod, parseJalaliDate } from './dates.js';

const CASHFLOW_TYPES = new Set([
  'sale_receipt', 'other_income',
  'supplier_payment', 'expense_payment', 'staff_payment', 'other_expense'
]);
const PAYMENT_STATES = new Set(['cleared', 'pending', 'bounced', 'cancelled']);
const INFLOW_TYPES = new Set(['sale_receipt', 'other_income']);

function amount(value, field) {
  const result = parseToman(value);
  if (result < 0) throw new RangeError(field + '_must_not_be_negative');
  return result;
}
function requiredId(value, field) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new TypeError(field + '_required');
  }
  return String(value);
}

/**
 * Events are actual financial documents, not invoice/expense obligations:
 * {id,date,type,amount,status,method}
 * Only cleared events affect actual cash flow. Pending cheques are disclosed
 * separately, and bounced/cancelled events are excluded.
 */
export function calculateCashFlow({ events = [], startDate, endDate } = {}) {
  if (!Array.isArray(events)) throw new TypeError('cashflow_events_must_be_array');
  const usePeriod = startDate !== undefined || endDate !== undefined;
  if (usePeriod && (startDate === undefined || endDate === undefined)) {
    throw new TypeError('cashflow_period_requires_both_dates');
  }
  if (usePeriod) {
    parseJalaliDate(startDate);
    parseJalaliDate(endDate);
    if (dateInPeriod(startDate, endDate, startDate) === false) {
      throw new RangeError('invalid_cashflow_period');
    }
    if (dateInPeriod(endDate, startDate, endDate) === false) {
      throw new RangeError('invalid_cashflow_period');
    }
  }

  let inflows = 0;
  let outflows = 0;
  let pendingCheques = 0;
  let clearedEventCount = 0;
  const byType = new Map();

  for (const event of events) {
    if (!event || typeof event !== 'object') throw new TypeError('invalid_cashflow_event');
    requiredId(event.id, 'cashflow_event_id');
    if (!CASHFLOW_TYPES.has(event.type)) throw new TypeError('invalid_cashflow_event_type');
    const date = parseJalaliDate(event.date).iso;
    if (usePeriod && !dateInPeriod(date, startDate, endDate)) continue;
    const status = event.status ?? 'cleared';
    if (!PAYMENT_STATES.has(status)) throw new TypeError('invalid_cashflow_event_status');
    const value = amount(event.amount, 'cashflow_event_amount');
    if (value === 0) throw new RangeError('cashflow_event_amount_must_be_positive');

    if (status === 'pending' && event.method === 'cheque' && !INFLOW_TYPES.has(event.type)) {
      pendingCheques = addToman(pendingCheques, value);
      continue;
    }
    if (status !== 'cleared') continue;

    const direction = INFLOW_TYPES.has(event.type) ? 'inflow' : 'outflow';
    if (direction === 'inflow') inflows = addToman(inflows, value);
    else outflows = addToman(outflows, value);
    clearedEventCount += 1;

    const current = byType.get(event.type) ?? { inflows: 0, outflows: 0, count: 0 };
    if (direction === 'inflow') current.inflows = addToman(current.inflows, value);
    else current.outflows = addToman(current.outflows, value);
    current.count += 1;
    byType.set(event.type, current);
  }

  return Object.freeze({
    inflows,
    outflows,
    netCashFlow: inflows - outflows,
    pendingCheques,
    clearedEventCount,
    byType: Object.freeze([...byType.entries()].map(([type, value]) =>
      Object.freeze({ type, ...value })
    ))
  });
}

/**
 * Main sales/profit report. A sale is included only when settled === true.
 * Each sale carries historic costTotal captured at posting. Returns are linked
 * to the original sale and reduce revenue and cost only for included sales.
 */
export function calculateSalesProfit({ sales = [], saleReturns = [] } = {}) {
  if (!Array.isArray(sales) || !Array.isArray(saleReturns)) {
    throw new TypeError('sales_and_returns_must_be_arrays');
  }
  const included = new Map();
  let settledSales = 0;
  let settledSalesCount = 0;
  let costOfGoodsSold = 0;

  for (const sale of sales) {
    if (!sale || typeof sale !== 'object') throw new TypeError('invalid_sale_invoice');
    if (sale.settled !== true || sale.status === 'cancelled' || sale.status === 'draft') continue;
    const id = requiredId(sale.id, 'sale_invoice_id');
    if (included.has(id)) throw new TypeError('duplicate_sale_invoice_id');
    const total = amount(sale.total, 'sale_total');
    const costTotal = amount(sale.costTotal, 'sale_cost_total');
    included.set(id, { total, costTotal, returnedAmount: 0, returnedCost: 0 });
    settledSales = addToman(settledSales, total);
    costOfGoodsSold = addToman(costOfGoodsSold, costTotal);
    settledSalesCount += 1;
  }

  let salesReturns = 0;
  let returnedCost = 0;
  for (const record of saleReturns) {
    if (!record || typeof record !== 'object') throw new TypeError('invalid_sale_return');
    if (record.status === 'cancelled' || record.status === 'draft') continue;
    const originalId = requiredId(record.originalInvoiceId, 'original_sale_invoice_id');
    // Returns from unsettled sales are excluded with the unsettled sale.
    if (!included.has(originalId)) continue;
    const original = included.get(originalId);
    const value = amount(record.total, 'sale_return_total');
    const cost = amount(record.costTotal, 'sale_return_cost_total');
    original.returnedAmount = addToman(original.returnedAmount, value);
    original.returnedCost = addToman(original.returnedCost, cost);
    if (original.returnedAmount > original.total) {
      throw new RangeError('sale_returns_exceed_original_invoice');
    }
    if (original.returnedCost > original.costTotal) {
      throw new RangeError('sale_return_cost_exceeds_original_cost');
    }
    salesReturns = addToman(salesReturns, value);
    returnedCost = addToman(returnedCost, cost);
  }

  const netSales = settledSales - salesReturns;
  const netCostOfGoodsSold = costOfGoodsSold - returnedCost;
  return Object.freeze({
    settledSales,
    salesReturns,
    netSales,
    costOfGoodsSold,
    returnedCost,
    netCostOfGoodsSold,
    grossProfit: netSales - netCostOfGoodsSold,
    settledSalesCount
  });
}

/**
 * Aggregates open balances. Ordinary retail customers are intentionally not
 * included: their credit remains attached to individual invoices.
 */
export function calculateOutstandingBalances({
  supplierBalances = [],
  expensePositions = [],
  staffPositions = []
} = {}) {
  for (const [name, list] of [
    ['supplier_balances', supplierBalances],
    ['expense_positions', expensePositions],
    ['staff_positions', staffPositions]
  ]) {
    if (!Array.isArray(list)) throw new TypeError(name + '_must_be_array');
  }
  const sumField = (list, field) => list.reduce((sum, item) => {
    if (!item || typeof item !== 'object') throw new TypeError('invalid_balance_record');
    return addToman(sum, amount(item[field] ?? 0, field));
  }, 0);

  const supplierPayables = sumField(supplierBalances, 'payableBalance');
  const supplierCredits = sumField(supplierBalances, 'supplierCredit');
  const unpaidExpenses = sumField(expensePositions, 'outstanding');
  const payrollPayable = sumField(staffPositions, 'payableBalance');
  const staffAdvances = sumField(staffPositions, 'advanceBalance');

  return Object.freeze({
    supplierPayables,
    supplierCredits,
    unpaidExpenses,
    payrollPayable,
    staffAdvances,
    totalBusinessPayables: addToman(supplierPayables, unpaidExpenses, payrollPayable),
    customerAccountsIncluded: false
  });
}

/** Builds a period report without changing the source records. */
export function buildPeriodReport({
  startDate,
  endDate,
  cashflowEvents = []
} = {}) {
  parseJalaliDate(startDate);
  parseJalaliDate(endDate);
  if (dateInPeriod(startDate, endDate, startDate) === false ||
      dateInPeriod(endDate, startDate, endDate) === false) {
    throw new RangeError('invalid_report_period');
  }
  const cashflow = calculateCashFlow({
    events: cashflowEvents,
    startDate,
    endDate
  });
  return Object.freeze({
    startDate: parseJalaliDate(startDate).iso,
    endDate: parseJalaliDate(endDate).iso,
    cashflow
  });
}
