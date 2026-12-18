/**
 * Generic local mirror for rows received from public.pull_device_sync_page.
 * It stores a revisioned copy in dedicated object stores inside the unified
 * per-device HesabManDB; legacy UI stores remain independently preserved.
 */
import { openSyncDatabase, createSyncCommand, createSyncUuid, canonicalizePayload } from './sync-queue.js';
import { prepareStockPostIntent } from './stock-post-intent.js';
import { captureStockBasisFromSnapshot } from './stock-basis.js';

export const SYNCABLE_COMMAND_TABLES = new Set(['product_categories', 'products', 'suppliers', 'staff', 'store_expenses', 'invoices', 'invoice_items', 'payment_commands', 'independent_payment_commands', 'stock_commands', 'staff_transaction_commands', 'staff_personal_expense_commands']);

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
      entityRevision: Number.isSafeInteger(Number(payload.revision)) ? Number(payload.revision) : 0,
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
      tx = database.transaction(['local_entities', 'local_conflicts'], 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const entities = tx.objectStore('local_entities');
    const conflictsStore = tx.objectStore('local_conflicts');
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
      resolve(Object.freeze({ applied, ignored, conflicts }));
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

    const request = entities.getAll();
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
          if (current?.pendingSync) {
            if (current.syncState === 'conflict' &&
                Number(current.remoteConflict?.globalRevision || 0) >= record.serverRevision) {
              ignored += 1;
              continue;
            }
            const conflict = Object.freeze({
              conflictId: createSyncUuid(),
              storeId: record.storeId,
              entityTable: record.entityTable,
              entityId: record.entityId,
              baseRevision: current.serverRevision,
              serverRevision: record.serverRevision,
              globalRevision: record.serverRevision,
              localPayload: safeClone(current.payload),
              remotePayload: safeClone(record.payload),
              remoteOperation: record.operation,
              createdAt: new Date().toISOString()
            });
            current.syncState = 'conflict';
            current.pendingSync = true;
            // A pulled remote invoice change also invalidates provisional posting.
            if (record.entityTable === 'invoices' && current.localMetadata?.locallyPosted) {
              current.localMetadata = { ...current.localMetadata };
              delete current.localMetadata.locallyPosted;
              delete current.localMetadata.localPostedAt;
            }
            current.remoteConflict = conflict;
            current.lastConflictAt = conflict.createdAt;
            entities.put(current);
            conflictsStore.add(conflict);
            currentByKey.set(record.key, current);
            conflicts += 1;
            continue;
          }
          const mergedRecord = current?.localMetadata
            ? Object.freeze({ ...record, localMetadata: current.localMetadata })
            : record;
          entities.put(mergedRecord);
          currentByKey.set(record.key, mergedRecord);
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

/**
 * Update device-only metadata without creating a server command.
 * Used for local posting/projection flags that must never be sent as
 * accounting mutations to the remote database.
 */
export async function updateLocalEntityMetadata({ storeId, entityTable, entityId, patch } = {}, { db } = {}) {
  const database = db || await openSyncDatabase();
  const key = entityKey(
    requiredString(storeId, 'store_id'),
    requiredString(entityTable, 'entity_table'),
    requiredString(entityId, 'entity_id')
  );
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new TypeError('local_metadata_patch_must_be_object');
  }
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['local_entities'], 'readwrite');
    const store = tx.objectStore('local_entities');
    let result = null;
    let failure = null;
    tx.oncomplete = () => failure ? reject(failure) : resolve(result ? Object.freeze(result) : null);
    tx.onabort = () => reject(failure || tx.error || new Error('local_metadata_transaction_aborted'));
    tx.onerror = () => reject(failure || tx.error || new Error('local_metadata_transaction_failed'));
    const request = store.get(key);
    request.onerror = () => { failure = request.error || new Error('local_metadata_read_failed'); try { tx.abort(); } catch {} };
    request.onsuccess = () => {
      const record = request.result;
      if (!record) {
        failure = new Error('local_entity_not_found');
        try { tx.abort(); } catch {}
        return;
      }
      record.localMetadata = { ...(record.localMetadata || {}), ...safeClone(patch) };
      result = record;
      store.put(record);
    };
  });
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
    schemaVersion: command.schemaVersion,
    payload: command.payload
  });
}

