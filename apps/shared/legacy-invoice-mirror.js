import { allocateProportionally } from '../../packages/accounting-core/money.js';
import { gregorianToJalali } from '../../packages/accounting-core/dates.js';

const LEGACY_TYPES = Object.freeze({
  sale: 'sale',
  purchase: 'purchase',
  sale_return: 'saleReturn',
  purchase_return: 'purchaseReturn'
});

function timestamp(value) {
  const result = value ? Date.parse(value) : Date.now();
  return Number.isFinite(result) ? result : Date.now();
}
function safeAmount(value, label) {
  const amount=Number(value);
  if(!Number.isSafeInteger(amount)||amount<0)throw new RangeError(label+'_invalid');
  return amount;
}
function legacyMethod(method) {
  if(method==='cheque')return 'check';
  if(method==='transfer')return 'card2card';
  return method||'other';
}

export function mapCloudInvoiceToLegacy({
  invoice,items=[],payments=[],allocations=[],checks=[],
  localInvoiceId,productIdMap={},localSupplierId=null,localOriginalInvoiceId=null
}) {
  if(!invoice||typeof invoice.id!=='string'||!LEGACY_TYPES[invoice.invoice_kind])throw new TypeError('cloud_invoice_invalid');
  if(!Number.isSafeInteger(Number(localInvoiceId))||Number(localInvoiceId)<1)throw new TypeError('local_invoice_id_required');
  const ordered=[...items].sort((a,b)=>{
    const ai=Number.isInteger(a.line_index)?a.line_index:Number.MAX_SAFE_INTEGER;
    const bi=Number.isInteger(b.line_index)?b.line_index:Number.MAX_SAFE_INTEGER;
    return ai-bi||String(a.created_at||'').localeCompare(String(b.created_at||''))||String(a.id).localeCompare(String(b.id));
  });
  const lineTotals=ordered.map(item=>safeAmount(item.line_total_toman,'invoice_line_total'));
  const headerDiscount=safeAmount(invoice.discount_toman||0,'invoice_discount');
  const shares=headerDiscount?allocateProportionally(headerDiscount,lineTotals):lineTotals.map(()=>0);
  const lineDiscountTotal=ordered.reduce((sum,item)=>sum+safeAmount(item.line_discount_toman||0,'line_discount'),0);
  const legacyItems=ordered.map((item,index)=>({
    productId:productIdMap[item.product_id]??item.product_id,
    name:item.product_name_snapshot,
    qty:Number(item.quantity),
    price:Number(item.unit_price_toman),
    costPrice:item.unit_cost_toman==null?0:Number(item.unit_cost_toman),
    finalAmount:lineTotals[index]-shares[index],
    costAmountSnapshot:item.cost_amount_toman==null?0:Number(item.cost_amount_toman),
    lineDiscount:Number(item.line_discount_toman||0),
    invoiceDiscountShare:shares[index],
    grossAmount:Math.round(Number(item.quantity)*Number(item.unit_price_toman)),
    netBeforeInvoiceDiscount:lineTotals[index],
    sku:item.sku_snapshot||null,
    unitName:item.unit_name_snapshot||'عدد',
    lineIndex:Number.isInteger(item.line_index)?item.line_index:index
  }));

  const paymentById=new Map(payments.map(payment=>[payment.id,payment]));
  const reversedIds=new Set(payments.filter(payment=>payment.reversal_of_payment_id).map(payment=>payment.reversal_of_payment_id));
  const checkByPayment=new Map(checks.map(check=>[check.payment_id,check]));
  const invoiceAllocations=allocations.filter(allocation=>allocation.invoice_id===invoice.id);
  let paidAmount=0,pendingChequeAmount=0;
  const methods=new Set();
  const paymentDocuments=[];
  for(const allocation of invoiceAllocations){
    const payment=paymentById.get(allocation.payment_id);
    if(!payment||payment.payment_kind==='reversal')continue;
    const amount=safeAmount(allocation.amount_toman,'payment_allocation');
    const check=checkByPayment.get(payment.id);
    const reversed=reversedIds.has(payment.id);
    const cleared=!reversed&&(payment.is_cleared===true||check?.status==='cleared');
    if(cleared)paidAmount+=amount;
    else if(!reversed&&payment.method==='cheque'&&!['bounced','returned','cancelled'].includes(check?.status))pendingChequeAmount+=amount;
    if(!reversed)methods.add(legacyMethod(payment.method));
    let status='pending';
    if(reversed)status='reversed';
    else if(check?.status==='bounced'||check?.status==='returned')status='returned';
    else if(check?.status==='cancelled')status='cancelled';
    else if(cleared)status='paid';
    let checkDue='';
    if(check?.due_date){try{checkDue=gregorianToJalali(check.due_date).iso;}catch{}}
    paymentDocuments.push({
      invoiceId:Number(localInvoiceId),cloudId:payment.id,amount,
      method:legacyMethod(payment.method),date:timestamp(payment.paid_at),
      status,checkDue,checkNum:check?.serial_number||'',
      checkBank:check?.bank_name||'',info:payment.reference_number||'',
      note:payment.notes||'',paymentKind:payment.payment_kind,
      isCleared:cleared,reversed
    });
  }
  const total=safeAmount(invoice.total_toman,'invoice_total');
  const localInvoice={
    id:Number(localInvoiceId),cloudId:invoice.id,cloudStatus:invoice.status,
    invoiceKind:invoice.invoice_kind,type:LEGACY_TYPES[invoice.invoice_kind],
    invoiceNumber:invoice.external_number||invoice.internal_number||'',
    externalNumber:invoice.external_number||'',internalNumber:invoice.internal_number||'',
    date:timestamp(invoice.issued_at),subtotal:safeAmount(invoice.subtotal_toman,'invoice_subtotal'),
    discountAmount:headerDiscount+lineDiscountTotal,total,
    paidAmount,pendingChequeAmount,remainingBalance:Math.max(total-paidAmount,0),
    payMethod:methods.size===0?'credit':methods.size===1?[...methods][0]:'mixed',
    payInfo:paymentDocuments.map(document=>document.info||document.checkNum).filter(Boolean).join('، '),
    partyId:localSupplierId,partyName:invoice.counterparty_name_snapshot||'',
    supplierCloudId:invoice.supplier_id||null,
    originalInvoiceId:localOriginalInvoiceId||null,
    originalInvoiceCloudId:invoice.original_invoice_id||null,
    notes:invoice.notes||'',items:legacyItems,
    totalDiscount:headerDiscount+lineDiscountTotal,
    paymentStatus:paidAmount>=total?'settled':paidAmount>0?'partially_paid':'unpaid',
    revision:Number(invoice.revision||0)
  };
  return Object.freeze({
    invoice:Object.freeze(localInvoice),
    paymentDocuments:Object.freeze(paymentDocuments.map(document=>Object.freeze(document)))
  });
}
