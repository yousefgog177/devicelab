// bidi-support collector (plans/01-research.md, R5).
// Builds a WebDriver BiDi module/command/event support matrix from:
//  - the spec CDDL in w3c/webdriver-bidi index.bs at a pinned commit, plus the
//    extension modules other specs define (Permissions, Web Bluetooth, WebAuthn,
//    Generic Sensor, UA Client Hints) at pinned commits: commands are the
//    `method: "x.y"` groups in remote-cddl blocks, events those in local-cddl blocks;
//  - Firefox at the pinned tag: public methods of the root BiDi modules listed in
//    remote/webdriver-bidi/jar.mn, and each module's static supportedEvents;
//    methods that throw UnsupportedOperationError are flagged partial;
//  - Chromium at the pinned tag: the chromium-bidi copy vendored in
//    third_party/chromium-bidi (version from its README.chromium), command
//    cases in src/bidiMapper/CommandProcessor.ts; a case that throws
//    UnsupportedOperationException / UnknownCommandException is "unsupported".
// Output: research/emulation/bidi-support.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';

const COLLECTOR = 'bidi-support';
const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const FX_TAG = pins.browsers.firefox.sourceTag;
const CR_TAG = pins.browsers.chrome.sourceTag;
// Spec repositories have no release tags; commits resolved with `git ls-remote <repo> HEAD` on 2026-12-20.
const SPECS = [
  { id: 'webdriver-bidi', repo: 'w3c/webdriver-bidi', rev: 'c05410b768e23c54fd893a3d37b45817069201f6', file: 'index.bs', url: 'https://w3c.github.io/webdriver-bidi/' },
  { id: 'permissions', repo: 'w3c/permissions', rev: '46a8959bd9e4639ac6dc45f13d74a08235985ca8', file: 'index.html', url: 'https://w3c.github.io/permissions/' },
  { id: 'web-bluetooth', repo: 'WebBluetoothCG/web-bluetooth', rev: '7a062454738db8d12587e2e3e17e806dcc4e7d32', file: 'index.bs', url: 'https://webbluetoothcg.github.io/web-bluetooth/' },
  { id: 'webauthn', repo: 'w3c/webauthn', rev: '1069335f020ba993d574d88ddd9090001f0f2c5d', file: 'index.bs', url: 'https://w3c.github.io/webauthn/' },
  { id: 'generic-sensor', repo: 'w3c/sensors', rev: 'a4614786ffe2afb8a4b18c9be47c277e0610437d', file: 'index.bs', url: 'https://w3c.github.io/sensors/' },
  { id: 'ua-client-hints', repo: 'WICG/ua-client-hints', rev: 'a7175eefdfd30e583210bced571faa221df9cd4d', file: 'index.bs', url: 'https://wicg.github.io/ua-client-hints/' },
];

async function tryFetch(collectorRev, url, name) {
  try { return await fetchCached(COLLECTOR, collectorRev, url, name); }
  catch (e) { if (/^404/.test(e.message)) return null; throw e; }
}