function prepareLocalRecord({ context, entityTable, entityId, operation, baseRevision, payload, commandId, currentRecord, inputCommand, inputCreatedAt, localMetadata }) {
  const storeId = requiredString(context?.storeId, 'context_store_id');
  const deviceId = requiredString(context?.deviceId, 'context_device_id');
  const actorId = requiredString(context?.userId, 'context_user_id');
  if (!['owner', 'admin', 'manager', 'cashier'].includes(context?.role)) throw new Error('store_role_cannot_write');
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
  if (['stock_commands', 'payment_commands', 'independent_payment_commands', 'staff_transaction_commands', 'staff_personal_expense_commands'].includes(entityTable) &&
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
    if (['conflict', 'rejected'].includes(currentRecord.syncState)) throw new Error('local_entity_has_unresolved_conflict');
    if (currentRecord.entityRevision !== baseRevision) throw new Error('local_entity_revision_mismatch');
  }

  const command = inputCommand || createSyncCommand({
    commandId: stableCommandId,
    storeId,
    deviceId,
    actorId,
    entityType: entityTable,
    entityId: stableEntityId,
    operation,
    baseRevision,
    createdAt: inputCreatedAt,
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
    localMetadata: safeClone(localMetadata ?? currentRecord?.localMetadata ?? {}),
    localUpdatedAt: command.createdAt
  });
  return Object.freeze({ command, entity });
}

export function prepareLocalEntityMutation(input) {
  return prepareLocalRecord({ ...input, currentRecord: input.currentRecord || null });
}


/**
 * Atomically allocate a per-store/per-device stock sequence and persist its
 * immutable posting command in the canonical outbox. The sequence counter and
 * command are committed in one IndexedDB transaction, so concurrent tabs on
 * the same device cannot allocate the same number. Retries with the same
 * commandId return the original command and never consume another sequence.
 */
export async function saveStockPostIntent(input, { db } = {}) {
  const context = input?.context || {};
  const storeId = requiredString(context.storeId, 'context_store_id').toLowerCase();
  const deviceId = requiredString(context.deviceId, 'context_device_id').toLowerCase();
  const actorId = requiredString(context.userId, 'context_user_id').toLowerCase();
  const commandId = requiredString(input.commandId, 'stock_post_command_id').toLowerCase();
  const invoiceId = requiredString(input.invoiceId, 'invoice_id').toLowerCase();
  const database = db || await openSyncDatabase();
  const counterKey = 'stock-sequence:' + storeId + ':' + deviceId;

  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(['device_settings', 'sync_commands'], 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const settings = tx.objectStore('device_settings');
    const commands = tx.objectStore('sync_commands');
    let result = null;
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
      resolve(Object.freeze(result));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('stock_post_intent_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('stock_post_intent_transaction_failed'));
    };

    const existingRequest = commands.get(commandId);
    existingRequest.onerror = () => fail(existingRequest.error || new Error('stock_post_intent_existing_read_failed'));
    existingRequest.onsuccess = () => {
      const existing = existingRequest.result;
      if (existing) {
        if (existing.entityType !== 'stock_post_intents' ||
            existing.storeId !== storeId || existing.deviceId !== deviceId ||
            existing.actorId !== actorId || existing.payload?.invoice_id !== invoiceId ||
            canonicalizePayload(existing.payload?.stock_basis) !== canonicalizePayload(input.stockBasis)) {
          return fail(new Error('stock_post_intent_idempotency_mismatch'));
        }
        result = { command: existing, duplicate: true, sequence: existing.payload.device_sequence };
        return;
      }
      const counterRequest = settings.get(counterKey);
      counterRequest.onerror = () => fail(counterRequest.error || new Error('stock_sequence_read_failed'));
      counterRequest.onsuccess = () => {
        try {
          const previous = counterRequest.result?.value ?? 0;
          if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) {
            throw new RangeError('stock_sequence_counter_invalid');
          }
          const sequence = previous + 1;
          const intent = prepareStockPostIntent({
            context, invoiceId, commandId, sequence,
            stockBasis: input.stockBasis,
            createdAt: input.createdAt
          });
          const command = createSyncCommand({
            commandId, storeId, deviceId, actorId,
            entityType: intent.entityType,
            entityId: intent.entityId,
            operation: 'insert',
            baseRevision: 0,
            createdAt: intent.createdAt,
            schemaVersion: 1,
            payload: intent.payload
          });
          const queuedCommand = { ...command, stockSequence: sequence, status: 'pending', attempts: 0 };
          settings.put({ key: counterKey, value: sequence, updatedAt: new Date().toISOString() });
          commands.add(queuedCommand);
          result = { command: queuedCommand, duplicate: false, sequence };
        } catch (error) {
          fail(error);
        }
      };
    };
  });
}


