import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const mobilePath = fileURLToPath(new URL('../mobile/index.html', import.meta.url));
const desktopPath = fileURLToPath(new URL('../desktop/index.html', import.meta.url));

async function read(path) {
  return readFile(path, 'utf8');
}

test('mobile and desktop shells load the same shared core bridge', async () => {
  const [mobile, desktop] = await Promise.all([read(mobilePath), read(desktopPath)]);
  const bridgeTag = '<script type="module" src="../shared/core-bridge.js"></script>';
  assert.ok(mobile.includes(bridgeTag), 'mobile shell must load shared core bridge');
  assert.ok(desktop.includes(bridgeTag), 'desktop shell must load shared core bridge');
});

test('mobile invoice save handlers call the shared invoice adapter', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /core\.prepareLegacyInvoice\(\{\s*type:\s*'sale'/);
  assert.match(mobile, /core\.prepareLegacyInvoice\(\{\s*type:\s*'purchase'/);
  assert.match(mobile, /costTotal:\s*calculation\.costTotal/);
});

test('mobile dashboard excludes unsettled sales from today total', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /i\.type === 'sale' && saleIsSettled\(i\)/);
});

test('mobile classic inline script remains syntactically valid', async () => {
  const mobile = await read(mobilePath);
  const match = /<script>([\s\S]*?)<\/script>/i.exec(mobile);
  assert.ok(match, 'classic inline script must exist');
  assert.doesNotThrow(() => new vm.Script(match[1]), 'mobile inline script must parse');
});
