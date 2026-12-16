import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLegacyInvoice } from './legacy-adapter.js';

test('adapts a legacy sale cart through the core and preserves numeric product IDs', () => {
  const cart = [{
    productId: 12, name: 'کالای آزمایشی',
    price: 2_000, costPrice: 1_000, qty: 3
  }];
  const result = prepareLegacyInvoice({
    type: 'sale', items: cart, invoiceDiscount: 500
  });
  assert.equal(result.subtotal, 6_000);
  assert.equal(result.discountAmount, 500);
  assert.equal(result.total, 5_500);
  assert.equal(result.costTotal, 3_000);
  assert.equal(result.items[0].productId, 12);
  assert.equal(result.items[0].costAmountSnapshot, 3_000);
  assert.equal(result.items[0].finalAmount, 5_500);
});

test('adapts a legacy purchase cart and retains discounted acquisition snapshot', () => {
  const result = prepareLegacyInvoice({
    type: 'purchase',
    items: [
      { productId: 7, name: 'کالا الف', price: 1_000, qty: 2 },
      { productId: 8, name: 'کالا ب', price: 2_000, qty: 1 }
    ],
    invoiceDiscount: 300
  });
  assert.equal(result.subtotal, 4_000);
  assert.equal(result.discountAmount, 300);
  assert.equal(result.total, 3_700);
  assert.equal(result.costTotal, 3_700);
  assert.equal(result.items.reduce((sum, item) => sum + item.costAmountSnapshot, 0), 3_700);
  assert.equal(result.items[0].costQuantitySnapshot, 2);
});

test('rejects invalid or incomplete legacy invoice rows', () => {
  assert.throws(() => prepareLegacyInvoice({ type: 'sale', items: [] }), /items_required/);
  assert.throws(() => prepareLegacyInvoice({
    type: 'sale',
    items: [{ productId: 1, name: 'کالا', price: 100, qty: 1 }]
  }), /invalid_toman_amount|amount_is_required/);
  assert.throws(() => prepareLegacyInvoice({
    type: 'purchase',
    items: [{ productId: 1, name: 'کالا', price: -1, qty: 1 }]
  }), /negative/);
});

test('does not mutate the source cart', () => {
  const cart = [{ productId: 1, name: 'کالا', price: 100, costPrice: 60, qty: 2 }];
  const snapshot = structuredClone(cart);
  prepareLegacyInvoice({ type: 'sale', items: cart });
  assert.deepEqual(cart, snapshot);
});

test('rejects unknown invoice type', () => {
  assert.throws(() => prepareLegacyInvoice({
    type: 'refund',
    items: [{ productId: 1, name: 'کالا', price: 100, qty: 1 }]
  }), /invoice_type/);
});