/**
 * Atomically capture the stock basis and persist a local stock-post intent.
 * Offline invoice posting may use this to sequence provisional stock effects
 * with manual adjustments. The command remains local/deferred until the
 * guarded server receipt intake and processor are deployed.
 */
export async function captureAndSaveStockPostIntent(input, { db } = {}) {
  const context = input?.context || {};
  const storeId = requiredString(context.storeId, 'context_store_id').toLowerCase();
  const deviceId = requiredString(context.deviceId, 'context_device_id').toLowerCase();
  const actorId = requiredString(context.userId, 'context_user_id').toLowerCase();
  const invoiceId = requiredString(input.invoiceId, 'invoice_id').toLowerCase();
  const database = db || await openSyncDatabase();
  const counterKey = 'stock-sequence:' + storeId + ':' + deviceId;

  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(['local_entities', 'sync_commands', 'device_settings'], 'readwrite');
    } catch (error) { reject(error); return; }
    const entities = tx.objectStore('local_entities');
    const commands = tx.objectStore('sync_commands');
    const settings = tx.objectStore('device_settings');
    let entityRows = null, commandRows = null, counterRecord = undefined;
    let result = null, settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      try { tx.abort(); } catch {}
      reject(error);
    };
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(Object.freeze(result));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('stock_basis_capture_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('stock_basis_capture_transaction_failed'));
    };

    const entityRequest = entities.getAll();
    const commandRequest = commands.getAll();
    const counterRequest = settings.get(counterKey);
    entityRequest.onerror = () => fail(entityRequest.error || new Error('stock_basis_entity_snapshot_failed'));
    commandRequest.onerror = () => fail(commandRequest.error || new Error('stock_basis_command_snapshot_failed'));
    counterRequest.onerror = () => fail(counterRequest.error || new Error('stock_basis_counter_snapshot_failed'));
    const plan = () => {
      if (!entityRows || !commandRows || counterRecord === undefined || settled) return;
      try {
        const invoiceKey = entityKey(storeId, 'invoices', invoiceId);
        const invoiceRecord = entityRows.find(row => row.key === invoiceKey && !row.deleted);
        if (!invoiceRecord) throw new Error('stock_basis_invoice_not_found');
        if (invoiceRecord.payload?.status !== 'draft') throw new Error('stock_basis_invoice_not_draft');

        const priorIntentId = invoiceRecord.localMetadata?.stockPostCommandId;
        if (priorIntentId) {
          const existing = commandRows.find(row => row.commandId === priorIntentId);
          if (!existing || existing.entityType !== 'stock_post_intents' ||
              existing.payload?.invoice_id !== invoiceId) {
            throw new Error('stock_basis_existing_intent_missing_or_mismatched');
          }
          result = { command: existing, duplicate: true, sequence: existing.payload.device_sequence,
            stockBasis: existing.payload.stock_basis, invoiceId };
          return;
        }
        if (invoiceRecord.localMetadata?.locallyPosted) {
          throw new Error('stock_basis_invoice_already_locally_posted_without_intent');
        }

        const invoiceItems = entityRows
          .filter(row => row.storeId === storeId && row.entityTable === 'invoice_items' &&
            !row.deleted && row.payload?.invoice_id === invoiceId)
          .map(row => row.payload);
        if (!invoiceItems.length) throw new Error('invoice_items_missing');

        const previous = counterRecord?.value ?? 0;
        if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) {
          throw new RangeError('stock_sequence_counter_invalid');
        }
        const sequence = previous + 1;
        const commandId = requiredString(input.commandId || createSyncUuid(), 'stock_post_command_id').toLowerCase();
        if (commandRows.some(row => row.commandId === commandId)) {
          throw new Error('stock_basis_command_id_already_used');
        }
        const stockBasis = captureStockBasisFromSnapshot({
          storeId, deviceId, invoiceItems,
          localEntities: entityRows,
          syncCommands: commandRows,
          nextSequence: sequence
        });
        const intent = prepareStockPostIntent({
          context, invoiceId, commandId, sequence, stockBasis, createdAt: input.createdAt
        });
        const command = createSyncCommand({
          commandId, storeId, deviceId, actorId,
          entityType: intent.entityType, entityId: intent.entityId,
          operation: 'insert', baseRevision: 0,
          createdAt: intent.createdAt, schemaVersion: 1, payload: intent.payload
        });
        const queuedCommand = { ...command, stockSequence: sequence, status: 'pending', attempts: 0 };
        const updatedInvoice = {
          ...invoiceRecord,
          localMetadata: {
            ...(invoiceRecord.localMetadata || {}),
            locallyPosted: true,
            localPostedAt: intent.createdAt,
            stockPostCommandId: commandId,
            stockBasis,
            stockSequence: sequence
          }
        };
        entities.put(updatedInvoice);
        commands.add(queuedCommand);
        settings.put({ key: counterKey, value: sequence, updatedAt: new Date().toISOString() });
        result = { command: queuedCommand, duplicate: false, sequence, stockBasis, invoiceId };
      } catch (error) { fail(error); }
    };
    entityRequest.onsuccess = () => { entityRows = entityRequest.result || []; plan(); };
    commandRequest.onsuccess = () => { commandRows = commandRequest.result || []; plan(); };
    counterRequest.onsuccess = () => { counterRecord = counterRequest.result || null; plan(); };
  });
}

