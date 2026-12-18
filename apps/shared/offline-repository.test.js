import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareRemoteChanges, prepareLocalEntityMutation, saveLocalEntity,
  applyRemoteChanges, getLocalEntity, listLocalConflicts, markLocalEntitySynced,
  markLocalEntityConflict, markLocalEntityFailed,
  saveLocalEntityBatch, saveStockPostIntent, captureAndSaveStockPostIntent
} from './offline-repository.js';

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


function createFakeDatabase() {
  const keyPaths = {
    local_entities: 'key',
    sync_commands: 'commandId',
    local_conflicts: 'conflictId',
    sync_cursors: 'storeId',
    device_identity: 'key',
    device_settings: 'key'
  };
  const stores = new Map(Object.keys(keyPaths).map(name => [name, new Map()]));
  return {
    stores,
    transaction(names, mode = 'readonly') {
      const working = new Map(names.map(name => [
        name,
        new Map([...(stores.get(name) || new Map())].map(([key, value]) => [key, structuredClone(value)]))
      ]));
      let pending = 0;
      let completionScheduled = false;
      let aborted = false;
      let finished = false;
      const tx = {
        error: null,
        oncomplete: null,
        onabort: null,
        onerror: null,
        objectStore(name) {
          const map = working.get(name);
          if (!map) throw new Error('store_not_in_transaction_' + name);
          const keyPath = keyPaths[name];
          const request = (read) => {
            const req = { result: undefined, error: null, onsuccess: null, onerror: null };
            pending += 1;
            queueMicrotask(() => {
              if (aborted) { pending -= 1; return; }
              try {
                req.result = read();
                req.onsuccess?.();
              } catch (error) {
                req.error = error;
                req.onerror?.();
              }
              pending -= 1;
              scheduleCompletion();
            });
            return req;
          };
          return {
            get(key) { return request(() => map.get(key) ? structuredClone(map.get(key)) : undefined); },
            getAll() { return request(() => [...map.values()].map(value => structuredClone(value))); },
            put(value) {
              map.set(value[keyPath], structuredClone(value));
              return {};
            },
            add(value) {
              const key = value[keyPath];
              if (map.has(key)) {
                tx.error = new Error('ConstraintError');
                tx.abort();
                return {};
              }
              map.set(key, structuredClone(value));
              return {};
            }
          };
        },
        abort() {
          if (aborted || finished) return;
          aborted = true;
          queueMicrotask(() => tx.onabort?.());
        }
      };
      function scheduleCompletion() {
        if (pending !== 0 || completionScheduled || aborted || finished) return;
        completionScheduled = true;
        queueMicrotask(() => {
          completionScheduled = false;
          if (pending !== 0 || aborted || finished) return;
          finished = true;
          if (mode === 'readwrite') {
            for (const [name, map] of working) stores.set(name, map);
          }
          tx.oncomplete?.();
        });
      }
      return tx;
    }
  };
}


