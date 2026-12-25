// bcd-diff collector: @mdn/browser-compat-data version ranges per feature for chrome, edge, firefox, safari,
// and the set of features whose support differs among the current stable versions of those four browsers.
//
// Usage: node tools/collectors/bcd-diff/index.mjs
// Output: research/browsers/bcd-ranges.json  (every feature: compact ranges + state at current stable)
//         research/browsers/bcd-diff.json    (features whose state differs among current stables, with notes)
import { createRequire } from 'node:module';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { RESEARCH, stableStringify } from '../lib/fetch-cached.mjs';

// Stable, compact output: header pretty-printed, then one sorted-key record per line (these files hold
// thousands of records; pretty-printing them made 10-20 MB files).
async function writeCompact(relPath, header, records) {
  const out = path.join(RESEARCH, relPath);
  await mkdir(path.dirname(out), { recursive: true });
  const head = stableStringify(header).trimEnd().replace(/\n}$/, '');
  const body = records.map((r) => '    ' + stableStringify(r).replace(/\n\s*/g, ' ').trim()).join(',\n');
  await writeFile(out, `${head},\n  "records": [\n${body}\n  ]\n}\n`);
  return out;
}

const require = createRequire(import.meta.url);
const bcd = require('@mdn/browser-compat-data');
const CHECKED = '2026-12-20';
const BROWSERS = ['chrome', 'edge', 'firefox', 'safari'];
const AREAS = ['api', 'css', 'html', 'http', 'javascript', 'svg', 'webassembly', 'webdriver', 'mathml', 'manifests', 'mediatypes'];
const version = bcd.__meta.version;

// Current stable per BCD's own browser data (status "current").
const current = Object.fromEntries(BROWSERS.map((b) => {
  const cur = Object.entries(bcd.browsers[b].releases).find(([, r]) => r.status === 'current');
  return [b, { version: cur[0], released: cur[1].release_date, engine: cur[1].engine, engineVersion: cur[1].engine_version }];
}));

function cmp(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d) return d; }
  return 0;
}
const norm = (v) => (typeof v === 'string' ? v.replace(/^≤/, '') : v);

// One support statement -> compact range string "<added>-<removed>" plus qualifiers, e.g. "4-", "12-50 prefix:-webkit-",
// "no", "unknown", "preview-". "≤" is kept as BCD gives it.
function range(s) {
  const q = [];
  if (s.flags) q.push('flag');
  if (s.prefix) q.push(`prefix:${s.prefix}`);
  if (s.alternative_name) q.push(`alt:${s.alternative_name}`);
  if (s.partial_implementation) q.push('partial');
  const a = s.version_added;
  const base = a === false ? 'no' : a === null ? 'unknown' : `${a === true ? 'yes' : a}-${s.version_removed ? s.version_removed : ''}`;
  return [base, ...q].join(' ');
}

function stateAt(statements, v) {
  if (!statements) return 'unknown';
  const list = Array.isArray(statements) ? statements : [statements];
  let best = 'no';
  const rank = { no: 0, flag: 1, prefixed: 2, partial: 3, yes: 4 };
  let sawNull = false;
  for (const s of list) {
    const a = norm(s.version_added);
    if (a === null) { sawNull = true; continue; }
    if (a === false || a === 'preview') continue;
    const r = s.version_removed !== undefined && s.version_removed !== null ? norm(s.version_removed) : null;
    const addedOk = a === true || cmp(a, v) <= 0;
    const notRemoved = r === null || r === false || r === 'preview' || (r !== true && cmp(v, r) < 0);
    if (!(addedOk && notRemoved)) continue;
    let st = 'yes';
    if (s.flags) st = 'flag';
    else if (s.prefix || s.alternative_name) st = 'prefixed';
    else if (s.partial_implementation) st = 'partial';
    if (rank[st] > rank[best]) best = st;
  }
  return best === 'no' && sawNull ? 'unknown' : best;
}

