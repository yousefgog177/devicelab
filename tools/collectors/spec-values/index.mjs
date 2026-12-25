// spec-values collector (track R1, plans/01-research.md).
//
// Walks the Web IDL of every API in the profile surface (surface.json) and lists every attribute,
// operation, constant and dictionary member with its type and extended attributes, its exposure
// (global scopes, with mixins and partials resolved), [SecureContext], [SameObject], the spec it is
// defined in and the spec anchor of its definition. Media features come from @webref/css.
//
// Inputs (no network during parsing):
//   - @webref/idl and @webref/css from tools/collectors/node_modules (versions recorded in output)
//   - gpuweb/gpuweb spec/index.bs at a pinned commit (the WebGPU limits table)
//   - w3c/webref ed/index.json and ed/dfns/<spec>.json + ed/ids/<spec>.json at the commit tagged
//     @webref/idl@<version>, downloaded once to .cache/sources/spec-values/<commit>/
// Output: research/specs/_generated/spec-values.json (collector header + records, stable order).
//
// Run order for track R1: spec-values -> wpt-map -> spec-values/build.mjs
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { parseAll } = require('@webref/idl');
const css = require('@webref/css/css.json');
const idlPkg = require('@webref/idl/package.json');
const cssPkg = require('@webref/css/package.json');

// The webref commit tagged @webref/idl@3.88.3 (GitHub API refs/tags, read 2026-12-20).
export const WEBREF_TAG = `@webref/idl@${idlPkg.version}`;
export const WEBREF_COMMIT = { '3.88.3': 'd6710620eff8d1e783500c0592c596caefe93d44' }[idlPkg.version];
if (!WEBREF_COMMIT) throw new Error(`no pinned webref commit for @webref/idl ${idlPkg.version}; add it to WEBREF_COMMIT`);
const GENERATED = '2026-12-20';

