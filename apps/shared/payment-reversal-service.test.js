import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePaymentReversalCommand } from './payment-reversal-service.js';

const context={
  storeId:'a2b3c4d5-1111-4222-8333-123456789abc',
  deviceId:'b2b3c4d5-1111-4222-8333-123456789abc',
  userId:'c2b3c4d5-1111-4222-8333-123456789abc',
  role:'owner'
};
const paymentId='d2b3c4d5-1111-4222-8333-123456789abc';

test('prepares an immutable idempotent reversal request with a reason',()=>{
  const command=preparePaymentReversalCommand(context,{paymentId,reason:'ثبت اشتباه دریافت'},{
    createId:()=> 'e2b3c4d5-1111-4222-8333-123456789abc'
  });
  assert.equal(command.paymentId,paymentId);
  assert.equal(command.reason,'ثبت اشتباه دریافت');
  assert.equal(command.commandId,'e2b3c4d5-1111-4222-8333-123456789abc');
  assert.equal(Object.isFrozen(command),true);
});

test('rejects reversal requests from non-manager roles',()=>{
  assert.throws(()=>preparePaymentReversalCommand({...context,role:'cashier'},{paymentId,reason:'اشتباه'}),/manager_role_required/);
});

test('requires a valid payment UUID and a non-empty reason',()=>{
  assert.throws(()=>preparePaymentReversalCommand(context,{paymentId:'bad-id',reason:'اشتباه'}),/payment_id_must_be_uuid/);
  assert.throws(()=>preparePaymentReversalCommand(context,{paymentId,reason:'  '}),/payment_reversal_reason_required/);
});

test('limits reversal reason to 500 characters',()=>{
  assert.throws(()=>preparePaymentReversalCommand(context,{paymentId,reason:'x'.repeat(501)}),/payment_reversal_reason_too_long/);
});
