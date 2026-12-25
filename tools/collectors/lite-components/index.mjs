// lite-components generator (R7): writes research/components/<name>.json for every lite-mode component from
// research/components/deps-map.json (version maps), upstream licence files at the pinned revision, and the
// upstream prebuilt-binary evidence listed below (release asset pages). Platforms without a matching upstream
// binary are "needs-build" until the build spikes run.
// Usage: node tools/collectors/lite-components/index.mjs   (run deps-map first)
import { readFile } from 'node:fs/promises';
import { fetchCached, RESEARCH, stableStringify } from '../lib/fetch-cached.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const C = 'lite-components';
const DATE = '2026-12-20';
const deps = JSON.parse(await readFile(path.join(RESEARCH, 'components', 'deps-map.json'), 'utf8'));
const PLATFORMS = ['win-x64', 'win-arm64', 'mac-x64', 'mac-arm64', 'linux-x64', 'linux-arm64', 'linux-x64-musl', 'linux-arm64-musl'];
const M1 = { chromium: ['chrome-159', 'edge-159', 'brave-1.101'], gecko: ['firefox-162'] };

function spdxOf(text) {
  const t = text.replace(/\s+/g, ' ');
  const hits = [];
  if (/Apache License,? Version 2\.0/i.test(t)) hits.push('Apache-2.0');
  if (/Mozilla Public License,? (Version|v\.?) ?2\.0/i.test(t)) hits.push('MPL-2.0');
  if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(t)) hits.push('LGPL');
  if (/Permission is hereby granted, free of charge/i.test(t)) hits.push('MIT');
  if (/Redistribution and use in source and binary forms/i.test(t)) hits.push(/Neither the name|names of its contributors/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause');
  return [...new Set(hits)];
}
async function gsLicence(component, repoUrl, rev, files = ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'COPYING']) {
  const host = repoUrl.match(/^https:\/\/([^/]+)\//)[1];
  const project = repoUrl.replace(/^https:\/\/[^/]+\//, '').replace(/\.git$/, '');
  for (const f of files) {
    try {
      const t = await fetchCached(C, `${component}-${rev}`, `https://${host}/${project}/+/${rev}/${f}?format=TEXT`, f, { base64: true });
      return { spdx: spdxOf(t).join(' AND ') || 'unrecognised', file: f, source: { kind: 'source', repo: `${host}/${project}`, path: f, revision: rev, checked: DATE } };
    } catch { /* try next */ }
  }
  return null;
}
const depRec = (family, component, browserPrefix) => deps.records.find((r) => r.family === family && r.component === component && r.browser.some((b) => b.startsWith(browserPrefix)));

function versionMap(family, component) {
  const map = {}; const sources = [];
  if (family === 'chromium') {
    const chrome = depRec('chromium', component, 'chrome-159');
    const brave = depRec('chromium', component, 'brave-1.101');
    if (chrome) {
      map['chrome-159'] = { version: chrome.version, revision: chrome.revision, engineTag: chrome.engineTag };
      map['edge-159'] = { version: chrome.version, revision: chrome.revision, engineTag: chrome.engineTag, status: 'unverified', note: 'Edge does not publish its Chromium build; assumed Chromium 159 at the Chrome pin' };
      sources.push(...chrome.sources);
    }
    if (brave) { map['brave-1.101'] = { version: brave.version, revision: brave.revision, engineTag: brave.engineTag }; sources.push(...brave.sources.slice(-1)); }
  }
  if (family === 'gecko') {
    const fx = depRec('gecko', component, 'firefox-162');
    if (fx) { map['firefox-162'] = { version: fx.version, revision: fx.revision, engineTag: fx.engineTag }; sources.push(...fx.sources); }
  }
  return { map, sources };
}
const allNeedsBuild = () => Object.fromEntries(PLATFORMS.map((p) => [p, 'needs-build']));

// Upstream binaries found on release pages (2026-12-20). They match a browser version only where stated.
const PREBUILT = {
  v8: { project: 'denoland/rusty_v8', release: 'v158.1.0', url: 'https://github.com/denoland/rusty_v8/releases/expanded_assets/v158.1.0', v8Version: '15.8.62.23', targets: { 'win-x64': 'x86_64-pc-windows-msvc', 'win-arm64': 'aarch64-pc-windows-msvc', 'mac-x64': 'x86_64-apple-darwin', 'mac-arm64': 'aarch64-apple-darwin', 'linux-x64': 'x86_64-unknown-linux-gnu', 'linux-arm64': 'aarch64-unknown-linux-gnu', 'linux-x64-musl': 'x86_64-unknown-linux-musl', 'linux-arm64-musl': 'aarch64-unknown-linux-musl' }, matches: 'none of the M1 set: rusty_v8 v158.1.0 embeds V8 15.8.62.23 (README) while Chrome 159 uses V8 15.9.128.73; a rusty_v8 build against V8 15.9 is needed', extraSource: { kind: 'source', repo: 'denoland/rusty_v8', path: 'README.md', revision: 'v158.1.0', checked: DATE } },
  spidermonkey: { project: 'servo/mozjs', release: 'mozjs-sys-v153.9.0-0', url: 'https://github.com/servo/mozjs/releases/expanded_assets/mozjs-sys-v153.9.0-0', targets: { 'win-x64': 'x86_64-pc-windows-msvc', 'win-arm64': 'aarch64-pc-windows-msvc', 'mac-x64': 'x86_64-apple-darwin', 'mac-arm64': 'aarch64-apple-darwin', 'linux-x64': 'x86_64-unknown-linux-gnu', 'linux-arm64': 'aarch64-unknown-linux-gnu' }, matches: 'Firefox ESR 153.9 only (mozjs-sys version 153.9.0-0); Firefox 162 needs a build from the FIREFOX_162_0_1_RELEASE tree', extraSource: { kind: 'source', repo: 'servo/mozjs', path: 'mozjs-sys/Cargo.toml', revision: '5aac663ffd4df18d61f4b2cb9f9b19552d58eb0e', checked: DATE } },
  dawn: { project: 'google/dawn', release: 'v20261218.113410', url: 'https://github.com/google/dawn/releases/expanded_assets/v20261218.113410', targets: { 'win-x64': 'windows-latest', 'mac-x64': 'macos-15-intel', 'mac-arm64': 'macos-latest', 'linux-x64': 'ubuntu-latest' }, matches: 'Dawn tip 3ccc7b5f11c6c27abf73da9740ee0e2210f41c84, not the Chromium 159 DEPS revision; useful for the M0 spike only' },
  wgpu: { project: 'gfx-rs/wgpu-native', release: 'v29.0.1.1', url: 'https://github.com/gfx-rs/wgpu-native/releases/expanded_assets/v29.0.1.1', targets: { 'win-x64': 'windows-x86_64-msvc', 'win-arm64': 'windows-aarch64-msvc', 'mac-x64': 'macos-x86_64', 'mac-arm64': 'macos-aarch64', 'linux-x64': 'linux-x86_64', 'linux-arm64': 'linux-aarch64' }, matches: 'wgpu 29.x; Firefox 162 vendors wgpu-core 30.0.0 (Cargo.lock), so it needs a build of wgpu-native or Firefox\'s wgpu_bindings at the moz.yaml revision' },
  cronet: { project: 'Google Maven org.chromium.net', release: '500.1.0', url: 'https://dl.google.com/android/maven2/org/chromium/net/group-index.xml', targets: {}, matches: 'Android-only artifacts with a version line unrelated to Chrome 159; desktop needs a build' },
};

// Curated component table. binding/role restate plans/01-research.md R7 and plans/05-lite-engine.md (design, not evidence).
const COMPONENTS = [
  { component: 'v8', families: ['chromium'], role: 'JavaScript engine', binding: 'rusty_v8 (Rust) out of process, exposed to Node.js over IPC', deps: [['chromium', 'v8']], licenceFrom: 'gs' },
  { component: 'spidermonkey', families: ['gecko'], role: 'JavaScript engine', binding: 'mozjs crate (Rust) out of process', deps: [['gecko', 'spidermonkey']], licence: { spdx: 'MPL-2.0', note: 'Firefox tree licence' } },
  { component: 'javascriptcore', families: ['webkit'], role: 'JavaScript engine', binding: 'JavaScriptCore C API in a macOS helper (system framework) or a WebKit-tree build elsewhere', deps: [], licence: { spdx: 'LGPL-2.0-or-later AND BSD-2-Clause', status: 'unverified', note: 'JavaScriptCore files carry LGPL and BSD headers; not checked file by file' }, platformsOverride: { 'mac-x64': 'os-component', 'mac-arm64': 'os-component' }, note: 'Safari is outside the M1 set; no version map is required for R7.2.' },
  { component: 'icu', families: ['chromium', 'gecko'], role: 'Intl, segmentation, bidi', binding: 'linked into each JS engine build; data file per browser version (see research/os/icu-versions.json)', deps: [['chromium', 'icu'], ['gecko', 'icu']] },
  { component: 'stylo', families: ['chromium', 'gecko', 'webkit'], role: 'Style system', binding: 'Rust crate (servo/stylo) compiled into the lite engine addon (napi-rs)', deps: [['gecko', 'crate:style']], fixed: { version: 'stylo v0.26.0', revision: 'f8f9c17694db43ca9fa87c167ff2b0e482ddc846' }, licence: { spdx: 'MPL-2.0', note: 'declared in style/Cargo.toml (research/components/prior-art.json)' }, note: 'Firefox profiles can use the in-tree style crate at the Firefox tag; Chromium/WebKit profiles use the standalone stylo crates with their own UA sheets.' },
  { component: 'taffy', families: ['chromium', 'gecko', 'webkit'], role: 'Flexbox/grid/block layout', binding: 'Rust crate in the lite engine addon', deps: [], fixed: { version: 'v0.17.0', revision: 'c74da34971bf2dceb597dedb937e7dbbf83a96dc' }, licence: { spdx: 'MIT', note: 'research/components/prior-art.json' } },
  { component: 'harfbuzz', families: ['chromium', 'gecko'], role: 'Text shaping', binding: 'C library linked into the lite engine addon', deps: [['chromium', 'harfbuzz'], ['gecko', 'harfbuzz']] },
  { component: 'freetype', families: ['chromium', 'gecko'], role: 'Font rasterisation (Linux, Android; Chromium also uses Fontations/skrifa)', binding: 'via Skia', deps: [['chromium', 'freetype'], ['gecko', 'freetype']] },
  { component: 'skia', families: ['chromium', 'gecko'], role: 'Paint, Canvas 2D, glyph cache (SkStrikeServer/SkStrikeClient)', binding: 'C++ library behind a C shim, napi-rs addon', deps: [['chromium', 'skia'], ['gecko', 'skia']], licenceFrom: 'gs' },
  { component: 'angle', families: ['chromium', 'gecko'], role: 'WebGL on D3D11/Metal/Vulkan/GL', binding: 'EGL/GLES C API in the GPU helper', deps: [['chromium', 'angle'], ['gecko', 'angle']], licenceFrom: 'gs' },
  { component: 'swiftshader', families: ['chromium'], role: 'Software Vulkan for headless WebGL/WebGPU fallback', binding: 'ICD loaded by ANGLE/Dawn', deps: [['chromium', 'swiftshader']], licenceFrom: 'gs' },
  { component: 'dawn', families: ['chromium'], role: 'WebGPU for Chromium profiles', binding: 'webgpu.h C API in process; dawn_wire to the render farm', deps: [['chromium', 'dawn']], licenceFrom: 'gs' },
  { component: 'wgpu', families: ['gecko'], role: 'WebGPU for Firefox profiles', binding: 'wgpu-core/wgpu-native C API', deps: [['gecko', 'wgpu']] },
  { component: 'cronet', families: ['chromium'], role: 'Chromium network stack', binding: 'Cronet native C API (in-tree components/cronet)', deps: [['chromium', 'cronet']], licence: { spdx: 'BSD-3-Clause', note: 'chromium/src LICENSE (research/components/prior-art.json chromium-test-server record)' } },
  { component: 'boringssl', families: ['chromium'], role: 'TLS for Chromium profiles (inside Cronet)', binding: 'linked into Cronet', deps: [['chromium', 'boringssl']] },
  { component: 'quiche', families: ['chromium'], role: 'QUIC/HTTP3 for Chromium profiles (inside Cronet)', binding: 'linked into Cronet', deps: [['chromium', 'quiche']], licenceFrom: 'gs' },
  { component: 'neqo', families: ['gecko'], role: 'QUIC/HTTP3 for Firefox profiles', binding: 'Rust crates (neqo-transport/neqo-http3) with NSS', deps: [['gecko', 'crate:neqo-transport']], licence: { spdx: 'MIT OR Apache-2.0', status: 'unverified', note: 'not re-read at the vendored version in this pass' } },
  { component: 'nss', families: ['gecko'], role: 'TLS and certificates for Firefox profiles', binding: 'C library used by neqo and the Necko-equivalent fetch path', deps: [['gecko', 'nss']] },
  { component: 'ffmpeg', families: ['chromium', 'gecko'], role: 'Audio/video decoding (libavcodec)', binding: 'C library in the media helper', deps: [['chromium', 'ffmpeg'], ['gecko', 'ffmpeg']], licence: { spdx: 'BSD-2-Clause, BSD-3-Clause, ISC, LGPL-2.1, MIT', note: 'License field of Chromium third_party/ffmpeg README.chromium at the DEPS revision; Firefox media/ffvpx licence not re-read in this pass', status: 'partial' } },
  { component: 'dav1d', families: ['chromium', 'gecko'], role: 'AV1 decoding', binding: 'C library in the media helper', deps: [['chromium', 'dav1d'], ['gecko', 'dav1d']] },
  { component: 'libaom', families: ['chromium', 'gecko'], role: 'AV1 encoding (WebRTC/WebCodecs)', binding: 'C library in the media helper', deps: [['chromium', 'libaom'], ['gecko', 'libaom']] },
  { component: 'libvpx', families: ['chromium', 'gecko'], role: 'VP8/VP9', binding: 'C library in the media helper', deps: [['chromium', 'libvpx'], ['gecko', 'libvpx']] },
  { component: 'opus', families: ['chromium', 'gecko'], role: 'Opus audio', binding: 'C library in the media helper', deps: [['chromium', 'opus'], ['gecko', 'opus']] },
  { component: 'flac', families: ['chromium'], role: 'FLAC audio (Chromium; Firefox decodes FLAC through ffvpx)', binding: 'C library in the media helper', deps: [['chromium', 'flac']] },
  { component: 'avif', families: ['chromium'], role: 'AVIF images (Chromium uses CrabbyAvif; Firefox uses dav1d with mp4parse)', binding: 'Rust/C library in the image decoder', deps: [['chromium', 'crabbyavif']] },
  { component: 'jxl', families: ['chromium', 'gecko'], role: 'JPEG XL images (jxl-rs crate in both trees)', binding: 'Rust crate in the image decoder', deps: [['chromium', 'crate:jxl'], ['gecko', 'crate:jxl']], licence: { spdx: 'BSD-3-Clause', status: 'unverified', note: 'jxl-rs licence not re-read at the vendored version' } },
  { component: 'libwebp', families: ['chromium', 'gecko'], role: 'WebP images', binding: 'C library in the image decoder', deps: [['chromium', 'libwebp'], ['gecko', 'libwebp']] },
];

const written = [];
for (const c of COMPONENTS) {
  const versionMapOut = {}; const sources = [];
  for (const [fam, name] of c.deps) {
    const { map, sources: s } = versionMap(fam, name);
    Object.assign(versionMapOut, map); sources.push(...s);
  }
  if (c.fixed) for (const fam of c.families) for (const b of M1[fam] ?? []) versionMapOut[b] ??= { version: c.fixed.version, revision: c.fixed.revision, note: 'not tied to the browser version: one pinned release for every profile of this family' };
  // licence
  let licence = c.licence ? { ...c.licence } : null;
  if (!licence) {
    const recs = c.deps.map(([fam, name]) => depRec(fam, name, fam === 'gecko' ? 'firefox' : 'chrome')).filter(Boolean);
    const withLic = recs.find((r) => r.licence);
    if (withLic) licence = { spdx: withLic.licence, note: `from ${withLic.family === 'gecko' ? 'moz.yaml' : 'README.chromium'} at ${withLic.engineTag}` };
  }
  if ((!licence || c.licenceFrom === 'gs')) {
    const r = c.deps.map(([fam, name]) => depRec(fam, name, 'chrome')).find((x) => x?.repo && /googlesource/.test(x.repo));
    if (r) { const l = await gsLicence(c.component, r.repo, r.revision); if (l) { licence = { spdx: l.spdx, file: l.file }; sources.push(l.source); } }
  }
  const platforms = { ...allNeedsBuild(), ...(c.platformsOverride ?? {}) };
  const pre = PREBUILT[c.component];
  const prebuilt = pre ? { ...pre, targets: pre.targets } : null;
  if (pre) sources.push({ kind: 'vendor-doc', url: pre.url, retrieved: DATE });
  if (pre?.extraSource) { sources.push(pre.extraSource); delete prebuilt.extraSource; }
  const rec = {
    component: c.component, role: c.role, licence: licence ?? { spdx: null, status: 'unverified' }, families: c.families, binding: c.binding,
    bindingBasis: 'design (plans/01-research.md R7, plans/05-lite-engine.md); not yet validated by a spike',
    platforms, prebuiltUpstream: prebuilt,
    versionMap: Object.fromEntries(Object.entries(versionMapOut).sort()),
    buildMinutes: null, binaryMB: null, linkMode: null,
    build: { status: 'needs-build', recipe: null, plannedSpike: 'CI build on win-x64/arm64, mac-x64/arm64, linux-x64/arm64 (glibc and musl) at each versionMap revision; record recipe, buildMinutes, binaryMB, linkMode and binding surface.' },
    ...(c.note ? { note: c.note } : {}),
    sources: dedupe(sources.length ? sources : [{ kind: 'source', repo: 'chromium/src', path: 'DEPS', revision: '159.0.8154.112', checked: DATE }]),
    review: 'draft',
  };
  const out = path.join(RESEARCH, 'components', `${c.component}.json`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, stableStringify(rec));
  written.push(c.component);
  console.log(c.component.padEnd(14), (rec.licence.spdx ?? '').slice(0, 40).padEnd(42), Object.keys(rec.versionMap).join(','));
}
function dedupe(arr) { const seen = new Set(); return arr.filter((s) => { const k = JSON.stringify(s); if (seen.has(k)) return false; seen.add(k); return true; }); }
await writeFile(path.join(RESEARCH, 'components', 'index.json'), stableStringify({ collector: C, generated: DATE, components: written.sort() }));