async function saveSequencedStockCommand(input, { db } = {}) {
  const storeId = requiredString(input?.context?.storeId, 'context_store_id').toLowerCase();
  const deviceId = requiredString(input?.context?.deviceId, 'context_device_id').toLowerCase();
  const actorId = requiredString(input?.context?.userId, 'context_user_id').toLowerCase();
  const commandId = input.commandId || createSyncUuid();
  const entityId = commandId;
  const key = entityKey(storeId, 'stock_commands', entityId);
  const counterKey = 'stock-sequence:' + storeId + ':' + deviceId;
  const database = db || await openSyncDatabase();
  const baseCommand = createSyncCommand({
    commandId, storeId, deviceId, actorId, entityType: 'stock_commands',
    entityId, operation: input.operation, baseRevision: input.baseRevision,
    createdAt: input.createdAt, schemaVersion: input.schemaVersion ?? 1,
    payload: input.payload
  });

  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(['local_entities', 'sync_commands', 'device_settings'], 'readwrite');
    } catch (error) { reject(error); return; }
    const entities = tx.objectStore('local_entities');
    const commands = tx.objectStore('sync_commands');
    const settings = tx.objectStore('device_settings');
    let result = null;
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
      resolve(Object.freeze(result));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('stock_command_sequence_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('stock_command_sequence_transaction_failed'));
    };

    const existingRequest = commands.get(commandId);
    existingRequest.onerror = () => fail(existingRequest.error || new Error('stock_command_existing_read_failed'));
    existingRequest.onsuccess = () => {
      const existing = existingRequest.result || null;
      if (existing) {
        if (commandIdentity(existing) !== commandIdentity(baseCommand)) {
          fail(new Error('idempotency_key_payload_mismatch'));
          return;
        }
        const entityRequest = entities.get(key);
        entityRequest.onerror = () => fail(entityRequest.error || new Error('stock_command_entity_read_failed'));
        entityRequest.onsuccess = () => {
          result = { entity: entityRequest.result || null, command: existing, duplicate: true, sequence: existing.stockSequence || null };
        };
        return;
      }

      const counterRequest = settings.get(counterKey);
      const movementsRequest = entities.getAll();
      const commandsRequest = commands.getAll();
      counterRequest.onerror = () => fail(counterRequest.error || new Error('stock_sequence_read_failed'));
      movementsRequest.onerror = () => fail(movementsRequest.error || new Error('stock_basis_movement_snapshot_failed'));
      commandsRequest.onerror = () => fail(commandsRequest.error || new Error('stock_basis_command_snapshot_failed'));
      let counterReady = false;
      let movementsReady = false;
      let commandsReady = false;
      let counterRecord = null;
      let movementRows = [];
      let commandRows = [];
      const allocate = () => {
        if (!counterReady || !movementsReady || !commandsReady || settled) return;
        try {
          const previous = counterRecord?.value ?? 0;
          if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) {
            throw new RangeError('stock_sequence_counter_invalid');
          }
          const sequence = previous + 1;
          const productId = String(input.payload?.product_id || '').toLowerCase();
          const stockBasis = captureStockBasisFromSnapshot({
            storeId, deviceId, invoiceItems: [{ product_id: productId }],
            localEntities: movementRows, syncCommands: commandRows,
            nextSequence: sequence
          });
          const currentRequest = entities.get(key);
          currentRequest.onerror = () => fail(currentRequest.error || new Error('local_save_entity_read_failed'));
          currentRequest.onsuccess = () => {
            try {
              const plan = prepareLocalRecord({
                ...input, commandId, entityId,
                currentRecord: currentRequest.result || null,
                inputCommand: baseCommand,
                localMetadata: {
                  ...(input.localMetadata || {}),
                  stockBasis
                }
              });
              const queuedCommand = { ...plan.command, stockSequence: sequence, stockBasis, status: 'pending', attempts: 0 };
              const sequencedEntity = {
                ...plan.entity,
                localMetadata: {
                  ...(plan.entity.localMetadata || {}),
                  stockSequence: sequence,
                  stockBasis
                }
              };
              entities.put(sequencedEntity);
              commands.add(queuedCommand);
              settings.put({ key: counterKey, value: sequence, updatedAt: new Date().toISOString() });
              result = { ...plan, entity: sequencedEntity, command: queuedCommand, duplicate: false, sequence, stockBasis };
            } catch (error) { fail(error); }
          };
        } catch (error) { fail(error); }
      };
      counterRequest.onsuccess = () => { counterRecord = counterRequest.result || null; counterReady = true; allocate(); };
      movementsRequest.onsuccess = () => { movementRows = movementsRequest.result || []; movementsReady = true; allocate(); };
      commandsRequest.onsuccess = () => { commandRows = commandsRequest.result || []; commandsReady = true; allocate(); };
    };
  });
}

