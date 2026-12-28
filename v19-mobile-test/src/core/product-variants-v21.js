(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManProductVariantsV21=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const EPS=0.0000001;
 function clean(value){return String(value??'').trim();}
 function keyOf(color,size){
  const c=clean(color),s=clean(size);
  return c||s ? JSON.stringify([c,s]) : '';
 }
 function normalizeConfig(input){
  const source=input&&typeof input==='object'?input:{};
  const colors=[...new Set((Array.isArray(source.colors)?source.colors:[]).map(clean).filter(Boolean))];
  const sizes=[...new Set((Array.isArray(source.sizes)?source.sizes:[]).map(clean).filter(Boolean))];
  return {enabled:!!source.enabled&&(colors.length>0||sizes.length>0),colors,sizes,trackColor:!!source.trackColor&&colors.length>0,trackSize:!!source.trackSize&&sizes.length>0};
 }
 function normalizeSelection(configInput,selection){
  const config=normalizeConfig(configInput),row=selection&&typeof selection==='object'?selection:{};
  const color=config.trackColor?clean(row.color):'',size=config.trackSize?clean(row.size):'';
  if(config.trackColor&&!config.colors.includes(color))throw new Error('برای این کالا باید رنگ معتبر انتخاب شود');
  if(config.trackSize&&!config.sizes.includes(size))throw new Error('برای این کالا باید سایز معتبر انتخاب شود');
  return {color,size,variantKey:keyOf(color,size)};
 }
 function validateInvoiceLines(productsById,lines){
  if(!Array.isArray(lines)||!lines.length)throw new Error('ردیف‌های فاکتور خالی است');
  return lines.map(line=>{
   const product=productsById.get(Number(line.productId));
   if(!product)throw new Error('کالا در فهرست موجود نیست');
   const config=normalizeConfig(product.variantConfig);
   const selection=normalizeSelection(config,line);
   if(config.enabled&&(!selection.variantKey))throw new Error('تنوع کالای انتخاب‌شده مشخص نشده است');
   return {...line,...selection};
  });
 }
 function returnableQuantities(originalItems,returnedItems){
  const keyOfLine=item=>String(Number(item&&item.productId))+'|'+String(item&&item.variantKey||'');
  const totals=new Map(),returned=new Map(),preceding=new Map();
  for(const item of(originalItems||[])){const key=keyOfLine(item);totals.set(key,(totals.get(key)||0)+Math.max(0,Number(item.qty||0)));}
  for(const item of(returnedItems||[])){const key=keyOfLine(item);returned.set(key,(returned.get(key)||0)+Math.max(0,Number(item.qty||0)));}
  return(originalItems||[]).map(item=>{
   const key=keyOfLine(item),qty=Math.max(0,Number(item.qty||0)),before=preceding.get(key)||0;
   const groupRemaining=Math.max(0,(totals.get(key)||0)-(returned.get(key)||0));
   const remaining=Math.max(0,Math.min(qty,groupRemaining-before));
   preceding.set(key,before+qty);
   return remaining;
  });
 }
 function summarize(layers,productId){
  const rows=new Map();
  for(const layer of(layers||[])){
   if(Number(layer.productId)!==Number(productId)||Number(layer.remainingQty)<=EPS)continue;
   const color=clean(layer.color),size=clean(layer.size),key=keyOf(color,size);
   const current=rows.get(key)||{variantKey:key,color,size,remainingQty:0,layers:[]};
   current.remainingQty+=Number(layer.remainingQty||0);
   current.layers.push({layerId:layer.id,unitCost:Number(layer.unitCost||0),remainingQty:Number(layer.remainingQty||0),initialQty:Number(layer.initialQty||0)});
   rows.set(key,current);
  }
  return [...rows.values()].sort((a,b)=>a.color.localeCompare(b.color,'fa')||a.size.localeCompare(b.size,'fa'));
 }
 return {keyOf,normalizeConfig,normalizeSelection,validateInvoiceLines,returnableQuantities,summarize};
});