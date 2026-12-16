import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareRemoteChanges } from './offline-repository.js';

const context = { storeId: 'a2b3c4d5-1111-4222-8333-123456789abc' };

test('validates and prepares a product change from the server journal', () => {
  const records = prepareRemoteChanges([{
    revision: 10,
    entity_table: 'products',
    entity_id: 'd2b3c4d5-1111-4222-8333-123456789abc',
    operation: 'insert',
    device_id: 'b2b3c4d5-1111-4222-8333-123456789abc',
    actor_user_id: 'c2b3c4d5-1111-4222-8333-123456789abc',
    payload: {
      id: 'd2b3c4d5-1111-4222-8333-123456789abc',
      store_id: context.storeId,
      name: 'کالای آزمایشی',
      deleted_at: null
    }
  }], context);
  assert.equal(records.length, 1);
  assert.equal(records[0].entityTable, 'products');
  assert.equal(records[0].serverRevision, 10);
  assert.equal(records[0].deleted, false);
  assert.equal(records[0].payload.name, 'کالای آزمایشی');
});

test('keeps only the newest event for the same entity in one page', () => {
  const entityId = 'd2b3c4d5-1111-4222-8333-123456789abc';
  const records = prepareRemoteChanges([
    { revision: 11, entity_table: 'products', entity_id: entityId, operation: 'insert', payload: { id: entityId, store_id: context.storeId, name: 'قدیمی' } },
    { revision: 13, entity_table: 'products', entity_id: entityId, operation: 'update', payload: { id: entityId, store_id: context.storeId, name: 'جدید' } },
    { revision: 12, entity_table: 'products', entity_id: entityId, operation: 'update', payload: { id: entityId, store_id: context.storeId, name: 'میانی' } }
  ], context);
  assert.equal(records.length, 1);
  assert.equal(records[0].serverRevision, 13);
  assert.equal(records[0].payload.name, 'جدید');
});

test('treats soft deletes and hard deletes as local tombstones', () => {
  const id = 'd2b3c4d5-1111-4222-8333-123456789abc';
  const records = prepareRemoteChanges([
    { revision: 20, entity_table: 'products', entity_id: id, operation: 'update', payload: { id, store_id: context.storeId, deleted_at: '2026-12-16T00:00:00Z' } },
    { revision: 21, entity_table: 'suppliers', entity_id: id, operation: 'delete', payload: { id, store_id: context.storeId } }
  ], context);
  assert.equal(records[0].deleted, true);
  assert.equal(records[1].deleted, true);
});

test('handles store and store-settings identity shapes without a row id', () => {
  const records = prepareRemoteChanges([
    { revision: 1, entity_table: 'stores', entity_id: context.storeId, operation: 'insert', payload: { id: context.storeId, name: 'گالری پرشین' } },
    { revision: 2, entity_table: 'store_settings', entity_id: context.storeId, operation: 'update', payload: { store_id: context.storeId, settings: {} } }
  ], context);
  assert.equal(records.length, 2);
  assert.equal(records[0].entityTable, 'stores');
  assert.equal(records[1].entityTable, 'store_settings');
});

test('rejects cross-store, malformed identity, unsupported entity and invalid revision', () => {
  const id = 'd2b3c4d5-1111-4222-8333-123456789abc';
  assert.throws(() => prepareRemoteChanges([
    { revision: 1, entity_table: 'products', entity_id: id, operation: 'insert', payload: { id, store_id: 'other' } }
  ], context), /cross_store/);
  assert.throws(() => prepareRemoteChanges([
    { revision: 1, entity_table: 'products', entity_id: 'other', operation: 'insert', payload: { id, store_id: context.storeId } }
  ], context), /identity_mismatch/);
  assert.throws(() => prepareRemoteChanges([
    { revision: 1, entity_table: 'auth.users', entity_id: id, operation: 'insert', payload: { id, store_id: context.storeId } }
  ], context), /unsupported_remote_entity/);
  assert.throws(() => prepareRemoteChanges([
    { revision: 0, entity_table: 'products', entity_id: id, operation: 'insert', payload: { id, store_id: context.storeId } }
  ], context), /invalid_remote_revision/);
});
