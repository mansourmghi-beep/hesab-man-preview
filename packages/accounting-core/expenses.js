/**
 * حساب من ۲۱ – تعهد هزینه و پرداخت واقعی آن
 *
 * An expense record creates an obligation only. It never implies a cash
 * outflow. Only separately recorded cleared payment documents reduce the
 * outstanding balance and count as actual paid expense.
 */
import { addToman, parseToman } from './money.js';

const STATES = new Set(['cleared', 'pending', 'bounced', 'cancelled']);

function nonNegative(value, field) {
  const amount = parseToman(value);
  if (amount < 0) throw new RangeError(field + '_must_not_be_negative');
  return amount;
}
function requiredText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(field + '_required');
  }
  return value.trim();
}

/**
 * Input:
 * { expense: {id, category, amount, status?},
 *   payments: [{id, expenseId, amount, status, method}] }
 *
 * Pending cheques remain pending; bounced/cancelled records do not count as
 * paid. Personal staff expenses must not be passed as store expenses.
 */
export function calculateExpensePosition({ expense, payments = [] } = {}) {
  if (!expense || typeof expense !== 'object') throw new TypeError('expense_required');
  const expenseId = requiredText(String(expense.id ?? ''), 'expense_id');
  const category = requiredText(expense.category, 'expense_category');
  if (!Array.isArray(payments)) throw new TypeError('expense_payments_must_be_array');
  const status = expense.status ?? 'posted';
  if (!['posted', 'cancelled', 'draft'].includes(status)) {
    throw new TypeError('invalid_expense_status');
  }
  const total = nonNegative(expense.amount, 'expense_amount');
  if (total === 0) throw new RangeError('expense_amount_must_be_positive');
  if (status !== 'posted') {
    return Object.freeze({
      expenseId, category, total, clearedPayments: 0,
      pendingChequePayments: 0, outstanding: 0, isSettled: false, status
    });
  }

  let clearedPayments = 0;
  let pendingChequePayments = 0;
  for (const payment of payments) {
    if (!payment || typeof payment !== 'object') throw new TypeError('invalid_expense_payment');
    if (String(payment.expenseId) !== expenseId) continue;
    const paymentStatus = payment.status ?? 'cleared';
    if (!STATES.has(paymentStatus)) throw new TypeError('invalid_expense_payment_status');
    const value = nonNegative(payment.amount, 'expense_payment_amount');
    if (value === 0) throw new RangeError('expense_payment_must_be_positive');
    if (paymentStatus === 'cleared') clearedPayments = addToman(clearedPayments, value);
    if (paymentStatus === 'pending' && payment.method === 'cheque') {
      pendingChequePayments = addToman(pendingChequePayments, value);
    }
  }

  if (clearedPayments + pendingChequePayments > total) {
    throw new RangeError('expense_payments_exceed_expense_total');
  }
  const outstanding = total - clearedPayments;
  return Object.freeze({
    expenseId,
    category,
    total,
    clearedPayments,
    pendingChequePayments,
    outstanding,
    isSettled: outstanding === 0,
    status: outstanding === 0 ? 'settled' : clearedPayments > 0 ? 'partially_paid' : 'unpaid'
  });
}

/** Aggregates only posted store expenses and their separately cleared payments. */
export function summarizeStoreExpenses(records = []) {
  if (!Array.isArray(records)) throw new TypeError('expense_records_must_be_array');
  let obligations = 0;
  let paid = 0;
  let pendingCheques = 0;
  const byCategory = new Map();

  for (const record of records) {
    const position = calculateExpensePosition(record);
    if (record.expense.status === 'cancelled' || record.expense.status === 'draft') continue;
    obligations = addToman(obligations, position.total);
    paid = addToman(paid, position.clearedPayments);
    pendingCheques = addToman(pendingCheques, position.pendingChequePayments);
    const current = byCategory.get(position.category) ?? { obligations: 0, paid: 0 };
    current.obligations = addToman(current.obligations, position.total);
    current.paid = addToman(current.paid, position.clearedPayments);
    byCategory.set(position.category, current);
  }

  const categories = Object.freeze([...byCategory.entries()].map(([category, values]) =>
    Object.freeze({
      category,
      obligations: values.obligations,
      paid: values.paid,
      outstanding: values.obligations - values.paid
    })
  ));
  return Object.freeze({
    obligations,
    paid,
    pendingCheques,
    outstanding: obligations - paid,
    categories
  });
}
