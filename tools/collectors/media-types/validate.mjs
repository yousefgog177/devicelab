// Validate R10 outputs against their schemas: node tools/collectors/media-types/validate.mjs
import { readFile, readdir } from 'node:fs/promises';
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
for (const n of ['media-answer', 'codec-matrix', 'media-source-table', 'key-system-recipe']) {
  const s = await load(path.join(S, `${n}.schema.json`));
  ajv.addSchema(s);
  schemas[n] = ajv.getSchema(s.$id);
}
const M = path.join(RESEARCH, 'media');
let bad = 0;
for (const f of (await readdir(M)).filter((f) => f.endsWith('.json')).sort()) {
  const kind = f === 'codec-matrix.json' ? 'codec-matrix' : f === 'source-tables.json' ? 'media-source-table' : f === 'key-systems.json' ? 'key-system-recipe' : 'media-answer';
  const doc = await load(path.join(M, f));
  const ok = schemas[kind](doc);
  if (!ok) { bad++; console.log(`FAIL ${f} (${kind})`, JSON.stringify(schemas[kind].errors.slice(0, 5), null, 1)); }
  else console.log(`ok   ${f} (${kind}, ${doc.records.length} records)`);
}
process.exit(bad ? 1 : 0);
