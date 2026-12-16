import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toServerSyncChange,
  pushQueuedCommands,
  pullAndApplySyncPage
} from './sync-service.js';

const context = {
  storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
  deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
  userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
  role: 'owner'
};
const command = {
  commandId: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
  storeId: context.storeId,
  deviceId: context.deviceId,
  actorId: context.userId,
  entityType: 'products',
  entityId: 'd2b3c4d5-1111-4222-8333-123456789abc',
  operation: 'insert',
  baseRevision: 0,
  createdAt: '2026-12-16T00:00:00.000Z',
  schemaVersion: 1,
  payload: {
    id: 'd2b3c4d5-1111-4222-8333-123456789abc',
    store_id: context.storeId,
    name: 'کالای آزمایشی',
    unit_name: 'عدد',
    category_id: null,
    sku: null,
    barcode: null,
    description: null,
    purchase_price_toman: 100,
    sale_price_toman: 150,
    photo_path: null,
    is_active: true
  }
};

test('preserves server insert/update/delete command operations', () => {
  assert.equal(toServerSyncChange(command).operation, 'insert');
  assert.equal(toServerSyncChange({ ...command, operation: 'update', baseRevision: 2 }).operation, 'update');
  assert.equal(toServerSyncChange({ ...command, operation: 'delete', baseRevision: 2 }).operation, 'delete');
});

test('rejects reversal as a generic sync operation', () => {
  assert.throws(() => toServerSyncChange({ ...command, operation: 'reverse' }), /invalid_sync_operation/);
});

test('rejects unsupported tables, mismatched identities and invalid revisions', () => {
  assert.throws(() => toServerSyncChange({ ...command, entityType: 'payments' }), /unsupported_sync_entity/);
  assert.throws(() => toServerSyncChange({
    ...command, payload: { ...command.payload, store_id: context.deviceId }
  }), /store_id_mismatch/);
  assert.throws(() => toServerSyncChange({
    ...command, operation: 'update', baseRevision: 0
  }), /base_revision/);
});

function makeQueue(commands = [command]) {
  const state = {
    commands: [...commands],
    sent: [],
    acked: [],
    conflicts: [],
    failed: [],
    cursor: null
  };
  return {
    state,
    async listSyncCommands() { return state.commands; },
    async markSyncCommandSending(id) { state.sent.push(id); },
    async acknowledgeSyncCommand(id, args) { state.acked.push({ id, ...args }); },
    async recordSyncConflict(id, conflict) { state.conflicts.push({ id, conflict }); },
    async markSyncCommandFailed(id, reason) { state.failed.push({ id, reason }); },
    async getSyncCursor() { return state.cursor; },
    async saveSyncCursor(storeId, cursor) { state.cursor = { storeId, cursor }; }
  };
}

test('pushes queued commands, processes inbox and acknowledges applied entities', async () => {
  const queue = makeQueue();
  const calls = [];
  const transport = {
    async receiveSyncBatch(args) { calls.push(['receive', args]); return { received: 1, conflicts: 0 }; },
    async processInboxBatch(args) { calls.push(['process', args]); return { processed: 1 }; },
    async getInboxItems() {
      return [{
        id: 'f2b3c4d5-1111-4222-8333-123456789abc',
        idempotency_key: command.commandId,
        entity_table: 'products',
        entity_id: command.entityId,
        status: 'applied',
        result: { status: 'applied' },
        base_revision: 0
      }];
    },
    async getEntityRevision() { return 3; }
  };
  const result = await pushQueuedCommands(context, { queue, transport });
  assert.equal(result.sent, 1);
  assert.equal(result.applied, 1);
  assert.equal(queue.state.acked[0].serverRevision, 3);
  assert.deepEqual(calls.map(x => x[0]), ['receive', 'process']);
});

