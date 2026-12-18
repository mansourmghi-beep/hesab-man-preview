import test from 'node:test';
import assert from 'node:assert/strict';
import { syncWithSupabase } from './supabase-sync.js';

const storeId = 'a2b3c4d5-1111-4222-8333-123456789abc';
const userId = 'c2b3c4d5-1111-4222-8333-123456789abc';
const deviceA = 'b2b3c4d5-1111-4222-8333-123456789abc';
const deviceB = 'e2b3c4d5-1111-4222-8333-123456789abc';
const commandId = '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
const productId = 'd2b3c4d5-1111-4222-8333-123456789abc';

function makeQueue(deviceId, initialCommands = []) {
  const pending = [...initialCommands];
  const state = { cursor: 0, acknowledged: [], localSynced: [] };
  return {
    state,
    async listSyncCommands() { return [...pending]; },
    async markSyncCommandSending(id) { return id; },
    async acknowledgeSyncCommand(id) {
      state.acknowledged.push(id);
      const index = pending.findIndex(item => item.commandId === id);
      if (index >= 0) pending.splice(index, 1);
    },
    async recordSyncConflict() {},
    async markSyncCommandFailed() {},
    async getSyncCursor() { return { cursor: state.cursor }; },
    async saveSyncCursor(_store, cursor) { state.cursor = cursor; },
    async markLocalEntitySynced(id) { state.localSynced.push(id); },
    async markLocalEntityConflict() {},
    async markLocalEntityFailed() {},
    async getLocalEntity() { return null; },
    deviceId
  };
}

function makeStockCommand() {
  return {
    commandId,
    storeId,
    deviceId: deviceA,
    actorId: userId,
    entityType: 'stock_commands',
    entityId: commandId,
    stockSequence: 1,
    stockBasis: { version: 1, products: [{ product_id: productId, base_stock_revision: 0, predecessor_invoice_ids: [], predecessor_stock_command_ids: [] }] },
    operation: 'insert',
    baseRevision: 0,
    createdAt: '2026-12-16T00:00:00.000Z',
    schemaVersion: 1,
    payload: {
      id: commandId,
      store_id: storeId,
      action: 'opening',
      product_id: productId,
      quantity: 5,
      unit_cost_toman: 1200,
      notes: null
    },
    status: 'pending',
    attempts: 0
  };
}

function makeServer({ failFirstInboxRead = false } = {}) {
  const inbox = new Map();
  const movements = new Map();
  const changes = [];
  let revision = 0;
  let inboxReadFailures = failFirstInboxRead ? 1 : 0;
  let nextInbox = 0;

  const supabase = {
    async rpc(name, args) {
      if (name === 'receive_sync_batch') {
        for (const change of args.p_changes) {
          const key = change.idempotency_key;
          if (!inbox.has(key)) {
            inbox.set(key, {
              id: 'inbox-' + (++nextInbox),
              store_id: args.p_store_id,
              device_id: args.p_device_id,
              idempotency_key: key,
              entity_table: change.entity_table,
              entity_id: change.entity_id,
              operation: change.operation,
              payload: change.payload,
              status: 'queued',
              result: null
            });
          }
        }
        return { data: { received: args.p_changes.length, conflicts: 0 }, error: null };
      }

      if (name === 'process_sync_inbox_batch') {
        for (const row of inbox.values()) {
          if (row.store_id !== args.p_store_id || row.status !== 'queued') continue;
          if (row.entity_table !== 'stock_commands') continue;
          const p = row.payload;
          const existing = movements.get(row.idempotency_key);
          let movement = existing;
          let status = 'already_recorded';
          if (!existing) {
            const id = 'f2b3c4d5-1111-4222-8333-123456789abc';
            movement = {
              id,
              store_id: storeId,
              product_id: p.product_id,
              movement_type: p.action,
              quantity_delta: Number(p.quantity),
              unit_cost_toman: Number(p.unit_cost_toman),
              cost_amount_toman: Number(p.quantity) * Number(p.unit_cost_toman),
              source_type: 'manual_opening',
              occurred_at: '2026-12-16T10:00:00.000Z',
              device_id: row.device_id,
              idempotency_key: row.idempotency_key,
              notes: p.notes,
              created_by: userId
            };
            movements.set(row.idempotency_key, movement);
            revision += 1;
            changes.push({
              revision,
              entity_table: 'stock_movements',
              entity_id: id,
              operation: 'insert',
              payload: movement,
              device_id: row.device_id,
              actor_user_id: userId,
              created_at: movement.occurred_at
            });
            status = 'recorded';
          }
          row.status = 'applied';
          row.result = { status, movement_id: movement.id };
        }
        return { data: { processed: inbox.size, applied: inbox.size }, error: null };
      }

      if (name === 'pull_device_sync_page') {
        const pulled = changes.filter(change => change.revision > args.p_after_revision);
        const page = pulled.slice(0, args.p_limit);
        return {
          data: {
            changes: page,
            next_revision: page.length ? page[page.length - 1].revision : args.p_after_revision,
            has_more: pulled.length > page.length
          },
          error: null
        };
      }

      if (name === 'ack_device_sync') {
        return { data: args.p_last_revision, error: null };
      }

      throw new Error('unexpected_rpc_' + name);
    },

    from(table) {
      const filters = {};
      const builder = {
        select() { return this; },
        eq(key, value) { filters[key] = value; return this; },
        in(key, values) { filters[key] = values; return this; },
        then(resolve, reject) {
          if (table === 'sync_inbox' && inboxReadFailures > 0) {
            inboxReadFailures -= 1;
            return Promise.reject(new Error('simulated_network_drop_after_server_apply')).then(resolve, reject);
          }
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

  return { supabase, inbox, movements, changes };
}

const context = deviceId => ({ userId, storeId, deviceId, role: 'owner' });

test('two devices sync a stock movement once, including retry after lost acknowledgement', async () => {
  const server = makeServer({ failFirstInboxRead: true });
  const command = makeStockCommand();
  const queueA = makeQueue(deviceA, [command]);
  const queueB = makeQueue(deviceB);
  const localB = [];

  await assert.rejects(() => syncWithSupabase({
    supabase: server.supabase,
    context: context(deviceA),
    queue: queueA,
    applyRemoteChanges: async () => {}
  }), /simulated_network_drop_after_server_apply/);

  assert.equal(server.movements.size, 1);
  assert.equal(queueA.state.acknowledged.length, 0);

  const retry = await syncWithSupabase({
    supabase: server.supabase,
    context: context(deviceA),
    queue: queueA,
    applyRemoteChanges: async () => {}
  });

  assert.equal(retry.pushBatches[0].outcomes[0].status, 'applied');
  assert.equal(server.movements.size, 1);
  assert.equal(queueA.state.acknowledged.length, 1);
  assert.equal(queueA.state.localSynced.length, 1);

  const receivedByB = await syncWithSupabase({
    supabase: server.supabase,
    context: context(deviceB),
    queue: queueB,
    applyRemoteChanges: async changes => { localB.push(...changes); }
  });

  assert.equal(receivedByB.pull.changeCount, 1);
  assert.equal(localB.length, 1);
  assert.equal(localB[0].entity_table, 'stock_movements');
  assert.equal(localB[0].payload.product_id, productId);
  assert.equal(Number(localB[0].payload.quantity_delta), 5);
  assert.equal(server.movements.size, 1);
});