test('captures invoice stock basis and persists intent, local marker and sequence atomically', async () => {
  const db = createFakeDatabase();
  const invoiceId = 'e2b3c4d5-1111-4222-8333-123456789abc';
  const productId = 'f2b3c4d5-1111-4222-8333-123456789abc';
  const stockCommandId = '1a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const invoiceCommandId = '2a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const invoiceKey = [mutationContext.storeId,'invoices',invoiceId].join('|');
  const itemId = '3a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  db.stores.get('local_entities').set(invoiceKey, {
    key: invoiceKey, storeId: mutationContext.storeId, entityTable: 'invoices',
    entityId: invoiceId, serverRevision: 0, entityRevision: 1, deleted: false,
    payload: { id: invoiceId, store_id: mutationContext.storeId, status: 'draft', invoice_kind: 'sale' },
    localMetadata: {}
  });
  const itemKey = [mutationContext.storeId,'invoice_items',itemId].join('|');
  db.stores.get('local_entities').set(itemKey, {
    key: itemKey, storeId: mutationContext.storeId, entityTable: 'invoice_items',
    entityId: itemId, serverRevision: 0, entityRevision: 1, deleted: false,
    payload: { id: itemId, store_id: mutationContext.storeId, invoice_id: invoiceId, product_id: productId, quantity: 2 }
  });
  const movementKey = [mutationContext.storeId,'stock_movements','4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10'].join('|');
  db.stores.get('local_entities').set(movementKey, {
    key: movementKey, storeId: mutationContext.storeId, entityTable: 'stock_movements',
    entityId: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10', serverRevision: 14, deleted: false,
    payload: { id: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10', store_id: mutationContext.storeId, product_id: productId, quantity_delta: 5 }
  });
  db.stores.get('sync_commands').set(stockCommandId, {
    commandId: stockCommandId, storeId: mutationContext.storeId, deviceId: mutationContext.deviceId,
    actorId: mutationContext.userId, entityType: 'stock_commands', entityId: stockCommandId,
    operation: 'insert', baseRevision: 0, schemaVersion: 1, stockSequence: 1, status: 'pending',
    payload: { id: stockCommandId, store_id: mutationContext.storeId, product_id: productId, action: 'opening', quantity: 5 }
  });
  db.stores.get('device_settings').set('stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId, {
    key: 'stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId, value: 1
  });

  const first = await captureAndSaveStockPostIntent({ context: mutationContext, invoiceId, commandId: invoiceCommandId }, { db });
  assert.equal(first.duplicate, false);
  assert.equal(first.sequence, 2);
  assert.deepEqual(first.stockBasis.products[0], {
    product_id: productId, base_stock_revision: 14,
    predecessor_invoice_ids: [], predecessor_stock_command_ids: [stockCommandId]
  });
  const savedInvoice = db.stores.get('local_entities').get(invoiceKey);
  assert.equal(savedInvoice.localMetadata.locallyPosted, true);
  assert.equal(savedInvoice.localMetadata.stockPostCommandId, invoiceCommandId);
  assert.equal(db.stores.get('sync_commands').get(invoiceCommandId).payload.device_sequence, 2);
  assert.equal(db.stores.get('sync_commands').get(invoiceCommandId).stockSequence, 2);
  assert.equal(db.stores.get('device_settings').get('stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId).value, 2);

  const retry = await captureAndSaveStockPostIntent({ context: mutationContext, invoiceId }, { db });
  assert.equal(retry.duplicate, true);
  assert.equal(retry.command.commandId, invoiceCommandId);
  assert.equal(db.stores.get('device_settings').get('stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId).value, 2);
});

test('chains a second offline invoice behind the first invoice intent', async () => {
  const db = createFakeDatabase();
  const firstInvoiceId = 'e2b3c4d5-1111-4222-8333-123456789abc';
  const secondInvoiceId = 'f2b3c4d5-1111-4222-8333-123456789abc';
  const productId = 'a2b3c4d5-2222-4222-8333-123456789abc';
  const firstItemId = 'b2b3c4d5-2222-4222-8333-123456789abc';
  const secondItemId = 'c2b3c4d5-2222-4222-8333-123456789abc';
  const firstCommandId = 'd2b3c4d5-2222-4222-8333-123456789abc';
  const secondCommandId = 'e2b3c4d5-2222-4222-8333-123456789abc';
  const firstKey = [mutationContext.storeId,'invoices',firstInvoiceId].join('|');
  const secondKey = [mutationContext.storeId,'invoices',secondInvoiceId].join('|');
  for (const [invoiceId,key,itemId] of [
    [firstInvoiceId,firstKey,firstItemId],
    [secondInvoiceId,secondKey,secondItemId]
  ]) {
    db.stores.get('local_entities').set(key, {
      key, storeId: mutationContext.storeId, entityTable: 'invoices',
      entityId: invoiceId, serverRevision: 0, entityRevision: 1, deleted: false,
      payload: { id: invoiceId, store_id: mutationContext.storeId, status: 'draft', invoice_kind: 'sale' },
      localMetadata: {}
    });
    const itemKey = [mutationContext.storeId,'invoice_items',itemId].join('|');
    db.stores.get('local_entities').set(itemKey, {
      key: itemKey, storeId: mutationContext.storeId, entityTable: 'invoice_items',
      entityId: itemId, serverRevision: 0, entityRevision: 1, deleted: false,
      payload: { id: itemId, store_id: mutationContext.storeId, invoice_id: invoiceId, product_id: productId, quantity: 1 }
    });
  }

  const first = await captureAndSaveStockPostIntent({
    context: mutationContext, invoiceId: firstInvoiceId, commandId: firstCommandId
  }, { db });
  const second = await captureAndSaveStockPostIntent({
    context: mutationContext, invoiceId: secondInvoiceId, commandId: secondCommandId
  }, { db });

  assert.equal(first.sequence, 1);
  assert.equal(second.sequence, 2);
  assert.deepEqual(second.stockBasis.products[0].predecessor_invoice_ids,[firstInvoiceId]);
  assert.deepEqual(second.stockBasis.products[0].predecessor_stock_command_ids,[]);
  assert.equal(db.stores.get('sync_commands').get(secondCommandId).stockSequence,2);
  assert.equal(db.stores.get('device_settings').get(
    'stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId
  ).value,2);
});

test('fails closed without changing invoice or outbox when predecessor lacks durable sequence', async () => {
  const db = createFakeDatabase();
  const invoiceId = 'e2b3c4d5-1111-4222-8333-123456789abc';
  const productId = 'f2b3c4d5-1111-4222-8333-123456789abc';
  const stockCommandId = '1a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const invoiceKey = [mutationContext.storeId,'invoices',invoiceId].join('|');
  const itemId = '3a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  db.stores.get('local_entities').set(invoiceKey, {
    key: invoiceKey, storeId: mutationContext.storeId, entityTable: 'invoices',
    entityId: invoiceId, serverRevision: 0, entityRevision: 1, deleted: false,
    payload: { id: invoiceId, store_id: mutationContext.storeId, status: 'draft' }, localMetadata: {}
  });
  const itemKey = [mutationContext.storeId,'invoice_items',itemId].join('|');
  db.stores.get('local_entities').set(itemKey, {
    key: itemKey, storeId: mutationContext.storeId, entityTable: 'invoice_items',
    entityId: itemId, serverRevision: 0, entityRevision: 1, deleted: false,
    payload: { id: itemId, store_id: mutationContext.storeId, invoice_id: invoiceId, product_id: productId, quantity: 1 }
  });
  db.stores.get('sync_commands').set(stockCommandId, {
    commandId: stockCommandId, storeId: mutationContext.storeId, deviceId: mutationContext.deviceId,
    entityType: 'stock_commands', entityId: stockCommandId, status: 'pending',
    payload: { id: stockCommandId, product_id: productId }
  });
  await assert.rejects(() => captureAndSaveStockPostIntent({ context: mutationContext, invoiceId }, { db }), /stock_basis_unsequenced_predecessor/);
  assert.equal(db.stores.get('sync_commands').size, 1);
  assert.equal(db.stores.get('local_entities').get(invoiceKey).localMetadata.locallyPosted, undefined);
});

