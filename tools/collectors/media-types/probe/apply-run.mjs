// Merge one saved codec-probe run into research/media/<browser>-<os>.json.
// Usage: node tools/collectors/media-types/probe/apply-run.mjs <run.json> <browser>-<os> <host-id>
// Sets captured = { status: 'captured', value, run, host } for each probed id; a record whose captured
// value contradicts a source-model expected value gets status 'conflict' for review.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RESEARCH, stableStringify } from '../../lib/fetch-cached.mjs';

const [runPath, target, host] = process.argv.slice(2);
if (!runPath || !target || !host) { console.error('usage: apply-run.mjs <run.json> <browser>-<os> <host-id>'); process.exit(2); }
const run = JSON.parse(await readFile(runPath, 'utf8'));
const file = path.join(RESEARCH, 'media', `${target}.json`);
const doc = JSON.parse(await readFile(file, 'utf8'));
const byConfig = new Map(run.results.map((r) => [r.id, r]));
let n = 0, conflicts = 0;
for (const rec of doc.records) {
  const r = byConfig.get(rec.config);
  if (!r) continue;
  const value = r.ok ? r.value : { error: r.error };
  rec.captured = { status: 'captured', value, run: runPath.replaceAll('\\', '/'), host };
  rec.sources = [...rec.sources.filter((s) => s.kind !== 'probe'), { kind: 'probe', run: runPath.replaceAll('\\', '/'), host }];
  const exp = rec.expected;
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const errName = !r.ok ? String(r.error).split(':')[0] : null;
  const agrees = exp.value === null ? true : (exp.value === 'MediaKeySystemAccess' && r.ok) ? true : (r.ok ? same(exp.value, value) || (typeof value === 'object' && value && same(exp.value, { supported: value.supported, smooth: value.smooth, powerEfficient: value.powerEfficient })) : exp.value === errName);
  rec.status = agrees ? 'captured' : 'conflict';
  if (!agrees) conflicts++;
  n++;
}
await writeFile(file, stableStringify(doc));
console.log(`${target}: ${n} records captured, ${conflicts} conflicts`);
