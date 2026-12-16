import test from 'node:test';
import assert from 'node:assert/strict';
import { getOrCreateLegacyUuid, findLegacyUuid } from './legacy-id-map.js';

function fakeDatabase() {
  const values = new Map();
  return {
    values,
    transaction(names, mode) {
      const tx = {
        oncomplete: null, onerror: null, onabort: null, error: null,
        objectStore() {
          return {
            get(key) {
              const request = { onsuccess: null, onerror: null, result: null };
              queueMicrotask(() => {
                request.result = values.get(key) || null;
                request.onsuccess?.();
                queueMicrotask(() => tx.oncomplete?.());
              });
              return request;
            },
            put(value) { values.set(value.key, structuredClone(value)); }
          };
        },
        abort() { queueMicrotask(() => tx.onabort?.()); }
      };
      return tx;
    }
  };
}

test('creates a stable UUID mapping for a legacy numeric ID', async () => {
  const db = fakeDatabase();
  const first = await getOrCreateLegacyUuid('store-1', 'products', 42, { db });
  const second = await getOrCreateLegacyUuid('store-1', 'products', 42, { db });
  assert.match(first, /^[0-9a-f-]{36}$/i);
  assert.equal(second, first);
  assert.equal(await findLegacyUuid('store-1', 'products', 42, { db }), first);
});

test('keeps mappings isolated by store and entity type', async () => {
  const db = fakeDatabase();
  const product = await getOrCreateLegacyUuid('store-1', 'products', 42, { db });
  const supplier = await getOrCreateLegacyUuid('store-1', 'suppliers', 42, { db });
  const otherStore = await getOrCreateLegacyUuid('store-2', 'products', 42, { db });
  assert.notEqual(product, supplier);
  assert.notEqual(product, otherStore);
});

test('does not create mappings for lookup-only reads', async () => {
  const db = fakeDatabase();
  assert.equal(await findLegacyUuid('store-1', 'products', 99, { db }), null);
  assert.equal(db.values.size, 0);
});

test('rejects incomplete mapping identity', async () => {
  const db = fakeDatabase();
  await assert.rejects(() => getOrCreateLegacyUuid('', 'products', 1, { db }), /store_id_required/);
  await assert.rejects(() => findLegacyUuid('store-1', '', 1, { db }), /entity_type_required/);
});
