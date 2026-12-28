'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('./variant-catalog-v21.js');
test('shared colors are normalized and case-insensitive duplicates are avoided',()=>{
 let c=api.addColor({colors:['مشکی'],sizeGroups:[]},' مشکی ');
 assert.deepEqual(c.colors,['مشکی']);
 c=api.addColor(c,'سرمه‌ای');
 assert.deepEqual(c.colors,['مشکی','سرمه‌ای']);
});
test('size groups keep different sizing systems independent',()=>{
 let c=api.saveSizeGroup({colors:[],sizeGroups:[]},'شلوار خارجی',['۳۱','۳۲','۳۸'],'foreign');
 c=api.saveSizeGroup(c,'شلوار ایرانی',['۳۸','۴۰','۵۲'],'iranian');
 assert.deepEqual(c.sizeGroups.map(g=>g.sizes),[['۳۱','۳۲','۳۸'],['۳۸','۴۰','۵۲']]);
});
test('legacy product options are retained in shared catalog',()=>{
 const c=api.mergeLegacy({colors:[],sizeGroups:[]},[{variantConfig:{colors:['آبی'],sizes:['M','XL']}}]);
 assert.deepEqual(c.colors,['آبی']);
 assert.deepEqual(c.sizeGroups[0].sizes,['M','XL']);
});
