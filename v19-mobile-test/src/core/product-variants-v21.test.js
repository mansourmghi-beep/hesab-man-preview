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
