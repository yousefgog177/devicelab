// Validates every R1 output against its schema (research/schemas) with ajv (draft 2020-12).
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { RESEARCH } from '../lib/fetch-cached.mjs';

const require = createRequire(import.meta.url);
const Ajv2020 = require('ajv/dist/2020').default;
const addFormats = require('ajv-formats');
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const S = path.join(RESEARCH, 'schemas');
const load = async (p) => JSON.parse(await readFile(p, 'utf8'));
for (const f of ['common', 'spec-record', 'spec-index', 'processing-model', 'spec-values-generated', 'wpt-map', 'spec-value-rules-curated']) ajv.addSchema(await load(path.join(S, `${f}.schema.json`)));
const id = (n) => `https://devicelab.dev/research/schemas/${n}.schema.json`;
const specs = path.join(RESEARCH, 'specs');
const jobs = [];
for (const f of await readdir(specs)) {
  if (!f.endsWith('.json')) continue;
  const schema = f === 'index.json' ? 'spec-index' : f === 'value-rules.curated.json' ? 'spec-value-rules-curated' : 'spec-record';
  jobs.push([path.join(specs, f), schema]);
}
for (const f of await readdir(path.join(specs, 'processing-models'))) if (f.endsWith('.json')) jobs.push([path.join(specs, 'processing-models', f), 'processing-model']);
jobs.push([path.join(specs, '_generated', 'spec-values.json'), 'spec-values-generated']);
jobs.push([path.join(specs, '_generated', 'wpt-map.json'), 'wpt-map']);
let bad = 0;
for (const [file, schema] of jobs) {
  const validate = ajv.getSchema(id(schema));
  if (!validate(await load(file))) { bad++; console.log(`FAIL ${path.relative(RESEARCH, file)} (${schema}):`, JSON.stringify(validate.errors.slice(0, 5), null, 1)); }
}
console.log(`validated ${jobs.length} files, ${bad} failing`);
process.exitCode = bad ? 1 : 0;