const webref = (p) => fetchCached('spec-values', WEBREF_COMMIT, raw('w3c/webref', WEBREF_COMMIT, p), p.replace(/\//g, '__'));

// ---------- IDL helpers ----------
function typeString(t) {
  if (!t) return 'undefined';
  if (typeof t === 'string') return t;
  let s;
  if (t.union) s = `(${t.idlType.map(typeString).join(' or ')})`;
  else if (t.generic) s = `${t.generic}<${t.idlType.map(typeString).join(', ')}>`;
  else if (Array.isArray(t.idlType)) s = t.idlType.map(typeString).join(', ');
  else s = typeString(t.idlType);
  const ext = (t.extAttrs || []).map(extAttrString);
  if (ext.length) s = `[${ext.join(', ')}] ${s}`;
  return s + (t.nullable ? '?' : '');
}
function rhsValue(rhs) {
  if (!rhs) return undefined;
  if (Array.isArray(rhs.value)) return rhs.value.map((v) => v.value);
  return rhs.value;
}
function extAttrString(e) {
  const v = rhsValue(e.rhs);
  if (v === undefined) return e.name;
  return Array.isArray(v) ? `${e.name}=(${v.join(',')})` : `${e.name}=${v}`;
}
const ext = (node, name) => (node.extAttrs || []).find((e) => e.name === name);

const all = await parseAll();
const defs = new Map(); // name -> [{spec, def}]
const includes = new Map(); // host -> Set(mixin)
for (const [spec, ast] of Object.entries(all)) {
  for (const def of ast) {
    if (def.type === 'includes') {
      if (!includes.has(def.target)) includes.set(def.target, new Set());
      includes.get(def.target).add(def.includes);
      continue;
    }
    if (!def.name) continue;
    if (!defs.has(def.name)) defs.set(def.name, []);
    defs.get(def.name).push({ spec, def });
  }
}

// Global scopes: every interface with [Global]; its names are the [Global] identifiers.
const globals = []; // { iface, names }
for (const [name, list] of defs) {
  for (const { def } of list) {
    const g = ext(def, 'Global');
    if (g && !def.partial) {
      const v = rhsValue(g.rhs);
      globals.push({ iface: name, names: Array.isArray(v) ? v : [v] });
    }
  }
}
function expandExposure(value) {
  const names = Array.isArray(value) ? value : [value];
  const out = new Set();
  for (const n of names) for (const g of globals) if (n === '*' || g.names.includes(n)) out.add(g.iface);
  return out;
}
const ALL_GLOBALS = new Set(globals.map((g) => g.iface));
const exposureOf = (node) => {
  const e = ext(node, 'Exposed');
  return e ? expandExposure(rhsValue(e.rhs)) : null;
};
const intersect = (a, b) => (a && b ? new Set([...a].filter((x) => b.has(x))) : a || b);
// Compact a set of global interfaces to the Exposed identifiers webref specs use.
function compactExposure(set) {
  if (!set) return [];
  const s = new Set(set);
  const out = [];
  if (s.has('Window')) { out.push('Window'); s.delete('Window'); }
  for (const groupName of ['Worker', 'Worklet']) {
    const members = globals.filter((g) => g.names.includes(groupName)).map((g) => g.iface);
    if (members.length && members.every((w) => s.has(w))) { out.push(groupName); members.forEach((w) => s.delete(w)); }
  }
  for (const g of [...s].sort()) {
    const entry = globals.find((x) => x.iface === g);
    out.push(entry.names[entry.names.length - 1]);
  }
  return out;
}

// The non-partial interface's own exposure and [SecureContext].
function hostInfo(host) {
  const list = defs.get(host) || [];
  const main = list.find((d) => !d.def.partial && ['interface', 'callback interface', 'namespace'].includes(d.def.type));
  if (!main) return null;
  return { spec: main.spec, exposure: exposureOf(main.def) || new Set(ALL_GLOBALS), secure: !!ext(main.def, 'SecureContext'), def: main.def };
}

// Every container that can hold members of `host`: its definitions (incl. partials) and included mixins.
function containers(host) {
  const out = [];
  for (const d of defs.get(host) || []) out.push({ ...d, via: host });
  for (const mixin of includes.get(host) || []) for (const d of defs.get(mixin) || []) out.push({ ...d, via: mixin });
  return out;
}

function describeMember(m) {
  const extAttrs = (m.extAttrs || []).map(extAttrString).sort();
  const base = { member: m.name, extAttrs };
  if (m.type === 'attribute') {
    return { ...base, kind: 'idl-attribute', idlType: typeString(m.idlType), readonly: !!m.readonly, static: m.special === 'static', nullable: !!m.idlType.nullable };
  }
  if (m.type === 'operation') {
    return { ...base, kind: 'idl-operation', idlType: typeString(m.idlType), static: m.special === 'static',
      signature: `${m.name}(${m.arguments.map((a) => `${a.optional ? 'optional ' : ''}${typeString(a.idlType)}${a.variadic ? '...' : ''} ${a.name}`).join(', ')})` };
  }
  if (m.type === 'const') {
    return { ...base, kind: 'idl-const', idlType: typeString(m.idlType), constValue: m.value && m.value.value };
  }
  if (m.type === 'field') {
    return { ...base, kind: 'idl-dict-member', idlType: typeString(m.idlType), required: !!m.required, default: m.default ? (m.default.value ?? m.default.type) : undefined };
  }
  return null;
}

// Resolve one member on a set of host interfaces.
function resolveOnHosts(hosts, member) {
  const found = [];
  for (const host of hosts) {
    const hi = hostInfo(host);
    if (!hi) continue;
    for (const c of containers(host)) {
      for (const m of c.def.members || []) {
        if (m.name !== member) continue;
        let exposure = hi.exposure;
        if (c.def !== hi.def) exposure = intersect(exposure, exposureOf(c.def));
        exposure = intersect(exposure, exposureOf(m));
        const secure = hi.secure || !!ext(c.def, 'SecureContext') || !!ext(m, 'SecureContext');
        found.push({ host, container: c.def.name, containerType: c.def.type, partial: !!c.def.partial, spec: c.spec, m, exposure, secure });
      }
    }
  }
  return found;
}

// ---------- spec metadata and anchors ----------
const index = JSON.parse(await webref('ed/index.json'));
const specByShort = new Map(index.results.map((s) => [s.shortname, s]));
// IDL files are named by series shortname (cssom-view.idl); map to the series' current specification.
for (const s of index.results) {
  const series = s.series && s.series.shortname;
  if (series && !specByShort.has(series) && s.series.currentSpecification === s.shortname) specByShort.set(series, s);
}
const dfnCache = new Map();
async function dfnsFor(shortname) {
  if (dfnCache.has(shortname)) return dfnCache.get(shortname);
  const s = specByShort.get(shortname);
  let list = [];
  if (s && s.dfns) list = JSON.parse(await webref(`ed/${s.dfns}`)).dfns;
  dfnCache.set(shortname, list);
  return list;
}
function specMeta(shortname) {
  const s = specByShort.get(shortname);
  if (!s) return { shortname, url: null };
  return {
    shortname: s.shortname,
    title: s.title,
    url: (s.nightly && s.nightly.url) || s.url,
    status: (s.release && s.release.status) || (s.nightly && s.nightly.status) || null,
    trUrl: s.release ? s.release.url : undefined,
    organization: s.organization,
    standing: s.standing,
    specRevision: s.revision || undefined,
    crawled: s.date || undefined,
    testRepository: s.tests ? s.tests.repository : undefined,
    testPaths: s.tests ? s.tests.testPaths : undefined,
  };
}
async function anchorFor(shortname, container, member, kind, hosts) {
  const list = await dfnsFor(shortname);
  const types = { 'idl-attribute': ['attribute'], 'idl-operation': ['method'], 'idl-const': ['const'], 'idl-dict-member': ['dict-member'] }[kind] || [];
  const fors = [container, ...hosts];
  const hit = list.find((d) => types.includes(d.type) && d.for.some((f) => fors.includes(f)) &&
    d.linkingText.some((t) => t === member || t.startsWith(`${member}(`) || t.endsWith(`.${member}`) || t.includes(`.${member}(`)));
  return hit ? hit.href : null;
}

// ---------- walk the surface ----------
const surface = JSON.parse(await readFile(path.join(here, 'surface.json'), 'utf8'));
const records = [];
const problems = [];
const apiName = (iface, m) => `${iface}.${m.name}${m.type === 'operation' ? '()' : ''}`;

async function emit({ id, group, hosts, container, found, via }) {
  const first = found[0];
  const d = describeMember(first.m);
  if (!d) return;
  const exposure = found.reduce((acc, f) => (f.exposure ? new Set([...acc, ...f.exposure]) : acc), new Set());
  const secureContext = found.every((f) => f.secure);
  const anchor = await anchorFor(first.spec, first.container, first.m.name, d.kind, hosts);
  const overloads = found.filter((f) => f.host === first.host).length;
  records.push({
    id, group,
    ...d,
    interface: first.host,
    definedOn: first.container + (first.partial ? ' (partial)' : '') + (first.containerType === 'interface mixin' ? ' (mixin)' : ''),
    hosts: [...new Set(found.map((f) => f.host))].sort(),
    exposure: d.kind === 'idl-dict-member' ? [] : compactExposure(exposure),
    secureContext: d.kind === 'idl-dict-member' ? null : secureContext,
    sameObject: d.extAttrs.includes('SameObject'),
    overloads: overloads > 1 ? overloads : undefined,
    via,
    spec: { ...specMeta(first.spec), anchor },
  });
  if (!anchor) problems.push(`no dfn anchor for ${id} in ${first.spec}`);
}

for (const g of surface.groups) {
  for (const e of g.entries) {
    if (e.api) {
      const found = resolveOnHosts(e.hosts, e.member);
      if (!found.length) { problems.push(`not found in IDL: ${e.api}`); continue; }
      await emit({ id: e.api, group: g.group, hosts: e.hosts, found });
    } else if (e.interface) {
      const list = defs.get(e.interface) || [];
      if (!list.length) { problems.push(`interface not found: ${e.interface}`); continue; }
      const isDict = list.some((d) => d.def.type === 'dictionary');
      if (isDict) {
        // Dictionaries: own fields plus inherited dictionary fields are not followed (none in the surface).
        for (const { spec, def } of list) {
          for (const m of def.members) {
            if (e.members !== '*' && !e.members.includes(m.name)) continue;
            const found = [{ host: e.interface, container: e.interface, containerType: 'dictionary', partial: !!def.partial, spec, m, exposure: null, secure: false }];
            await emit({ id: `${e.interface}.${m.name}`, group: g.group, hosts: [e.interface], found, via: e.via });
          }
        }
        continue;
      }
      const hi = hostInfo(e.interface);
      if (!hi) { problems.push(`no main definition: ${e.interface}`); continue; }
      // Interface-only entry (members: []) records the interface itself.
      if (Array.isArray(e.members) && e.members.length === 0) {
        records.push({
          id: e.interface, group: g.group, kind: 'idl-interface', member: null, interface: e.interface, extAttrs: (hi.def.extAttrs || []).map(extAttrString).sort(),
          idlType: e.interface, definedOn: e.interface, hosts: [e.interface], exposure: compactExposure(hi.exposure), secureContext: hi.secure, sameObject: false,
          spec: { ...specMeta(hi.spec), anchor: ((await dfnsFor(hi.spec)).find((d) => d.type === 'interface' && d.linkingText.includes(e.interface)) || {}).href || null },
        });
        continue;
      }
      const names = new Set();
      for (const c of containers(e.interface)) for (const m of c.def.members || []) {
        if (!m.name || !['attribute', 'operation', 'const'].includes(m.type)) continue;
        if (m.type === 'attribute' && /^on/.test(m.name) && /EventHandler/.test(typeString(m.idlType))) continue;
        if (e.members === '*' || e.members.includes(m.name)) names.add(m.name);
      }
      if (Array.isArray(e.members)) for (const n of e.members) if (!names.has(n)) problems.push(`member not found: ${e.interface}.${n}`);
      for (const n of [...names].sort()) {
        const found = resolveOnHosts([e.interface], n);
        await emit({ id: apiName(e.interface, found[0].m), group: g.group, hosts: [e.interface], found, via: e.via });
      }
    } else if (e.mediaFeatures) {
      const media = css.atrules.find((a) => a.name === '@media');
      for (const name of e.mediaFeatures) {
        const d = media.descriptors.find((x) => x.name === name);
        if (!d) { problems.push(`media feature not in @webref/css ${cssPkg.version}: ${name}`); continue; }
        const shortname = (index.results.find((s) => d.href.startsWith((s.nightly && s.nightly.url) || s.url)) || {}).shortname;
        records.push({
          id: `@media (${name})`, group: g.group, kind: 'media-feature', member: name, interface: '@media', extAttrs: [],
          idlType: d.syntax, mediaFeatureType: d.type, definedOn: '@media', hosts: ['@media'], exposure: ['Window'], secureContext: false, sameObject: false,
          via: 'window.matchMedia()',
          spec: { ...specMeta(shortname), anchor: d.href },
        });
      }
    } else if (e.ecmascript) {
      const shortname = { 'ecma-402': 'ecma-402', 'ecma-262': 'ecmascript', 'intl-locale-info': 'tc39-intl-locale-info' }[e.spec];
      const meta = specMeta(shortname);
      let anchor = null;
      const s = specByShort.get(shortname);
      if (s && s.ids) {
        const ids = JSON.parse(await webref(`ed/${s.ids}`)).ids;
        anchor = ids.find((u) => u.endsWith(`#${e.anchor}`)) || null;
      } else {
        anchor = `${meta.url}#${e.anchor}`;
        problems.push(`anchor not verifiable from webref ids (no ids file): ${e.ecmascript}`);
      }
      if (!anchor) problems.push(`anchor not found in webref ids: ${e.ecmascript} #${e.anchor}`);
      records.push({
        id: e.ecmascript, group: g.group, kind: 'ecmascript', member: e.ecmascript, interface: e.ecmascript.split('.')[0], extAttrs: [],
        idlType: null, definedOn: e.ecmascript.split('.prototype')[0], hosts: [], exposure: ['*'], secureContext: false, sameObject: false,
        spec: { ...meta, anchor: anchor || `${meta.url}#${e.anchor}` },
      });
    }
  }
}

// Enum-typed values: list the enum's values (also inside Promise<>, FrozenArray<>, sequence<> and nullable).
for (const r of records) {
  if (!r.idlType || r.kind === 'media-feature') continue;
  const names = [...r.idlType.matchAll(/[A-Za-z_][\w]*/g)].map((m) => m[0]);
  for (const n of names) {
    const e = (defs.get(n) || []).find((d) => d.def.type === 'enum');
    if (e) { r.enumValues = e.def.values.map((v) => v.value); r.enumName = n; break; }
  }
}

// WebGPU limits table (Default / Compatibility Mode Default per limit), extracted from the spec's
// Bikeshed source at a pinned gpuweb commit (git ls-remote HEAD on 2026-12-20).
const GPUWEB = 'e4de6b203dafca1b18f0b5687481ba362d4cc4d8';
const gpuSrc = await fetchCached('spec-values', `gpuweb@${GPUWEB}`, raw('gpuweb/gpuweb', GPUWEB, 'spec/index.bs'), 'spec__index.bs');
const limitsTable = {};
const cellText = (c) => c.replace(/<[^>]+>/g, '').replace(/\{\{|\}\}|\[=|=\]/g, '').replace(/^limit class\//, '').replace(/\s+/g, ' ').trim();
const tableStart = gpuSrc.indexOf('<tr><td><dfn>maxTextureDimension1D</dfn>');
const tableSrc = gpuSrc.slice(tableStart, gpuSrc.indexOf('</table>', tableStart));
for (const row of tableSrc.split(/<tr><td><dfn>/).slice(0)) {
  const m = row.match(/^(?:<tr><td><dfn>)?(\w+)<\/dfn>\s*<td>([^<]*)<td>([^<]*)(<td[^>]*>[\s\S]*?)(?=<tr class=row-continuation|$)/);
  if (!m) continue;
  const cells = [...m[4].matchAll(/<td( colspan=2)?>([^<]*)/g)];
  const def = cellText(cells[0][2]);
  const compat = cells[0][1] ? def : cellText((cells[1] || cells[0])[2]);
  const num = (v) => { const x = v.replace(/[,\s]/g, '').match(/^(\d+)(\(.*\))?/); return x ? Number(x[1]) : v; };
  limitsTable[m[1]] = { type: cellText(m[2]), limitClass: cellText(m[3]), default: num(def), compatibilityDefault: num(compat), defaultText: def };
}
for (const r of records) if (r.interface === 'GPUSupportedLimits' && limitsTable[r.member]) r.webgpuLimit = limitsTable[r.member];
for (const r of records) if (r.interface === 'GPUSupportedLimits' && !limitsTable[r.member]) problems.push(`no limits-table row for ${r.id}`);

for (const r of records) {
  r.sources = [
    { kind: 'spec', url: r.spec.anchor || r.spec.url, checked: GENERATED },
    { kind: 'dataset', name: r.kind === 'media-feature' ? '@webref/css' : '@webref/idl', version: r.kind === 'media-feature' ? cssPkg.version : idlPkg.version, url: `https://github.com/w3c/webref/tree/${WEBREF_COMMIT}`, retrieved: GENERATED },
  ];
  if (r.webgpuLimit) r.sources.push({ kind: 'source', repo: 'gpuweb/gpuweb', path: 'spec/index.bs', revision: GPUWEB, checked: GENERATED });
  r.review = 'draft';
}
records.sort((a, b) => (a.group + '\u0000' + a.id).localeCompare(b.group + '\u0000' + b.id));
const strip = (o) => JSON.parse(JSON.stringify(o)); // drops undefined
const out = await writeRecords('specs/_generated/spec-values.json', {
  collector: 'spec-values',
  revision: `@webref/idl@${idlPkg.version} @webref/css@${cssPkg.version} w3c/webref@${WEBREF_COMMIT} gpuweb/gpuweb@${GPUWEB}`,
  generated: GENERATED,
  globals: globals.map((g) => ({ interface: g.iface, names: g.names })).sort((a, b) => a.interface.localeCompare(b.interface)),
  problems: problems.sort(),
}, strip(records));
console.log(`spec-values: ${records.length} records, ${problems.length} problems -> ${out}`);
for (const p of problems) console.log('  ', p);
