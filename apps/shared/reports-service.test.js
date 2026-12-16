import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toGregorianReportDate,
  loadCashflowPeriodReport,
  loadCashflowBreakdownReport,
  loadCashflowExpenseStatusReport,
  loadExpenseCategoryReport,
  loadInventoryStockReport,
  loadInventoryCategoryReport,
  loadSalesGrossProfitReport,
  loadSalesProfitByProductReport,
  loadSalesProfitByCategoryReport,
  loadStaffPositionReport,
  buildLocalSalesGrossProfitReport,
  buildLocalInventoryStockReport,
  buildLocalInventoryCategoryReport,
  buildLocalStaffPositionReport,
  buildLocalCashflowBreakdownReport,
  buildLocalCashflowPeriodReport,
  buildLocalExpenseCategoryReport,
  buildLocalCashflowExpenseStatusReport,
  buildLocalSalesProfitByProductReport,
  buildLocalSalesProfitByCategoryReport
} from './reports-service.js';

const context = { storeId: 'a2b3c4d5-1111-4222-8333-123456789abc' };
const from = '1405/01/01';
const to = '1405/01/31';

function fakeSupabase(data = []) {
  const calls = [];
  return {
    calls,
    async rpc(name, args) {
      calls.push({ name, args });
      return { data, error: null };
    }
  };
}

test('converts strict Jalali report dates to Gregorian database dates', () => {
  assert.equal(toGregorianReportDate('۱۴۰۵/۰۱/۰۱'), '2026-03-21');
  assert.throws(() => toGregorianReportDate('1405/12/30'), /report_date_invalid/);
  assert.throws(() => toGregorianReportDate('bad'), /report_date_invalid/);
});

test('cashflow period report passes store, converted dates and grouping', async () => {
  const supabase = fakeSupabase([{ period_start: '2026-03-21', cash_inflow_toman: '1000' }]);
  const rows = await loadCashflowPeriodReport(context, from, to, 'month', { supabase });
  assert.equal(supabase.calls[0].name, 'cashflow_period_report');
  assert.deepEqual(supabase.calls[0].args, {
    p_store_id: context.storeId, p_from: '2026-03-21', p_to: '2026-04-20', p_group: 'month'
  });
  assert.equal(rows[0].cash_inflow_toman, '1000');
  assert.ok(Object.isFrozen(rows));
  assert.ok(Object.isFrozen(rows[0]));
});

test('rejects invalid grouping, missing store and reversed date range before RPC', async () => {
  const supabase = fakeSupabase();
  await assert.rejects(() => loadCashflowPeriodReport(context, from, to, 'year', { supabase }), /cashflow_group_invalid/);
  await assert.rejects(() => loadCashflowBreakdownReport({}, from, to, { supabase }), /report_context_store_id_required/);
  await assert.rejects(() => loadSalesGrossProfitReport(context, to, from, { supabase }), /report_start_after_end/);
  assert.equal(supabase.calls.length, 0);
});

test('routes all cashflow and expense reports to their matching read-only RPCs', async () => {
  const supabase = fakeSupabase([]);
  await loadCashflowBreakdownReport(context, from, to, { supabase });
  await loadCashflowExpenseStatusReport(context, from, to, { supabase });
  await loadExpenseCategoryReport(context, from, to, { supabase });
  assert.deepEqual(supabase.calls.map(call => call.name), [
    'cashflow_breakdown_report', 'cashflow_expense_status_report', 'expense_category_period_report'
  ]);
});

test('routes inventory reports without inventing a date range', async () => {
  const supabase = fakeSupabase([]);
  await loadInventoryStockReport(context, { supabase });
  await loadInventoryCategoryReport(context, { supabase });
  assert.deepEqual(supabase.calls.map(call => call.name), [
    'inventory_stock_report', 'inventory_category_report'
  ]);
  assert.deepEqual(supabase.calls[0].args, { p_store_id: context.storeId });
});

test('routes sales profit reports through settled-sales RPC projections', async () => {
  const supabase = fakeSupabase([]);
  await loadSalesGrossProfitReport(context, from, to, { supabase });
  await loadSalesProfitByProductReport(context, from, to, { supabase });
  await loadSalesProfitByCategoryReport(context, from, to, { supabase });
  assert.deepEqual(supabase.calls.map(call => call.name), [
    'sales_gross_profit_report', 'sales_profit_by_product_report', 'sales_profit_by_category_report'
  ]);
  assert.equal(supabase.calls[0].args.p_from, '2026-03-21');
});

test('propagates RPC errors without hiding the server error code', async () => {
  const supabase = { async rpc() { return { data: null, error: { code: '42501', message: 'denied' } }; } };
  await assert.rejects(
    () => loadInventoryStockReport(context, { supabase }),
    error => error.message === 'report_rpc_failed:inventory_stock_report' && error.code === '42501'
  );
});

test('rejects malformed RPC payloads rather than silently accepting them', async () => {
  const supabase = { async rpc() { return { data: { unexpected: true }, error: null }; } };
  await assert.rejects(() => loadInventoryStockReport(context, { supabase }), /report_rpc_expected_rows/);
});