export async function saveLocalEntity(input, { db } = {}) {
  if (input?.entityTable === 'stock_commands') {
    return saveSequencedStockCommand(input, { db });
  }
  const storeId = requiredString(input?.context?.storeId, 'context_store_id');
  const entityTable = requiredString(input?.entityTable, 'entity_table');
  const entityId = entityTable === 'stock_commands' ? (input.commandId || null) : requiredString(input?.entityId, 'entity_id');
  const stableCommandId = input.commandId || createSyncUuid();
  const stableEntityId = entityTable === 'stock_commands' ? stableCommandId : entityId;
  const key = entityKey(storeId, entityTable, stableEntityId);
  const database = db || await openSyncDatabase();
  const actorId = requiredString(input?.context?.userId, 'context_user_id');
  const command = createSyncCommand({
    commandId: stableCommandId,
    storeId,
    deviceId: requiredString(input?.context?.deviceId, 'context_device_id'),
    actorId,
    entityType: entityTable,
    entityId: stableEntityId,
    operation: input.operation,
    baseRevision: input.baseRevision,
    createdAt: input.createdAt,
    schemaVersion: input.schemaVersion ?? 1,
    payload: input.payload
  });

  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(['local_entities', 'sync_commands'], 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const entities = tx.objectStore('local_entities');
    const commands = tx.objectStore('sync_commands');
    let result = null;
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
      resolve(result);
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_save_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_save_transaction_failed'));
    };

    const commandRequest = commands.get(stableCommandId);
    commandRequest.onerror = () => fail(commandRequest.error || new Error('local_save_command_read_failed'));
    commandRequest.onsuccess = () => {
      try {
        const existingCommand = commandRequest.result || null;
        if (existingCommand) {
          if (commandIdentity(existingCommand) !== commandIdentity(command)) {
            throw new Error('idempotency_key_payload_mismatch');
          }
          const entityRequest = entities.get(key);
          entityRequest.onerror = () => fail(entityRequest.error || new Error('local_save_entity_read_failed'));
          entityRequest.onsuccess = () => {
            result = Object.freeze({
              entity: entityRequest.result || null,
              command: existingCommand,
              duplicate: true
            });
          };
          return;
        }

        const currentRequest = entities.get(key);
        currentRequest.onerror = () => fail(currentRequest.error || new Error('local_save_entity_read_failed'));
        currentRequest.onsuccess = () => {
          try {
            const plan = prepareLocalRecord({
              ...input,
              commandId: stableCommandId,
              entityId: stableEntityId,
              currentRecord: currentRequest.result || null,
              inputCommand: command,
              localMetadata: input.localMetadata
            });
            entities.put(plan.entity);
            commands.add({ ...plan.command, status: 'pending', attempts: 0 });
            result = Object.freeze({ ...plan, duplicate: false });
          } catch (error) {
            fail(error);
          }
        };
      } catch (error) {
        fail(error);
      }
    };
  });
}