test('records server revision conflicts instead of silently overwriting', async () => {
  const queue = makeQueue();
  const transport = {
    async receiveSyncBatch() { return { received: 1, conflicts: 1 }; },
    async processInboxBatch() { return {}; },
    async getInboxItems() {
      return [{
        id: 'f2b3c4d5-1111-4222-8333-123456789abc',
        idempotency_key: command.commandId,
        entity_table: 'products',
        entity_id: command.entityId,
        status: 'conflict',
        result: { conflict_id: 'g2b3c4d5-1111-4222-8333-123456789abc' },
        base_revision: 0
      }];
    },
    async getConflict() {
      return {
        id: 'g2b3c4d5-1111-4222-8333-123456789abc',
        server_revision: 4,
        client_payload: command.payload,
        server_payload: { name: 'نسخه سرور' }
      };
    }
  };
  const result = await pushQueuedCommands(context, { queue, transport });
  assert.equal(result.conflicts, 1);
  assert.equal(queue.state.conflicts[0].conflict.serverRevision, 4);
  assert.equal(queue.state.acked.length, 0);
});

test('non-manager devices submit commands but do not process shared inbox', async () => {
  const queue = makeQueue();
  let processCalls = 0;
  const transport = {
    async receiveSyncBatch() { return { received: 1, conflicts: 0 }; },
    async processInboxBatch() { processCalls += 1; },
    async getInboxItems() { return [{ idempotency_key: command.commandId, status: 'queued' }]; }
  };
  const result = await pushQueuedCommands({ ...context, role: 'cashier' }, { queue, transport });
  assert.equal(processCalls, 0);
  assert.equal(result.queued, 1);
});

test('pull applies local changes before acknowledging and persisting cursor', async () => {
  const queue = makeQueue([]);
  const order = [];
  const transport = {
    async pullPage(args) {
      assert.equal(args.afterRevision, 0);
      return { next_revision: 5, has_more: true, changes: [{ revision: 5, entity_table: 'products' }] };
    },
    async acknowledgePage(args) { order.push(['ack', args.lastRevision]); }
  };
  const result = await pullAndApplySyncPage(context, {
    queue,
    transport,
    async applyChanges(changes) { order.push(['apply', changes.length]); }
  });
  assert.deepEqual(order, [['apply', 1], ['ack', 5]]);
  assert.equal(queue.state.cursor.cursor, 5);
  assert.equal(result.hasMore, true);
});

test('does not acknowledge or advance cursor when local page application fails', async () => {
  const queue = makeQueue([]);
  let acknowledged = false;
  const transport = {
    async pullPage() { return { next_revision: 7, has_more: false, changes: [{ revision: 7 }] }; },
    async acknowledgePage() { acknowledged = true; }
  };
  await assert.rejects(() => pullAndApplySyncPage(context, {
    queue, transport,
    async applyChanges() { throw new Error('local transaction failed'); }
  }), /local transaction failed/);
  assert.equal(acknowledged, false);
  assert.equal(queue.state.cursor, null);
});

test('requires a valid context and atomic local apply callback', async () => {
  assert.throws(() => toServerSyncChange({ ...command, commandId: 'bad' }), /command_id_must_be_uuid/);
  await assert.rejects(() => pullAndApplySyncPage(context, {
    transport: { async pullPage() { return { next_revision: 0, changes: [] }; } }
  }), /atomic_apply_changes_callback_required/);
});


test('does not send commands created by another device or account context', async () => {
  const foreign = { ...command, deviceId: 'e2b3c4d5-1111-4222-8333-123456789abc' };
  const queue = makeQueue([foreign]);
  let sent = false;
  const transport = {
    async receiveSyncBatch() { sent = true; return {}; }
  };
  await assert.rejects(() => pushQueuedCommands(context, { queue, transport }), /context_mismatch/);
  assert.equal(sent, false);
});


test('stock commands require entity ID and payload ID to equal idempotency key', () => {
  const stockCommand = {
    ...command,
    commandId: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'stock_commands',
    entityId: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    payload: {
      id: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      action: 'adjustment_in',
      product_id: 'd2b3c4d5-1111-4222-8333-123456789abc',
      quantity: 1
    }
  };
  assert.equal(toServerSyncChange(stockCommand).entity_id, stockCommand.commandId);
  assert.throws(() => toServerSyncChange({
    ...stockCommand,
    entityId: command.entityId
  }), /payload_entity_id_mismatch/);
});