// ---- spec CDDL ----
const spec = new Map(); // method -> { kind, module, spec, line }
const specRead = [];
const classic = [];
for (const s of SPECS) {
  if (s.rev.startsWith('HEAD')) continue;
  const text = await tryFetch(`${s.id}-${s.rev}`, raw(s.repo, s.rev, s.file), s.file);
  if (!text) continue;
  specRead.push({ id: s.id, repo: s.repo, revision: s.rev, file: s.file });
  const lines = text.split(/\r?\n/);
  let block = null;
  lines.forEach((l, i) => {
    // Commands sit in remote-cddl blocks (some specs mark them "remote-cddl,local-cddl");
    // events are local-cddl only.
    const open = l.match(/<pre[^>]*(?:class|data-cddl-module)="([^"]*\b(?:remote|local)-cddl[^"]*)"/);
    if (open) block = /remote-cddl/.test(open[1]) ? 'remote' : 'local';
    const m = l.match(/method:\s*"([\w:-]+\.[\w-]+)"/);
    if (m && block) {
      const method = m[1];
      if (!spec.has(method)) spec.set(method, { kind: block === 'remote' ? 'command' : 'event', module: method.split('.')[0], spec: s.id, line: i + 1, repo: s.repo, rev: s.rev, file: s.file });
    }
    if (/<\/pre>/.test(l)) block = null;
    // WebDriver classic extension commands (HTTP endpoint tables)
    const ep = l.match(/<td>`?(\/session\/\{session id\}\/[^<`]+)`?<\/td>/);
    const verb = i > 0 && lines[i - 1].match(/<td>(GET|POST|DELETE)<\/td>/);
    if (ep && verb) classic.push({ spec: s.id, method: verb[1], uriTemplate: ep[1], sources: [{ kind: 'source', repo: s.repo, path: s.file, revision: s.rev, lines: String(i + 1), checked: CHECKED }] });
  });
}

// ---- Firefox ----
const FX_REPO = 'mozilla-firefox/firefox';
const jar = await fetchCached(COLLECTOR, FX_TAG, raw(FX_REPO, FX_TAG, 'remote/webdriver-bidi/jar.mn'), 'webdriver-bidi_jar.mn');
const rootFiles = [...jar.matchAll(/\((modules\/root\/(?:moz\/)?[A-Za-z]\w*\.sys\.mjs)\)/g)].map((m) => m[1]);
const fx = new Map(); // method -> {line, file, partial}
const fxEvents = new Map();
for (const f of rootFiles) {
  const p = `remote/webdriver-bidi/${f}`;
  const text = await fetchCached(COLLECTOR, FX_TAG, raw(FX_REPO, FX_TAG, p), p.replaceAll('/', '_'));
  const moduleName = (f.includes('/moz/') ? 'moz:' : '') + path.basename(f, '.sys.mjs');
  const lines = text.split(/\r?\n/);
  const classStart = lines.findIndex((l) => /^class \w+ extends \w*Module/.test(l));
  if (classStart < 0) continue;
  let classEnd = lines.findIndex((l, i) => i > classStart && /^}/.test(l));
  if (classEnd < 0) classEnd = lines.length;
  let current = null;
  for (let i = classStart + 1; i < classEnd; i++) {
    const l = lines[i];
    const m = l.match(/^ {2}(?:async\s+)?([a-z]\w*)\s*\([^)]*\)?\s*\{?\s*$/) || l.match(/^ {2}(?:async\s+)?([a-z]\w*)\s*\(/);
    if (m && !['constructor', 'destroy', 'get', 'set', 'static'].includes(m[1]) && !/^\s{2}(static|get |set )/.test(l)) {
      current = `${moduleName}.${m[1]}`;
      fx.set(current, { file: p, line: i + 1 });
      continue;
    }
    if (/^ {2}[#_]/.test(l) || /^ {2}static /.test(l)) current = null;
    const isComment = /^\s*(\/\/|\/\*|\*)/.test(l);
    if (current && !isComment && /UnsupportedOperationError/.test(l)) fx.get(current).partialAt = (fx.get(current).partialAt || []).concat(i + 1);
  }
  const ev = text.match(/static get supportedEvents\(\)\s*\{\s*return\s*\[([\s\S]*?)\]/);
  if (ev) {
    const evLine = text.slice(0, ev.index).split('\n').length;
    for (const e of ev[1].matchAll(/"([\w.:-]+)"/g)) fxEvents.set(e[1], { file: p, line: evLine });
  }
}

// Marionette (WebDriver classic) command map: extension commands such as
// WebAuthn:* and Permissions:SetPermission that geckodriver exposes over HTTP.
const drvPath = 'remote/marionette/driver.sys.mjs';
const drv = await fetchCached(COLLECTOR, FX_TAG, raw(FX_REPO, FX_TAG, drvPath), 'marionette_driver.sys.mjs');
const marionette = [];
drv.split(/\r?\n/).forEach((l, i) => {
  const m = l.match(/^\s+"(\w+:\w+)":/);
  if (m) marionette.push({ command: m[1], line: i + 1 });
});

// ---- Chromium (vendored chromium-bidi) ----
const CR_REPO = 'chromium/chromium';
const readme = await fetchCached(COLLECTOR, CR_TAG, raw(CR_REPO, CR_TAG, 'third_party/chromium-bidi/README.chromium'), 'chromium-bidi_README.chromium');
const bidiVersion = readme.match(/^Version:\s*(\S+)/m)?.[1];
const bidiRevision = readme.match(/^Revision:\s*(\S+)/m)?.[1];
const cpPath = 'third_party/chromium-bidi/src/bidiMapper/CommandProcessor.ts';
const cp = await fetchCached(COLLECTOR, CR_TAG, raw(CR_REPO, CR_TAG, cpPath), 'CommandProcessor.ts');
const cr = new Map();
const cpLines = cp.split(/\r?\n/);
for (let i = 0; i < cpLines.length; i++) {
  const m = cpLines[i].match(/^\s*case '([\w:-]+\.[\w-]+)':/);
  if (!m) continue;
  // look at the body until the next case/default
  let unsupported = false;
  for (let j = i + 1; j < cpLines.length && !/^\s*(case '|default:)/.test(cpLines[j]); j++) {
    if (/throw new (UnsupportedOperationException|UnknownCommandException)/.test(cpLines[j])) unsupported = true;
    if (/return /.test(cpLines[j]) && !unsupported) break;
  }
  cr.set(m[1], { file: cpPath, line: i + 1, unsupported });
}
// Chromium event names from the protocol enums
const crEvents = new Map();
for (const p of ['third_party/chromium-bidi/src/protocol/chromium-bidi.ts']) {
  const t = await tryFetch(CR_TAG, raw(CR_REPO, CR_TAG, p), 'chromium-bidi.ts');
  if (!t) continue;
  t.split(/\r?\n/).forEach((l, i) => {
    const m = l.match(/^\s*\w+\s*=\s*'([a-z][\w]*\.[a-z]\w*)',?\s*$/);
    if (m && !cr.has(m[1])) crEvents.set(m[1], { file: p, line: i + 1 });
  });
}

// ---- WebKit ----
const WK_REPO = 'WebKit/WebKit';
// WebKit revision: the Safari pin in research/pins.json (WebKit-7625.2.8.18.3, newest published
// Safari-branch tag; Safari 27.3's own tag was not published on 2026-12-20).
const WK_REV = pins.browsers.safari.sourceTag;
const xc = (await tryFetch(`webkit-${WK_REV}`, raw(WK_REPO, WK_REV, 'Source/WebKit/DerivedSources-input.xcfilelist'), 'DerivedSources-input.xcfilelist')) || '';
const wkProtocolFiles = [...xc.matchAll(/\$\(PROJECT_DIR\)\/(UIProcess\/Automation\/protocol\/Bidi\w+\.json)/g)].map((m) => `Source/WebKit/${m[1]}`);
const wk = new Map();
const wkEvents = new Map();
for (const p of wkProtocolFiles) {
  const t = await tryFetch(`webkit-${WK_REV}`, raw(WK_REPO, WK_REV, p), path.basename(p));
  if (!t) continue;
  const j = JSON.parse(t);
  const mod = j.exposedAs || j.domain;
  const tl = t.split(/\r?\n/);
  const lineOfName = (n) => tl.findIndex((l) => l.includes(`"name": "${n}"`)) + 1;
  for (const c of j.commands || []) wk.set(`${mod}.${c.name}`, { file: p, line: lineOfName(c.name), condition: c.condition || j.condition });
  for (const e of j.events || []) wkEvents.set(`${mod}.${e.name}`, { file: p, line: lineOfName(e.name), condition: e.condition || j.condition });
}
// WebKit Automation protocol (the UI-process protocol safaridriver and WebKit's WebDriver drive)
const autoPath = 'Source/WebKit/UIProcess/Automation/Automation.json';
const autoText = await fetchCached(COLLECTOR, `webkit-${WK_REV}`, raw(WK_REPO, WK_REV, autoPath), 'Automation.json');
const autoLines = autoText.split(/\r?\n/);
const automationCommands = (JSON.parse(autoText).commands || []).map((c) => ({ name: c.name, line: autoLines.findIndex((l) => l.includes(`"name": "${c.name}"`)) + 1, ...(c.condition ? { condition: c.condition } : {}) }));
// WebKit WebDriver classic command table (Source/WebDriver/WebDriverService.cpp)
const wdsPath = 'Source/WebDriver/WebDriverService.cpp';
const wds = await fetchCached(COLLECTOR, `webkit-${WK_REV}`, raw(WK_REPO, WK_REV, wdsPath), 'WebDriverService.cpp');
const webkitClassic = [];
wds.split(/\r?\n/).forEach((l, i) => {
  const m = l.match(/\{\s*HTTPMethod::(\w+),\s*"([^"]+)",\s*&WebDriverService::(\w+)/);
  if (m) webkitClassic.push({ method: m[1].toUpperCase(), uriTemplate: m[2], handler: m[3], line: i + 1 });
});

// ---- merge ----
const all = new Set([...spec.keys(), ...fx.keys(), ...cr.keys(), ...fxEvents.keys(), ...crEvents.keys(), ...wk.keys(), ...wkEvents.keys()]);
const records = [];
for (const method of [...all].sort()) {
  const s = spec.get(method);
  const kind = s?.kind ?? (cr.has(method) || fx.has(method) ? 'command' : 'event');
  const f = kind === 'command' ? fx.get(method) : fxEvents.get(method);
  const c = kind === 'command' ? cr.get(method) : crEvents.get(method);
  const w = kind === 'command' ? wk.get(method) : wkEvents.get(method);
  const sources = [];
  if (s) sources.push({ kind: 'source', repo: s.repo, path: s.file, revision: s.rev, lines: String(s.line), checked: CHECKED });
  if (f) sources.push({ kind: 'source', repo: 'mozilla-firefox/firefox', path: f.file, revision: FX_TAG, lines: String(f.line), checked: CHECKED });
  if (c) sources.push({ kind: 'source', repo: 'chromium/src', path: c.file, revision: CR_TAG, lines: String(c.line), checked: CHECKED });
  if (w) sources.push({ kind: 'source', repo: WK_REPO, path: w.file, revision: WK_REV, lines: String(w.line), checked: CHECKED });
  records.push({
    id: method, module: method.split('.')[0], kind,
    spec: s ? s.spec : null,
    firefox: f ? (f.partialAt ? 'partial' : 'supported') : 'absent',
    ...(f?.partialAt ? { firefoxPartialLines: f.partialAt.map(String) } : {}),
    chromium: c ? (c.unsupported ? 'unsupported' : 'supported') : 'absent',
    webkit: w ? 'declared' : 'absent',
    ...(w?.condition ? { webkitCondition: w.condition } : {}),
    sources, review: 'draft',
  });
}
const modules = {};
for (const r of records) {
  const m = (modules[r.module] ||= { commands: 0, events: 0, specCommands: 0, firefox: 0, chromium: 0 });
  m[r.kind === 'command' ? 'commands' : 'events']++;
  if (r.kind === 'command' && r.spec) m.specCommands++;
  if (r.kind === 'command' && r.firefox !== 'absent') m.firefox++;
  if (r.kind === 'command' && r.chromium === 'supported') m.chromium++;
}
await writeRecords('emulation/bidi-support.json', {
  collector: COLLECTOR, revision: `firefox ${FX_TAG}; chromium ${CR_TAG} (chromium-bidi ${bidiVersion} @ ${bidiRevision})`, generated: CHECKED,
  specsRead: specRead, firefoxRootModules: rootFiles, chromiumBidi: { version: bidiVersion, revision: bidiRevision, vendoredAt: `chromium/src ${CR_TAG} third_party/chromium-bidi` },
  note: 'firefox "partial" = the root-module method throws UnsupportedOperationError for some arguments. Event support for Chromium is approximate: event names come from chromium-bidi protocol enums, not from emission sites. Commands present in only an implementation (goog:, moz:, autofill, digitalCredentials, ...) have spec: null unless one of the fetched specs defines them.',
  moduleSummary: modules,
  classicExtensionCommands: classic,
  webkit: { revision: WK_REV, note: 'webkit "declared" = the command is declared in WebKit\'s BiDi protocol JSON at the pinned WebKit tag behind ENABLE(WEBDRIVER_BIDI); whether shipping Safari/safaridriver exposes it needs a probe.', protocolFiles: wkProtocolFiles, classicCommands: { path: wdsPath, commands: webkitClassic }, automationProtocol: { path: autoPath, commands: automationCommands } },
  firefoxMarionetteCommands: { path: drvPath, revision: FX_TAG, commands: marionette },
}, records);
console.log(`bidi-support: ${records.length} methods; spec ${spec.size}, firefox ${fx.size} cmds/${fxEvents.size} events, chromium-bidi ${bidiVersion} ${cr.size} cmds`);
