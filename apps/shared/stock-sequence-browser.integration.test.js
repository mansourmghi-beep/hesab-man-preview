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
const actorId = 'c2b3c4d5-1111-4222-8333-123456789abc';
const productId = 'd2b3c4d5-1111-4222-8333-123456789abc';
const invoiceA = 'e2b3c4d5-1111-4222-8333-123456789abc';
const invoiceB = 'f2b3c4d5-1111-4222-8333-123456789abc';
const invoiceC = '62b3c4d5-1111-4222-8333-123456789abc';
const invoiceD = '82b3c4d5-1111-4222-8333-123456789abc';
const itemA = '12b3c4d5-1111-4222-8333-123456789abc';
const itemB = '22b3c4d5-1111-4222-8333-123456789abc';
const itemC = '72b3c4d5-1111-4222-8333-123456789abc';
const itemD = '92b3c4d5-1111-4222-8333-123456789abc';
const commandA = '32b3c4d5-1111-4222-8333-123456789abc';
const commandB = '42b3c4d5-1111-4222-8333-123456789abc';

function startStaticServer() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const filename = path.resolve(repoRoot, '.' + pathname);
    if (!filename.startsWith(repoRoot + path.sep) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
      response.writeHead(404).end('not found');
      return;
    }
    const ext = path.extname(filename);
    const type = ext === '.js' ? 'text/javascript; charset=utf-8'
      : ext === '.json' ? 'application/json' : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    fs.createReadStream(filename).pipe(response);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    resolve({ server, origin: 'http://127.0.0.1:' + server.address().port });
  }));
}

async function openDatabase(page, origin) {
  await page.goto(origin + '/apps/shared/stock-post-intent.js');
  await page.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    db.close();
  });
}

