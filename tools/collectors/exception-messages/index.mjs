// exception-messages collector: exception types and message templates per engine family, from a documented
// subset of source files (see SOURCES). Templates keep placeholders: Gecko {0}.., V8 %, and {expr} where Blink
// or WebKit splice a runtime value into a StrCat/makeString call.
//
// Usage: node tools/collectors/exception-messages/index.mjs
// Output: research/browsers/exception-messages.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const CHROMIUM = pins.browsers.chrome.sourceTag;
const GECKO = pins.browsers.firefox.sourceTag;
// Newest published WebKit tag on the Safari 27.2 branch; Safari 27.3's WebKit-7626.1.17 tag was not published on
// 2026-12-20 (see webkit-prefs collector and research/notes/R2-notes.md).
const WEBKIT = 'WebKit-7625.2.8.18.3';

const src = (repo, p, revision, lines) => ({ kind: 'source', repo, path: p, revision, lines: String(lines), checked: CHECKED });
const lineAt = (text, idx) => text.slice(0, idx).split('\n').length;

// Join adjacent C string literals inside a fragment: "a" "b" -> "ab".
function cStrings(fragment) {
  return [...fragment.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(["\\'])/g, '$1').replace(/\\n/g, '\n')).join('');
}

// Turn the arguments of StrCat({...}) or makeString(...) into a template: literals verbatim, anything else {expr}.
function concatTemplate(argText) {
  const args = []; let depth = 0; let cur = ''; let inStr = false;
  for (let i = 0; i < argText.length; i++) {
    const c = argText[i];
    if (inStr) { cur += c; if (c === '\\') { cur += argText[++i]; } else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; cur += c; continue; }
    if ('({['.includes(c)) depth++;
    if (')}]'.includes(c)) depth--;
    if (c === ',' && depth === 0) { args.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) args.push(cur.trim());
  return args.map((a) => {
    const s = a.replace(/_s$/, '').trim();
    if (/^("(?:[^"\\]|\\.)*"\s*)+$/.test(s)) return cStrings(s);
    const ch = /^'(.)'$/.exec(s); if (ch) return ch[1];
    return `{${s.replace(/\s+/g, ' ')}}`;
  }).join('');
}

// Find calls `name(` and return [startIdx, inner text] with balanced parentheses.
function* calls(text, re) {
  for (const m of text.matchAll(re)) {
    let i = m.index + m[0].length; let depth = 1; let inStr = false;
    const start = i;
    for (; i < text.length && depth > 0; i++) {
      const c = text[i];
      if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '(') depth++; else if (c === ')') depth--;
    }
    yield { index: m.index, inner: text.slice(start, i - 1), match: m };
  }
}

// Name of the enclosing C++ function: the last column-0 line before idx that declares `name(` (WebKit and
// Blink start function definitions at column 0; bodies are indented).
function enclosingFunction(text, idx) {
  const lines = text.slice(0, idx).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!/^[A-Za-z]/.test(l) || /^(namespace|using|static_assert|#)/.test(l)) continue;
    const m = /([\w~]+)\s*\((?!.*\bmakeString\()/.exec(l.replace(/<[^<>]*>/g, ''));
    if (m && !['if', 'for', 'while', 'switch', 'return'].includes(m[1])) return m[1];
  }
  return null;
}

// Blink's Format("... {} ...", a, b): replace each {} with {argExpr}.
function formatTemplate(argText) {
  const lit = /^\s*((?:"(?:[^"\\]|\\.)*"\s*)+)/.exec(argText);
  if (!lit) return null;
  let rest = argText.slice(lit[0].length).replace(/^\s*,/, '');
  const args = []; let depth = 0; let cur = ''; let inStr = false;
  for (const c of rest) {
    if (inStr) { cur += c; if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; cur += c; continue; }
    if ('({['.includes(c)) depth++;
    if (')}]'.includes(c)) depth--;
    if (c === ',' && depth === 0) { args.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) args.push(cur.trim());
  let k = 0;
  return cStrings(lit[1]).replace(/\{\}/g, () => `{${(args[k++] ?? '?').replace(/\s+/g, ' ')}}`);
}

const records = [];
const add = (r) => records.push({ ...r, review: 'draft' });

// ---------------- Gecko ----------------
{
  const p = 'dom/base/domerr.msg';
  const t = await fetchCached('exception-messages', GECKO, raw('mozilla-firefox/firefox', GECKO, p), p);
  for (const m of t.matchAll(/^(DOM4_MSG_DEF|DOM_MSG_DEF)\(([^,]+),\s*((?:"(?:[^"\\]|\\.)*"\s*)+),\s*([^)]+)\)/gm)) {
    const dom4 = m[1] === 'DOM4_MSG_DEF';
    add({
      id: `gecko-domerr-${m[2].trim()}-${m[4].trim()}`,
      family: 'gecko', engineLayer: 'dom-exception', key: m[4].trim(),
      exceptionType: dom4 ? 'DOMException' : 'nsresult', ...(dom4 ? { domExceptionName: m[2].trim() } : {}),
      template: cStrings(m[3]),
      sources: [src('mozilla-firefox/firefox', p, GECKO, lineAt(t, m.index))],
    });
  }
  for (const p2 of ['js/public/friend/ErrorNumbers.msg', 'dom/bindings/Errors.msg']) {
    const t2 = await fetchCached('exception-messages', GECKO, raw('mozilla-firefox/firefox', GECKO, p2), p2);
    const js = p2.startsWith('js/');
    const re = js ? /^MSG_DEF\((\w+),\s*(\d+),\s*(\w+),\s*((?:"(?:[^"\\]|\\.)*"\s*)+)\)/gm : /^MSG_DEF\((\w+),\s*(\d+),\s*(\w+),\s*(\w+),\s*((?:"(?:[^"\\]|\\.)*"\s*)+)\)/gm;
    for (const m of t2.matchAll(re)) {
      const exn = js ? m[3] : m[4];
      add({
        id: `gecko-${js ? 'js' : 'bindings'}-${m[1]}`,
        family: 'gecko', engineLayer: js ? 'js-engine' : 'dom-bindings', key: m[1],
        exceptionType: exn.replace(/^JSEXN_/, '').replace(/ERR$/, 'Error').replace(/^ERR$/, 'Error'),
        argCount: Number(m[2]), template: cStrings(js ? m[4] : m[5]),
        ...(!js ? { contextPrefix: m[3] === 'true' } : {}),
        sources: [src('mozilla-firefox/firefox', p2, GECKO, lineAt(t2, m.index))],
      });
    }
  }
}

// ---------------- Chromium: Blink ----------------
{
  const p = 'third_party/blink/renderer/platform/bindings/exception_messages.cc';
  const t = await fetchCached('exception-messages', CHROMIUM, raw('chromium/chromium', CHROMIUM, p), p);
  const fnRe = /^String ExceptionMessages::(\w+)\(([^)]*)\)\s*\{/gm;
  const fns = [...t.matchAll(fnRe)];
  for (let i = 0; i < fns.length; i++) {
    const body = t.slice(fns[i].index, fns[i + 1]?.index ?? t.length);
    const templates = [];
    for (const c of calls(body, /\bStrCat\(\s*\{/g)) templates.push(concatTemplate(c.inner.replace(/\}\s*$/, '')));
    for (const c of calls(body, /\bFormat\(/g)) { const f = formatTemplate(c.inner); if (f !== null) templates.push(f); }
    for (const m of body.matchAll(/return\s+\(?\s*((?:"(?:[^"\\]|\\.)*"\s*)+)\)?;/g)) templates.push(cStrings(m[1]));
    if (!templates.length) continue;
    const start = lineAt(t, fns[i].index);
    add({
      id: `chromium-blink-${fns[i][1]}`,
      family: 'chromium', engineLayer: 'dom-bindings', key: `ExceptionMessages::${fns[i][1]}`,
      exceptionType: 'helper (message text; the caller picks TypeError, RangeError or a DOMException)',
      template: templates[templates.length - 1], ...(templates.length > 1 ? { alternatives: templates } : {}),
      parameters: fns[i][2].replace(/\s+/g, ' ').trim(),
      sources: [src('chromium/src', p, CHROMIUM, `${start}-${lineAt(t, fns[i].index + body.trimEnd().length)}`)],
    });
  }
  const p2 = 'third_party/blink/renderer/core/dom/dom_exception.cc';
  const t2 = await fetchCached('exception-messages', CHROMIUM, raw('chromium/chromium', CHROMIUM, p2), p2);
  for (const m of t2.matchAll(/\{DOMExceptionCode::k(\w+),\s*"(\w+)",\s*((?:"(?:[^"\\]|\\.)*"\s*)+)\}/g)) {
    add({
      id: `chromium-domexception-${m[2]}`,
      family: 'chromium', engineLayer: 'dom-exception', key: m[2], exceptionType: 'DOMException', domExceptionName: m[2],
      template: cStrings(m[3]), note: 'Default message, used only when the throw site passes no message; most Blink throw sites pass their own text.',
      sources: [src('chromium/src', p2, CHROMIUM, lineAt(t2, m.index))],
    });
  }
}

// ---------------- Chromium: V8 ----------------
let v8Revision = null;
{
  const deps = await fetchCached('exception-messages', CHROMIUM, raw('chromium/chromium', CHROMIUM, 'DEPS'), 'DEPS');
  v8Revision = /'v8_revision':\s*'([0-9a-f]{40})'/.exec(deps)?.[1];
  if (!v8Revision) throw new Error('v8_revision not found in DEPS');
  const p = 'src/common/message-template.h';
  const t = await fetchCached('exception-messages', `v8-${v8Revision}`, raw('v8/v8', v8Revision, p), p);
  const body = t.replace(/\\\n/g, ' \n'); // keep line count while removing continuations
  for (const m of body.matchAll(/\bT\((\w+),\s*((?:"(?:[^"\\]|\\.)*"\s*)+)\)/g)) {
    add({
      id: `chromium-v8-${m[1]}`,
      family: 'chromium', engineLayer: 'js-engine', key: `MessageTemplate::k${m[1]}`,
      exceptionType: 'chosen at the throw site (NewTypeError, NewRangeError, ...)',
      template: cStrings(m[2]),
      sources: [src('v8/v8', p, v8Revision, lineAt(body, m.index))],
    });
  }
}

// ---------------- WebKit ----------------
{
  const p = 'Source/WebCore/dom/DOMException.cpp';
  const t = await fetchCached('exception-messages', WEBKIT, raw('WebKit/WebKit', WEBKIT, p), p);
  for (const m of t.matchAll(/DOMException::Description\s*\{\s*"(\w+)"_s,\s*"((?:[^"\\]|\\.)*)"_s,\s*(\d+)\s*\}/g)) {
    add({
      id: `webkit-domexception-${m[1]}`,
      family: 'webkit', engineLayer: 'dom-exception', key: m[1], exceptionType: 'DOMException', domExceptionName: m[1],
      legacyCode: Number(m[3]), template: m[2].replace(/\\(["\\'])/g, '$1'),
      note: 'Default description, used when the throw site passes no message.',
      sources: [src('WebKit/WebKit', p, WEBKIT, lineAt(t, m.index))],
    });
  }
  for (const [p2, layer] of [['Source/WebCore/bindings/js/JSDOMExceptionHandling.cpp', 'dom-bindings'], ['Source/JavaScriptCore/runtime/ExceptionHelpers.cpp', 'js-engine']]) {
    const t2 = await fetchCached('exception-messages', WEBKIT, raw('WebKit/WebKit', WEBKIT, p2), p2);
    const seen = new Map();
    const push = (fn, tmpl, idx, type) => {
      const k = `${fn}`; const n = (seen.get(k) ?? 0) + 1; seen.set(k, n);
      add({
        id: `webkit-${layer}-${fn}${n > 1 ? `-${n}` : ''}`,
        family: 'webkit', engineLayer: layer, key: fn, exceptionType: type, template: tmpl,
        sources: [src('WebKit/WebKit', p2, WEBKIT, lineAt(t2, idx))],
      });
    };
    for (const c of calls(t2, /\bmakeString\(/g)) {
      const fn = enclosingFunction(t2, c.index) ?? 'unknown';
      const ctx = t2.slice(Math.max(0, c.index - 80), c.index);
      const type = /createRangeError|throwRangeError/.test(ctx) ? 'RangeError' : /createReferenceError/.test(ctx) ? 'ReferenceError' : /TypeError/.test(ctx) || layer === 'dom-bindings' ? 'TypeError' : 'set by caller';
      push(fn, concatTemplate(c.inner), c.index, type);
    }
    for (const m of t2.matchAll(/\b(create(Type|Range|Reference|Syntax)Error|throw(Type|Range)Error|throwVMTypeError)\(([^"();]*?)"((?:[^"\\]|\\.)*)"_s/g)) {
      if (/makeString/.test(m[4])) continue;
      const fn = enclosingFunction(t2, m.index) ?? 'unknown';
      push(fn, m[5], m.index, `${m[2] ?? m[3] ?? 'Type'}Error`);
    }
  }
}

// Overloaded helpers (e.g. Blink NotAFiniteNumber(double) and (Decimal)) get the source line appended.
const idCount = new Map();
for (const r of records) idCount.set(r.id, (idCount.get(r.id) ?? 0) + 1);
for (const r of records) if (idCount.get(r.id) > 1) r.id = `${r.id}@${r.sources[0].lines.split('-')[0]}`;
records.sort((a, b) => a.id.localeCompare(b.id));
const dupes = records.filter((r, i) => i && records[i - 1].id === r.id).map((r) => r.id);
if (dupes.length) throw new Error(`duplicate ids: ${dupes.slice(0, 5).join(', ')}`);
const counts = {};
for (const r of records) counts[`${r.family}/${r.engineLayer}`] = (counts[`${r.family}/${r.engineLayer}`] ?? 0) + 1;
const header = {
  collector: 'exception-messages',
  revision: { chromium: CHROMIUM, v8: v8Revision, gecko: GECKO, webkit: WEBKIT },
  generated: CHECKED,
  subset: 'Gecko: domerr.msg, ErrorNumbers.msg, Errors.msg. Chromium: Blink exception_messages.cc, dom_exception.cc, V8 message-template.h. WebKit: DOMException.cpp, JSDOMExceptionHandling.cpp, JSC ExceptionHelpers.cpp. Not covered: call-site-specific messages (e.g. Blink "parameter 1 is not of type \'Node\'" composed at generated-binding call sites, WebKit per-interface throws).',
  webkitTagMatch: 'unverified (Safari 27.3 tag WebKit-7626.1.17 not published; using the Safari 27.2 branch)',
  summary: counts,
};
const out = await writeRecords('browsers/exception-messages.json', header, records);
console.error(`wrote ${out}: ${records.length} records ${JSON.stringify(counts)}`);
