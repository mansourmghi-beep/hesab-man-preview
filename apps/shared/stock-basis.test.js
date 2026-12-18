import test from 'node:test';
import assert from 'node:assert/strict';
import { createStockBasis, stockBasisDependencies, captureStockBasisFromSnapshot } from './stock-basis.js';
import { prepareRemoteChanges } from './offline-repository.js';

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


test('captures per-product predecessor chains in durable sequence order from a local snapshot', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  const manual='923e4567-e89b-42d3-a456-426614174000';
  const earlierInvoice='a23e4567-e89b-42d3-a456-426614174000';
  const laterInvoice='b23e4567-e89b-42d3-a456-426614174000';
  const snapshot = captureStockBasisFromSnapshot({
    storeId, deviceId, nextSequence: 4,
    invoiceItems:[{product_id:p1},{product_id:p2},{product_id:p1}],
    localEntities:[
      {storeId,entityTable:'stock_movements',serverRevision:12,payload:{product_id:p1}},
      {storeId,entityTable:'stock_movements',serverRevision:8,payload:{product_id:p2}}
    ],
    syncCommands:[
      {storeId,deviceId,commandId:laterInvoice,entityType:'stock_post_intents',stockSequence:3,payload:{
        invoice_id:laterInvoice,stock_basis:{version:1,products:[{product_id:p1}]}
      }},
      {storeId,deviceId,commandId:manual,entityType:'stock_commands',stockSequence:1,payload:{product_id:p1}},
      {storeId,deviceId,commandId:earlierInvoice,entityType:'stock_post_intents',stockSequence:2,payload:{
        invoice_id:earlierInvoice,stock_basis:{version:1,products:[{product_id:p1},{product_id:p2}]}
      }}
    ]
  });
  assert.deepEqual(snapshot.products,[
    {product_id:p1,base_stock_revision:12,predecessor_invoice_ids:[earlierInvoice,laterInvoice],predecessor_stock_command_ids:[manual]},
    {product_id:p2,base_stock_revision:8,predecessor_invoice_ids:[earlierInvoice],predecessor_stock_command_ids:[]}
  ]);
});

test('matches posted invoice predecessors by stock movement source_id', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  const earlierInvoice='a23e4567-e89b-42d3-a456-426614174000';
  const basis = captureStockBasisFromSnapshot({
    storeId,deviceId,nextSequence:3,
    invoiceItems:[{product_id:p1}],
    localEntities:[{
      storeId,entityTable:'stock_movements',serverRevision:15,
      payload:{product_id:p1,source_type:'invoice',source_id:earlierInvoice}
    }],
    syncCommands:[{
      storeId,deviceId,commandId:earlierInvoice,entityType:'stock_post_intents',
      payload:{invoice_id:earlierInvoice,stock_basis:{version:1,products:[{product_id:p1}]}}
    }]
  });
  assert.deepEqual(basis.products[0].predecessor_invoice_ids,[]);
  assert.equal(basis.products[0].base_stock_revision,15);
});

test('preserves stock movement source identity and global revision through remote sync ingestion', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  const earlierInvoice='a23e4567-e89b-42d3-a456-426614174000';
  const movementId='c23e4567-e89b-42d3-a456-426614174000';
  const [record]=prepareRemoteChanges([{
    revision:27,entity_table:'stock_movements',entity_id:movementId,
    operation:'insert',device_id:deviceId,payload:{
      id:movementId,store_id:storeId,product_id:p1,source_type:'invoice',
      source_id:earlierInvoice,quantity_delta:-2,unit_cost_toman:500
    }
  }],{storeId});
  assert.equal(record.serverRevision,27);
  assert.equal(record.payload.source_type,'invoice');
  assert.equal(record.payload.source_id,earlierInvoice);
  const basis=captureStockBasisFromSnapshot({
    storeId,deviceId,nextSequence:3,invoiceItems:[{product_id:p1}],
    localEntities:[record],syncCommands:[{
      storeId,deviceId,commandId:earlierInvoice,entityType:'stock_post_intents',
      payload:{invoice_id:earlierInvoice,stock_basis:{version:1,products:[{product_id:p1}]}}
    }]
  });
  assert.equal(basis.products[0].base_stock_revision,27);
  assert.deepEqual(basis.products[0].predecessor_invoice_ids,[]);
});

