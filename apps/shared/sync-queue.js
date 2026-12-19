/**
 * حساب من ۲۱ – durable offline command queue.
 *
 * Unified per-device database for legacy accounting records and sync state.
 * The previous sync database is copied idempotently and kept intact as a
 * recovery source; no source database is deleted by this migration.
 */

export const SYNC_DB_NAME = 'HesabManDB';
export const SYNC_DB_VERSION = 8;
export const LEGACY_SYNC_DB_NAME = 'HesabManCoreStagingDB';
export const LEGACY_SYNC_DB_VERSION = 4;

const OPERATIONS = new Set(['insert', 'update', 'delete']);
const COMMAND_STATES = new Set(['pending', 'sending', 'acknowledged', 'conflict', 'failed']);

function requiredString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(field + '_required');
  }
  return value.trim();
}

function safeJson(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('payload_numbers_must_be_finite');
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError('payload_must_not_be_circular');
    seen.add(value);
    const result = value.map(item => safeJson(item, seen));
    seen.delete(value);
    return result;
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    if (seen.has(value)) throw new TypeError('payload_must_not_be_circular');
    seen.add(value);
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) throw new TypeError('payload_undefined_not_allowed');
      result[key] = safeJson(value[key], seen);
    }
    seen.delete(value);
    return result;
  }
  throw new TypeError('payload_must_be_json_compatible');
}

export function canonicalizePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('command_payload_must_be_object');
  }
  return JSON.stringify(safeJson(payload));
}

export function createSyncCommand(input = {}) {
  const command = {
    commandId: requiredString(input.commandId, 'command_id'),
    storeId: requiredString(input.storeId, 'store_id'),
    deviceId: requiredString(input.deviceId, 'device_id'),
    actorId: requiredString(input.actorId, 'actor_id'),
    entityType: requiredString(input.entityType, 'entity_type'),
    entityId: requiredString(input.entityId, 'entity_id'),
    operation: input.operation,
    baseRevision: input.baseRevision,
    createdAt: input.createdAt ?? new Date().toISOString(),
    schemaVersion: input.schemaVersion ?? 1,
    payload: safeJson(input.payload)
  };
  validateSyncCommand(command);
  return Object.freeze({ ...command, status: 'pending', attempts: 0 });
}

export function validateSyncCommand(command) {
  if (!command || typeof command !== 'object') throw new TypeError('sync_command_required');
  for (const [field, value] of [
    ['command_id', command.commandId],
    ['store_id', command.storeId],
    ['device_id', command.deviceId],
    ['actor_id', command.actorId],
    ['entity_type', command.entityType],
    ['entity_id', command.entityId]
  ]) requiredString(value, field);

  if (!OPERATIONS.has(command.operation)) throw new TypeError('invalid_sync_operation');
  if (!Number.isSafeInteger(command.baseRevision) || command.baseRevision < 0) {
    throw new RangeError('invalid_base_revision');
  }
  if (!Number.isSafeInteger(command.schemaVersion) || command.schemaVersion < 1) {
    throw new RangeError('invalid_schema_version');
  }
  if (!Number.isFinite(Date.parse(command.createdAt))) throw new TypeError('invalid_command_created_at');
  canonicalizePayload(command.payload);
  if (command.status !== undefined && !COMMAND_STATES.has(command.status)) {
    throw new TypeError('invalid_sync_command_status');
  }
  return true;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('indexeddb_request_failed'));
  });
}

function transactionResult(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error('indexeddb_transaction_aborted'));
    transaction.onerror = () => reject(transaction.error || new Error('indexeddb_transaction_failed'));
  });
}

