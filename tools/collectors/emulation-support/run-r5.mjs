// Runs every R5 collector in dependency order and records wall-clock time per collector
// (exit check R5.3). Usage: node emulation-support/run-r5.mjs [--out <file>]
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const STEPS = ['cdp-protocol/index.mjs', 'chromium-switches/index.mjs', 'chromium-policies/index.mjs', 'gecko-policies/index.mjs',
  'bidi-support/index.mjs', 'chromium-source-of-truth/index.mjs', 'os-controls/index.mjs', 'realm-reach/records.mjs',
  'emulation-support/index.mjs', 'emulation-support/validate.mjs'];
const results = [];
const t0 = Date.now();
for (const s of STEPS) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [path.join(root, s)], { cwd: root, encoding: 'utf8' });
  results.push({ step: s, seconds: (Date.now() - t) / 1000, exit: r.status, tail: (r.stdout || '').trim().split('\n').slice(-1)[0] });
  console.log(`${s.padEnd(36)} ${((Date.now() - t) / 1000).toFixed(1)}s exit ${r.status}`);
  if (r.status) { console.log(r.stderr); break; }
}
const total = (Date.now() - t0) / 1000;
console.log(`total ${total.toFixed(1)}s`);
const i = process.argv.indexOf('--out');
if (i > 0) await writeFile(process.argv[i + 1], JSON.stringify({ host: 'dev-win11-local', node: process.version, date: new Date().toISOString(), totalSeconds: total, steps: results }, null, 2) + '\n');
