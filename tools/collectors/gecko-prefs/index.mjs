// gecko-prefs collector: every Firefox preference default from StaticPrefList.yaml, all.js and firefox.js at a
// pinned release tag, with its #if context and the effective default for assumed release-build configurations.
//
// Usage: node tools/collectors/gecko-prefs/index.mjs [FIREFOX_<ver>_RELEASE]
// Output: research/browsers/gecko-prefs.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';
import { preprocess, substitute } from './preprocess.mjs';

const CHECKED = '2026-12-20';
const REPO = 'mozilla-firefox/firefox';
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const TAG = process.argv[2] ?? pins.browsers.firefox.sourceTag;

const FILES = {
  static: 'modules/libpref/init/StaticPrefList.yaml',
  all: 'modules/libpref/init/all.js',
  firefox: 'browser/app/profile/firefox.js',
};

// Assumed build configurations for a Mozilla release build (Firefox desktop). These are assumptions about the
// official build flags, not read from the build system; see research/notes/R2-notes-prefs.md.
const COMMON_RELEASE = {
  RELEASE_OR_BETA: '1', MOZILLA_OFFICIAL: '1', MOZ_UPDATE_CHANNEL: 'release', MOZ_APP_NAME: 'firefox',
  MOZ_WEBRTC: '1', MOZ_DATA_REPORTING: '1', MOZ_SERVICES_SYNC: '1', MOZ_SERVICES_HEALTHREPORT: '1',
  MOZ_SANDBOX: '1', HAVE_64BIT_BUILD: '1', MOZ_WIDEVINE_EME: '1', MOZ_WEBEXT_WEBIDL_ENABLED: '1',
};
const TARGETS = {
  'release-windows-x64': { ...COMMON_RELEASE, XP_WIN: '1', _AMD64_: '1', _M_AMD64: '1', MOZ_MAINTENANCE_SERVICE: '1', MOZ_BITS_DOWNLOAD: '1', MOZ_WMF: '1', MOZ_WMF_CDM: '1', MOZ_WMF_MEDIA_ENGINE: '1' },
  'release-linux-x64': { ...COMMON_RELEASE, XP_UNIX: '1', XP_LINUX: '1', MOZ_WIDGET_GTK: '1', UNIX_BUT_NOT_MAC: '1', MOZ_PULSEAUDIO: '1', MOZ_X11: '1', MOZ_WAYLAND: '1' },
  'release-macos-arm64': { ...COMMON_RELEASE, XP_UNIX: '1', XP_MACOSX: '1', XP_DARWIN: '1', MOZ_WIDGET_COCOA: '1', MOZ_AARCH64: '1' },
};
const TARGET_NAMES = Object.keys(TARGETS);

