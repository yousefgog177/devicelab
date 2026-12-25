// keyboard-layouts collector (R9): XKB symbol files from xkeyboard-config at a pinned tag, resolved through their
// includes and converted to DOM `code` -> `key` maps per shift level. Key names map to DOM codes through
// xkeyboard-config keycodes/evdev (name -> X keycode) and Chromium's dom_code_data.inc (X keycode -> DOM code);
// keysyms map to characters through xorgproto keysymdef.h (U+XXXX comments) and Unicode keysyms (Uxxxx).
// Windows and macOS layouts are listed as needs-probe.
// Usage: node tools/collectors/keyboard-layouts/index.mjs
import { readFile } from 'node:fs/promises';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'keyboard-layouts';
const DATE = '2026-12-20';
const XKB_TAG = 'xkeyboard-config-2.49';
const PROTO_TAG = 'xorgproto-2026.1';
const PINS = JSON.parse(await readFile(new URL('../../../research/pins.json', import.meta.url), 'utf8'));
const CHROME_TAG = PINS.browsers.chrome.sourceTag;
const XKB = (p) => `https://gitlab.freedesktop.org/xkeyboard-config/xkeyboard-config/-/raw/${XKB_TAG}/${p}`;
const XKB_REPO = 'gitlab.freedesktop.org/xkeyboard-config/xkeyboard-config';

// 20 layouts: selection documented in research/notes/R9-notes.md (no public usage-share dataset was found).
const LAYOUTS = [
  { id: 'en-US', xkb: 'us', locale: 'en-US' }, { id: 'en-GB', xkb: 'gb', locale: 'en-GB' }, { id: 'de-DE', xkb: 'de', locale: 'de-DE' },
  { id: 'fr-FR', xkb: 'fr', locale: 'fr-FR' }, { id: 'es-ES', xkb: 'es', locale: 'es-ES' }, { id: 'es-419', xkb: 'latam', locale: 'es-MX' },
  { id: 'it-IT', xkb: 'it', locale: 'it-IT' }, { id: 'pt-PT', xkb: 'pt', locale: 'pt-PT' }, { id: 'pt-BR', xkb: 'br', locale: 'pt-BR' },
  { id: 'ru-RU', xkb: 'ru', locale: 'ru-RU' }, { id: 'uk-UA', xkb: 'ua', locale: 'uk-UA' }, { id: 'pl-PL', xkb: 'pl', locale: 'pl-PL' },
  { id: 'tr-TR', xkb: 'tr', locale: 'tr-TR' }, { id: 'ja-JP-jis', xkb: 'jp', locale: 'ja-JP' }, { id: 'ko-KR', xkb: 'kr', locale: 'ko-KR' },
  { id: 'de-CH', xkb: 'ch', locale: 'de-CH' }, { id: 'sv-SE', xkb: 'se', locale: 'sv-SE' }, { id: 'nl-NL', xkb: 'nl', locale: 'nl-NL' },
  { id: 'fr-BE', xkb: 'be', locale: 'fr-BE' }, { id: 'fr-CA', xkb: 'ca', locale: 'fr-CA' },
];
const LEVELS = ['none', 'shift', 'altgr', 'shift+altgr'];
const ALNUM = /^<(TLDE|AE\d\d|AD\d\d|AC\d\d|AB\d\d|BKSL|LSGT|SPCE)>$/;

