// Builds the R1 output records (plans/01-research.md, track R1, "Output").
//
// Merges, for every member of the profile surface:
//   research/specs/_generated/spec-values.json  (IDL facts: type, exposure, [SecureContext], anchors)
//   research/specs/_generated/wpt-map.json      (WPT directories and files, other suites)
//   research/specs/value-rules.curated.json     (hand-curated value rules with their sources)
//   @mdn/browser-compat-data                    (BCD key and first-supported versions, cross-reference only)
// and writes research/specs/<group>.json (collector header + one record per member, in the shape of
// the plan's sample record), research/specs/<group>.md and research/specs/index.json.
// It also checks every cited spec anchor against w3c/webref ed/ids/<spec>.json at the pinned commit
// and lists anchors it cannot verify.
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { RESEARCH, fetchCached, raw, stableStringify } from '../lib/fetch-cached.mjs';

const require = createRequire(import.meta.url);
const bcd = require('@mdn/browser-compat-data');
const { parseAll } = require('@webref/idl');
const GENERATED = '2026-12-20';
const WEBREF = 'd6710620eff8d1e783500c0592c596caefe93d44';
const SPECS = path.join(RESEARCH, 'specs');
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));

const sv = await readJson(path.join(SPECS, '_generated', 'spec-values.json'));
const wpt = await readJson(path.join(SPECS, '_generated', 'wpt-map.json'));
const curated = await readJson(path.join(SPECS, 'value-rules.curated.json'));
const surface = await readJson(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), 'surface.json'));
const wptById = new Map(wpt.records.map((r) => [r.id, r]));

// ---------- IDL-derived value rules ----------
const all = await parseAll();
const typedefs = new Map();
for (const ast of Object.values(all)) for (const d of ast) if (d.type === 'typedef') typedefs.set(d.name, d.idlType);
const INT = {
  byte: [-128, 127], octet: [0, 255], short: [-32768, 32767], 'unsigned short': [0, 65535],
  long: [-2147483648, 2147483647], 'unsigned long': [0, 4294967295],
  'long long': [-9007199254740991, 9007199254740991], 'unsigned long long': [0, 9007199254740991],
};
function baseType(t) {
  let s = t.replace(/^\[[^\]]*\]\s*/, '');
  const nullable = s.endsWith('?');
  if (nullable) s = s.slice(0, -1);
  for (let i = 0; i < 5 && typedefs.has(s); i++) {
    const td = typedefs.get(s);
    s = typeof td.idlType === 'string' ? td.idlType : s;
    if (td.nullable) break;
  }
  return { s, nullable };
}
function idlRules(r) {
  if (r.kind === 'media-feature') {
    const rules = { type: r.mediaFeatureType, syntax: r.idlType };
    if (r.mediaFeatureType === 'discrete' && /^[a-z0-9-]+( \| [a-z0-9-]+)*$/.test(r.idlType)) rules.enum = r.idlType.split(' | ');
    return { ...rules, status: 'spec-rule' };
  }
  if (!r.idlType) return { status: 'unverified', note: 'not an IDL member; see curated rules' };
  const { s, nullable } = baseType(r.idlType);
  const out = {};
  if (nullable) out.nullable = true;
  const promise = s.match(/^Promise<(.+)>$/);
  const inner = promise ? baseType(promise[1]).s : s;
  if (promise) out.promise = true;
  if (r.enumValues) Object.assign(out, { type: 'enum', enum: r.enumValues, enumName: r.enumName });
  else if (INT[inner]) Object.assign(out, { type: 'integer', range: { min: INT[inner][0], max: INT[inner][1] } });
  else if (/^(unrestricted )?(float|double)$/.test(inner)) Object.assign(out, { type: 'number', finite: !inner.startsWith('unrestricted') });
  else if (inner === 'boolean') out.type = 'boolean';
  else if (/^(DOMString|USVString|ByteString)$/.test(inner)) out.type = 'string';
  else if (/^(FrozenArray|sequence|ObservableArray)<(.+)>$/.test(inner)) Object.assign(out, { type: 'array', items: inner.replace(/^\w+<(.+)>$/, '$1') });
  else if (inner === 'undefined') out.type = 'undefined';
  else if (inner === 'any') out.type = 'any';
  else Object.assign(out, { type: 'object', interface: inner });
  if (r.kind === 'idl-const' && r.constValue !== undefined) out.constant = Number(r.constValue);
  out.status = r.enumValues || r.kind === 'idl-const' ? 'idl-enum' : 'idl-only';
  return out;
}