test('loads staff payroll report through its manager-protected RPC', async () => {
  const supabase = fakeSupabase([{ staff_id: 'EMP-1', payable_balance_toman: '1000' }]);
  const rows = await loadStaffPositionReport(context, { supabase });
  assert.equal(supabase.calls[0].name, 'staff_position_report');
  assert.deepEqual(supabase.calls[0].args, { p_store_id: context.storeId });
  assert.equal(rows[0].payable_balance_toman, '1000');
});


test('builds an offline sales profit report from settled local invoices only', () => {
  const invoices = [
    { id: 'S1', invoice_kind: 'sale', status: 'settled', issued_at: '2026-03-25T10:00:00Z', total_toman: 2000 },
    { id: 'S2', invoice_kind: 'sale', status: 'draft', issued_at: '2026-03-26T10:00:00Z', total_toman: 9000 },
    { id: 'R1', invoice_kind: 'sale_return', status: 'posted', issued_at: '2026-03-27T10:00:00Z', original_invoice_id: 'S1', total_toman: 500 }
  ];
  const items = [
    { invoice_id: 'S1', cost_amount_toman: 1200 },
    { invoice_id: 'R1', cost_amount_toman: 300 }
  ];
  const rows = buildLocalSalesGrossProfitReport({ invoices, items, startDate: from, endDate: to });
  assert.equal(rows[0].sales_total_toman, 2000);
  assert.equal(rows[0].sales_returns_total_toman, 500);
  assert.equal(rows[0].net_sales_toman, 1500);
  assert.equal(rows[0].gross_profit_toman, 600);
  assert.equal(rows[0].offline, true);
  assert.equal(rows[0].report_source, 'local_device');
});

test('does not present local gross profit when a settled sale has missing cost snapshots', () => {
  const rows = buildLocalSalesGrossProfitReport({
    invoices: [{ id: 'S1', invoice_kind: 'sale', status: 'settled', issued_at: '2026-03-25T10:00:00Z', total_toman: 2000 }],
    items: [{ invoice_id: 'S1', cost_amount_toman: null }],
    startDate: from,
    endDate: to
  });
  assert.equal(rows[0].missing_cost_sale_lines, 1);
  assert.equal(rows[0].gross_profit_toman, null);
});

test('builds local inventory and category report projections', () => {
  const products = [
    { id: 'P1', name: 'کالا ۱', sku: 'A', stock: 3, inventoryValue: 600, averageCost: 200, categoryName: 'دسته الف' },
    { id: 'P2', name: 'کالا ۲', stock: 2, inventoryValue: 500, averageCost: 250, categoryName: 'دسته الف' },
    { id: 'P3', name: 'کالا ۳', stock: 1, inventoryValue: 100, averageCost: 100, categoryName: null }
  ];
  const stock = buildLocalInventoryStockReport(products);
  assert.equal(stock.length, 3);
  assert.equal(stock[0].quantity, 3);
  const categories = buildLocalInventoryCategoryReport(products);
  assert.equal(categories.length, 2);
  assert.equal(categories.find(row => row.category_name === 'دسته الف').product_count, 2);
  assert.equal(categories.find(row => row.category_name === 'دسته الف').inventory_value_toman, 1100);
});


test('builds offline staff positions from obligations, cleared payments and pending cheques', () => {
  const rows = buildLocalStaffPositionReport({
    staff: [{ id: 'EMP-1', name: 'کارمند' }],
    transactions: [
      { staff_id: 'EMP-1', entry_type: 'salary', amount_toman: 10000 },
      { staff_id: 'EMP-1', entry_type: 'commission', amount_toman: 2000 },
      { staff_id: 'EMP-1', entry_type: 'deduction', amount_toman: 1000 },
      { staff_id: 'EMP-1', entry_type: 'payment', payment_id: 'PAY-1', amount_toman: 5000 },
      { staff_id: 'EMP-1', entry_type: 'payment', payment_id: 'PAY-2', amount_toman: 2000 }
    ],
    payments: [
      { id: 'PAY-1', amount_toman: 5000, method: 'cash', is_cleared: true },
      { id: 'PAY-2', amount_toman: 2000, method: 'cheque', is_cleared: false }
    ],
    personalExpenses: [{ staff_id: 'EMP-1', amount_toman: 700 }]
  });
  assert.equal(rows[0].net_obligations_toman, 11000);
  assert.equal(rows[0].cleared_payments_toman, 5000);
  assert.equal(rows[0].payable_balance_toman, 6000);
  assert.equal(rows[0].pending_cheques_toman, 2000);
  assert.equal(rows[0].personal_expenses_toman, 700);
});

