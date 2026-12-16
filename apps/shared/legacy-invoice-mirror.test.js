import test from 'node:test';
import assert from 'node:assert/strict';
import { mapCloudInvoiceToLegacy } from './legacy-invoice-mirror.js';

const invoice={
  id:'123e4567-e89b-42d3-a456-426614174000',invoice_kind:'sale',
  status:'posted',revision:4,external_number:'S-1',internal_number:'2026-001',
  issued_at:'2026-12-16T08:00:00.000Z',subtotal_toman:95000,
  discount_toman:10000,total_toman:85000,
  counterparty_name_snapshot:'مشتری گذری',supplier_id:null,original_invoice_id:null
};
const productId='223e4567-e89b-42d3-a456-426614174000';

test('maps cloud invoice snapshots and separates invoice discount allocation',()=>{
  const result=mapCloudInvoiceToLegacy({
    invoice,localInvoiceId:7,productIdMap:{[productId]:12},
    items:[{
      id:'323e4567-e89b-42d3-a456-426614174000',invoice_id:invoice.id,
      line_index:0,product_id:productId,product_name_snapshot:'کالای آزمایشی',
      quantity:1,unit_price_toman:100000,unit_cost_toman:30000,
      line_discount_toman:5000,line_total_toman:95000,cost_amount_toman:30000,
      sku_snapshot:'SKU-1',unit_name_snapshot:'عدد'
    }]
  });
  assert.equal(result.invoice.id,7);
  assert.equal(result.invoice.cloudId,invoice.id);
  assert.equal(result.invoice.type,'sale');
  assert.equal(result.invoice.discountAmount,15000);
  assert.equal(result.invoice.total,85000);
  assert.equal(result.invoice.items[0].productId,12);
  assert.equal(result.invoice.items[0].finalAmount,85000);
  assert.equal(result.invoice.items[0].invoiceDiscountShare,10000);
});

test('maps cleared payments, pending cheques and reversals without overstating settlement',()=>{
  const payments=[
    {id:'p1',payment_kind:'receipt',method:'cash',amount_toman:40000,is_cleared:true,paid_at:'2026-12-16T08:00:00.000Z'},
    {id:'p2',payment_kind:'receipt',method:'cheque',amount_toman:20000,is_cleared:false,paid_at:'2026-12-16T08:00:00.000Z',reference_number:'CHK-2'},
    {id:'p3',payment_kind:'reversal',method:'cash',amount_toman:40000,is_cleared:true,reversal_of_payment_id:'p1',paid_at:'2026-12-16T09:00:00.000Z'},
    {id:'p4',payment_kind:'receipt',method:'card',amount_toman:10000,is_cleared:true,paid_at:'2026-12-16T10:00:00.000Z'}
  ];
  const result=mapCloudInvoiceToLegacy({
    invoice,localInvoiceId:7,payments,
    items:[{product_id:productId,product_name_snapshot:'کالا',quantity:1,unit_price_toman:100000,unit_cost_toman:30000,line_discount_toman:5000,line_total_toman:95000,cost_amount_toman:30000,line_index:0}],
    allocations:[
      {invoice_id:invoice.id,payment_id:'p1',amount_toman:40000},
      {invoice_id:invoice.id,payment_id:'p2',amount_toman:20000},
      {invoice_id:invoice.id,payment_id:'p4',amount_toman:10000}
    ],
    checks:[{payment_id:'p2',status:'pending',due_date:'2026-12-25',serial_number:'CHK-2',bank_name:'آزمایشی'}]
  });
  assert.equal(result.invoice.paidAmount,10000);
  assert.equal(result.invoice.pendingChequeAmount,20000);
  assert.equal(result.invoice.remainingBalance,75000);
  assert.equal(result.invoice.paymentStatus,'partially_paid');
  assert.equal(result.paymentDocuments.find(doc=>doc.cloudId==='p1').status,'reversed');
  const cheque=result.paymentDocuments.find(doc=>doc.cloudId==='p2');
  assert.equal(cheque.status,'pending');
  assert.equal(cheque.method,'check');
  assert.equal(cheque.checkNum,'CHK-2');
  assert.equal(cheque.checkDue,'1405/10/04');
});

test('maps return invoice types and local original invoice link',()=>{
  const returnInvoice={
    ...invoice,id:'423e4567-e89b-42d3-a456-426614174000',
    invoice_kind:'sale_return',original_invoice_id:invoice.id,
    subtotal_toman:10000,discount_toman:0,total_toman:10000
  };
  const result=mapCloudInvoiceToLegacy({
    invoice:returnInvoice,localInvoiceId:8,localOriginalInvoiceId:7,
    items:[{product_id:productId,product_name_snapshot:'کالا',quantity:1,unit_price_toman:10000,unit_cost_toman:3000,line_discount_toman:0,line_total_toman:10000,cost_amount_toman:3000,line_index:0}]
  });
  assert.equal(result.invoice.type,'saleReturn');
  assert.equal(result.invoice.originalInvoiceId,7);
  assert.equal(result.invoice.originalInvoiceCloudId,invoice.id);
});

test('rejects cloud invoices with invalid money snapshots',()=>{
  assert.throws(()=>mapCloudInvoiceToLegacy({
    invoice:{...invoice,total_toman:-1},localInvoiceId:1,
    items:[{product_id:productId,product_name_snapshot:'کالا',quantity:1,unit_price_toman:100000,line_discount_toman:5000,line_total_toman:95000,cost_amount_toman:30000}]
  }),/invoice_total_invalid/);
});
