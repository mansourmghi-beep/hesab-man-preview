import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const storeId = 'a2b3c4d5-1111-4222-8333-123456789abc';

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
      : ext === '.json' ? 'application/json; charset=utf-8'
      : ext === '.html' ? 'text/html; charset=utf-8' : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    fs.createReadStream(filename).pipe(response);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    resolve({ server, origin: 'http://127.0.0.1:' + server.address().port });
  }));
}

async function setupDevice(browser, origin) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin + '/apps/shared/backup-service.js');
  await page.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    db.close();
  });
  return { context, page };
}

async function seed(page, { invoices = [], commands = [], transitions = [], reversals = [], cursor } = {}) {
  await page.evaluate(async ({ invoices, commands, transitions, reversals, cursor }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const names = ['invoices', 'sync_commands', 'check_transition_commands', 'payment_reversal_commands', 'sync_cursors'];
    const tx = db.transaction(names, 'readwrite');
    for (const row of invoices) tx.objectStore('invoices').put(row);
    for (const row of commands) tx.objectStore('sync_commands').put(row);
    for (const row of transitions) tx.objectStore('check_transition_commands').put(row);
    for (const row of reversals) tx.objectStore('payment_reversal_commands').put(row);
    if (cursor) tx.objectStore('sync_cursors').put(cursor);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('seed_aborted'));
    });
    db.close();
  }, { invoices, commands, transitions, reversals, cursor });
}

async function inspect(page) {
  return page.evaluate(async () => {
    const { openSyncDatabase, getOrCreateDeviceIdentity } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const identity = await getOrCreateDeviceIdentity({ db });
    const tx = db.transaction(['invoices', 'sync_commands', 'check_transition_commands', 'payment_reversal_commands', 'sync_cursors'], 'readonly');
    const read = name => new Promise((resolve, reject) => {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const [invoices, commands, transitions, reversals, cursors] = await Promise.all([
      read('invoices'), read('sync_commands'), read('check_transition_commands'),
      read('payment_reversal_commands'), read('sync_cursors')
    ]);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('inspect_aborted'));
    });
    db.close();
    return { deviceId: identity.deviceId, invoices, commands, transitions, reversals, cursors };
  });
}