test('builds offline cashflow breakdown and period rows from cleared local events', () => {
  const events = [
    { id: 'P1', date: '1405/01/02', type: 'sale_receipt', amount: 5000, method: 'cash', status: 'cleared' },
    { id: 'P2', date: '1405/01/02', type: 'supplier_payment', amount: 1500, method: 'cheque', status: 'pending' },
    { id: 'P3', date: '1405/01/03', type: 'expense_payment', amount: 1000, method: 'card', status: 'cleared' }
  ];
  const breakdown = buildLocalCashflowBreakdownReport(events, from, to);
  assert.equal(breakdown.find(row => row.type === 'sale_receipt').inflows_toman, 5000);
  assert.equal(breakdown.find(row => row.type === 'supplier_payment').outflows_toman, 0);
  assert.equal(breakdown.find(row => row.type === 'supplier_payment').pending_cheques_toman, 1500);
  const daily = buildLocalCashflowPeriodReport(events, from, to, 'day');
  assert.equal(daily.length, 2);
  assert.equal(daily[0].cash_inflow_toman, 5000);
  assert.equal(daily[0].pending_cheques_toman, 1500);
  assert.equal(daily[1].cash_outflow_toman, 1000);
  const monthly = buildLocalCashflowPeriodReport(events, from, to, 'month');
  assert.equal(monthly.length, 1);
  assert.equal(monthly[0].cash_inflow_toman, 5000);
});


test('builds offline expense category totals from local expense obligations', () => {
  const rows = buildLocalExpenseCategoryReport([
    { id: 'E1', category: 'اجاره', amount_toman: 10000, incurred_at: '2026-03-22T10:00:00Z' },
    { id: 'E2', category: 'اجاره', amount_toman: 2000, incurred_at: '2026-03-23T10:00:00Z' },
    { id: 'E3', category: 'خرید', amount_toman: 500, incurred_at: '2026-03-24T10:00:00Z', deleted: true }
  ], from, to);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].expense_count, 2);
  assert.equal(rows[0].total_expenses_toman, 12000);
});

test('builds offline expense status without treating pending cheques as paid', () => {
  const rows = buildLocalCashflowExpenseStatusReport([
    { id: 'E1', title: 'اجاره', amount_toman: 10000, incurred_at: '2026-03-22T10:00:00Z' }
  ], [
    { id: 'P1', target_type: 'store_expense', target_id: 'E1', amount_toman: 10000, method: 'cheque', is_cleared: false }
  ], from, to);
  assert.equal(rows[0].cleared_payments_toman, 0);
  assert.equal(rows[0].pending_cheques_toman, 10000);
  assert.equal(rows[0].outstanding_toman, 10000);
  assert.equal(rows[0].status, 'pending_cheque');
});


test('builds offline sales profit by product with invoice discount allocation and linked returns', () => {
  const invoices = [
    { id: 'S1', invoice_kind: 'sale', status: 'settled', issued_at: '2026-03-25T10:00:00Z', total_toman: 1800, discount_toman: 200 },
    { id: 'S2', invoice_kind: 'sale', status: 'draft', issued_at: '2026-03-25T10:00:00Z', total_toman: 9000, discount_toman: 0 },
    { id: 'R1', invoice_kind: 'sale_return', status: 'posted', issued_at: '2026-03-27T10:00:00Z', original_invoice_id: 'S1', total_toman: 450, discount_toman: 0 }
  ];
  const items = [
    { invoice_id: 'S1', product_id: 'P1', product_name_snapshot: 'کالای ۱', quantity: 1, unit_price_toman: 1000, line_discount_toman: 0, cost_amount_toman: 500 },
    { invoice_id: 'S1', product_id: 'P2', product_name_snapshot: 'کالای ۲', quantity: 1, unit_price_toman: 1000, line_discount_toman: 0, cost_amount_toman: 600 },
    { invoice_id: 'R1', product_id: 'P1', product_name_snapshot: 'کالای ۱', quantity: 0.5, line_total_toman: 450, cost_amount_toman: 250 }
  ];
  const products = [
    { id: 'P1', name: 'کالای ۱', categoryName: 'دسته الف' },
    { id: 'P2', name: 'کالای ۲', categoryName: 'دسته ب' }
  ];
  const rows = buildLocalSalesProfitByProductReport({ invoices, items, products, startDate: from, endDate: to });
  const first = rows.find(row => row.product_id === 'P1');
  const second = rows.find(row => row.product_id === 'P2');
  assert.equal(first.sales_toman, 900);
  assert.equal(first.returns_toman, 450);
  assert.equal(first.gross_profit_toman, 200);
  assert.equal(second.sales_toman, 900);
  assert.equal(second.gross_profit_toman, 300);
  const categories = buildLocalSalesProfitByCategoryReport(rows);
  assert.equal(categories.length, 2);
  assert.equal(categories.reduce((sum, row) => sum + row.gross_profit_toman, 0), 500);
});

test('withholds offline product profit when any historical cost snapshot is missing', () => {
  const rows = buildLocalSalesProfitByProductReport({
    invoices: [{ id: 'S1', invoice_kind: 'sale', status: 'settled', issued_at: '2026-03-25T10:00:00Z', total_toman: 1000, discount_toman: 0 }],
    items: [{ invoice_id: 'S1', product_id: 'P1', product_name_snapshot: 'کالا', quantity: 1, unit_price_toman: 1000, line_discount_toman: 0, cost_amount_toman: null }],
    startDate: from,
    endDate: to
  });
  assert.equal(rows[0].gross_profit_toman, null);
  assert.equal(rows[0].missing_cost_lines, 1);
});
