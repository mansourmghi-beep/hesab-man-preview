/**
 * Stable mapping from legacy numeric IndexedDB IDs to cloud UUIDs.
 * Mappings are device-local and are never uploaded as business records.
 */
import { openSyncDatabase, createSyncUuid } from './sync-queue.js';

function required(value, field) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new TypeError(field + '_required');
  }
  return String(value);
}

function mappingKey(storeId, entityType, legacyId) {
  return ['legacy-id', required(storeId, 'store_id'), required(entityType, 'entity_type'), required(legacyId, 'legacy_id')].join('|');
}

export async function getOrCreateLegacyUuid(storeId, entityType, legacyId, { db } = {}) {
  const key = mappingKey(storeId, entityType, legacyId);
  const database = db || await openSyncDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['device_settings'], 'readwrite');
    const store = tx.objectStore('device_settings');
    let value = null;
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
      resolve(value);
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('legacy_id_mapping_aborted'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('legacy_id_mapping_failed'));
    };

    const request = store.get(key);
    request.onerror = () => fail(request.error || new Error('legacy_id_mapping_read_failed'));
    request.onsuccess = () => {
      const existing = request.result;
      if (existing?.uuid) {
        value = existing.uuid;
        return;
      }
      value = createSyncUuid();
      store.put({
        key,
        uuid: value,
        storeId: String(storeId),
        entityType: String(entityType),
        legacyId: String(legacyId),
        createdAt: new Date().toISOString()
      });
    };
  });
}

export async function findLegacyUuid(storeId, entityType, legacyId, { db } = {}) {
  const key = mappingKey(storeId, entityType, legacyId);
  const database = db || await openSyncDatabase();
  const tx = database.transaction(['device_settings'], 'readonly');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('legacy_id_mapping_read_transaction_failed'));
    tx.onabort = () => reject(tx.error || new Error('legacy_id_mapping_read_transaction_aborted'));
  });
  const request = tx.objectStore('device_settings').get(key);
  const record = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('legacy_id_mapping_read_failed'));
  });
  await done;
  return record?.uuid || null;
}
