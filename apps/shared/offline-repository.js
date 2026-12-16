/**
 * Generic local mirror for rows received from public.pull_device_sync_page.
 * It stores a revisioned copy in the separate staging database; it never
 * mutates the legacy HesabManDB v4 stores.
 */
import { openSyncDatabase, createSyncCommand, createSyncUuid, canonicalizePayload } from './sync-queue.js';

export const SYNCABLE_COMMAND_TABLES = new Set(['products', 'suppliers', 'staff', 'store_expenses', 'invoices', 'invoice_items', 'payment_commands', 'independent_payment_commands', 'stock_commands']);

export const SYNCED_ENTITY_TABLES = new Set([
  'checks',
  'devices',
  'invoice_items',
  'invoices',
  'payment_allocations',
  'payments',
  'product_categories',
  'products',
  'staff',
  'staff_personal_expenses',
  'staff_transactions',
  'stock_movements',
  'store_expenses',
  'store_members',
  'store_settings',
  'stores',
  'suppliers'
]);

function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(field + '_required');
  return value.trim();
}

function safeClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function entityKey(storeId, table, entityId) {
  return [storeId, table, entityId].join('|');
}

/** Validate and collapse duplicate entity events to the newest global revision. */
export function prepareRemoteChanges(changes, context) {
  const storeId = requiredString(context?.storeId, 'context_store_id');
  if (!Array.isArray(changes)) throw new TypeError('remote_changes_must_be_array');
  const latest = new Map();

  for (const change of changes) {
    if (!change || typeof change !== 'object') throw new TypeError('invalid_remote_change');
    const table = requiredString(change.entity_table, 'entity_table');
    const id = requiredString(change.entity_id, 'entity_id');
    if (!SYNCED_ENTITY_TABLES.has(table)) throw new TypeError('unsupported_remote_entity_' + table);
    if (!Number.isSafeInteger(Number(change.revision)) || Number(change.revision) < 1) {
      throw new RangeError('invalid_remote_revision');
    }
    if (!['insert', 'update', 'delete'].includes(change.operation)) {
      throw new TypeError('invalid_remote_operation');
    }
    const payload = change.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new TypeError('remote_payload_must_be_object');
    }

    if (table === 'stores') {
      if (String(payload.id).toLowerCase() !== id.toLowerCase() ||
          String(payload.id).toLowerCase() !== storeId.toLowerCase()) {
        throw new Error('remote_store_identity_mismatch');
      }
    } else {
      if (String(payload.store_id).toLowerCase() !== storeId.toLowerCase()) {
        throw new Error('remote_change_cross_store_payload');
      }
      if (table === 'store_settings') {
        if (id.toLowerCase() !== storeId.toLowerCase()) throw new Error('remote_settings_identity_mismatch');
      } else if (String(payload.id).toLowerCase() !== id.toLowerCase()) {
        throw new Error('remote_entity_identity_mismatch');
      }
    }

    const record = Object.freeze({
      key: entityKey(storeId, table, id),
      storeId,
      entityTable: table,
      entityId: id,
      operation: change.operation,
      serverRevision: Number(change.revision),
      deviceId: change.device_id || null,
      actorUserId: change.actor_user_id || null,
      deleted: change.operation === 'delete' || Boolean(payload.deleted_at),
      payload: safeClone(payload),
      createdAt: change.created_at || null
    });
    const previous = latest.get(record.key);
    if (!previous || record.serverRevision > previous.serverRevision) latest.set(record.key, record);
  }
  return Object.freeze([...latest.values()].sort((a, b) => a.serverRevision - b.serverRevision));
}

