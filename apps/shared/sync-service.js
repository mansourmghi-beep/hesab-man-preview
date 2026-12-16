/**
 * Supabase sync orchestration for the durable offline command queue.
 *
 * The service deliberately accepts an applyChanges callback: the caller must
 * persist a complete remote page locally before acknowledging its server cursor.
 */
import { getSupabaseClient } from './supabase-client.js';
import * as defaultQueue from './sync-queue.js';

const SERVER_TABLES = new Set([
  'products', 'suppliers', 'staff', 'store_expenses',
  'invoices', 'invoice_items',
  'payment_commands', 'independent_payment_commands', 'stock_commands'
]);
const COMMAND_TABLES = new Set([
  'payment_commands', 'independent_payment_commands', 'stock_commands'
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuid(value, field) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new TypeError(field + '_must_be_uuid');
  }
  return value.toLowerCase();
}

function requiredContext(context) {
  return Object.freeze({
    storeId: uuid(context?.storeId, 'store_id'),
    deviceId: uuid(context?.deviceId, 'device_id'),
    userId: uuid(context?.userId, 'actor_id'),
    role: String(context?.role || '')
  });
}

/** Converts local queue operations to the exact server sync-inbox envelope. */
export function toServerSyncChange(command) {
  defaultQueue.validateSyncCommand(command);
  const storeId = uuid(command?.storeId, 'store_id');
  const entityId = uuid(command?.entityId, 'entity_id');
  const commandId = uuid(command?.commandId, 'command_id');
  const entityTable = String(command?.entityType || '');
  if (!SERVER_TABLES.has(entityTable)) throw new TypeError('unsupported_sync_entity_table');

  const operationMap = { create: 'insert', update: 'update', cancel: 'delete' };
  const operation = operationMap[command.operation];
  if (!operation) {
    if (command.operation === 'reverse') {
      throw new TypeError('financial_reversal_requires_dedicated_reversal_workflow');
    }
    throw new TypeError('unsupported_sync_operation');
  }
  if (COMMAND_TABLES.has(entityTable) && (operation !== 'insert' || command.baseRevision !== 0)) {
    throw new TypeError('server_command_entities_are_insert_only');
  }
  if (command.operation === 'create' && command.baseRevision !== 0) {
    throw new RangeError('new_sync_entity_must_start_at_revision_zero');
  }
  if (['update', 'cancel'].includes(command.operation) && command.baseRevision < 1) {
    throw new RangeError('existing_sync_entity_requires_base_revision');
  }

  const payload = command.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('sync_payload_must_be_object');
  }
  if (uuid(String(payload.id || ''), 'payload_id') !== entityId) {
    throw new TypeError('sync_payload_entity_id_mismatch');
  }
  if (uuid(String(payload.store_id || ''), 'payload_store_id') !== storeId) {
    throw new TypeError('sync_payload_store_id_mismatch');
  }
  if (entityTable === 'stock_commands' && entityId !== commandId) {
    throw new TypeError('stock_command_entity_id_must_match_idempotency_key');
  }

  return Object.freeze({
    entity_table: entityTable,
    entity_id: entityId,
    operation,
    base_revision: command.baseRevision,
    idempotency_key: commandId,
    payload
  });
}

