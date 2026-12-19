import { createSyncUuid } from './sync-queue.js';
import { saveLocalEntityBatch, saveLocalEntity, listLocalEntities, getLocalEntity, updateLocalEntityMetadata, applyRemoteChanges, captureAndSaveStockPostIntent } from './offline-repository.js';
import { getProductInventory } from './stock-service.js';
import { syncWithSupabase } from './supabase-sync.js';
import { getSupabaseClient } from './supabase-client.js';
import { parseToman } from '../../packages/accounting-core/money.js';

const MANAGER_ROLES = new Set(['owner','admin','manager']);
const PAYMENT_KINDS = Object.freeze({
  sale: 'receipt',
  purchase: 'supplier_payment',
  sale_return: 'refund_out',
  purchase_return: 'refund_in'
});

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(field + '_required');
  return value.trim();
}
function requiredDateOnly(value, field) {
  const text=requiredText(value,field);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(text))throw new TypeError(field+'_invalid');
  const date=new Date(text+'T00:00:00.000Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==text)throw new TypeError(field+'_invalid');
  return text;
}
function requiredUuid(value, field) {
  const text=requiredText(String(value||''),field);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text))throw new TypeError(field+'_invalid');
  return text;
}
function requiredIso(value, field) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError(field + '_invalid');
  return date.toISOString();
}
function requiredContext(context) {
  return {
    storeId: requiredText(context?.storeId,'context_store_id'),
    deviceId: requiredText(context?.deviceId,'context_device_id'),
    userId: requiredText(context?.userId,'context_user_id'),
    role: requiredText(context?.role,'context_role')
  };
}