// ---------- BCD ----------
function bcdLookup(r) {
  const tries = [];
  const clean = (m) => (m || '').replace(/\(\)$/, '');
  if (r.kind === 'media-feature') tries.push(['css', 'at-rules', 'media', r.member]);
  else if (r.kind === 'ecmascript') {
    const parts = r.id.replace(/\(\)$/, '').split('.').filter((p) => p !== 'prototype');
    tries.push(['javascript', 'builtins', ...parts]);
  } else if (r.kind === 'idl-interface') tries.push(['api', r.interface]);
  else for (const h of [...new Set([r.interface, ...(r.hosts || [])])]) tries.push(['api', h, clean(r.member)]);
  for (const t of tries) {
    let node = bcd;
    for (const k of t) node = node && node[k];
    if (node && node.__compat) {
      const sup = {};
      for (const b of ['chrome', 'edge', 'firefox', 'safari']) {
        const st = [].concat(node.__compat.support[b] || [])[0];
        if (!st) continue;
        sup[b] = { versionAdded: st.version_added ?? null };
        if (st.version_removed) sup[b].versionRemoved = st.version_removed;
        if (st.flags) sup[b].flagged = true;
        if (st.notes) sup[b].notes = [].concat(st.notes);
      }
      return { key: t.join('.'), support: sup };
    }
  }
  return null;
}

