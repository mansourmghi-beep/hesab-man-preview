import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyStockMovement,
  calculateInventoryState
} from './inventory.js';

test('starts with zero stock and zero inventory value', () => {
  assert.deepEqual(calculateInventoryState(), {
    quantity: 0,
    inventoryValue: 0,
    averageCost: 0,
    movementCount: 0,
    history: []
  });
});

test('records an opening balance with its total cost snapshot', () => {
  const result = calculateInventoryState({
    movements: [{ type: 'opening', quantity: 10, costAmount: 1_000_000 }]
  });
  assert.equal(result.quantity, 10);
  assert.equal(result.inventoryValue, 1_000_000);
  assert.equal(result.averageCost, 100_000);
});

test('purchase recalculates weighted-average cost, not the latest purchase price', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'opening', quantity: 10, costAmount: 1_000_000 },
      { type: 'purchase', quantity: 10, costAmount: 1_400_000 }
    ]
  });
  assert.equal(result.quantity, 20);
  assert.equal(result.inventoryValue, 2_400_000);
  assert.equal(result.averageCost, 120_000);
});

test('sale removes stock at the current weighted-average cost', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'opening', quantity: 10, costAmount: 1_000_000 },
      { type: 'purchase', quantity: 10, costAmount: 1_400_000 },
      { type: 'sale', quantity: 5 }
    ]
  });
  assert.equal(result.quantity, 15);
  assert.equal(result.inventoryValue, 1_800_000);
  assert.equal(result.averageCost, 120_000);
  assert.equal(result.history[2].costAmount, 600_000);
});

test('a complete stock issue removes the exact remaining inventory value', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 3, costAmount: 100 },
      { type: 'sale', quantity: 3 }
    ]
  });
  assert.equal(result.quantity, 0);
  assert.equal(result.inventoryValue, 0);
  assert.equal(result.averageCost, 0);
  assert.equal(result.history[1].costAmount, 100);
});

test('sale return restores the original sale cost snapshot', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 10, costAmount: 1_000_000 },
      { type: 'sale', quantity: 2 },
      { type: 'purchase', quantity: 10, costAmount: 2_000_000 },
      { type: 'sale_return', quantity: 1, costAmount: 100_000 }
    ]
  });
  assert.equal(result.quantity, 19);
  assert.equal(result.inventoryValue, 2_900_000);
});

test('purchase return reduces stock at the original acquisition cost snapshot', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 10, costAmount: 1_000_000 },
      { type: 'purchase', quantity: 10, costAmount: 2_000_000 },
      { type: 'purchase_return', quantity: 2, costAmount: 400_000 }
    ]
  });
  assert.equal(result.quantity, 18);
  assert.equal(result.inventoryValue, 2_600_000);
  assert.equal(result.history[2].costAmount, 400_000);
});

test('stock adjustments in require an explicit valuation amount', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 4, costAmount: 400 },
      { type: 'adjustment_in', quantity: 2, costAmount: 260 }
    ]
  });
  assert.equal(result.quantity, 6);
  assert.equal(result.inventoryValue, 660);
  assert.equal(result.averageCost, 110);
});

test('stock adjustments out use the current weighted-average cost', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 4, costAmount: 400 },
      { type: 'adjustment_out', quantity: 1 }
    ]
  });
  assert.equal(result.quantity, 3);
  assert.equal(result.inventoryValue, 300);
});

test('supports fractional quantities up to six decimal places', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 1.25, costAmount: 250 },
      { type: 'sale', quantity: 0.25 }
    ]
  });
  assert.equal(result.quantity, 1);
  assert.equal(result.inventoryValue, 200);
  assert.equal(result.averageCost, 200);
});

test('rejects a sale or return that would make stock negative', () => {
  assert.throws(
    () => calculateInventoryState({ movements: [{ type: 'sale', quantity: 1 }] }),
    /insufficient_stock/
  );
  assert.throws(
    () => calculateInventoryState({
      movements: [
        { type: 'purchase', quantity: 2, costAmount: 200 },
        { type: 'purchase_return', quantity: 3 }
      ]
    }),
    /insufficient_stock/
  );
});

test('rejects invalid movement types, quantities and costs', () => {
  assert.throws(() => applyStockMovement({}, { type: 'transfer', quantity: 1 }));
  assert.throws(() => applyStockMovement({}, { type: 'purchase', quantity: 1 }));
  assert.throws(() => applyStockMovement({}, {
    type: 'purchase', quantity: 1, costAmount: -1
  }));
  assert.throws(() => applyStockMovement({}, {
    type: 'purchase', quantity: 0, costAmount: 10
  }));
  assert.throws(() => applyStockMovement({}, {
    type: 'purchase', quantity: 1.0000001, costAmount: 10
  }));
});

test('rejects a non-array movement journal', () => {
  assert.throws(() => calculateInventoryState({ movements: {} }), /array/);
});

test('does not mutate the supplied movement journal', () => {
  const movement = { type: 'purchase', quantity: 2, costAmount: 300 };
  const before = { ...movement };
  calculateInventoryState({ movements: [movement] });
  assert.deepEqual(movement, before);
});

test('preserves integer-Toman inventory value when issuing partial quantities', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 3, costAmount: 100 },
      { type: 'sale', quantity: 1 }
    ]
  });
  assert.equal(result.inventoryValue, 67);
  assert.equal(result.quantity, 2);
  assert.equal(Number.isSafeInteger(result.inventoryValue), true);
});


test('purchase return requires a cost snapshot and cannot remove more value than inventory holds', () => {
  const opening = [{ type: 'purchase', quantity: 2, costAmount: 200 }];
  assert.throws(() => calculateInventoryState({
    movements: [...opening, { type: 'purchase_return', quantity: 1 }]
  }), /cost_snapshot_required/);
  assert.throws(() => calculateInventoryState({
    movements: [...opening, { type: 'purchase_return', quantity: 1, costAmount: 250 }]
  }), /exceeds_inventory_value/);
});


test('uses exact server cost snapshots for sale and adjustment out movements', () => {
  const result = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 10, costAmount: 1_000_000 },
      { type: 'sale', quantity: 5, costAmount: 450_000 }
    ]
  });
  assert.equal(result.quantity, 5);
  assert.equal(result.inventoryValue, 550_000);
  assert.equal(result.history[1].costAmount, 450_000);
});