export function prepareInvoiceDraft(context, input, { createId = createSyncUuid } = {}) {
  const ctx=requiredContext(context);
  const kind=input?.invoiceKind;
  if(!['sale','purchase','sale_return','purchase_return'].includes(kind))throw new TypeError('invoice_kind_invalid');
  const calculation=input?.calculation;
  if(!calculation||calculation.type!==kind||!Array.isArray(calculation.lines)||calculation.lines.length===0)throw new TypeError('invoice_calculation_invalid');
  const isReturn=kind==='sale_return'||kind==='purchase_return';
  const originalInvoice=input.originalInvoice||null;
  const sourceItems=Array.isArray(input.items)?input.items:(Array.isArray(originalInvoice?.items)?originalInvoice.items:[]);
  const subtotal=isReturn?calculation.lines.reduce((sum,line)=>{
    const source=sourceItems[Number(line.lineIndex)];
    if(!source)throw new TypeError('return_original_line_missing');
    const gross=Number(line.quantity)*Number(source.unit_price_toman);
    if(!Number.isSafeInteger(gross))throw new RangeError('return_line_gross_invalid');
    return sum+gross;
  },0):calculation.subtotal;
  const headerDiscount=isReturn?0:calculation.invoiceDiscount;
  if(!Number.isSafeInteger(subtotal)||!Number.isSafeInteger(headerDiscount)||!Number.isSafeInteger(calculation.total)||subtotal<0||headerDiscount<0||calculation.total<0)throw new RangeError('invoice_calculation_totals_invalid');
  const invoiceId=requiredUuid(input.invoiceId||createId(),'invoice_id');
  const issuedAt=requiredIso(input.issuedAt,'invoice_issued_at');
  const originalInvoiceId=isReturn?requiredUuid(originalInvoice?.id||input.originalInvoiceId,'original_invoice_id'):null;
  const supplierId=(kind==='purchase'||kind==='purchase_return')?(input.supplierId||originalInvoice?.supplier_id||null):null;
  const header={
    id:invoiceId,store_id:ctx.storeId,invoice_kind:kind,status:'draft',
    external_number:input.externalNumber?String(input.externalNumber).trim():null,
    supplier_id:supplierId,
    original_invoice_id:originalInvoiceId,
    counterparty_name_snapshot:(input.counterpartyName||originalInvoice?.counterparty_name_snapshot)?String(input.counterpartyName||originalInvoice.counterparty_name_snapshot).trim():null,
    counterparty_phone_snapshot:(input.counterpartyPhone||originalInvoice?.counterparty_phone_snapshot)?String(input.counterpartyPhone||originalInvoice.counterparty_phone_snapshot).trim():null,
    issued_at:issuedAt,due_at:input.dueAt?requiredIso(input.dueAt,'invoice_due_at'):null,
    subtotal_toman:subtotal,discount_toman:headerDiscount,
    total_toman:calculation.total,notes:input.notes?String(input.notes):null
  };
  if((kind==='purchase'||kind==='purchase_return')&&!header.supplier_id)throw new TypeError('purchase_supplier_id_required');
  if(header.supplier_id)header.supplier_id=requiredUuid(header.supplier_id,'supplier_id');
  if(!isReturn&&sourceItems.length&&sourceItems.length!==calculation.lines.length)throw new TypeError('invoice_item_metadata_count_mismatch');
  if(isReturn&&(!originalInvoice||!Array.isArray(originalInvoice.items)||!originalInvoice.items.length))throw new TypeError('return_original_invoice_items_required');
  if(isReturn){
    const indexes=calculation.lines.map(line=>Number(line.lineIndex));
    if(indexes.some(index=>!Number.isSafeInteger(index)||index<0)||new Set(indexes).size!==indexes.length)throw new TypeError('return_line_indexes_invalid');
  }
  const itemIds=[];
  const mutations=[{
    context:ctx,entityTable:'invoices',entityId:invoiceId,operation:'insert',baseRevision:0,payload:header
  }];
  calculation.lines.forEach((line,index)=>{
    const source=isReturn?sourceItems[Number(line.lineIndex)]:sourceItems[index]||{};
    if(isReturn&&!source)throw new TypeError('return_original_line_missing');
    const itemId=createId();
    itemIds.push(itemId);
    const quantity=Number(line.quantity);
    const unitPrice=isReturn?Number(source.unit_price_toman):Number(line.unitPriceSnapshot);
    const lineTotal=isReturn?Number(line.amount):Number(line.netBeforeInvoiceDiscount ?? (line.grossAmount-Number(line.lineDiscount||0)));
    const lineDiscount=isReturn?Math.round(quantity*unitPrice)-lineTotal:Number(line.lineDiscount||0);
    const unitCost=isReturn?source.unit_cost_toman:(kind==='sale'?line.costPriceSnapshot:null);
    const costAmount=isReturn?Number(line.costAmount):(kind==='sale'?line.costAmountSnapshot:Number(line.finalAmount));
    const productId=requiredUuid(String(line.productId||source.product_id||''),'invoice_product_id');
    const item={
      id:itemId,store_id:ctx.storeId,invoice_id:invoiceId,
      line_index:isReturn?Number(line.lineIndex):index,
      product_id:productId,
      product_name_snapshot:requiredText(line.productNameSnapshot||source.product_name_snapshot||source.productName||'','invoice_product_name'),
      sku_snapshot:source.sku_snapshot?String(source.sku_snapshot):(source.sku?String(source.sku):null),
      quantity,
      unit_name_snapshot:String(source.unit_name_snapshot||source.unitName||'عدد'),
      unit_price_toman:unitPrice,
      unit_cost_toman:unitCost==null?null:Number(unitCost),
      cost_amount_toman:costAmount,
      line_discount_toman:lineDiscount,
      line_total_toman:lineTotal
    };
    if(!Number.isFinite(item.quantity)||item.quantity<=0||!Number.isSafeInteger(item.unit_price_toman)||!Number.isSafeInteger(item.line_total_toman)||!Number.isSafeInteger(item.line_discount_toman)||item.line_discount_toman<0)throw new RangeError('invoice_line_values_invalid');
    if(kind==='sale'&&(!Number.isSafeInteger(item.unit_cost_toman)||!Number.isSafeInteger(item.cost_amount_toman)))throw new RangeError('sale_cost_snapshot_required');
    if(!Number.isSafeInteger(item.cost_amount_toman))throw new RangeError('invoice_cost_amount_snapshot_required');
    mutations.push({context:ctx,entityTable:'invoice_items',entityId:itemId,operation:'insert',baseRevision:0,payload:item});
  });
  return Object.freeze({invoiceId,itemIds:Object.freeze(itemIds),header:Object.freeze(header),mutations:Object.freeze(mutations),total:calculation.total});
}

export async function createInvoiceDraft(context,input,options={}) {
  const prepared=prepareInvoiceDraft(context,input,options);
  const results=await saveLocalEntityBatch(prepared.mutations,options.db?{db:options.db}:{});
  return Object.freeze({
    invoiceId:prepared.invoiceId,itemIds:prepared.itemIds,total:prepared.total,
    status:'queued',savedMutations:results.length
  });
}

