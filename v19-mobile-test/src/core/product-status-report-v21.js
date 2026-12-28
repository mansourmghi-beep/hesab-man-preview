(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManProductStatusReportV21=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const EPS=0.0001;
 function inRange(value,start,end){const n=Number(value||0);return n>=start&&n<end;}
 function productLines(invoice,productId){return(invoice.items||[]).filter(line=>Number(line.productId)===Number(productId));}
 function lineCost(line,product){
  const qty=Number(line.qty||0);
  if(line.costTotal!=null&&Number.isFinite(Number(line.costTotal)))return Number(line.costTotal);
  return qty*Number(line.costPrice??product.averageCost??product.buyPrice??0);
 }
 function summarizeProduct(input){
  const {product,invoices=[],layers=[],stockMovements=[],variantApi,isSaleSettled=()=>false,saleSettlementTimestamp=()=>0,start=-Infinity,end=Infinity}=input||{};
  if(!product)throw new TypeError('product is required');
  const docs=invoices.filter(inv=>!inv.voided&&['purchase','sale','purchaseReturn','saleReturn'].includes(inv.type)&&productLines(inv,product.id).length)
    .map(inv=>({invoice:inv,items:productLines(inv,product.id)}));
  const quantities={purchase:0,sale:0,purchaseReturn:0,saleReturn:0};
  const amounts={purchase:0,sale:0,purchaseReturn:0,saleReturn:0};
  for(const {invoice,items} of docs)for(const line of items){
   quantities[invoice.type]+=Number(line.qty||0);
   amounts[invoice.type]+=Number(line.qty||0)*Number(line.price||0);
  }
  let realizedSales=0,realizedProfit=0;
  const realizedInvoices=[];
  for(const {invoice,items} of docs){
   if(invoice.type==='sale'&&isSaleSettled(invoice)){
    const ts=Number(saleSettlementTimestamp(invoice)||0);if(!inRange(ts,start,end))continue;
    const subtotal=Math.max(0,Number(invoice.subtotal||((invoice.items||[]).reduce((sum,x)=>sum+Number(x.qty||0)*Number(x.price||0),0))));
    const discount=subtotal>0?Number(invoice.discountAmount||0)/subtotal:0;
    let amount=0,profit=0;
    for(const line of items){const gross=Number(line.qty||0)*Number(line.price||0);amount+=gross;profit+=gross-lineCost(line,product)-gross*discount;}
    realizedSales+=amount-amount*discount;realizedProfit+=profit;
    realizedInvoices.push({invoice,kind:'sale',amount:amount-amount*discount,profit});
   }
   if(invoice.type==='saleReturn'){
    const original=invoices.find(x=>Number(x.id)===Number(invoice.originalInvoiceId));
    if(!original||original.voided||original.type!=='sale'||!isSaleSettled(original))continue;
    const ts=Math.max(Number(invoice.date||0),Number(saleSettlementTimestamp(original)||0));if(!inRange(ts,start,end))continue;
    let amount=0,profit=0;
    for(const line of items){const gross=Number(line.qty||0)*Number(line.price||0);amount+=gross;profit+=gross-lineCost(line,product);}
    realizedSales-=amount;realizedProfit-=profit;
    realizedInvoices.push({invoice,kind:'saleReturn',amount:-amount,profit:-profit});
   }
  }
  const variants=variantApi&&typeof variantApi.summarize==='function'?variantApi.summarize(layers,product.id):[];
  const classifiedVariants=variants.filter(v=>v.color||v.size);
  const unclassifiedLayers=variants.filter(v=>!v.color&&!v.size).reduce((sum,v)=>sum+Number(v.remainingQty||0),0);
  const classifiedStock=classifiedVariants.reduce((sum,v)=>sum+Number(v.remainingQty||0),0);
  const ledgerStock=Number(product.stock||0);
  const unclassifiedStock=ledgerStock-classifiedStock;
  const movements=stockMovements.filter(m=>Number(m.productId)===Number(product.id)).slice().sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0));
  return {productId:Number(product.id),name:product.name||'',stock:ledgerStock,classifiedStock,unclassifiedStock,unclassifiedLayerStock:unclassifiedLayers,stockDiscrepancy:unclassifiedStock< -EPS?unclassifiedStock:0,variants:classifiedVariants,quantities,amounts,realizedSales,realizedProfit,realizedInvoices,documents:docs.map(x=>x.invoice).sort((a,b)=>Number(b.date||0)-Number(a.date||0)),movements};
 }
 function rankProducts(input){
  const {products=[],...rest}=input||{};
  return products.map(product=>({productId:Number(product.id),name:product.name||'',...summarizeProduct({...rest,product})}))
   .sort((a,b)=>Number(b.realizedProfit||0)-Number(a.realizedProfit||0)||String(a.name).localeCompare(String(b.name),'fa'));
 }
 return {summarizeProduct,rankProducts};
});
