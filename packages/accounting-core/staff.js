/**
 * حساب من ۲۱ – تعهد حقوق و پرداخت کارکنان
 *
 * Payroll earnings/deductions are obligations, not cash movements.
 * Actual staff payments are separate events; only cleared payments reduce
 * the payable amount. Excess cleared payments are shown as staff advances.
 * Staff personal expenses are informational and intentionally excluded from
 * payroll, store expenses, and store cash flow.
 */
import { addToman, parseToman } from './money.js';

const EARNING_TYPES = new Set(['salary', 'commission', 'bonus', 'benefit']);
const PAYMENT_STATES = new Set(['cleared', 'pending', 'bounced', 'cancelled']);

function nonNegative(value, field) {
  const amount = parseToman(value);
  if (amount < 0) throw new RangeError(field + '_must_not_be_negative');
  return amount;
}
function requiredId(value, field) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new TypeError(field + '_required');
  }
  return String(value);
}

/**
 * Input:
 * {
 *  staffId,
 *  transactions: [{id,staffId,type:'salary'|'commission'|'bonus'|'benefit'|'deduction',amount,status?}],
 *  payments: [{id,staffId,amount,status,method}],
 *  personalExpenses?: [{id,staffId,amount,description}]
 * }
 *
 * Draft/cancelled payroll transactions are ignored. Personal expenses are
 * returned as an informational count/amount only and never alter the ledger.
 */
export function calculateStaffPosition({
  staffId,
  transactions = [],
  payments = [],
  personalExpenses = []
} = {}) {
  const id = requiredId(staffId, 'staff_id');
  for (const [name, list] of [
    ['staff_transactions', transactions],
    ['staff_payments', payments],
    ['staff_personal_expenses', personalExpenses]
  ]) {
    if (!Array.isArray(list)) throw new TypeError(name + '_must_be_array');
  }

  let grossEarnings = 0;
  let deductions = 0;
  for (const transaction of transactions) {
    if (!transaction || typeof transaction !== 'object') throw new TypeError('invalid_staff_transaction');
    if (String(transaction.staffId) !== id ||
        transaction.status === 'cancelled' || transaction.status === 'draft') continue;
    const value = nonNegative(transaction.amount, 'staff_transaction_amount');
    if (value === 0) throw new RangeError('staff_transaction_amount_must_be_positive');
    if (EARNING_TYPES.has(transaction.type)) {
      grossEarnings = addToman(grossEarnings, value);
    } else if (transaction.type === 'deduction') {
      deductions = addToman(deductions, value);
    } else {
      throw new TypeError('invalid_staff_transaction_type');
    }
  }

  if (deductions > grossEarnings) throw new RangeError('staff_deductions_exceed_earnings');
  const netPayable = grossEarnings - deductions;

  let clearedPayments = 0;
  let pendingPayments = 0;
  for (const payment of payments) {
    if (!payment || typeof payment !== 'object') throw new TypeError('invalid_staff_payment');
    if (String(payment.staffId) !== id) continue;
    const status = payment.status ?? 'cleared';
    if (!PAYMENT_STATES.has(status)) throw new TypeError('invalid_staff_payment_status');
    const value = nonNegative(payment.amount, 'staff_payment_amount');
    if (value === 0) throw new RangeError('staff_payment_amount_must_be_positive');
    if (status === 'cleared') clearedPayments = addToman(clearedPayments, value);
    if (status === 'pending') pendingPayments = addToman(pendingPayments, value);
  }

  let personalExpenseTotal = 0;
  let personalExpenseCount = 0;
  for (const expense of personalExpenses) {
    if (!expense || typeof expense !== 'object') throw new TypeError('invalid_staff_personal_expense');
    if (String(expense.staffId) !== id || expense.status === 'cancelled' || expense.status === 'draft') continue;
    personalExpenseTotal = addToman(
      personalExpenseTotal,
      nonNegative(expense.amount, 'staff_personal_expense_amount')
    );
    personalExpenseCount += 1;
  }

  const balance = netPayable - clearedPayments;
  return Object.freeze({
    staffId: id,
    grossEarnings,
    deductions,
    netPayable,
    clearedPayments,
    pendingPayments,
    payableBalance: Math.max(balance, 0),
    advanceBalance: Math.max(-balance, 0),
    status: balance > 0 ? 'payable' : balance < 0 ? 'advance' : 'settled',
    personalExpenseCount,
    personalExpenseTotal,
    personalExpensesAffectPayroll: false
  });
}

/** Summarizes payroll obligations and actual cleared payments for staff. */
export function summarizeStaffPayroll(positions = []) {
  if (!Array.isArray(positions)) throw new TypeError('staff_positions_must_be_array');
  let grossEarnings = 0;
  let deductions = 0;
  let netPayable = 0;
  let clearedPayments = 0;
  let pendingPayments = 0;
  let payableBalance = 0;
  let advanceBalance = 0;

  for (const position of positions) {
    if (!position || typeof position !== 'object') throw new TypeError('invalid_staff_position');
    grossEarnings = addToman(grossEarnings, nonNegative(position.grossEarnings, 'gross_earnings'));
    deductions = addToman(deductions, nonNegative(position.deductions, 'staff_deductions'));
    netPayable = addToman(netPayable, nonNegative(position.netPayable, 'net_payable'));
    clearedPayments = addToman(clearedPayments, nonNegative(position.clearedPayments, 'cleared_payments'));
    pendingPayments = addToman(pendingPayments, nonNegative(position.pendingPayments, 'pending_payments'));
    payableBalance = addToman(payableBalance, nonNegative(position.payableBalance, 'payable_balance'));
    advanceBalance = addToman(advanceBalance, nonNegative(position.advanceBalance, 'advance_balance'));
  }
  return Object.freeze({
    grossEarnings, deductions, netPayable, clearedPayments,
    pendingPayments, payableBalance, advanceBalance
  });
}