function ensureUnifiedStores(db) {
  // Existing mobile accounting stores (also provisioned on a fresh desktop).
  for (const name of ['products', 'parties', 'invoices', 'checks', 'staffNotes', 'paymentDocuments', 'staffPersonalExpenses', 'storeExpenses']) {
    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
  }
  if (!db.objectStoreNames.contains('sync_commands')) {
    const commands = db.createObjectStore('sync_commands', { keyPath: 'commandId' });
    commands.createIndex('by_store', 'storeId', { unique: false });
    commands.createIndex('by_status', 'status', { unique: false });
    commands.createIndex('by_created_at', 'createdAt', { unique: false });
  }
  if (!db.objectStoreNames.contains('sync_cursors')) db.createObjectStore('sync_cursors', { keyPath: 'storeId' });
  if (!db.objectStoreNames.contains('sync_conflicts')) {
    const conflicts = db.createObjectStore('sync_conflicts', { keyPath: 'conflictId' });
    conflicts.createIndex('by_command', 'commandId', { unique: false });
    conflicts.createIndex('by_store', 'storeId', { unique: false });
  }
  if (!db.objectStoreNames.contains('check_transition_commands')) {
    const transitions = db.createObjectStore('check_transition_commands', { keyPath: 'commandId' });
    transitions.createIndex('by_store', 'storeId', { unique: false });
    transitions.createIndex('by_check', 'checkId', { unique: false });
    transitions.createIndex('by_status', 'status', { unique: false });
  }
  if (!db.objectStoreNames.contains('payment_reversal_commands')) {
    const reversals = db.createObjectStore('payment_reversal_commands', { keyPath: 'commandId' });
    reversals.createIndex('by_store', 'storeId', { unique: false });
    reversals.createIndex('by_payment', 'paymentId', { unique: false });
    reversals.createIndex('by_status', 'status', { unique: false });
  }
  if (!db.objectStoreNames.contains('print_job_outbox')) {
    const printJobs = db.createObjectStore('print_job_outbox', { keyPath: 'jobId' });
    printJobs.createIndex('by_store', 'storeId', { unique: false });
    printJobs.createIndex('by_status', 'status', { unique: false });
    printJobs.createIndex('by_created_at', 'createdAt', { unique: false });
  }
  if (!db.objectStoreNames.contains('device_settings')) db.createObjectStore('device_settings', { keyPath: 'key' });
  if (!db.objectStoreNames.contains('local_entities')) {
    const entities = db.createObjectStore('local_entities', { keyPath: 'key' });
    entities.createIndex('by_store', 'storeId', { unique: false });
    entities.createIndex('by_store_table', ['storeId', 'entityTable'], { unique: false });
    entities.createIndex('by_revision', ['storeId', 'serverRevision'], { unique: false });
  }
  if (!db.objectStoreNames.contains('local_conflicts')) {
    const conflicts = db.createObjectStore('local_conflicts', { keyPath: 'conflictId' });
    conflicts.createIndex('by_store', 'storeId', { unique: false });
    conflicts.createIndex('by_entity', ['storeId', 'entityTable', 'entityId'], { unique: false });
  }
}

function reqValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('indexeddb_request_failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('indexeddb_transaction_aborted'));
    tx.onerror = () => reject(tx.error || new Error('indexeddb_transaction_failed'));
  });
}

/**
 * Copy the old sync DB into HesabManDB without deleting or modifying the
 * source. Existing target keys win on collision; a collision report is kept
 * locally for inspection instead of silently overwriting either record.
 */
