// Research status and review helper (stand-in for `devicelab research status` / `review`).
// Usage:
//   node tools/research-review/index.mjs status      per-area record counts by review state, missing citations
//   node tools/research-review/index.mjs exit-checks merge research/notes/R*-exit-checks.json into research/exit-checks.json
//   node tools/research-review/index.mjs validate    validate records against research/schemas where a record names its schema
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RESEARCH = path.join(ROOT, 'research');

async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

function collectRecords(doc) {
  if (Array.isArray(doc)) return doc.flatMap(collectRecords);
  if (doc && typeof doc === 'object') {
    if (Array.isArray(doc.records)) return doc.records.map((r) => ({ ...r, sources: r.sources ?? doc.sources, review: r.review ?? doc.review }));
    if ('review' in doc || 'sources' in doc) return [doc];
  }
  return [];
}

async function status() {
  const areas = {};
  for await (const file of walk(RESEARCH)) {
    if (!file.endsWith('.json')) continue;
    const rel = path.relative(RESEARCH, file).replaceAll('\\', '/');
    // Not records: schemas, notes, index files that point at records, and review artefacts.
    if (/^(schemas|notes|crosscheck|pending)\//.test(rel) || rel.endsWith('/index.json')) continue;
    if (['pins.json', 'release-watch.json', 'exit-checks.json'].includes(rel)) continue;
    let doc;
    try { doc = JSON.parse(await readFile(file, 'utf8')); } catch (e) { (areas['!parse-errors'] ??= []).push(rel); continue; }
    const area = rel.includes('/') ? rel.split('/')[0] : rel;
    const a = (areas[area] ??= { files: 0, records: 0, byReview: {}, byStatus: {}, missingSources: 0 });
    a.files++;
    for (const r of collectRecords(doc)) {
      a.records++;
      a.byReview[r.review ?? 'none'] = (a.byReview[r.review ?? 'none'] ?? 0) + 1;
      if (r.status) a.byStatus[r.status] = (a.byStatus[r.status] ?? 0) + 1;
      if (!Array.isArray(r.sources) || r.sources.length === 0) a.missingSources++;
    }
  }
  return areas;
}

async function exitChecks() {
  const notes = path.join(RESEARCH, 'notes');
  const all = [];
  for (const f of (await readdir(notes)).filter((f) => /^R\d+-exit-checks\.json$/.test(f)).sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)))) {
    const items = JSON.parse(await readFile(path.join(notes, f), 'utf8'));
    for (const it of items) all.push({ ...it, file: `research/notes/${f}` });
  }
  const summary = all.reduce((s, c) => ((s[c.status] = (s[c.status] ?? 0) + 1), s), {});
  const out = { generated: new Date().toISOString().slice(0, 10), summary, checks: all };
  await writeFile(path.join(RESEARCH, 'exit-checks.json'), JSON.stringify(out, null, 2) + '\n');
  return out;
}

async function validate() {
  const { default: Ajv } = await import('../collectors/node_modules/ajv/dist/2020.js');
  const { default: addFormats } = await import('../collectors/node_modules/ajv-formats/dist/index.js');
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const schemaDir = path.join(RESEARCH, 'schemas');
  const results = { schemasLoaded: 0, schemaErrors: [] };
  for (const f of await readdir(schemaDir)) {
    if (!f.endsWith('.json')) continue;
    try { ajv.addSchema(JSON.parse(await readFile(path.join(schemaDir, f), 'utf8')), f); results.schemasLoaded++; }
    catch (e) { results.schemaErrors.push(`${f}: ${e.message}`); }
  }
  return results;
}

const cmd = process.argv[2] ?? 'status';
const result = cmd === 'exit-checks' ? await exitChecks() : cmd === 'validate' ? await validate() : await status();
console.log(JSON.stringify(result, null, 2));