export function prepareInvoicePaymentCommand(context,input,{createId=createSyncUuid}={}) {
  const ctx=requiredContext(context);
  const invoiceId=requiredUuid(input?.invoiceId,'payment_invoice_id');
  const invoiceKind=requiredText(input?.invoiceKind,'payment_invoice_kind');
  const paymentKind=input.paymentKind||PAYMENT_KINDS[invoiceKind];
  const allowedPaymentKinds=invoiceKind==='sale'?['receipt','debt_collection']:[PAYMENT_KINDS[invoiceKind]];
  if(!PAYMENT_KINDS[invoiceKind]||!allowedPaymentKinds.includes(paymentKind))throw new TypeError('payment_invoice_kind_invalid');
  const method=requiredText(input.method,'payment_method');
  if(!['cash','card','transfer','cheque','other'].includes(method))throw new TypeError('payment_method_invalid');
  if(invoiceKind==='sale'&&method==='cheque')throw new TypeError('sale_cheque_not_allowed');
  const amount=parseToman(input.amount);
  if(amount<=0)throw new RangeError('payment_amount_must_be_positive');
  const paymentId=createId();
  const payload={
    id:paymentId,store_id:ctx.storeId,invoice_id:invoiceId,payment_kind:paymentKind,
    method,amount_toman:amount,paid_at:requiredIso(input.paidAt,'payment_paid_at'),
    is_cleared:method!=='cheque',
    reference_number:input.referenceNumber?String(input.referenceNumber):null,
    notes:input.notes?String(input.notes):null
  };
  if(method==='cheque'){
    payload.check_idempotency_key=createId();
    payload.check_due_date=requiredDateOnly(input.checkDueDate,'payment_check_due_date');
    if(input.checkSerialNumber)payload.check_serial_number=String(input.checkSerialNumber);
    if(input.checkBankName)payload.check_bank_name=String(input.checkBankName);
    if(input.checkBranchName)payload.check_branch_name=String(input.checkBranchName);
    if(input.checkNotes)payload.check_notes=String(input.checkNotes);
  } else if(input.checkDueDate||input.checkSerialNumber||input.checkBankName||input.checkBranchName||input.checkNotes) {
    throw new TypeError('check_details_only_allowed_for_cheque_payment');
  }
  return Object.freeze({
    context:ctx,entityTable:'payment_commands',entityId:paymentId,commandId:paymentId,
    operation:'insert',baseRevision:0,payload:Object.freeze(payload),paymentId
  });
}

export async function recordInvoicePayment(context,input,options={}) {
  const prepared=prepareInvoicePaymentCommand(context,input,options);
  const result=await saveLocalEntity({...prepared},options.db?{db:options.db}:{});
  return Object.freeze({paymentId:prepared.paymentId,status:'queued',result});
}

export function summarizeQueuedInvoicePayments(invoice, paymentCommandRecords = []) {
  const invoiceId = String(invoice?.id || '');
  let queuedClearedToman = 0;
  let queuedChequeToman = 0;
  let queuedPaymentCount = 0;
  for (const record of paymentCommandRecords) {
    const payment = record?.payload;
    if (!record?.pendingSync || record.deleted || record.syncState === 'failed' ||
        String(payment?.invoice_id || '') !== invoiceId) continue;
    const amount = Number(payment.amount_toman);
    if (!Number.isSafeInteger(amount) || amount <= 0) continue;
    queuedPaymentCount += 1;
    if (payment.method === 'cheque' || payment.is_cleared === false) {
      queuedChequeToman += amount;
    } else {
      queuedClearedToman += amount;
    }
  }
  return Object.freeze({ queuedClearedToman, queuedChequeToman, queuedPaymentCount });
}

function paymentRecordPayload(record) {
  return record?.payload && typeof record.payload === 'object' ? record.payload : record;
}

function safePaymentAmount(value) {
  const amount=Number(value);
  return Number.isSafeInteger(amount)&&amount>0?amount:0;
}

/**
 * Builds a strictly local projection without changing the invoice's server status.
 * Canonical payment allocations are authoritative; queued commands are shown
 * separately and only cleared cash/card/transfer commands reduce the projected
 * balance. Pending cheques never reduce the balance until a cleared check arrives.
 */