const parseScalar = (rawValue) => {
  try {
    const v = yaml.load(`v: ${rawValue}`)?.v;
    if (typeof v === 'boolean' || typeof v === 'number') return { ok: true, v };
    if (typeof v === 'string') {
      if (/^\s*["']/.test(rawValue)) return { ok: true, v };
      if (/^-?\d+(\.\d+)?f$/.test(v)) return { ok: true, v: Number(v.slice(0, -1)) }; // C++ float literal
      const noF = v.replace(/(\d)f\b/g, '$1');
      if (noF !== v && /^[\d\s*+\-/().]+$/.test(noF)) { const n = Function(`"use strict"; return (${noF});`)(); if (Number.isFinite(n)) return { ok: true, v: n, computed: true }; }
      if (/^[\d\s*+\-/().]+$/.test(v) && /\d/.test(v)) {
        // Arithmetic default such as `60 * 60` (C++ expression passed through). Digits and operators only.
        const n = Function(`"use strict"; return (${v});`)();
        if (Number.isFinite(n)) return { ok: true, v: n, computed: true };
      }
      return { ok: false, v };
    }
    return { ok: false, v };
  } catch { return { ok: false, v: rawValue }; }
};

// ---------- StaticPrefList.yaml ----------
function parseStatic(text) {
  const { lines, defines } = preprocess(text, TARGETS);
  const defs = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (L.directive) continue;
    const t = L.text;
    if (/^#/.test(t) || t.trim() === '') continue;
    const head = /^- name:\s*(\S+)/.exec(t);
    if (head) {
      cur = { name: head[1], line: L.n, conditions: L.conditions, active: L.active, fields: {} };
      defs.push(cur);
      continue;
    }
    const fm = /^\s+(\w+):\s*(.*)$/.exec(t);
    if (fm && cur) {
      let rawValue = fm[2];
      let endLine = L.n;
      if (/^[>|][-+]?\s*$/.test(rawValue)) {
        // folded/literal block scalar: gather more-indented continuation lines
        const indent = /^(\s*)/.exec(t)[1].length;
        const parts = [];
        while (i + 1 < lines.length && !lines[i + 1].directive && (lines[i + 1].text.trim() === '' || /^(\s*)/.exec(lines[i + 1].text)[1].length > indent)) {
          i++; if (lines[i].text.trim()) { parts.push(lines[i].text.trim()); endLine = lines[i].n; }
        }
        rawValue = JSON.stringify(rawValue.startsWith('>') ? parts.join(' ') : parts.join('\n'));
      }
      rawValue = rawValue.replace(/\s+#.*$/, '').trim();
      (cur.fields[fm[1]] ??= []).push({ raw: rawValue, line: L.n, endLine, conditions: L.conditions, active: L.active });
    }
  }
  return { defs, defines };
}

// ---------- all.js / firefox.js ----------
function parseJs(text, file) {
  const { lines } = preprocess(text, TARGETS);
  // blank directives so the JS tokenizer keeps line numbers
  // preprocessor.py drops directive lines and '#' comment lines
  const body = lines.map((l) => (l.directive || /^#/.test(l.text) ? '' : l.text)).join('\n');
  const byLine = lines;
  const out = [];
  let i = 0, line = 1;
  const toks = [];
  while (i < body.length) {
    const c = body[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (body.startsWith('//', i)) { while (i < body.length && body[i] !== '\n') i++; continue; }
    if (body.startsWith('/*', i)) { const e = body.indexOf('*/', i + 2); line += (body.slice(i, e).match(/\n/g) || []).length; i = e + 2; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1, v = '';
      while (body[j] !== c) {
        if (body[j] === '\\') { const n = body[j + 1]; v += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'u' ? String.fromCharCode(parseInt(body.slice(j + 2, j + 6), 16)) : n; j += n === 'u' ? 6 : 2; }
        else v += body[j++];
      }
      toks.push({ t: 'str', v, line }); i = j + 1; continue;
    }
    const num = /^-?\d+(\.\d+)?/.exec(body.slice(i, i + 30));
    if (num && (c !== '-' || toks.at(-1)?.v === ',' || toks.at(-1)?.v === '(')) { toks.push({ t: 'num', v: Number(num[0]), raw: num[0], line }); i += num[0].length; continue; }
    const id = /^[A-Za-z_$][\w$]*/.exec(body.slice(i, i + 100));
    if (id) { toks.push({ t: 'id', v: id[0], line }); i += id[0].length; continue; }
    toks.push({ t: 'p', v: c, line }); i++;
  }
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    if (tk.t === 'id' && ['pref', 'sticky_pref', 'lockPref', 'user_pref'].includes(tk.v) && toks[k + 1]?.v === '(' && toks[k - 1]?.v !== '.') {
      let depth = 0, j = k + 1;
      const args = [[]];
      for (; j < toks.length; j++) {
        const x = toks[j];
        if (x.v === '(') { depth++; if (depth === 1) continue; }
        if (x.v === ')') { depth--; if (depth === 0) break; }
        if (x.v === ',' && depth === 1) { args.push([]); continue; }
        args.at(-1).push(x);
      }
      if (args.length < 2 || args[0].length !== 1 || args[0][0].t !== 'str') { k = j; continue; }
      const valToks = args[1].filter((x) => x.v !== '+');
      let value, ok = true, type, rawText;
      if (valToks.every((x) => x.t === 'str')) { value = valToks.map((x) => x.v).join(''); type = 'string'; rawText = JSON.stringify(value); }
      else if (valToks.length === 1 && valToks[0].t === 'num') { value = valToks[0].v; type = Number.isInteger(value) ? 'int' : 'number'; rawText = valToks[0].raw; }
      else if (valToks.length === 1 && (valToks[0].v === 'true' || valToks[0].v === 'false')) { value = valToks[0].v === 'true'; type = 'bool'; rawText = valToks[0].v; }
      else { ok = false; rawText = args[1].map((x) => (x.t === 'str' ? JSON.stringify(x.v) : x.v)).join(' '); }
      const L = byLine[tk.line - 1];
      out.push({ fn: tk.v, name: args[0][0].v, file, line: tk.line, endLine: toks[j]?.line ?? tk.line, raw: rawText, value: ok ? value : undefined, parsed: ok, type, conditions: L.conditions, active: L.active, locked: tk.v === 'lockPref', sticky: tk.v === 'sticky_pref' });
      k = j;
    }
  }
  return out;
}

// ---------- main ----------
const texts = {};
for (const [k, p] of Object.entries(FILES)) texts[k] = await fetchCached('gecko-prefs', TAG, raw(REPO, TAG, p), p);

const { defs: staticDefs, defines: staticDefines } = parseStatic(texts.static);
const jsDefs = [...parseJs(texts.all, FILES.all), ...parseJs(texts.firefox, FILES.firefox)];

const prefs = new Map();
const get = (name) => { if (!prefs.has(name)) prefs.set(name, { name, definitions: [] }); return prefs.get(name); };
const problems = [];

for (const d of staticDefs) {
  const p = get(d.name);
  const one = (k) => d.fields[k]?.[0]?.raw;
  const typeAlts = d.fields.type ?? [];
  if (!d.fields.value) problems.push({ name: d.name, line: d.line, problem: 'no value field' });
  const valueAlts = (d.fields.value ?? []).map((v) => {
    const conds = [...v.conditions];
    const parsedRaw = parseScalar(v.raw);
    const perTarget = {};
    for (const t of TARGET_NAMES) {
      if (!v.active[t] || !d.active[t]) continue;
      const sub = substitute(v.raw, staticDefines[t]);
      const ps = parseScalar(sub);
      perTarget[t] = ps.ok ? ps.v : sub;
    }
    return { file: FILES.static, line: v.line, ...(v.endLine !== v.line ? { endLine: v.endLine } : {}), conditions: conds, raw: v.raw, ...(parsedRaw.ok ? { parsed: parsedRaw.v } : {}), ...(/@\w+@/.test(v.raw) ? { substitution: true } : {}), perTarget };
  });
  p.static = {
    type: typeAlts.length === 1 ? typeAlts[0].raw : typeAlts.map((x) => x.raw).join(' | '),
    mirror: one('mirror') ?? null,
    ...(d.fields.do_not_use_directly ? { doNotUseDirectly: one('do_not_use_directly') === 'true' } : {}),
    ...(d.fields.rust ? { rust: one('rust') === 'true' } : {}),
    ...(d.fields.set_spidermonkey_pref ? { setSpidermonkeyPref: one('set_spidermonkey_pref') } : {}),
    ...(d.fields.include ? { include: one('include') } : {}),
  };
  for (const v of valueAlts) p.definitions.push({ kind: 'static', ...v, conditions: [...new Set([...d.conditions, ...v.conditions])] });
  p.definitions.at(-1) && (p.definitions.at(-1).blockLine = d.line);
  p._staticBlocks = (p._staticBlocks ?? []).concat({ line: d.line, active: d.active });
}

for (const d of jsDefs) {
  const p = get(d.name);
  const perTarget = {};
  for (const t of TARGET_NAMES) if (d.active[t]) perTarget[t] = d.parsed ? d.value : d.raw;
  p.definitions.push({ kind: d.fn, file: d.file, line: d.line, ...(d.endLine !== d.line ? { endLine: d.endLine } : {}), conditions: d.conditions, raw: d.raw, ...(d.parsed ? { parsed: d.value } : {}), ...(d.type ? { jsType: d.type } : {}), perTarget });
}

// libpref load order: static defaults, then greprefs (all.js), then the app's defaults (firefox.js). Within a
// file a later pref() call overrides an earlier one.
const ORDER = { [FILES.static]: 0, [FILES.all]: 1, [FILES.firefox]: 2 };
const records = [];
for (const p of [...prefs.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
  const defsSorted = p.definitions.slice().sort((a, b) => ORDER[a.file] - ORDER[b.file] || a.line - b.line);
  const effective = {};
  for (const t of TARGET_NAMES) {
    let hit = null;
    for (const d of defsSorted) if (t in d.perTarget) hit = d;
    effective[t] = hit ? { value: hit.perTarget[t], file: hit.file, line: hit.line } : null;
  }
  const primary = effective['release-windows-x64'] ?? effective['release-linux-x64'] ?? effective['release-macos-arm64'];
  const primaryDef = primary ? defsSorted.find((d) => d.file === primary.file && d.line === primary.line) : defsSorted.at(-1);
  const jsType = defsSorted.find((d) => d.jsType)?.jsType;
  const files = [...new Set(defsSorted.map((d) => d.file))];
  const sources = files.map((f) => {
    const ls = defsSorted.filter((d) => d.file === f);
    const lo = Math.min(...ls.map((d) => (d.kind === 'static' && d.blockLine ? Math.min(d.blockLine, d.line) : d.line)));
    const hi = Math.max(...ls.map((d) => d.endLine ?? d.line));
    return { kind: 'source', repo: REPO, path: f, revision: TAG, lines: lo === hi ? String(lo) : `${lo}-${hi}`, checked: CHECKED };
  });
  records.push({
    name: p.name,
    type: p.static?.type ?? jsType ?? null,
    default: primaryDef ? { raw: primaryDef.raw, ...('parsed' in primaryDef ? { parsed: primaryDef.parsed } : {}) } : null,
    mirror: p.static?.mirror ?? null,
    ...(p.static && 'doNotUseDirectly' in p.static ? { doNotUseDirectly: p.static.doNotUseDirectly } : {}),
    ...(p.static && 'rust' in p.static ? { rust: p.static.rust } : {}),
    ...(p.static && 'setSpidermonkeyPref' in p.static ? { setSpidermonkeyPref: p.static.setSpidermonkeyPref } : {}),
    file: primaryDef?.file ?? null,
    line: primaryDef?.line ?? null,
    conditions: primaryDef?.conditions ?? [],
    static: !!p.static,
    ...(defsSorted.some((d) => d.kind === 'lockPref') ? { locked: true } : {}),
    ...(defsSorted.some((d) => d.kind === 'sticky_pref') ? { sticky: true } : {}),
    definitions: defsSorted.map(({ perTarget, blockLine, ...rest }) => rest),
    effective,
    sources,
    review: 'draft',
  });
}

const header = {
  collector: 'gecko-prefs',
  revision: TAG,
  generated: CHECKED,
  repo: REPO,
  files: Object.values(FILES),
  targets: Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [k, Object.keys(v).sort()])),
  targetsNote: 'effective.<target> applies the preprocessor with these assumed build defines (not read from the build system) and libpref load order static -> all.js -> firefox.js. A null effective value means the pref has no default on that target (absent or only defined under other conditions).',
  counts: { prefs: records.length, staticPrefs: records.filter((r) => r.static).length, allJsDefinitions: jsDefs.filter((d) => d.file === FILES.all).length, firefoxJsDefinitions: jsDefs.filter((d) => d.file === FILES.firefox).length, staticDefinitions: staticDefs.length },
  problems,
};
const out = await writeRecords('browsers/gecko-prefs.json', header, records);
console.error(`${TAG}: ${records.length} prefs (${header.counts.staticPrefs} static, ${header.counts.allJsDefinitions} all.js defs, ${header.counts.firefoxJsDefinitions} firefox.js defs), problems ${problems.length}; wrote ${out}`);
