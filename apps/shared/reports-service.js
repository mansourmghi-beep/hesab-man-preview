/**
 * Authenticated read-only report transport shared by mobile and desktop.
 * Dates enter as strict Jalali strings and are converted to Gregorian DATE
 * values for PostgreSQL. Numeric database values are preserved as returned
 * (often decimal strings) to avoid JavaScript precision loss.
 */
import { jalaliToGregorian, compareJalaliDates } from '../../packages/accounting-core/dates.js';
import { getSupabaseClient } from './supabase-client.js';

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
  return callReport('inventory_stock_report', {
    p_store_id: requiredStoreId(context)
  }, options);
}

export async function loadInventoryCategoryReport(context, options = {}) {
  return callReport('inventory_category_report', {
    p_store_id: requiredStoreId(context)
  }, options);
}

export async function loadSalesGrossProfitReport(context, startDate, endDate, options = {}) {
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