export async function saveLocalEntityBatch(inputs, { db } = {}) {
  if (!Array.isArray(inputs) || inputs.length === 0) throw new TypeError('local_mutations_required');
  const preparedInputs = inputs.map(input => {
    const storeId = requiredString(input?.context?.storeId, 'context_store_id');
    const entityTable = requiredString(input?.entityTable, 'entity_table');
    const commandId = input.commandId || createSyncUuid();
    const entityId = entityTable === 'stock_commands' ? commandId : requiredString(input?.entityId, 'entity_id');
    const command = createSyncCommand({
      commandId,
      storeId,
      deviceId: requiredString(input?.context?.deviceId, 'context_device_id'),
      actorId: requiredString(input?.context?.userId, 'context_user_id'),
      entityType: entityTable,
      entityId,
      operation: input.operation,
      baseRevision: input.baseRevision,
      createdAt: input.createdAt,
      schemaVersion: input.schemaVersion ?? 1,
      payload: input.payload
    });
    return { input, storeId, entityTable, entityId, commandId, command, key: entityKey(storeId, entityTable, entityId) };
  });
  const first = preparedInputs[0];
  for (const item of preparedInputs) {
    if (item.storeId !== first.storeId ||
        item.input.context.deviceId !== first.input.context.deviceId ||
        item.input.context.userId !== first.input.context.userId) {
      throw new Error('local_batch_context_mismatch');
    }
  }

  const database = db || await openSyncDatabase();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(['local_entities', 'sync_commands', 'device_settings'], 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const entities = tx.objectStore('local_entities');
    const commands = tx.objectStore('sync_commands');
    const settings = tx.objectStore('device_settings');
    let settled = false;
    let entityRows = null;
    let commandRows = null;
    let settingRows = null;
    let results = null;

    const fail = error => {
      if (settled) return;
      settled = true;
      try { tx.abort(); } catch {}
      reject(error);
    };
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(Object.freeze(results || []));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_batch_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_batch_transaction_failed'));
    };

    const entityRequest = entities.getAll();
    const commandRequest = commands.getAll();
    const settingRequest = settings.getAll();
    entityRequest.onerror = () => fail(entityRequest.error || new Error('local_batch_entity_read_failed'));
    commandRequest.onerror = () => fail(commandRequest.error || new Error('local_batch_command_read_failed'));
    settingRequest.onerror = () => fail(settingRequest.error || new Error('local_batch_settings_read_failed'));

    const planBatch = () => {
      if (!entityRows || !commandRows || !settingRows || settled) return;
      try {
        const entityMap = new Map(entityRows.map(record => [record.key, record]));
        const commandMap = new Map(commandRows.map(record => [record.commandId, record]));
        const settingMap = new Map(settingRows.map(record => [record.key, record]));
        const sequenceValues = new Map();
        const newPlans = [];
        results = [];

        for (const item of preparedInputs) {
          const existingCommand = commandMap.get(item.commandId);
          const currentRecord = entityMap.get(item.key) || null;
          if (existingCommand) {
            if (commandIdentity(existingCommand) !== commandIdentity(item.command)) {
              throw new Error('idempotency_key_payload_mismatch');
            }
            if (!currentRecord) throw new Error('idempotent_command_entity_missing');
            results.push(Object.freeze({
              entity: currentRecord,
              command: existingCommand,
              duplicate: true
            }));
            continue;
          }

          let stockSequence = null;
          let stockBasis = null;
          if (item.entityTable === 'stock_commands') {
            const sequenceKey = 'stock-sequence:' + item.storeId.toLowerCase() + ':' + String(item.input.context.deviceId).toLowerCase();
            const previous = sequenceValues.has(sequenceKey)
              ? sequenceValues.get(sequenceKey)
              : (settingMap.get(sequenceKey)?.value ?? 0);
            if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) {
              throw new RangeError('stock_sequence_counter_invalid');
            }
            stockSequence = previous + 1;
            sequenceValues.set(sequenceKey, stockSequence);
            stockBasis = captureStockBasisFromSnapshot({
              storeId: item.storeId,
              deviceId: item.input.context.deviceId,
              invoiceItems: [{ product_id: item.input.payload?.product_id }],
              localEntities: [...entityMap.values()],
              syncCommands: [...commandMap.values()],
              nextSequence: stockSequence
            });
          }
          const plan = prepareLocalRecord({
            ...item.input,
            commandId: item.commandId,
            entityId: item.entityId,
            currentRecord,
            inputCommand: item.command,
            localMetadata: {
              ...(item.input.localMetadata || {}),
              ...(stockBasis ? { stockBasis } : {})
            }
          });
          const queuedCommand = {
            ...plan.command,
            ...(stockSequence === null ? {} : { stockSequence, stockBasis }),
            status: 'pending',
            attempts: 0
          };
          const savedEntity = stockSequence === null ? plan.entity : {
            ...plan.entity,
            localMetadata: {
              ...(plan.entity.localMetadata || {}),
              stockSequence,
              stockBasis
            }
          };
          entityMap.set(item.key, savedEntity);
          commandMap.set(item.commandId, queuedCommand);
          newPlans.push({ ...plan, entity: savedEntity, queuedCommand });
          results.push(Object.freeze({ ...plan, entity: savedEntity, command: queuedCommand, duplicate: false, ...(stockBasis ? { stockBasis, sequence: stockSequence } : {}) }));
        }

        for (const plan of newPlans) {
          entities.put(plan.entity);
          commands.add(plan.queuedCommand);
        }
        for (const [key, value] of sequenceValues) {
          settings.put({ key, value, updatedAt: new Date().toISOString() });
        }
      } catch (error) {
        fail(error);
      }
    };

    entityRequest.onsuccess = () => { entityRows = entityRequest.result || []; planBatch(); };
    commandRequest.onsuccess = () => { commandRows = commandRequest.result || []; planBatch(); };
    settingRequest.onsuccess = () => { settingRows = settingRequest.result || []; planBatch(); };
  });
}

