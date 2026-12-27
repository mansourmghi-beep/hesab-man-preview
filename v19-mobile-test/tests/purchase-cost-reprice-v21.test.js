'use strict';
const assert=require('node:assert/strict');
const {applyInvoiceLifecycleCostLayers}=require('../src/core/inventory-cost-layers-v21.js');

const layers=[
 {id:'purchase:old:0',productId:7,unitCost:100,initialQty:3,remainingQty:1.5,sourceType:'purchase',sourceInvoiceId:100},
 {id:'purchase:other:0',productId:7,unitCost:150,initialQty:2,remainingQty:2,sourceType:'purchase',sourceInvoiceId:200}
];
const purchase={
 id:100,type:'purchase',items:[{productId:7,qty:3,costPrice:100,costTotal:300,costAllocations:[{layerId:'purchase:old:0',qty:3,unitCost:100}]}]
};
const sale={
 id:101,type:'sale',items:[{productId:7,qty:2,price:200,costPrice:100,costTotal:200,costAllocations:[{layerId:'purchase:old:0',qty:2,unitCost:100}]}]
};
const saleReturn={
 id:102,type:'saleReturn',originalInvoiceId:101,discountAmount:0,profitAmount:100,
 items:[{productId:7,qty:1,price:200,costPrice:100,costTotal:100,costAllocations:[{layerId:'purchase:old:0',qty:1,unitCost:100}]}]
};
const purchaseReturn={
 id:103,type:'purchaseReturn',originalInvoiceId:100,
 items:[{productId:7,qty:0.5,price:100,costPrice:100,costTotal:50,costAllocations:[{layerId:'purchase:old:0',qty:0.5,unitCost:100}]}]
};
const unrelatedSale={
 id:104,type:'sale',items:[{productId:7,qty:1,price:200,costPrice:150,costTotal:150,costAllocations:[{layerId:'purchase:other:0',qty:1,unitCost:150}]}]
};
const replacement={...purchase,items:[{...purchase.items[0],costPrice:120,price:120}]};
const result=applyInvoiceLifecycleCostLayers({
 kind:'edit',oldInvoice:purchase,replacement,allInvoices:[purchase,sale,saleReturn,purchaseReturn,unrelatedSale],
 layers,operationId:'purchase-reprice-test'
});

assert.equal(layers[0].unitCost,120);
assert.equal(layers[1].unitCost,150);
assert.equal(result.replacementItems[0].costTotal,360);
assert.equal(result.updatedInvoices.length,3);

const revisedSale=result.updatedInvoices.find(x=>x.id===101);
assert.equal(revisedSale.items[0].costTotal,240);
assert.equal(revisedSale.items[0].costAllocations[0].unitCost,120);

const revisedSaleReturn=result.updatedInvoices.find(x=>x.id===102);
assert.equal(revisedSaleReturn.items[0].costTotal,120);
assert.equal(revisedSaleReturn.profitAmount,80);

const revisedPurchaseReturn=result.updatedInvoices.find(x=>x.id===103);
assert.equal(revisedPurchaseReturn.items[0].costTotal,60);
assert.equal(revisedPurchaseReturn.items[0].costAllocations[0].unitCost,120);

assert.equal(unrelatedSale.items[0].costTotal,150);
assert.equal(unrelatedSale.items[0].costAllocations[0].unitCost,150);
console.log('Purchase invoice cost repricing tests passed');
