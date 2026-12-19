import test from 'node:test';
import assert from 'node:assert/strict';
import { syncWithSupabase } from './supabase-sync.js';

const storeId = 'a2b3c4d5-1111-4222-8333-123456789abc';
const userId = 'c2b3c4d5-1111-4222-8333-123456789abc';
const deviceA = 'b2b3c4d5-1111-4222-8333-123456789abc';
const deviceB = 'e2b3c4d5-1111-4222-8333-123456789abc';
const invoiceId = 'd2b3c4d5-1111-4222-8333-123456789abc';
const paymentId = 'f2b3c4d5-1111-4222-8333-123456789abc';
const checkId = '12b3c4d5-1111-4222-8333-123456789abc';
const checkCommandId = '22b3c4d5-1111-4222-8333-123456789abc';

function makeQueue(deviceId, commands = [], transitions = []) {
  const pending = [...commands];
  const checkPending = [...transitions];
  const state = { cursor: 0, acknowledged: [], checkAcknowledged: [], applied: [] };
  return {
    state,
    async listSyncCommands() { return [...pending]; },
    async getLocalEntity({ entityId }) {
      return entityId === invoiceId ? { payload: { status: 'posted' } } : null;
    },
    async markSyncCommandSending() {},
    async acknowledgeSyncCommand(id) {
      state.acknowledged.push(id);
      const index = pending.findIndex(row => row.commandId === id);
      if (index >= 0) pending.splice(index, 1);
    },
    async recordSyncConflict() {},
    async markSyncCommandFailed() {},
    async getSyncCursor() { return { cursor: state.cursor }; },
    async saveSyncCursor(_store, cursor) { state.cursor = cursor; },
    async markLocalEntitySynced() {},
    async markLocalEntityConflict() {},
    async markLocalEntityFailed() {},
    async listCheckTransitionCommands() { return [...checkPending]; },
    async markCheckTransitionSending() {},
    async acknowledgeCheckTransitionCommand(id) {
      state.checkAcknowledged.push(id);
      const index = checkPending.findIndex(row => row.commandId === id);
      if (index >= 0) checkPending.splice(index, 1);
    },
    async failCheckTransitionCommand() {},
    deviceId
  };
}

function makeCommand({ commandId, entityType, entityId, payload }) {
  return {
    commandId, storeId, deviceId: deviceA, actorId: userId,
    entityType, entityId, operation: 'insert', baseRevision: 0,
    createdAt: '2026-12-17T09:00:00.000Z', schemaVersion: 1,
    payload, status: 'pending', attempts: 0
  };
}

function makeSharedServer() {
  const inbox = new Map();
  const changes = [];
  const transitionReceipts = new Map();
  let revision = 0;
  let inboxId = 0;

  function appendChange(entityTable, entityId, payload, deviceId) {
    revision += 1;
    changes.push({
      revision, entity_table: entityTable, entity_id: entityId,
      operation: 'insert', payload, device_id: deviceId,
      actor_user_id: userId, created_at: '2026-12-17T09:01:00.000Z'
    });
  }

  const supabase = {
    async rpc(name, args) {
      if (name === 'receive_sync_batch') {
        for (const change of args.p_changes) {
          if (!inbox.has(change.idempotency_key)) {
            inbox.set(change.idempotency_key, {
              id: 'inbox-' + (++inboxId), store_id: args.p_store_id,
              device_id: args.p_device_id, idempotency_key: change.idempotency_key,
              entity_table: change.entity_table, entity_id: change.entity_id,
              payload: change.payload, status: 'queued', result: null
            });
          }
        }
        return { data: { received: args.p_changes.length, conflicts: 0 }, error: null };
      }
      if (name === 'process_sync_inbox_batch') {
        for (const row of inbox.values()) {
          if (row.store_id !== args.p_store_id || row.status !== 'queued') continue;
          appendChange(row.entity_table, row.entity_id, row.payload, row.device_id);
          row.status = 'applied';
          row.result = { status: 'applied' };
        }
        return { data: { processed: inbox.size, applied: inbox.size }, error: null };
      }
      if (name === 'transition_check_idempotent') {
        let result = transitionReceipts.get(args.p_command_id);
        if (!result) {
          appendChange('checks', args.p_check_id, {
            id: args.p_check_id, store_id: storeId,
            status: args.p_new_status, cleared_at: args.p_cleared_at
          }, deviceA);
          result = { check_id: args.p_check_id, status: args.p_new_status };
          transitionReceipts.set(args.p_command_id, result);
        }
        return { data: result, error: null };
      }
      if (name === 'pull_device_sync_page') {
        const available = changes.filter(row => row.revision > args.p_after_revision);
        const page = available.slice(0, args.p_limit);
        return {
          data: {
            changes: page,
            next_revision: page.length ? page[page.length - 1].revision : args.p_after_revision,
            has_more: available.length > page.length
          },
          error: null
        };
      }
      if (name === 'ack_device_sync') return { data: args.p_last_revision, error: null };
      throw new Error('unexpected_rpc_' + name);
    },
    from(table) {
      const filters = {};
      const builder = {
        select() { return this; },
        eq(key, value) { filters[key] = value; return this; },
        in(key, value) { filters[key] = value; return this; },
        then(resolve, reject) {
          const rows = table === 'sync_inbox'
            ? [...inbox.values()].filter(row =>
                (!filters.store_id || row.store_id === filters.store_id) &&
                (!filters.device_id || row.device_id === filters.device_id) &&
                (!filters.idempotency_key || filters.idempotency_key.includes(row.idempotency_key)))
            : [];
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        }
      };
      return builder;
    }
  };
  return { supabase, changes, inbox, transitionReceipts };
}

