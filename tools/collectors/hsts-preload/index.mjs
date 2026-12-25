// hsts-preload: summarise the HSTS preload lists shipped in Chromium and Firefox at the pinned tags.
// The lists are large (Chromium ~10 MB, Firefox ~2.3 MB), so the output is counts, field schema,
// a SHA-256 over the sorted, normalised entry list, the public-suffix (TLD-level) entries in full,
// and the cross-browser overlap. The raw files stay in .cache/sources/hsts-preload/<tag>/.
// Usage: node tools/collectors/hsts-preload/index.mjs
// Output: research/network/hsts-preload.json
import { createHash } from 'node:crypto';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const CHROME = { tag: '159.0.8154.112', path: 'net/http/transport_security_state_static.json' };
const FIREFOX = { tag: 'FIREFOX_162_0_1_RELEASE', path: 'security/manager/ssl/nsSTSPreloadList.inc' };
const hash = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex');
const inc = (o, k) => { o[k] = (o[k] || 0) + 1; };

// ---- Chromium ----
const ctext = await fetchCached('hsts-preload', CHROME.tag, raw('chromium/chromium', CHROME.tag, CHROME.path), 'transport_security_state_static.json');
const stripped = ctext.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/,(\s*[\]}])/g, '$1');
const cj = JSON.parse(stripped);
const cEntries = cj.entries;
const fieldCounts = {}, policy = {}, mode = {};
let cSub = 0;
for (const e of cEntries) {
  for (const k of Object.keys(e)) inc(fieldCounts, k);
  inc(policy, e.policy ?? '(none)');
  inc(mode, e.mode ?? '(none)');
  if (e.include_subdomains) cSub++;
}
const cNames = cEntries.map((e) => `${e.name.toLowerCase()},${e.mode === 'force-https' ? 1 : 0},${e.include_subdomains ? 1 : 0}`).sort();
const cForce = new Map(cEntries.filter((e) => e.mode === 'force-https').map((e) => [e.name.toLowerCase(), !!e.include_subdomains]));
const lineOf = (needle) => ctext.slice(0, ctext.indexOf(needle)).split('\n').length;
const entriesLine = lineOf('"entries": [');
const publicSuffix = cEntries.filter((e) => e.policy === 'public-suffix').map((e) => e.name).sort();
const otherTopKeys = Object.keys(cj).filter((k) => k !== 'entries');

// ---- Firefox ----
const ftext = await fetchCached('hsts-preload', FIREFOX.tag, raw('mozilla-firefox/firefox', FIREFOX.tag, FIREFOX.path), 'nsSTSPreloadList.inc');
const flines = ftext.split(/\r?\n/);
const expMatch = ftext.match(/gPreloadListExpirationTime = INT64_C\((\d+)\)/);
const expiry = expMatch ? new Date(Number(BigInt(expMatch[1]) / 1000n)).toISOString() : null;
const start = flines.indexOf('%%'), end = flines.lastIndexOf('%%');
const fEntries = flines.slice(start + 1, end).map((l) => l.split(',').map((s) => s.trim())).filter((x) => x[0]).map(([name, sub]) => ({ name: name.toLowerCase(), sub: sub === '1' }));
const fSub = fEntries.filter((e) => e.sub).length;
const fNames = fEntries.map((e) => `${e.name},1,${e.sub ? 1 : 0}`).sort();
const fTlds = fEntries.filter((e) => !e.name.includes('.')).map((e) => e.name).sort();
const fSet = new Map(fEntries.map((e) => [e.name, e.sub]));

// ---- overlap (force-https hosts) ----
let both = 0, sameSub = 0;
for (const [n, sub] of cForce) if (fSet.has(n)) { both++; if (fSet.get(n) === sub) sameSub++; }

const records = [
  {
    browser: 'chromium', revision: CHROME.tag, browsers: ['chrome-159', 'edge-159 (unverified)', 'brave-1.101'],
    file: CHROME.path, entries: cEntries.length, forceHttps: mode['force-https'] || 0, includeSubdomains: cSub,
    byPolicy: policy, byMode: mode, fieldPresence: fieldCounts, otherTopLevelKeys: otherTopKeys,
    entrySchema: {
      name: 'string, DNS name', policy: 'enum: test, google, custom, bulk-legacy, bulk-18-weeks, bulk-1-year, public-suffix, public-suffix-requested',
      mode: 'optional "force-https"', include_subdomains: 'optional boolean',
    },
    sha256SortedEntries: hash(cNames), hashInput: 'sorted lines "<lowercased name>,<force-https 0|1>,<include_subdomains 0|1>" joined by \\n',
    tldLevelEntries: publicSuffix, expiry: null,
    sources: [
      { kind: 'source', repo: 'chromium/src', path: CHROME.path, revision: CHROME.tag, lines: `1-${entriesLine}`, checked: CHECKED },
    ],
    review: 'draft',
  },
  {
    browser: 'firefox', revision: FIREFOX.tag, browsers: ['firefox-162'],
    file: FIREFOX.path, entries: fEntries.length, forceHttps: fEntries.length, includeSubdomains: fSub,
    entrySchema: { line: '"<host>, <includeSubdomains 0|1>" between %% markers (gperf input)', gPreloadListExpirationTime: 'PRTime (microseconds since epoch) after which Firefox ignores the list' },
    sha256SortedEntries: hash(fNames), hashInput: 'sorted lines "<lowercased name>,1,<includeSubdomains 0|1>" joined by \\n',
    tldLevelEntries: fTlds, expiry,
    sources: [
      { kind: 'source', repo: 'mozilla-firefox/firefox', path: FIREFOX.path, revision: FIREFOX.tag, lines: `1-${start + 1}`, checked: CHECKED },
    ],
    review: 'draft',
  },
  {
    browser: 'cross-browser', revision: `${CHROME.tag} vs ${FIREFOX.tag}`, browsers: [],
    forceHttpsInBoth: both, sameIncludeSubdomainsInBoth: sameSub,
    chromiumOnly: cForce.size - both, firefoxOnly: fEntries.length - both,
    labNote: 'Lab hostnames must avoid every preloaded TLD-level entry (e.g. .dev, .app) unless the scenario tests HSTS; the lab CA then needs a cert for them.',
    sources: [
      { kind: 'source', repo: 'chromium/src', path: CHROME.path, revision: CHROME.tag, checked: CHECKED },
      { kind: 'source', repo: 'mozilla-firefox/firefox', path: FIREFOX.path, revision: FIREFOX.tag, checked: CHECKED },
    ],
    review: 'draft',
  },
];
const out = await writeRecords('network/hsts-preload.json', { collector: 'hsts-preload', revision: `${CHROME.tag},${FIREFOX.tag}`, generated: CHECKED }, records);
console.log('wrote', out, { chrome: cEntries.length, firefox: fEntries.length, both, expiry, policy, fields: fieldCounts, tlds: publicSuffix.length, otherTopKeys });
