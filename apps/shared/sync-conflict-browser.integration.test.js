import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const storeId = 'a2b3c4d5-1111-4222-8333-123456789abc';
const deviceId = 'b2b3c4d5-1111-4222-8333-123456789abc';
const userId = 'c2b3c4d5-1111-4222-8333-123456789abc';
const productId = 'd2b3c4d5-1111-4222-8333-123456789abc';

function startStaticServer() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const filename = path.resolve(repoRoot, '.' + pathname);
    if (!filename.startsWith(repoRoot + path.sep) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
      response.writeHead(404).end('not found');
      return;
    }
    response.writeHead(200, {
      'content-type': path.extname(filename) === '.js' ? 'text/javascript; charset=utf-8' : 'application/octet-stream',
      'cache-control': 'no-store'
    });
    fs.createReadStream(filename).pipe(response);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () =>
    resolve({ server, origin: 'http://127.0.0.1:' + server.address().port })
  ));
}

test('remote update conflicting with pending local edit preserves local data and records remote version', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });
  await page.goto(origin + '/apps/shared/offline-repository.js');

  const result = await page.evaluate(async ({ storeId, deviceId, userId, productId }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const { saveLocalEntity, applyRemoteChanges, listLocalEntities, listLocalConflicts } =
      await import('/apps/shared/offline-repository.js');
    const db = await openSyncDatabase();
    const context = { storeId, deviceId, userId, role: 'owner' };

    await saveLocalEntity({
      context,
      entityTable: 'products',
      entityId: productId,
      operation: 'insert',
      baseRevision: 0,
      payload: {
        id: productId, store_id: storeId, name: 'نام ثبت‌شده روی گوشی',
        barcode: 'LOCAL-001', sku: 'LOCAL-SKU'
      }
    }, { db });

    const remote = {
      revision: 7,
      entity_table: 'products',
      entity_id: productId,
      operation: 'insert',
      device_id: 'e2b3c4d5-1111-4222-8333-123456789abc',
      payload: {
        id: productId, store_id: storeId, name: 'نام متفاوت روی لپ‌تاپ',
        barcode: 'REMOTE-001', sku: 'REMOTE-SKU'
      }
    };
    const applied = await applyRemoteChanges([remote], context, { db });
    const [entities, conflicts] = await Promise.all([
      listLocalEntities({ storeId, entityTable: 'products', includeDeleted: true }, { db }),
      listLocalConflicts({ storeId }, { db })
    ]);
    db.close();
    return {
      applied,
      entity: entities.find(row => row.entityId === productId),
      conflicts: conflicts.filter(row => row.entityId === productId)
    };
  }, { storeId, deviceId, userId, productId });

  assert.equal(result.applied.applied, 0);
  assert.equal(result.applied.conflicts, 1);
  assert.equal(result.entity.payload.name, 'نام ثبت‌شده روی گوشی');
  assert.equal(result.entity.pendingSync, true);
  assert.equal(result.entity.syncState, 'conflict');
  assert.equal(result.entity.remoteConflict.remotePayload.name, 'نام متفاوت روی لپ‌تاپ');
  assert.equal(result.entity.remoteConflict.globalRevision, 7);
  assert.equal(result.conflicts.length, 1);
});

test('older remote revision cannot replace a newer recorded conflict snapshot', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });
  await page.goto(origin + '/apps/shared/offline-repository.js');

  const result = await page.evaluate(async ({ storeId, deviceId, userId, productId }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const { saveLocalEntity, applyRemoteChanges, listLocalEntities, listLocalConflicts } =
      await import('/apps/shared/offline-repository.js');
    const db = await openSyncDatabase();
    const context = { storeId, deviceId, userId, role: 'owner' };
    await saveLocalEntity({
      context, entityTable: 'products', entityId: productId, operation: 'insert', baseRevision: 0,
      payload: { id: productId, store_id: storeId, name: 'Local' }
    }, { db });
    const makeRemote = (revision, name) => ({
      revision, entity_table: 'products', entity_id: productId, operation: 'insert',
      payload: { id: productId, store_id: storeId, name }
    });
    await applyRemoteChanges([makeRemote(9, 'Remote newer')], context, { db });
    const stale = await applyRemoteChanges([makeRemote(8, 'Remote stale')], context, { db });
    const [entities, conflicts] = await Promise.all([
      listLocalEntities({ storeId, entityTable: 'products' }, { db }),
      listLocalConflicts({ storeId }, { db })
    ]);
    db.close();
    return {
      stale,
      entity: entities.find(row => row.entityId === productId),
      conflicts: conflicts.filter(row => row.entityId === productId)
    };
  }, { storeId, deviceId, userId, productId });

  assert.equal(result.stale.ignored, 1);
  assert.equal(result.stale.conflicts, 0);
  assert.equal(result.entity.remoteConflict.remotePayload.name, 'Remote newer');
  assert.equal(result.entity.remoteConflict.globalRevision, 9);
  assert.equal(result.conflicts.length, 1);
});