// ---- reference tables
const evdev = await fetchCached(C, XKB_TAG, XKB('keycodes/evdev'), 'keycodes_evdev');
const nameToKeycode = {};
for (const m of evdev.matchAll(/^\s*<(\w+)>\s*=\s*(\d+);/gm)) nameToKeycode[m[1]] = Number(m[2]);
for (const m of evdev.matchAll(/^\s*alias\s*<(\w+)>\s*=\s*<(\w+)>;/gm)) if (nameToKeycode[m[2]] != null) nameToKeycode[m[1]] ??= nameToKeycode[m[2]];
const dcd = await fetchCached(C, CHROME_TAG, raw('chromium/chromium', CHROME_TAG, 'ui/events/keycodes/dom/dom_code_data.inc'), 'dom_code_data.inc');
const xkbToCode = {}, codeMeta = {};
for (const m of dcd.matchAll(/DOM_CODE\(0x([0-9a-f]+),\s*0x([0-9a-f]+),\s*0x([0-9a-f]+),\s*0x([0-9a-f]+),\s*0x([0-9a-f]+),\s*"([^"]*)"/g)) {
  if (!m[6]) continue;
  const xk = parseInt(m[3], 16);
  if (xk) xkbToCode[xk] = m[6];
  codeMeta[m[6]] = { usb: `0x${m[1]}`, evdev: parseInt(m[2], 16), xkb: xk, winScancode: `0x${m[4]}`, macKeycode: `0x${m[5]}` };
}
const keysymdef = await fetchCached(C, PROTO_TAG, `https://gitlab.freedesktop.org/xorg/proto/xorgproto/-/raw/${PROTO_TAG}/include/X11/keysymdef.h`, 'keysymdef.h');
const keysymChar = {};
for (const m of keysymdef.matchAll(/^#define XK_(\w+)\s+0x[0-9a-f]+\s*\/\*[ (]*U\+([0-9A-F]{4,6})/gim)) keysymChar[m[1]] ??= String.fromCodePoint(parseInt(m[2], 16));

function keyValue(sym) {
  if (!sym || sym === 'NoSymbol' || sym === 'VoidSymbol') return null;
  if (/^dead_/.test(sym)) return { key: 'Dead', dead: sym.slice(5) };
  const u = sym.match(/^U([0-9A-Fa-f]{4,6})$/);
  if (u) return String.fromCodePoint(parseInt(u[1], 16));
  if (/^0x[0-9a-f]+$/i.test(sym)) { const n = parseInt(sym, 16); return n >= 0x01000100 ? String.fromCodePoint(n - 0x01000000) : n < 0x100 ? String.fromCodePoint(n) : { keysym: sym }; }
  if (keysymChar[sym] != null) return keysymChar[sym];
  if (/^[0-9]$/.test(sym)) return sym;
  return { keysym: sym }; // e.g. ISO_Level3_Shift, Hangul, Multi_key
}

// ---- symbols parser
const fileCache = {};
async function symbolsFile(name) {
  if (fileCache[name]) return fileCache[name];
  const text = await fetchCached(C, XKB_TAG, XKB(`symbols/${name}`), `symbols_${name.replace('/', '_')}`);
  const clean = text.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const variants = {}; let def = null; let explicitDefault = false;
  const re = /((?:\b(?:default|partial|hidden|alphanumeric_keys|modifier_keys|keypad_keys|function_keys|alternate_group|xkb_symbols)\s+)*)xkb_symbols\s+"([^"]+)"\s*\{/g;
  let m;
  while ((m = re.exec(clean))) {
    let depth = 1, i = re.lastIndex;
    for (; i < clean.length && depth; i++) { if (clean[i] === '{') depth++; else if (clean[i] === '}') depth--; }
    variants[m[2]] = clean.slice(re.lastIndex, i - 1);
    if (/\bdefault\b/.test(m[1]) && !explicitDefault) { def = m[2]; explicitDefault = true; } else if (def == null) def = m[2];
    re.lastIndex = i;
  }
  return (fileCache[name] = { variants, def, text });
}
function splitTop(s, sep) {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '[' || ch === '{' || ch === '(') depth++;
    if (ch === ']' || ch === '}' || ch === ')') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
const used = new Set();
async function resolve(spec, keys = {}, meta = { names: [], includes: [] }, depth = 0) {
  if (depth > 12) return { keys, meta };
  const [, file, variant] = spec.match(/^([\w\-/]+)(?:\(([^)]+)\))?$/) ?? [];
  if (!file) return { keys, meta };
  let f;
  try { f = await symbolsFile(file); } catch { meta.includes.push(`${spec} (missing)`); return { keys, meta }; }
  const v = variant ?? f.def;
  const body = f.variants[v];
  if (body == null) { meta.includes.push(`${spec} (variant missing)`); return { keys, meta }; }
  used.add(file);
  meta.includes.push(`${file}(${v})`);
  for (const stmt of splitTop(body.replace(/(include\s+"[^"]+")/g, '$1;'), ';')) {
    const s = stmt.trim();
    let m;
    if ((m = s.match(/^(?:augment\s+|override\s+|replace\s+)?include\s+"([^"]+)"/))) {
      for (const part of m[1].split(/[+|^]/).filter(Boolean)) await resolve(part.replace(/:\d+$/, ''), keys, meta, depth + 1);
    } else if ((m = s.match(/^name\[[Gg]roup1\]\s*=\s*"([^"]*)"/))) {
      meta.names.push(m[1]);
    } else if ((m = s.match(/^(replace\s+|override\s+|augment\s+)?key\s+(<\w+>)\s*\{([\s\S]*)\}$/))) {
      const mode = (m[1] ?? '').trim();
      const inner = m[3];
      let type = inner.match(/type(?:\[[Gg]roup1\])?\s*=\s*"([^"]+)"/)?.[1] ?? null;
      let groupSyms = inner.match(/symbols\[[Gg]roup1\]\s*=\s*\[([^\]]*)\]/)?.[1];
      if (groupSyms == null) {
        const parts = splitTop(inner, ',').map((x) => x.trim()).filter((x) => x.startsWith('['));
        groupSyms = parts[0]?.slice(1, -1);
      }
      if (groupSyms == null) continue;
      const syms = groupSyms.split(',').map((x) => x.trim()).filter((x) => x.length);
      const name = m[2];
      const prev = keys[name];
      if (!prev || mode === 'replace') keys[name] = { syms, type, from: `${file}(${v})` };
      else if (mode === 'augment') prev.syms = prev.syms.map((x, i) => (x && x !== 'NoSymbol' ? x : syms[i])).concat(syms.slice(prev.syms.length));
      else {
        const n = Math.max(prev.syms.length, syms.length);
        prev.syms = Array.from({ length: n }, (_, i) => (syms[i] && syms[i] !== 'NoSymbol' ? syms[i] : prev.syms[i]));
        if (type) prev.type = type;
        prev.from = `${file}(${v})`;
      }
    }
  }
  return { keys, meta };
}

