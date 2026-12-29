const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../../index.html'),'utf8');
const sw=fs.readFileSync(require('node:path').join(__dirname,'../../sw.js'),'utf8');

test('product editor builds color options from the shared catalog as DOM options',()=>{
  assert.match(html,/async function openProductModal\(id\)\s*\{\s*await loadVariantCatalog\(\);/);
  assert.match(html,/<select id="p-colors" multiple[^>]*><\/select>/);
  assert.match(html,/colorSelect\.replaceChildren\(\.\.\.availableColors\.map\(color=>new Option\(color,color\)\)\)/);
  assert.doesNotMatch(html,/p-colors[^\n]*\\\\\$\{/);
});

test('product editor loads size groups and populates actual sizes when a group is selected',()=>{
  assert.match(html,/for\(const group of \(variantCatalog\.sizeGroups\|\|\[\]\)\)sizeGroupSelect\.add\(new Option\(group\.name,group\.id\)\)/);
  assert.match(html,/sizeSelect\.replaceChildren\(\.\.\.available\.map\(value=>new Option\(value,value\)\)\)/);
  assert.match(html,/sizeGroupSelect\.addEventListener\('change',\(\)=>refreshProductSizeOptions\(\)\)/);
});

test('service worker refreshes old cached product editor assets',()=>{
  assert.match(sw,/hesab-man-preview-v21-4/);
  assert.match(html,/serviceWorker\.register\('sw\.js',\{updateViaCache:'none'\}\)/);
});
