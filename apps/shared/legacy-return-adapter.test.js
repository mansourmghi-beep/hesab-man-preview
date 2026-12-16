import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLegacyReturn } from './legacy-return-adapter.js';

const sale = {
  id: 21, type: 'sale', discountAmount: 1_000,
  items: [
    { productId: 1, name: 'کالای الف', price: 2_000, costPrice: 1_000, qty: 2 },
    { productId: 2, name: 'کالای ب', price: 1_000, costPrice: 500, qty: 1 }
  ]
};

test('converts a legacy sale return through core using discounted original line values', () => {
  const result = prepareLegacyReturn({
    originalInvoice: sale,
    requestedItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.equal(result.type, 'saleReturn');
  assert.equal(result.originalInvoiceId, 21);
  assert.equal(result.total, 1_500);
  assert.equal(result.costTotal, 1_000);
  assert.equal(result.profitAmount, 500);
  assert.equal(result.items[0].lineIndex, 0);
});

test('reconstructs previous legacy returns without line indexes', () => {
  const result = prepareLegacyReturn({
    originalInvoice: sale,
    previousReturns: [{
      items: [{ productId: 1, qty: 1 }]
    }],
    requestedItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.equal(result.total, 1_500);
  assert.equal(result.items[0].qty, 1);
});

test('prevents cumulative returns above original quantity', () => {
  assert.throws(() => prepareLegacyReturn({
    originalInvoice: sale,
    previousReturns: [{ items: [{ productId: 1, qty: 2 }] }],
    requestedItems: [{ lineIndex: 0, quantity: 1 }]
  }), /exceeds_original_line/);
});

test('maps duplicate product legacy returns across their original lines', () => {
  const invoice = {
    id: 22, type: 'purchase',
    items: [
      { productId: 9, name: 'کالا', price: 100, qty: 2 },
      { productId: 9, name: 'کالا', price: 200, qty: 3 }
    ]
  };
  const result = prepareLegacyReturn({
    originalInvoice: invoice,
    previousReturns: [{ items: [{ productId: 9, qty: 2 }] }],
    requestedItems: [{ lineIndex: 1, quantity: 1 }]
  });
  assert.equal(result.total, 200);
  assert.equal(result.type, 'purchaseReturn');
});

test('rejects sale invoices without a historic cost snapshot', () => {
  assert.throws(() => prepareLegacyReturn({
    originalInvoice: {
      id: 23, type: 'sale',
      items: [{ productId: 1, name: 'کالا', price: 100, qty: 1 }]
    },
    requestedItems: [{ lineIndex: 0, quantity: 1 }]
  }), /cost_snapshot_missing/);
});

test('does not mutate original invoice or earlier return records', () => {
  const original = structuredClone(sale);
  const previous = [{ items: [{ productId: 1, qty: 1 }] }];
  const previousCopy = structuredClone(previous);
  prepareLegacyReturn({
    originalInvoice: sale,
    previousReturns: previous,
    requestedItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.deepEqual(sale, original);
  assert.deepEqual(previous, previousCopy);
});
