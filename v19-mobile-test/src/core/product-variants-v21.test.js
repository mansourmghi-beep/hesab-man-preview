'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('./product-variants-v21.js');
test('variant selection is optional even when a product has configured choices',()=>{
 const config={enabled:true,colors:['مشکی','سرمه‌ای'],sizes:['۴۰','۴۲'],trackColor:true,trackSize:true};
 assert.deepEqual(api.normalizeSelection(config,{}),{color:'',size:'',variantKey:''});
 assert.deepEqual(api.normalizeSelection(config,{color:'مشکی'}),{color:'مشکی',size:'',variantKey:JSON.stringify(['مشکی',''])});
 assert.deepEqual(api.normalizeSelection(config,{color:'مشکی',size:'۴۰'}),{color:'مشکی',size:'۴۰',variantKey:JSON.stringify(['مشکی','۴۰'])});
});
test('unconfigured product retains plain product behavior',()=>{
 assert.deepEqual(api.normalizeSelection({},{}),{color:'',size:'',variantKey:''});
});
test('variant stock summary groups by color and size',()=>{
 const rows=api.summarize([
  {id:'a',productId:7,color:'مشکی',size:'۴۰',unitCost:100,initialQty:4,remainingQty:2},
  {id:'b',productId:7,color:'مشکی',size:'۴۰',unitCost:120,initialQty:3,remainingQty:3},
  {id:'c',productId:7,color:'آبی',size:'۴۲',unitCost:100,initialQty:2,remainingQty:0}
 ],7);
 assert.equal(rows.length,1);
 assert.equal(rows[0].remainingQty,5);
 assert.equal(rows[0].layers.length,2);
});

const costs=require('./inventory-cost-layers-v21.js');
test('sale allocation consumes only the selected variant, cheapest layer first',()=>{
 const layers=[
  {id:'black-150',productId:7,variantKey:JSON.stringify(['مشکی','۴۰']),unitCost:150,remainingQty:2},
  {id:'black-100',productId:7,variantKey:JSON.stringify(['مشکی','۴۰']),unitCost:100,remainingQty:1},
  {id:'blue-80',productId:7,variantKey:JSON.stringify(['آبی','۴۰']),unitCost:80,remainingQty:5}
 ];
 const allocations=costs.allocateCheapestForVariant(layers,7,2,JSON.stringify(['مشکی','۴۰']));
 assert.deepEqual(allocations.map(x=>[x.layerId,x.qty]),[['black-100',1],['black-150',1]]);
 assert.equal(layers[2].remainingQty,5);
 assert.throws(()=>costs.allocateCheapestForVariant(layers,7,6,JSON.stringify(['آبی','۴۰'])),/Insufficient/);
});
test('sale return restores allocation to the same original variant layer',()=>{
 const keyBlack=JSON.stringify(['مشکی','۴۰']),keyBlue=JSON.stringify(['آبی','۴۰']);
 const layers=[
  {id:'black-layer',productId:7,variantKey:keyBlack,unitCost:100,remainingQty:0},
  {id:'blue-layer',productId:7,variantKey:keyBlue,unitCost:90,remainingQty:0}
 ];
 const original={id:10,items:[
  {productId:7,variantKey:keyBlack,costAllocations:[{layerId:'black-layer',qty:1,unitCost:100,variantKey:keyBlack}]},
  {productId:7,variantKey:keyBlue,costAllocations:[{layerId:'blue-layer',qty:1,unitCost:90,variantKey:keyBlue}]}
 ]};
 const result=costs.buildSaleReturnAllocations(layers,original,[],7,1,'return-test',0,null,keyBlack);
 assert.equal(result[0].layerId,'black-layer');
 assert.equal(layers[0].remainingQty,1);
 assert.equal(layers[1].remainingQty,0);
});
test('purchase return consumes only the matching original variant layer',()=>{
 const keyBlack=JSON.stringify(['مشکی','۴۰']),keyBlue=JSON.stringify(['آبی','۴۰']);
 const layers=[
  {id:'black-layer',productId:7,variantKey:keyBlack,unitCost:100,remainingQty:2},
  {id:'blue-layer',productId:7,variantKey:keyBlue,unitCost:90,remainingQty:2}
 ];
 const original={items:[
  {productId:7,variantKey:keyBlack,costAllocations:[{layerId:'black-layer',qty:2,unitCost:100}]},
  {productId:7,variantKey:keyBlue,costAllocations:[{layerId:'blue-layer',qty:2,unitCost:90}]}
 ]};
 const result=costs.buildPurchaseReturnAllocations(layers,original,7,1,keyBlack);
 assert.equal(result[0].layerId,'black-layer');
 assert.equal(layers[0].remainingQty,1);
 assert.equal(layers[1].remainingQty,2);
});

