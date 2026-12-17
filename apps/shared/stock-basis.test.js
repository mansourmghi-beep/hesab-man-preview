import test from 'node:test';
import assert from 'node:assert/strict';
import { createStockBasis, stockBasisDependencies } from './stock-basis.js';

const p1='123e4567-e89b-42d3-a456-426614174000';
const p2='223e4567-e89b-42d3-a456-426614174000';
const i1='323e4567-e89b-42d3-a456-426614174000';
const i2='423e4567-e89b-42d3-a456-426614174000';
const c1='523e4567-e89b-42d3-a456-426614174000';

test('normalizes product ordering while preserving each product predecessor order', () => {
  const basis=createStockBasis({version:1,products:[
    {product_id:p2,base_stock_revision:8,predecessor_invoice_ids:[i2,i1],predecessor_stock_command_ids:[]},
    {product_id:p1,base_stock_revision:3,predecessor_invoice_ids:[i1],predecessor_stock_command_ids:[c1]}
  ]});
  assert.deepEqual(basis.products.map(x=>x.product_id),[p1,p2]);
  assert.deepEqual(basis.products[1].predecessor_invoice_ids,[i2,i1]);
  assert.ok(Object.isFrozen(basis));
  assert.ok(Object.isFrozen(basis.products));
});

test('rejects unsupported versions, missing products and invalid revisions', () => {
  assert.throws(()=>createStockBasis({version:2,products:[{product_id:p1,base_stock_revision:0}]}),/version_unsupported/);
  assert.throws(()=>createStockBasis({version:1,products:[]}),/products_required/);
  assert.throws(()=>createStockBasis({version:1,products:[{product_id:p1,base_stock_revision:-1}]}),/revision_invalid/);
});

test('rejects duplicate products, malformed ids and duplicate predecessor ids', () => {
  assert.throws(()=>createStockBasis({version:1,products:[
    {product_id:p1,base_stock_revision:0},{product_id:p1,base_stock_revision:1}
  ]}),/product_duplicate/);
  assert.throws(()=>createStockBasis({version:1,products:[{product_id:'not-a-uuid',base_stock_revision:0}]}),/product_id_0_invalid/);
  assert.throws(()=>createStockBasis({version:1,products:[
    {product_id:p1,base_stock_revision:0,predecessor_invoice_ids:[i1,i1]}
  ]}),/predecessor_invoice_ids_duplicate/);
});

test('extracts unique cross-product dependencies without changing per-product order', () => {
  const deps=stockBasisDependencies({version:1,products:[
    {product_id:p1,base_stock_revision:4,predecessor_invoice_ids:[i2,i1],predecessor_stock_command_ids:[c1]},
    {product_id:p2,base_stock_revision:4,predecessor_invoice_ids:[i1],predecessor_stock_command_ids:[c1]}
  ]});
  assert.deepEqual(deps.invoiceIds,[i1,i2]);
  assert.deepEqual(deps.stockCommandIds,[c1]);
});
