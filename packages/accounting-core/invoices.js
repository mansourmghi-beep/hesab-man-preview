/**
 * حساب من ۲۱ – محاسبه فاکتور خرید و فروش
 * Pure calculations only; no UI, storage, network, or database dependencies.
 * Monetary values are integer Toman. Quantities may be fractional when their
 * multiplication by a unit price produces an exact integer Toman amount.
 */
import { calculateInvoiceDiscount } from './discounts.js';
import { parseToman } from './money.js';

function requiredText(value, field, index) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(field + '_required_on_line_' + index);
  }
  return value.trim();
}

function safeLineAmount(quantity, unitPrice, field, index) {
  const amount = quantity * unitPrice;
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(field + '_must_be_safe_integer_toman_on_line_' + index);
  }
  return amount;
}

/**
 * Calculates a purchase or sale invoice without mutating the input.
 *
 * Input:
 * {
 *   type: 'sale' | 'purchase',
 *   items: [{
 *     productId, productName, quantity, unitPrice, lineDiscount?,
 *     costPrice? // required for sale: weighted-average cost at sale time
 *   }],
 *   invoiceDiscount?: integer Toman
 * }
 *
 * Purchase cost basis is retained as the exact discounted line amount and
 * quantity, avoiding lossy rounding of a fractional per-unit cost.
 * Sale cost is snapshotted from costPrice at the time the sale is calculated.
 */
export function calculateInvoice({ type, items, invoiceDiscount = 0 } = {}) {
  if (type !== 'sale' && type !== 'purchase') {
    throw new TypeError('invoice_type_must_be_sale_or_purchase');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new TypeError('invoice_items_required');
  }

  const prepared = items.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new TypeError('invalid_invoice_line_' + index);
    }
    const productId = requiredText(String(item.productId ?? ''), 'product_id', index);
    const productNameSnapshot = requiredText(item.productName, 'product_name', index);
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new RangeError('invalid_quantity_on_line_' + index);
    }
    const unitPriceSnapshot = parseToman(item.unitPrice);
    if (unitPriceSnapshot < 0) {
      throw new RangeError('unit_price_must_not_be_negative_on_line_' + index);
    }
    const grossAmount = safeLineAmount(quantity, unitPriceSnapshot, 'line_amount', index);

    let costPriceSnapshot = null;
    let costAmountSnapshot = null;
    if (type === 'sale') {
      costPriceSnapshot = parseToman(item.costPrice);
      if (costPriceSnapshot < 0) {
        throw new RangeError('cost_price_must_not_be_negative_on_line_' + index);
      }
      costAmountSnapshot = safeLineAmount(
        quantity, costPriceSnapshot, 'cost_amount', index
      );
    }

    return {
      ...item,
      productId,
      productNameSnapshot,
      quantity,
      unitPrice: unitPriceSnapshot,
      unitPriceSnapshot,
      grossAmount,
      ...(type === 'sale' ? { costPriceSnapshot, costAmountSnapshot } : {})
    };
  });

  const totals = calculateInvoiceDiscount({
    items: prepared.map(line => ({
      ...line,
      unitPrice: line.unitPriceSnapshot
    })),
    invoiceDiscount
  });

  const lines = totals.lines.map((line, index) => {
    const source = prepared[index];
    return Object.freeze({
      productId: source.productId,
      productNameSnapshot: source.productNameSnapshot,
      quantity: source.quantity,
      unitPriceSnapshot: source.unitPriceSnapshot,
      grossAmount: line.grossAmount,
      lineDiscount: line.lineDiscount,
      invoiceDiscountShare: line.invoiceDiscountShare,
      finalAmount: line.finalAmount,
      ...(type === 'sale'
        ? {
            costPriceSnapshot: source.costPriceSnapshot,
            costAmountSnapshot: source.costAmountSnapshot
          }
        : {
            // Exact discounted acquisition cost for this line; keep amount
            // and quantity together rather than rounding a per-unit cost.
            costAmountSnapshot: line.finalAmount,
            costQuantitySnapshot: source.quantity
          })
    });
  });

  return Object.freeze({
    type,
    lines: Object.freeze(lines),
    subtotal: totals.subtotal,
    lineDiscountTotal: totals.lineDiscountTotal,
    invoiceDiscount: totals.invoiceDiscount,
    totalDiscount: totals.totalDiscount,
    total: totals.total
  });
}