test('saves local entities and outbox commands atomically and retries idempotently', async () => {
  const db = createFakeDatabase();
  const input = {
    context: mutationContext,
    entityTable: 'products',
    entityId: localEntityId,
    operation: 'insert',
    baseRevision: 0,
    commandId: localCommandId,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'کالا', unit_name: 'عدد' }
  };
  const first = await saveLocalEntity(input, { db });
  assert.equal(first.duplicate, false);
  assert.equal(db.stores.get('sync_commands').size, 1);
  assert.equal(db.stores.get('local_entities').size, 1);

  const retry = await saveLocalEntity(input, { db });
  assert.equal(retry.duplicate, true);
  assert.equal(db.stores.get('sync_commands').size, 1);

  await assert.rejects(() => saveLocalEntity({
    ...input,
    payload: { ...input.payload, name: 'نام متفاوت' }
  }, { db }), /idempotency_key_payload_mismatch/);
});

test('allows sequential offline edits using the optimistic entity revision', async () => {
  const db = createFakeDatabase();
  await saveLocalEntity({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'insert', baseRevision: 0, commandId: localCommandId,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'نسخه اول' }
  }, { db });
  const updated = await saveLocalEntity({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'update', baseRevision: 1,
    commandId: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'نسخه دوم' }
  }, { db });
  assert.equal(updated.entity.entityRevision, 2);
  assert.equal(db.stores.get('sync_commands').size, 2);
});

