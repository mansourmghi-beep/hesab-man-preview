'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('./product-variants-v21.js');
test('variant config makes selected dimensions mandatory',()=>{
 const config={enabled:true,colors:['مشکی','سرمه‌ای'],sizes:['۴۰','۴۲'],trackColor:true,trackSize:true};
 assert.throws(()=>api.normalizeSelection(config,{color:'مشکی'}),/سایز/);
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
