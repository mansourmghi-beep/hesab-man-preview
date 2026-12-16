import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareRemoteChanges, prepareLocalEntityMutation } from './offline-repository.js';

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


const mutationContext = {
  userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
  storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
  deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
  role: 'owner'
};
const localEntityId = 'd2b3c4d5-1111-4222-8333-123456789abc';
const localCommandId = '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';

test('prepares an atomic local product insert and matching sync command', () => {
  const result = prepareLocalEntityMutation({
    context: mutationContext,
    entityTable: 'products',
    entityId: localEntityId,
    operation: 'insert',
    baseRevision: 0,
    commandId: localCommandId,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'کالا', unit_name: 'عدد' }
  });
  assert.equal(result.command.entityId, localEntityId);
  assert.equal(result.command.operation, 'insert');
  assert.equal(result.entity.entityRevision, 1);
  assert.equal(result.entity.pendingSync, true);
  assert.equal(result.entity.syncState, 'pending');
});

test('prepares update only against the exact local entity revision', () => {
  const currentRecord = {
    key: [mutationContext.storeId, 'products', localEntityId].join('|'),
    storeId: mutationContext.storeId,
    entityTable: 'products',
    entityId: localEntityId,
    entityRevision: 3,
    serverRevision: 15,
    deleted: false,
    pendingSync: false,
    syncState: 'synced',
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'نام قبلی' }
  };
  const result = prepareLocalEntityMutation({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'update', baseRevision: 3, commandId: localCommandId,
    currentRecord,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'نام جدید' }
  });
  assert.equal(result.command.baseRevision, 3);
  assert.equal(result.entity.entityRevision, 4);
  assert.equal(result.entity.serverRevision, 15);
  assert.throws(() => prepareLocalEntityMutation({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'update', baseRevision: 2, commandId: localCommandId, currentRecord,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'تغییر' }
  }), /local_entity_revision_mismatch/);
});

test('blocks local updates while an unresolved conflict exists', () => {
  const currentRecord = {
    entityRevision: 2, serverRevision: 10, deleted: false,
    pendingSync: true, syncState: 'conflict'
  };
  assert.throws(() => prepareLocalEntityMutation({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'update', baseRevision: 2, commandId: localCommandId, currentRecord,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'تغییر' }
  }), /unresolved_conflict/);
});

test('stock commands bind entity ID to the idempotency key', () => {
  const result = prepareLocalEntityMutation({
    context: mutationContext, entityTable: 'stock_commands',
    operation: 'insert', baseRevision: 0, commandId: localCommandId,
    payload: {
      id: localCommandId, store_id: mutationContext.storeId,
      action: 'adjust_in', product_id: localEntityId, quantity: 2
    }
  });
  assert.equal(result.command.entityId, localCommandId);
  assert.equal(result.command.commandId, localCommandId);
});

test('rejects local payloads that belong to another store', () => {
  assert.throws(() => prepareLocalEntityMutation({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'insert', baseRevision: 0, commandId: localCommandId,
    payload: { id: localEntityId, store_id: 'other', name: 'کالا' }
  }), /local_payload_identity_mismatch/);
});
