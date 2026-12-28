'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('./product-status-report-v21.js');
const variantApi=require('./product-variants-v21.js');
const key=JSON.stringify(['مشکی','۴۰']);
test('product status separates classified stock from unclassified ledger balance',()=>{
 const report=api.summarizeProduct({product:{id:7,name:'شلوار',stock:8},layers:[{id:'a',productId:7,color:'مشکی',size:'۴۰',variantKey:key,remainingQty:3,unitCost:100},{id:'b',productId:7,variantKey:'',remainingQty:2,unitCost:80}],variantApi,stockMovements:[]});
 assert.equal(report.stock,8);assert.equal(report.classifiedStock,3);assert.equal(report.unclassifiedStock,5);assert.equal(report.unclassifiedLayerStock,2);
});
test('product profit follows settled-sale and linked-return recognition dates',()=>{
 const sale={id:1,type:'sale',date:10,subtotal:300,discountAmount:30,items:[{productId:7,qty:2,price:150,costTotal:160}]};
 const ret={id:2,type:'saleReturn',originalInvoiceId:1,date:20,items:[{productId:7,qty:1,price:135,costTotal:80}]};
 const invoices=[sale,ret];
 const report=api.summarizeProduct({product:{id:7,stock:1},invoices,start:0,end:30,isSaleSettled:()=>true,saleSettlementTimestamp:()=>15,variantApi});
 assert.equal(report.realizedSales,270-135);assert.equal(report.realizedProfit,(300-160-30)-(135-80));
});
test('voided invoices do not contribute to product metrics',()=>{
 const invoices=[{id:1,type:'sale',voided:true,items:[{productId:7,qty:2,price:100}]}];
 const report=api.summarizeProduct({product:{id:7,stock:0},invoices,isSaleSettled:()=>true,saleSettlementTimestamp:()=>1,variantApi});
 assert.equal(report.quantities.sale,0);assert.equal(report.realizedProfit,0);
});
test('profit ranking sorts by realized profit descending',()=>{
 const products=[{id:1,name:'الف',stock:0},{id:2,name:'ب',stock:0}];
 const invoices=[{id:1,type:'sale',subtotal:200,items:[{productId:1,qty:1,price:200,costTotal:100}]},{id:2,type:'sale',subtotal:200,items:[{productId:2,qty:1,price:200,costTotal:150}]}];
 const ranked=api.rankProducts({products,invoices,isSaleSettled:()=>true,saleSettlementTimestamp:()=>1,variantApi});
 assert.deepEqual(ranked.map(x=>x.productId),[1,2]);
});
