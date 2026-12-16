import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLegacyInvoice, calculateLegacyPaymentStatus } from './legacy-adapter.js';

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

test('applies both per-line and whole-invoice discounts to legacy invoice rows', () => {
  const result = prepareLegacyInvoice({
    type: 'sale',
    items: [
      { productId: 31, name: 'کالای تخفیف‌دار', price: 2_000, costPrice: 1_000, qty: 2, lineDiscount: 500 },
      { productId: 32, name: 'کالای دوم', price: 1_000, costPrice: 500, qty: 1, lineDiscount: 0 }
    ],
    invoiceDiscount: 300
  });
  assert.equal(result.subtotal, 5_000);
  assert.equal(result.lineDiscountTotal, 500);
  assert.equal(result.invoiceDiscount, 300);
  assert.equal(result.totalDiscount, 800);
  assert.equal(result.total, 4_200);
  assert.equal(result.items[0].lineDiscount, 500);
  assert.equal(result.items[0].finalAmount + result.items[1].finalAmount, 4_200);
});

test('rejects invalid or incomplete legacy invoice rows', () => {
  assert.throws(() => prepareLegacyInvoice({ type: 'sale', items: [] }), /items_required/);
  assert.throws(() => prepareLegacyInvoice({
    type: 'sale',
    items: [{ productId: 1, name: 'کالا', price: 'نامعتبر', qty: 1 }]
  }), /invalid_toman_amount/);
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


test('legacy sale settlement counts cleared payment documents', () => {
  const result = calculateLegacyPaymentStatus({
    invoice: { id: 11, type: 'sale', total: 10_000, paidAmount: 10_000 },
    paymentDocuments: [
      { id: 1, invoiceId: 11, method: 'cash', amount: 4_000 },
      { id: 2, invoiceId: 11, method: 'card2card', amount: 6_000 }
    ]
  });
  assert.equal(result.isSettled, true);
  assert.equal(result.clearedAmount, 10_000);
});

test('legacy purchase cheque is pending unless explicitly cleared', () => {
  const result = calculateLegacyPaymentStatus({
    invoice: { id: 12, type: 'purchase', total: 10_000, paidAmount: 7_000 },
    paymentDocuments: [
      { id: 3, invoiceId: 12, method: 'cash', amount: 5_000 },
      { id: 4, invoiceId: 12, method: 'check', amount: 2_000 }
    ]
  });
  assert.equal(result.clearedAmount, 5_000);
  assert.equal(result.pendingChequeAmount, 2_000);
  assert.equal(result.isSettled, false);
});

test('legacy partial receipt does not settle a sale invoice', () => {
  const result = calculateLegacyPaymentStatus({
    invoice: { id: 13, type: 'sale', total: 10_000, paidAmount: 3_000, payMethod: 'credit' },
    paymentDocuments: []
  });
  assert.equal(result.clearedAmount, 3_000);
  assert.equal(result.remainingToSettle, 7_000);
  assert.equal(result.isSettled, false);
});

test('legacy adapter rejects cheque on retail sale', () => {
  assert.throws(() => calculateLegacyPaymentStatus({
    invoice: { id: 14, type: 'sale', total: 1_000 },
    paymentDocuments: [{ invoiceId: 14, method: 'check', amount: 1_000 }]
  }), /cheque_not_allowed_for_retail_sales/);
});


test('legacy settlement excludes reversed receipts and normalizes returned checks', () => {
  const result=calculateLegacyPaymentStatus({
    invoice:{id:21,type:'purchase',total:10000,paidAmount:0},
    paymentDocuments:[
      {id:21,invoiceId:21,method:'cash',amount:4000,status:'reversed'},
      {id:22,invoiceId:21,method:'card',amount:3000,status:'paid'},
      {id:23,invoiceId:21,method:'check',amount:3000,status:'returned'}
    ]
  });
  assert.equal(result.clearedAmount,3000);
  assert.equal(result.bouncedAmount,3000);
  assert.equal(result.isSettled,false);
});

test('legacy settlement safely maps unknown historical methods without changing cleared amount', () => {
  const result=calculateLegacyPaymentStatus({
    invoice:{id:22,type:'purchase',total:5000,paidAmount:5000},
    paymentDocuments:[{id:24,invoiceId:22,method:'other',amount:5000,status:'paid'}]
  });
  assert.equal(result.clearedAmount,5000);
  assert.equal(result.isSettled,true);
});
