import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareInvoiceDraft,
  prepareInvoicePaymentCommand,
  summarizeQueuedInvoicePayments,
  summarizeInvoicePaymentBalance,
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


test('projects confirmed and queued invoice payments without treating pending cheques as cleared', () => {
  const invoice={id:'inv-1',total_toman:200000};
  const result=summarizeInvoicePaymentBalance(invoice,{
    paymentRecords:[
      {payload:{id:'pay-card',method:'card',is_cleared:true}},
      {payload:{id:'pay-cheque',method:'cheque',is_cleared:false}}
    ],
    allocationRecords:[
      {payload:{id:'alloc-card',invoice_id:'inv-1',payment_id:'pay-card',amount_toman:100000}},
      {payload:{id:'alloc-cheque',invoice_id:'inv-1',payment_id:'pay-cheque',amount_toman:25000}}
    ],
    paymentCommandRecords:[
      {entityId:'queued-cash',pendingSync:true,syncState:'pending',payload:{id:'queued-cash',invoice_id:'inv-1',amount_toman:30000,method:'cash',is_cleared:true}},
      {entityId:'queued-cheque',pendingSync:true,syncState:'sending',payload:{id:'queued-cheque',invoice_id:'inv-1',amount_toman:10000,method:'cheque',is_cleared:false}}
    ]
  });
  assert.equal(result.confirmedClearedToman,100000);
  assert.equal(result.queuedClearedToman,30000);
  assert.equal(result.projectedClearedToman,130000);
  assert.equal(result.pendingChequeToman,25000);
  assert.equal(result.queuedChequeToman,10000);
  assert.equal(result.confirmedRemainingToman,100000);
  assert.equal(result.projectedRemainingToman,70000);
});

test('a full queued cash payment shows zero projected balance but leaves confirmed balance unchanged', () => {
  const result=summarizeInvoicePaymentBalance({id:'inv-2',total_toman:50000},{
    paymentCommandRecords:[{entityId:'pay-2',pendingSync:true,syncState:'pending',payload:{id:'pay-2',invoice_id:'inv-2',amount_toman:50000,method:'card',is_cleared:true}}]
  });
  assert.equal(result.confirmedRemainingToman,50000);
  assert.equal(result.projectedRemainingToman,0);
  assert.equal(result.confirmedClearedToman,0);
});

test('a cleared cheque only reduces the confirmed balance after its check is marked cleared', () => {
  const result=summarizeInvoicePaymentBalance({id:'inv-3',total_toman:80000},{
    paymentRecords:[{payload:{id:'pay-3',method:'cheque',is_cleared:false}}],
    allocationRecords:[{payload:{id:'alloc-3',invoice_id:'inv-3',payment_id:'pay-3',amount_toman:80000}}],
    checkRecords:[{payload:{id:'check-3',payment_id:'pay-3',status:'cleared'}}]
  });
  assert.equal(result.confirmedClearedToman,80000);
  assert.equal(result.pendingChequeToman,0);
  assert.equal(result.confirmedRemainingToman,0);
});

test('reversed canonical payments do not reduce the invoice balance', () => {
  const result=summarizeInvoicePaymentBalance({id:'inv-4',total_toman:60000},{
    paymentRecords:[
      {payload:{id:'pay-4',method:'cash',is_cleared:true}},
      {payload:{id:'rev-4',method:'cash',is_cleared:true,reversal_of_payment_id:'pay-4'}}
    ],
    allocationRecords:[{payload:{id:'alloc-4',invoice_id:'inv-4',payment_id:'pay-4',amount_toman:60000}}]
  });
  assert.equal(result.confirmedClearedToman,0);
  assert.equal(result.confirmedRemainingToman,60000);
});

test('canonical payments take precedence over their queued command and duplicate allocations are counted once', () => {
  const payment={id:'pay-5',method:'cash',is_cleared:true};
  const allocation={id:'alloc-5',invoice_id:'inv-5',payment_id:'pay-5',amount_toman:40000};
  const result=summarizeInvoicePaymentBalance({id:'inv-5',total_toman:40000},{
    paymentRecords:[{payload:payment}],
    allocationRecords:[{payload:allocation},{payload:allocation}],
    paymentCommandRecords:[{entityId:'pay-5',pendingSync:true,syncState:'sending',payload:{...payment,invoice_id:'inv-5',amount_toman:40000}}]
  });
  assert.equal(result.confirmedClearedToman,40000);
  assert.equal(result.queuedClearedToman,0);
  assert.equal(result.confirmedRemainingToman,0);
});

test('acknowledged commands cover the sync acknowledgement window while deleted, failed and invalid commands are ignored', () => {
  const result=summarizeInvoicePaymentBalance({id:'inv-6',total_toman:10000},{
    paymentCommandRecords:[
      {entityId:'synced',pendingSync:false,syncState:'synced',payload:{id:'synced',invoice_id:'inv-6',amount_toman:1000,method:'cash',is_cleared:true}},
      {entityId:'deleted',pendingSync:true,deleted:true,syncState:'pending',payload:{id:'deleted',invoice_id:'inv-6',amount_toman:2000,method:'cash',is_cleared:true}},
      {entityId:'failed',pendingSync:true,syncState:'failed',payload:{id:'failed',invoice_id:'inv-6',amount_toman:3000,method:'cash',is_cleared:true}},
      {entityId:'bad',pendingSync:true,syncState:'pending',payload:{id:'bad',invoice_id:'inv-6',amount_toman:'not-money',method:'cash',is_cleared:true}},
      {entityId:'zero',pendingSync:true,syncState:'pending',payload:{id:'zero',invoice_id:'inv-6',amount_toman:0,method:'cash',is_cleared:true}}
    ]
  });
  assert.equal(result.confirmedClearedToman,1000);
  assert.equal(result.queuedClearedToman,0);
  assert.equal(result.confirmedRemainingToman,9000);
});
