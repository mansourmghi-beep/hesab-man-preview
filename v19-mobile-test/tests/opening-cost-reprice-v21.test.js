'use strict';
const assert=require('node:assert/strict');
const {repriceOpeningCostLayer}=require('../src/core/inventory-cost-layers-v21.js');

{
 const layers=[
  {id:'opening:7',productId:7,unitCost:100,initialQty:3,remainingQty:1,sourceType:'opening'},
  {id:'purchase:7:1',productId:7,unitCost:150,initialQty:2,remainingQty:1,sourceType:'purchase'}
 ];
 const invoices=[
  {id:11,type:'sale',items:[{productId:7,qty:2,price:220,costPrice:null,costTotal:250,costAllocations:[
   {layerId:'opening:7',qty:1,unitCost:100},{layerId:'purchase:7:1',qty:1,unitCost:150}
  ]}]},
  {id:12,type:'saleReturn',discountAmount:0,profitAmount:120,items:[{productId:7,qty:1,price:220,costPrice:100,costTotal:100,costAllocations:[
   {layerId:'opening:7',qty:1,unitCost:100}
  ]}]},
  {id:13,type:'sale',items:[{productId:7,qty:1,price:200,costPrice:150,costTotal:150,costAllocations:[
   {layerId:'purchase:7:1',qty:1,unitCost:150}
  ]}]}
 ];
 const result=repriceOpeningCostLayer(layers,invoices,7,120);
 assert.equal(result.changed,true);
 assert.equal(layers[0].unitCost,120);
 assert.equal(result.updatedInvoices.length,2);
 const sale=result.updatedInvoices.find(x=>x.id===11);
 assert.equal(sale.items[0].costTotal,270);
 assert.equal(sale.items[0].costAllocations[0].unitCost,120);
 assert.equal(sale.items[0].costAllocations[1].unitCost,150);
 assert.equal(sale.items[0].costPrice,null);
 const saleReturn=result.updatedInvoices.find(x=>x.id===12);
 assert.equal(saleReturn.items[0].costTotal,120);
 assert.equal(saleReturn.profitAmount,100);
 assert.equal(invoices[2].items[0].costTotal,150);
}

{
 const layers=[{id:'opening:8',productId:8,unitCost:50,initialQty:2,remainingQty:2}];
 const result=repriceOpeningCostLayer(layers,[],8,50);
 assert.equal(result.changed,false);
 assert.equal(result.updatedInvoices.length,0);
}

{
 const result=repriceOpeningCostLayer([],[],9,75);
 assert.equal(result.changed,false);
 assert.equal(result.updatedInvoices.length,0);
}

console.log('Opening inventory cost repricing tests passed');