test('two tabs atomically allocate distinct stock sequences and preserve invoice predecessor order', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const pageA = await context.newPage();
  const pageB = await context.newPage();
  t.after(async () => {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  await Promise.all([openDatabase(pageA, origin), openDatabase(pageB, origin)]);
  await pageA.goto(origin + '/apps/shared/stock-post-intent.js');
  await pageB.goto(origin + '/apps/shared/stock-post-intent.js');

  await pageA.evaluate(async rows => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['local_entities'], 'readwrite');
    for (const row of rows) tx.objectStore('local_entities').add(row);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('seed_aborted'));
    });
    db.close();
  }, [
    { key: storeId + '|invoices|' + invoiceA, storeId, entityTable: 'invoices', entityId: invoiceA, deleted: false, payload: { id: invoiceA, store_id: storeId, status: 'draft', invoice_kind: 'sale' } },
    { key: storeId + '|invoices|' + invoiceB, storeId, entityTable: 'invoices', entityId: invoiceB, deleted: false, payload: { id: invoiceB, store_id: storeId, status: 'draft', invoice_kind: 'sale' } },
    { key: storeId + '|invoices|' + invoiceC, storeId, entityTable: 'invoices', entityId: invoiceC, deleted: false, payload: { id: invoiceC, store_id: storeId, status: 'draft', invoice_kind: 'sale' } },
    { key: storeId + '|invoice_items|' + itemA, storeId, entityTable: 'invoice_items', entityId: itemA, deleted: false, payload: { id: itemA, store_id: storeId, invoice_id: invoiceA, product_id: productId, quantity: 1, cost_amount_toman: 50 } },
    { key: storeId + '|invoice_items|' + itemB, storeId, entityTable: 'invoice_items', entityId: itemB, deleted: false, payload: { id: itemB, store_id: storeId, invoice_id: invoiceB, product_id: productId, quantity: 1, cost_amount_toman: 50 } },
    { key: storeId + '|invoice_items|' + itemC, storeId, entityTable: 'invoice_items', entityId: itemC, deleted: false, payload: { id: itemC, store_id: storeId, invoice_id: invoiceC, product_id: productId, quantity: 1, cost_amount_toman: 50 } },
    { key: storeId + '|stock_movements|52b3c4d5-1111-4222-8333-123456789abc', storeId, entityTable: 'stock_movements', entityId: '52b3c4d5-1111-4222-8333-123456789abc', serverRevision: 5, deleted: false, payload: { id: '52b3c4d5-1111-4222-8333-123456789abc', store_id: storeId, product_id: productId, movement_type: 'opening', quantity_delta: 10, unit_cost_toman: 50, cost_amount_toman: 500 } }
  ]);

  const invoke = (page, invoiceId, commandId) => page.evaluate(async ({ storeId, deviceId, actorId, invoiceId, commandId }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const { captureAndSaveStockPostIntent } = await import('/apps/shared/offline-repository.js');
    const db = await openSyncDatabase();
    try {
      return await captureAndSaveStockPostIntent({
        context: { storeId, deviceId, userId: actorId },
        invoiceId, commandId, createdAt: '2026-12-18T10:00:00.000Z'
      }, { db });
    } finally {
      db.close();
    }
  }, { storeId, deviceId, actorId, invoiceId, commandId });

  const results = await Promise.all([
    invoke(pageA, invoiceA, commandA),
    invoke(pageB, invoiceB, commandB)
  ]);

  assert.deepEqual(results.map(result => result.sequence).sort((a, b) => a - b), [1, 2]);
  assert.equal(new Set(results.map(result => result.command.commandId)).size, 2);
  const later = results.find(result => result.sequence === 2);
  const earlier = results.find(result => result.sequence === 1);
  assert.deepEqual(
    later.stockBasis.products[0].predecessor_invoice_ids,
    [earlier.invoiceId],
    'the second transaction must observe the first intent as its same-product predecessor'
  );

  const manualStock = await pageA.evaluate(async ({ storeId, deviceId, actorId, productId }) => {
    const { openSyncDatabase, createSyncUuid } = await import('/apps/shared/sync-queue.js');
    const { saveLocalEntity } = await import('/apps/shared/offline-repository.js');
    const db = await openSyncDatabase();
    try {
      const commandId = createSyncUuid();
      return await saveLocalEntity({
        context: { storeId, deviceId, userId: actorId, role: 'owner' },
        entityTable: 'stock_commands', entityId: commandId, commandId,
        operation: 'insert', baseRevision: 0,
        payload: {
          id: commandId, store_id: storeId, action: 'adjustment_in',
          product_id: productId, quantity: 1, unit_cost_toman: 10, notes: 'test'
        }
      }, { db });
    } finally { db.close(); }
  }, { storeId, deviceId, actorId, productId });
  assert.equal(manualStock.sequence, 3);

  const offlinePost = await pageA.evaluate(async ({ storeId, deviceId, actorId, invoiceId }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const { postInvoiceDraft } = await import('/apps/shared/invoice-service.js');
    const db = await openSyncDatabase();
    try {
      return await postInvoiceDraft({
        storeId, deviceId, userId: actorId, role: 'owner'
      }, invoiceId, { online: false, db });
    } finally { db.close(); }
  }, { storeId, deviceId, actorId, invoiceId: invoiceC });
  assert.equal(offlinePost.status, 'queued_offline');
  assert.equal(offlinePost.locallyPosted, true);

  const onlinePendingPost = await pageA.evaluate(async ({ storeId, deviceId, actorId, invoiceId }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const { postInvoiceDraft } = await import('/apps/shared/invoice-service.js');
    const db = await openSyncDatabase();
    try {
      return await postInvoiceDraft({
        storeId, deviceId, userId: actorId, role: 'owner'
      }, invoiceId, {
        online: true, db,
        syncNow: async () => { throw new Error('legacy_sync_must_not_run'); },
        supabase: { rpc: async () => { throw new Error('legacy_post_invoice_must_not_run'); } }
      });
    } finally { db.close(); }
  }, { storeId, deviceId, actorId, invoiceId: invoiceC });
  assert.equal(onlinePendingPost.status, 'awaiting_stock_reconciliation');

  await pageA.evaluate(async ({ storeId, invoiceId, itemId, productId }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['local_entities'], 'readwrite');
    tx.objectStore('local_entities').put({
      key: storeId + '|invoices|' + invoiceId, storeId,
      entityTable: 'invoices', entityId: invoiceId, deleted: false,
      payload: { id: invoiceId, store_id: storeId, status: 'draft', invoice_kind: 'sale' },
      localMetadata: { locallyPosted: true }
    });
    tx.objectStore('local_entities').put({
      key: storeId + '|invoice_items|' + itemId, storeId,
      entityTable: 'invoice_items', entityId: itemId, deleted: false,
      payload: { id: itemId, store_id: storeId, invoice_id: invoiceId, product_id: productId, quantity: 1, cost_amount_toman: 50 }
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('legacy_seed_aborted'));
    });
    db.close();
  }, { storeId, invoiceId: invoiceD, itemId: itemD, productId });

  const legacyPostError = await pageA.evaluate(async ({ storeId, deviceId, actorId, invoiceId }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const { postInvoiceDraft } = await import('/apps/shared/invoice-service.js');
    const db = await openSyncDatabase();
    try {
      await postInvoiceDraft({ storeId, deviceId, userId: actorId, role: 'owner' }, invoiceId, { online: false, db });
      return null;
    } catch (error) {
      return error.message;
    } finally { db.close(); }
  }, { storeId, deviceId, actorId, invoiceId: invoiceD });
  assert.equal(legacyPostError, 'stock_basis_invoice_already_locally_posted_without_intent');

  const finalState = await pageA.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['sync_commands', 'device_settings', 'local_entities'], 'readonly');
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('inspect_aborted'));
    });
    const read = name => new Promise((resolve, reject) => {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const [commands, settings, entities] = await Promise.all([
      read('sync_commands'), read('device_settings'), read('local_entities')
    ]);
    await done;
    db.close();
    return { commands, settings, entities };
  });
  const intents = finalState.commands.filter(row => row.entityType === 'stock_post_intents');
  assert.equal(intents.length, 3);
  assert.deepEqual(intents.map(row => row.stockSequence).sort((a, b) => a - b), [1, 2, 4]);
  const stockCommands = finalState.commands.filter(row => row.entityType === 'stock_commands');
  assert.equal(stockCommands.length, 1);
  assert.equal(stockCommands[0].stockSequence, 3);
  assert.equal(finalState.settings.find(row => row.key === 'stock-sequence:' + storeId + ':' + deviceId).value, 4);
  const localInvoices = finalState.entities.filter(row => row.entityTable === 'invoices');
  const sequencedInvoices = localInvoices.filter(row =>
    [invoiceA, invoiceB, invoiceC].includes(row.entityId)
  );
  assert.equal(sequencedInvoices.length, 3);
  assert.ok(sequencedInvoices.every(row =>
    row.localMetadata?.locallyPosted && row.localMetadata?.stockPostCommandId &&
    [1, 2, 4].includes(row.localMetadata?.stockSequence)
  ));
  const legacyInvoice = localInvoices.find(row => row.entityId === invoiceD);
  assert.equal(legacyInvoice.localMetadata?.locallyPosted, true);
  assert.equal(legacyInvoice.localMetadata?.stockPostCommandId, undefined);
  const postedC = localInvoices.find(row => row.entityId === invoiceC);
  assert.equal(postedC.localMetadata.stockSequence, 4);
  assert.deepEqual(postedC.localMetadata.stockBasis.products[0].predecessor_invoice_ids, [invoiceA, invoiceB]);
  assert.deepEqual(postedC.localMetadata.stockBasis.products[0].predecessor_stock_command_ids, [manualStock.command.commandId]);
  assert.ok(sequencedInvoices.every(row => row.localMetadata.stockBasis.products[0].base_stock_revision === 5));
  const localStock = finalState.entities.find(row => row.entityTable === 'stock_commands');
  assert.equal(localStock.localMetadata.stockSequence, 3);
  const expectedInvoicePredecessors = finalState.commands
    .filter(row => row.entityType === 'stock_post_intents' && row.stockSequence < stockCommands[0].stockSequence)
    .sort((a, b) => a.stockSequence - b.stockSequence)
    .map(row => row.payload.invoice_id);
  assert.deepEqual(localStock.localMetadata.stockBasis, {
    version: 1,
    products: [{
      product_id: productId,
      base_stock_revision: 5,
      predecessor_invoice_ids: expectedInvoicePredecessors,
      predecessor_stock_command_ids: []
    }]
  });
});
