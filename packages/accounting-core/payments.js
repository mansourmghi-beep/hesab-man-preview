/**
 * حساب من ۲۱ – محاسبه پرداخت و تسویه فاکتور
 * Pure calculations only. All monetary values are integer Toman.
 *
 * Payment methods: cash, card, transfer, cheque.
 * Payment statuses: cleared, pending, bounced, cancelled.
 * Only cleared payments count as received/paid. Pending cheques are tracked
 * separately and reserve part of the invoice amount, but never settle it.
 */
import { addToman, parseToman } from './money.js';

const METHODS = new Set(['cash', 'card', 'transfer', 'cheque']);
const STATUSES = new Set(['cleared', 'pending', 'bounced', 'cancelled']);

function nonNegativeAmount(value, field) {
  const amount = parseToman(value);
  if (amount < 0) throw new RangeError(field + '_must_not_be_negative');
  return amount;
}

/**
 * Calculates the payment position for a sale or purchase invoice.
 *
 * Input:
 * {
 *   type: 'sale' | 'purchase',
 *   invoiceTotal: integer Toman,
 *   payments: [{ id?, method, amount, status }]
 * }
 *
 * For retail sales, cheque payments are rejected. For purchases, pending
 * cheques are not counted as paid until their status becomes 'cleared'.
 * The sum of cleared and pending payments cannot exceed the invoice total.
 */
export function calculatePaymentStatus({
  type,
  invoiceTotal,
  payments = []
} = {}) {
  if (type !== 'sale' && type !== 'purchase') {
    throw new TypeError('invoice_type_must_be_sale_or_purchase');
  }
  const total = nonNegativeAmount(invoiceTotal, 'invoice_total');
  if (!Array.isArray(payments)) throw new TypeError('payments_must_be_array');

  const normalized = payments.map((payment, index) => {
    if (!payment || typeof payment !== 'object') {
      throw new TypeError('invalid_payment_' + index);
    }
    const method = payment.method;
    const status = payment.status ?? 'cleared';
    if (!METHODS.has(method)) throw new TypeError('invalid_payment_method_' + index);
    if (!STATUSES.has(status)) throw new TypeError('invalid_payment_status_' + index);
    if (type === 'sale' && method === 'cheque') {
      throw new RangeError('cheque_not_allowed_for_retail_sales');
    }
    const amount = nonNegativeAmount(payment.amount, 'payment_amount');
    if (amount === 0) throw new RangeError('payment_amount_must_be_positive');
    return Object.freeze({
      ...(payment.id === undefined ? {} : { id: payment.id }),
      method,
      status,
      amount
    });
  });

  const sumFor = (predicate) => normalized
    .filter(predicate)
    .reduce((sum, payment) => addToman(sum, payment.amount), 0);

  const clearedAmount = sumFor(payment => payment.status === 'cleared');
  const pendingChequeAmount = sumFor(
    payment => payment.method === 'cheque' && payment.status === 'pending'
  );
  const bouncedAmount = sumFor(
    payment => payment.method === 'cheque' &&
      (payment.status === 'bounced' || payment.status === 'cancelled')
  );
  const reservedAmount = addToman(clearedAmount, pendingChequeAmount);

  if (reservedAmount > total) {
    throw new RangeError('payments_exceed_invoice_total');
  }

  const remainingToSettle = total - clearedAmount;
  const uncommittedBalance = total - reservedAmount;
  const isSettled = clearedAmount === total;

  const byMethod = Object.freeze({
    cash: sumFor(payment => payment.method === 'cash' && payment.status === 'cleared'),
    card: sumFor(payment => payment.method === 'card' && payment.status === 'cleared'),
    transfer: sumFor(payment => payment.method === 'transfer' && payment.status === 'cleared'),
    chequeCleared: sumFor(payment => payment.method === 'cheque' && payment.status === 'cleared'),
    chequePending: pendingChequeAmount
  });

  return Object.freeze({
    type,
    invoiceTotal: total,
    payments: Object.freeze(normalized),
    clearedAmount,
    pendingChequeAmount,
    bouncedAmount,
    reservedAmount,
    remainingToSettle,
    uncommittedBalance,
    isSettled,
    status: isSettled ? 'settled' : clearedAmount > 0 ? 'partially_paid' : 'unpaid',
    byMethod
  });
}
