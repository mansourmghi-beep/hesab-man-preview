/**
 * حساب من ۲۱ – دفتر گردش و ارزش‌گذاری موجودی
 *
 * Pure calculation module. It does not write to a database or mutate input.
 * Quantities are positive decimal values (up to 6 decimal places).
 * Inventory values and cost amounts are integer Toman.
 *
 * Movement types:
 * - opening / purchase / sale_return / adjustment_in: stock enters.
 *   Each requires an exact integer costAmount for the entering quantity.
 * - sale / purchase_return / adjustment_out: stock leaves at the current
 *   weighted-average cost. A sale return must carry the original sale's
 *   costAmount snapshot; it must not use the current average.
 *
 * Movements are processed in the order supplied. The caller must provide
 * the authoritative posting order (not merely sort by display date).
 */
import { addToman, parseToman } from './money.js';

const SCALE = 1_000_000;
const IN_TYPES = new Set(['opening', 'purchase', 'sale_return', 'adjustment_in']);
const OUT_TYPES = new Set(['sale', 'purchase_return', 'adjustment_out']);
const TYPES = new Set([...IN_TYPES, ...OUT_TYPES]);

function quantity(value, field = 'quantity') {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new RangeError(field + '_must_be_positive');
  }
  const scaled = number * SCALE;
  if (!Number.isSafeInteger(Math.round(scaled)) ||
      Math.abs(scaled - Math.round(scaled)) > 1e-7) {
    throw new RangeError(field + '_supports_at_most_6_decimal_places');
  }
  return Math.round(scaled) / SCALE;
}

function safeValue(value, field) {
  const amount = parseToman(value);
  if (amount < 0) throw new RangeError(field + '_must_not_be_negative');
  return amount;
}

function checkedQuantity(value, field) {
  if (!Number.isFinite(value) || value < -1e-9) {
    throw new RangeError(field + '_out_of_range');
  }
  const normalized = Math.abs(value) < 1e-9 ? 0 : value;
  return Math.round(normalized * SCALE) / SCALE;
}

function issueCost(qty, stockQty, inventoryValue) {
  if (qty === stockQty) return inventoryValue;
  const amount = Math.round((qty / stockQty) * inventoryValue);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError('issue_cost_out_of_safe_integer_range');
  }
  return amount;
}

/**
 * Apply one inventory movement to an immutable inventory state.
 *
 * Required movement fields:
 *   { type, quantity, costAmount? }
 * costAmount is required for entering movements and is the total cost
 * allocated to that movement, not a rounded per-unit price.
 */
export function applyStockMovement(state, movement) {
  if (!state || typeof state !== 'object') throw new TypeError('inventory_state_required');
  if (!movement || typeof movement !== 'object' || !TYPES.has(movement.type)) {
    throw new TypeError('invalid_stock_movement_type');
  }

  const qty = quantity(movement.quantity);
  const currentQty = checkedQuantity(Number(state.quantity ?? 0), 'current_stock');
  const currentValue = safeValue(state.inventoryValue ?? 0, 'inventory_value');
  let nextQty;
  let nextValue;
  let movementCost;

  if (IN_TYPES.has(movement.type)) {
    movementCost = safeValue(movement.costAmount, 'movement_cost_amount');
    nextQty = checkedQuantity(currentQty + qty, 'resulting_stock');
    nextValue = addToman(currentValue, movementCost);
  } else {
    if (qty > currentQty + 1e-9) {
      throw new RangeError('insufficient_stock_for_' + movement.type);
    }
    if (movement.costAmount !== undefined && movement.costAmount !== null) {
      // A server-posted movement may carry its exact total cost snapshot.
      // Prefer it to recomputing from a rounded per-unit cost.
      movementCost = safeValue(movement.costAmount, 'movement_cost_amount');
      if (movementCost > currentValue) {
        throw new RangeError('movement_cost_exceeds_inventory_value');
      }
    } else if (movement.type === 'purchase_return') {
      // Purchase returns must reverse the original acquisition cost.
      throw new TypeError('purchase_return_cost_snapshot_required');
    } else {
      movementCost = issueCost(qty, currentQty, currentValue);
    }
    nextQty = checkedQuantity(currentQty - qty, 'resulting_stock');
    nextValue = currentValue - movementCost;
    if (nextQty === 0) nextValue = 0;
  }

  const averageCost = nextQty === 0 ? 0 : nextValue / nextQty;
  return Object.freeze({
    quantity: nextQty,
    inventoryValue: nextValue,
    averageCost,
    movement: Object.freeze({
      ...movement,
      quantity: qty,
      costAmount: movementCost,
      direction: IN_TYPES.has(movement.type) ? 'in' : 'out'
    })
  });
}

/**
 * Rebuilds stock and valuation from an ordered movement journal.
 * Returns a summary and a per-movement audit trail.
 */
export function calculateInventoryState({ movements = [] } = {}) {
  if (!Array.isArray(movements)) throw new TypeError('movements_must_be_an_array');

  let state = Object.freeze({ quantity: 0, inventoryValue: 0, averageCost: 0 });
  const history = [];

  for (let index = 0; index < movements.length; index += 1) {
    const result = applyStockMovement(state, movements[index]);
    state = Object.freeze({
      quantity: result.quantity,
      inventoryValue: result.inventoryValue,
      averageCost: result.averageCost
    });
    history.push(Object.freeze({
      index,
      type: result.movement.type,
      quantity: result.movement.quantity,
      direction: result.movement.direction,
      costAmount: result.movement.costAmount,
      stockAfter: state.quantity,
      inventoryValueAfter: state.inventoryValue,
      averageCostAfter: state.averageCost
    }));
  }

  return Object.freeze({
    quantity: state.quantity,
    inventoryValue: state.inventoryValue,
    averageCost: state.averageCost,
    movementCount: history.length,
    history: Object.freeze(history)
  });
}
