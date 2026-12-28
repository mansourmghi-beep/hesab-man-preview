(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManVariantCatalogV21=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const clean=value=>String(value??'').trim();
 const unique=values=>[...new Set((Array.isArray(values)?values:[]).map(clean).filter(Boolean))];
 function normalize(input){
  const row=input&&typeof input==='object'?input:{};
  const groups=(Array.isArray(row.sizeGroups)?row.sizeGroups:[]).map((g,index)=>({
   id:clean(g&&g.id)||('size-group-'+(index+1)),
   name:clean(g&&g.name),
   sizes:unique(g&&g.sizes)
  })).filter(g=>g.name&&g.sizes.length);
  const seen=new Set();
  return {id:'shared',colors:unique(row.colors),sizeGroups:groups.filter(g=>{if(seen.has(g.id))return false;seen.add(g.id);return true;})};
 }
 function mergeLegacy(catalog,products){
  const next=normalize(catalog),colors=[...next.colors],groups=[...next.sizeGroups];
  for(const p of products||[]){
   const cfg=p&&p.variantConfig||{};
   for(const c of unique(cfg.colors))if(!colors.some(x=>x.toLocaleLowerCase('fa')===c.toLocaleLowerCase('fa')))colors.push(c);
   const sizes=unique(cfg.sizes);
   if(sizes.length){
    const id=clean(cfg.sizeGroupId)||'legacy-sizes';
    const existing=groups.find(g=>g.id===id);
    if(existing)existing.sizes=unique([...existing.sizes,...sizes]);
    else groups.push({id,name:clean(cfg.sizeGroupName)||'سایزبندی قبلی',sizes});
   }
  }
  return normalize({colors,sizeGroups:groups});
 }
 function addColor(catalog,value){
  const next=normalize(catalog),color=clean(value);
  if(!color)throw new Error('نام رنگ خالی است');
  if(next.colors.some(x=>x.toLocaleLowerCase('fa')===color.toLocaleLowerCase('fa')))return next;
  next.colors.push(color);return normalize(next);
 }
 function saveSizeGroup(catalog,name,sizes,id){
  const next=normalize(catalog),label=clean(name),values=unique(sizes),key=clean(id)||('size-group-'+Date.now());
  if(!label||!values.length)throw new Error('نام گروه و حداقل یک سایز لازم است');
  const existing=next.sizeGroups.findIndex(g=>g.id===key);
  const row={id:key,name:label,sizes:values};
  if(existing>=0)next.sizeGroups[existing]=row;else next.sizeGroups.push(row);
  return normalize(next);
 }
 return {normalize,mergeLegacy,addColor,saveSizeGroup};
});