export async function markLocalEntitySynced(commandId, { db } = {}) {
  const database = db || await openSyncDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['local_entities', 'sync_commands'], 'readwrite');
    const commands = tx.objectStore('sync_commands');
    const entities = tx.objectStore('local_entities');
    let result = false;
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
      resolve(result);
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_sync_mark_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_sync_mark_transaction_failed'));
    };

    const commandRequest = commands.get(commandId);
    commandRequest.onerror = () => fail(commandRequest.error || new Error('local_sync_command_read_failed'));
    commandRequest.onsuccess = () => {
      const command = commandRequest.result;
      if (!command) return fail(new Error('sync_command_not_found'));
      const key = entityKey(command.storeId, command.entityType, command.entityId);
      const entityRequest = entities.get(key);
      entityRequest.onerror = () => fail(entityRequest.error || new Error('local_sync_entity_read_failed'));
      entityRequest.onsuccess = () => {
        const entity = entityRequest.result;
        if (!entity) {
          result = false;
          return;
        }
        const allRequest = commands.getAll();
        allRequest.onerror = () => fail(allRequest.error || new Error('local_sync_queue_read_failed'));
        allRequest.onsuccess = () => {
          const hasOtherPending = (allRequest.result || []).some(item =>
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
            result = true;
          }
        };
      };
    };
  });
}

