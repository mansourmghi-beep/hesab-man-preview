import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCashFlow,
  calculateSalesProfit,
  calculateOutstandingBalances,
  buildPeriodReport
} from './reports.js';

test('cash flow counts only cleared real payment events', () => {
  const result = calculateCashFlow({
    events: [
      { id: '1', date: '1405/01/01', type: 'sale_receipt', amount: 1_000, status: 'cleared' },
      { id: '2', date: '1405/01/01', type: 'supplier_payment', amount: 300, status: 'cleared' },
      { id: '3', date: '1405/01/01', type: 'expense_payment', amount: 100, status: 'pending', method: 'cheque' },
      { id: '4', date: '1405/01/01', type: 'staff_payment', amount: 50, status: 'bounced', method: 'cheque' }
    ]
  });
  assert.equal(result.inflows, 1_000);
  assert.equal(result.outflows, 300);
  assert.equal(result.netCashFlow, 700);
  assert.equal(result.pendingCheques, 100);
  assert.equal(result.clearedEventCount, 2);
});

test('expense obligations without payment documents do not appear in cash flow', () => {
  const result = calculateCashFlow({ events: [] });
  assert.equal(result.inflows, 0);
  assert.equal(result.outflows, 0);
  assert.equal(result.netCashFlow, 0);
});

test('pending non-cleared, bounced and cancelled events are excluded', () => {
  const result = calculateCashFlow({
    events: [
      { id: '1', date: '1405/01/01', type: 'supplier_payment', amount: 100, status: 'pending', method: 'cash' },
      { id: '2', date: '1405/01/01', type: 'supplier_payment', amount: 200, status: 'bounced', method: 'cheque' },
      { id: '3', date: '1405/01/01', type: 'supplier_payment', amount: 300, status: 'cancelled', method: 'cash' }
    ]
  });
  assert.equal(result.outflows, 0);
  assert.equal(result.pendingCheques, 0);
});

test('filters cash flow by inclusive Jalali date period', () => {
  const result = calculateCashFlow({
    startDate: '1405/01/02',
    endDate: '1405/01/03',
    events: [
      { id: '1', date: '1405/01/01', type: 'sale_receipt', amount: 100 },
      { id: '2', date: '1405/01/02', type: 'sale_receipt', amount: 200 },
      { id: '3', date: '1405/01/03', type: 'sale_receipt', amount: 300 },
      { id: '4', date: '1405/01/04', type: 'sale_receipt', amount: 400 }
    ]
  });
  assert.equal(result.inflows, 500);
});

test('validates cash flow event identity, type, status and date', () => {
  assert.throws(() => calculateCashFlow({ events: [{}] }), /event_id_required/);
  assert.throws(() => calculateCashFlow({
    events: [{ id: '1', date: '1405/01/01', type: 'unknown', amount: 10 }]
  }), /event_type/);
  assert.throws(() => calculateCashFlow({
    events: [{ id: '1', date: '1405/01/01', type: 'sale_receipt', amount: 10, status: 'unknown' }]
  }), /event_status/);
  assert.throws(() => calculateCashFlow({
    events: [{ id: '1', date: '1405/13/01', type: 'sale_receipt', amount: 10 }]
  }));
});

test('requires both period boundaries and rejects reversed period', () => {
  assert.throws(() => calculateCashFlow({ events: [], startDate: '1405/01/01' }), /both_dates/);
  assert.throws(() => calculateCashFlow({
    events: [], startDate: '1405/02/01', endDate: '1405/01/01'
  }), /invalid_cashflow_period/);
});

test('sales report excludes unsettled invoices from sales and profit', () => {
  const result = calculateSalesProfit({
    sales: [
      { id: 'S1', total: 1_000, costTotal: 600, settled: true },
      { id: 'S2', total: 5_000, costTotal: 3_000, settled: false }
    ]
  });
  assert.equal(result.settledSales, 1_000);
  assert.equal(result.netSales, 1_000);
  assert.equal(result.costOfGoodsSold, 600);
  assert.equal(result.grossProfit, 400);
  assert.equal(result.settledSalesCount, 1);
});

test('sale returns reduce both revenue and historic cost of goods sold', () => {
  const result = calculateSalesProfit({
    sales: [{ id: 'S1', total: 1_000, costTotal: 600, settled: true }],
    saleReturns: [{ originalInvoiceId: 'S1', total: 250, costTotal: 150 }]
  });
  assert.equal(result.netSales, 750);
  assert.equal(result.netCostOfGoodsSold, 450);
  assert.equal(result.grossProfit, 300);
});

