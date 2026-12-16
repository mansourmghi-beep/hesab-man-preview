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
  loadStaffPositionReport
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
