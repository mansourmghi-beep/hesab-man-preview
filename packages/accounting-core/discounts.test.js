import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateInvoiceDiscount,
  calculateLineDiscount
} from './discounts.js';

test('calculates a line amount and fixed line discount', () => {
  assert.deepEqual(calculateLineDiscount({
    quantity: 3, unitPrice: 1000, lineDiscount: 500
  }), {
    grossAmount: 3000,
    lineDiscount: 500,
    netBeforeInvoiceDiscount: 2500
  });
});

test('calculates invoice-wide discount for a sale or purchase invoice', () => {
  const result = calculateInvoiceDiscount({
    items: [
      { id: 'a', quantity: 2, unitPrice: 1000 },
      { id: 'b', quantity: 1, unitPrice: 3000 }
    ],
    invoiceDiscount: 1000
  });

  assert.equal(result.subtotal, 5000);
  assert.equal(result.lineDiscountTotal, 0);
  assert.equal(result.invoiceDiscount, 1000);
  assert.equal(result.totalDiscount, 1000);
  assert.equal(result.total, 4000);
  assert.equal(result.lines.reduce((sum, line) => sum + line.invoiceDiscountShare, 0), 1000);
});

test('combines line discounts and whole-invoice discount', () => {
  const result = calculateInvoiceDiscount({
    items: [
      { quantity: 1, unitPrice: 5000, lineDiscount: 500 },
      { quantity: 2, unitPrice: 2000, lineDiscount: 500 }
    ],
    invoiceDiscount: 600
  });

  assert.equal(result.subtotal, 9000);
  assert.equal(result.lineDiscountTotal, 1000);
  assert.equal(result.totalDiscount, 1600);
  assert.equal(result.total, 7400);
  assert.equal(result.lines.reduce((sum, line) => sum + line.finalAmount, 0), 7400);
});

test('supports zero and maximum valid discounts', () => {
  const noDiscount = calculateInvoiceDiscount({
    items: [{ quantity: 1, unitPrice: 2500 }]
  });
  assert.equal(noDiscount.total, 2500);
  assert.equal(noDiscount.lines[0].invoiceDiscountShare, 0);

  const fullDiscount = calculateInvoiceDiscount({
    items: [{ quantity: 1, unitPrice: 2500, lineDiscount: 500 }],
    invoiceDiscount: 2000
  });
  assert.equal(fullDiscount.total, 0);
  assert.equal(fullDiscount.totalDiscount, 2500);
});

test('allocates rounding remainder without losing any Toman', () => {
  const result = calculateInvoiceDiscount({
    items: [
      { quantity: 1, unitPrice: 1 },
      { quantity: 1, unitPrice: 1 },
      { quantity: 1, unitPrice: 1 }
    ],
    invoiceDiscount: 2
  });

  assert.deepEqual(result.lines.map(line => line.invoiceDiscountShare), [0, 0, 2]);
  assert.equal(result.lines.reduce((sum, line) => sum + line.invoiceDiscountShare, 0), 2);
  assert.equal(result.total, 1);
});

test('preserves zero-net lines while allocating discount to positive lines', () => {
  const result = calculateInvoiceDiscount({
    items: [
      { quantity: 1, unitPrice: 100, lineDiscount: 100 },
      { quantity: 1, unitPrice: 300 }
    ],
    invoiceDiscount: 100
  });

  assert.deepEqual(result.lines.map(line => line.invoiceDiscountShare), [0, 100]);
  assert.deepEqual(result.lines.map(line => line.finalAmount), [0, 200]);
});

test('rejects invalid quantities, prices, and negative discounts', () => {
  assert.throws(() => calculateLineDiscount({ quantity: 0, unitPrice: 100 }));
  assert.throws(() => calculateLineDiscount({ quantity: -1, unitPrice: 100 }));
  assert.throws(() => calculateLineDiscount({ quantity: 1, unitPrice: -100 }));
  assert.throws(() => calculateLineDiscount({ quantity: 1, unitPrice: 100, lineDiscount: -1 }));
  assert.throws(() => calculateInvoiceDiscount({
    items: [{ quantity: 1, unitPrice: 100 }],
    invoiceDiscount: -1
  }));
});

test('rejects discounts greater than the permitted line or invoice amount', () => {
  assert.throws(() => calculateLineDiscount({
    quantity: 1, unitPrice: 100, lineDiscount: 101
  }));
  assert.throws(() => calculateInvoiceDiscount({
    items: [{ quantity: 1, unitPrice: 100 }],
    invoiceDiscount: 101
  }));
  assert.throws(() => calculateInvoiceDiscount({
    items: [{ quantity: 1, unitPrice: 100, lineDiscount: 100 }],
    invoiceDiscount: 1
  }));
});

test('rejects empty invoices and fractional-Toman line totals', () => {
  assert.throws(() => calculateInvoiceDiscount({ items: [] }));
  assert.throws(() => calculateInvoiceDiscount({
    items: [{ quantity: 0.5, unitPrice: 1 }]
  }));
});

test('keeps safe integer Toman totals', () => {
  assert.throws(() => calculateLineDiscount({
    quantity: 2, unitPrice: Number.MAX_SAFE_INTEGER
  }));
});
