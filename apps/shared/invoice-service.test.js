import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareInvoiceDraft,
  prepareInvoicePaymentCommand,
  summarizeQueuedInvoicePayments,
  postInvoiceDraft
} from './invoice-service.js';

const context={storeId:'a2b3c4d5-1111-4222-8333-123456789abc',deviceId:'b2c3d4e5-1111-4222-8333-123456789abc',userId:'c2d3e4f5-1111-4222-8333-123456789abc',role:'owner'};
let idCounter=1;
const createId=()=>`10000000-0000-4000-8000-${String(idCounter++).padStart(12,'0')}`;
const saleCalculation={
  type:'sale',subtotal:360000,lineDiscountTotal:0,invoiceDiscount:20000,totalDiscount:20000,total:340000,
  lines:[{productId:'123e4567-e89b-42d3-a456-426614174000',productNameSnapshot:'کالای آزمایشی',quantity:2,unitPriceSnapshot:180000,grossAmount:360000,lineDiscount:0,netBeforeInvoiceDiscount:360000,invoiceDiscountShare:20000,finalAmount:340000,costPriceSnapshot:90000,costAmountSnapshot:180000}]
};

test('prepares an atomic invoice header and item batch with historical cost and discount snapshots',()=>{
  const prepared=prepareInvoiceDraft(context,{
    invoiceKind:'sale',calculation:saleCalculation,issuedAt:'2026-12-16T08:00:00.000Z',
    externalNumber:'S-1',counterpartyName:'مشتری گذری',
    items:[{sku:'SKU-1',unitName:'عدد'}]
  },{createId});
  assert.equal(prepared.mutations.length,2);
  assert.equal(prepared.header.status,'draft');
  assert.equal(prepared.header.discount_toman,20000);
  assert.equal(prepared.header.total_toman,340000);
  const item=prepared.mutations[1].payload;
  assert.equal(item.line_discount_toman,0);
  assert.equal(item.line_total_toman,360000);
  assert.equal(item.unit_cost_toman,90000);
  assert.equal(item.cost_amount_toman,180000);
  assert.equal(item.sku_snapshot,'SKU-1');
  assert.equal(item.line_index,0);
});

test('purchase drafts require a supplier and preserve discounted acquisition cost',()=>{
  const calculation={...saleCalculation,type:'purchase',lines:[{...saleCalculation.lines[0],costPriceSnapshot:undefined,costAmountSnapshot:340000}]};
  assert.throws(()=>prepareInvoiceDraft(context,{invoiceKind:'purchase',calculation,issuedAt:'2026-12-16T08:00:00.000Z'},{createId}),/purchase_supplier_id_required/);
  const prepared=prepareInvoiceDraft(context,{invoiceKind:'purchase',calculation,issuedAt:'2026-12-16T08:00:00.000Z',supplierId:'a3b4c5d6-1111-4222-8333-123456789abc'},{createId});
  assert.equal(prepared.header.discount_toman,20000);
  assert.equal(prepared.mutations[1].payload.unit_cost_toman,null);
  assert.equal(prepared.mutations[1].payload.line_total_toman,360000);
  assert.equal(prepared.mutations[1].payload.cost_amount_toman,340000);
});

test('rejects invalid invoice totals, mismatched items and unsafe sale cost snapshots',()=>{
  assert.throws(()=>prepareInvoiceDraft(context,{invoiceKind:'sale',calculation:{...saleCalculation,total:-1},issuedAt:'2026-12-16T08:00:00.000Z'},{createId}),/invoice_calculation_totals_invalid/);
  assert.throws(()=>prepareInvoiceDraft(context,{invoiceKind:'sale',calculation:saleCalculation,items:[{},{}],issuedAt:'2026-12-16T08:00:00.000Z'},{createId}),/invoice_item_metadata_count_mismatch/);
  const invalid={...saleCalculation,lines:[{...saleCalculation.lines[0],costPriceSnapshot:null}]};
  assert.throws(()=>prepareInvoiceDraft(context,{invoiceKind:'sale',calculation:invalid,issuedAt:'2026-12-16T08:00:00.000Z'},{createId}),/sale_cost_snapshot_required/);
});