const ranges = [];
const diffs = [];
function walk(node, pathParts) {
  for (const [k, child] of Object.entries(node)) {
    if (k === '__compat' || !child || typeof child !== 'object') continue;
    const p = [...pathParts, k];
    if (child.__compat) {
      const c = child.__compat;
      const support = c.support ?? {};
      const id = p.join('.');
      const r = {}; const st = {};
      for (const b of BROWSERS) {
        const s = support[b];
        r[b] = s === undefined ? null : (Array.isArray(s) ? s : [s]).map(range);
        // "mirror" entries are already resolved in the published package.
        st[b] = stateAt(s, current[b].version);
      }
      const status = c.status ?? {};
      ranges.push({ id, ranges: r, stateAtCurrent: st, ...(status.deprecated ? { deprecated: true } : {}), ...(status.standard_track === false ? { nonStandard: true } : {}), ...(status.experimental ? { experimental: true } : {}) });
      const distinct = new Set(Object.values(st));
      if (distinct.size > 1) {
        const notes = {};
        for (const b of BROWSERS) {
          const s = support[b];
          const n = (Array.isArray(s) ? s : s ? [s] : []).flatMap((x) => (x.notes ? (Array.isArray(x.notes) ? x.notes : [x.notes]) : []));
          if (n.length) notes[b] = n;
        }
        diffs.push({
          id: `bcd-${id}`,
          feature: id,
          area: p[0],
          stateAtCurrent: st,
          families: { chromium: st.chrome === st.edge ? st.chrome : `chrome:${st.chrome}/edge:${st.edge}`, gecko: st.firefox, webkit: st.safari },
          ranges: r,
          ...(Object.keys(notes).length ? { notes } : {}),
          ...(c.spec_url ? { specUrl: c.spec_url } : {}),
          ...(c.mdn_url ? { mdnUrl: c.mdn_url } : {}),
          deprecated: !!status.deprecated,
          standardTrack: status.standard_track !== false,
          sources: [{ kind: 'dataset', name: '@mdn/browser-compat-data', url: `https://github.com/mdn/browser-compat-data/blob/v${version}/${p.slice(0, -1).join('/')}`, version, retrieved: CHECKED }],
          review: 'draft',
        });
      }
    }
    walk(child, p);
  }
}
for (const a of AREAS) if (bcd[a]) walk(bcd[a], [a]);
ranges.sort((a, b) => a.id.localeCompare(b.id));
diffs.sort((a, b) => a.id.localeCompare(b.id));

const datasetSource = { kind: 'dataset', name: '@mdn/browser-compat-data', url: `https://github.com/mdn/browser-compat-data/releases/tag/v${version}`, version, retrieved: CHECKED };
// Pairwise counts: how many features each browser supports (state "yes") that another does not.
const pair = {};
for (const a of BROWSERS) for (const b of BROWSERS) if (a !== b) pair[`${a}-not-${b}`] = ranges.filter((r) => r.stateAtCurrent[a] === 'yes' && r.stateAtCurrent[b] !== 'yes').length;
const byArea = {};
for (const d of diffs) byArea[d.area] = (byArea[d.area] ?? 0) + 1;
const header = { collector: 'bcd-diff', revision: version, generated: CHECKED, currentStable: current, areas: AREAS, sources: [datasetSource] };

// Ranges: one record per feature; the dataset citation is the same for all, so it sits in the header and each
// record carries the same single citation (kept short) to satisfy the per-record sources rule.
const compactSource = [{ kind: 'dataset', name: '@mdn/browser-compat-data', version, retrieved: CHECKED }];
const out1 = await writeCompact('browsers/bcd-ranges.json', { ...header, summary: { features: ranges.length } }, ranges.map((r) => ({ ...r, sources: compactSource, review: 'draft' })));
const out2 = await writeCompact('browsers/bcd-diff.json', { ...header, summary: { features: ranges.length, differing: diffs.length, byArea, pairwiseYesNotYes: pair } }, diffs);
console.error(`wrote ${out1} (${ranges.length}) and ${out2} (${diffs.length} differing)`);