// ---------- anchor verification ----------
const index = JSON.parse(await fetchCached('spec-values', WEBREF, raw('w3c/webref', WEBREF, 'ed/index.json'), 'ed__index.json'));
const idsCache = new Map();
async function verifyAnchor(url) {
  if (!/#/.test(url)) return 'no-fragment';
  const base = url.split('#')[0];
  const candidates = index.results.filter((s) => [s.nightly && s.nightly.url, s.url, s.release && s.release.url].filter(Boolean).some((u) => base.startsWith(u.replace(/\/$/, '')) || u.startsWith(base)));
  const spec = candidates.find((s) => s.series && s.series.currentSpecification === s.shortname) || candidates[0];
  if (!spec || !spec.ids) return 'no-webref-ids';
  if (!idsCache.has(spec.shortname)) idsCache.set(spec.shortname, new Set(JSON.parse(await fetchCached('spec-values', WEBREF, raw('w3c/webref', WEBREF, `ed/${spec.ids}`), `ed__${spec.ids.replace(/\//g, '__')}`)).ids));
  const ids = idsCache.get(spec.shortname);
  const frag = url.split('#')[1];
  return [...ids].some((u) => u.endsWith(`#${frag}`)) ? 'verified' : 'not-found';
}

// ---------- build ----------
const groupMeta = new Map(surface.groups.map((g) => [g.group, g]));
const byGroup = new Map();
const anchorProblems = [];
const checkedUrls = new Map();
async function check(url, where) {
  if (!checkedUrls.has(url)) checkedUrls.set(url, await verifyAnchor(url));
  const v = checkedUrls.get(url);
  if (v === 'not-found') anchorProblems.push(`${where}: ${url}`);
  return v;
}

for (const r of sv.records) {
  const w = wptById.get(r.id);
  const cur = curated.records[r.id];
  const g = groupMeta.get(r.group);
  const anchor = (cur && cur.specAnchor) || r.spec.anchor || r.spec.url;
  let valueRules = idlRules(r);
  if (r.webgpuLimit) {
    const L = r.webgpuLimit;
    valueRules = { ...valueRules, limitClass: L.limitClass, default: L.default, compatibilityDefault: L.compatibilityDefault,
      rule: L.limitClass === 'maximum' ? 'adapter value >= default (higher is better)' : 'adapter value <= default and a power of two (lower is better)', status: 'spec-rule' };
  }
  if (cur) valueRules = { ...valueRules, ...cur.valueRules, status: cur.valueRules.status || 'spec-rule' };
  const sources = [];
  sources.push({ kind: 'spec', url: anchor, ...(r.spec.specRevision ? {} : {}), checked: GENERATED });
  if (cur) for (const s of cur.sources) if (!sources.some((x) => JSON.stringify(x) === JSON.stringify(s))) sources.push(s);
  if (r.webgpuLimit) sources.push({ kind: 'source', repo: 'gpuweb/gpuweb', path: 'spec/index.bs', revision: 'e4de6b203dafca1b18f0b5687481ba362d4cc4d8', checked: GENERATED });
  sources.push({ kind: 'dataset', name: r.kind === 'media-feature' ? '@webref/css' : r.kind === 'ecmascript' ? 'w3c/webref ed/ids' : '@webref/idl', version: r.kind === 'media-feature' ? '8.8.4' : '3.88.3', url: `https://github.com/w3c/webref/tree/${WEBREF}`, retrieved: GENERATED });
  const bcdInfo = bcdLookup(r);
  if (bcdInfo) sources.push({ kind: 'dataset', name: '@mdn/browser-compat-data', version: bcd.__meta.version, url: `https://github.com/mdn/browser-compat-data (${bcdInfo.key})`, retrieved: GENERATED });
  for (const s of sources) if (s.kind === 'spec') await check(s.url, r.id);

  const wptDirs = w ? w.wptDirs : [];
  const record = {
    api: r.id,
    kind: r.kind,
    group: r.group,
    interface: r.interface,
    member: r.member,
    definedOn: r.definedOn,
    hosts: r.hosts,
    via: r.via,
    spec: { url: r.spec.url, shortname: r.spec.shortname, title: r.spec.title, status: r.spec.status, anchor, anchorVerified: checkedUrls.get(anchor), trUrl: r.spec.trUrl, specRevision: r.spec.specRevision, crawled: r.spec.crawled },
    type: r.idlType,
    signature: r.signature,
    readonly: r.readonly,
    static: r.static || undefined,
    extAttrs: r.extAttrs,
    exposure: r.exposure,
    secureContext: r.secureContext,
    sameObject: r.sameObject,
    overloads: r.overloads,
    profileFields: g.profileFields,
    valueRules,
    wpt: wptDirs,
    wptFiles: w ? w.files : [],
    wptNone: wptDirs.length || (w && w.files.length) ? undefined : { reason: w && w.otherSuites.some((o) => o.exists) ? 'tested outside WPT (see otherTests)' : 'no WPT directory found for this spec at the pinned WPT commit' },
    otherTests: w && w.otherSuites.length ? w.otherSuites : undefined,
    bcd: bcdInfo || undefined,
    sources,
    review: 'draft',
  };
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group).push(JSON.parse(JSON.stringify(record)));
}
for (const [gname, gm] of Object.entries(curated.groups)) for (const s of gm.sources) if (s.kind === 'spec') await check(s.url, `group ${gname}`);
for (const [id, c] of Object.entries(curated.records)) if (!sv.records.some((r) => r.id === id)) anchorProblems.push(`curated record has no surface member: ${id}`);