async function migrateLegacySyncDatabase(target, factory) {
  const markerKey = 'migration:HesabManCoreStagingDB:v4';
  const markerTx = target.transaction(['device_settings'], 'readonly');
  const marker = await reqValue(markerTx.objectStore('device_settings').get(markerKey));
  await txDone(markerTx);
  if (marker?.completed) return marker;

  const source = await new Promise((resolve, reject) => {
    const request = factory.open(LEGACY_SYNC_DB_NAME);
    request.onupgradeneeded = () => {
      // Opening a previously absent legacy DB creates an empty recovery shell.
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('legacy_sync_db_open_failed'));
    request.onblocked = () => reject(new Error('legacy_sync_db_open_blocked'));
  });

  const copied = {};
  const collisions = [];
  try {
    for (const storeName of Array.from(source.objectStoreNames)) {
      if (!target.objectStoreNames.contains(storeName)) continue;
      const readTx = source.transaction([storeName], 'readonly');
      const sourceStore = readTx.objectStore(storeName);
      const records = await reqValue(sourceStore.getAll());
      await txDone(readTx);
      if (!records.length) { copied[storeName] = 0; continue; }

      const targetTx = target.transaction([storeName], 'readwrite');
      const targetStore = targetTx.objectStore(storeName);
      let count = 0;
      for (const record of records) {
        const keyPath = sourceStore.keyPath;
        const key = Array.isArray(keyPath)
          ? keyPath.map(part => record?.[part])
          : record?.[keyPath];
        if (key === undefined || key === null) {
          collisions.push({ storeName, reason: 'missing_key' });
          continue;
        }
        const lookup = targetStore.get(key);
        lookup.onerror = () => {
          collisions.push({ storeName, key: String(key), reason: 'target_read_failed' });
          try { targetTx.abort(); } catch {}
        };
        lookup.onsuccess = () => {
          try {
            const existing = lookup.result;
            if (existing === undefined) {
              targetStore.put(record);
              count++;
            } else if (JSON.stringify(existing) !== JSON.stringify(record)) {
              collisions.push({ storeName, key: String(key), reason: 'target_key_differs' });
            }
          } catch (error) {
            collisions.push({ storeName, key: String(key), reason: 'target_copy_failed', detail: String(error?.message || error) });
            try { targetTx.abort(); } catch {}
          }
        };
      }
      await txDone(targetTx);
      copied[storeName] = count;
    }
  } finally {
    source.close();
  }

  const result = {
    key: markerKey,
    completed: true,
    sourceDatabase: LEGACY_SYNC_DB_NAME,
    sourceVersion: source.version,
    copied,
    collisions,
    completedAt: new Date().toISOString(),
    sourcePreserved: true
  };
  const writeTx = target.transaction(['device_settings'], 'readwrite');
  writeTx.objectStore('device_settings').put(result);
  await txDone(writeTx);
  return Object.freeze(result);
}

