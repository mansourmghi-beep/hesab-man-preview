/**
 * Portable, non-destructive backup for the unified per-device HesabManDB.
 *
 * The backup includes every object store (including local outbox/inbox state),
 * while restore only adds missing records. Cross-device restores never import
 * device cursors and block a pending device-scoped sync outbox; conflicting keys
 * stop the whole restore without overwriting or deleting accounting records.
 */
import {
  SYNC_DB_NAME, SYNC_DB_VERSION, openSyncDatabase, getOrCreateDeviceIdentity
} from './sync-queue.js';

export const BACKUP_FORMAT = 'hesab-man-offline-backup';
export const BACKUP_FORMAT_VERSION = 1;
const IDEMPOTENT_DEVICE_REPLAY_STORES = new Set([
  'check_transition_commands', 'payment_reversal_commands'
]);

function fail(code, details) {
  const error = new Error(code);
  error.code = code;
  if (details !== undefined) error.details = details;
  throw error;
}

function stableJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('backup_non_finite_number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    fail('backup_non_json_value');
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
}

function recordKey(record, keyPath, storeName) {
  if (typeof keyPath !== 'string' || !keyPath) fail('backup_unsupported_key_path', { storeName, keyPath });
  const key = record?.[keyPath];
  if (key === undefined || key === null) fail('backup_record_key_missing', { storeName, keyPath });
  return key;
}

function sameRecord(a, b) {
  return stableJson(a) === stableJson(b);
}

export function createBackupEnvelope({
  storeId, deviceId, databaseName = SYNC_DB_NAME,
  databaseVersion = SYNC_DB_VERSION, stores, createdAt = new Date().toISOString()
}) {
  if (typeof storeId !== 'string' || !storeId.trim()) fail('backup_store_id_required');
  if (typeof deviceId !== 'string' || !deviceId.trim()) fail('backup_device_id_required');
  if (databaseName !== SYNC_DB_NAME) fail('backup_database_name_invalid');
  if (!Number.isInteger(databaseVersion) || databaseVersion < 1) fail('backup_database_version_invalid');
  if (!stores || typeof stores !== 'object' || Array.isArray(stores)) fail('backup_stores_required');
  const safeStores = {};
  for (const name of Object.keys(stores).sort()) {
    const source = stores[name];
    if (!source || typeof source.keyPath !== 'string' || !Array.isArray(source.records)) {
      fail('backup_store_shape_invalid', { storeName: name });
    }
    source.records.forEach(record => { stableJson(record); recordKey(record, source.keyPath, name); });
    safeStores[name] = { keyPath: source.keyPath, records: source.records };
  }
  const envelope = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    databaseName,
    databaseVersion,
    storeId,
    sourceDeviceId: deviceId,
    createdAt,
    stores: safeStores
  };
  stableJson(envelope);
  return Object.freeze(envelope);
}

export function validateBackupEnvelope(value, { expectedStoreId, maxDatabaseVersion = SYNC_DB_VERSION } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('backup_document_invalid');
  if (value.format !== BACKUP_FORMAT) fail('backup_format_unsupported');
  if (value.formatVersion !== BACKUP_FORMAT_VERSION) fail('backup_format_version_unsupported');
  if (value.databaseName !== SYNC_DB_NAME) fail('backup_database_name_invalid');
  if (!Number.isInteger(value.databaseVersion) || value.databaseVersion < 1 || value.databaseVersion > maxDatabaseVersion) {
    fail('backup_database_version_unsupported', { databaseVersion: value.databaseVersion, maxDatabaseVersion });
  }
  if (typeof value.storeId !== 'string' || !value.storeId) fail('backup_store_id_required');
  if (expectedStoreId && value.storeId !== expectedStoreId) fail('backup_store_mismatch');
  if (typeof value.sourceDeviceId !== 'string' || !value.sourceDeviceId) fail('backup_device_id_required');
  if (!value.stores || typeof value.stores !== 'object' || Array.isArray(value.stores)) fail('backup_stores_required');
  for (const [name, source] of Object.entries(value.stores)) {
    if (!source || typeof source.keyPath !== 'string' || !Array.isArray(source.records)) {
      fail('backup_store_shape_invalid', { storeName: name });
    }
    source.records.forEach(record => { stableJson(record); recordKey(record, source.keyPath, name); });
  }
  return value;
}

/**
 * targetStores shape: { [storeName]: { keyPath, records } }.
 * Device identity and migration markers are intentionally device-local.
 */
