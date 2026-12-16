import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateStaffPosition, summarizeStaffPayroll } from './staff.js';

test('calculates salary, commission, deduction and cleared payment separately', () => {
  const result = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [
      { staffId: 'EMP1', type: 'salary', amount: 2_000 },
      { staffId: 'EMP1', type: 'commission', amount: 500 },
      { staffId: 'EMP1', type: 'deduction', amount: 200 }
    ],
    payments: [{ staffId: 'EMP1', amount: 1_000, status: 'cleared', method: 'transfer' }]
  });
  assert.equal(result.grossEarnings, 2_500);
  assert.equal(result.deductions, 200);
  assert.equal(result.netPayable, 2_300);
  assert.equal(result.clearedPayments, 1_000);
  assert.equal(result.payableBalance, 1_300);
});

test('pending staff payment is not treated as paid', () => {
  const result = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [{ staffId: 'EMP1', type: 'salary', amount: 1_000 }],
    payments: [{ staffId: 'EMP1', amount: 400, status: 'pending', method: 'cheque' }]
  });
  assert.equal(result.clearedPayments, 0);
  assert.equal(result.pendingPayments, 400);
  assert.equal(result.payableBalance, 1_000);
});

test('excess cleared payment is tracked as staff advance', () => {
  const result = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [{ staffId: 'EMP1', type: 'salary', amount: 500 }],
    payments: [{ staffId: 'EMP1', amount: 700, status: 'cleared', method: 'cash' }]
  });
  assert.equal(result.payableBalance, 0);
  assert.equal(result.advanceBalance, 200);
  assert.equal(result.status, 'advance');
});

test('draft and cancelled payroll transactions are ignored', () => {
  const result = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [
      { staffId: 'EMP1', type: 'salary', amount: 500 },
      { staffId: 'EMP1', type: 'bonus', amount: 300, status: 'draft' },
      { staffId: 'EMP1', type: 'salary', amount: 100, status: 'cancelled' }
    ]
  });
  assert.equal(result.grossEarnings, 500);
});

test('staff personal expenses are informational and excluded from payroll', () => {
  const result = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [{ staffId: 'EMP1', type: 'salary', amount: 1_000 }],
    personalExpenses: [
      { staffId: 'EMP1', amount: 250, description: 'personal item' },
      { staffId: 'EMP1', amount: 100, description: 'meal' }
    ]
  });
  assert.equal(result.personalExpenseTotal, 350);
  assert.equal(result.personalExpenseCount, 2);
  assert.equal(result.netPayable, 1_000);
  assert.equal(result.personalExpensesAffectPayroll, false);
});

test('ignores records belonging to other employees', () => {
  const result = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [{ staffId: 'EMP2', type: 'salary', amount: 10_000 }],
    payments: [{ staffId: 'EMP2', amount: 5_000, status: 'cleared' }]
  });
  assert.equal(result.grossEarnings, 0);
  assert.equal(result.clearedPayments, 0);
});

test('rejects deductions exceeding earnings', () => {
  assert.throws(() => calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [
      { staffId: 'EMP1', type: 'salary', amount: 100 },
      { staffId: 'EMP1', type: 'deduction', amount: 101 }
    ]
  }), /deductions_exceed/);
});

test('rejects invalid staff transaction and payment data', () => {
  assert.throws(() => calculateStaffPosition({ transactions: [] }), /staff_id_required/);
  assert.throws(() => calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [{ staffId: 'EMP1', type: 'other', amount: 100 }]
  }), /transaction_type/);
  assert.throws(() => calculateStaffPosition({
    staffId: 'EMP1',
    payments: [{ staffId: 'EMP1', amount: 100, status: 'unknown' }]
  }), /payment_status/);
});

test('summarizes payroll positions and staff advances', () => {
  const first = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [{ staffId: 'EMP1', type: 'salary', amount: 1_000 }],
    payments: [{ staffId: 'EMP1', amount: 400, status: 'cleared' }]
  });
  const second = calculateStaffPosition({
    staffId: 'EMP2',
    transactions: [{ staffId: 'EMP2', type: 'salary', amount: 500 }],
    payments: [{ staffId: 'EMP2', amount: 600, status: 'cleared' }]
  });
  const total = summarizeStaffPayroll([first, second]);
  assert.equal(total.grossEarnings, 1_500);
  assert.equal(total.netPayable, 1_500);
  assert.equal(total.clearedPayments, 1_000);
  assert.equal(total.payableBalance, 600);
  assert.equal(total.advanceBalance, 100);
});