test('two isolated browser devices restore records without importing source cursor or source-bound outbox', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const a = await setupDevice(browser, origin);
  const b = await setupDevice(browser, origin);
  t.after(async () => {
    await a.context.close();
    await b.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  const sourceBefore = await inspect(a.page);
  await seed(a.page, {
    invoices: [{ id: 'invoice-from-phone', total: 250000 }],
    transitions: [{
      commandId: 'check-transition-1', storeId, deviceId: sourceBefore.deviceId,
      actorId: 'test-user', checkId: 'check-1', newStatus: 'cleared',
      createdAt: '2026-12-17T00:00:00.000Z', status: 'sending', attempts: 1
    }],
    reversals: [{
      commandId: 'payment-reversal-1', storeId, deviceId: sourceBefore.deviceId,
      actorId: 'test-user', paymentId: 'payment-1', reason: 'test',
      createdAt: '2026-12-17T00:00:00.000Z', status: 'sending', attempts: 1
    }],
    cursor: { storeId, cursor: 15 }
  });
  await seed(b.page, {
    invoices: [{ id: 'invoice-already-on-laptop', total: 90000 }],
    cursor: { storeId, cursor: 10 }
  });

  const backupText = await a.page.evaluate(async storeId => {
    const { createLocalBackup } = await import('/apps/shared/backup-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const value = await createLocalBackup({ context: { storeId }, db });
    db.close();
    return value;
  }, storeId);

  const sourceDeviceId = JSON.parse(backupText).sourceDeviceId;
  const before = await inspect(b.page);
  const restored = await b.page.evaluate(async ({ backupText, storeId }) => {
    const { restoreLocalBackup } = await import('/apps/shared/backup-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const result = await restoreLocalBackup(backupText, { context: { storeId }, db });
    db.close();
    return result;
  }, { backupText, storeId });
  const after = await inspect(b.page);

  assert.notEqual(sourceDeviceId, before.deviceId, 'devices must retain distinct identities');
  assert.equal(after.deviceId, before.deviceId, 'restore must not import source device identity');
  assert.deepEqual(after.invoices.map(row => row.id).sort(), [
    'invoice-already-on-laptop', 'invoice-from-phone'
  ]);
  assert.equal(after.commands.length, 0, 'main sync outbox must not be copied across devices');
  assert.equal(after.transitions[0].deviceId, before.deviceId, 'idempotent check transition can replay on target');
  assert.equal(after.transitions[0].originDeviceId, sourceDeviceId);
  assert.equal(after.transitions[0].status, 'pending', 'interrupted check transition must retry idempotently');
  assert.equal(after.reversals[0].deviceId, before.deviceId, 'idempotent reversal can replay on target');
  assert.equal(after.reversals[0].originDeviceId, sourceDeviceId);
  assert.equal(after.reversals[0].status, 'pending', 'interrupted reversal must retry idempotently');
  assert.equal(after.cursors.find(row => row.storeId === storeId).cursor, 10, 'source cursor must not skip target changes');
  assert.equal(restored.added, 3);
  assert.equal(restored.cursorUpdates, 0);
  assert.equal(restored.skippedDeviceLocalState, 1);
});


test('cross-device restore blocks a pending main sync command before writing any records', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const a = await setupDevice(browser, origin);
  const b = await setupDevice(browser, origin);
  t.after(async () => {
    await a.context.close();
    await b.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  const source = await inspect(a.page);
  await seed(a.page, {
    invoices: [{ id: 'must-not-be-partially-restored', total: 100 }],
    commands: [{
      commandId: 'pending-main-sync', storeId, deviceId: source.deviceId,
      actorId: 'test-user', entityType: 'products', entityId: 'product-1',
      operation: 'insert', baseRevision: 0, createdAt: '2026-12-17T00:00:00.000Z',
      schemaVersion: 1, payload: { id: 'product-1', store_id: storeId },
      status: 'pending', attempts: 0
    }]
  });
  const backupText = await a.page.evaluate(async storeId => {
    const { createLocalBackup } = await import('/apps/shared/backup-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const value = await createLocalBackup({ context: { storeId }, db });
    db.close();
    return value;
  }, storeId);
  const result = await b.page.evaluate(async ({ backupText, storeId }) => {
    const { restoreLocalBackup } = await import('/apps/shared/backup-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    let code = null;
    try { await restoreLocalBackup(backupText, { context: { storeId }, db }); }
    catch (error) { code = error.code; }
    db.close();
    return code;
  }, { backupText, storeId });
  const after = await inspect(b.page);
  assert.equal(result, 'backup_pending_sync_commands_require_source_device');
  assert.equal(after.invoices.length, 0, 'restore must abort before any partial writes');
  assert.equal(after.commands.length, 0);
});
test('a same-key conflict aborts the complete browser restore without partial writes', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const a = await setupDevice(browser, origin);
  const b = await setupDevice(browser, origin);
  t.after(async () => {
    await a.context.close();
    await b.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  await seed(a.page, {
    invoices: [
      { id: 'conflicting-invoice', total: 100 },
      { id: 'must-not-be-partially-added', total: 200 }
    ]
  });
  await seed(b.page, { invoices: [{ id: 'conflicting-invoice', total: 999 }] });
  const backupText = await a.page.evaluate(async storeId => {
    const { createLocalBackup } = await import('/apps/shared/backup-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const value = await createLocalBackup({ context: { storeId }, db });
    db.close();
    return value;
  }, storeId);

  const errorCode = await b.page.evaluate(async ({ backupText, storeId }) => {
    const { restoreLocalBackup } = await import('/apps/shared/backup-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    let code = null;
    try {
      await restoreLocalBackup(backupText, { context: { storeId }, db });
    } catch (error) {
      code = error.code;
    }
    db.close();
    return code;
  }, { backupText, storeId });
  const after = await inspect(b.page);

  assert.equal(errorCode, 'backup_merge_conflicts');
  assert.deepEqual(after.invoices, [{ id: 'conflicting-invoice', total: 999 }]);
});



test('mobile backup screen downloads and restores a JSON file through its actual controls', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const authStub = `globalThis.HesabManAuth = {
    resumeSignedInUser: async () => ({
      storeId: '${storeId}',
      deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
      userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
      role: 'owner',
      offline: true
    })
  };
  document.dispatchEvent(new Event('hesabman:auth-ready'));`;
  async function openMobile() {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    });
    await page.route('**/apps/shared/supabase-auth-bridge.js', route =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: authStub })
    );
    await page.goto(origin + '/apps/mobile/index.html');
    await page.waitForFunction(() =>
      globalThis.HesabManCore && globalThis.HesabManContext &&
      document.getElementById('appShell') && !document.getElementById('appShell').hidden
    );
    await page.evaluate(() => showPage('backup'));
    return { context, page };
  }
  const source = await openMobile();
  const target = await openMobile();
  t.after(async () => {
    await source.context.close();
    await target.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  await source.page.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['invoices'], 'readwrite');
    tx.objectStore('invoices').put({
      id: 77, type: 'sale', total: 250000, paidAmount: 0,
      date: 1797500000000, items: [], note: 'backup-ui-test'
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('seed_aborted'));
    });
    db.close();
  });

  const pageErrors = [];
  source.page.on('pageerror', error => pageErrors.push(error.message));
  source.page.on('console', message => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  const downloadPromise = source.page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await source.page.getByRole('button', { name: 'دانلود بک‌آپ' }).click();
  const download = await downloadPromise;
  assert.ok(download, 'backup export must trigger a browser download; toast=' +
    await source.page.locator('#toast').textContent() + '; pageErrors=' + pageErrors.join(' | '));
  const downloadPath = await download.path();
  const backupText = fs.readFileSync(downloadPath, 'utf8');
  assert.equal(JSON.parse(backupText).format, 'hesab-man-offline-backup');

  const targetIdentityBefore = await target.page.evaluate(async () => {
    const { openSyncDatabase, getOrCreateDeviceIdentity } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const identity = await getOrCreateDeviceIdentity({ db });
    db.close();
    return identity.deviceId;
  });
  await target.page.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['invoices'], 'readwrite');
    tx.objectStore('invoices').put({
      id: 88, type: 'purchase', total: 90000, paidAmount: 0,
      date: 1797500000000, items: [], note: 'target-existing'
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('seed_aborted'));
    });
    db.close();
  });
  const targetErrors = [];
  target.page.on('pageerror', error => targetErrors.push(error.message));
  target.page.on('console', message => {
    if (message.type() === 'error') targetErrors.push(message.text());
  });
  target.page.once('dialog', dialog => dialog.accept());
  await target.page.locator('#backupFile').setInputFiles({
    name: 'hesab-man-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupText, 'utf8')
  });
  const restoreCompleted = await target.page.waitForFunction(() =>
    document.getElementById('backupRestorePreview')?.textContent.includes('بازیابی انجام شد'),
    { timeout: 8000 }
  ).then(() => true).catch(() => false);
  assert.ok(restoreCompleted, 'mobile restore failed: preview=' +
    await target.page.locator('#backupRestorePreview').textContent() +
    '; toast=' + await target.page.locator('#toast').textContent() +
    '; pageErrors=' + targetErrors.join(' | '));
  const result = await target.page.evaluate(async () => {
    const { openSyncDatabase, getOrCreateDeviceIdentity } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const identity = await getOrCreateDeviceIdentity({ db });
    const tx = db.transaction(['invoices'], 'readonly');
    const rows = await new Promise((resolve, reject) => {
      const request = tx.objectStore('invoices').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { deviceId: identity.deviceId, ids: rows.map(row => row.id).sort() };
  });
  assert.equal(result.deviceId, targetIdentityBefore, 'UI restore must preserve destination device identity');
  assert.deepEqual(result.ids, [77, 88], 'UI restore must merge source and destination invoice records');
});


test('mobile product editor scans and persists the barcode in the local product record', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const authStub = `globalThis.HesabManAuth = {
    resumeSignedInUser: async () => ({
      storeId: '${storeId}',
      deviceId: 'f2b3c4d5-1111-4222-8333-123456789abc',
      userId: 'a2b3c4d5-1111-4222-8333-123456789abc',
      role: 'owner',
      offline: true
    })
  };
  document.dispatchEvent(new Event('hesabman:auth-ready'));`;
  t.after(async () => {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: async () => ({}) }
    });
  });
  await page.route('**/apps/shared/supabase-auth-bridge.js', route =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: authStub })
  );
  await page.goto(origin + '/apps/mobile/index.html');
  await page.waitForFunction(() =>
    globalThis.HesabManCore && globalThis.HesabManContext &&
    document.getElementById('appShell') && !document.getElementById('appShell').hidden
  );
  await page.evaluate(() => {
    class MockHtml5Qrcode {
      constructor() {}
      async start(camera, config, onSuccess) { globalThis.__mobileBarcodeSuccess = onSuccess; }
      async stop() {}
      async clear() {}
    }
    globalThis.Html5Qrcode = MockHtml5Qrcode;
    globalThis.Html5QrcodeSupportedFormats = {
      EAN_13: 1, EAN_8: 2, UPC_A: 3, UPC_E: 4,
      CODE_128: 5, CODE_39: 6, ITF: 7, CODABAR: 8
    };
    showPage('products');
    openProductModal();
  });
  await page.waitForSelector('#p-barcode');
  await page.getByRole('button', { name: 'اسکن با دوربین' }).click();
  await page.waitForFunction(() => typeof globalThis.__mobileBarcodeSuccess === 'function');
  await page.evaluate(() => globalThis.__mobileBarcodeSuccess('6260009876543'));
  await page.waitForFunction(() => document.getElementById('p-barcode')?.value === '6260009876543');
  await page.locator('#p-name').fill('کالای آزمایشی بارکددار');
  await page.locator('#p-sale').fill('125000');
  await page.locator('#p-stock').fill('0');
  await page.locator('#p-description').fill('barcode test');
  await page.getByRole('button', { name: 'ذخیره' }).click();
  await page.waitForFunction(() =>
    document.getElementById('toast')?.textContent.includes('ذخیره شد')
  );
  const savedProducts = await page.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['products'], 'readonly');
    const rows = await new Promise((resolve, reject) => {
      const request = tx.objectStore('products').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return rows;
  });
  assert.ok(savedProducts.some(row =>
    row.name === 'کالای آزمایشی بارکددار' && row.barcode === '6260009876543'
  ), 'the scanned barcode must be stored with the product');
});
test('desktop backup screen downloads and restores a JSON file through its actual controls', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const authModule = `export async function resumeSignedInUser() {
    return {
      storeId: '${storeId}',
      deviceId: 'd2b3c4d5-1111-4222-8333-123456789abc',
      userId: 'e2b3c4d5-1111-4222-8333-123456789abc',
      role: 'owner',
      offline: true
    };
  }
  export async function signUpWithEmail() { throw new Error('not_used'); }
  export async function signInWithEmail() { throw new Error('not_used'); }
  export async function signOutCurrentDevice() { return true; }`;
  async function openDesktop() {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    });
    await page.route('**/apps/shared/supabase-auth.js', route =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: authModule })
    );
    await page.goto(origin + '/apps/desktop/index.html');
    await page.waitForFunction(() =>
      globalThis.HesabManCore &&
      document.getElementById('desktopShell') &&
      !document.getElementById('desktopShell').hidden
    );
    await page.getByRole('button', { name: 'پشتیبان‌گیری' }).click();
    await page.waitForSelector('#desktopCreateBackup');
    return { context, page };
  }
  const source = await openDesktop();
  const target = await openDesktop();
  t.after(async () => {
    await source.context.close();
    await target.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  await source.page.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['invoices'], 'readwrite');
    tx.objectStore('invoices').put({
      id: 99, type: 'sale', total: 375000, paidAmount: 0,
      date: 1797500000000, items: [], note: 'desktop-backup-ui-test'
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('seed_aborted'));
    });
    db.close();
  });

  const downloadPromise = source.page.waitForEvent('download', { timeout: 8000 });
  await source.page.getByRole('button', { name: 'ساخت فایل پشتیبان' }).click();
  const download = await downloadPromise;
  const backupText = fs.readFileSync(await download.path(), 'utf8');
  assert.equal(JSON.parse(backupText).format, 'hesab-man-offline-backup');

  const targetIdentityBefore = await target.page.evaluate(async () => {
    const { openSyncDatabase, getOrCreateDeviceIdentity } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const identity = await getOrCreateDeviceIdentity({ db });
    db.close();
    return identity.deviceId;
  });
  await target.page.evaluate(async () => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const tx = db.transaction(['invoices'], 'readwrite');
    tx.objectStore('invoices').put({
      id: 100, type: 'purchase', total: 120000, paidAmount: 0,
      date: 1797500000000, items: [], note: 'desktop-target-existing'
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('seed_aborted'));
    });
    db.close();
  });
  target.page.once('dialog', dialog => dialog.accept());
  await target.page.locator('#desktopBackupFile').setInputFiles({
    name: 'hesab-man-desktop-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupText, 'utf8')
  });
  await target.page.waitForFunction(() =>
    document.getElementById('desktopBackupStatus')?.textContent.includes('بازیابی انجام شد')
  );
  const result = await target.page.evaluate(async () => {
    const { openSyncDatabase, getOrCreateDeviceIdentity } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const identity = await getOrCreateDeviceIdentity({ db });
    const tx = db.transaction(['invoices'], 'readonly');
    const rows = await new Promise((resolve, reject) => {
      const request = tx.objectStore('invoices').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { deviceId: identity.deviceId, ids: rows.map(row => row.id).sort((a,b) => a-b) };
  });
  assert.equal(result.deviceId, targetIdentityBefore, 'desktop UI restore must preserve destination device identity');
  assert.deepEqual(result.ids, [99, 100], 'desktop UI restore must merge source and destination invoice records');
});

