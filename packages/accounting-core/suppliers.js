/**
 * حساب من ۲۱ – دفتر تأمین‌کنندگان
 *
 * Supplier balances are derived from posted purchase invoices, purchase
 * returns and supplier payment events. Ordinary retail customers are not
 * represented here as permanent accounts.
 * Pending cheques are shown separately and do not reduce the payable balance
 * until cleared. Cancelled/bounced payments never reduce the balance.
 */
import { addToman, parseToman } from './money.js';

const PAYMENT_STATES = new Set(['cleared', 'pending', 'bounced', 'cancelled']);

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
 * Input arrays contain posted records only:
 * purchaseInvoices: {id,supplierId,total,status?}
 * purchaseReturns: {id,supplierId,originalInvoiceId,total,status?}
 * payments: {id,supplierId,amount,status,method}
 *
 * Draft/cancelled invoices and returns are ignored. A return must reference
 * a purchase invoice belonging to the same supplier. Payments are supplier-
 * level events; if invoice-specific allocation is required, the caller must
 * pass only the amount allocated to this supplier in this projection.
 */
export function calculateSupplierBalance({
  supplierId,
  purchaseInvoices = [],
  purchaseReturns = [],
  payments = []
} = {}) {
  const id = requiredId(supplierId, 'supplier_id');
  for (const [name, list] of [
    ['purchase_invoices', purchaseInvoices],
    ['purchase_returns', purchaseReturns],
    ['payments', payments]
  ]) {
    if (!Array.isArray(list)) throw new TypeError(name + '_must_be_array');
  }

  const invoiceMap = new Map();
  let purchases = 0;
  for (const invoice of purchaseInvoices) {
    if (!invoice || typeof invoice !== 'object') throw new TypeError('invalid_purchase_invoice');
    if (String(invoice.supplierId) !== id || invoice.status === 'cancelled' || invoice.status === 'draft') continue;
    const invoiceId = requiredId(invoice.id, 'purchase_invoice_id');
    if (invoiceMap.has(invoiceId)) throw new TypeError('duplicate_purchase_invoice_id');
    const total = amount(invoice.total, 'purchase_invoice_total');
    invoiceMap.set(invoiceId, total);
    purchases = addToman(purchases, total);
  }

  let returns = 0;
  const returnedByInvoice = new Map();
  for (const record of purchaseReturns) {
    if (!record || typeof record !== 'object') throw new TypeError('invalid_purchase_return');
    if (String(record.supplierId) !== id || record.status === 'cancelled' || record.status === 'draft') continue;
    const originalId = requiredId(record.originalInvoiceId, 'original_purchase_invoice_id');
    if (!invoiceMap.has(originalId)) throw new RangeError('purchase_return_original_invoice_not_found');
    const total = amount(record.total, 'purchase_return_total');
    const cumulative = addToman(returnedByInvoice.get(originalId) ?? 0, total);
    if (cumulative > invoiceMap.get(originalId)) {
      throw new RangeError('purchase_returns_exceed_original_invoice_' + originalId);
    }
    returnedByInvoice.set(originalId, cumulative);
    returns = addToman(returns, total);
  }
  if (returns > purchases) throw new RangeError('purchase_returns_exceed_purchase_total');

  let clearedPayments = 0;
  let pendingChequePayments = 0;
  let bouncedPayments = 0;
  for (const payment of payments) {
    if (!payment || typeof payment !== 'object') throw new TypeError('invalid_supplier_payment');
    if (String(payment.supplierId) !== id) continue;
    const status = payment.status ?? 'cleared';
    if (!PAYMENT_STATES.has(status)) throw new TypeError('invalid_supplier_payment_status');
    const value = amount(payment.amount, 'supplier_payment_amount');
    if (status === 'cleared') clearedPayments = addToman(clearedPayments, value);
    else if (status === 'pending' && payment.method === 'cheque') {
      pendingChequePayments = addToman(pendingChequePayments, value);
    } else if (status === 'bounced') bouncedPayments = addToman(bouncedPayments, value);
  }

  const netPurchases = purchases - returns;
  const balance = netPurchases - clearedPayments;
  return Object.freeze({
    supplierId: id,
    purchaseTotal: purchases,
    purchaseReturnTotal: returns,
    netPurchases,
    clearedPayments,
    pendingChequePayments,
    bouncedPayments,
    payableBalance: Math.max(balance, 0),
    supplierCredit: Math.max(-balance, 0),
    isSettled: balance === 0,
    status: balance > 0 ? 'payable' : balance < 0 ? 'credit' : 'settled'
  });
}
