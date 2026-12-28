'use strict';
const assert=require('node:assert/strict');
const api=require('./error-log-v21.js');
const original=global.localStorage;
const store=new Map();
global.localStorage={getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
try{
 api.clear();
 const e=api.capture(new Error('purchase commit failed'),{area:'purchase',action:'commit',version:'21.5',page:'purchase'});
 assert.equal(e.code,'PUR-001');
 assert.equal(e.area,'purchase');
 assert.equal(api.list().length,1);
 const report=api.formatReport();
 assert.match(report,/PUR-001/);
 assert.match(report,/purchase commit failed/);
 api.capture(new Error('bad product'),{area:'product'});
 assert.equal(api.list()[0].code,'PRD-001');
 api.clear();
 assert.equal(api.list().length,0);
 const afterClear=api.capture(new Error('again'),{area:'purchase'});
 assert.equal(afterClear.code,'PUR-002');
 assert.match(api.formatReport(),/PUR-002/);
 console.log('Error log tests passed');
}finally{global.localStorage=original;}