export async function markLocalEntityConflict(commandId, conflict, { db } = {}) {
  const database = db || await openSyncDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['local_entities', 'sync_commands', 'local_conflicts'], 'readwrite');
    const commands = tx.objectStore('sync_commands');
    const entities = tx.objectStore('local_entities');
    const conflicts = tx.objectStore('local_conflicts');
    let result = false;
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
      resolve(result);
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_conflict_mark_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_conflict_mark_transaction_failed'));
    };

    const commandRequest = commands.get(commandId);
    commandRequest.onerror = () => fail(commandRequest.error || new Error('local_conflict_command_read_failed'));
    commandRequest.onsuccess = () => {
      const command = commandRequest.result;
      if (!command) return fail(new Error('sync_command_not_found'));
      const key = entityKey(command.storeId, command.entityType, command.entityId);
      const entityRequest = entities.get(key);
      entityRequest.onerror = () => fail(entityRequest.error || new Error('local_conflict_entity_read_failed'));
      entityRequest.onsuccess = () => {
        const entity = entityRequest.result;
        if (!entity) return;
        const conflictRecord = Object.freeze({
          conflictId: conflict?.conflictId || createSyncUuid(),
          storeId: command.storeId,
          entityTable: command.entityType,
          entityId: command.entityId,
          commandId,
          ...safeClone(conflict || {}),
          globalRevision: Number(conflict?.globalRevision || 0),
          createdAt: conflict?.createdAt || new Date().toISOString()
        });
        entity.syncState = 'conflict';
        entity.pendingSync = true;
        // A server conflict means the provisional invoice posting is not
        // canonical. Remove its stock-projection marker until resolution.
        if (command.entityType === 'invoices' && entity.localMetadata?.locallyPosted) {
          entity.localMetadata = { ...entity.localMetadata };
          delete entity.localMetadata.locallyPosted;
          delete entity.localMetadata.localPostedAt;
        }
        entity.remoteConflict = conflictRecord;
        entity.lastConflictAt = conflictRecord.createdAt;
        entities.put(entity);
        conflicts.put(conflictRecord);
        result = true;
      };
    };
  });
}

export async function markLocalEntityFailed(commandId, reason, { db } = {}) {
  const database = db || await openSyncDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['local_entities', 'sync_commands'], 'readwrite');
    const commands = tx.objectStore('sync_commands');
    const entities = tx.objectStore('local_entities');
    let result = false;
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
      resolve(result);
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_failure_mark_transaction_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('local_failure_mark_transaction_failed'));
    };

    const commandRequest = commands.get(commandId);
    commandRequest.onerror = () => fail(commandRequest.error || new Error('local_failure_command_read_failed'));
    commandRequest.onsuccess = () => {
      const command = commandRequest.result;
      if (!command) return fail(new Error('sync_command_not_found'));
      const key = entityKey(command.storeId, command.entityType, command.entityId);
      const entityRequest = entities.get(key);
      entityRequest.onerror = () => fail(entityRequest.error || new Error('local_failure_entity_read_failed'));
      entityRequest.onsuccess = () => {
        const entity = entityRequest.result;
        if (!entity) return;
        entity.syncState = 'rejected';
        entity.pendingSync = true;
        // Never keep a rejected draft in the provisional posted-stock view.
        if (command.entityType === 'invoices' && entity.localMetadata?.locallyPosted) {
          entity.localMetadata = { ...entity.localMetadata };
          delete entity.localMetadata.locallyPosted;
          delete entity.localMetadata.localPostedAt;
        }
        entity.syncError = String(reason || 'server_rejected').slice(0, 500);
        entities.put(entity);
        result = true;
      };
    };
  });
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