export async function openSyncDatabase(factory = globalThis.indexedDB) {
  if (!factory?.open) throw new Error('indexeddb_unavailable');
  const database = await new Promise((resolve, reject) => {
    const request = factory.open(SYNC_DB_NAME, SYNC_DB_VERSION);
    request.onupgradeneeded = () => ensureUnifiedStores(request.result);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('indexeddb_open_failed'));
    request.onblocked = () => reject(new Error('indexeddb_upgrade_blocked'));
  });
  database.onversionchange = () => database.close();
  try {
    await migrateLegacySyncDatabase(database, factory);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function immutableCommandIdentity(command) {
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

async function abortAndThrow(transaction, done, message) {
  try { transaction.abort(); } catch {}
  try { await done; } catch {}
  throw new Error(message);
}

export async function enqueueSyncCommand(command, { db } = {}) {
  validateSyncCommand(command);
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('sync_commands');
  const existing = await requestResult(store.get(command.commandId));
  let result;
  if (existing) {
    if (immutableCommandIdentity(existing) !== immutableCommandIdentity(command)) {
      await abortAndThrow(tx, done, 'idempotency_key_payload_mismatch');
    }
    result = existing;
  } else {
    result = { ...command, status: 'pending', attempts: 0 };
    store.add(result);
  }
  await done;
  return Object.freeze(result);
}

export async function listSyncCommands({ storeId, statuses = ['pending', 'sending'] } = {}, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_commands'], 'readonly');
  const done = transactionResult(tx);
  const records = await requestResult(tx.objectStore('sync_commands').getAll());
  await done;
  return records
    .filter(record => (!storeId || record.storeId === storeId) && statuses.includes(record.status))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function markSyncCommandSending(commandId, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('sync_commands');
  const record = await requestResult(store.get(commandId));
  if (!record) await abortAndThrow(tx, done, 'sync_command_not_found');
  if (record.status === 'acknowledged' || record.status === 'conflict') {
    await done;
    return Object.freeze(record);
  }
  record.status = 'sending';
  record.attempts = (record.attempts || 0) + 1;
  record.lastAttemptAt = new Date().toISOString();
  store.put(record);
  await done;
  return Object.freeze(record);
}

export async function acknowledgeSyncCommand(commandId, {
  serverRevision,
  cursor,
  db
} = {}) {
  if (serverRevision !== undefined && (!Number.isSafeInteger(serverRevision) || serverRevision < 0)) {
    throw new RangeError('invalid_server_revision');
  }
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_commands', 'sync_cursors'], 'readwrite');
  const done = transactionResult(tx);
  const commands = tx.objectStore('sync_commands');
  const record = await requestResult(commands.get(commandId));
  if (!record) {
    tx.abort();
    throw new Error('sync_command_not_found');
  }
  if (record.status === 'conflict') {
    await abortAndThrow(tx, done, 'cannot_acknowledge_conflicted_command');
  }
  record.status = 'acknowledged';
  if (serverRevision !== undefined) record.serverRevision = serverRevision;
  record.acknowledgedAt = new Date().toISOString();
  commands.put(record);
  if (cursor !== undefined && cursor !== null) {
    tx.objectStore('sync_cursors').put({
      storeId: record.storeId,
      cursor,
      updatedAt: new Date().toISOString()
    });
  }
  await done;
  return Object.freeze(record);
}

export async function recordSyncConflict(commandId, conflict, { db } = {}) {
  if (!conflict || typeof conflict !== 'object') throw new TypeError('sync_conflict_required');
  const conflictId = requiredString(conflict.conflictId, 'conflict_id');
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_commands', 'sync_conflicts'], 'readwrite');
  const done = transactionResult(tx);
  const commands = tx.objectStore('sync_commands');
  const record = await requestResult(commands.get(commandId));
  if (!record) {
    tx.abort();
    throw new Error('sync_command_not_found');
  }
  record.status = 'conflict';
  record.conflictId = conflictId;
  commands.put(record);
  tx.objectStore('sync_conflicts').put({
    ...safeJson(conflict),
    conflictId,
    commandId,
    storeId: record.storeId,
    createdAt: conflict.createdAt || new Date().toISOString()
  });
  await done;
  return Object.freeze(record);
}

export async function getSyncCursor(storeId, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_cursors'], 'readonly');
  const done = transactionResult(tx);
  const cursor = await requestResult(tx.objectStore('sync_cursors').get(storeId));
  await done;
  return cursor ? Object.freeze(cursor) : null;
}


function createUuid() {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  if (!cryptoApi?.getRandomValues) throw new Error('secure_random_uuid_unavailable');
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) +
    '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

export function createSyncUuid() { return createUuid(); }

export function createDeviceIdentity({ deviceId = createUuid(), createdAt = new Date().toISOString() } = {}) {
  const id = requiredString(deviceId, 'device_id');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new TypeError('device_id_must_be_uuid');
  }
  if (!Number.isFinite(Date.parse(createdAt))) throw new TypeError('invalid_device_created_at');
  return Object.freeze({ key: 'primary', deviceId: id, createdAt, lastSeenAt: createdAt });
}

export async function getOrCreateDeviceIdentity({ db, createId = createUuid } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['device_settings'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('device_settings');
  const existing = await requestResult(store.get('primary'));
  if (existing) {
    await done;
    return Object.freeze(existing);
  }
  const identity = createDeviceIdentity({ deviceId: createId() });
  store.add(identity);
  await done;
  return identity;
}

export async function touchDeviceIdentity({ db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['device_settings'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('device_settings');
  const identity = await requestResult(store.get('primary'));
  if (!identity) await abortAndThrow(tx, done, 'device_identity_not_initialized');
  identity.lastSeenAt = new Date().toISOString();
  store.put(identity);
  await done;
  return Object.freeze(identity);
}


export async function saveSyncCursor(storeId, cursor, { db } = {}) {
  const id = requiredString(storeId, 'store_id');
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new RangeError('invalid_sync_cursor');
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_cursors'], 'readwrite');
  const done = transactionResult(tx);
  const record = { storeId: id, cursor, updatedAt: new Date().toISOString() };
  tx.objectStore('sync_cursors').put(record);
  await done;
  return Object.freeze(record);
}

export async function markSyncCommandFailed(commandId, reason, { db } = {}) {
  const id = requiredString(commandId, 'command_id');
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('sync_commands');
  const record = await requestResult(store.get(id));
  if (!record) await abortAndThrow(tx, done, 'sync_command_not_found');
  if (record.status === 'acknowledged' || record.status === 'conflict') {
    await done;
    return Object.freeze(record);
  }
  record.status = 'failed';
  record.lastError = String(reason || 'sync_command_failed').slice(0, 1000);
  record.failedAt = new Date().toISOString();
  store.put(record);
  await done;
  return Object.freeze(record);
}

export async function retryFailedSyncCommand(commandId, { db } = {}) {
  const id = requiredString(commandId, 'command_id');
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['sync_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('sync_commands');
  const record = await requestResult(store.get(id));
  if (!record) await abortAndThrow(tx, done, 'sync_command_not_found');
  if (record.status !== 'failed') await abortAndThrow(tx, done, 'only_failed_commands_can_be_retried');
  record.status = 'pending';
  record.lastError = null;
  record.failedAt = null;
  store.put(record);
  await done;
  return Object.freeze(record);
}


const CHECK_TERMINAL_STATUSES = new Set(['cleared','bounced','returned','cancelled']);

export async function enqueueCheckTransition(command, { db } = {}) {
  for (const field of ['commandId','storeId','deviceId','actorId','checkId']) {
    requiredString(command?.[field], 'check_transition_' + field);
  }
  if (!CHECK_TERMINAL_STATUSES.has(command.newStatus)) throw new TypeError('check_status_invalid');
  if (command.newStatus === 'cleared' && command.clearedAt != null &&
      !Number.isFinite(Date.parse(command.clearedAt))) throw new TypeError('check_cleared_at_invalid');
  const safe = safeJson({
    commandId: command.commandId, storeId: command.storeId, deviceId: command.deviceId,
    actorId: command.actorId, checkId: command.checkId, newStatus: command.newStatus,
    clearedAt: command.clearedAt ?? null, createdAt: command.createdAt || new Date().toISOString()
  });
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['check_transition_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('check_transition_commands');
  const existing = await requestResult(store.get(safe.commandId));
  if (existing) {
    const identity = item => JSON.stringify([item.storeId,item.deviceId,item.actorId,item.checkId,item.newStatus,item.clearedAt]);
    if (identity(existing) !== identity(safe)) await abortAndThrow(tx, done, 'check_transition_idempotency_mismatch');
    await done;
    return Object.freeze(existing);
  }
  const record = { ...safe, status: 'pending', attempts: 0 };
  store.add(record);
  await done;
  return Object.freeze(record);
}

export async function listCheckTransitionCommands({ storeId, checkId, statuses = ['pending','sending'] } = {}, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['check_transition_commands'], 'readonly');
  const done = transactionResult(tx);
  const records = await requestResult(tx.objectStore('check_transition_commands').getAll());
  await done;
  return records.filter(item =>
    (!storeId || item.storeId === storeId) &&
    (!checkId || item.checkId === checkId) &&
    statuses.includes(item.status)
  ).sort((a,b) => a.createdAt.localeCompare(b.createdAt)).map(item => Object.freeze(item));
}

export async function markCheckTransitionSending(commandId, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['check_transition_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('check_transition_commands');
  const record = await requestResult(store.get(requiredString(commandId,'command_id')));
  if (!record) await abortAndThrow(tx, done, 'check_transition_not_found');
  if (record.status === 'acknowledged' || record.status === 'failed') {
    await done; return Object.freeze(record);
  }
  record.status = 'sending';
  record.attempts = (record.attempts || 0) + 1;
  record.lastAttemptAt = new Date().toISOString();
  store.put(record);
  await done;
  return Object.freeze(record);
}

export async function acknowledgeCheckTransitionCommand(commandId, { result, db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['check_transition_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('check_transition_commands');
  const record = await requestResult(store.get(requiredString(commandId,'command_id')));
  if (!record) await abortAndThrow(tx, done, 'check_transition_not_found');
  record.status = 'acknowledged';
  record.result = result == null ? null : safeJson(result);
  record.acknowledgedAt = new Date().toISOString();
  store.put(record);
  await done;
  return Object.freeze(record);
}

export async function failCheckTransitionCommand(commandId, reason, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['check_transition_commands'], 'readwrite');
  const done = transactionResult(tx);
  const store = tx.objectStore('check_transition_commands');
  const record = await requestResult(store.get(requiredString(commandId,'command_id')));
  if (!record) await abortAndThrow(tx, done, 'check_transition_not_found');
  if (record.status !== 'acknowledged') {
    record.status = 'failed';
    record.lastError = String(reason || 'check_transition_failed').slice(0,1000);
    record.failedAt = new Date().toISOString();
    store.put(record);
  }
  await done;
  return Object.freeze(record);
}

export async function enqueuePaymentReversal(command, { db } = {}) {
  for (const field of ['commandId','storeId','deviceId','actorId','paymentId','reason']) {
    requiredString(command?.[field], 'payment_reversal_' + field);
  }
  const reason=String(command.reason).trim();
  if(reason.length>500)throw new RangeError('payment_reversal_reason_too_long');
  const safe=safeJson({
    commandId:command.commandId,storeId:command.storeId,deviceId:command.deviceId,
    actorId:command.actorId,paymentId:command.paymentId,reason,
    createdAt:command.createdAt||new Date().toISOString()
  });
  const database=db||await openSyncDatabase();
  const tx=database.transaction(['payment_reversal_commands'],'readwrite');
  const done=transactionResult(tx);
  const store=tx.objectStore('payment_reversal_commands');
  const existing=await requestResult(store.get(safe.commandId));
  if(existing){
    const identity=item=>JSON.stringify([item.storeId,item.deviceId,item.actorId,item.paymentId,item.reason]);
    if(identity(existing)!==identity(safe))await abortAndThrow(tx,done,'payment_reversal_idempotency_mismatch');
    await done;return Object.freeze(existing);
  }
  const record={...safe,status:'pending',attempts:0};
  store.add(record);await done;return Object.freeze(record);
}

export async function listPaymentReversalCommands({storeId,paymentId,statuses=['pending','sending']}={}, {db}={}) {
  const database=db||await openSyncDatabase();
  const tx=database.transaction(['payment_reversal_commands'],'readonly');
  const done=transactionResult(tx);
  const records=await requestResult(tx.objectStore('payment_reversal_commands').getAll());
  await done;
  return records.filter(item=>(!storeId||item.storeId===storeId)&&(!paymentId||item.paymentId===paymentId)&&statuses.includes(item.status))
    .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).map(item=>Object.freeze(item));
}

export async function markPaymentReversalSending(commandId,{db}={}) {
  const database=db||await openSyncDatabase();
  const tx=database.transaction(['payment_reversal_commands'],'readwrite');
  const done=transactionResult(tx);
  const store=tx.objectStore('payment_reversal_commands');
  const record=await requestResult(store.get(requiredString(commandId,'command_id')));
  if(!record)await abortAndThrow(tx,done,'payment_reversal_not_found');
  if(['acknowledged','failed'].includes(record.status)){await done;return Object.freeze(record);}
  record.status='sending';record.attempts=(record.attempts||0)+1;record.lastAttemptAt=new Date().toISOString();
  store.put(record);await done;return Object.freeze(record);
}

export async function acknowledgePaymentReversalCommand(commandId,{result,db}={}) {
  const database=db||await openSyncDatabase();
  const tx=database.transaction(['payment_reversal_commands'],'readwrite');
  const done=transactionResult(tx);
  const store=tx.objectStore('payment_reversal_commands');
  const record=await requestResult(store.get(requiredString(commandId,'command_id')));
  if(!record)await abortAndThrow(tx,done,'payment_reversal_not_found');
  record.status='acknowledged';record.result=result==null?null:safeJson(result);record.acknowledgedAt=new Date().toISOString();
  store.put(record);await done;return Object.freeze(record);
}

export async function failPaymentReversalCommand(commandId,reason,{db}={}) {
  const database=db||await openSyncDatabase();
  const tx=database.transaction(['payment_reversal_commands'],'readwrite');
  const done=transactionResult(tx);
  const store=tx.objectStore('payment_reversal_commands');
  const record=await requestResult(store.get(requiredString(commandId,'command_id')));
  if(!record)await abortAndThrow(tx,done,'payment_reversal_not_found');
  if(record.status!=='acknowledged'){
    record.status='failed';record.lastError=String(reason||'payment_reversal_failed').slice(0,1000);
    record.failedAt=new Date().toISOString();store.put(record);
  }
  await done;return Object.freeze(record);
}
