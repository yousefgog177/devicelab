// css-properties collector (R7): CSS property tables per engine at the pinned tags, plus a cross-engine diff.
// Blink: third_party/blink/renderer/core/css/css_properties.json5
// Gecko (Stylo): servo/components/style/properties/{longhands,shorthands}.toml + data.py (style-struct inheritance)
// WebKit: Source/WebCore/css/CSSProperties.json
// Usage: node tools/collectors/css-properties/index.mjs
import { readFile } from 'node:fs/promises';
import JSON5 from 'json5';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'css-properties';
const DATE = '2026-12-20';
const PINS = JSON.parse(await readFile(new URL('../../../research/pins.json', import.meta.url), 'utf8'));
const CHROME_TAG = PINS.browsers.chrome.sourceTag;
const FX_TAG = PINS.browsers.firefox.sourceTag;
const WEBKIT_TAG = 'WebKit-7625.2.8.18.3';

const P_BLINK = 'third_party/blink/renderer/core/css/css_properties.json5';
const P_GECKO_L = 'servo/components/style/properties/longhands.toml';
const P_GECKO_S = 'servo/components/style/properties/shorthands.toml';
const P_GECKO_D = 'servo/components/style/properties/data.py';
const P_WEBKIT = 'Source/WebCore/css/CSSProperties.json';

