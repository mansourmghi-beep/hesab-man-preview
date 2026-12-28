(function(root,factory){
 const api=factory(root);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManErrorLogV21=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
 'use strict';
 const STORAGE_KEY='hesab-man-error-log-v21';
 const MAX_ENTRIES=100;
 const COUNTER_KEY='hesab-man-error-counter-v21';
 const PREFIXES={product:'PRD',products:'PRD',invoice:'INV',invoices:'INV',purchase:'PUR',sale:'SAL',stock:'STK',inventory:'STK',report:'RPT',sync:'SYN',auth:'AUT',backup:'BKP',payment:'PAY',party:'PTY',check:'CHK',system:'SYS'};
 let memory=[];
 function clean(value,max=240){
  return String(value??'').replace(/[\r\n\t]+/g,' ').replace(/(password|passwd|token|authorization|secret|رمز عبور)\s*[:=]\s*[^\s,;]+/gi,'$1=[حذف شد]').replace(/https?:\/\/[^\s)]+/g,'[نشانی حذف شد]').slice(0,max);
 }
 function read(){
  try{const parsed=JSON.parse(root.localStorage?.getItem(STORAGE_KEY)||'[]');return Array.isArray(parsed)?parsed.slice(0,MAX_ENTRIES):[];}catch(_){return memory.slice();}
 }
 function write(rows){
  memory=rows.slice(0,MAX_ENTRIES);
  try{root.localStorage?.setItem(STORAGE_KEY,JSON.stringify(memory));}catch(_){}
 }
 function areaFrom(context){
  const raw=String(context||'system').toLowerCase();
  for(const key of Object.keys(PREFIXES))if(raw.includes(key))return key;
  return 'system';
 }
 function capture(error,context){
  const options=typeof context==='string'?{area:context}:(context||{});
  const area=areaFrom(options.area||options.context||'system'),prefix=PREFIXES[area]||'SYS';
  const rows=read();
  let counters={};
  try{counters=JSON.parse(root.localStorage?.getItem(COUNTER_KEY)||'{}')||{};}catch(_){}
  const sequence=Math.max(Number(counters[prefix]||0),rows.filter(x=>x.code&&x.code.startsWith(prefix+'-')).length)+1;
  counters[prefix]=sequence;
  try{root.localStorage?.setItem(COUNTER_KEY,JSON.stringify(counters));}catch(_){}
  const source=error instanceof Error?error:new Error(clean(error,300));
  const stack=clean(source.stack||'',900);
  const entry={
   id:'err-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,7),
   code:prefix+'-'+String(sequence).padStart(3,'0'),
   area,action:clean(options.action||'runtime',80),
   message:clean(source.message||source,300),
   name:clean(source.name||'Error',60),
   stack,version:clean(options.version||'21.5 آزمایشی',40),
   page:clean(options.page||'',60),time:new Date().toISOString()
  };
  write([entry,...rows].slice(0,MAX_ENTRIES));
  return entry;
 }
 function list(){return read();}
 function clear(){write([]);return true;}
 function formatReport(entries){
  const rows=Array.isArray(entries)?entries:list();
  return ['گزارش خطاهای حساب من ۲۱','تعداد خطا: '+rows.length,'---',...rows.map(x=>[
   'کد: '+x.code,'بخش: '+x.area,'عملیات: '+x.action,'زمان: '+x.time,
   'نسخه: '+x.version,'صفحه: '+(x.page||'نامشخص'),'نوع: '+x.name,
   'شرح فنی: '+x.message,x.stack?'ردیابی: '+x.stack:''
  ].filter(Boolean).join('\n'))].join('\n\n');
 }
 return {capture,list,clear,formatReport,storageKey:STORAGE_KEY,maxEntries:MAX_ENTRIES};
});
