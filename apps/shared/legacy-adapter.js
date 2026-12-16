/**
 * Compatibility adapter between the legacy v21 UI record shape and the
 * shared accounting core. It calculates new invoice snapshots without
 * mutating the UI cart or source records.
 */
import { calculateInvoice } from '../../packages/accounting-core/invoices.js';
import { addToman, parseToman } from '../../packages/accounting-core/money.js';
import { calculatePaymentStatus } from '../../packages/accounting-core/payments.js';

function text(value, field) {
  const result = String(value ?? '').trim();
  if (!result) throw new TypeError(field + '_required');
  return result;
}

/**
 * Converts legacy cart rows {productId,name,price,costPrice,qty} into a
 * core-calculated invoice while preserving legacy field names for existing
 * renderers and backup compatibility.
 */
export function prepareLegacyInvoice({ type, items, invoiceDiscount = 0 } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new TypeError('legacy_invoice_items_required');
  }
  const normalized = items.map((item, index) => {
    if (!item || typeof item !== 'object') throw new TypeError('invalid_legacy_invoice_line_' + index);
    const productId = text(item.productId, 'product_id');
    const productName = text(item.name ?? item.productName ?? item.productNameSnapshot, 'product_name');
    const quantity = Number(item.qty ?? item.quantity);
    const unitPrice = parseToman(item.price ?? item.unitPrice);
    return {
      productId,
      productName,
      quantity,
      unitPrice,
      lineDiscount: parseToman(item.lineDiscount ?? 0),
      ...(type === 'sale' ? { costPrice: parseToman(item.costPrice ?? 0) } : {})
    };
  });

  const result = calculateInvoice({
    type,
    items: normalized,
    invoiceDiscount: parseToman(invoiceDiscount)
  });

  const legacyItems = result.lines.map((line, index) => {
    const source = items[index];
    return Object.freeze({
      ...source,
      productId: source.productId,
      name: line.productNameSnapshot,
      price: line.unitPriceSnapshot,
      qty: line.quantity,
      finalAmount: line.finalAmount,
      lineDiscount: line.lineDiscount,
      invoiceDiscountShare: line.invoiceDiscountShare,
      ...(type === 'sale'
        ? {
            costPrice: line.costPriceSnapshot,
            costAmountSnapshot: line.costAmountSnapshot
          }
        : {
            costPrice: parseToman(source.costPrice ?? line.unitPriceSnapshot),
            costAmountSnapshot: line.costAmountSnapshot,
            costQuantitySnapshot: line.costQuantitySnapshot
          })
    });
  });

  const costTotal = type === 'sale'
    ? result.lines.reduce((sum, line) => addToman(sum, line.costAmountSnapshot), 0)
    : result.lines.reduce((sum, line) => addToman(sum, line.finalAmount), 0);

  return Object.freeze({
    ...result,
    discountAmount: result.totalDiscount,
    costTotal,
    items: Object.freeze(legacyItems)
  });
}


/**
 * Converts legacy paymentDocuments into the canonical settlement calculation.
 * Old check documents are treated as pending unless their source explicitly
 * marks them cleared; this prevents an unverified cheque from settling a bill.
 */
export function calculateLegacyPaymentStatus({ invoice, paymentDocuments = [] } = {}) {
  if (!invoice || typeof invoice !== 'object') throw new TypeError('legacy_invoice_required');
  if (!Array.isArray(paymentDocuments)) throw new TypeError('legacy_payment_documents_required');
  const type = invoice.type === 'sale' ? 'sale' : invoice.type === 'purchase' ? 'purchase' : null;
  if (!type) throw new TypeError('legacy_invoice_type_must_be_sale_or_purchase');

  let source = paymentDocuments.filter(doc => Number(doc.invoiceId) === Number(invoice.id));
  if (!source.length && Number(invoice.paidAmount || 0) > 0) {
    source = [{
      amount: invoice.paidAmount,
      method: invoice.payMethod === 'credit'
        ? (invoice.initialReceiptMethod || 'cash')
        : invoice.payMethod || 'cash',
      status: 'cleared'
    }];
  }

  const payments = source.map(doc => {
    const rawMethod = doc.method === 'card2card' ? 'card'
      : (doc.method === 'check' ? 'cheque' : doc.method);
    const rawStatus=doc.status;
    const normalizedMethod=['cash','card','transfer','cheque'].includes(rawMethod)?rawMethod:'transfer';
    const status=rawStatus==='paid'||rawStatus==='cleared'?'cleared'
      :rawStatus==='returned'||rawStatus==='bounced'?'bounced'
      :rawStatus==='reversed'||rawStatus==='cancelled'?'cancelled'
      :rawStatus==='pending'?'pending'
      :(rawStatus??(rawMethod==='cheque'?'pending':'cleared'));
    return { id: doc.id, method: normalizedMethod, amount: parseToman(doc.amount), status };
  });
  return calculatePaymentStatus({
    type,
    invoiceTotal: parseToman(invoice.total),
    payments
  });
}