// Minimal TOML reader for the subset these files use: [section] headers, key = string/bool/number/array/inline-table.
function parseTomlSubset(text) {
  const out = {}; let cur = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/^\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[([^\]]+)\]\s*(#.*)?$/);
    if (sec) { cur = out[sec[1].replace(/^"|"$/g, '')] = {}; continue; }
    const kv = line.match(/^([\w\-]+)\s*=\s*(.*)$/);
    if (!kv || !cur) continue;
    let v = kv[2];
    // multi-line arrays / inline tables
    const opens = (s) => (s.match(/[[{]/g) ?? []).length - (s.match(/[\]}]/g) ?? []).length;
    while (opens(v.replace(/"(?:[^"\\]|\\.)*"/g, '')) > 0 && i + 1 < lines.length) v += ' ' + lines[++i].trim();
    cur[kv[1]] = tomlValue(v.replace(/\s+#[^"]*$/, '').trim());
  }
  return out;
}
function tomlValue(v) {
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith('"')) return JSON.parse(v.match(/^"(?:[^"\\]|\\.)*"/)[0]);
  if (v.startsWith("'")) return v.slice(1, v.indexOf("'", 1));
  if (v.startsWith('[')) {
    const inner = v.slice(1, v.lastIndexOf(']'));
    return [...inner.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  }
  if (v.startsWith('{')) {
    const o = {};
    for (const m of v.slice(1, v.lastIndexOf('}')).matchAll(/([\w\-]+)\s*=\s*("(?:[^"\\]|\\.)*"|true|false|[\w.\-]+)/g)) o[m[1]] = tomlValue(m[2]);
    return o;
  }
  return v;
}

// ---- Blink
const blinkText = await fetchCached(C, CHROME_TAG, raw('chromium/chromium', CHROME_TAG, P_BLINK), 'css_properties.json5');
const blinkData = JSON5.parse(blinkText).data;
const blink = {};
for (const p of blinkData) {
  if (p.is_property === false) continue;
  blink[p.name] = {
    inherited: p.inherited === true,
    longhands: p.longhands ?? null,
    aliasFor: p.alias_for ?? null,
    animation: p.alias_for ? null : p.interpolable ? 'interpolable' : 'not-interpolable',
    initial: p.default_value != null ? String(p.default_value) : null,
    initialKind: p.default_value != null ? 'c++ default_value of the ComputedStyle field' : null,
    runtimeFlag: p.runtime_flag ?? null,
    descriptor: p.is_descriptor === true,
  };
}

// ---- Gecko
const lh = parseTomlSubset(await fetchCached(C, FX_TAG, raw('mozilla-firefox/firefox', FX_TAG, P_GECKO_L), 'longhands.toml'));
const sh = parseTomlSubset(await fetchCached(C, FX_TAG, raw('mozilla-firefox/firefox', FX_TAG, P_GECKO_S), 'shorthands.toml'));
const dataPy = await fetchCached(C, FX_TAG, raw('mozilla-firefox/firefox', FX_TAG, P_GECKO_D), 'data.py');
const structInherited = {};
for (const m of dataPy.matchAll(/StyleStruct\("(\w+)",\s*inherited=(True|False)/g)) structInherited[m[1].toLowerCase()] = m[2] === 'True';
const gecko = {}; const servoOnly = [];
for (const [name, d] of Object.entries(lh)) {
  if (d.engine === 'servo') { servoOnly.push(name); continue; }
  const inh = structInherited[String(d.struct).replace(/_/g, '').toLowerCase()];
  gecko[name] = {
    inherited: inh ?? null, longhands: null, struct: d.struct,
    animation: d.animation_type === 'none' ? 'none' : d.animation_type === 'discrete' ? 'discrete' : 'interpolable',
    initial: d.initial ?? null, initialKind: d.initial ? 'rust expression (computed initial)' : null,
    pref: d.gecko_pref ?? null, enabledIn: d.enabled_in ?? null, aliases: [...(d.aliases ?? []), ...(d.extra_gecko_aliases ?? [])],
  };
}
for (const [name, d] of Object.entries(sh)) {
  if (d.engine === 'servo') { servoOnly.push(name); continue; }
  gecko[name] = { inherited: null, longhands: d.sub_properties ?? null, animation: null, initial: null, pref: d.gecko_pref ?? null, enabledIn: d.enabled_in ?? null, aliases: [...(d.aliases ?? []), ...(d.extra_gecko_aliases ?? [])] };
}
// aliases as entries
// Alias entries may carry a pref gate as "alias:pref.name"
for (const [name, d] of Object.entries(gecko)) for (const raw of d.aliases ?? []) { const [a, pref] = raw.split(':'); gecko[a] ??= { aliasFor: name, inherited: null, longhands: null, animation: null, initial: null, pref: pref ?? null }; }

// ---- WebKit
const wk = JSON.parse(await fetchCached(C, WEBKIT_TAG, raw('WebKit/WebKit', WEBKIT_TAG, P_WEBKIT), 'CSSProperties.json'));
const webkit = {};
const wkAnim = (s) => (s == null ? null : /^not animatable/.test(s) ? 'none' : s === 'discrete' ? 'discrete' : s === 'see prose' ? 'see-prose' : 'interpolable');
for (const [name, d] of Object.entries(wk.properties)) {
  const cgs = Array.isArray(d['codegen-properties']) ? d['codegen-properties'] : [d['codegen-properties'] ?? {}];
  const cg = Object.assign({}, ...cgs);
  if (cg['internal-only'] && !/^-/.test(name)) { /* keep, flagged */ }
  webkit[name] = {
    inherited: d.inherited === true, longhands: cg.longhands ?? null,
    animation: d.animation_type ?? wkAnim(d['animation-type']), animationRaw: d['animation-type'] ?? null,
    initial: d.initial ?? null, initialKind: d.initial ? 'css keyword/value as written in CSSProperties.json' : null,
    settingsFlag: cg['settings-flag'] ?? null, internalOnly: cg['internal-only'] === true, status: d.status ?? null,
  };
  for (const a of cg.aliases ?? []) webkit[a] ??= { aliasFor: name, inherited: null, longhands: null, animation: null, initial: null };
}

// ---- merge + diff
const names = [...new Set([...Object.keys(blink), ...Object.keys(gecko), ...Object.keys(webkit)])].sort();
const records = [];
const stats = { blink: Object.keys(blink).length, gecko: Object.keys(gecko).length, webkit: Object.keys(webkit).length, inAll: 0, inheritedMismatch: 0, longhandMismatch: 0, animationMismatch: 0, servoOnlyExcluded: servoOnly.length };
for (const name of names) {
  const e = { blink: blink[name] ?? null, gecko: gecko[name] ?? null, webkit: webkit[name] ?? null };
  const present = Object.entries(e).filter(([, v]) => v).map(([k]) => k);
  const diffs = [];
  const real = Object.entries(e).filter(([, v]) => v && !v.aliasFor);
  if (present.length === 3) stats.inAll++;
  const inh = real.filter(([, v]) => v.longhands == null && v.inherited != null);
  if (new Set(inh.map(([, v]) => v.inherited)).size > 1) { diffs.push({ field: 'inherited', values: Object.fromEntries(inh.map(([k, v]) => [k, v.inherited])) }); stats.inheritedMismatch++; }
  const lhs = real.filter(([, v]) => v.longhands);
  if (lhs.length > 1 && new Set(lhs.map(([, v]) => [...v.longhands].sort().join(' '))).size > 1) { diffs.push({ field: 'longhands', values: Object.fromEntries(lhs.map(([k, v]) => [k, v.longhands])) }); stats.longhandMismatch++; }
  // compare animation only where all present engines state it; Blink cannot distinguish discrete from none
  const an = real.filter(([, v]) => v.longhands == null && v.animation);
  const norm = (k, a) => (k === 'blink' ? (a === 'interpolable' ? 'interpolable' : 'not-interpolable') : a === 'interpolable' ? 'interpolable' : a === 'see-prose' ? 'see-prose' : 'not-interpolable');
  if (new Set(an.map(([k, v]) => norm(k, v.animation)).filter((x) => x !== 'see-prose')).size > 1) { diffs.push({ field: 'interpolable', values: Object.fromEntries(an.map(([k, v]) => [k, v.animation])) }); stats.animationMismatch++; }
  const sources = [];
  if (e.blink) sources.push({ kind: 'source', repo: 'chromium/src', path: P_BLINK, revision: CHROME_TAG, checked: DATE });
  if (e.gecko) sources.push({ kind: 'source', repo: 'mozilla-firefox/firefox', path: e.gecko.longhands ? P_GECKO_S : P_GECKO_L, revision: FX_TAG, checked: DATE });
  if (e.webkit) sources.push({ kind: 'source', repo: 'WebKit/WebKit', path: P_WEBKIT, revision: WEBKIT_TAG, checked: DATE });
  records.push({ property: name, presentIn: present, engines: e, diffs, sources, review: 'draft' });
}
await writeRecords('components/css-properties.json', {
  collector: C, revision: { blink: CHROME_TAG, gecko: FX_TAG, webkit: WEBKIT_TAG }, generated: DATE, summary: stats,
  notes: [
    'Initial values are not comparable across engines: Blink stores a C++ ComputedStyle default, Gecko a Rust computed-value expression, WebKit a CSS-like value. They are kept verbatim.',
    'Blink json5 only has an interpolable flag, so the diff compares interpolable vs not-interpolable; Gecko and WebKit distinguish discrete from none.',
    'Gecko inheritance is derived from the style struct each longhand belongs to (data.py StyleStruct inherited flag).',
    'Servo-only properties (engine = "servo") are excluded from the Gecko column and counted in summary.servoOnlyExcluded.',
    'WebKit tag mapping to a Safari release is unconfirmed (see R11/R2 notes).',
  ],
}, records);
console.log(stats);
