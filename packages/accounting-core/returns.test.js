import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateReturn } from './returns.js';

const saleInvoice = {
  id: 'S-100',
  type: 'sale',
  total: 3_000,
  items: [
    {
      productId: 'p1', productNameSnapshot: 'کالای اول',
      quantity: 3, finalAmount: 1_000, costAmountSnapshot: 600
    },
    {
      productId: 'p2', productNameSnapshot: 'کالای دوم',
      quantity: 2, finalAmount: 2_000, costAmountSnapshot: 1_200
    }
  ]
};

const purchaseInvoice = {
  id: 'P-200',
  type: 'purchase',
  total: 3_000,
  items: [
    {
      productId: 'p1', productNameSnapshot: 'کالای اول',
      quantity: 3, finalAmount: 1_000, costAmountSnapshot: 1_000
    },
    {
      productId: 'p2', productNameSnapshot: 'کالای دوم',
      quantity: 2, finalAmount: 2_000, costAmountSnapshot: 2_000
    }
  ]
};

test('calculates a sale return from the original discounted line snapshot', () => {
  const result = calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.equal(result.type, 'sale_return');
  assert.equal(result.originalInvoiceId, 'S-100');
  assert.equal(result.total, 333);
  assert.equal(result.totalCost, 200);
  assert.equal(result.lines[0].productNameSnapshot, 'کالای اول');
});

test('calculates purchase return from the original acquisition cost snapshot', () => {
  const result = calculateReturn({
    originalInvoice: purchaseInvoice,
    returnItems: [{ lineIndex: 1, quantity: 1 }]
  });
  assert.equal(result.type, 'purchase_return');
  assert.equal(result.total, 1_000);
  assert.equal(result.totalCost, 1_000);
  assert.equal(result.stockMovementType, 'purchase_return');
});

test('multiple partial returns add up exactly to the original line amount', () => {
  const first = calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  });
  const second = calculateReturn({
    originalInvoice: saleInvoice,
    previousReturns: [{ items: first.lines }],
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  });
  const third = calculateReturn({
    originalInvoice: saleInvoice,
    previousReturns: [{ items: first.lines }, { items: second.lines }],
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.equal(first.total + second.total + third.total, 1_000);
  assert.equal(first.totalCost + second.totalCost + third.totalCost, 600);
});

test('a full return receives exact original line amount and cost', () => {
  const result = calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: [{ lineIndex: 0, quantity: 3 }]
  });
  assert.equal(result.total, 1_000);
  assert.equal(result.totalCost, 600);
});

test('enforces cumulative returned quantity across prior return records', () => {
  const previous = calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: [{ lineIndex: 0, quantity: 2 }]
  });
  assert.throws(() => calculateReturn({
    originalInvoice: saleInvoice,
    previousReturns: [{ items: previous.lines }],
    returnItems: [{ lineIndex: 0, quantity: 2 }]
  }), /exceeds_original_line/);
});

test('supports multiple returned lines and combines duplicate requests', () => {
  const result = calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: [
      { lineIndex: 0, quantity: 0.5 },
      { lineIndex: 0, quantity: 0.5 },
      { lineIndex: 1, quantity: 1 }
    ]
  });
  assert.equal(result.lines.length, 2);
  assert.equal(result.total, 1_333);
  assert.equal(result.totalCost, 800);
});

test('does not allow a return quantity greater than the original quantity', () => {
  assert.throws(() => calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: [{ lineIndex: 1, quantity: 2.1 }]
  }), /exceeds_original_line/);
});

test('rejects invalid invoice, line references and empty return items', () => {
  assert.throws(() => calculateReturn({ returnItems: [{ lineIndex: 0, quantity: 1 }] }));
  assert.throws(() => calculateReturn({
    originalInvoice: { ...saleInvoice, type: 'expense' },
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  }), /type/);
  assert.throws(() => calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: []
  }), /return_items_required/);
  assert.throws(() => calculateReturn({
    originalInvoice: saleInvoice,
    returnItems: [{ lineIndex: 99, quantity: 1 }]
  }), /line_reference/);
});

test('sale return requires the original historic cost snapshot', () => {
  const invoice = {
    ...saleInvoice,
    items: [{ productId: 'p1', quantity: 1, finalAmount: 100 }]
  };
  assert.throws(() => calculateReturn({
    originalInvoice: invoice,
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  }), /cost_snapshot_required/);
});

test('rejects zero, negative and over-precision quantities', () => {
  for (const quantity of [0, -1, 0.0000001]) {
    assert.throws(() => calculateReturn({
      originalInvoice: saleInvoice,
      returnItems: [{ lineIndex: 0, quantity }]
    }));
  }
});

test('rejects malformed previous return records', () => {
  assert.throws(() => calculateReturn({
    originalInvoice: saleInvoice,
    previousReturns: [{}],
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  }), /previous_return_record/);
});

test('does not mutate source invoice or prior returns', () => {
  const original = structuredClone(saleInvoice);
  const previous = [{ items: [{ lineIndex: 0, quantity: 1, amount: 333, costAmount: 200 }] }];
  const previousCopy = structuredClone(previous);
  calculateReturn({
    originalInvoice: saleInvoice,
    previousReturns: previous,
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.deepEqual(saleInvoice, original);
  assert.deepEqual(previous, previousCopy);
});


test('rejects altered prior return snapshots before calculating another return', () => {
  assert.throws(() => calculateReturn({
    originalInvoice: saleInvoice,
    previousReturns: [{
      items: [{ lineIndex: 0, quantity: 1, amount: 300, costAmount: 200 }]
    }],
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  }), /previous_return_snapshot_mismatch/);
});
