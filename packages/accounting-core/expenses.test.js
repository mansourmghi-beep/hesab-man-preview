import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateExpensePosition, summarizeStoreExpenses } from './expenses.js';

const expense = { id: 'E1', category: 'rent', amount: 1_000, status: 'posted' };

test('expense creates an obligation but no automatic cash outflow', () => {
  const result = calculateExpensePosition({ expense });
  assert.equal(result.total, 1_000);
  assert.equal(result.clearedPayments, 0);
  assert.equal(result.outstanding, 1_000);
  assert.equal(result.status, 'unpaid');
});

test('only separately cleared payment documents reduce the expense balance', () => {
  const result = calculateExpensePosition({
    expense,
    payments: [
      { expenseId: 'E1', amount: 300, status: 'cleared', method: 'cash' },
      { expenseId: 'E1', amount: 200, status: 'pending', method: 'cheque' }
    ]
  });
  assert.equal(result.clearedPayments, 300);
  assert.equal(result.pendingChequePayments, 200);
  assert.equal(result.outstanding, 700);
  assert.equal(result.status, 'partially_paid');
});

test('cancelled and draft expenses do not create payable balances', () => {
  for (const status of ['cancelled', 'draft']) {
    const result = calculateExpensePosition({
      expense: { ...expense, status },
      payments: [{ expenseId: 'E1', amount: 100, status: 'cleared' }]
    });
    assert.equal(result.outstanding, 0);
    assert.equal(result.clearedPayments, 0);
    assert.equal(result.status, status);
  }
});

test('fully paid expense is settled', () => {
  const result = calculateExpensePosition({
    expense,
    payments: [{ expenseId: 'E1', amount: 1_000, status: 'cleared', method: 'transfer' }]
  });
  assert.equal(result.isSettled, true);
  assert.equal(result.outstanding, 0);
});

test('pending cheque cannot be treated as paid and cannot over-reserve expense', () => {
  assert.throws(() => calculateExpensePosition({
    expense,
    payments: [{ expenseId: 'E1', amount: 1_001, status: 'pending', method: 'cheque' }]
  }), /payments_exceed/);
});

test('rejects overpayment', () => {
  assert.throws(() => calculateExpensePosition({
    expense,
    payments: [{ expenseId: 'E1', amount: 1_001, status: 'cleared', method: 'cash' }]
  }), /payments_exceed/);
});

test('aggregates store expenses by category without counting pending cheques as paid', () => {
  const result = summarizeStoreExpenses([
    { expense, payments: [{ expenseId: 'E1', amount: 300, status: 'cleared' }] },
    { expense: { id: 'E2', category: 'utilities', amount: 500 }, payments: [] },
    { expense: { id: 'E3', category: 'rent', amount: 900, status: 'cancelled' }, payments: [] }
  ]);
  assert.equal(result.obligations, 1_500);
  assert.equal(result.paid, 300);
  assert.equal(result.outstanding, 1_200);
  assert.equal(result.categories.length, 2);
});

test('validates expense identity, category, amount and payment array', () => {
  assert.throws(() => calculateExpensePosition({ payments: [] }), /expense_required/);
  assert.throws(() => calculateExpensePosition({
    expense: { id: 'E', category: '', amount: 10 }
  }), /category_required/);
  assert.throws(() => calculateExpensePosition({
    expense: { id: 'E', category: 'other', amount: -1 }
  }), /not_be_negative/);
  assert.throws(() => calculateExpensePosition({ expense, payments: {} }), /must_be_array/);
});

test('rejects invalid payment states and zero payments', () => {
  assert.throws(() => calculateExpensePosition({
    expense, payments: [{ expenseId: 'E1', amount: 1, status: 'unknown' }]
  }), /payment_status/);
  assert.throws(() => calculateExpensePosition({
    expense, payments: [{ expenseId: 'E1', amount: 0, status: 'cleared' }]
  }), /must_be_positive/);
});