const {applyInvoiceLifecycleCostLayers}=require('./inventory-cost-layers-v21.js');
test('sale invoice edit preserves independent variant allocations',()=>{
 const black=JSON.stringify(['مشکی','۴۰']),blue=JSON.stringify(['آبی','۴۲']);
 const layers=[
  {id:'black-layer',productId:7,variantKey:black,color:'مشکی',size:'۴۰',unitCost:100,initialQty:1,remainingQty:0},
  {id:'blue-layer',productId:7,variantKey:blue,color:'آبی',size:'۴۲',unitCost:90,initialQty:1,remainingQty:0}
 ];
 const oldInvoice={id:20,type:'sale',items:[
  {productId:7,qty:1,variantKey:black,color:'مشکی',size:'۴۰',costAllocations:[{layerId:'black-layer',qty:1,unitCost:100}]},
  {productId:7,qty:1,variantKey:blue,color:'آبی',size:'۴۲',costAllocations:[{layerId:'blue-layer',qty:1,unitCost:90}]}
 ]};
 const replacement={...oldInvoice,items:[{...oldInvoice.items[0],price:200}]};
 const result=applyInvoiceLifecycleCostLayers({kind:'edit',oldInvoice,replacement,allInvoices:[oldInvoice],layers,operationId:'sale-variant-edit'});
 assert.equal(layers.find(x=>x.id==='black-layer').remainingQty,0);
 assert.equal(layers.find(x=>x.id==='blue-layer').remainingQty,1);
 assert.equal(result.replacementItems.length,1);
 assert.equal(result.replacementItems[0].costTotal,100);
 assert.equal(result.replacementItems[0].costAllocations[0].layerId,'black-layer');
});
test('purchase invoice edit keeps each changed quantity and cost in its own variant',()=>{
 const black=JSON.stringify(['مشکی','۴۰']),blue=JSON.stringify(['آبی','۴۲']);
 const layers=[
  {id:'black-layer',productId:7,variantKey:black,color:'مشکی',size:'۴۰',unitCost:100,initialQty:2,remainingQty:2},
  {id:'blue-layer',productId:7,variantKey:blue,color:'آبی',size:'۴۲',unitCost:90,initialQty:2,remainingQty:2}
 ];
 const oldInvoice={id:30,type:'purchase',items:[
  {productId:7,qty:2,variantKey:black,color:'مشکی',size:'۴۰',costPrice:100,costAllocations:[{layerId:'black-layer',qty:2,unitCost:100}]},
  {productId:7,qty:2,variantKey:blue,color:'آبی',size:'۴۲',costPrice:90,costAllocations:[{layerId:'blue-layer',qty:2,unitCost:90}]}
 ]};
 const replacement={...oldInvoice,items:[
  {...oldInvoice.items[0],qty:3,costPrice:110,price:110},
  {...oldInvoice.items[1],qty:1,costPrice:95,price:95}
 ]};
 const result=applyInvoiceLifecycleCostLayers({kind:'edit',oldInvoice,replacement,allInvoices:[oldInvoice],layers,operationId:'purchase-variant-edit'});
 assert.equal(layers.find(x=>x.id==='black-layer').unitCost,110);
 assert.equal(layers.find(x=>x.id==='blue-layer').unitCost,95);
 assert.equal(layers.find(x=>x.id==='blue-layer').remainingQty,1);
 const added=layers.find(x=>String(x.id).startsWith('purchase-edit:purchase-variant-edit:0'));
 assert.ok(added);
 assert.equal(added.variantKey,black);
 assert.equal(result.replacementItems[0].costTotal,330);
 assert.equal(result.replacementItems[1].costTotal,95);
});
test('voiding variant invoices restores or consumes only their exact layers',()=>{
 const black=JSON.stringify(['مشکی','۴۰']),blue=JSON.stringify(['آبی','۴۲']);
 const saleLayers=[
  {id:'black-sale',productId:7,variantKey:black,unitCost:100,initialQty:1,remainingQty:0},
  {id:'blue-sale',productId:7,variantKey:blue,unitCost:90,initialQty:1,remainingQty:0}
 ];
 const sale={id:40,type:'sale',items:[
  {productId:7,qty:1,variantKey:black,costAllocations:[{layerId:'black-sale',qty:1,unitCost:100}]},
  {productId:7,qty:1,variantKey:blue,costAllocations:[{layerId:'blue-sale',qty:1,unitCost:90}]}
 ]};
 applyInvoiceLifecycleCostLayers({kind:'void',oldInvoice:sale,layers:saleLayers,operationId:'sale-variant-void'});
 assert.equal(saleLayers.find(x=>x.id==='black-sale').remainingQty,1);
 assert.equal(saleLayers.find(x=>x.id==='blue-sale').remainingQty,1);
 const purchaseLayers=[
  {id:'black-purchase',productId:7,variantKey:black,unitCost:100,initialQty:1,remainingQty:1},
  {id:'blue-purchase',productId:7,variantKey:blue,unitCost:90,initialQty:1,remainingQty:1}
 ];
 const purchase={id:41,type:'purchase',items:[
  {productId:7,qty:1,variantKey:black,costAllocations:[{layerId:'black-purchase',qty:1,unitCost:100}]},
  {productId:7,qty:1,variantKey:blue,costAllocations:[{layerId:'blue-purchase',qty:1,unitCost:90}]}
 ]};
 applyInvoiceLifecycleCostLayers({kind:'void',oldInvoice:purchase,layers:purchaseLayers,operationId:'purchase-variant-void'});
 assert.equal(purchaseLayers.find(x=>x.id==='black-purchase').remainingQty,0);
 assert.equal(purchaseLayers.find(x=>x.id==='blue-purchase').remainingQty,0);
});