export async function applyRemoteChanges(changes, context, { db } = {}) {
  const prepared = prepareRemoteChanges(changes, context);
  if (!prepared.length) return Object.freeze({ applied: 0, ignored: 0, conflicts: 0 });

  const database = db || await openSyncDatabase();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(['local_entities'], 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const store = tx.objectStore('local_entities');
    let applied = 0;
    let ignored = 0;
  let conflicts = 0;
    let settled = false;

    const fail = error => {
      if (settled) return;
      settled = true;
      try { tx.abort(); } catch {}
      reject(error);
    };

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(Object.freeze({ applied, ignored }));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_sync_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_sync_transaction_failed'));
    };

    const request = store.getAll();
    request.onerror = () => fail(request.error || new Error('local_entity_list_failed'));
    request.onsuccess = () => {
      try {
        const currentByKey = new Map((request.result || []).map(record => [record.key, record]));
        for (const record of prepared) {
          const current = currentByKey.get(record.key);
          if (current && current.serverRevision >= record.serverRevision) {
            ignored += 1;
            continue;
          }
          store.put(record);
          currentByKey.set(record.key, record);
          applied += 1;
        }
      } catch (error) {
        fail(error);
      }
    };
  });
}

export async function getLocalEntity({ storeId, entityTable, entityId, includeDeleted = false } = {}, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['local_entities'], 'readonly');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('local_entity_read_transaction_failed'));
    tx.onabort = () => reject(tx.error || new Error('local_entity_read_transaction_aborted'));
  });
  const key = entityKey(
    requiredString(storeId, 'store_id'),
    requiredString(entityTable, 'entity_table'),
    requiredString(entityId, 'entity_id')
  );
  const request = tx.objectStore('local_entities').get(key);
  const record = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('local_entity_read_failed'));
  });
  await done;
  if (!record || (record.deleted && !includeDeleted)) return null;
  return Object.freeze(record);
}

export async function listLocalEntities({ storeId, entityTable, includeDeleted = false } = {}, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['local_entities'], 'readonly');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('local_entity_list_transaction_failed'));
    tx.onabort = () => reject(tx.error || new Error('local_entity_list_transaction_aborted'));
  });
  const records = await new Promise((resolve, reject) => {
    const request = tx.objectStore('local_entities').getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error('local_entity_list_failed'));
  });
  await done;
  return Object.freeze(records.filter(record =>
    record.storeId === storeId &&
    (!entityTable || record.entityTable === entityTable) &&
    (includeDeleted || !record.deleted)
  ));
}


function commandIdentity(command) {
  return canonicalizePayload({
    commandId: command.commandId,
    storeId: command.storeId,
    deviceId: command.deviceId,
    actorId: command.actorId,
    entityType: command.entityType,
    entityId: command.entityId,
    operation: command.operation,
    baseRevision: command.baseRevision,
    createdAt: command.createdAt,
    schemaVersion: command.schemaVersion,
    payload: command.payload
  });
}

