import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
const root = process.argv[2];
const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const S = (n) => JSON.parse(readFileSync(`${root}/research/schemas/${n}`, 'utf8'));
ajv.addSchema(S('common.schema.json'), 'common.schema.json');
for (const n of ['a11y-role-mapping', 'protocol-surface', 'input-mechanism', 'a11y-tree-capture']) ajv.addSchema(S(`${n}.schema.json`), n);
const files = { 'playwright-role-engine': 'a11y-role-mapping', 'chromium-ax-roles': 'a11y-role-mapping', 'gecko-roles': 'a11y-role-mapping', 'aam-mappings': 'a11y-role-mapping',
  'role-comparison': 'a11y-role-mapping', 'cdp-accessibility-domain': 'protocol-surface', 'automation-input-surface': 'protocol-surface', 'input-mechanisms': 'input-mechanism', 'tree-captures': 'a11y-tree-capture' };
let bad = 0;
for (const [f, s] of Object.entries(files)) {
  const data = JSON.parse(readFileSync(`${root}/research/accessibility/${f}.json`, 'utf8'));
  const v = ajv.getSchema(s); const ok = v(data);
  console.log(f, ok ? 'valid' : 'INVALID', data.records.length);
  if (!ok) { bad++; console.log(JSON.stringify(v.errors.slice(0, 4), null, 1)); }
}
process.exit(bad);
