import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareStockPostIntent } from './stock-post-intent.js';

const storeId='123e4567-e89b-42d3-a456-426614174000';
const deviceId='223e4567-e89b-42d3-a456-426614174000';
const actorId='323e4567-e89b-42d3-a456-426614174000';
const invoiceId='423e4567-e89b-42d3-a456-426614174000';
const commandId='523e4567-e89b-42d3-a456-426614174000';
const productId='623e4567-e89b-42d3-a456-426614174000';
const basis={version:1,products:[{
  product_id:productId,base_stock_revision:7,
  predecessor_invoice_ids:[],predecessor_stock_command_ids:[]
}]};

const input={
  context:{storeId,deviceId,userId:actorId},
  invoiceId,commandId,sequence:1,stockBasis:basis,
  createdAt:'2026-12-18T00:00:00.000Z'
};

test('creates an immutable insert intent with explicit device sequence and stock basis',()=>{
  const intent=prepareStockPostIntent(input);
  assert.equal(intent.entityType,'stock_post_intents');
  assert.equal(intent.operation,'insert');
  assert.equal(intent.baseRevision,0);
  assert.equal(intent.payload.invoice_id,invoiceId);
  assert.equal(intent.payload.device_sequence,1);
  assert.deepEqual(intent.payload.stock_basis,basis);
  assert.ok(Object.isFrozen(intent));
  assert.ok(Object.isFrozen(intent.payload));
});

test('rejects invalid identities, sequence and basis',()=>{
  assert.throws(()=>prepareStockPostIntent({...input,sequence:0}),/sequence_invalid/);
  assert.throws(()=>prepareStockPostIntent({...input,invoiceId:'bad'}),/invoice_id_invalid/);
  assert.throws(()=>prepareStockPostIntent({...input,stockBasis:{version:2,products:[]}}),/version_unsupported/);
});

test('normalizes UUID identities and timestamps without deriving sequence from time',()=>{
  const intent=prepareStockPostIntent({...input,sequence:9,createdAt:'2026-12-18T03:00:00+03:30'});
  assert.equal(intent.payload.device_sequence,9);
  assert.equal(intent.createdAt,'2026-12-18T00:00:00.000Z');
  assert.equal(intent.payload.store_id,storeId);
});