test('applies remote revisions and creates a conflict instead of overwriting pending local edits', async () => {
  const db = createFakeDatabase();
  const remoteInsert = {
    revision: 10, entity_table: 'products', entity_id: localEntityId,
    operation: 'insert',
    payload: { id: localEntityId, store_id: mutationContext.storeId, revision: 1, name: 'سرور' }
  };
  assert.deepEqual(await applyRemoteChanges([remoteInsert], mutationContext, { db }), {
    applied: 1, ignored: 0, conflicts: 0
  });

  await saveLocalEntity({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'update', baseRevision: 1, commandId: localCommandId,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'تغییر محلی' }
  }, { db });

  const remoteUpdate = {
    revision: 11, entity_table: 'products', entity_id: localEntityId,
    operation: 'update',
    payload: { id: localEntityId, store_id: mutationContext.storeId, revision: 2, name: 'تغییر دستگاه دیگر' }
  };
  const applied = await applyRemoteChanges([remoteUpdate], mutationContext, { db });
  assert.equal(applied.conflicts, 1);
  const local = await getLocalEntity({
    storeId: mutationContext.storeId, entityTable: 'products', entityId: localEntityId
  }, { db });
  assert.equal(local.payload.name, 'تغییر محلی');
  assert.equal(local.syncState, 'conflict');
  assert.equal((await listLocalConflicts({ storeId: mutationContext.storeId }, { db })).length, 1);

  const repeated = await applyRemoteChanges([remoteUpdate], mutationContext, { db });
  assert.equal(repeated.conflicts, 0);
  assert.equal(repeated.ignored, 1);
});

test('marking the final queued command synced preserves global sync revision until pull applies it', async () => {
  const db = createFakeDatabase();
  await applyRemoteChanges([{
    revision: 30, entity_table: 'products', entity_id: localEntityId,
    operation: 'insert',
    payload: { id: localEntityId, store_id: mutationContext.storeId, revision: 1, name: 'سرور' }
  }], mutationContext, { db });
  const saved = await saveLocalEntity({
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'update', baseRevision: 1, commandId: localCommandId,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'محلی' }
  }, { db });
  const commandStore = db.stores.get('sync_commands');
  const command = commandStore.get(localCommandId);
  commandStore.set(localCommandId, { ...command, status: 'acknowledged' });
  assert.equal(await markLocalEntitySynced(localCommandId, { db }), true);
  const local = await getLocalEntity({
    storeId: mutationContext.storeId, entityTable: 'products', entityId: localEntityId
  }, { db });
  assert.equal(local.pendingSync, false);
  assert.equal(local.serverRevision, 30);
  assert.equal(local.entityRevision, 2);
});