const records = [];
for (const L of LAYOUTS) {
  const { keys, meta } = await resolve(L.xkb);
  const map = {}; const unmapped = [];
  for (const [kname, k] of Object.entries(keys).sort()) {
    if (!ALNUM.test(kname)) continue;
    const xk = nameToKeycode[kname.slice(1, -1)];
    const code = xkbToCode[xk];
    if (!code) { unmapped.push(kname); continue; }
    map[code] = Object.fromEntries(LEVELS.map((lv, i) => [lv, keyValue(k.syms[i])]).filter(([, v]) => v != null));
    if (k.type) map[code].xkbType = k.type;
    map[code].xkbKey = kname;
  }
  const own = await symbolsFile(L.xkb);
  records.push({
    layout: L.id, os: 'linux', engine: 'xkb', xkb: `${L.xkb}(${own.def})`, name: meta.names.at(-1) ?? null, locale: L.locale,
    levels: LEVELS, keyCount: Object.keys(map).length, map, includes: meta.includes, unmappedKeys: unmapped,
    note: 'Levels assume the usual four-level types with AltGr (ISO_Level3_Shift) on level 3. CapsLock behaviour depends on the key type (ALPHABETIC / FOUR_LEVEL_SEMIALPHABETIC / FOUR_LEVEL_ALPHABETIC) and is not expanded here. Dead keys are recorded as {key:"Dead", dead:<name>}; non-character keysyms as {keysym}.',
    sources: [
      { kind: 'source', repo: XKB_REPO, path: `symbols/${L.xkb}`, revision: XKB_TAG, checked: DATE },
      { kind: 'source', repo: XKB_REPO, path: 'keycodes/evdev', revision: XKB_TAG, checked: DATE },
      { kind: 'source', repo: 'chromium/src', path: 'ui/events/keycodes/dom/dom_code_data.inc', revision: CHROME_TAG, checked: DATE },
      { kind: 'source', repo: 'gitlab.freedesktop.org/xorg/proto/xorgproto', path: 'include/X11/keysymdef.h', revision: PROTO_TAG, checked: DATE },
      { kind: 'spec', url: 'https://www.w3.org/TR/uievents-code/', checked: DATE },
    ],
    review: 'draft',
  });
  console.log(L.id, Object.keys(map).length, 'keys', meta.names.at(-1));
}
// Windows / macOS: needs-probe
for (const L of LAYOUTS) for (const os of ['windows', 'macos']) {
  records.push({
    layout: L.id, os, engine: os === 'windows' ? 'kbd-dll' : 'keylayout', locale: L.locale, status: 'needs-probe', map: null,
    probe: os === 'windows'
      ? 'On a Windows reference image: LoadKeyboardLayout(KLID) then ToUnicodeEx/MapVirtualKeyEx over scancodes from dom_code_data.inc (winScancode column) for shift states none/Shift/Ctrl+Alt/Shift+Ctrl+Alt; record dead keys via the ToUnicodeEx -1 return.'
      : 'On a macOS reference image: TISCreateInputSourceList + UCKeyTranslate over the macKeycode column of dom_code_data.inc for modifier states none/Shift/Option/Shift+Option; or parse the layout\'s uchr resource.',
    sources: [{ kind: 'source', repo: 'chromium/src', path: 'ui/events/keycodes/dom/dom_code_data.inc', revision: CHROME_TAG, checked: DATE }],
    review: 'draft',
  });
}
records.sort((a, b) => (a.os + a.layout).localeCompare(b.os + b.layout));
await writeRecords('os/keyboard-layouts.json', { collector: C, revision: { xkeyboardConfig: XKB_TAG, xorgproto: PROTO_TAG, chromium: CHROME_TAG }, generated: DATE, xkbFilesUsed: [...used].sort() }, records);
console.log('files used', [...used].sort().join(' '));
