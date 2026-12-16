/**
 * Compatibility adapter for legacy v21 invoice returns.
 * It reconstructs the original line snapshots, maps earlier legacy returns
 * to original line indexes, and delegates all caps/amount allocation to core.
 */
import { calculateReturn } from '../../packages/accounting-core/returns.js';
import { prepareLegacyInvoice } from './legacy-adapter.js';

const SCALE = 1_000_000;
function units(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new RangeError(field + '_must_be_positive');
  const scaled = number * SCALE;
  const rounded = Math.round(scaled);
  if (!Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) > 1e-7) {
    throw new RangeError(field + '_supports_at_most_6_decimal_places');
  }
  return rounded;
}
function allocate(total, part, whole) {
  return Number((BigInt(total) * BigInt(part)) / BigInt(whole));
}

/**
 * originalInvoice uses the legacy UI shape (sale/purchase, items with
 * productId/name/price/qty, optional discountAmount).
 * previousReturns is an array of legacy return invoices for this original.
 * requestedItems uses original line indexes: [{lineIndex, quantity}].
 */
export function prepareLegacyReturn({
  originalInvoice,
  previousReturns = [],
  requestedItems
} = {}) {
  if (!originalInvoice || !['sale', 'purchase'].includes(originalInvoice.type)) {
    throw new TypeError('legacy_original_invoice_required');
  }
  if (!Array.isArray(previousReturns)) throw new TypeError('legacy_previous_returns_must_be_array');
  if (!Array.isArray(originalInvoice.items) || originalInvoice.items.length === 0) {
    throw new TypeError('legacy_original_invoice_items_required');
  }

  if (originalInvoice.type === 'sale' && originalInvoice.items.some(item =>
    item.costAmountSnapshot === undefined && item.costPrice === undefined
  )) {
    throw new TypeError('historical_sale_cost_snapshot_missing');
  }

  const original = prepareLegacyInvoice({
    type: originalInvoice.type,
    items: originalInvoice.items.map(item => ({
      productId: item.productId,
      name: item.name ?? item.productName ?? item.productNameSnapshot,
      price: item.price,
      costPrice: item.costPrice,
      qty: item.qty ?? item.quantity
    })),
    invoiceDiscount: Number(originalInvoice.discountAmount || 0)
  });

  const consumedByLine = new Array(original.items.length).fill(0);
  for (const prior of previousReturns) {
    if (!prior || !Array.isArray(prior.items)) throw new TypeError('invalid_legacy_previous_return');
    if (prior.status === 'cancelled' || prior.status === 'draft') continue;
    for (const item of prior.items) {
      const qtyUnits = units(item.qty ?? item.quantity, 'previous_return_quantity');
      if (item.lineIndex !== undefined && item.lineIndex !== null) {
        const index = Number(item.lineIndex);
        if (!Number.isInteger(index) || index < 0 || index >= original.items.length) {
          throw new RangeError('invalid_legacy_previous_return_line');
        }
        if (String(original.items[index].productId) !== String(item.productId)) {
          throw new RangeError('legacy_previous_return_product_mismatch');
        }
        consumedByLine[index] += qtyUnits;
      } else {
        let remaining = qtyUnits;
        for (let index = 0; index < original.items.length && remaining > 0; index += 1) {
          const line = original.items[index];
          if (String(line.productId) !== String(item.productId)) continue;
          const capacity = units(line.qty, 'original_quantity') - consumedByLine[index];
          const allocated = Math.min(capacity, remaining);
          if (allocated > 0) {
            consumedByLine[index] += allocated;
            remaining -= allocated;
          }
        }
        if (remaining > 0) throw new RangeError('legacy_previous_return_exceeds_original_quantity');
      }
    }
  }

  const previousLines = consumedByLine.flatMap((quantityUnits, lineIndex) => {
    if (quantityUnits === 0) return [];
    const source = original.items[lineIndex];
    const whole = units(source.qty, 'original_quantity');
    if (quantityUnits > whole) throw new RangeError('legacy_previous_return_exceeds_original_quantity');
    return [{
      lineIndex,
      quantity: quantityUnits / SCALE,
      amount: allocate(source.finalAmount, quantityUnits, whole),
      costAmount: allocate(source.costAmountSnapshot, quantityUnits, whole)
    }];
  });

  const result = calculateReturn({
    originalInvoice: {
      id: originalInvoice.id,
      type: originalInvoice.type,
      total: original.total,
      items: original.items.map(item => ({
        productId: item.productId,
        productNameSnapshot: item.name,
        quantity: item.qty,
        finalAmount: item.finalAmount,
        costAmountSnapshot: item.costAmountSnapshot
      }))
    },
    previousReturns: previousLines.length ? [{ items: previousLines }] : [],
    returnItems: requestedItems
  });

  const items = result.lines.map(line => {
    const source = original.items[line.lineIndex];
    return Object.freeze({
      productId: source.productId,
      name: source.name,
      lineIndex: line.lineIndex,
      qty: line.quantity,
      price: line.amount / line.quantity,
      finalAmount: line.amount,
      costPrice: line.costAmount / line.quantity,
      costAmountSnapshot: line.costAmount
    });
  });

  return Object.freeze({
    type: originalInvoice.type === 'sale' ? 'saleReturn' : 'purchaseReturn',
    originalInvoiceId: originalInvoice.id,
    items: Object.freeze(items),
    subtotal: result.total,
    total: result.total,
    costTotal: result.totalCost,
    profitAmount: result.type === 'sale_return' ? result.total - result.totalCost : 0
  });
}
