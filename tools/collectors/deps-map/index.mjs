// deps-map collector (R7): component revisions per browser version.
// Chromium: DEPS + README.chromium (+ version headers in dep repos) at the pinned tag, and at Brave's Chromium tag.
// Firefox: moz.yaml / README files, NSS TAG-INFO, ICU uvernum.h, Skia milestone and Cargo.lock crates at the pinned tag.
// WebKit: Source/ThirdParty listing at the WebKit tag used by the other WebKit collectors (Safari mapping unconfirmed).
// Usage: node tools/collectors/deps-map/index.mjs
import { readFile } from 'node:fs/promises';
import * as yaml from 'js-yaml';
import { fetchCached, googlesource, raw, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'deps-map';
const DATE = '2026-12-20';
const PINS = JSON.parse(await readFile(new URL('../../../research/pins.json', import.meta.url), 'utf8'));
const CHROME_TAG = PINS.browsers.chrome.sourceTag;
const FX_TAG = PINS.browsers.firefox.sourceTag;
const BRAVE_TAG = PINS.browsers.brave.sourceTag;
export const WEBKIT_TAG = 'WebKit-7625.2.8.18.3'; // same tag as the webkit-prefs collector (R11/R2 notes); Safari mapping unconfirmed

const CR = 'chromium/chromium';
const FX = 'mozilla-firefox/firefox';

// ---------- Chromium ----------
function parseDeps(text) {
  const vars = {};
  const vstart = text.indexOf('\nvars = {');
  const vend = text.indexOf('\n}\n', vstart);
  for (const m of text.slice(vstart, vend).matchAll(/^\s*'([\w.\-]+)':\s*(?:Str\()?(?:'([^']*)'|"([^"]*)")\)?,/gm)) vars[m[1]] = m[2] ?? m[3];
  return { vars, text };
}
function depEntry({ vars, text }, depPath) {
  const key = `\n  '${depPath}':`;
  const i = text.indexOf(key);
  if (i < 0) return null;
  const rest = text.slice(i + key.length);
  const end = rest.search(/\n  '[^\n]*':|\n}\n/);
  let body = rest.slice(0, end < 0 ? undefined : end).split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+#.*$/, '')).join('\n');
  const urlM = body.match(/'url':\s*([\s\S]*?),\n/);
  if (urlM) body = urlM[1];
  const parts = [...body.matchAll(/Var\('([\w.\-]+)'\)|'([^']*)'/g)].map((m) => (m[1] ? vars[m[1]] ?? `{${m[1]}}` : m[2]));
  const s = parts.join('').replace(/\{([\w.\-]+)\}/g, (_, v) => vars[v] ?? `{${v}}`);
  const at = s.lastIndexOf('@');
  if (at < 0) return null;
  const lineNo = text.slice(0, i + 1).split('\n').length;
  return { url: s.slice(0, at), revision: s.slice(at + 1), line: lineNo };
}
function readmeFields(text) {
  const f = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^(Name|Short Name|Version|Revision|CPEPrefix|License|Date):\s*(.*)$/);
    if (m && !(m[1] in f)) f[m[1]] = m[2].trim();
    if (/^Description:/.test(line)) break;
  }
  return f;
}
function gsProject(url) { return url.replace(/^https:\/\/[^/]+\.googlesource\.com\//, '').replace(/\.git$/, ''); }
function gsHost(url) { return url.match(/^https:\/\/([^/]+)\//)?.[1]; }

const CHROMIUM_COMPONENTS = [
  { id: 'v8', dep: 'src/v8', file: { path: 'include/v8-version.h', parse: (t) => ['MAJOR_VERSION', 'MINOR_VERSION', 'BUILD_NUMBER', 'PATCH_LEVEL'].map((k) => t.match(new RegExp(`#define V8_${k}\\s+(\\d+)`))?.[1]).join('.') } },
  { id: 'skia', dep: 'src/third_party/skia', file: { path: 'include/core/SkMilestone.h', parse: (t) => `m${t.match(/#define SK_MILESTONE\s+(\d+)/)?.[1]}` } },
  { id: 'angle', dep: 'src/third_party/angle' },
  { id: 'dawn', dep: 'src/third_party/dawn' },
  { id: 'swiftshader', dep: 'src/third_party/swiftshader' },
  { id: 'harfbuzz', dep: 'src/third_party/harfbuzz/src', readme: 'third_party/harfbuzz/README.chromium' },
  { id: 'freetype', dep: 'src/third_party/freetype/src', readme: 'third_party/freetype/README.chromium' },
  { id: 'icu', dep: 'src/third_party/icu', depReadme: 'README.chromium' },
  { id: 'boringssl', dep: 'src/third_party/boringssl/src', readme: 'third_party/boringssl/README.chromium' },
  { id: 'quiche', dep: 'src/net/third_party/quiche/src' },
  { id: 'ffmpeg', dep: 'src/third_party/ffmpeg', depFile: { path: 'RELEASE', parse: (t) => t.trim() } },
  { id: 'dav1d', dep: 'src/third_party/dav1d/libdav1d', readme: 'third_party/dav1d/README.chromium', depFile: { path: 'meson.build', parse: (t) => t.match(/version\s*:\s*'([\d.]+)'/)?.[1] } },
  { id: 'libvpx', dep: 'src/third_party/libvpx/source/libvpx', readme: 'third_party/libvpx/README.chromium' },
  { id: 'libaom', dep: 'src/third_party/libaom/source/libaom', readme: 'third_party/libaom/README.chromium' },
  { id: 'opus', readme: 'third_party/opus/README.chromium' },
  { id: 'flac', dep: 'src/third_party/flac', depReadme: 'README.chromium' },
  { id: 'libwebp', dep: 'src/third_party/libwebp/src', readme: 'third_party/libwebp/README.chromium' },
  { id: 'crabbyavif', dep: 'src/third_party/crabbyavif/src', readme: 'third_party/crabbyavif/README.chromium' },
  { id: 'libjpeg-turbo', dep: 'src/third_party/libjpeg_turbo', depReadme: 'README.chromium' },
  { id: 'libpng', readme: 'third_party/libpng/README.chromium' },
  { id: 'zlib', readme: 'third_party/zlib/README.chromium' },
  { id: 'openh264', dep: 'src/third_party/openh264/src', readme: 'third_party/openh264/README.chromium' },
  { id: 'libyuv', dep: 'src/third_party/libyuv', depReadme: 'README.chromium' },
  { id: 'webrtc', dep: 'src/third_party/webrtc' },
  { id: 'devtools-frontend', dep: 'src/third_party/devtools-frontend/src' },
  { id: 'highway', dep: 'src/third_party/highway/src' },
  { id: 'wuffs', dep: 'src/third_party/wuffs/src' },
];
const CHROMIUM_CRATES = ['jxl', 'skrifa', 'read-fonts', 'png', 'fontations_ffi', 'qr_code', 'serde_json_lenient'];

function parseCargoLock(text, names) {
  const out = {};
  for (const block of text.split('\n[[package]]\n').slice(1)) {
    const name = block.match(/^name = "([^"]+)"/m)?.[1];
    if (!names.includes(name)) continue;
    const version = block.match(/^version = "([^"]+)"/m)?.[1];
    const source = block.match(/^source = "([^"]+)"/m)?.[1] ?? 'path (in-tree)';
    (out[name] ??= []).push({ version, source });
  }
  return out;
}

async function collectChromium(tag, browserKeys) {
  const depsText = await fetchCached(C, tag, raw(CR, tag, 'DEPS'), 'DEPS');
  const deps = parseDeps(depsText);
  const recs = [];
  for (const c of CHROMIUM_COMPONENTS) {
    const sources = [];
    const rec = { browser: browserKeys, family: 'chromium', engineTag: tag, component: c.id };
    if (c.dep) {
      const e = depEntry(deps, c.dep);
      if (e) {
        rec.repo = e.url; rec.revision = e.revision;
        sources.push({ kind: 'source', repo: 'chromium/src', path: 'DEPS', revision: tag, lines: String(e.line), checked: DATE });
      } else rec.status = 'dep-not-found';
    }
    if (c.readme) {
      try {
        const t = await fetchCached(C, tag, raw(CR, tag, c.readme), c.readme);
        const f = readmeFields(t);
        rec.readme = f;
        if (!rec.revision && f.Revision && f.Revision !== 'DEPS') rec.revision = f.Revision;
        sources.push({ kind: 'source', repo: 'chromium/src', path: c.readme, revision: tag, checked: DATE });
      } catch (e) { rec.readmeError = e.message; }
    }
    const fromDep = async (spec, label) => {
      if (!rec.repo || !/googlesource\.com/.test(rec.repo)) return null;
      const project = gsProject(rec.repo);
      const url = `https://${gsHost(rec.repo)}/${project}/+/${rec.revision}/${spec}?format=TEXT`;
      const t = await fetchCached(C, `${c.id}-${rec.revision}`, url, spec, { base64: true });
      sources.push({ kind: 'source', repo: `${gsHost(rec.repo)}/${project}`, path: spec, revision: rec.revision, checked: DATE });
      return t;
    };
    try {
      if (c.depReadme) rec.readme = readmeFields(await fromDep(c.depReadme));
      if (c.file) rec.version = c.file.parse(await fromDep(c.file.path));
      if (c.depFile) rec.upstreamVersion = c.depFile.parse(await fromDep(c.depFile.path));
    } catch (e) { rec.versionError = e.message; }
    if (!rec.version && rec.readme) {
      const v = rec.readme.Version;
      const cpe = rec.readme.CPEPrefix?.split(':')[4];
      rec.version = v && !/^(N\/A|master|0|DEPS)$/i.test(v) ? v : cpe && cpe !== '*' ? cpe : rec.upstreamVersion ?? null;
    }
    if (!rec.version && rec.upstreamVersion) rec.version = rec.upstreamVersion;
    if (rec.readme?.License) rec.licence = rec.readme.License;
    rec.version ??= null; rec.revision ??= null;
    rec.sources = sources.length ? sources : [{ kind: 'source', repo: 'chromium/src', path: 'DEPS', revision: tag, checked: DATE }];
    rec.review = 'draft';
    recs.push(rec);
  }
  // In-tree components and Rust crates
  recs.push({ browser: browserKeys, family: 'chromium', engineTag: tag, component: 'cronet', version: tag, revision: tag, note: 'In-tree (components/cronet); its version is the Chromium version', sources: [{ kind: 'source', repo: 'chromium/src', path: 'components/cronet/README.md', revision: tag, checked: DATE }], review: 'draft' });
  const lockPath = 'third_party/rust/chromium_crates_io/Cargo.lock';
  const crates = parseCargoLock(await fetchCached(C, tag, raw(CR, tag, lockPath), 'chromium_crates_io-Cargo.lock'), CHROMIUM_CRATES);
  for (const [name, vs] of Object.entries(crates)) {
    recs.push({ browser: browserKeys, family: 'chromium', engineTag: tag, component: `crate:${name}`, version: vs.map((v) => v.version).join(', '), cargo: vs, sources: [{ kind: 'source', repo: 'chromium/src', path: lockPath, revision: tag, checked: DATE }], review: 'draft' });
  }
  return recs;
}

// ---------- Firefox ----------
const FX_MOZYAML = {
  dav1d: 'media/libdav1d/moz.yaml', libvpx: 'media/libvpx/moz.yaml', opus: 'media/libopus/moz.yaml', libaom: 'media/libaom/moz.yaml',
  libwebp: 'media/libwebp/moz.yaml', 'libjpeg-turbo': 'media/libjpeg/moz.yaml', libpng: 'media/libpng/moz.yaml', libyuv: 'media/libyuv/moz.yaml',
  harfbuzz: 'gfx/harfbuzz/moz.yaml', angle: 'gfx/angle/moz.yaml', wgpu: 'gfx/wgpu_bindings/moz.yaml', freetype: 'modules/freetype2/moz.yaml',
};
const FX_CRATES = ['neqo-transport', 'neqo-http3', 'neqo-crypto', 'neqo-common', 'wgpu-core', 'wgpu-hal', 'wgpu-types', 'naga', 'style', 'selectors', 'cssparser', 'servo_arc', 'jxl', 'mp4parse', 'encoding_rs', 'icu_segmenter', 'icu_properties', 'icu_locale', 'skrifa', 'read-fonts', 'fontations'];

async function collectFirefox(tag, browserKeys) {
  const recs = [];
  const src = (p, lines) => ({ kind: 'source', repo: 'mozilla-firefox/firefox', path: p, revision: tag, ...(lines ? { lines } : {}), checked: DATE });
  for (const [id, p] of Object.entries(FX_MOZYAML)) {
    const y = yaml.load(await fetchCached(C, tag, raw(FX, tag, p), p));
    const o = y.origin ?? {};
    const rel = String(o.release ?? '');
    const relNoDate = rel.replace(/\(?\d{4}-\d{2}-\d{2}[T ][\d:.+\-]+\)?\.?/g, '').replace(/\b[0-9a-f]{7,40}\b/g, '');
    const version = relNoDate.match(/^\s*v?(\d+\.\d+(\.\d+)*)/)?.[1] ?? relNoDate.match(/(?:version|release|tag)\s+v?(\d+(?:\.\d+)+)/i)?.[1] ?? null;
    recs.push({ browser: browserKeys, family: 'gecko', engineTag: tag, component: id, version, release: rel, revision: o.revision ? String(o.revision) : null, repo: o.url ?? null, licence: Array.isArray(o.license) ? o.license.join(', ') : o.license ?? null, sources: [src(p)], review: 'draft' });
  }
  // NSS
  const nssTag = (await fetchCached(C, tag, raw(FX, tag, 'security/nss/TAG-INFO'), 'security/nss/TAG-INFO')).trim();
  const nssH = await fetchCached(C, tag, raw(FX, tag, 'security/nss/lib/nss/nss.h'), 'security/nss/lib/nss/nss.h');
  recs.push({ browser: browserKeys, family: 'gecko', engineTag: tag, component: 'nss', version: nssH.match(/#define NSS_VERSION\s+"([^"]+)"/)?.[1], revision: nssTag, licence: 'MPL-2.0', sources: [src('security/nss/TAG-INFO'), src('security/nss/lib/nss/nss.h')], review: 'draft' });
  // ICU
  const uv = await fetchCached(C, tag, raw(FX, tag, 'intl/icu/source/common/unicode/uvernum.h'), 'intl/icu/source/common/unicode/uvernum.h');
  recs.push({ browser: browserKeys, family: 'gecko', engineTag: tag, component: 'icu', version: uv.match(/#define U_ICU_VERSION\s+"([^"]+)"/)?.[1], revision: tag, note: 'Vendored in intl/icu; see research/os/icu-versions.json for data, CLDR and tzdata versions', sources: [src('intl/icu/source/common/unicode/uvernum.h')], review: 'draft' });
  // Skia (milestone from the vendored header; README_MOZILLA's hash line is stale)
  const skm = await fetchCached(C, tag, raw(FX, tag, 'gfx/skia/skia/include/core/SkMilestone.h'), 'gfx/skia/skia/include/core/SkMilestone.h');
  recs.push({ browser: browserKeys, family: 'gecko', engineTag: tag, component: 'skia', version: `m${skm.match(/#define SK_MILESTONE\s+(\d+)/)?.[1]}`, revision: null, note: 'Vendored copy; upstream commit not recorded in-tree (README_MOZILLA hash is stale)', sources: [src('gfx/skia/skia/include/core/SkMilestone.h')], review: 'draft' });
  // FFmpeg (ffvpx)
  const ff = await fetchCached(C, tag, raw(FX, tag, 'media/ffvpx/README_MOZILLA'), 'media/ffvpx/README_MOZILLA');
  recs.push({ browser: browserKeys, family: 'gecko', engineTag: tag, component: 'ffmpeg', version: ff.match(/FFmpeg release ([\d.]+)/)?.[1] ?? null, revision: null, note: 'ffvpx: the subset of FFmpeg Firefox vendors (media/ffvpx); system FFmpeg is also used on Linux', sources: [src('media/ffvpx/README_MOZILLA')], review: 'draft' });
  // SpiderMonkey is the Firefox tree itself
  recs.push({ browser: browserKeys, family: 'gecko', engineTag: tag, component: 'spidermonkey', version: PINS.browsers.firefox.stable, revision: tag, note: 'In-tree (js/src); mozjs crate releases track ESR, not every release', sources: [src('js/src/moz.build')], review: 'draft' });
  // Cargo.lock crates (neqo, wgpu, stylo crates, ...)
  const crates = parseCargoLock(await fetchCached(C, tag, raw(FX, tag, 'Cargo.lock'), 'Cargo.lock'), FX_CRATES);
  for (const [name, vs] of Object.entries(crates)) {
    recs.push({ browser: browserKeys, family: 'gecko', engineTag: tag, component: `crate:${name}`, version: vs.map((v) => v.version).join(', '), cargo: vs, sources: [src('Cargo.lock')], review: 'draft' });
  }
  return recs;
}

// ---------- WebKit ----------
async function collectWebKit(tag) {
  // The GitHub contents API is rate-limited for anonymous use; the tree page embeds the same listing as JSON.
  const html = await fetchCached(C, tag, `https://github.com/WebKit/WebKit/tree/${tag}/Source/ThirdParty`, 'ThirdParty-tree.html');
  const dirs = [...new Set([...html.matchAll(/"name":"([^"]+)","path":"Source\/ThirdParty\/[^"]+","contentType":"directory"/g)].map((m) => m[1]))].sort();
  const src = (p) => ({ kind: 'source', repo: 'WebKit/WebKit', path: p, revision: tag, checked: DATE });
  const recs = [{ browser: ['safari (unconfirmed)'], family: 'webkit', engineTag: tag, component: 'Source/ThirdParty', version: null, entries: dirs, note: 'Directory listing. JavaScriptCore is in-tree (Source/JavaScriptCore). On Apple platforms ICU, networking (CFNetwork/Network.framework) and most media decoders come from the OS, so their versions follow the macOS/iOS release, not this tag. The ThirdParty skia copy is used by the GTK/WPE ports, not by Safari.', sources: [src('Source/ThirdParty')], review: 'draft' }];
  const tryGet = async (p) => { try { return await fetchCached(C, tag, raw('WebKit/WebKit', tag, p), p); } catch { return null; } };
  const skm = await tryGet('Source/ThirdParty/skia/include/core/SkMilestone.h');
  if (skm) recs.push({ browser: ['webkitgtk/wpe (not Safari)'], family: 'webkit', engineTag: tag, component: 'skia', version: `m${skm.match(/#define SK_MILESTONE\s+(\d+)/)?.[1]}`, revision: null, sources: [src('Source/ThirdParty/skia/include/core/SkMilestone.h')], review: 'draft' });
  const dv = await tryGet('Source/ThirdParty/dav1d/meson.build');
  if (dv) recs.push({ browser: ['safari (unconfirmed)'], family: 'webkit', engineTag: tag, component: 'dav1d', version: dv.match(/version\s*:\s*'([\d.]+)'/)?.[1] ?? null, revision: null, sources: [src('Source/ThirdParty/dav1d/meson.build')], review: 'draft' });
  return recs;
}

// Brave's Chromium tag comes from brave-core package.json
const bravePkg = JSON.parse(await fetchCached(C, BRAVE_TAG, raw('brave/brave-core', BRAVE_TAG, 'package.json'), 'brave-core-package.json'));
const braveChromium = bravePkg.config.projects.chrome.tag;

let records = [];
const chromeRecs = await collectChromium(CHROME_TAG, ['chrome-159']);
// Edge publishes no Chromium base build; record it as Chromium 159 at the Chrome pin with status unverified.
for (const r of chromeRecs) r.browser.push('edge-159 (unverified: Edge does not publish its exact Chromium build)');
records.push(...chromeRecs);
if (braveChromium !== CHROME_TAG) {
  const braveRecs = await collectChromium(braveChromium, ['brave-1.101']);
  for (const r of braveRecs) r.sources.push({ kind: 'source', repo: 'brave/brave-core', path: 'package.json', revision: BRAVE_TAG, checked: DATE });
  records.push(...braveRecs);
} else for (const r of chromeRecs) r.browser.push('brave-1.101');
records.push(...(await collectFirefox(FX_TAG, ['firefox-162'])));
try { records.push(...(await collectWebKit(WEBKIT_TAG))); } catch (e) { console.warn('webkit:', e.message); }

records.sort((a, b) => a.family.localeCompare(b.family) || a.engineTag.localeCompare(b.engineTag) || a.component.localeCompare(b.component));
const out = await writeRecords('components/deps-map.json', { collector: C, revision: { chromium: CHROME_TAG, braveChromium, firefox: FX_TAG, webkit: WEBKIT_TAG }, generated: DATE }, records);
console.log('wrote', out, records.length, 'records');
for (const r of records) console.log(r.engineTag.padEnd(26), r.component.padEnd(22), String(r.version).padEnd(24), r.revision ?? '', r.status ?? r.versionError ?? '');