test('does not mistake a non-invoice movement source_id for an invoice predecessor', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  const earlierInvoice='a23e4567-e89b-42d3-a456-426614174000';
  assert.throws(()=>captureStockBasisFromSnapshot({
    storeId,deviceId,nextSequence:3,
    invoiceItems:[{product_id:p1}],
    localEntities:[{
      storeId,entityTable:'stock_movements',serverRevision:15,
      payload:{product_id:p1,source_type:'manual_adjustment',source_id:earlierInvoice}
    }],
    syncCommands:[{
      storeId,deviceId,commandId:earlierInvoice,entityType:'stock_post_intents',
      payload:{invoice_id:earlierInvoice,stock_basis:{version:1,products:[{product_id:p1}]}}
    }]
  }),/stock_basis_unsequenced_predecessor/);
});

test('reads an earlier invoice intent sequence from its immutable payload', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  const earlierInvoice='a23e4567-e89b-42d3-a456-426614174000';
  const basis = captureStockBasisFromSnapshot({
    storeId,deviceId,nextSequence:3,
    invoiceItems:[{product_id:p1}],
    localEntities:[],
    syncCommands:[{
      storeId,deviceId,commandId:earlierInvoice,entityType:'stock_post_intents',
      payload:{invoice_id:earlierInvoice,device_sequence:2,stock_basis:{version:1,products:[{product_id:p1}]}}
    }]
  });
  assert.deepEqual(basis.products[0].predecessor_invoice_ids,[earlierInvoice]);
});

test('fails closed when an earlier pending stock command has no durable sequence', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  assert.throws(()=>captureStockBasisFromSnapshot({
    storeId,deviceId,nextSequence:2,
    invoiceItems:[{product_id:p1}],
    localEntities:[],
    syncCommands:[{storeId,deviceId,commandId:c1,entityType:'stock_commands',payload:{product_id:p1}}]
  }),/stock_basis_unsequenced_predecessor/);
});

test('rejects duplicate device sequence numbers for relevant stock operations', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  assert.throws(()=>captureStockBasisFromSnapshot({
    storeId,deviceId,nextSequence:3,
    invoiceItems:[{product_id:p1}],
    localEntities:[],
    syncCommands:[
      {storeId,deviceId,commandId:c1,entityType:'stock_commands',stockSequence:1,payload:{product_id:p1}},
      {storeId,deviceId,commandId:'623e4567-e89b-42d3-a456-426614174000',entityType:'stock_commands',stockSequence:1,payload:{product_id:p1}}
    ]
  }),/stock_basis_duplicate_sequence/);
});


test('uses the global sync event sequence as a per-product stock watermark without treating unrelated entity revisions as stock movements', () => {
  const storeId='723e4567-e89b-42d3-a456-426614174000';
  const deviceId='823e4567-e89b-42d3-a456-426614174000';
  const basis = captureStockBasisFromSnapshot({
    storeId, deviceId, nextSequence: 2,
    invoiceItems:[{product_id:p1},{product_id:p2}],
    localEntities:[
      {storeId,entityTable:'products',serverRevision:91,payload:{id:p1,store_id:storeId}},
      {storeId,entityTable:'stock_movements',serverRevision:37,payload:{id:i1,product_id:p1}},
      {storeId,entityTable:'stock_movements',serverRevision:22,payload:{id:i2,product_id:p2}},
      {storeId,entityTable:'invoices',serverRevision:105,payload:{id:c1,store_id:storeId}}
    ],
    syncCommands:[]
  });
  assert.deepEqual(basis.products,[
    {product_id:p1,base_stock_revision:37,predecessor_invoice_ids:[],predecessor_stock_command_ids:[]},
    {product_id:p2,base_stock_revision:22,predecessor_invoice_ids:[],predecessor_stock_command_ids:[]}
  ]);
});
