// wpt-map collector (track R1, plans/01-research.md).
//
// Maps every record of research/specs/_generated/spec-values.json to the web-platform-tests
// directories and files that test it, at a pinned WPT commit:
//   1. Directories: the spec's WPT test paths from browser-specs (via webref ed/index.json, already in
//      the spec-values output), plus the documented overrides below for specs that list none; each
//      directory is checked against the WPT MANIFEST.json of the pinned release.
//   2. idlharness files in those directories (they test existence, exposure and IDL types of every member).
//   3. Filename matches: test files in those directories whose file name contains the member name
//      (as written or kebab-cased). Generic names of three characters or fewer are not filename-matched.
//   4. Text matches: for scopes of at most TEXT_SCOPE_MAX test files, every test source file is
//      downloaded once (cached) and searched for the member name as a whole word.
//   5. Non-WPT suites (WebGPU CTS, Khronos WebGL conformance, test262) are recorded as suite paths,
//      each verified to exist on raw.githubusercontent.com at a pinned commit.
//
// Inputs: WPT release merge_pr_66954 (MANIFEST-59538cb1….json.gz, a GitHub release asset), WPT test
// files at that commit and suite files at pinned commits from raw.githubusercontent.com.
// Output: research/specs/_generated/wpt-map.json
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { CACHE, RESEARCH, fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const WPT_RELEASE = 'merge_pr_66954';
const WPT_SHA = '59538cb103a2bfbd676a27ef806cc7ee7706107e';
const TEXT_SCOPE_MAX = 40;
const GENERATED = '2026-12-20';
// Pinned commits of the non-WPT suites: `git ls-remote https://github.com/<repo> HEAD` on 2026-12-20.
const SUITES = {
  test262: { repo: 'tc39/test262', sha: '2d7b22ad527737bf5017469aacffb5fa7ba19c60' },
  cts: { repo: 'gpuweb/cts', sha: '4bb3570b7ec5a0b76926627fd6ac1a07c437b718' },
  webgl: { repo: 'KhronosGroup/WebGL', sha: '39443210f7f81db4773eb104facadfb85d05dfa4' },
};

// Specs whose browser-specs entry lists no WPT test path, mapped to the WPT directory that tests them.
const SPEC_DIR_OVERRIDES = {
  'device-memory': ['device-memory'],
  bluetooth: ['bluetooth'],
  geolocation: ['geolocation'],
  gpc: ['gpc'],
  hid: ['webhid'],
  serial: ['serial'],
  'speech-api': ['speech-api'],
  usb: ['webusb'],
  webgl1: ['webgl'],
  webgl2: ['webgl'],
  WEBGL_debug_renderer_info: ['webgl'],
  webgpu: ['webgpu'],
};
// Narrower text-search scopes for groups defined in very large specs (HTML).
const GROUP_SCOPES = {
  'hardware-concurrency': [{ dir: 'html/webappapis/system-state-and-capabilities' }, { dir: 'workers', filter: /navigator/i }],
  'navigator-id': [{ dir: 'html/webappapis/system-state-and-capabilities' }, { dir: 'workers', filter: /navigator/i }],
  'navigator-language': [{ dir: 'html/webappapis/system-state-and-capabilities' }, { dir: 'workers', filter: /navigator/i }],
  'navigator-settings': [{ dir: 'html/webappapis/system-state-and-capabilities' }, { dir: 'workers', filter: /navigator/i }],
  'hr-time': [{ dir: 'hr-time' }, { dir: 'html/webappapis/animation-frames' }],
  webdriver: [{ dir: 'html/webappapis/system-state-and-capabilities' }, { dir: 'webdriver/tests/classic/navigator' }],
};
// Directories that test a group or interface but that neither the spec's paths nor filenames reveal.
const RECORD_DIRS = {
  'CanvasRenderingContext2D.measureText()': ['html/canvas/element/text', 'html/canvas/offscreen/text'],
  TextMetrics: ['html/canvas/element/text', 'html/canvas/offscreen/text'],
  'CanvasRenderingContext2D.getImageData()': ['html/canvas/element/pixel-manipulation', 'html/canvas/offscreen/pixel-manipulation'],
  'HTMLCanvasElement.toDataURL()': ['html/semantics/embedded-content/the-canvas-element'],
  'HTMLCanvasElement.toBlob()': ['html/semantics/embedded-content/the-canvas-element'],
  'window.requestAnimationFrame()': ['html/webappapis/animation-frames'],
};

// Suite files outside WPT (file level, so existence can be checked on raw.githubusercontent.com
// without the rate-limited GitHub API), keyed by record id, interface or spec shortname.
const T262 = (d) => [{ suite: 'test262', paths: [`${d}/name.js`] }];
const OTHER_SUITES = {
  webgpu: [{ suite: 'cts', paths: ['src/webgpu/api/operation/adapter/requestAdapter.spec.ts', 'src/webgpu/api/operation/adapter/info.spec.ts', 'src/webgpu/idl/exposed.html.ts'] }],
  GPUSupportedLimits: (r) => [{ suite: 'cts', paths: [`src/webgpu/api/validation/capability_checks/limits/${r.member}.spec.ts`] }],
  webgl1: [{ suite: 'webgl', paths: ['sdk/tests/conformance/state/gl-get-calls.html', 'sdk/tests/conformance/extensions/get-extension.html'] }],
  'WebGLRenderingContext.getShaderPrecisionFormat()': [{ suite: 'webgl', paths: ['sdk/tests/conformance/misc/shader-precision-format.html'] }],
  WebGLShaderPrecisionFormat: [{ suite: 'webgl', paths: ['sdk/tests/conformance/misc/shader-precision-format.html'] }],
  'WebGLRenderingContext.getContextAttributes()': [{ suite: 'webgl', paths: ['sdk/tests/conformance/context/context-attributes-alpha-depth-stencil-antialias.html'] }],
  webgl2: [{ suite: 'webgl', paths: ['sdk/tests/conformance2/state/gl-get-calls.html'] }],
  WEBGL_debug_renderer_info: [{ suite: 'webgl', paths: ['sdk/tests/conformance/extensions/webgl-debug-renderer-info.html'] }],
  'Intl.DateTimeFormat.prototype.resolvedOptions()': T262('test/intl402/DateTimeFormat/prototype/resolvedOptions'),
  'Intl.DateTimeFormat()': T262('test/intl402/DateTimeFormat'),
  'Date.prototype.getTimezoneOffset()': T262('test/built-ins/Date/prototype/getTimezoneOffset'),
  'Date.prototype.toString()': T262('test/built-ins/Date/prototype/toString'),
  'Intl.Locale.prototype.getWeekInfo()': T262('test/intl402/Locale/prototype/getWeekInfo'),
  'Intl.Locale.prototype.getHourCycles()': T262('test/intl402/Locale/prototype/getHourCycles'),
  'Intl.supportedValuesOf()': T262('test/intl402/Intl/supportedValuesOf'),
};


async function downloadBinary(name, url) {
  const dir = path.join(CACHE, 'wpt-map', WPT_SHA);
  const file = path.join(dir, name);
  if (existsSync(file)) return readFile(file);
  await mkdir(dir, { recursive: true });
  const res = await fetch(url, { headers: { 'user-agent': 'devicelab-research-collector' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(file, buf);
  return buf;
}

async function suiteFileExists(repo, sha, p) {
  try {
    await fetchCached('wpt-map', `${repo.replace('/', '__')}@${sha}`, raw(repo, sha, p), p.replace(/\//g, '__'));
    return true;
  } catch (e) {
    if (/^404/.test(e.message)) return false;
    throw e;
  }
}

// ---------- manifest ----------
const gz = await downloadBinary(`MANIFEST-${WPT_SHA}.json.gz`, `https://github.com/web-platform-tests/wpt/releases/download/${WPT_RELEASE}/MANIFEST-${WPT_SHA}.json.gz`);
const manifest = JSON.parse(zlib.gunzipSync(gz));
const tests = []; // { type, path }
(function walkAll() {
  const walk = (type, node, pre) => {
    for (const [k, v] of Object.entries(node)) {
      const p = pre ? `${pre}/${k}` : k;
      if (Array.isArray(v)) tests.push({ type, path: p });
      else walk(type, v, p);
    }
  };
  for (const [type, node] of Object.entries(manifest.items)) if (type !== 'support') walk(type, node, '');
})();
tests.sort((a, b) => a.path.localeCompare(b.path));
const under = (dir) => tests.filter((t) => t.path.startsWith(`${dir}/`) || t.path === dir);
const dirExists = (dir) => under(dir).length > 0;

const spec = JSON.parse(await readFile(path.join(RESEARCH, 'specs', '_generated', 'spec-values.json'), 'utf8'));

const kebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const textCache = new Map();
let fetched = 0;
async function text(p) {
  if (textCache.has(p)) return textCache.get(p);
  const t = await fetchCached('wpt-map', WPT_SHA, raw('web-platform-tests/wpt', WPT_SHA, p), p.replace(/\//g, '__'));
  fetched++;
  textCache.set(p, t);
  return t;
}

const out = [];
const suiteChecks = new Map();
for (const r of spec.records) {
  const s = r.spec;
  const member = r.kind === 'media-feature' ? r.member : r.kind === 'ecmascript' || r.kind === 'idl-interface' ? null : r.member;
  let dirs = [];
  if (s.testRepository === 'https://github.com/web-platform-tests/wpt') dirs = s.testPaths || [];
  if (SPEC_DIR_OVERRIDES[s.shortname]) dirs = [...new Set([...dirs, ...SPEC_DIR_OVERRIDES[s.shortname]])];
  const missingDirs = dirs.filter((d) => !dirExists(d));
  dirs = dirs.filter(dirExists);
  // HTML spans many directories; for HTML records only keep the directories a scope or a file match points to.
  const scopes = GROUP_SCOPES[r.group] || dirs.map((dir) => ({ dir }));
  const files = new Map(); // path -> Set(match kinds)
  const add = (p, kind) => { if (!files.has(p)) files.set(p, new Set()); files.get(p).add(kind); };

  const pool = dirs.flatMap(under);
  for (const t of pool) if (/(^|\/)idlharness[^/]*$/.test(t.path) && (r.kind !== 'ecmascript')) add(t.path, 'idlharness');
  const token = member || (r.kind === 'idl-interface' ? r.interface : null);
  // Filename matches: in HTML only inside the group's scopes; generic short member names (< 8 chars,
  // e.g. width, label, level) only count when the file name also names the interface or global.
  if (token && token.length > 3) {
    const tokens = [token.toLowerCase(), kebab(token)];
    const owner = r.id.split('.')[0].replace(/\(\)$/, '');
    const ownerTokens = [owner.toLowerCase(), kebab(owner)];
    const filePool = s.shortname === 'html' ? scopes.flatMap((sc) => under(sc.dir).filter((t) => !sc.filter || sc.filter.test(t.path))) : pool;
    for (const t of filePool) {
      const base = t.path.split('/').pop().toLowerCase();
      if (!tokens.some((k) => base.includes(k))) continue;
      if (r.kind !== 'media-feature' && token.length < 8 && !ownerTokens.some((k) => base.includes(k))) continue;
      add(t.path, 'filename');
    }
  }
  let textSearched = [];
  if (token && r.kind !== 'media-feature') {
    const re = new RegExp(`\\b${token.replace(/[-]/g, '\\-')}\\b`);
    for (const sc of scopes) {
      const scopeTests = under(sc.dir).filter((t) => !sc.filter || sc.filter.test(t.path));
      if (!scopeTests.length || scopeTests.length > TEXT_SCOPE_MAX) continue;
      textSearched.push(sc.dir + (sc.filter ? ` (files matching ${sc.filter})` : ''));
      for (const t of scopeTests) {
        if (!/\.(html?|xhtml|svg|js|py)$/.test(t.path)) continue;
        let body;
        try { body = await text(t.path); } catch { continue; }
        if (re.test(body)) add(t.path, 'text');
      }
    }
  }
  // Keep only directories with a matched file for HTML (too broad otherwise); keep all spec dirs elsewhere.
  let wptDirs = dirs;
  if (s.shortname === 'html') {
    for (const [p, k] of files) if (k.has('idlharness') && k.size === 1) files.delete(p);
    const matched = [...files.keys()];
    wptDirs = [...new Set([...scopes.map((x) => x.dir).filter((d) => matched.some((p) => p.startsWith(`${d}/`))),
      ...matched.map((p) => p.split('/').slice(0, -1).join('/'))])].sort();
    const html = tests.filter((t) => t.path === 'html/dom/idlharness.https.html' || t.path === 'html/dom/idlharness.worker.js');
    for (const t of html) add(t.path, 'idlharness');
    if (html.length) wptDirs = [...new Set([...wptDirs, 'html/dom'])].sort();
  }

  for (const d of [...(RECORD_DIRS[r.id] || []), ...(RECORD_DIRS[r.interface] || [])]) {
    if (dirExists(d)) wptDirs = [...new Set([...wptDirs, d])].sort();
    else missingDirs.push(d);
  }

  const other = [];
  const suiteList = [OTHER_SUITES[r.id], OTHER_SUITES[r.interface], OTHER_SUITES[s.shortname]]
    .flatMap((x) => (typeof x === 'function' ? x(r) : x || []));
  for (const o of suiteList) {
    const suite = SUITES[o.suite];
    for (const p of o.paths) {
      const key = `${suite.repo}@${suite.sha}:${p}`;
      if (!suiteChecks.has(key)) suiteChecks.set(key, await suiteFileExists(suite.repo, suite.sha, p));
      if (!other.some((x) => x.repo === suite.repo && x.path === p)) other.push({ repo: suite.repo, revision: suite.sha, path: p, exists: suiteChecks.get(key) });
    }
  }

  out.push({
    id: r.id,
    group: r.group,
    spec: s.shortname,
    wptDirs: wptDirs.map((d) => `${d}/`),
    missingDirs,
    files: [...files].map(([p, k]) => ({ path: p, match: [...k].sort() })).sort((a, b) => a.path.localeCompare(b.path)),
    textSearched,
    otherSuites: other,
    sources: [
      { kind: 'dataset', name: 'web-platform-tests MANIFEST.json', version: `${WPT_RELEASE} (${WPT_SHA})`, url: `https://github.com/web-platform-tests/wpt/releases/tag/${WPT_RELEASE}`, retrieved: GENERATED },
      ...other.map((o) => ({ kind: 'source', repo: o.repo, path: o.path, revision: o.revision, checked: GENERATED })),
    ],
    review: 'draft',
  });
}

const file = await writeRecords('specs/_generated/wpt-map.json', {
  collector: 'wpt-map',
  revision: `web-platform-tests/wpt@${WPT_SHA} (${WPT_RELEASE})`,
  generated: GENERATED,
  manifest: { release: WPT_RELEASE, sha: WPT_SHA, asset: `MANIFEST-${WPT_SHA}.json.gz`, version: manifest.version, testFiles: tests.length },
  suites: Object.fromEntries(Object.entries(SUITES).map(([k, v]) => [k, { repo: v.repo, revision: v.sha }])),
  method: 'spec WPT paths from browser-specs (webref index) + overrides; idlharness files; filename match on member name; whole-word text search in scopes of <= 40 test files; non-WPT suite files verified on raw.githubusercontent.com at pinned commits',
}, out);
console.log(`wpt-map: ${out.length} records, ${fetched} test files searched (downloaded once into .cache, then cached) -> ${file}`);
const none = out.filter((x) => !x.wptDirs.length && !x.otherSuites.some((o) => o.exists));
console.log(`records with no test location: ${none.length}`, none.map((x) => x.id).join(', '));