export function buildBackupMergePlan(backup, targetStores, { targetDeviceId } = {}) {
  const writes = [];
  const conflicts = [];
  let identical = 0;
  let skippedDeviceMetadata = 0;
  let skippedDeviceLocalState = 0;
  const targetNames = new Set(Object.keys(targetStores || {}));
  const resolvedTargetDeviceId = targetDeviceId ||
    targetStores?.device_settings?.records?.find(record => record.key === 'primary')?.deviceId || null;
  const sameDevice = Boolean(resolvedTargetDeviceId && backup.sourceDeviceId === resolvedTargetDeviceId);

  for (const [storeName, source] of Object.entries(backup.stores)) {
    if (!targetNames.has(storeName)) fail('backup_contains_unknown_store', { storeName });
    const target = targetStores[storeName];
    if (target.keyPath !== source.keyPath) fail('backup_key_path_mismatch', { storeName });
    if (storeName === 'device_settings') {
      // Device identity and arbitrary settings are never restored. A same-device
      // backup may, however, restore its monotonic stock sequence checkpoints.
      // Merge by max so restoring an older backup can never roll a counter back.
      if (sameDevice) {
        const existingSettings = new Map(target.records.map(record => [record.key, record]));
        for (const record of source.records) {
          if (typeof record.key !== 'string' || !record.key.startsWith('stock-sequence:')) {
            skippedDeviceMetadata += 1;
            continue;
          }
          const current = existingSettings.get(record.key);
          const nextValue = Number(record.value);
          const currentValue = Number(current?.value ?? 0);
          if (!Number.isSafeInteger(nextValue) || nextValue < 0 ||
              !Number.isSafeInteger(currentValue) || currentValue < 0) {
            fail('backup_stock_sequence_invalid', { key: record.key });
          }
          if (!current || nextValue > currentValue) {
            writes.push({ storeName, operation: current ? 'put' : 'add', record });
            existingSettings.set(record.key, record);
          } else {
            identical += 1;
          }
        }
      } else {
        skippedDeviceMetadata += source.records.length;
      }
      continue;
    }
    // A pull cursor belongs to one device. Importing another device's cursor
    // could skip changes this destination has never downloaded.
    if (storeName === 'sync_cursors' && !sameDevice) {
      skippedDeviceLocalState += source.records.length;
      continue;
    }
    // Main sync inbox idempotency is scoped by (store_id, device_id, key).
    // Rebinding a copied command could duplicate a command already accepted by
    // the source device after the backup was created. Require source sync first.
    if (storeName === 'sync_commands' && !sameDevice) {
      const pending = source.records.filter(record => ['pending', 'sending'].includes(record.status));
      if (pending.length) {
        fail('backup_pending_sync_commands_require_source_device', {
          count: pending.length,
          sourceDeviceId: backup.sourceDeviceId,
          targetDeviceId: resolvedTargetDeviceId
        });
      }
    }

    const existing = new Map(target.records.map(record => [
      recordKey(record, target.keyPath, storeName), record
    ]));
    for (const originalRecord of source.records) {
      // These RPC queues use globally unique command UUID receipts and verify
      // store + actor + payload, so replay from the receiving device is safe.
      let record = originalRecord;
      if (IDEMPOTENT_DEVICE_REPLAY_STORES.has(storeName) && resolvedTargetDeviceId &&
          typeof originalRecord.deviceId === 'string' &&
          originalRecord.deviceId !== resolvedTargetDeviceId) {
        record = {
          ...originalRecord,
          originDeviceId: originalRecord.originDeviceId || originalRecord.deviceId,
          deviceId: resolvedTargetDeviceId,
          status: originalRecord.status === 'sending' ? 'pending' : originalRecord.status
        };
      }
      const key = recordKey(record, source.keyPath, storeName);
      const current = existing.get(key);
      if (current === undefined) {
        writes.push({ storeName, operation: 'add', record });
        existing.set(key, record);
        continue;
      }
      if (storeName === 'sync_cursors') {
        const oldCursor = Number(current.cursor || 0);
        const newCursor = Number(record.cursor || 0);
        if (Number.isSafeInteger(newCursor) && newCursor > oldCursor) {
          writes.push({ storeName, operation: 'put', record });
          existing.set(key, record);
        } else {
          identical++;
        }
        continue;
      }
      if (sameRecord(current, record)) identical++;
      else conflicts.push({ storeName, key, reason: 'existing_record_differs' });
    }
  }

  return Object.freeze({
    writes: Object.freeze(writes),
    conflicts: Object.freeze(conflicts),
    identical,
    skippedDeviceMetadata,
    skippedDeviceLocalState,
    sameDevice,
    additions: writes.filter(item => item.operation === 'add').length,
    cursorUpdates: writes.filter(item => item.storeName === 'sync_cursors' && item.operation === 'put').length
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('backup_indexeddb_read_failed'));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('backup_indexeddb_transaction_aborted'));
    tx.onerror = () => reject(tx.error || new Error('backup_indexeddb_transaction_failed'));
  });
}

