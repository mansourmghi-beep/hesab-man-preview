/**
 * حساب من ۲۱ – محاسبه تخفیف ردیف و فاکتور
 * Pure calculations only. All monetary values are integer Toman.
 */
import { addToman, allocateProportionally, parseToman } from './money.js';

function nonNegativeToman(value, field) {
  const amount = parseToman(value);
  if (amount < 0) throw new RangeError(field + '_must_not_be_negative');
  return amount;
}

function lineGrossAmount(item, index) {
  if (!item || typeof item !== 'object') {
    throw new TypeError('invalid_invoice_line_' + index);
  }
  const quantity = Number(item.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new RangeError('invalid_quantity_on_line_' + index);
  }
  const unitPrice = nonNegativeToman(item.unitPrice, 'unit_price');
  const gross = quantity * unitPrice;
  if (!Number.isSafeInteger(gross)) {
    throw new RangeError('line_amount_must_be_safe_integer_toman_' + index);
  }
  return gross;
}

/**
 * Calculates one line before any invoice-wide discount.
 * item: { quantity, unitPrice, lineDiscount? }
 */
export function calculateLineDiscount(item, index = 0) {
  const grossAmount = lineGrossAmount(item, index);
  const lineDiscount = nonNegativeToman(item.lineDiscount ?? 0, 'line_discount');
  if (lineDiscount > grossAmount) {
    throw new RangeError('line_discount_exceeds_line_amount_' + index);
  }
  return Object.freeze({
    grossAmount,
    lineDiscount,
    netBeforeInvoiceDiscount: grossAmount - lineDiscount
  });
}

/**
 * Calculates all invoice line totals and allocates the whole-invoice discount
 * proportionally across the lines, preserving every Toman.
 *
 * Input:
 * {
 *   items: [{ id?, quantity, unitPrice, lineDiscount? }],
 *   invoiceDiscount?: integer Toman
 * }
 *
 * Output contains line-level snapshots and invoice totals. It is suitable for
 * both purchase and sale invoices; the caller supplies the relevant prices.
 */
export function calculateInvoiceDiscount({ items, invoiceDiscount = 0 } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new TypeError('invoice_items_required');
  }

  const lines = items.map((item, index) => {
    const calculated = calculateLineDiscount(item, index);
    return { ...item, ...calculated };
  });

  const subtotal = lines.reduce((sum, line) => addToman(sum, line.grossAmount), 0);
  const lineDiscountTotal = lines.reduce((sum, line) => addToman(sum, line.lineDiscount), 0);
  const netBeforeInvoiceDiscount = lines.reduce(
    (sum, line) => addToman(sum, line.netBeforeInvoiceDiscount), 0
  );
  const wholeInvoiceDiscount = nonNegativeToman(invoiceDiscount, 'invoice_discount');

  if (wholeInvoiceDiscount > netBeforeInvoiceDiscount) {
    throw new RangeError('invoice_discount_exceeds_invoice_amount');
  }

  const weights = lines.map(line => line.netBeforeInvoiceDiscount);
  let invoiceDiscountShares;
  if (wholeInvoiceDiscount === 0) {
    invoiceDiscountShares = lines.map(() => 0);
  } else {
    invoiceDiscountShares = allocateProportionally(wholeInvoiceDiscount, weights);
  }

  const calculatedLines = lines.map((line, index) => Object.freeze({
    ...line,
    invoiceDiscountShare: invoiceDiscountShares[index],
    finalAmount: line.netBeforeInvoiceDiscount - invoiceDiscountShares[index]
  }));

  const totalDiscount = addToman(lineDiscountTotal, wholeInvoiceDiscount);
  const total = calculatedLines.reduce((sum, line) => addToman(sum, line.finalAmount), 0);

  return Object.freeze({
    lines: Object.freeze(calculatedLines),
    subtotal,
    lineDiscountTotal,
    invoiceDiscount: wholeInvoiceDiscount,
    totalDiscount,
    total
  });
}