test('returns linked to unsettled sales are excluded with those sales', () => {
  const result = calculateSalesProfit({
    sales: [{ id: 'S1', total: 1_000, costTotal: 600, settled: false }],
    saleReturns: [{ originalInvoiceId: 'S1', total: 500, costTotal: 300 }]
  });
  assert.equal(result.settledSales, 0);
  assert.equal(result.salesReturns, 0);
  assert.equal(result.grossProfit, 0);
});

test('cancelled and draft sales and returns are excluded', () => {
  const result = calculateSalesProfit({
    sales: [
      { id: 'S1', total: 1_000, costTotal: 500, settled: true, status: 'cancelled' },
      { id: 'S2', total: 800, costTotal: 400, settled: true }
    ],
    saleReturns: [
      { originalInvoiceId: 'S2', total: 100, costTotal: 50, status: 'cancelled' },
      { originalInvoiceId: 'S2', total: 100, costTotal: 50, status: 'draft' }
    ]
  });
  assert.equal(result.settledSales, 800);
  assert.equal(result.salesReturns, 0);
  assert.equal(result.grossProfit, 400);
});

test('rejects cumulative sale returns above original invoice total', () => {
  assert.throws(() => calculateSalesProfit({
    sales: [{ id: 'S1', total: 1_000, costTotal: 600, settled: true }],
    saleReturns: [{ originalInvoiceId: 'S1', total: 700, costTotal: 100 },
      { originalInvoiceId: 'S1', total: 400, costTotal: 100 }]
  }), /returns_exceed/);
});

test('rejects sale return cost above original cost snapshot', () => {
  assert.throws(() => calculateSalesProfit({
    sales: [{ id: 'S1', total: 1_000, costTotal: 600, settled: true }],
    saleReturns: [{ originalInvoiceId: 'S1', total: 100, costTotal: 601 }]
  }), /cost_exceeds/);
});

test('validates sales report arrays and historic sale cost', () => {
  assert.throws(() => calculateSalesProfit({ sales: {}, saleReturns: [] }), /arrays/);
  assert.throws(() => calculateSalesProfit({
    sales: [{ id: 'S1', total: 100, settled: true }]
  }), /amount_is_required/);
});

test('aggregates supplier, expense and payroll balances without customer accounts', () => {
  const result = calculateOutstandingBalances({
    supplierBalances: [{ payableBalance: 1_000, supplierCredit: 100 }],
    expensePositions: [{ outstanding: 200 }],
    staffPositions: [{ payableBalance: 300, advanceBalance: 50 }]
  });
  assert.equal(result.supplierPayables, 1_000);
  assert.equal(result.supplierCredits, 100);
  assert.equal(result.unpaidExpenses, 200);
  assert.equal(result.payrollPayable, 300);
  assert.equal(result.staffAdvances, 50);
  assert.equal(result.totalBusinessPayables, 1_500);
  assert.equal(result.customerAccountsIncluded, false);
});

test('validates balance report collection inputs and values', () => {
  assert.throws(() => calculateOutstandingBalances({ supplierBalances: {} }), /must_be_array/);
  assert.throws(() => calculateOutstandingBalances({
    expensePositions: [{ outstanding: -1 }]
  }), /not_be_negative/);
});

test('builds a period report with normalized Jalali boundaries', () => {
  const result = buildPeriodReport({
    startDate: '۱۴۰۵/۱/۱',
    endDate: '1405/01/02',
    cashflowEvents: [
      { id: '1', date: '1405/01/01', type: 'sale_receipt', amount: 500 }
    ]
  });
  assert.equal(result.startDate, '1405/01/01');
  assert.equal(result.endDate, '1405/01/02');
  assert.equal(result.cashflow.inflows, 500);
});

test('rejects invalid period report boundaries', () => {
  assert.throws(() => buildPeriodReport({
    startDate: '1405/02/01', endDate: '1405/01/01'
  }), /invalid_report_period/);
});


test('includes sale refunds as outflows and purchase-return receipts as inflows', () => {
  const result = calculateCashFlow({
    events: [
      { id: 'SR', date: '1405/01/01', type: 'sale_refund', amount: 150, status: 'cleared' },
      { id: 'PR', date: '1405/01/01', type: 'purchase_return_receipt', amount: 250, status: 'cleared' }
    ]
  });
  assert.equal(result.inflows, 250);
  assert.equal(result.outflows, 150);
  assert.equal(result.netCashFlow, 100);
});