export function createSupabaseSyncTransport(client) {
  if (!client?.rpc || !client?.from) throw new TypeError('supabase_client_required');
  return Object.freeze({
    async receiveSyncBatch({ storeId, deviceId, changes }) {
      const { data, error } = await client.rpc('receive_sync_batch', {
        p_store_id: storeId,
        p_device_id: deviceId,
        p_changes: changes
      });
      if (error) throw error;
      return data;
    },
    async processInboxBatch({ storeId, limit }) {
      const { data, error } = await client.rpc('process_sync_inbox_batch', {
        p_store_id: storeId,
        p_limit: limit
      });
      if (error) throw error;
      return data;
    },
    async getInboxItems({ storeId, deviceId, commandIds }) {
      const { data, error } = await client
        .from('sync_inbox')
        .select('id,idempotency_key,entity_table,entity_id,status,result,base_revision')
        .eq('store_id', storeId)
        .eq('device_id', deviceId)
        .in('idempotency_key', commandIds);
      if (error) throw error;
      return data || [];
    },
    async getConflict(inboxId) {
      const { data, error } = await client
        .from('sync_conflicts')
        .select('*')
        .eq('inbox_id', inboxId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async getEntityRevision({ table, storeId, entityId }) {
      if (COMMAND_TABLES.has(table)) return 0;
      const { data, error } = await client
        .from(table)
        .select('revision')
        .eq('store_id', storeId)
        .eq('id', entityId)
        .maybeSingle();
      if (error) throw error;
      return Number(data?.revision || 0);
    },
    async pullPage({ storeId, deviceId, afterRevision, limit }) {
      const { data, error } = await client.rpc('pull_device_sync_page', {
        p_store_id: storeId,
        p_device_id: deviceId,
        p_after_revision: afterRevision,
        p_limit: limit
      });
      if (error) throw error;
      return data;
    },
    async acknowledgePage({ storeId, deviceId, lastRevision }) {
      const { data, error } = await client.rpc('ack_device_sync', {
        p_store_id: storeId,
        p_device_id: deviceId,
        p_last_revision: lastRevision
      });
      if (error) throw error;
      return data;
    }
  });
}

export async function pushQueuedCommands(context, {
  client,
  transport,
  queue = defaultQueue,
  db,
  limit = 100
} = {}) {
  const ctx = requiredContext(context);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('sync_batch_limit_must_be_1_to_100');
  }
  const api = transport || createSupabaseSyncTransport(client || await getSupabaseClient());
  const commands = await queue.listSyncCommands({
    storeId: ctx.storeId,
    statuses: ['pending', 'sending']
  }, { db });
  const batch = commands.slice(0, limit);
  if (!batch.length) return Object.freeze({ sent: 0, applied: 0, conflicts: 0, failed: 0, queued: 0 });

  for (const command of batch) {
    if (uuid(command.deviceId, 'command_device_id') !== ctx.deviceId ||
        uuid(command.actorId, 'command_actor_id') !== ctx.userId) {
      throw new TypeError('sync_command_context_mismatch');
    }
  }
  const changes = batch.map(toServerSyncChange);
  for (const command of batch) {
    await queue.markSyncCommandSending(command.commandId, { db });
  }

  const receiveResult = await api.receiveSyncBatch({
    storeId: ctx.storeId,
    deviceId: ctx.deviceId,
    changes
  });

  const canProcess = ['owner', 'admin', 'manager'].includes(ctx.role);
  if (canProcess) {
    await api.processInboxBatch({ storeId: ctx.storeId, limit });
  }

  const inboxItems = await api.getInboxItems({
    storeId: ctx.storeId,
    deviceId: ctx.deviceId,
    commandIds: batch.map(command => command.commandId)
  });
  const byKey = new Map(inboxItems.map(item => [item.idempotency_key, item]));
  let applied = 0;
  let conflicts = 0;
  let failed = 0;
  let queued = 0;

  for (const command of batch) {
    const item = byKey.get(command.commandId);
    if (!item) {
      await queue.markSyncCommandFailed(command.commandId, 'sync_inbox_receipt_missing', { db });
      failed += 1;
      continue;
    }
    if (item.status === 'conflict') {
      const conflict = await api.getConflict(item.id);
      await queue.recordSyncConflict(command.commandId, {
        conflictId: conflict?.id || item.result?.conflict_id || command.commandId,
        entityTable: item.entity_table,
        entityId: item.entity_id,
        baseRevision: item.base_revision,
        serverRevision: conflict?.server_revision ?? null,
        clientPayload: conflict?.client_payload ?? command.payload,
        serverPayload: conflict?.server_payload ?? null
      }, { db });
      conflicts += 1;
    } else if (item.status === 'applied') {
      const serverRevision = await api.getEntityRevision({
        table: item.entity_table,
        storeId: ctx.storeId,
        entityId: item.entity_id
      });
      await queue.acknowledgeSyncCommand(command.commandId, {
        serverRevision,
        db
      });
      applied += 1;
    } else if (item.status === 'rejected') {
      await queue.markSyncCommandFailed(
        command.commandId,
        item.result?.reason || item.result?.error_code || 'server_rejected_sync_command',
        { db }
      );
      failed += 1;
    } else {
      queued += 1;
    }
  }

  return Object.freeze({
    sent: batch.length,
    applied,
    conflicts,
    failed,
    queued,
    serverReceived: Number(receiveResult?.received || 0),
    serverConflicts: Number(receiveResult?.conflicts || 0)
  });
}

/**
 * Pulls one page, applies it locally, then acknowledges the server cursor.
 * If local application fails, the cursor is intentionally not advanced.
 */
export async function pullAndApplySyncPage(context, {
  client,
  transport,
  queue = defaultQueue,
  db,
  applyChanges,
  limit = 500
} = {}) {
  const ctx = requiredContext(context);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new RangeError('sync_page_limit_must_be_1_to_1000');
  }
  if (typeof applyChanges !== 'function') throw new TypeError('atomic_apply_changes_callback_required');

  const api = transport || createSupabaseSyncTransport(client || await getSupabaseClient());
  const cursorRecord = await queue.getSyncCursor(ctx.storeId, { db });
  const afterRevision = Number(cursorRecord?.cursor || 0);
  const page = await api.pullPage({
    storeId: ctx.storeId,
    deviceId: ctx.deviceId,
    afterRevision,
    limit
  });
  if (!page || !Array.isArray(page.changes) ||
      !Number.isSafeInteger(page.next_revision) ||
      page.next_revision < afterRevision) {
    throw new TypeError('invalid_server_sync_page');
  }

  if (page.changes.length) {
    await applyChanges(page.changes);
  }
  await api.acknowledgePage({
    storeId: ctx.storeId,
    deviceId: ctx.deviceId,
    lastRevision: page.next_revision
  });
  await queue.saveSyncCursor(ctx.storeId, page.next_revision, { db });

  return Object.freeze({
    applied: page.changes.length,
    cursor: page.next_revision,
    hasMore: Boolean(page.has_more)
  });
}

export async function syncOnce(context, options = {}) {
  const pushed = await pushQueuedCommands(context, options);
  const pulled = await pullAndApplySyncPage(context, options);
  return Object.freeze({ pushed, pulled });
}
