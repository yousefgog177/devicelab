// Validate GPU dataset outputs against their schemas:
//   node tools/collectors/gpu-dataset/validate.mjs
// - research/gpu-dataset/pilot/captures/*.json and reference/captures/*.json -> gpu-dataset-capture.schema.json
// - research/gpu-dataset/records/*.json           -> gpu-dataset-record.schema.json
// Extra checks the schema cannot express: no inferred field is labelled measured anywhere in a record whose
// recordClass is inferred, and every measured field's captureIds exist on disk.
import { readFile, readdir } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { RESEARCH } from '../lib/fetch-cached.mjs';

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const load = async (p) => JSON.parse(await readFile(p, 'utf8'));
const S = path.join(RESEARCH, 'schemas');
ajv.addSchema(await load(path.join(S, 'common.schema.json')), 'common.schema.json');
const schemas = {};
for (const n of ['gpu-dataset-capture', 'gpu-dataset-record']) { const s = await load(path.join(S, `${n}.schema.json`)); ajv.addSchema(s); schemas[n] = ajv.getSchema(s.$id); }

let bad = 0;
const check = (kind, file, doc) => {
  const ok = schemas[kind](doc);
  if (!ok) { bad++; console.log(`FAIL ${file} (${kind})`, JSON.stringify(schemas[kind].errors.slice(0, 6), null, 1)); }
  return ok;
};
const capDir = path.join(RESEARCH, 'gpu-dataset', 'pilot', 'captures');
const refCapDir = path.join(RESEARCH, 'gpu-dataset', 'reference', 'captures'); // reference captures (measured-reference records)
const capDirs = [capDir, ...(existsSync(refCapDir) ? [refCapDir] : [])];
for (const [dir, f] of capDirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => [d, f]))) {
  const doc = await load(path.join(dir, f));
  if (check('gpu-dataset-capture', f, doc)) console.log(`ok   ${f} (capture, ${doc.metadata.browser.name} ${doc.metadata.browser.version}, angle ${doc.metadata.backend.angle})`);
}
const recDir = path.join(RESEARCH, 'gpu-dataset', 'records');
for (const f of (await readdir(recDir)).filter((f) => f.endsWith('.json')).sort()) {
  const doc = await load(path.join(recDir, f));
  if (!check('gpu-dataset-record', f, doc)) continue;
  for (const r of doc.records) {
    const fields = Object.entries(r.fields);
    if (r.recordClass === 'inferred' && fields.some(([, v]) => v.provenance === 'measured')) { bad++; console.log(`FAIL ${r.id}: inferred record contains a measured field`); }
    for (const [k, v] of fields) for (const id of v.capture?.captureIds ?? []) if (!capDirs.some((d) => existsSync(path.join(d, `${id}.json`)))) { bad++; console.log(`FAIL ${r.id} ${k}: missing capture ${id}`); }
    console.log(`ok   ${f} :: ${r.id} (${r.recordClass}; measured ${r.summary.measured}, public ${r.summary.public}, inferred ${r.summary.inferred})`);
  }
}
process.exit(bad ? 1 : 0);
