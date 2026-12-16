import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSupplier, normalizeStoreExpense, normalizeStaff,
  prepareIndependentPayment, prepareStaffTransaction, prepareStaffPersonalExpense
} from './operations-service.js';

const context = { storeId: 'a2b3c4d5-1111-4222-8333-123456789abc', role: 'owner' };
const target = 'd2b3c4d5-1111-4222-8333-123456789abc';
const commandId = '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';

test('normalizes supplier fields to the exact server contract', () => {
  assert.deepEqual(normalizeSupplier({name:'تأمین‌کننده',phone:'۱۲۳',address:'تهران'}), {
    name:'تأمین‌کننده',phone:'۱۲۳',address:'تهران',notes:null
  });
  assert.throws(() => normalizeSupplier({name:' '}), /supplier_name_required/);
});

test('normalizes store expense as an obligation without implying payment', () => {
  const expense = normalizeStoreExpense({
    title:'اجاره',category:'ثابت',amountToman:'۲۵٬۰۰۰٬۰۰۰',
    incurredAt:'2026-12-01T10:00:00.000Z'
  });
  assert.equal(expense.amount_toman,25_000_000);
  assert.equal(expense.payment_id,undefined);
  assert.throws(() => normalizeStoreExpense({title:'هزینه',amount:0,incurredAt:'2026-12-01'}),/positive/);
  assert.throws(() => normalizeStoreExpense({title:'هزینه',amount:100,incurredAt:'not-a-date'}),/invalid/);
});

test('normalizes staff identity and validates active flag', () => {
  assert.deepEqual(normalizeStaff({name:'کارمند',roleTitle:'فروشنده'}), {
    name:'کارمند',phone:null,role_title:'فروشنده',is_active:true
  });
  assert.throws(() => normalizeStaff({name:'کارمند',isActive:'yes'}),/boolean/);
});

test('prepares cleared cash payment for a store expense with separate command ID', () => {
  const command = prepareIndependentPayment(context,{
    targetType:'store_expense',targetId:target,amount:'۲۵۰۰',method:'cash',
    paidAt:'2026-12-01T10:00:00.000Z'
  },{commandId});
  assert.equal(command.entityTable,'independent_payment_commands');
  assert.equal(command.payload.id,commandId);
  assert.equal(command.payload.is_cleared,true);
  assert.equal(command.payload.target_type,'store_expense');
});

test('cheque payments remain pending and require cheque due date', () => {
  const command = prepareIndependentPayment(context,{
    targetType:'staff',targetId:target,amount:5000,method:'cheque',
    checkDueDate:'2026-12-31'
  },{commandId,checkIdempotencyKey:target});
  assert.equal(command.payload.is_cleared,false);
  assert.equal(command.payload.check_idempotency_key,target);
  assert.equal(command.payload.check_due_date,'2026-12-31');
  assert.throws(() => prepareIndependentPayment(context,{
    targetType:'staff',targetId:target,amount:5000,method:'cheque'
  },{commandId}),/check_due_date_required/);
});

test('rejects customer payment targets, unsupported methods and malformed IDs', () => {
  assert.throws(() => prepareIndependentPayment(context,{
    targetType:'customer',targetId:target,amount:100,method:'cash'
  }),/unsupported/);
  assert.throws(() => prepareIndependentPayment(context,{
    targetType:'staff',targetId:target,amount:100,method:'crypto'
  }),/invalid_payment_method/);
  assert.throws(() => prepareIndependentPayment(context,{
    targetType:'staff',targetId:' ',amount:100,method:'cash'
  }),/payment_target_id_required/);
});

test('rejects impossible cheque dates rather than rolling them into another month', () => {
  assert.throws(() => prepareIndependentPayment(context, {
    targetType:'staff', targetId:target, amount:100, method:'cheque',
    checkDueDate:'2026-02-31'
  }, {commandId}), /check_due_date_invalid/);
});

test('prepares offline append-only payroll obligations with stable command identity', () => {
  const command = prepareStaffTransaction(context, {
    staffId:target, entryType:'salary', amount:'۱۸٬۰۰۰٬۰۰۰',
    occurredAt:'2026-12-01T10:00:00.000Z', note:'حقوق آذر'
  }, {commandId});
  assert.equal(command.entityTable,'staff_transaction_commands');
  assert.equal(command.entityId,commandId);
  assert.equal(command.payload.id,commandId);
  assert.equal(command.payload.entry_type,'salary');
  assert.equal(command.payload.amount_toman,18_000_000);
  assert.equal(command.payload.staff_id,target);
});

test('rejects invalid payroll types and zero-value entries', () => {
  assert.throws(() => prepareStaffTransaction(context,{
    staffId:target,entryType:'payment',amount:100
  }),/invalid_staff_transaction_type/);
  assert.throws(() => prepareStaffTransaction(context,{
    staffId:target,entryType:'salary',amount:0
  }),/positive/);
});

test('blocks payroll obligation creation for cashier and observer roles', () => {
  for (const role of ['cashier','observer']) {
    assert.throws(() => prepareStaffTransaction({...context,role},{
      staffId:target,entryType:'salary',amount:100
    }),/payroll_role_requires_manager/);
  }
});

test('prepares informational staff personal expense commands separately from payroll', () => {
  const command = prepareStaffPersonalExpense(context,{
    staffId:target,staffNameSnapshot:'کارمند نمونه',title:'هزینه شخصی',
    amount:'۳۰۰٬۰۰۰',occurredAt:'2026-12-01T10:00:00.000Z',notes:'صرفاً جهت اطلاع'
  },{commandId});
  assert.equal(command.entityTable,'staff_personal_expense_commands');
  assert.equal(command.payload.staff_id,target);
  assert.equal(command.payload.staff_name_snapshot,'کارمند نمونه');
  assert.equal(command.payload.amount_toman,300_000);
  assert.equal(command.payload.title,'هزینه شخصی');
});

test('blocks staff personal expense entries for non-manager roles', () => {
  assert.throws(() => prepareStaffPersonalExpense({...context,role:'cashier'},{
    staffId:target,staffNameSnapshot:'کارمند',title:'یادداشت',amount:100
  }),/role_requires_manager/);
});