export function summarizeInvoicePaymentBalance(invoice, {
  paymentCommandRecords=[],
  paymentRecords=[],
  allocationRecords=[],
  checkRecords=[]
}={}) {
  const invoiceId=String(invoice?.id||'');
  const total=Number(invoice?.total_toman);
  const totalValid=Number.isSafeInteger(total)&&total>=0;
  const payments=new Map();
  const reversedPaymentIds=new Set();
  const clearedCheckPaymentIds=new Set();

  for(const record of paymentRecords) {
    if(record?.deleted||record?.payload?.deleted_at)continue;
    const payment=paymentRecordPayload(record);
    const id=String(payment?.id||record?.entityId||'');
    if(!id)continue;
    payments.set(id,payment);
    if(payment.reversal_of_payment_id)reversedPaymentIds.add(String(payment.reversal_of_payment_id));
  }
  for(const record of checkRecords) {
    if(record?.deleted||record?.payload?.deleted_at)continue;
    const check=paymentRecordPayload(record);
    if(check?.status==='cleared'&&check.payment_id)clearedCheckPaymentIds.add(String(check.payment_id));
  }

  let confirmedClearedToman=0;
  let pendingChequeToman=0;
  const seenAllocations=new Set();
  const canonicalAllocatedPaymentIds=new Set();
  for(const record of allocationRecords) {
    if(record?.deleted||record?.payload?.deleted_at)continue;
    const allocation=paymentRecordPayload(record);
    if(String(allocation?.invoice_id||'')!==invoiceId)continue;
    const paymentId=String(allocation?.payment_id||'');
    const payment=payments.get(paymentId);
    if(!payment||reversedPaymentIds.has(paymentId))continue;
    canonicalAllocatedPaymentIds.add(paymentId);
    const amount=safePaymentAmount(allocation.amount_toman);
    if(!amount)continue;
    const allocationKey=String(allocation.id||record?.entityId||paymentId+'|'+invoiceId+'|'+amount);
    if(seenAllocations.has(allocationKey))continue;
    seenAllocations.add(allocationKey);
    if(payment.is_cleared===true||clearedCheckPaymentIds.has(paymentId))confirmedClearedToman+=amount;
    else if(payment.method==='cheque')pendingChequeToman+=amount;
  }

  let queuedClearedToman=0;
  let queuedChequeToman=0;
  let confirmedCommandFallbackToman=0;
  let queuedPaymentCount=0;
  let confirmedPaymentCount=0;
  const seenCommands=new Set();
  for(const record of paymentCommandRecords) {
    const payment=paymentRecordPayload(record);
    if(!payment||String(payment.invoice_id||'')!==invoiceId||record?.deleted||payment.deleted_at)continue;
    const paymentId=String(payment.id||record.entityId||'');
    if(!paymentId||seenCommands.has(paymentId)||canonicalAllocatedPaymentIds.has(paymentId))continue;
    seenCommands.add(paymentId);
    const amount=safePaymentAmount(payment.amount_toman);
    if(!amount)continue;
    const failed=['failed','rejected','conflict'].includes(record.syncState);
    if(failed)continue;
    const isCheque=payment.method==='cheque'||payment.is_cleared===false;
    if(record.pendingSync) {
      if(!['pending','sending',undefined,null].includes(record.syncState))continue;
      queuedPaymentCount+=1;
      if(isCheque)queuedChequeToman+=amount;
      else if(payment.is_cleared!==false)queuedClearedToman+=amount;
    } else {
      // Acknowledged payment commands are server-applied. This fallback covers
      // the short interval before the canonical payment/allocation changes arrive.
      confirmedPaymentCount+=1;
      if(isCheque) {
        if(clearedCheckPaymentIds.has(paymentId))confirmedCommandFallbackToman+=amount;
        else pendingChequeToman+=amount;
      } else if(payment.is_cleared!==false)confirmedCommandFallbackToman+=amount;
    }
  }

  confirmedClearedToman+=confirmedCommandFallbackToman;
  const projectedClearedToman=confirmedClearedToman+queuedClearedToman;
  return Object.freeze({
    totalToman:totalValid?total:null,
    confirmedClearedToman,
    queuedClearedToman,
    projectedClearedToman,
    pendingChequeToman,
    queuedChequeToman,
    confirmedRemainingToman:totalValid?Math.max(0,total-confirmedClearedToman):null,
    projectedRemainingToman:totalValid?Math.max(0,total-projectedClearedToman):null,
    queuedPaymentCount,
    confirmedPaymentCount
  });
}

