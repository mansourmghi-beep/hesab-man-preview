/**
 * Append-only, idempotent reversal requests for cleared invoice payments.
 * The server owns the reversal ledger entry and settlement recalculation.
 */
import { listLocalEntities } from './offline-repository.js';
import {
  enqueuePaymentReversal, listPaymentReversalCommands, createSyncUuid
} from './sync-queue.js';

const MANAGER_ROLES=new Set(['owner','admin','manager']);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredText(value,field){
  const result=String(value??'').trim();
  if(!result)throw new TypeError(field+'_required');
  return result;
}

export function preparePaymentReversalCommand(context,{paymentId,reason}={}, {createId=createSyncUuid}={}) {
  const storeId=requiredText(context?.storeId,'context_store_id');
  const deviceId=requiredText(context?.deviceId,'context_device_id');
  const actorId=requiredText(context?.userId,'context_user_id');
  if(!MANAGER_ROLES.has(context?.role))throw new Error('manager_role_required');
  const id=requiredText(paymentId,'payment_id');
  if(!UUID.test(id))throw new TypeError('payment_id_must_be_uuid');
  const note=requiredText(reason,'payment_reversal_reason');
  if(note.length>500)throw new RangeError('payment_reversal_reason_too_long');
  return Object.freeze({
    commandId:createId(),storeId,deviceId,actorId,paymentId:id,reason:note,
    createdAt:new Date().toISOString()
  });
}

export async function reverseInvoicePayment(context,input={},options={}) {
  const command=preparePaymentReversalCommand(context,input,options);
  const queueOptions=options.db?{db:options.db}:{};
  const [paymentRows,checkRows,existingReversals,pendingCommands]=await Promise.all([
    listLocalEntities({storeId:command.storeId,entityTable:'payments'},{db:options.db}),
    listLocalEntities({storeId:command.storeId,entityTable:'checks'},{db:options.db}),
    listLocalEntities({storeId:command.storeId,entityTable:'payments'},{db:options.db}),
    listPaymentReversalCommands({storeId:command.storeId,paymentId:command.paymentId},{db:options.db})
  ]);
  const paymentRow=paymentRows.find(row=>String(row.payload?.id)===command.paymentId&&!row.deleted);
  const payment=paymentRow?.payload;
  if(!payment)throw new Error('payment_not_found_locally');
  if(payment.payment_kind==='reversal'||payment.reversal_of_payment_id)throw new Error('cannot_reverse_a_reversal');
  if(existingReversals.some(row=>!row.deleted&&String(row.payload?.reversal_of_payment_id)===command.paymentId)) {
    throw new Error('payment_already_reversed');
  }
  if(pendingCommands.some(item=>['pending','sending'].includes(item.status))) {
    throw new Error('payment_reversal_already_queued');
  }
  if(payment.method==='cheque') {
    const check=checkRows.find(row=>!row.deleted&&String(row.payload?.payment_id)===command.paymentId)?.payload;
    if(check?.status!=='cleared')throw new Error('cheque_must_be_cleared_before_reversal');
  } else if(payment.is_cleared!==true) {
    throw new Error('payment_not_cleared');
  }
  const queued=await enqueuePaymentReversal(command,queueOptions);
  return Object.freeze({
    paymentId:command.paymentId,commandId:queued.commandId,
    status:'pending',queued:true,reason:command.reason
  });
}