// ---------- write ----------
const short = (v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 157)}...` : s;
};
const ruleSummary = (vr) => {
  const keys = Object.keys(vr).filter((k) => !['status', 'type', 'nullable', 'finite'].includes(k));
  const parts = keys.slice(0, 4).map((k) => `${k}: ${short(vr[k])}`);
  return `${vr.type || ''}${vr.nullable ? '?' : ''}${parts.length ? '; ' + parts.join('; ') : ''} [${vr.status}]`.replace(/\|/g, '\\|');
};
const indexRecords = [];
for (const [gname, records] of [...byGroup].sort((a, b) => a[0].localeCompare(b[0]))) {
  const gm = groupMeta.get(gname);
  const cg = curated.groups[gname];
  records.sort((a, b) => a.api.localeCompare(b.api));
  await writeFile(path.join(SPECS, `${gname}.json`), stableStringify({
    collector: 'spec-values/build',
    revision: `${sv.revision}; ${wpt.revision}; @mdn/browser-compat-data@${bcd.__meta.version}`,
    generated: GENERATED,
    group: gname,
    title: gm.title,
    profileFields: gm.profileFields,
    summary: cg ? cg.summary : undefined,
    records,
  }));
  const lines = [`# ${gm.title}`, '',
    `Track R1 record group \`${gname}\` (review: draft). Machine-readable records: [\`${gname}.json\`](${gname}.json). Profile fields: ${gm.profileFields.map((f) => `\`${f}\``).join(', ')}.`, ''];
  if (cg) {
    lines.push('## Summary', '', cg.summary, '', 'Sources:', ...cg.sources.map((s) => `- ${s.kind}: ${s.url || `${s.repo}/${s.path}@${s.revision}${s.lines ? ` lines ${s.lines}` : ''}`}${s.section ? ` (section ${s.section})` : ''}`), '');
  } else {
    lines.push('## Summary', '', 'IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).', '');
  }
  lines.push('## Members', '', '| API | Type | Exposure | Secure | Value rules | WPT |', '|---|---|---|---|---|---|');
  for (const r of records) {
    const wptCell = r.wpt.length ? r.wpt.slice(0, 3).map((d) => `\`${d}\``).join(' ') + (r.wpt.length > 3 ? ` +${r.wpt.length - 3}` : '') : (r.otherTests ? `other: ${r.otherTests.filter((o) => o.exists).slice(0, 2).map((o) => `\`${o.repo}:${o.path}\``).join(' ')}` : 'none');
    lines.push(`| [\`${r.api}\`](${r.spec.anchor}) | \`${(r.type || '').replace(/\|/g, '\\|')}\` | ${r.exposure.join(', ') || (r.kind === 'idl-dict-member' ? `via ${r.via}` : '')} | ${r.secureContext === null || r.secureContext === undefined ? '' : r.secureContext ? 'yes' : 'no'} | ${ruleSummary(r.valueRules)} | ${wptCell} |`);
  }
  lines.push('');
  const files = records.flatMap((r) => r.wptFiles.filter((f) => f.match.some((m) => m !== 'idlharness')).map((f) => [r.api, f.path]));
  if (files.length) {
    lines.push('## Member-level WPT files (filename or text match)', '');
    for (const r of records) {
      const fs = r.wptFiles.filter((f) => f.match.some((m) => m !== 'idlharness'));
      if (fs.length) lines.push(`- \`${r.api}\`: ${fs.slice(0, 6).map((f) => `\`${f.path}\``).join(', ')}${fs.length > 6 ? `, +${fs.length - 6} more` : ''}`);
    }
    lines.push('');
  }
  await writeFile(path.join(SPECS, `${gname}.md`), lines.join('\n'));
  for (const r of records) indexRecords.push({ api: r.api, group: gname, kind: r.kind, file: `research/specs/${gname}.json`, summary: `research/specs/${gname}.md`, valueRulesStatus: r.valueRules.status, wpt: r.wpt.length > 0 || r.wptFiles.length > 0, otherTests: !!(r.otherTests && r.otherTests.some((o) => o.exists)), secureContext: r.secureContext, exposure: r.exposure });
}

const models = ['event-loop', 'update-the-rendering', 'timers', 'navigation', 'fetch', 'secure-context', 'flex-layout', 'grid-layout', 'cascade'];
await writeFile(path.join(SPECS, 'index.json'), stableStringify({
  collector: 'spec-values/build',
  revision: `${sv.revision}; ${wpt.revision}`,
  generated: GENERATED,
  counts: {
    records: indexRecords.length,
    groups: byGroup.size,
    byStatus: indexRecords.reduce((a, r) => ((a[r.valueRulesStatus] = (a[r.valueRulesStatus] || 0) + 1), a), {}),
    withWpt: indexRecords.filter((r) => r.wpt).length,
    withOtherTestsOnly: indexRecords.filter((r) => !r.wpt && r.otherTests).length,
    withNoTests: indexRecords.filter((r) => !r.wpt && !r.otherTests).length,
  },
  processingModels: models.map((m) => ({ model: m, file: `research/specs/processing-models/${m}.json`, summary: `research/specs/processing-models/${m}.md` })),
  anchorProblems: anchorProblems.sort(),
  records: indexRecords.sort((a, b) => a.api.localeCompare(b.api)),
}));
console.log(`build: ${indexRecords.length} records in ${byGroup.size} groups; anchors checked ${checkedUrls.size}; problems ${anchorProblems.length}`);
for (const p of anchorProblems) console.log('  ', p);
const unver = [...checkedUrls].filter(([, v]) => v !== 'verified');
console.log('anchors not verified (no webref ids or no fragment):', unver.filter(([, v]) => v !== 'not-found').map(([u, v]) => `${v} ${u}`).join('\n  '));