async function readAllStores(db) {
  const result = {};
  for (const name of Array.from(db.objectStoreNames)) {
    const tx = db.transaction([name], 'readonly');
    const done = transactionDone(tx);
    const store = tx.objectStore(name);
    const records = await requestValue(store.getAll());
    await done;
    if (typeof store.keyPath !== 'string') fail('backup_unsupported_key_path', { storeName: name });
    result[name] = { keyPath: store.keyPath, records };
  }
  return result;
}

export async function createLocalBackup({ context, db } = {}) {
  if (!context?.storeId) fail('backup_store_id_required');
  const database = db || await openSyncDatabase();
  const identity = await getOrCreateDeviceIdentity({ db: database });
  const stores = await readAllStores(database);
  const envelope = createBackupEnvelope({
    storeId: context.storeId,
    deviceId: identity.deviceId,
    databaseName: database.name,
    databaseVersion: database.version,
    stores
  });
  return JSON.stringify(envelope);
}

function convertLegacyMobileBackup(value, expectedStoreId) {
  if (value?.version !== 1 || !Array.isArray(value.products) || !expectedStoreId) {
    fail('backup_format_unsupported');
  }
  const names = ['products','parties','invoices','checks','staffNotes','staffPersonalExpenses','storeExpenses','paymentDocuments'];
  const stores = {};
  for (const name of names) {
    const records = value[name] == null ? [] : value[name];
    if (!Array.isArray(records)) fail('backup_store_shape_invalid', { storeName: name });
    stores[name] = { keyPath: 'id', records };
  }
  return createBackupEnvelope({
    storeId: expectedStoreId,
    deviceId: 'legacy-mobile-json-backup',
    databaseVersion: SYNC_DB_VERSION,
    createdAt: value.exportedAt || new Date().toISOString(),
    stores
  });
}

export function parseBackupText(text, options = {}) {
  if (typeof text !== 'string' || !text.trim()) fail('backup_file_empty');
  let value;
  try { value = JSON.parse(text); } catch { fail('backup_json_invalid'); }
  if (value?.format !== BACKUP_FORMAT) value = convertLegacyMobileBackup(value, options.expectedStoreId);
  return validateBackupEnvelope(value, options);
}

export async function previewLocalBackup(text, { context, db } = {}) {
  if (!context?.storeId) fail('backup_store_id_required');
  const backup = parseBackupText(text, { expectedStoreId: context.storeId });
  const database = db || await openSyncDatabase();
  const targetIdentity = await getOrCreateDeviceIdentity({ db: database });
  const targetStores = await readAllStores(database);
  const plan = buildBackupMergePlan(backup, targetStores, { targetDeviceId: targetIdentity.deviceId });
  return Object.freeze({
    sourceDeviceId: backup.sourceDeviceId,
    createdAt: backup.createdAt,
    additions: plan.additions,
    cursorUpdates: plan.cursorUpdates,
    identical: plan.identical,
    skippedDeviceMetadata: plan.skippedDeviceMetadata,
    skippedDeviceLocalState: plan.skippedDeviceLocalState,
    sameDevice: plan.sameDevice,
    conflicts: plan.conflicts
  });
}

export async function restoreLocalBackup(text, { context, db } = {}) {
  if (!context?.storeId) fail('backup_store_id_required');
  const backup = parseBackupText(text, { expectedStoreId: context.storeId });
  const database = db || await openSyncDatabase();
  const targetIdentity = await getOrCreateDeviceIdentity({ db: database });
  const targetStores = await readAllStores(database);
  const plan = buildBackupMergePlan(backup, targetStores, { targetDeviceId: targetIdentity.deviceId });
  if (plan.conflicts.length) {
    fail('backup_merge_conflicts', {
      conflicts: plan.conflicts,
      additionsNotApplied: plan.additions,
      cursorUpdatesNotApplied: plan.cursorUpdates
    });
  }
  if (!plan.writes.length) {
    return Object.freeze({
      added: 0, cursorUpdates: 0, identical: plan.identical,
      skippedDeviceMetadata: plan.skippedDeviceMetadata,
      skippedDeviceLocalState: plan.skippedDeviceLocalState, conflicts: 0
    });
  }

  const storeNames = [...new Set(plan.writes.map(item => item.storeName))];
  const tx = database.transaction(storeNames, 'readwrite');
  const done = transactionDone(tx);
  try {
    for (const item of plan.writes) {
      const store = tx.objectStore(item.storeName);
      if (item.operation === 'add') store.add(item.record);
      else store.put(item.record);
    }
    await done;
  } catch (error) {
    try { tx.abort(); } catch {}
    throw error;
  }
  return Object.freeze({
    added: plan.additions,
    cursorUpdates: plan.cursorUpdates,
    identical: plan.identical,
    skippedDeviceMetadata: plan.skippedDeviceMetadata,
    skippedDeviceLocalState: plan.skippedDeviceLocalState,
    conflicts: 0
  });
}