const context = deviceId => ({ storeId, deviceId, userId, role: 'owner' });

test('two independent devices replay an offline invoice, its receipt and a check transition exactly once', async () => {
  const invoiceCommandId = '32b3c4d5-1111-4222-8333-123456789abc';
  const paymentCommandId = '42b3c4d5-1111-4222-8333-123456789abc';
  const invoice = {
    id: invoiceId, store_id: storeId, status: 'posted',
    invoice_kind: 'sale', total_toman: 250000, invoice_number: '1001'
  };
  const payment = {
    id: paymentId, store_id: storeId, invoice_id: invoiceId,
    payment_kind: 'receipt', method: 'cash', amount_toman: 50000,
    is_cleared: true, paid_at: '2026-12-17T09:00:00.000Z'
  };
  const commandsA = [
    makeCommand({ commandId: invoiceCommandId, entityType: 'invoices', entityId: invoiceId, payload: invoice }),
    makeCommand({ commandId: paymentCommandId, entityType: 'payment_commands', entityId: paymentId, payload: payment })
  ];
  const transition = {
    commandId: checkCommandId, storeId, deviceId: deviceA, actorId: userId,
    checkId, newStatus: 'cleared', clearedAt: '2026-12-17T09:02:00.000Z',
    status: 'pending'
  };
  const server = makeSharedServer();
  const queueA = makeQueue(deviceA, commandsA, [transition]);
  const queueB = makeQueue(deviceB);
  const appliedA = [];
  const appliedB = [];

  const firstSync = await syncWithSupabase({
    supabase: server.supabase, context: context(deviceA), queue: queueA,
    applyRemoteChanges: async rows => { appliedA.push(...rows); }
  });

  assert.deepEqual(queueA.state.acknowledged.sort(), [invoiceCommandId, paymentCommandId].sort());
  assert.deepEqual(queueA.state.checkAcknowledged, [checkCommandId]);
  assert.equal(firstSync.pushedCommands, 2);
  assert.equal(firstSync.pull.changeCount, 3);
  assert.equal(server.changes.length, 3);

  // Repeating the sender sync must not create another invoice, payment or check transition.
  await syncWithSupabase({
    supabase: server.supabase, context: context(deviceA), queue: queueA,
    applyRemoteChanges: async rows => { appliedA.push(...rows); }
  });
  assert.equal(server.changes.length, 3);
  assert.equal(server.transitionReceipts.size, 1);

  const secondSync = await syncWithSupabase({
    supabase: server.supabase, context: context(deviceB), queue: queueB,
    applyRemoteChanges: async rows => { appliedB.push(...rows); }
  });

  assert.equal(secondSync.pull.changeCount, 3);
  assert.deepEqual(
    appliedB.map(row => row.entity_table).sort(),
    ['checks', 'invoices', 'payment_commands']
  );
  assert.equal(appliedB.find(row => row.entity_table === 'invoices').payload.invoice_number, '1001');
  assert.equal(appliedB.find(row => row.entity_table === 'payment_commands').payload.amount_toman, 50000);
  assert.equal(appliedB.find(row => row.entity_table === 'checks').payload.status, 'cleared');
  assert.equal(queueB.state.cursor, 3);
  assert.equal(server.changes.length, 3);
  assert.equal(appliedA.length, 3);
});
