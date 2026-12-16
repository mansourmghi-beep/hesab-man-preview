import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../mobile/index.html', import.meta.url), 'utf8');
const inlineScripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)]
  .filter(match => !/\\bsrc\\s*=/.test(match[1]))
  .map(match => match[2])
  .filter(source => source.trim());

test('mobile inline application script parses without syntax errors', () => {
  assert.ok(inlineScripts.length > 0, 'mobile inline script must be present');
  inlineScripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source, { filename: 'mobile-inline-' + index + '.js' }));
  });
});
