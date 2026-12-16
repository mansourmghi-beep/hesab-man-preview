/**
 * حساب من ۲۱ – محاسبه برگشت از خرید و برگشت از فروش
 *
 * Pure calculation only. No database, UI, or stock writes.
 * A return is always linked to its original invoice and original line index.
 * Previously posted return lines must be supplied to enforce cumulative limits.
 */
import { addToman, parseToman } from './money.js';

const QUANTITY_SCALE = 1_000_000;

function toUnits(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new RangeError(field + '_must_be_positive');
  }
  const scaled = number * QUANTITY_SCALE;
  const rounded = Math.round(scaled);
  if (!Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) > 1e-7) {
    throw new RangeError(field + '_supports_at_most_6_decimal_places');
  }
  return rounded;
}

function fromUnits(value) {
  return value / QUANTITY_SCALE;
}

function nonNegativeToman(value, field) {
  const amount = parseToman(value);
  if (amount < 0) throw new RangeError(field + '_must_not_be_negative');
  return amount;
}

function proportionalCumulative(total, partUnits, wholeUnits) {
  if (partUnits === wholeUnits) return total;
  const result = (BigInt(total) * BigInt(partUnits)) / BigInt(wholeUnits);
  const number = Number(result);
  if (!Number.isSafeInteger(number)) throw new RangeError('return_allocation_out_of_range');
  return number;
}

/**
 * Input:
 * {
 *   originalInvoice: {
 *     id, type: 'sale'|'purchase', total,
 *     items: [{ productId, productNameSnapshot, quantity, finalAmount,
 *               costAmountSnapshot? }]
 *   },
 *   returnItems: [{ lineIndex, quantity }],
 *   previousReturns?: [{ items: [{ lineIndex, quantity, amount, costAmount }] }]
 * }
 *
 * Returned amounts and costs are calculated cumulatively from the original
 * line snapshots. This ensures multiple partial returns add up exactly to
 * the original line amount when fully returned, without rounding drift.
 */