function prepareLocalRecord({ context, entityTable, entityId, operation, baseRevision, payload, commandId, currentRecord }) {
  const storeId = requiredString(context?.storeId, 'context_store_id');
  const deviceId = requiredString(context?.deviceId, 'context_device_id');
  const actorId = requiredString(context?.userId, 'context_user_id');
  if (!SYNCABLE_COMMAND_TABLES.has(entityTable)) throw new TypeError('unsupported_local_sync_entity');
  if (!['insert', 'update', 'delete'].includes(operation)) throw new TypeError('invalid_local_operation');
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new RangeError('invalid_local_base_revision');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('local_payload_must_be_object');

  const stableCommandId = commandId || createSyncUuid();
  const stableEntityId = entityTable === 'stock_commands' ? stableCommandId : requiredString(entityId, 'entity_id');
  if (String(payload.id).toLowerCase() !== stableEntityId.toLowerCase() ||
      String(payload.store_id).toLowerCase() !== storeId.toLowerCase()) {
    throw new Error('local_payload_identity_mismatch');
  }
  if (['stock_commands', 'payment_commands', 'independent_payment_commands'].includes(entityTable) &&
      (operation !== 'insert' || baseRevision !== 0)) {
    throw new Error('local_command_entity_requires_insert');
  }
  if (entityTable === 'stock_commands' && stableEntityId !== stableCommandId) {
    throw new Error('stock_command_id_must_match_idempotency_key');
  }

  if (operation === 'insert') {
    if (currentRecord) throw new Error('local_entity_already_exists');
    if (baseRevision !== 0) throw new Error('local_insert_base_revision_must_be_zero');
  } else {
    if (!currentRecord) throw new Error('local_entity_not_found');
    if (currentRecord.deleted) throw new Error('local_entity_already_deleted');
    if (currentRecord.syncState === 'conflict') throw new Error('local_entity_has_unresolved_conflict');
    if (currentRecord.entityRevision !== baseRevision) throw new Error('local_entity_revision_mismatch');
  }

  const command = createSyncCommand({
    commandId: stableCommandId,
    storeId,
    deviceId,
    actorId,
    entityType: entityTable,
    entityId: stableEntityId,
    operation,
    baseRevision,
    payload
  });
  const entity = Object.freeze({
    key: entityKey(storeId, entityTable, stableEntityId),
    storeId,
    entityTable,
    entityId: stableEntityId,
    entityRevision: operation === 'insert' ? 1 : baseRevision + 1,
    serverRevision: currentRecord?.serverRevision || 0,
    operation,
    deviceId,
    actorUserId: actorId,
    deleted: operation === 'delete' || Boolean(payload.deleted_at),
    pendingSync: true,
    syncState: 'pending',
    payload: safeClone(payload),
    localUpdatedAt: command.createdAt
  });
  return Object.freeze({ command, entity });
}

export function prepareLocalEntityMutation(input) {
  return prepareLocalRecord({ ...input, currentRecord: input.currentRecord || null });
}

export async function saveLocalEntity(input, { db } = {}) {
  const storeId = requiredString(input?.context?.storeId, 'context_store_id');
  const entityTable = requiredString(input?.entityTable, 'entity_table');
  const entityId = entityTable === 'stock_commands' ? (input.commandId || null) : requiredString(input?.entityId, 'entity_id');
  const stableCommandId = input.commandId || createSyncUuid();
  const stableEntityId = entityTable === 'stock_commands' ? stableCommandId : entityId;
  const key = entityKey(storeId, entityTable, stableEntityId);
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['local_entities', 'sync_commands'], 'readwrite');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('local_save_transaction_failed'));
    tx.onabort = () => reject(tx.error || new Error('local_save_transaction_aborted'));
  });
  const entities = tx.objectStore('local_entities');
  const commands = tx.objectStore('sync_commands');
  const request = store => new Promise((resolve, reject) => {
    const req = store;
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('local_save_read_failed'));
  });

  try {
    const currentRecord = await request(entities.get(key));
    const plan = prepareLocalRecord({
      ...input,
      commandId: stableCommandId,
      entityId: stableEntityId,
      currentRecord
    });
    const existingCommand = await request(commands.get(plan.command.commandId));
    if (existingCommand) {
      if (commandIdentity(existingCommand) !== commandIdentity(plan.command)) {
        throw new Error('idempotency_key_payload_mismatch');
      }
      await done;
      return Object.freeze({ entity: currentRecord, command: existingCommand, duplicate: true });
    }
    entities.put(plan.entity);
    commands.add({ ...plan.command, status: 'pending', attempts: 0 });
    await done;
    return Object.freeze({ ...plan, duplicate: false });
  } catch (error) {
    try { tx.abort(); } catch {}
    try { await done; } catch {}
    throw error;
  }
}

