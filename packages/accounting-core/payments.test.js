import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePaymentStatus } from './payments.js';

test('marks a fully paid cash sale as settled', () => {
  const result = calculatePaymentStatus({
    type: 'sale',
    invoiceTotal: 125000,
    payments: [{ method: 'cash', amount: 125000 }]
  });
  assert.equal(result.clearedAmount, 125000);
  assert.equal(result.remainingToSettle, 0);
  assert.equal(result.isSettled, true);
  assert.equal(result.status, 'settled');
});

test('tracks a partially paid invoice and its remaining balance', () => {
  const result = calculatePaymentStatus({
    type: 'sale',
    invoiceTotal: 100000,
    payments: [
      { method: 'cash', amount: 30000 },
      { method: 'card', amount: 20000 }
    ]
  });
  assert.equal(result.clearedAmount, 50000);
  assert.equal(result.remainingToSettle, 50000);
  assert.equal(result.uncommittedBalance, 50000);
  assert.equal(result.status, 'partially_paid');
});

test('supports multiple payments against one purchase invoice', () => {
  const result = calculatePaymentStatus({
    type: 'purchase',
    invoiceTotal: 200000,
    payments: [
      { method: 'cash', amount: 50000 },
      { method: 'transfer', amount: 25000 },
      { method: 'card', amount: 25000 }
    ]
  });
  assert.equal(result.clearedAmount, 100000);
  assert.equal(result.remainingToSettle, 100000);
  assert.equal(result.byMethod.cash, 50000);
  assert.equal(result.byMethod.transfer, 25000);
});

test('does not count a pending purchase cheque as paid or settled', () => {
  const result = calculatePaymentStatus({
    type: 'purchase',
    invoiceTotal: 100000,
    payments: [
      { method: 'cash', amount: 40000, status: 'cleared' },
      { method: 'cheque', amount: 60000, status: 'pending' }
    ]
  });
  assert.equal(result.clearedAmount, 40000);
  assert.equal(result.pendingChequeAmount, 60000);
  assert.equal(result.remainingToSettle, 60000);
  assert.equal(result.uncommittedBalance, 0);
  assert.equal(result.isSettled, false);
});

test('counts a cheque only after it clears', () => {
  const result = calculatePaymentStatus({
    type: 'purchase',
    invoiceTotal: 90000,
    payments: [{ method: 'cheque', amount: 90000, status: 'cleared' }]
  });
  assert.equal(result.clearedAmount, 90000);
  assert.equal(result.byMethod.chequeCleared, 90000);
  assert.equal(result.isSettled, true);
});

test('releases a bounced cheque from the reserved balance without counting it paid', () => {
  const result = calculatePaymentStatus({
    type: 'purchase',
    invoiceTotal: 100000,
    payments: [
      { method: 'cash', amount: 20000, status: 'cleared' },
      { method: 'cheque', amount: 50000, status: 'bounced' }
    ]
  });
  assert.equal(result.clearedAmount, 20000);
  assert.equal(result.bouncedAmount, 50000);
  assert.equal(result.remainingToSettle, 80000);
  assert.equal(result.uncommittedBalance, 80000);
});

test('rejects cheque payments on retail sales', () => {
  assert.throws(() => calculatePaymentStatus({
    type: 'sale',
    invoiceTotal: 10000,
    payments: [{ method: 'cheque', amount: 10000, status: 'pending' }]
  }), /cheque_not_allowed_for_retail_sales/);
});

test('rejects payments whose cleared and pending amounts exceed invoice total', () => {
  assert.throws(() => calculatePaymentStatus({
    type: 'purchase',
    invoiceTotal: 100000,
    payments: [
      { method: 'cash', amount: 70000 },
      { method: 'cheque', amount: 40000, status: 'pending' }
    ]
  }), /payments_exceed_invoice_total/);
});

test('rejects invalid methods, statuses, negative and zero amounts', () => {
  assert.throws(() => calculatePaymentStatus({
    type: 'sale', invoiceTotal: 1000,
    payments: [{ method: 'crypto', amount: 1000 }]
  }), /invalid_payment_method/);
  assert.throws(() => calculatePaymentStatus({
    type: 'purchase', invoiceTotal: 1000,
    payments: [{ method: 'cash', amount: 1000, status: 'unknown' }]
  }), /invalid_payment_status/);
  assert.throws(() => calculatePaymentStatus({
    type: 'sale', invoiceTotal: 1000,
    payments: [{ method: 'cash', amount: -1 }]
  }), /must_not_be_negative/);
  assert.throws(() => calculatePaymentStatus({
    type: 'sale', invoiceTotal: 1000,
    payments: [{ method: 'cash', amount: 0 }]
  }), /must_be_positive/);
});

test('validates invoice total and payment collection', () => {
  assert.throws(() => calculatePaymentStatus({
    type: 'sale', invoiceTotal: -1, payments: []
  }), /must_not_be_negative/);
  assert.throws(() => calculatePaymentStatus({
    type: 'sale', invoiceTotal: 1000, payments: {}
  }), /payments_must_be_array/);
  assert.throws(() => calculatePaymentStatus({
    type: 'unknown', invoiceTotal: 1000, payments: []
  }), /invoice_type_must_be_sale_or_purchase/);
});

test('an unpaid invoice remains unpaid when there are no cleared payments', () => {
  const result = calculatePaymentStatus({
    type: 'purchase',
    invoiceTotal: 45000,
    payments: [{ method: 'cheque', amount: 45000, status: 'pending' }]
  });
  assert.equal(result.clearedAmount, 0);
  assert.equal(result.remainingToSettle, 45000);
  assert.equal(result.status, 'unpaid');
  assert.equal(result.isSettled, false);
});