test('returns reject variants that were not on the original invoice',()=>{
 const black=JSON.stringify(['مشکی','۴۰']),blue=JSON.stringify(['آبی','۴۲']);
 const original={id:50,items:[{productId:7,qty:1,variantKey:black,color:'مشکی',size:'۴۰',costPrice:100,costAllocations:[{layerId:'black-original',qty:1,unitCost:100}]}]};
 const layers=[{id:'black-original',productId:7,variantKey:black,unitCost:100,initialQty:1,remainingQty:0}];
 assert.throws(()=>costs.buildSaleReturnAllocations(layers,original,[],7,1,'bad-sale-return',0,null,blue),/not present/);
 assert.throws(()=>costs.buildSaleReturnAllocations(layers,original,[],7,1,'missing-sale-return',0,null,''),/variant is required/);
 assert.throws(()=>costs.buildPurchaseReturnAllocations(layers,original,7,1,blue),/missing/);
 assert.throws(()=>costs.buildPurchaseReturnAllocations(layers,original,7,1,''),/variant is required/);
});

test('color-only and size-only dimensions remain optional when not selected',()=>{
 const colorOnly={enabled:true,colors:['مشکی'],sizes:[],trackColor:true,trackSize:false};
 const sizeOnly={enabled:true,colors:[],sizes:['۴۰'],trackColor:false,trackSize:true};
 assert.deepEqual(api.normalizeSelection(colorOnly,{color:'مشکی'}),{color:'مشکی',size:'',variantKey:JSON.stringify(['مشکی',''])});
 assert.deepEqual(api.normalizeSelection(colorOnly,{}),{color:'',size:'',variantKey:''});
 assert.deepEqual(api.normalizeSelection(sizeOnly,{size:'۴۰'}),{color:'',size:'۴۰',variantKey:JSON.stringify(['','۴۰'])});
 assert.deepEqual(api.normalizeSelection(sizeOnly,{}),{color:'',size:'',variantKey:''});
});
test('same product can retain separate invoice rows for distinct variants',()=>{
 const product={id:7,variantConfig:{enabled:true,colors:['مشکی','آبی'],sizes:[],trackColor:true,trackSize:false}};
 const rows=api.validateInvoiceLines(new Map([[7,product]]),[
  {productId:7,qty:2,color:'مشکی'},
  {productId:7,qty:3,color:'آبی'}
 ]);
 assert.equal(rows.length,2);
 assert.notEqual(rows[0].variantKey,rows[1].variantKey);
 assert.deepEqual(rows.map(x=>x.qty),[2,3]);
});

test('returnable quantities are limited independently per variant and split duplicate rows safely',()=>{
 const black=JSON.stringify(['مشکی','۴۰']),blue=JSON.stringify(['آبی','۴۰']);
 const original=[
  {productId:7,variantKey:black,qty:1},
  {productId:7,variantKey:blue,qty:2},
  {productId:7,variantKey:black,qty:2}
 ];
 const returned=[{productId:7,variantKey:black,qty:2},{productId:7,variantKey:blue,qty:1}];
 assert.deepEqual(api.returnableQuantities(original,returned),[1,1,0]);
});

test('return limits derive variant identity when legacy rows contain color and size only',()=>{
 const original=[{productId:9,color:'مشکی',size:'۴۰',qty:2},{productId:9,color:'آبی',size:'۴۰',qty:3}];
 const returned=[{productId:9,color:'مشکی',size:'۴۰',qty:1}];
 assert.deepEqual(api.returnableQuantities(original,returned),[1,3]);
});