test('prepares cleared cash/card invoice receipts and pending cheque commands',()=>{
  const cash=prepareInvoicePaymentCommand(context,{invoiceId:'a3b4c5d6-1111-4222-8333-123456789abc',invoiceKind:'sale',method:'cash',amount:'120000',paidAt:'2026-12-16T08:00:00.000Z'},{createId});
  assert.equal(cash.entityTable,'payment_commands');
  assert.equal(cash.payload.payment_kind,'receipt');
  assert.equal(cash.payload.is_cleared,true);
  const cheque=prepareInvoicePaymentCommand(context,{invoiceId:'a3b4c5d6-1111-4222-8333-123456789abc',invoiceKind:'purchase',method:'cheque',amount:50000,paidAt:'2026-12-16T08:00:00.000Z',checkDueDate:'2027-01-15',checkSerialNumber:'1234'},{createId});
  assert.equal(cheque.payload.payment_kind,'supplier_payment');
  assert.equal(cheque.payload.is_cleared,false);
  assert.ok(cheque.payload.check_idempotency_key);
  assert.equal(cheque.payload.check_due_date,'2027-01-15');
});

test('sale cheque and non-cheque check metadata are rejected',()=>{
  assert.throws(()=>prepareInvoicePaymentCommand(context,{invoiceId:'a3b4c5d6-1111-4222-8333-123456789abc',invoiceKind:'sale',method:'cheque',amount:100,paidAt:'2026-12-16T08:00:00.000Z'},{createId}),/sale_cheque_not_allowed/);
  assert.throws(()=>prepareInvoicePaymentCommand(context,{invoiceId:'a3b4c5d6-1111-4222-8333-123456789abc',invoiceKind:'purchase',method:'cash',amount:100,paidAt:'2026-12-16T08:00:00.000Z',checkDueDate:'2027-01-15'},{createId}),/check_details_only_allowed/);
});

test('invoice posting queues offline and defers cashier posting to a manager',async()=>{
  const offline=await postInvoiceDraft(context,'a3b4c5d6-1111-4222-8333-123456789abc',{online:false});
  assert.equal(offline.status,'queued_offline');
  const calls=[];
  const supabase={async rpc(name,args){calls.push({name,args});return {data:{status:'posted'},error:null};}};
  const syncNow=async()=>{calls.push({name:'sync'});};
  const cashier=await postInvoiceDraft({...context,role:'cashier'},'a3b4c5d6-1111-4222-8333-123456789abc',{online:true,supabase,syncNow});
  assert.equal(cashier.status,'awaiting_manager');
  assert.equal(calls.filter(x=>x.name==='sync').length,1);
});

test('manager posts after syncing draft and then refreshes twice to release deferred payments',async()=>{
  const calls=[];
  const supabase={async rpc(name,args){calls.push({name,args});return {data:{status:'posted'},error:null};}};
  const syncNow=async()=>{calls.push({name:'sync'});};
  const result=await postInvoiceDraft(context,'a3b4c5d6-1111-4222-8333-123456789abc',{online:true,supabase,syncNow});
  assert.equal(result.status,'posted');
  assert.deepEqual(calls.map(x=>x.name),['sync','post_invoice','sync','sync']);
});


test('prepares sale return drafts linked to the original sale and preserves return cost', () => {
  const productId='123e4567-e89b-42d3-a456-426614174000';
  const originalInvoice={
    id:'223e4567-e89b-42d3-a456-426614174000',
    type:'sale',
    counterparty_name_snapshot:'مشتری گذری',discount_toman:20000,
    items:[{
      product_id:productId,product_name_snapshot:'کالای آزمایشی',
      quantity:2,unit_price_toman:100000,unit_cost_toman:50000,
      line_total_toman:200000,cost_amount_toman:100000,
      sku_snapshot:'SKU-1',unit_name_snapshot:'عدد'
    }]
  };
  const calculation={
    type:'sale_return',originalInvoiceId:originalInvoice.id,total:90000,totalCost:50000,
    lines:[{lineIndex:0,productId,productNameSnapshot:'کالای آزمایشی',quantity:1,amount:90000,costAmount:50000}]
  };
  const prepared=prepareInvoiceDraft(context,{
    invoiceKind:'sale_return',calculation,originalInvoice,
    issuedAt:'2026-12-16T08:00:00.000Z',items:originalInvoice.items
  },{createId});
  assert.equal(prepared.header.original_invoice_id,originalInvoice.id);
  assert.equal(prepared.header.invoice_kind,'sale_return');
  assert.equal(prepared.header.total_toman,90000);
  assert.equal(prepared.header.discount_toman,0);
  assert.equal(prepared.mutations[1].payload.line_discount_toman,10000);
  assert.equal(prepared.mutations[1].payload.cost_amount_toman,50000);
  assert.equal(prepared.mutations[1].payload.line_index,0);
});

