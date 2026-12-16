import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateSupplierBalance } from './suppliers.js';

const purchases = [
  { id: 'P1', supplierId: 'SUP1', total: 1_000 },
  { id: 'P2', supplierId: 'SUP1', total: 2_000 },
  { id: 'PX', supplierId: 'SUP2', total: 9_000 }
];

test('calculates supplier payable from purchases, returns and cleared payments', () => {
  const result = calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: purchases,
    purchaseReturns: [{ id: 'R1', supplierId: 'SUP1', originalInvoiceId: 'P1', total: 200 }],
    payments: [{ id: 'PAY1', supplierId: 'SUP1', amount: 500, status: 'cleared', method: 'cash' }]
  });
  assert.equal(result.purchaseTotal, 3_000);
  assert.equal(result.purchaseReturnTotal, 200);
  assert.equal(result.netPurchases, 2_800);
  assert.equal(result.payableBalance, 2_300);
  assert.equal(result.status, 'payable');
});

test('pending cheque does not reduce supplier payable balance', () => {
  const result = calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: purchases,
    payments: [{ supplierId: 'SUP1', amount: 700, status: 'pending', method: 'cheque' }]
  });
  assert.equal(result.payableBalance, 3_000);
  assert.equal(result.pendingChequePayments, 700);
});

test('bounced and cancelled payments do not count as paid', () => {
  const result = calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: purchases,
    payments: [
      { supplierId: 'SUP1', amount: 100, status: 'bounced', method: 'cheque' },
      { supplierId: 'SUP1', amount: 200, status: 'cancelled', method: 'cash' }
    ]
  });
  assert.equal(result.clearedPayments, 0);
  assert.equal(result.bouncedPayments, 100);
  assert.equal(result.payableBalance, 3_000);
});

test('ignores other suppliers and draft/cancelled purchase records', () => {
  const result = calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: [
      ...purchases,
      { id: 'D1', supplierId: 'SUP1', total: 5_000, status: 'draft' },
      { id: 'C1', supplierId: 'SUP1', total: 6_000, status: 'cancelled' }
    ],
    payments: [{ supplierId: 'SUP2', amount: 8_000, status: 'cleared' }]
  });
  assert.equal(result.purchaseTotal, 3_000);
  assert.equal(result.payableBalance, 3_000);
});

test('reports supplier credit when cleared payments exceed net purchases', () => {
  const result = calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: purchases.slice(0, 1),
    payments: [{ supplierId: 'SUP1', amount: 1_200, status: 'cleared', method: 'transfer' }]
  });
  assert.equal(result.payableBalance, 0);
  assert.equal(result.supplierCredit, 200);
  assert.equal(result.status, 'credit');
});

test('rejects returns not linked to an included original purchase invoice', () => {
  assert.throws(() => calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: purchases,
    purchaseReturns: [{ supplierId: 'SUP1', originalInvoiceId: 'missing', total: 100 }]
  }), /original_invoice_not_found/);
});

test('rejects total returns exceeding total purchases', () => {
  assert.throws(() => calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: purchases.slice(0, 1),
    purchaseReturns: [{ supplierId: 'SUP1', originalInvoiceId: 'P1', total: 1_001 }]
  }), /returns_exceed/);
});

test('validates required supplier and array inputs', () => {
  assert.throws(() => calculateSupplierBalance({ purchaseInvoices: [] }), /supplier_id_required/);
  assert.throws(() => calculateSupplierBalance({ supplierId: 'SUP1', payments: {} }), /must_be_array/);
});


test('caps cumulative returns against each original purchase invoice', () => {
  assert.throws(() => calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: purchases.slice(0, 2),
    purchaseReturns: [
      { supplierId: 'SUP1', originalInvoiceId: 'P1', total: 700 },
      { supplierId: 'SUP1', originalInvoiceId: 'P1', total: 400 }
    ]
  }), /exceed_original_invoice/);
});
