// webkit-prefs collector: WebKit web preferences (UnifiedWebPreferences.yaml) at a Safari release tag.
// Records name, type, status, category, human-readable name, default value per frontend (WebKitLegacy, WebKit,
// WebCore) with their platform conditions, the status-implied default, and the source line.
//
// Usage: node tools/collectors/webkit-prefs/index.mjs [WebKit-<tag>]
// Output: research/browsers/webkit-prefs.json
//
// Tag choice (2026-12-20): Safari stable is 27.3 (BCD 8.1.14 browsers.safari.releases["27.3"], status "current",
// engine_version 626.1.17; Apple lists "Safari 27.3 Release Notes"). WebKit's GitHub tags map Safari engine
// versions as WebKit-7<engine_version> (e.g. Safari 18.2 = 620.1.16 = WebKit-7620.1.16), but no WebKit-7626.*
// tag was published on 2026-12-20, so the default is the newest published Safari 27.2 branch tag (625.2.8 line).
import * as yaml from 'js-yaml';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const REPO = 'WebKit/WebKit';
const TAG = process.argv[2] ?? 'WebKit-7625.2.8.18.3';
const FILE = 'Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml';

// Status meanings from the header comment of the same file (lines ~23-67).
const STATUS_DEFAULT = {
  unstable: 'off', testable: 'off (on in test infrastructure)', preview: 'off (on in Safari Technology Preview)',
  stable: 'on', mature: 'on', developer: 'off', internal: 'off', embedder: 'any (embedder-chosen)',
};

const text = await fetchCached('webkit-prefs', TAG, raw(REPO, TAG, FILE), FILE);
const doc = yaml.load(text);
const lines = text.split('\n');
const lineOf = new Map();
lines.forEach((l, i) => { const m = /^([A-Za-z][A-Za-z0-9_]*):\s*$/.exec(l); if (m) lineOf.set(m[1], i + 1); });
const endOf = (name) => {
  const start = lineOf.get(name);
  let i = start;
  while (i < lines.length && (i === start || !/^[A-Za-z]/.test(lines[i]))) i++;
  while (i > start && lines[i - 1].trim() === '') i--;
  return i;
};

// A frontend's default: either a scalar or a map of condition -> value with a `default` key.
function frontendDefault(v) {
  if (v === undefined) return null;
  if (v === null || typeof v !== 'object') return { default: v, conditional: {} };
  const { default: d, ...rest } = v;
  return { default: d ?? null, conditional: rest };
}

const records = [];
for (const name of Object.keys(doc).sort()) {
  const p = doc[name];
  if (!p || typeof p !== 'object') continue;
  const dv = p.defaultValue ?? {};
  const frontends = {};
  for (const fe of ['WebKitLegacy', 'WebKit', 'WebCore']) { const f = frontendDefault(dv[fe]); if (f) frontends[fe] = f; }
  const status = p.status ?? null;
  const wk = frontends.WebKit ?? frontends.WebCore ?? frontends.WebKitLegacy ?? null;
  const start = lineOf.get(name);
  records.push({
    name,
    type: p.type ?? null,
    status,
    statusMacro: typeof status === 'string' && /_status$/.test(status) ? true : undefined,
    statusImpliedDefault: STATUS_DEFAULT[status] ?? null,
    category: p.category ?? null,
    humanReadableName: p.humanReadableName ?? null,
    ...(p.humanReadableDescription ? { humanReadableDescription: p.humanReadableDescription } : {}),
    ...(p.condition ? { condition: p.condition } : {}),
    ...(p.webcoreBinding ? { webcoreBinding: p.webcoreBinding } : {}),
    ...(p.webcoreName ? { webcoreName: p.webcoreName } : {}),
    ...(p.defaultsOverridable ? { defaultsOverridable: true } : {}),
    ...(p.disableInLockdownMode ? { disableInLockdownMode: true } : {}),
    defaultValue: frontends,
    // Default for the WebKit (modern WebKit2, i.e. Safari) frontend when no platform condition applies.
    webkitDefault: wk ? wk.default : null,
    webkitDefaultIsConditional: wk ? Object.keys(wk.conditional).length > 0 : false,
    sources: [{ kind: 'source', repo: REPO, path: FILE, revision: TAG, ...(start ? { lines: `${start}-${endOf(name)}` } : {}), checked: CHECKED }],
    review: 'draft',
  });
}
for (const r of records) if (r.statusMacro === undefined) delete r.statusMacro;

const byStatus = {};
for (const r of records) byStatus[r.status ?? '(none)'] = (byStatus[r.status ?? '(none)'] ?? 0) + 1;
const header = {
  collector: 'webkit-prefs',
  revision: TAG,
  generated: CHECKED,
  safari: {
    stable: '27.3',
    stableEngineVersion: '626.1.17',
    tagMatch: 'unverified',
    tagNote: 'No WebKit-7626.* tag was published on GitHub on 2026-12-20 (git ls-remote --tags, raw fetch of WebKit-7626.1.17 returned 404). Collected at the newest published tag on the Safari 27.2 branch (engine 625.2.8). Re-run when the 7626.1.17 tag appears.',
    evidence: [
      { kind: 'dataset', name: '@mdn/browser-compat-data', version: '8.1.14', url: 'https://github.com/mdn/browser-compat-data/blob/v8.1.14/browsers/safari.json', retrieved: CHECKED },
      { kind: 'vendor-doc', url: 'https://developer.apple.com/documentation/safari-release-notes', retrieved: CHECKED },
    ],
  },
  summary: { prefs: records.length, byStatus },
};
const out = await writeRecords('browsers/webkit-prefs.json', header, records);
console.error(`wrote ${out}: ${records.length} prefs ${JSON.stringify(byStatus)}`);