test('prepares purchase return drafts with the original supplier and acquisition cost', () => {
  const productId='123e4567-e89b-42d3-a456-426614174000';
  const originalInvoice={
    id:'323e4567-e89b-42d3-a456-426614174000',
    type:'purchase',supplier_id:'423e4567-e89b-42d3-a456-426614174000',discount_toman:20000,
    items:[{
      product_id:productId,product_name_snapshot:'کالای آزمایشی',
      quantity:2,unit_price_toman:100000,unit_cost_toman:null,
      line_total_toman:200000,cost_amount_toman:180000,
      sku_snapshot:'SKU-1',unit_name_snapshot:'عدد'
    }]
  };
  const calculation={
    type:'purchase_return',originalInvoiceId:originalInvoice.id,total:90000,totalCost:90000,
    lines:[{lineIndex:0,productId,productNameSnapshot:'کالای آزمایشی',quantity:1,amount:90000,costAmount:90000}]
  };
  const prepared=prepareInvoiceDraft(context,{
    invoiceKind:'purchase_return',calculation,originalInvoice,
    issuedAt:'2026-12-16T08:00:00.000Z'
  },{createId});
  assert.equal(prepared.header.original_invoice_id,originalInvoice.id);
  assert.equal(prepared.header.supplier_id,originalInvoice.supplier_id);
  assert.equal(prepared.header.total_toman,90000);
  assert.equal(prepared.mutations[1].payload.cost_amount_toman,90000);
});

test('maps return payment commands to refund out and refund in', () => {
  const saleRefund=prepareInvoicePaymentCommand(context,{
    invoiceId:'523e4567-e89b-42d3-a456-426614174000',invoiceKind:'sale_return',
    method:'cash',amount:5000,paidAt:'2026-12-16T08:00:00.000Z'
  },{createId});
  const purchaseRefund=prepareInvoicePaymentCommand(context,{
    invoiceId:'623e4567-e89b-42d3-a456-426614174000',invoiceKind:'purchase_return',
    method:'transfer',amount:5000,paidAt:'2026-12-16T08:00:00.000Z'
  },{createId});
  assert.equal(saleRefund.payload.payment_kind,'refund_out');
  assert.equal(purchaseRefund.payload.payment_kind,'refund_in');
});


test('rejects duplicate or invalid original line indexes in return drafts', () => {
  const productId='123e4567-e89b-42d3-a456-426614174000';
  const originalInvoice={id:'723e4567-e89b-42d3-a456-426614174000',type:'sale',items:[
    {product_id:productId,product_name_snapshot:'کالا',unit_price_toman:100,unit_cost_toman:50,quantity:1,line_total_toman:100,cost_amount_toman:50}
  ]};
  const duplicate={type:'sale_return',total:100,lines:[
    {lineIndex:0,productId,productNameSnapshot:'کالا',quantity:0.5,amount:50,costAmount:25},
    {lineIndex:0,productId,productNameSnapshot:'کالا',quantity:0.5,amount:50,costAmount:25}
  ]};
  assert.throws(()=>prepareInvoiceDraft(context,{invoiceKind:'sale_return',calculation:duplicate,originalInvoice,issuedAt:'2026-12-16T08:00:00.000Z'},{createId}),/return_line_indexes_invalid/);
});


test('summarizes queued invoice receipts separately from pending cheques', () => {
  const invoice={id:'a3b4c5d6-1111-4222-8333-123456789abc'};
  const records=[
    {pendingSync:true,payload:{invoice_id:invoice.id,amount_toman:120000,method:'cash',is_cleared:true}},
    {pendingSync:true,payload:{invoice_id:invoice.id,amount_toman:30000,method:'cheque',is_cleared:false}},
    {pendingSync:false,payload:{invoice_id:invoice.id,amount_toman:50000,method:'card',is_cleared:true}},
    {pendingSync:true,payload:{invoice_id:'another-invoice',amount_toman:90000,method:'cash',is_cleared:true}},
    {pendingSync:true,payload:{invoice_id:invoice.id,amount_toman:10000,method:'cheque',is_cleared:false},syncState:'failed'}
  ];
  assert.deepEqual(summarizeQueuedInvoicePayments(invoice,records),{
    queuedClearedToman:120000,queuedChequeToman:30000,queuedPaymentCount:2
  });
});