test('saves a product and its opening stock command atomically', async () => {
  const db = createFakeDatabase();
  const stockCommandId = '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const productMutation = {
    context: mutationContext,
    entityTable: 'products',
    entityId: localEntityId,
    operation: 'insert',
    baseRevision: 0,
    commandId: localCommandId,
    localMetadata: { legacyId: 17, categoryName: 'لوازم' },
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'کالای جدید' }
  };
  const stockMutation = {
    context: mutationContext,
    entityTable: 'stock_commands',
    entityId: stockCommandId,
    commandId: stockCommandId,
    operation: 'insert',
    baseRevision: 0,
    createdAt: '2026-12-16T00:00:00.001Z',
    payload: {
      id: stockCommandId,
      store_id: mutationContext.storeId,
      action: 'opening',
      product_id: localEntityId,
      quantity: 5,
      unit_cost_toman: 200,
      notes: 'موجودی افتتاحیه'
    }
  };
  const secondStockCommandId = '7a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const adjustmentMutation = {
    context: mutationContext,
    entityTable: 'stock_commands',
    entityId: secondStockCommandId,
    commandId: secondStockCommandId,
    operation: 'insert',
    baseRevision: 0,
    payload: {
      id: secondStockCommandId,
      store_id: mutationContext.storeId,
      action: 'adjustment_in',
      product_id: localEntityId,
      quantity: 1,
      unit_cost_toman: 250,
      notes: 'اصلاح موجودی'
    }
  };
  const results = await saveLocalEntityBatch([productMutation, stockMutation, adjustmentMutation], { db });
  assert.equal(results.length, 3);
  assert.equal(results.every(result => result.duplicate === false), true);
  assert.equal(db.stores.get('local_entities').size, 3);
  assert.equal(db.stores.get('sync_commands').size, 3);
  const queuedOpening = db.stores.get('sync_commands').get(stockCommandId);
  const queuedAdjustment = db.stores.get('sync_commands').get(secondStockCommandId);
  assert.equal(queuedOpening.stockSequence, 1);
  assert.deepEqual(queuedOpening.stockBasis.products[0].predecessor_stock_command_ids, []);
  assert.equal(queuedAdjustment.stockSequence, 2);
  assert.deepEqual(queuedAdjustment.stockBasis.products[0].predecessor_stock_command_ids, [stockCommandId]);
  assert.deepEqual(results[2].stockBasis, queuedAdjustment.stockBasis);
  assert.equal(db.stores.get('device_settings').get(
    'stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId
  ).value, 2);
  const product = await getLocalEntity({
    storeId: mutationContext.storeId, entityTable: 'products', entityId: localEntityId
  }, { db });
  assert.equal(product.localMetadata.categoryName, 'لوازم');
});

test('standalone manual stock commands share the durable sequence with post intents', async () => {
  const db = createFakeDatabase();
  const stockId = '9a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const input = {
    context: mutationContext, entityTable: 'stock_commands',
    commandId: stockId, operation: 'insert', baseRevision: 0,
    payload: {
      id: stockId, store_id: mutationContext.storeId,
      action: 'adjustment_in', product_id: localEntityId,
      quantity: 2, unit_cost_toman: 150, notes: 'اصلاح آزمایشی'
    }
  };
  const first = await saveLocalEntity(input, { db });
  assert.equal(first.sequence, 1);
  assert.equal(first.command.stockSequence, 1);
  assert.deepEqual(first.stockBasis.products, [{
    product_id: localEntityId, base_stock_revision: 0,
    predecessor_invoice_ids: [], predecessor_stock_command_ids: []
  }]);
  assert.deepEqual(first.command.stockBasis, first.stockBasis);
  const retry = await saveLocalEntity(input, { db });
  assert.equal(retry.duplicate, true);
  assert.equal(retry.sequence, 1);
  assert.equal(db.stores.get('device_settings').get(
    'stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId
  ).value, 1);
});