test('shared barcode scanner uses the rear camera, accepts a decoded barcode and releases the camera', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });
  await page.goto(origin + '/apps/mobile/index.html');
  await page.setContent('<!doctype html><html><body></body></html>');
  await page.addScriptTag({ url: origin + '/apps/shared/vendor/html5-qrcode-2.3.9.min.js' });
  const libraryAvailable = await page.evaluate(() => typeof globalThis.Html5Qrcode === 'function');
  assert.equal(libraryAvailable, true, 'the vendored camera scanner must load locally');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({}) }
    });
    class MockHtml5Qrcode {
      constructor(elementId, options) {
        this.elementId = elementId;
        this.options = options;
        globalThis.__mockScannerOptions = options;
      }
      async start(camera, config, onSuccess) {
        globalThis.__mockCamera = camera;
        globalThis.__mockScanConfig = config;
        globalThis.__mockOnBarcode = onSuccess;
      }
      async stop() { globalThis.__mockScannerStopped = true; }
      async clear() { globalThis.__mockScannerCleared = true; }
    }
    globalThis.Html5Qrcode = MockHtml5Qrcode;
    globalThis.Html5QrcodeSupportedFormats = {
      EAN_13: 1, EAN_8: 2, UPC_A: 3, UPC_E: 4,
      CODE_128: 5, CODE_39: 6, ITF: 7, CODABAR: 8
    };
  });
  await page.evaluate(async () => {
    const { scanBarcode } = await import('/apps/shared/barcode-scanner.js');
    globalThis.__scanResultPromise = scanBarcode();
  });
  await page.waitForFunction(() => typeof globalThis.__mockOnBarcode === 'function');
  const camera = await page.evaluate(() => globalThis.__mockCamera);
  const scannerOptions = await page.evaluate(() => globalThis.__mockScannerOptions);
  assert.deepEqual(camera, { facingMode: 'environment' });
  assert.deepEqual(scannerOptions.formatsToSupport, [1,2,3,4,5,6,7,8]);
  const normalized = await page.evaluate(async () => {
    const { normalizeBarcode } = await import('/apps/shared/barcode-scanner.js');
    return normalizeBarcode('۶۲۶٠٠٠ ۱۲۳۴۵۶۷');
  });
  assert.equal(normalized, '6260001234567', 'Persian and Arabic digits normalize to scanner ASCII digits');
  await page.evaluate(() => globalThis.__mockOnBarcode('6260001234567'));
  const decoded = await page.evaluate(() => globalThis.__scanResultPromise);
  assert.equal(decoded, '6260001234567');
  assert.equal(await page.evaluate(() => globalThis.__mockScannerStopped), true);
  assert.equal(await page.evaluate(() => globalThis.__mockScannerCleared), true);
  assert.equal(await page.locator('[role="dialog"][aria-label="اسکن بارکد کالا"]').count(), 0);
});
test('offline invoice receipt, check transition and payment reversal persist in real browser IndexedDB', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const device = await setupDevice(browser, origin);
  await device.page.evaluate(() => Promise.all([
    import('/apps/shared/sync-queue.js'),
    import('/apps/shared/offline-repository.js'),
    import('/apps/shared/invoice-service.js'),
    import('/apps/shared/checks-service.js'),
    import('/apps/shared/payment-reversal-service.js')
  ]));
  await device.context.setOffline(true);
  t.after(async () => {
    await device.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  const context = {
    storeId,
    deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
    userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
    role: 'owner'
  };
  const ids = {
    invoice: 'd2b3c4d5-1111-4222-8333-123456789abc',
    check: 'e2b3c4d5-1111-4222-8333-123456789abc',
    payment: 'f2b3c4d5-1111-4222-8333-123456789abc'
  };

  const result = await device.page.evaluate(async ({ context, ids }) => {
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const { applyRemoteChanges, listLocalEntities } = await import('/apps/shared/offline-repository.js');
    const { recordInvoicePayment } = await import('/apps/shared/invoice-service.js');
    const { transitionCheckStatus, listChecks } = await import('/apps/shared/checks-service.js');
    const { reverseInvoicePayment } = await import('/apps/shared/payment-reversal-service.js');
    const db = await openSyncDatabase();

    await applyRemoteChanges([
      {
        revision: 1, entity_table: 'checks', entity_id: ids.check, operation: 'insert',
        payload: { id: ids.check, store_id: context.storeId, status: 'pending', payment_id: ids.payment }
      },
      {
        revision: 2, entity_table: 'payments', entity_id: ids.payment, operation: 'insert',
        payload: { id: ids.payment, store_id: context.storeId, payment_kind: 'receipt', method: 'cash', is_cleared: true }
      }
    ], context, { db });

    const receipt = await recordInvoicePayment(context, {
      invoiceId: ids.invoice, invoiceKind: 'sale', method: 'cash',
      amount: 125000, paidAt: '2026-12-17T09:00:00.000Z'
    }, { db });
    const check = await transitionCheckStatus(context, {
      checkId: ids.check, newStatus: 'cleared'
    }, { db });
    const reversal = await reverseInvoicePayment(context, {
      paymentId: ids.payment, reason: 'آزمون آفلاین'
    }, { db });

    const [paymentCommands, checkCommands, reversalCommands, checks] = await Promise.all([
      listLocalEntities({ storeId: context.storeId, entityTable: 'payment_commands' }, { db }),
      new Promise((resolve, reject) => {
        const tx = db.transaction(['check_transition_commands'], 'readonly');
        const request = tx.objectStore('check_transition_commands').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
      new Promise((resolve, reject) => {
        const tx = db.transaction(['payment_reversal_commands'], 'readonly');
        const request = tx.objectStore('payment_reversal_commands').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
      listChecks(context, { db })
    ]);
    db.close();
    return {
      receiptStatus: receipt.status,
      checkQueued: check.queued,
      checkPendingStatus: checks.find(row => row.id === ids.check)?.pendingTransitionStatus,
      reversalQueued: reversal.queued,
      paymentCommandCount: paymentCommands.length,
      checkCommandCount: checkCommands.length,
      reversalCommandCount: reversalCommands.length,
      paymentCommandAmount: paymentCommands[0]?.payload?.amount_toman
    };
  }, { context, ids });

  assert.equal(result.receiptStatus, 'queued');
  assert.equal(result.paymentCommandCount, 1);
  assert.equal(result.paymentCommandAmount, 125000);
  assert.equal(result.checkQueued, true);
  assert.equal(result.checkPendingStatus, 'cleared');
  assert.equal(result.checkCommandCount, 1);
  assert.equal(result.reversalQueued, true);
  assert.equal(result.reversalCommandCount, 1);
});

test('offline print jobs persist in the unified local outbox and retry idempotently', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const device = await setupDevice(browser, origin);
  t.after(async () => {
    await device.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  const ids = {
    jobId: 'd2b3c4d5-1111-4222-8333-123456789abc',
    invoiceId: 'e2b3c4d5-1111-4222-8333-123456789abc',
    sourceDeviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
    targetDeviceId: 'c2b3c4d5-1111-4222-8333-123456789abc'
  };

  const result = await device.page.evaluate(async ({ ids, storeId }) => {
    const bridge = await import('/apps/shared/print-bridge-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    const input = {
      ...ids,
      storeId,
      paperWidthMm: 58,
      payload: { kind: 'sale', invoiceNumber: 'ف-۲۱', total: 250000 }
    };
    const first = await bridge.createLocalPrintJob(input, { db });
    const repeated = await bridge.createLocalPrintJob(input, { db });
    await bridge.markLocalPrintJobSending(ids.jobId, { db });
    await bridge.failLocalPrintJob(ids.jobId, 'offline', { retryable: true, db });
    const pending = await bridge.listLocalPrintJobs({ storeId, statuses: ['pending'] }, { db });
    await bridge.markLocalPrintJobSending(ids.jobId, { db });
    await bridge.acknowledgeLocalPrintJob(ids.jobId, { db });
    const empty = await bridge.listLocalPrintJobs({ storeId }, { db });
    db.close();
    return {
      firstStatus: first.status,
      repeatedJobId: repeated.jobId,
      pendingCount: pending.length,
      pendingStatus: pending[0]?.status,
      emptyCount: empty.length
    };
  }, { ids, storeId });

  assert.equal(result.firstStatus, 'pending', 'new print jobs enter the durable local outbox before invoice readiness is evaluated');
  assert.equal(result.repeatedJobId, ids.jobId);
  assert.equal(result.pendingCount, 1);
  assert.equal(result.pendingStatus, 'pending');
  assert.equal(result.emptyCount, 0);
});

test('offline print outbox waits for posted invoice and uses its canonical invoice number', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const device = await setupDevice(browser, origin);
  t.after(async () => {
    await device.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  const ids = {
    jobId: 'd2b3c4d5-1111-4222-8333-123456789abc',
    invoiceId: 'e2b3c4d5-1111-4222-8333-123456789abc',
    sourceDeviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
    targetDeviceId: 'c2b3c4d5-1111-4222-8333-123456789abc'
  };
  const result = await device.page.evaluate(async ({ ids, storeId }) => {
    const bridge = await import('/apps/shared/print-bridge-service.js');
    const { openSyncDatabase } = await import('/apps/shared/sync-queue.js');
    const db = await openSyncDatabase();
    await bridge.createLocalPrintJob({
      ...ids, storeId, paperWidthMm: 58,
      payload: { kind: 'sale', calculation: { lines: [], total: 120000 }, meta: { invoiceNumber: 'temporary' } }
    }, { db });
    let invoiceStatus = 'draft';
    let rpcCalls = 0;
    let sentPayload = null;
    const supabase = {
      from() {
        const query = {
          select() { return this; },
          eq() { return this; },
          maybeSingle: async () => ({
            data: { id: ids.invoiceId, status: invoiceStatus, internal_number: 'ف-۱۴۰۵-۰۰۲۱' },
            error: null
          })
        };
        return query;
      },
      rpc: async (_name, args) => {
        rpcCalls++;
        sentPayload = args.p_payload;
        return { data: args.p_job_id, error: null };
      }
    };
    const context = { storeId, deviceId: ids.sourceDeviceId, userId: 'c2b3c4d5-1111-4222-8333-123456789abc' };
    const first = await bridge.flushLocalPrintJobs({ supabase, context, db });
    invoiceStatus = 'posted';
    const second = await bridge.flushLocalPrintJobs({ supabase, context, db });
    const remaining = await bridge.listLocalPrintJobs({ storeId }, { db });
    db.close();
    return {
      firstStatus: first[0]?.status,
      secondStatus: second[0]?.status,
      rpcCalls,
      canonicalNumber: sentPayload?.meta?.invoiceNumber,
      remaining: remaining.length
    };
  }, { ids, storeId });

  assert.equal(result.firstStatus, 'waiting_invoice');
  assert.equal(result.secondStatus, 'queued');
  assert.equal(result.rpcCalls, 1);
  assert.equal(result.canonicalNumber, 'ف-۱۴۰۵-۰۰۲۱');
  assert.equal(result.remaining, 0);
});


test('offline canonical invoice draft can receive a local Windows print job before server posting', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const device = await setupDevice(browser, origin);
  t.after(async () => {
    await device.context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  const result = await device.page.evaluate(async storeId => {
    const { openSyncDatabase, getOrCreateDeviceIdentity } = await import('/apps/shared/sync-queue.js');
    const { createInvoiceDraft } = await import('/apps/shared/invoice-service.js');
    const { getLocalEntity } = await import('/apps/shared/offline-repository.js');
    const bridge = await import('/apps/shared/print-bridge-service.js');
    const db = await openSyncDatabase();
    const identity = await getOrCreateDeviceIdentity({ db });
    const context = {
      storeId, deviceId: identity.deviceId,
      userId: 'c2b3c4d5-1111-4222-8333-123456789abc', role: 'owner'
    };
    const productId = '123e4567-e89b-42d3-a456-426614174000';
    const calculation = {
      type: 'sale', subtotal: 120000, lineDiscountTotal: 0,
      invoiceDiscount: 0, totalDiscount: 0, total: 120000,
      lines: [{
        productId, productNameSnapshot: 'کالای آزمایشی',
        quantity: 1, unitPriceSnapshot: 120000, grossAmount: 120000,
        lineDiscount: 0, netBeforeInvoiceDiscount: 120000,
        invoiceDiscountShare: 0, finalAmount: 120000,
        costPriceSnapshot: 70000, costAmountSnapshot: 70000
      }]
    };
    const draft = await createInvoiceDraft(context, {
      invoiceKind: 'sale', calculation,
      items: [{ productName: 'کالای آزمایشی', unitName: 'عدد' }],
      issuedAt: '2026-12-17T08:00:00.000Z'
    }, { db });
    const localJob = await bridge.createLocalPrintJob({
      storeId, invoiceId: draft.invoiceId,
      sourceDeviceId: identity.deviceId,
      targetDeviceId: 'd2b3c4d5-1111-4222-8333-123456789abc',
      paperWidthMm: 58,
      payload: {
        kind: 'sale',
        calculation: { lines: [{ productNameSnapshot: 'کالای آزمایشی', quantity: 1, unitPriceSnapshot: 120000, finalAmount: 120000 }], total: 120000 },
        meta: { invoiceNumber: 'موقت' }
      }
    }, { db });
    const supabase = {
      from() {
        const query = { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({
          data: { id: draft.invoiceId, status: 'draft', internal_number: null, external_number: null },
          error: null
        }) };
        return query;
      }
    };
    const flush = await bridge.flushLocalPrintJobs({ supabase, context, db });
    const remaining = await bridge.listLocalPrintJobs({ storeId }, { db });
    const invoice = await getLocalEntity({ storeId, entityTable: 'invoices', entityId: draft.invoiceId }, { db });
    db.close();
    return {
      invoiceId: draft.invoiceId,
      invoiceStatus: invoice?.payload?.status,
      jobInvoiceId: localJob.invoiceId,
      flushStatus: flush[0]?.status,
      remainingCount: remaining.length,
      remainingStatus: remaining[0]?.status
    };
  }, storeId);

  assert.match(result.invoiceId, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(result.invoiceStatus, 'draft');
  assert.equal(result.jobInvoiceId, result.invoiceId);
  assert.equal(result.flushStatus, 'waiting_invoice');
  assert.equal(result.remainingCount, 1);
  assert.equal(result.remainingStatus, 'waiting_invoice');
});


test('desktop backup page exports and restores a JSON backup through its actual UI', async t => {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  await page.goto(origin + '/apps/shared/backup-service.js');
  await page.setContent(`
    <main class="main">
      <header class="topbar"><strong id="pageTitle">داشبورد</strong></header>
      <div id="desktopPageContent"></div>
    </main>
    <aside><button class="navitem">پشتیبان‌گیری</button></aside>
    <div id="overlay"><button class="action"></button><button class="action"></button><button class="action"></button><button class="action"></button></div>
    <span id="desktopConnectionStatus"></span>
    <button id="desktopPrintQueueButton"></button>
    <script>
      window.HesabManContext = {
        storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
        deviceId: 'b2c3d4e5-1111-4222-8333-123456789abc',
        userId: 'c2b3d4e5-1111-4222-8333-123456789abc',
        role: 'owner'
      };
      window.HesabManCore = {
        async createLocalBackup() {
          return JSON.stringify({
            format: 'hesab-man-offline-backup',
            formatVersion: 1,
            stores: { invoices: [{ id: 'desktop-backup-invoice', total: 345000 }] }
          });
        },
        async previewLocalBackup() {
          return {
            conflicts: [], additions: 1, cursorUpdates: 0, identical: 0,
            skippedDeviceMetadata: 1, skippedDeviceLocalState: 0
          };
        },
        async restoreLocalBackup() {
          window.__desktopRestoreCalled = true;
          return { added: 1, cursorUpdates: 0 };
        },
        async getSupabaseClient() { return {}; },
        async listQueuedPrintJobs() { return []; }
      };
      window.setPage = function() {};
      window.openDesktopShell = function(userContext) { window.HesabManContext = userContext; };
      window.setDesktopAuthMessage = function() {};
    </script>
    <script type="module" src="/apps/desktop/app.js"></script>
  `);
  await page.waitForFunction(() => window.setPage?.name === 'desktopSetPage' && typeof window.HesabManCore === 'object');
  await page.evaluate(() => window.setPage('پشتیبان‌گیری', document.querySelector('.navitem')));
  await page.getByRole('button', { name: 'ساخت فایل پشتیبان' }).waitFor();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'ساخت فایل پشتیبان' }).click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^hesab-man-backup-.*\.json$/);
  const downloadPath = await download.path();
  assert.ok(downloadPath);

  page.once('dialog', dialog => dialog.accept());
  await page.locator('#desktopBackupFile').setInputFiles({
    name: 'phone-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'hesab-man-offline-backup', formatVersion: 1 }))
  });
  await page.getByText('بازیابی انجام شد؛ ۱ رکورد اضافه', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => window.__desktopRestoreCalled), true);
  assert.match(await page.locator('#desktopBackupStatus').textContent(), /بازیابی انجام شد/);
});
