// gecko-policies collector (plans/01-research.md, R5).
// Reads browser/components/enterprisepolicies/schemas/policies-schema.json at the
// pinned Firefox tag: one record per policy with its JSON-schema type, sub-keys,
// x-category, x-compatibility (version_added / removed per product) and
// x-restart-required. Also extracts the "Preferences" policy's allow/block lists
// from Policies.sys.mjs, which decide which prefs a policy file may set.
// Output: research/emulation/gecko-policies.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';

const COLLECTOR = 'gecko-policies';
const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const TAG = process.argv[2] || pins.browsers.firefox.sourceTag;
const REPO = 'mozilla-firefox/firefox';
const SCHEMA = 'browser/components/enterprisepolicies/schemas/policies-schema.json';
const POLICIES = 'browser/components/enterprisepolicies/Policies.sys.mjs';

const schemaText = await fetchCached(COLLECTOR, TAG, raw(REPO, TAG, SCHEMA), 'policies-schema.json');
const schema = JSON.parse(schemaText);
const lines = schemaText.split(/\r?\n/);
// top-level policy keys sit at 4-space indent inside "properties"
const lineOf = new Map();
lines.forEach((l, i) => { const m = l.match(/^ {4}"([^"]+)": \{/); if (m && !lineOf.has(m[1])) lineOf.set(m[1], i + 1); });

const subKeys = (s) => (s && s.properties ? Object.keys(s.properties).sort() : undefined);
const records = Object.entries(schema.properties).map(([name, s]) => {
  const compat = s['x-compatibility'] || {};
  return {
    id: name,
    type: s.type ?? (s.enum ? 'enum' : s.oneOf || s.anyOf ? 'union' : 'unknown'),
    ...(s.enum ? { enum: s.enum } : {}),
    ...(subKeys(s) ? { keys: subKeys(s) } : {}),
    ...(s.items && subKeys(s.items) ? { itemKeys: subKeys(s.items) } : {}),
    category: s['x-category'] ?? null,
    restartRequired: s['x-restart-required'] ?? null,
    compatibility: compat,
    since: compat.firefox?.version_added ?? null,
    ...(compat.firefox?.version_removed ? { removedIn: compat.firefox.version_removed } : {}),
    ...(s.deprecated ? { deprecated: true } : {}),
    description: s.description ?? null,
    sources: [{ kind: 'source', repo: 'mozilla-firefox/firefox', path: SCHEMA, revision: TAG, ...(lineOf.has(name) ? { lines: String(lineOf.get(name)) } : {}), checked: CHECKED }],
    review: 'draft',
  };
}).sort((a, b) => a.id.localeCompare(b.id));

// Preferences policy allow/block lists
const pol = await fetchCached(COLLECTOR, TAG, raw(REPO, TAG, POLICIES), 'Policies.sys.mjs');
const polLines = pol.split(/\r?\n/);
function arrayAfter(marker) {
  const start = polLines.findIndex((l) => l.includes(marker));
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < polLines.length && !/^\s*\];/.test(polLines[i]); i++) {
    const m = polLines[i].match(/^\s*"([^"]+)",?\s*$/);
    if (m) out.push(m[1]);
  }
  return { values: out, line: start + 1 };
}
const allowed = arrayAfter('const allowedPrefixes = [');
const security = arrayAfter('const allowedSecurityPrefs = [');
const blocked = arrayAfter('const blockedPrefs = [');
const prefsPolicy = {
  allowedPrefixes: allowed?.values, allowedSecurityPrefs: security?.values, blockedPrefs: blocked?.values,
  rule: 'A pref under security.* must be listed in allowedSecurityPrefs; any other pref must start with one of allowedPrefixes; blockedPrefs are always refused.',
  sources: [{ kind: 'source', repo: 'mozilla-firefox/firefox', path: POLICIES, revision: TAG, lines: `${allowed?.line}-${(blocked?.line ?? 0) + 6}`, checked: CHECKED }],
};

await writeRecords('emulation/gecko-policies.json', {
  collector: COLLECTOR, revision: TAG, generated: CHECKED, counts: { policies: records.length },
  preferencesPolicy: prefsPolicy,
}, records);
console.log(`gecko-policies: ${records.length} policies at ${TAG}; Preferences policy allows ${allowed?.values.length} prefixes`);