export function calculateReturn({
  originalInvoice,
  returnItems,
  previousReturns = []
} = {}) {
  if (!originalInvoice || typeof originalInvoice !== 'object') {
    throw new TypeError('original_invoice_required');
  }
  if (originalInvoice.type !== 'sale' && originalInvoice.type !== 'purchase') {
    throw new TypeError('original_invoice_type_must_be_sale_or_purchase');
  }
  if (originalInvoice.id === undefined || originalInvoice.id === null ||
      String(originalInvoice.id).trim() === '') {
    throw new TypeError('original_invoice_id_required');
  }
  if (!Array.isArray(originalInvoice.items) || originalInvoice.items.length === 0) {
    throw new TypeError('original_invoice_items_required');
  }
  if (!Array.isArray(returnItems) || returnItems.length === 0) {
    throw new TypeError('return_items_required');
  }
  if (!Array.isArray(previousReturns)) throw new TypeError('previous_returns_must_be_array');

  const sourceLines = originalInvoice.items.map((line, index) => {
    if (!line || typeof line !== 'object') throw new TypeError('invalid_original_line_' + index);
    const qtyUnits = toUnits(line.quantity, 'original_quantity_line_' + index);
    const amount = nonNegativeToman(line.finalAmount, 'original_line_amount');
    if (originalInvoice.type === 'sale' && line.costAmountSnapshot === undefined) {
      throw new TypeError('original_sale_cost_snapshot_required_line_' + index);
    }
    const costAmount = originalInvoice.type === 'sale'
      ? nonNegativeToman(line.costAmountSnapshot, 'original_sale_cost_snapshot')
      : nonNegativeToman(line.costAmountSnapshot ?? line.finalAmount, 'original_purchase_cost_snapshot');
    return {
      lineIndex: index,
      productId: String(line.productId ?? ''),
      productNameSnapshot: String(line.productNameSnapshot ?? line.productName ?? ''),
      quantityUnits: qtyUnits,
      amount,
      costAmount
    };
  });

  const previousByLine = new Map();
  for (const record of previousReturns) {
    if (!record || !Array.isArray(record.items)) {
      throw new TypeError('invalid_previous_return_record');
    }
    for (const item of record.items) {
      const index = Number(item.lineIndex);
      if (!Number.isInteger(index) || index < 0 || index >= sourceLines.length) {
        throw new RangeError('invalid_previous_return_line_reference');
      }
      const qtyUnits = toUnits(item.quantity, 'previous_return_quantity');
      const current = previousByLine.get(index) ?? { quantityUnits: 0, amount: 0, costAmount: 0 };
      current.quantityUnits += qtyUnits;
      if (!Number.isSafeInteger(current.quantityUnits)) {
        throw new RangeError('previous_return_quantity_out_of_range');
      }
      current.amount = addToman(current.amount, nonNegativeToman(item.amount, 'previous_return_amount'));
      current.costAmount = addToman(
        current.costAmount,
        nonNegativeToman(item.costAmount ?? 0, 'previous_return_cost')
      );
      previousByLine.set(index, current);
    }
  }

  // Verify the supplied history itself matches the original invoice snapshots.
  // This prevents a malformed or edited prior return from distorting later refunds.
  for (const [index, previous] of previousByLine) {
    const source = sourceLines[index];
    if (previous.quantityUnits > source.quantityUnits) {
      throw new RangeError('previous_return_quantity_exceeds_original_line_' + index);
    }
    const expectedAmount = proportionalCumulative(
      source.amount, previous.quantityUnits, source.quantityUnits
    );
    const expectedCost = proportionalCumulative(
      source.costAmount, previous.quantityUnits, source.quantityUnits
    );
    if (previous.amount !== expectedAmount || previous.costAmount !== expectedCost) {
      throw new RangeError('previous_return_snapshot_mismatch_line_' + index);
    }
  }

  const requestedByLine = new Map();
  for (const item of returnItems) {
    if (!item || typeof item !== 'object') throw new TypeError('invalid_return_line');
    const lineIndex = Number(item.lineIndex);
    if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= sourceLines.length) {
      throw new RangeError('invalid_original_line_reference');
    }
    const qtyUnits = toUnits(item.quantity, 'return_quantity');
    requestedByLine.set(
      lineIndex,
      (requestedByLine.get(lineIndex) ?? 0) + qtyUnits
    );
  }

  const lines = [];
  for (const [lineIndex, requestedUnits] of requestedByLine) {
    const source = sourceLines[lineIndex];
    const previous = previousByLine.get(lineIndex) ?? {
      quantityUnits: 0, amount: 0, costAmount: 0
    };
    const cumulativeUnits = previous.quantityUnits + requestedUnits;
    if (!Number.isSafeInteger(cumulativeUnits) || cumulativeUnits > source.quantityUnits) {
      throw new RangeError('return_quantity_exceeds_original_line_' + lineIndex);
    }

    const cumulativeAmount = proportionalCumulative(
      source.amount, cumulativeUnits, source.quantityUnits
    );
    const amount = cumulativeAmount - previous.amount;
    if (amount < 0) throw new RangeError('return_amount_snapshot_inconsistent');

    const cumulativeCost = proportionalCumulative(
      source.costAmount, cumulativeUnits, source.quantityUnits
    );
    const costAmount = cumulativeCost - previous.costAmount;
    if (costAmount < 0) throw new RangeError('return_cost_snapshot_inconsistent');

    lines.push(Object.freeze({
      lineIndex,
      productId: source.productId,
      productNameSnapshot: source.productNameSnapshot,
      quantity: fromUnits(requestedUnits),
      amount,
      costAmount
    }));
  }

  const total = lines.reduce((sum, line) => addToman(sum, line.amount), 0);
  const totalCost = lines.reduce((sum, line) => addToman(sum, line.costAmount), 0);
  return Object.freeze({
    type: originalInvoice.type === 'sale' ? 'sale_return' : 'purchase_return',
    originalInvoiceId: originalInvoice.id,
    lines: Object.freeze(lines),
    total,
    totalCost,
    stockMovementType: originalInvoice.type === 'sale' ? 'sale_return' : 'purchase_return'
  });
}
