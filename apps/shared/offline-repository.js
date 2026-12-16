/**
 * Generic local mirror for rows received from public.pull_device_sync_page.
 * It stores a revisioned copy in the separate staging database; it never
 * mutates the legacy HesabManDB v4 stores.
 */
import { openSyncDatabase } from './sync-queue.js';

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
  if (!prepared.length) return Object.freeze({ applied: 0, ignored: 0 });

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
