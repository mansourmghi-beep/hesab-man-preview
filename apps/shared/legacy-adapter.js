/**
 * Compatibility adapter between the legacy v21 UI record shape and the
 * shared accounting core. It calculates new invoice snapshots without
 * mutating the UI cart or source records.
 */
import { calculateInvoice } from '../../packages/accounting-core/invoices.js';
import { addToman, parseToman } from '../../packages/accounting-core/money.js';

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
