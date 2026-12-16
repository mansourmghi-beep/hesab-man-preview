import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateInvoice } from './invoices.js';

const saleItems = [
  { productId: 'p-1', productName: 'کالا یک', quantity: 2, unitPrice: 1500, costPrice: 900 },
  { productId: 'p-2', productName: 'کالا دو', quantity: 1, unitPrice: 2000, costPrice: 1200 }
];

test('calculates sale invoice and preserves historic cost snapshots', () => {
  const result = calculateInvoice({ type: 'sale', items: saleItems });
  assert.equal(result.subtotal, 5000);
  assert.equal(result.total, 5000);
  assert.equal(result.lines[0].costPriceSnapshot, 900);
  assert.equal(result.lines[0].costAmountSnapshot, 1800);
  assert.equal(result.lines[0].productNameSnapshot, 'کالا یک');
});

test('calculates purchase invoice with whole-invoice discount', () => {
  const result = calculateInvoice({
    type: 'purchase',
    items: [
      { productId: 'p-1', productName: 'کالا یک', quantity: 2, unitPrice: 1000 },
      { productId: 'p-2', productName: 'کالا دو', quantity: 1, unitPrice: 2000 }
    ],
    invoiceDiscount: 300
  });
  assert.equal(result.subtotal, 4000);
  assert.equal(result.total, 3700);
  assert.equal(result.lines.reduce((sum, line) => sum + line.costAmountSnapshot, 0), 3700);
  assert.equal(result.lines.reduce((sum, line) => sum + line.costQuantitySnapshot, 0), 3);
});

test('combines line and invoice discounts for sale and purchase', () => {
  for (const type of ['sale', 'purchase']) {
    const result = calculateInvoice({
      type,
      items: [{ productId: 'p-1', productName: 'کالا', quantity: 2, unitPrice: 1000,
        lineDiscount: 100, ...(type === 'sale' ? { costPrice: 600 } : {}) }],
      invoiceDiscount: 100
    });
    assert.equal(result.lineDiscountTotal, 100);
    assert.equal(result.invoiceDiscount, 100);
    assert.equal(result.total, 1800);
  }
});

test('allocates invoice discount exactly across multiple purchase lines', () => {
  const result = calculateInvoice({
    type: 'purchase',
    items: [
      { productId: 'a', productName: 'الف', quantity: 1, unitPrice: 100 },
      { productId: 'b', productName: 'ب', quantity: 1, unitPrice: 100 },
      { productId: 'c', productName: 'پ', quantity: 1, unitPrice: 100 }
    ],
    invoiceDiscount: 2
  });
  assert.equal(result.lines.reduce((sum, line) => sum + line.invoiceDiscountShare, 0), 2);
  assert.equal(result.total, 298);
});

test('supports fractional quantity only when line amount is exact Toman', () => {
  const result = calculateInvoice({
    type: 'purchase',
    items: [{ productId: 'kg-1', productName: 'کالای وزنی', quantity: 1.5, unitPrice: 200 }]
  });
  assert.equal(result.total, 300);
  assert.equal(result.lines[0].costQuantitySnapshot, 1.5);
});

test('rejects invalid invoice type, empty items and missing product identity', () => {
  assert.throws(() => calculateInvoice({ type: 'return', items: saleItems }), /invoice_type/);
  assert.throws(() => calculateInvoice({ type: 'sale', items: [] }), /items_required/);
  assert.throws(() => calculateInvoice({
    type: 'purchase', items: [{ productName: 'کالا', quantity: 1, unitPrice: 10 }]
  }), /product_id_required/);
});

test('sale requires a valid historic cost price', () => {
  assert.throws(() => calculateInvoice({
    type: 'sale',
    items: [{ productId: 'p', productName: 'کالا', quantity: 1, unitPrice: 100 }]
  }));
  assert.throws(() => calculateInvoice({
    type: 'sale',
    items: [{ productId: 'p', productName: 'کالا', quantity: 1, unitPrice: 100, costPrice: -1 }]
  }), /cost_price_must_not_be_negative/);
});

test('rejects negative prices, zero quantity and fractional Toman line totals', () => {
  assert.throws(() => calculateInvoice({
    type: 'purchase', items: [{ productId: 'p', productName: 'کالا', quantity: 1, unitPrice: -1 }]
  }), /unit_price_must_not_be_negative/);
  assert.throws(() => calculateInvoice({
    type: 'purchase', items: [{ productId: 'p', productName: 'کالا', quantity: 0, unitPrice: 100 }]
  }), /invalid_quantity/);
  assert.throws(() => calculateInvoice({
    type: 'purchase', items: [{ productId: 'p', productName: 'کالا', quantity: 0.5, unitPrice: 1 }]
  }), /line_amount_must_be_safe_integer/);
});

test('rejects discounts greater than permitted amounts', () => {
  assert.throws(() => calculateInvoice({
    type: 'purchase',
    items: [{ productId: 'p', productName: 'کالا', quantity: 1, unitPrice: 100 }],
    invoiceDiscount: 101
  }), /invoice_discount_exceeds/);
  assert.throws(() => calculateInvoice({
    type: 'sale',
    items: [{ productId: 'p', productName: 'کالا', quantity: 1, unitPrice: 100,
      costPrice: 50, lineDiscount: 101 }]
  }), /line_discount_exceeds/);
});

test('does not mutate source invoice items', () => {
  const input = structuredClone(saleItems);
  const before = structuredClone(input);
  calculateInvoice({ type: 'sale', items: input });
  assert.deepEqual(input, before);
});
