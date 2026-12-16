import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../mobile/index.html', import.meta.url), 'utf8');
const inlineScripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)]
  .filter(([, attributes, body]) => !/\\bsrc\\s*=/.test(attributes) && body.trim());

if (!inlineScripts.length) throw new Error('mobile_inline_script_not_found');
for (const [index, match] of inlineScripts.entries()) {
  new vm.Script(match[2], { filename: `apps/mobile/index.html:inline-script-${index + 1}` });
}
process.stdout.write(`Validated ${inlineScripts.length} mobile inline script(s).\\n`);