test('manual stock commands and invoice post intents consume one shared sequence', async () => {
  const db = createFakeDatabase();
  const stockId = '9b3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const manual = await saveLocalEntity({
    context: mutationContext, entityTable: 'stock_commands',
    commandId: stockId, operation: 'insert', baseRevision: 0,
    payload: {
      id: stockId, store_id: mutationContext.storeId,
      action: 'adjustment_in', product_id: localEntityId,
      quantity: 1, unit_cost_toman: 100, notes: 'اصلاح'
    }
  }, { db });
  const intent = await saveStockPostIntent({
    context: mutationContext,
    invoiceId: '5b3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    commandId: '6b3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    stockBasis: stockBasisFixture
  }, { db });
  assert.equal(manual.sequence, 1);
  assert.equal(intent.sequence, 2);
  assert.deepEqual(intent.command.payload.stock_basis.products[0].predecessor_stock_command_ids, [stockId]);
  const secondStockId = 'ac3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const secondManual = await saveLocalEntity({
    context: mutationContext, entityTable: 'stock_commands',
    commandId: secondStockId, operation: 'insert', baseRevision: 0,
    payload: {
      id: secondStockId, store_id: mutationContext.storeId,
      action: 'adjustment_out', product_id: localEntityId,
      quantity: 1, unit_cost_toman: null, notes: 'اصلاح بعدی'
    }
  }, { db });
  assert.equal(secondManual.sequence, 3);
  assert.deepEqual(secondManual.stockBasis.products[0].predecessor_stock_command_ids, [stockId]);
  assert.deepEqual(secondManual.stockBasis.products[0].predecessor_invoice_ids, [intent.command.payload.invoice_id]);
  assert.equal(db.stores.get('device_settings').get(
    'stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId
  ).value, 3);
});

test('batch save is atomic when any mutation is invalid', async () => {
  const db = createFakeDatabase();
  const productMutation = {
    context: mutationContext, entityTable: 'products', entityId: localEntityId,
    operation: 'insert', baseRevision: 0, commandId: localCommandId,
    payload: { id: localEntityId, store_id: mutationContext.storeId, name: 'کالا' }
  };
  const invalidStock = {
    context: mutationContext, entityTable: 'stock_commands',
    entityId: '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    commandId: '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    operation: 'insert', baseRevision: 0,
    payload: {
      id: '7a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: mutationContext.storeId,
      action: 'opening',
      product_id: localEntityId,
      quantity: 5,
      unit_cost_toman: 200,
      notes: 'موجودی افتتاحیه'
    }
  };
  await assert.rejects(() => saveLocalEntityBatch([productMutation, invalidStock], { db }), /local_payload_identity_mismatch/);
  assert.equal(db.stores.get('local_entities').size, 0);
  assert.equal(db.stores.get('sync_commands').size, 0);
});


const stockBasisFixture = {
  version: 1,
  products: [{
    product_id: 'd2b3c4d5-1111-4222-8333-123456789abc',
    base_stock_revision: 4,
    predecessor_invoice_ids: [],
    predecessor_stock_command_ids: []
  }]
};

test('allocates durable per-device stock sequence and stores the command atomically', async () => {
  const db = createFakeDatabase();
  const input = {
    context: mutationContext,
    invoiceId: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    commandId: '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    stockBasis: stockBasisFixture,
    createdAt: '2026-12-18T00:00:00.000Z'
  };
  const first = await saveStockPostIntent(input, { db });
  assert.equal(first.sequence, 1);
  assert.equal(first.duplicate, false);
  assert.equal(first.command.entityType, 'stock_post_intents');
  assert.equal(first.command.payload.device_sequence, 1);
  assert.equal(db.stores.get('sync_commands').size, 1);

  const retry = await saveStockPostIntent(input, { db });
  assert.equal(retry.sequence, 1);
  assert.equal(retry.duplicate, true);
  assert.equal(db.stores.get('sync_commands').size, 1);

  const next = await saveStockPostIntent({
    ...input,
    invoiceId: '7a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    commandId: '8a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10'
  }, { db });
  assert.equal(next.sequence, 2);
  assert.equal(db.stores.get('device_settings').get(
    'stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId
  ).value, 2);
  assert.equal(db.stores.get('sync_commands').size, 2);
});