export async function listLocalInvoices(context,{db,includeDeleted=false}={}) {
  const ctx=requiredContext(context);
  const [rows,paymentCommands,payments,allocations,checks]=await Promise.all([
    listLocalEntities({storeId:ctx.storeId,entityTable:'invoices',includeDeleted},{db}),
    listLocalEntities({storeId:ctx.storeId,entityTable:'payment_commands'},{db}),
    listLocalEntities({storeId:ctx.storeId,entityTable:'payments'},{db}),
    listLocalEntities({storeId:ctx.storeId,entityTable:'payment_allocations'},{db}),
    listLocalEntities({storeId:ctx.storeId,entityTable:'checks'},{db})
  ]);
  return Object.freeze(rows.map(row=>Object.freeze({
    ...row.payload,entityRevision:row.entityRevision,syncState:row.syncState,
    pendingSync:row.pendingSync,deleted:row.deleted,localMetadata:row.localMetadata||{},
    locallyPosted:Boolean(row.localMetadata?.locallyPosted),
    localPaymentSummary:summarizeQueuedInvoicePayments(row.payload,paymentCommands),
    localPaymentBalance:summarizeInvoicePaymentBalance(row.payload,{
      paymentCommandRecords:paymentCommands,paymentRecords:payments,
      allocationRecords:allocations,checkRecords:checks
    })
  })));
}

export async function postInvoiceDraft(context,invoiceId,options={}) {
  const ctx=requiredContext(context);
  const id=requiredText(invoiceId,'invoice_id');
  const online=options.online ?? globalThis.navigator?.onLine !== false;
  const canReadLocalDatabase=Boolean(options.db||globalThis.indexedDB?.open);
  const invoiceRecord=canReadLocalDatabase
    ? await getLocalEntity({storeId:ctx.storeId,entityTable:'invoices',entityId:id},{db:options.db})
    : null;

  // The local draft is the source for offline posting. Keep the legacy
  // server-only call contract for callers that already own a remote draft.
  if(invoiceRecord) {
    const invoice=invoiceRecord.payload;
    if(invoice.status!=='draft') {
      return Object.freeze({status:invoice.status||'not_draft',invoiceId:id});
    }
    const alreadyLocallyPosted=Boolean(invoiceRecord.localMetadata?.locallyPosted);
    if(!alreadyLocallyPosted) {
      const itemRows=await listLocalEntities({storeId:ctx.storeId,entityTable:'invoice_items'},{db:options.db});
      const items=itemRows.filter(row=>row.payload.invoice_id===id).map(row=>row.payload);
      if(!items.length)throw new Error('invoice_items_missing');
      const needsStockOut=invoice.invoice_kind==='sale'||invoice.invoice_kind==='purchase_return';
      if(needsStockOut) {
        const totals=new Map();
        for(const item of items)totals.set(item.product_id,(totals.get(item.product_id)||0)+Number(item.quantity));
        for(const [productId,quantity] of totals) {
          const inventory=await getProductInventory(ctx,productId,{db:options.db});
          if(inventory.quantity+1e-9<quantity)throw new Error('insufficient_stock_for_invoice');
        }
      }
    }
    // A provisional local post must never fall through to the legacy online
    // post_invoice RPC: it has not yet been accepted by the server receipt
    // processor. Keep it pending until server-side reconciliation is available.
    if(online&&alreadyLocallyPosted) {
      return Object.freeze({status:'awaiting_stock_reconciliation',invoiceId:id,locallyPosted:true});
    }
    // Always invoke the idempotent capture on offline requests. Existing
    // sequenced intents are returned as duplicates; legacy locally-posted
    // invoices without an intent fail closed instead of silently bypassing
    // the shared stock sequence.
    if(!online) {
      await captureAndSaveStockPostIntent({
        context:ctx, invoiceId:id
      },{db:options.db});
    }
  }

  if(!online)return Object.freeze({status:'queued_offline',invoiceId:id,locallyPosted:Boolean(invoiceRecord)});
  const supabase=options.supabase||await getSupabaseClient();
  const sync=options.syncNow||((syncOptions={})=>syncWithSupabase({
    supabase,context:ctx,applyRemoteChanges,db:options.db,processInbox:syncOptions.processInbox!==false
  }));
  await sync({processInbox:true});
  if(!MANAGER_ROLES.has(ctx.role))return Object.freeze({status:'awaiting_manager',invoiceId:id,locallyPosted:Boolean(invoiceRecord?.localMetadata?.locallyPosted)});
  const {data,error}=await supabase.rpc('post_invoice',{p_invoice_id:id});
  if(error){const wrapped=new Error('invoice_post_failed');wrapped.cause=error;wrapped.code=error.code||null;throw wrapped;}
  if(invoiceRecord&&!invoiceRecord.localMetadata?.locallyPosted) {
    await updateLocalEntityMetadata({
      storeId:ctx.storeId,entityTable:'invoices',entityId:id,
      patch:{locallyPosted:true,localPostedAt:new Date().toISOString()}
    },{db:options.db});
  }
  await sync({processInbox:true});
  await sync({processInbox:true});
  return Object.freeze({status:'posted',invoiceId:id,data,locallyPosted:Boolean(invoiceRecord)});
}
