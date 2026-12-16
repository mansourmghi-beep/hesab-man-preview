import test from 'node:test';
import assert from 'node:assert/strict';
import { syncWithSupabase } from './supabase-sync.js';

const storeId = 'a2b3c4d5-1111-4222-8333-123456789abc';
const userId = 'c2b3c4d5-1111-4222-8333-123456789abc';
const deviceId = 'b2b3c4d5-1111-4222-8333-123456789abc';
const productId = 'd2b3c4d5-1111-4222-8333-123456789abc';
const commandId = 'e2b3c4d5-1111-4222-8333-123456789abc';

function conflictQueue(command) {
  const state = { sending: [], acknowledged: [], conflicts: [], entityConflicts: [], cursor: 11 };
  return {
    state,
    async listPaymentReversalCommands() { return []; },
    async listCheckTransitionCommands() { return []; },
    async listSyncCommands() { return [command]; },
    async markSyncCommandSending(id) { state.sending.push(id); },
    async acknowledgeSyncCommand(id) { state.acknowledged.push(id); },
    async recordSyncConflict(id, conflict) { state.conflicts.push({ id, conflict }); },
    async markLocalEntityConflict(id, conflict) { state.entityConflicts.push({ id, conflict }); },
    async getSyncCursor() { return { cursor: state.cursor }; },
    async saveSyncCursor(_storeId, cursor) { state.cursor = cursor; }
  };
}

function queryResult(rows) {
  const filters = {};
  const builder = {
    select() { return this; },
    eq(key, value) { filters[key] = value; return this; },
    in(key, value) { filters[key] = value; return this; },
    then(resolve, reject) {
      const result = rows.filter(row =>
        Object.entries(filters).every(([key, value]) =>
          Array.isArray(value) ? value.includes(row[key]) : row[key] === value));
      return Promise.resolve({ data: result, error: null }).then(resolve, reject);
    }
  };
  return builder;
}

test('sync keeps a stale device edit pending as a conflict and stores both server and client snapshots', async () => {
  const localPayload = { id: productId, store_id: storeId, name: 'نسخه دستگاه دوم', revision: 4 };
  const serverPayload = { id: productId, store_id: storeId, name: 'نسخه دستگاه اول', revision: 5 };
  const command = {
    commandId, storeId, deviceId, actorId: userId, entityType: 'products',
    entityId: productId, operation: 'update', baseRevision: 4, payload: localPayload,
    status: 'pending', attempts: 0
  };
  const inboxId = 'inbox-conflict-1';
  const conflictId = 'conflict-1';
  const inboxRows = [{ id: inboxId, store_id: storeId, device_id: deviceId, idempotency_key: commandId, status: 'conflict', result: null }];
  const conflictRows = [{
    id: conflictId, inbox_id: inboxId, entity_table: 'products', entity_id: productId,
    base_revision: 4, server_revision: 5, client_payload: localPayload,
    server_payload: serverPayload, status: 'open'
  }];
  const calls = [];
  const supabase = {
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === 'receive_sync_batch') return { data: { received: 1, conflicts: 1 }, error: null };
      if (name === 'process_sync_inbox_batch') return { data: { processed: 0 }, error: null };
      if (name === 'pull_device_sync_page') return { data: { changes: [], next_revision: 11, has_more: false }, error: null };
      if (name === 'ack_device_sync') return { data: 11, error: null };
      throw new Error('unexpected_rpc_' + name);
    },
    from(table) {
      if (table === 'sync_inbox') return queryResult(inboxRows);
      if (table === 'sync_conflicts') return queryResult(conflictRows);
      throw new Error('unexpected_table_' + table);
    }
  };
  const queue = conflictQueue(command);
  const result = await syncWithSupabase({
    supabase, context: { storeId, deviceId, userId, role: 'owner' }, queue,
    processInbox: false, applyRemoteChanges: async () => {}
  });

  assert.equal(result.pushBatches[0].outcomes[0].status, 'conflict');
  assert.equal(result.pushBatches[0].conflicts, 1);
  assert.deepEqual(queue.state.sending, [commandId]);
  assert.deepEqual(queue.state.acknowledged, []);
  assert.equal(queue.state.conflicts.length, 1);
  assert.equal(queue.state.entityConflicts.length, 1);
  assert.deepEqual(queue.state.conflicts[0].conflict.clientPayload, localPayload);
  assert.deepEqual(queue.state.conflicts[0].conflict.serverPayload, serverPayload);
  assert.equal(queue.state.conflicts[0].conflict.serverRevision, 5);
  assert.equal(localPayload.name, 'نسخه دستگاه دوم');
  assert.ok(calls.some(call => call.name === 'receive_sync_batch'));
});

test('sync does not acknowledge the pull cursor when durable local application fails', async () => {
  const queue = {
    async listPaymentReversalCommands() { return []; },
    async listCheckTransitionCommands() { return []; },
    async listSyncCommands() { return []; },
    async getSyncCursor() { return { cursor: 7 }; },
    async saveSyncCursor(_storeId, cursor) { this.cursor = cursor; }
  };
  const calls = [];
  const supabase = {
    async rpc(name) {
      calls.push(name);
      if (name === 'process_sync_inbox_batch') return { data: { processed: 0 }, error: null };
      if (name === 'pull_device_sync_page') return {
        data: { changes: [{ revision: 8, entity_table: 'products', entity_id: productId, payload: { id: productId } }], next_revision: 8, has_more: false }, error: null
      };
      if (name === 'ack_device_sync') return { data: 8, error: null };
      throw new Error('unexpected_rpc_' + name);
    },
    from() { throw new Error('unexpected_table_query'); }
  };
  await assert.rejects(syncWithSupabase({
    supabase, context: { storeId, deviceId, userId, role: 'owner' }, queue,
    applyRemoteChanges: async () => { throw new Error('indexeddb_write_failed'); }
  }), /indexeddb_write_failed/);
  assert.equal(calls.includes('ack_device_sync'), false);
  assert.equal(queue.cursor, undefined);
});

test('sync does not advance the local cursor when server acknowledgement fails', async () => {
  const queue = {
    cursor: 7, saved: [],
    async listPaymentReversalCommands() { return []; },
    async listCheckTransitionCommands() { return []; },
    async listSyncCommands() { return []; },
    async getSyncCursor() { return { cursor: this.cursor }; },
    async saveSyncCursor(_storeId, cursor) { this.saved.push(cursor); this.cursor = cursor; }
  };
  const supabase = {
    async rpc(name) {
      if (name === 'process_sync_inbox_batch') return { data: { processed: 0 }, error: null };
      if (name === 'pull_device_sync_page') return {
        data: { changes: [{ revision: 8, entity_table: 'products', entity_id: productId, payload: { id: productId } }], next_revision: 8, has_more: false }, error: null
      };
      if (name === 'ack_device_sync') return { data: null, error: new Error('ack_network_error') };
      throw new Error('unexpected_rpc_' + name);
    },
    from() { throw new Error('unexpected_table_query'); }
  };
  await assert.rejects(syncWithSupabase({
    supabase, context: { storeId, deviceId, userId, role: 'owner' }, queue,
    applyRemoteChanges: async rows => { assert.equal(rows.length, 1); }
  }), /ack_network_error/);
  assert.equal(queue.cursor, 7);
  assert.deepEqual(queue.saved, []);
});
