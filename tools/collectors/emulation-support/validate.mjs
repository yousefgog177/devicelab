// Validates every R5 output file against its schema (ajv, draft 2020-12).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { RESEARCH } from '../lib/fetch-cached.mjs';

const PAIRS = [
  ['emulation-support.json', 'emulation-support'],
  ['emulation/cdp-protocol.json', 'cdp-protocol'],
  ['emulation/cdp-protocol-versions.json', 'cdp-protocol-versions'],
  ['emulation/chromium-switches.json', 'chromium-switch'],
  ['emulation/chromium-policies.json', 'chromium-policy'],
  ['emulation/gecko-policies.json', 'gecko-policy'],
  ['emulation/bidi-support.json', 'bidi-support'],
  ['emulation/chromium-source-of-truth.json', 'chromium-source-of-truth'],
  ['emulation/resource-controls.json', 'resource-control'],
  ['emulation/policy-scoping.json', 'policy-scoping'],
  ['emulation/realm-reach.json', 'realm-reach'],
];
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const schemaDir = path.join(RESEARCH, 'schemas');
ajv.addSchema(JSON.parse(await readFile(path.join(schemaDir, 'common.schema.json'), 'utf8')));
let bad = 0;
for (const [file, name] of PAIRS) {
  const schema = JSON.parse(await readFile(path.join(schemaDir, `${name}.schema.json`), 'utf8'));
  const validate = ajv.getSchema(schema.$id) || ajv.compile(schema);
  const data = JSON.parse(await readFile(path.join(RESEARCH, file), 'utf8'));
  const ok = validate(data);
  const drafts = (data.records || []).every((r) => r.review === 'draft' && Array.isArray(r.sources) && r.sources.length);
  console.log(`${ok && drafts ? 'ok  ' : 'FAIL'} ${file} (${data.records.length} records)`);
  if (!ok) { bad++; console.log(JSON.stringify(validate.errors.slice(0, 5), null, 1)); }
  if (!drafts) bad++;
}
process.exit(bad ? 1 : 0);