test('rejects reusing a stock post command ID with a different basis', async () => {
  const db = createFakeDatabase();
  const input = {
    context: mutationContext,
    invoiceId: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    commandId: '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    stockBasis: stockBasisFixture
  };
  await saveStockPostIntent(input, { db });
  await assert.rejects(() => saveStockPostIntent({
    ...input,
    stockBasis: {
      ...stockBasisFixture,
      products: [{ ...stockBasisFixture.products[0], base_stock_revision: 5 }]
    }
  }, { db }), /idempotency_mismatch/);
  assert.equal(db.stores.get('device_settings').get(
    'stock-sequence:' + mutationContext.storeId + ':' + mutationContext.deviceId
  ).value, 1);
});


test('clears provisional invoice posting when server sync rejects or conflicts the draft', async () => {
  for (const outcome of ['rejected','conflict']) {
    const db = createFakeDatabase();
    const invoiceId = 'e2b3c4d5-1111-4222-8333-123456789abc';
    const commandId = outcome === 'rejected'
      ? '1a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10'
      : '2a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
    const key = [mutationContext.storeId,'invoices',invoiceId].join('|');
    db.stores.get('local_entities').set(key, {
      key, storeId: mutationContext.storeId, entityTable: 'invoices',
      entityId: invoiceId, serverRevision: 0, entityRevision: 1,
      deleted: false, pendingSync: true, syncState: 'pending',
      payload: { id: invoiceId, store_id: mutationContext.storeId, status: 'draft' },
      localMetadata: { locallyPosted: true, localPostedAt: '2026-12-18T10:00:00.000Z', keepThis: 'yes' }
    });
    db.stores.get('sync_commands').set(commandId, {
      commandId, storeId: mutationContext.storeId, deviceId: mutationContext.deviceId,
      actorId: mutationContext.userId, entityType: 'invoices', entityId: invoiceId,
      status: 'sending', payload: { id: invoiceId, store_id: mutationContext.storeId }
    });

    if (outcome === 'rejected') {
      await markLocalEntityFailed(commandId, 'invoice_transition_denied', { db });
    } else {
      await markLocalEntityConflict(commandId, {
        conflictId: '3a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
        serverRevision: 2, status: 'conflict'
      }, { db });
    }

    const saved = db.stores.get('local_entities').get(key);
    assert.equal(saved.localMetadata.locallyPosted, undefined);
    assert.equal(saved.localMetadata.localPostedAt, undefined);
    assert.equal(saved.localMetadata.keepThis, 'yes');
    assert.equal(saved.syncState, outcome);
    assert.equal(saved.pendingSync, true);
  }
});


test('clears provisional invoice posting when a pulled server revision conflicts with the local draft', async () => {
  const db = createFakeDatabase();
  const invoiceId = 'e2b3c4d5-1111-4222-8333-123456789abc';
  const key = [mutationContext.storeId,'invoices',invoiceId].join('|');
  db.stores.get('local_entities').set(key, {
    key, storeId: mutationContext.storeId, entityTable: 'invoices',
    entityId: invoiceId, serverRevision: 0, entityRevision: 1,
    deleted: false, pendingSync: true, syncState: 'pending',
    payload: { id: invoiceId, store_id: mutationContext.storeId, status: 'draft' },
    localMetadata: { locallyPosted: true, localPostedAt: '2026-12-18T10:00:00.000Z', keepThis: 'yes' }
  });
  const result = await applyRemoteChanges([{
    revision: 3, entity_table: 'invoices', entity_id: invoiceId,
    operation: 'update',
    payload: { id: invoiceId, store_id: mutationContext.storeId, status: 'posted' }
  }], mutationContext, { db });
  assert.equal(result.conflicts, 1);
  const saved = db.stores.get('local_entities').get(key);
  assert.equal(saved.localMetadata.locallyPosted, undefined);
  assert.equal(saved.localMetadata.localPostedAt, undefined);
  assert.equal(saved.localMetadata.keepThis, 'yes');
  assert.equal(saved.syncState, 'conflict');
  assert.equal(db.stores.get('local_conflicts').size, 1);
});