export async function markLocalEntitySynced(commandId, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['local_entities', 'sync_commands'], 'readwrite');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('local_sync_mark_transaction_failed'));
    tx.onabort = () => reject(tx.error || new Error('local_sync_mark_transaction_aborted'));
  });
  const commands = tx.objectStore('sync_commands');
  const entities = tx.objectStore('local_entities');
  const command = await new Promise((resolve, reject) => {
    const request = commands.get(commandId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('local_sync_command_read_failed'));
  });
  if (!command) {
    try { tx.abort(); } catch {}
    try { await done; } catch {}
    throw new Error('sync_command_not_found');
  }
  const key = entityKey(command.storeId, command.entityType, command.entityId);
  const entity = await new Promise((resolve, reject) => {
    const request = entities.get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('local_sync_entity_read_failed'));
  });
  if (!entity) {
    await done;
    return false;
  }
  const allCommands = await new Promise((resolve, reject) => {
    const request = commands.getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error('local_sync_queue_read_failed'));
  });
  const hasOtherPending = allCommands.some(item =>
    item.commandId !== commandId &&
    item.storeId === command.storeId &&
    item.entityType === command.entityType &&
    item.entityId === command.entityId &&
    ['pending', 'sending'].includes(item.status)
  );
  if (!hasOtherPending) {
    entity.pendingSync = false;
    entity.syncState = 'synced';
    entity.lastSyncedAt = new Date().toISOString();
    entities.put(entity);
  }
  await done;
  return !hasOtherPending;
}

export async function markLocalEntityConflict(commandId, conflict, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['local_entities', 'sync_commands', 'local_conflicts'], 'readwrite');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('local_conflict_mark_transaction_failed'));
    tx.onabort = () => reject(tx.error || new Error('local_conflict_mark_transaction_aborted'));
  });
  const command = await new Promise((resolve, reject) => {
    const request = tx.objectStore('sync_commands').get(commandId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('local_conflict_command_read_failed'));
  });
  if (!command) {
    try { tx.abort(); } catch {}
    try { await done; } catch {}
    throw new Error('sync_command_not_found');
  }
  const key = entityKey(command.storeId, command.entityType, command.entityId);
  const entities = tx.objectStore('local_entities');
  const entity = await new Promise((resolve, reject) => {
    const request = entities.get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('local_conflict_entity_read_failed'));
  });
  if (entity) {
    const conflictId = conflict?.conflictId || createSyncUuid();
    const createdAt = new Date().toISOString();
    entity.syncState = 'conflict';
    entity.pendingSync = true;
    entity.remoteConflict = safeClone(conflict);
    entity.lastConflictAt = createdAt;
    entities.put(entity);
    tx.objectStore('local_conflicts').put({
      ...safeClone(conflict || {}),
      conflictId,
      storeId: command.storeId,
      entityTable: command.entityType,
      entityId: command.entityId,
      commandId,
      createdAt,
      status: 'unresolved'
    });
  }
  await done;
  return Boolean(entity);
}

export async function markLocalEntityFailed(commandId, reason, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['local_entities', 'sync_commands'], 'readwrite');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('local_failure_mark_transaction_failed'));
    tx.onabort = () => reject(tx.error || new Error('local_failure_mark_transaction_aborted'));
  });
  const command = await new Promise((resolve, reject) => {
    const request = tx.objectStore('sync_commands').get(commandId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('local_failure_command_read_failed'));
  });
  if (!command) {
    try { tx.abort(); } catch {}
    try { await done; } catch {}
    throw new Error('sync_command_not_found');
  }
  const key = entityKey(command.storeId, command.entityType, command.entityId);
  const entities = tx.objectStore('local_entities');
  const entity = await new Promise((resolve, reject) => {
    const request = entities.get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('local_failure_entity_read_failed'));
  });
  if (entity) {
    entity.syncState = 'rejected';
    entity.pendingSync = true;
    entity.syncError = String(reason || 'server_rejected').slice(0, 500);
    entities.put(entity);
  }
  await done;
  return Boolean(entity);
}

export async function listLocalConflicts({ storeId } = {}, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['local_conflicts'], 'readonly');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('local_conflict_list_failed'));
    tx.onabort = () => reject(tx.error || new Error('local_conflict_list_aborted'));
  });
  const records = await new Promise((resolve, reject) => {
    const request = tx.objectStore('local_conflicts').getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error('local_conflict_read_failed'));
  });
  await done;
  return Object.freeze(records.filter(record => !storeId || record.storeId === storeId));
}
