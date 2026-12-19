import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../mobile/index.html', import.meta.url), 'utf8');
const startTag = html.indexOf('<script>');
const endTag = html.indexOf('</script>', startTag);
const inlineScript = startTag >= 0 && endTag > startTag
  ? html.slice(startTag + '<script>'.length, endTag)
  : '';

test('mobile inline application script parses without syntax errors', () => {
  assert.ok(inlineScript.trim(), 'mobile inline script must be present');
  assert.doesNotThrow(() => new vm.Script(inlineScript, { filename: 'mobile-inline.js' }));
});


test('backup restore local refresh cannot prune legacy-only records', () => {
  assert.ok(inlineScript.includes('async function syncProductsFromCloud({ skipNetworkSync = false, allowPrune = false } = {})'));
  assert.ok(inlineScript.includes('let syncCompleted = allowPrune;'));
  assert.ok(inlineScript.includes('async function syncOperationsFromCloud({skipNetworkSync=false,allowPrune=false}={})'));
  assert.ok(inlineScript.includes('let syncCompleted=allowPrune;'));
  assert.ok(inlineScript.includes('syncProductsFromCloud({skipNetworkSync:true})'));
  assert.ok(inlineScript.includes('syncOperationsFromCloud({skipNetworkSync:true})'));
});
