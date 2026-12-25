// Compare GPU dataset captures against what a GPU profile says the session should report.
// Scope: test-emulation fidelity of devicelab device profiles (does the patched browser report exactly the
// profile's values, and where it cannot, is that because the host cannot back them).
//
//   node tools/collectors/gpu-dataset/compare.mjs --profile <profile.devicelab.json> [--records <records.json>] <capture.json>...
//   node tools/collectors/gpu-dataset/compare.mjs --records <records.json> --record <record id> <capture.json>...
//
// Options:
//   --capture <file>        capture file (repeatable; bare arguments are captures too)
//   --profile <file>        profile in make-profile.mjs format ({devicelabProfile, gpu: {record, backends, fields}})
//   --records <file>        dataset records file (research/schemas/gpu-dataset-record.schema.json)
//   --record <id>           record id to compare against (without --profile)
//   --profile-only          with --profile and --records: compare only the profile's fields, not the rest of the record
//   --baseline <file>       capture of the same build on the same host without a profile: confirms host limits, and
//                           marks featureStatus keys it already reports differently from the record as browser differences
//   --host-gpu <0xVVVV:0xDDDD>  real host GPU (otherwise the capture's metadata.host.gpu (kit 0.2.1), --baseline, the
//                           capture's native part, or metadata.gpu of a capture without a profile)
//   --min-confidence <n>    record mode: skip record fields below this confidence (as make-profile.mjs does)
//   --perf-tolerance <x>    relative error accepted for layer D when it is gating (default 0.15)
//   --out <file>            write the JSON report (research/schemas/gpu-dataset-compare.schema.json)
//   --json                  print the JSON report on stdout instead of the summary
//   --verbose               include expected and actual values for matching fields too
//   --no-validate           skip validating the report against its schema
// Layer D values are compared only when the capture's kit version is one the expected value was measured with: the
// CLI reads the kit version of the record's source captures (sources[].run) for that. Library callers pass
// sourceCaptureKits ({captureId: kitVersion}); without it the kit check is skipped.
// Kit 0.3.0 DOM scene render fields (render.<scene>[.<variantId>]@<dpr>x[.software], optionally with a record's
// @browser scope after them) are compared with the capture's renders.scenes entry of the same key (rgbaSha256).
// Exit code: 0 pass or pass-host-limited, 1 fail, 2 usage or input error.
//
// Classification and metrics: tools/collectors/gpu-dataset/COMPARE.md. Output is deterministic: no clock reads,
// fields sorted by path, captures sorted by capture id.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TOOL_VERSION = '0.1.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const SCHEMA_DIR = path.join(ROOT, 'research', 'schemas');
const LAYERS = ['A', 'B', 'render', 'C', 'D', 'E', 'meta'];
const STATUSES = ['match', 'mismatch', 'lower', 'missing', 'not-comparable'];
const VALUE_CAP = 4096; // bytes of canonical JSON before a value is shown as a hash

// ---------- helpers ----------
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const canon = (v) => JSON.stringify(sortKeys(v));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const same = (a, b) => canon(a) === canon(b);
const round = (x, d = 4) => (x == null || !Number.isFinite(x) ? x : +x.toFixed(d));
const display = (v) => { if (v === undefined) return undefined; const s = canon(v); return s.length > VALUE_CAP ? { sha256: sha256(s), bytes: s.length } : sortKeys(v); };
const relPath = (p) => { if (!p) return p; const r = path.relative(ROOT, path.resolve(p)); return (r.startsWith('..') || path.isAbsolute(r) ? path.resolve(p) : r).split(path.sep).join('/'); };
const lc = (s) => (typeof s === 'string' ? s.toLowerCase() : s);
const toNum = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v) ? parseInt(v, 16) : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
// Kit 0.3.0 DOM scene renders (run-cdp.mjs --scenes, renders.scenes[].key; scenes.mjs sceneKey()):
// render.<scene>[.<variantId>]@<dpr>x[.<gpuPath>], where a missing gpuPath suffix means "hardware". The "@<dpr>x" is
// part of the key, not a browser scope; a record may still append its own "@<browser>" or "@run-..." scope after it.
const DOM_RENDER = /^(render\.([^@.]+)(?:\.([^@]+))?@(\d+(?:\.\d+)?)x(?:\.([a-z][a-z0-9-]*))?)(?:@(.+))?$/;
export function domRenderKey(p) {
  const m = DOM_RENDER.exec(p ?? '');
  return m ? { key: m[1], scene: m[2], variantId: m[3] ?? null, dpr: Number(m[4]), gpuPath: m[5] ?? 'hardware', scope: m[6] ?? null } : null;
}
export const baseOf = (p) => domRenderKey(p)?.key ?? p.replace(/@.*$/, '');
export const scopeOf = (p) => { const d = domRenderKey(p); if (d) return d.scope; return p.includes('@') ? p.slice(p.indexOf('@') + 1) : null; };

export function layerOf(p) {
  const b = baseOf(p);
  if (/^(identity\.|webgl[12]\.|webgpu\.)/.test(b)) return 'A';
  if (b.startsWith('decisions.')) return 'C';
  if (b.startsWith('numerics.')) return 'B';
  if (b.startsWith('render.')) return 'render';
  if (b.startsWith('perf.')) return 'D';
  if (b.startsWith('media.')) return 'E';
  return 'meta';
}

// WebGL parameters that patch 0005 clamps (DeviceLabLowerMax list), plus MAX_DRAW_BUFFERS_WEBGL, which WebGL 1
// reads from the same ANGLE cap as MAX_DRAW_BUFFERS. Every other WebGL parameter keeps the host value (PLAN §2.2).
const WEBGL_MAX = new Set(['MAX_TEXTURE_SIZE', 'MAX_CUBE_MAP_TEXTURE_SIZE', 'MAX_3D_TEXTURE_SIZE', 'MAX_ARRAY_TEXTURE_LAYERS', 'MAX_RENDERBUFFER_SIZE', 'MAX_VIEWPORT_DIMS', 'MAX_SAMPLES', 'MAX_COLOR_ATTACHMENTS', 'MAX_DRAW_BUFFERS', 'MAX_DRAW_BUFFERS_WEBGL', 'MAX_VERTEX_ATTRIBS', 'MAX_VERTEX_UNIFORM_VECTORS', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'MAX_VARYING_VECTORS', 'MAX_VARYING_COMPONENTS', 'MAX_VERTEX_UNIFORM_COMPONENTS', 'MAX_FRAGMENT_UNIFORM_COMPONENTS', 'MAX_VERTEX_UNIFORM_BLOCKS', 'MAX_FRAGMENT_UNIFORM_BLOCKS', 'MAX_COMBINED_UNIFORM_BLOCKS', 'MAX_UNIFORM_BUFFER_BINDINGS', 'MAX_UNIFORM_BLOCK_SIZE', 'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS', 'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS', 'MAX_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_TEXTURE_IMAGE_UNITS', 'MAX_COMBINED_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_OUTPUT_COMPONENTS', 'MAX_FRAGMENT_INPUT_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS', 'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS', 'MAX_ELEMENT_INDEX', 'MAX_ELEMENTS_INDICES', 'MAX_ELEMENTS_VERTICES', 'MAX_PROGRAM_TEXEL_OFFSET', 'MAX_TEXTURE_LOD_BIAS', 'MAX_TEXTURE_MAX_ANISOTROPY_EXT', 'ALIASED_POINT_SIZE_RANGE', 'ALIASED_LINE_WIDTH_RANGE']);
// Limit class: max (larger is more capable), min (smaller is more capable), alignment (smaller is more capable),
// host (not overridden by the patches; the host value stays by design).
export function limitClass(p) {
  const b = baseOf(p);
  let m = b.match(/^webgl[12]\.params\.(.+)$/);
  if (m) return m[1] === 'MIN_PROGRAM_TEXEL_OFFSET' ? 'min' : m[1] === 'UNIFORM_BUFFER_OFFSET_ALIGNMENT' ? 'alignment' : WEBGL_MAX.has(m[1]) ? 'max' : 'host';
  m = b.match(/^webgpu\.limits\.(.+)$/);
  if (m) return m[1].startsWith('min') ? 'alignment' : 'max';
  if (/^webgpu\.adapterInfo\.(subgroupMinSize|subgroupMaxSize|isFallbackAdapter)$/.test(b)) return 'host';
  return null;
}
const LOWERABLE_SETS = /^(webgl[12]\.extensions|webgpu\.features)$/;
const PLAIN_SETS = /^(decisions\.driverBugWorkarounds|webgpu\.wgslLanguageFeatures)$/;
const IDENTITY_TEMPLATED = new Set(['identity.webgl.unmaskedRenderer', 'decisions.nonWebglRendererString']);

// ---------- capture extraction: dataset field path -> value the capture shows ----------
const val = (value, { nullIsMissing = false } = {}) => (value === undefined || (value === null && nullIsMissing) ? { missing: 'absent in capture' } : { value });
const miss = (why) => ({ missing: why });
const nc = (why) => ({ notComparable: why });
const kitOf = (c) => c?.browserCapture?.kitVersion ?? c?.kit?.version ?? null;
const PERF = {
  'perf.webgpu.fmaChainGflops': (D) => D?.webgpu?.fmaThroughput && (D.webgpu.fmaThroughput.gflopsTimestamp ?? D.webgpu.fmaThroughput.gflopsWall),
  'perf.webgpu.copyBandwidthGBs': (D) => D?.webgpu?.copyBandwidth?.gbps,
  'perf.webgl.blendFillGpixs': (D) => D?.webgl?.blendFillRate?.gpixps,
  'perf.webgl.drawCallUs': (D) => D?.webgl?.drawCallOverhead?.usPerDraw,
  'perf.webgl.shaderCompileMs': (D) => D?.webgl?.shaderCompileLink?.medianMs,
};
// A capture made with run-cdp.mjs --scenes only has renders and no probe sections (browserCapture.layers absent or
// empty). The fields the probes measure (WebGL, WebGPU, numerics, kit 0.2.x pixel scenes, perf, media capabilities)
// are then not comparable rather than missing; fields read from metadata and systemInfo are still compared. Decided
// from the capture's structure, not its file name.
const hasProbeSections = (c) => Object.keys(c.browserCapture?.layers ?? {}).length > 0;
const PROBE_FIELD = /^(identity\.webgl\.|webgpu\.|webgl[12]\.|numerics\.|media\.(decodingInfo|encodingInfo|videoDecoderConfig|videoEncoderConfig)$)/;
const readsProbes = (b) => PROBE_FIELD.test(b) || b in PERF || (b.startsWith('render.') && !domRenderKey(b));
const NO_PROBES = 'capture has no probe sections (scenes-only): browserCapture.layers is absent, so probe-measured fields are not comparable';
function activeDevice(c) {
  const g = c.metadata?.gpu; const devs = c.systemInfo?.devices ?? [];
  return devs.find((d) => g && d.vendorId === parseInt(g.pciVendor, 16) && d.deviceId === parseInt(g.pciDevice, 16)) ?? devs[0];
}
// Field key of a layers.pixels scene, as build-records.mjs sceneKey() writes it: render.<scene> for kit 0.1.0 scenes
// (no variantId) and kit 0.2.x scenes of the kit-v0 implementation, render.<scene>.<variantId> otherwise.
const pixelSceneKey = (s) => (!s.variantId || s.implementation === 'kit-v0' ? `render.${s.scene}` : `render.${s.scene}.${s.variantId}`);

// A kit 0.3.0 DOM scene render as build-records.mjs records it (layer render, key = renders.scenes[].key).
export function domRenderValue(x) {
  return { rgbaSha256: x.rgbaSha256, width: x.width, height: x.height, dpr: x.dpr, gpuPath: x.gpuPath, ...(x.variantId ? { variantId: x.variantId } : {}), variant: x.variant, page: x.page, pageSha256: x.pageSha256,
    fonts: [...new Set((x.fonts?.document ?? []).map((ff) => ff.postScriptName ?? ff.familyName))].sort() };
}
// Looks the render up by key, so scene, variant, DPR and GPU path must all agree. Renders the runner was not asked
// for (another GPU path, --dpr, a scene selection) and renders of another page version or kit variant are not
// comparable; a render the runner reports as failed (renders.errors) is missing.
function extractDomRender(c, d, expected) {
  const R = c.renders;
  if (!Array.isArray(R?.scenes)) return nc('no DOM scene renders in capture (renders.scenes is written by kit 0.3.0 run-cdp.mjs --scenes)');
  const s = R.scenes.find((x) => x.key === d.key);
  if (!s) {
    const err = (R.errors ?? []).find((x) => x.key === d.key);
    if (err) return miss(`render failed in capture: ${err.error}`);
    if (R.gpuPath && R.gpuPath !== d.gpuPath) return nc(`not rendered in this capture: GPU path differs (expected ${d.gpuPath}, capture rendered the ${R.gpuPath} path)`);
    const sib = R.scenes.filter((x) => x.scene === d.scene).map((x) => x.key).sort();
    return nc(`not rendered in this capture: ${sib.length ? `scene ${d.scene} has only ${sib.join(', ')}` : `scene ${d.scene} not selected (${R.selection ?? 'selection unknown'})`}`);
  }
  const ev = expected?.variant, ep = expected?.pageSha256;
  if (ev !== undefined && ev !== s.variant) return nc(`kit variant differs: expected "${ev}", capture has "${s.variant}"`);
  if (ep !== undefined && ep !== s.pageSha256) return nc(`scene page differs: expected page sha256 ${ep}, capture ${s.pageSha256}; renders of different page versions are not comparable`);
  return val(domRenderValue(s));
}
export function extract(c, b, expected) {
  if (readsProbes(b) && !hasProbeSections(c)) return nc(NO_PROBES);
  const L = c.browserCapture?.layers ?? {}; const A = L.A ?? {}; const md = c.metadata ?? {}; const sys = c.systemInfo ?? {};
  const gl = (t) => (A[t]?.available ? A[t] : null);
  const both = (k) => {
    const g2 = gl('webgl2'), g1 = gl('webgl1');
    if (!g2 && !g1) return miss('no WebGL context in capture');
    const v2 = g2 ? k(g2) : undefined, v1 = g1 ? k(g1) : undefined;
    if (g2 && g1 && !same(v2, v1)) return { value: v2, conflict: `WebGL 1 reports ${JSON.stringify(v1)}` };
    return val(v2 ?? v1);
  };
  const W = A.webgpu; const def = W?.default?.available ? W.default : null;
  let m;
  switch (b) {
    case 'identity.pci': return md.gpu?.pciVendor ? val({ vendor: lc(md.gpu.pciVendor), device: lc(md.gpu.pciDevice) }) : miss('metadata.gpu absent');
    case 'identity.driverVersion': return val(md.gpu?.driverVersion);
    case 'identity.pci.subSys': return val(md.gpu?.subSysId);
    case 'identity.pci.revision': return val(md.gpu?.revision);
    case 'identity.adapterDescription': return val(activeDevice(c)?.deviceString);
    case 'identity.webgl.unmaskedVendor': return both((g) => g.unmaskedVendor);
    case 'identity.webgl.unmaskedRenderer': return both((g) => g.unmaskedRenderer);
    case 'identity.webgl.maskedVendorRenderer': return both((g) => [g.vendor, g.renderer]);
    case 'decisions.nonWebglRendererString': return val(sys.auxAttributes?.glRenderer);
    case 'decisions.driverBugWorkarounds': return val(sys.driverBugWorkarounds);
    case 'decisions.featureStatus': return val(sys.featureStatus);
    case 'decisions.skiaBackend': return val(md.backend?.skiaBackendType ?? sys.auxAttributes?.skiaBackendType);
    case 'decisions.glImplementationParts': return val(md.backend?.glImplementationParts ?? sys.auxAttributes?.glImplementationParts);
    case 'webgpu.features': return def ? val(def.features) : miss('no WebGPU adapter in capture');
    case 'webgpu.wgslLanguageFeatures': return val(W?.wgslLanguageFeatures, { nullIsMissing: true });
    case 'webgpu.preferredCanvasFormat': return val(W?.preferredCanvasFormat, { nullIsMissing: true });
    case 'webgpu.compatibilityAdapter': return W ? val({ available: W.compatibility?.available, features: W.compatibility?.features?.length }) : miss('no WebGPU section');
    case 'webgpu.powerPreferenceSameAdapter': return W?.lowPower?.info && W?.highPerformance?.info ? val(same(W.lowPower.info, W.highPerformance.info)) : miss('low-power or high-performance adapter absent');
    case 'webgpu.adapterInfo.vendorArchitecture.observed': return def ? val([def.info?.vendor, def.info?.architecture]) : miss('no WebGPU adapter in capture');
    case 'media.systemInfoVideoDecoding': return val(sys.videoDecoding);
    case 'media.hwDecode': return nc('no page-visible equivalent of the decode table; needs the media.hwdecode-* enforcement probes (COMPARE.md)');
    case 'numerics.webgpu.filterWeights': return val(L.B?.webgpuFilterWeights);
    default: break;
  }
  if ((m = b.match(/^(webgl[12])\.(version|extensions|precision|contextAttributes|renderbufferSampleCounts)$/))) {
    const g = gl(m[1]); if (!g) return miss(`no ${m[1]} context in capture`);
    return val(m[2] === 'version' ? [g.version, g.shadingLanguageVersion] : g[m[2]]);
  }
  if ((m = b.match(/^(webgl[12])\.params\.(.+)$/))) { const g = gl(m[1]); if (!g) return miss(`no ${m[1]} context in capture`); return val(g.params?.[m[2]]); }
  if ((m = b.match(/^webgpu\.adapterInfo\.(.+)$/))) return def ? val(def.info?.[m[1]]) : miss('no WebGPU adapter in capture');
  if ((m = b.match(/^webgpu\.limits\.(.+)$/))) return def ? val(def.limits?.[m[1]]) : miss('no WebGPU adapter in capture');
  if ((m = b.match(/^numerics\.(webgpu|webgl)\.special$/))) return val(L.B?.[m[1]]?.special);
  if ((m = b.match(/^numerics\.(webgpu|webgl)\.(.+)\.perRange$/))) {
    // kit 0.2.x per-range statistics (build-records.mjs numerics.<api>.<fn>.perRange): the function entry carries
    // ranges[]; outputSha256 covers the same corpus as kit 0.1.0, so the hash decides like the other numerics
    const r = L.B?.[m[1]]?.functions?.find((x) => x.function === m[2]);
    if (!r) return miss(`numerics.${m[1]} has no ${m[2]}`);
    if (!r.ranges) return nc(`kit version differs: numerics.${m[1]}.${m[2]} in this capture has no per-range statistics (kit 0.1.0)`);
    return val({ outputSha256: r.outputSha256, bitExactVsCorrectlyRounded: r.bitExactVsCorrectlyRounded, inDomain: r.inDomain, nanInDomain: r.nanInDomain });
  }
  if ((m = b.match(/^numerics\.(webgpu|webgl)\.(.+)$/))) {
    const r = L.B?.[m[1]]?.functions?.find((x) => x.function === m[2]);
    return r ? val({ outputSha256: r.outputSha256, bitExactVsCorrectlyRounded: r.bitExactVsCorrectlyRounded, inDomain: r.inDomain }) : miss(`numerics.${m[1]} has no ${m[2]}`);
  }
  const dom = domRenderKey(b);
  if (dom) return extractDomRender(c, dom, expected);
  if ((m = b.match(/^render\.(.+)$/))) {
    // kit 0.2.x scenes are keyed scene + variantId unless they are the kit-v0 implementation (build-records.mjs
    // sceneKey()); a key no scene carries falls back to the plain scene id
    const all = L.pixels?.scenes ?? [];
    const keyed = all.filter((s) => pixelSceneKey(s) === b);
    const scenes = keyed.length ? keyed : all.filter((s) => s.scene === m[1]);
    if (!scenes.length) return miss(`scene ${m[1]} not rendered`);
    const s = scenes.find((x) => x.variant === expected?.variant) ?? (expected?.variant === undefined && scenes.length === 1 ? scenes[0] : null);
    if (!s) return nc(`kit variant differs: expected "${expected?.variant}", capture has ${scenes.map((x) => `"${x.variant}"`).join(', ')}`);
    return val({ rgbaSha256: s.rgbaSha256, width: s.width, height: s.height, variant: s.variant });
  }
  if (PERF[b]) return val(PERF[b](L.D));
  if ((m = b.match(/^media\.(decodingInfo|encodingInfo|videoDecoderConfig|videoEncoderConfig)$/))) return val(L.E?.[m[1]]);
  if (b.startsWith('spec.')) return nc('public spec-sheet fact; not observable from a browser session');
  if (b.startsWith('native.')) return nc('host-native measurement (nvidia-smi, vulkaninfo); never emulated by the browser');
  return nc('no capture mapping for this field path (compare.mjs extract())');
}

// ---------- comparison of one field ----------
function setDiff(e, a) {
  const ek = e.map(canon), ak = a.map(canon); const es = new Set(ek), as = new Set(ak);
  const missingItems = [...es].filter((x) => !as.has(x)).sort().map((x) => JSON.parse(x));
  const extraItems = [...as].filter((x) => !es.has(x)).sort().map((x) => JSON.parse(x));
  const inter = [...es].filter((x) => as.has(x)).length; const uni = new Set([...es, ...as]).size;
  return { missingItems, extraItems, jaccard: uni ? inter / uni : 1, orderDiffers: !missingItems.length && !extraItems.length && canon(ek) !== canon(ak) };
}
function cmpLimit(cls, e, a) {
  const ea = [].concat(e), aa = [].concat(a);
  if (ea.length !== aa.length || aa.some((x) => typeof x !== 'number') || ea.some((x) => typeof x !== 'number')) return 'mismatch';
  if (same(ea, aa)) return 'match';
  const better = (x, y) => (cls === 'max' ? x > y : x < y);
  return aa.every((x, i) => !better(x, ea[i])) ? 'lower' : 'mismatch';
}
const project = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k]]));
const DOM_RENDER_PROPS = ['dpr', 'fonts', 'gpuPath', 'height', 'width'];
const differingKeys = (e, a) => [...new Set([...Object.keys(e ?? {}), ...Object.keys(a ?? {})])].filter((k) => !same(e?.[k], a?.[k])).sort();

export function compareValue(b, e, a) {
  const cls = limitClass(b);
  if (cls === 'host') {
    if (same(e, a)) return { metric: 'exact', status: 'match' };
    return { metric: 'exact', status: 'not-comparable', reason: 'not overridden by the patches; the host value stays by design (PLAN §2.2)', hostKept: true };
  }
  if (cls) return { metric: 'limit', limitClass: cls, status: cmpLimit(cls, e, a) };
  if (b === 'identity.pci') {
    const ok = lc(e?.vendor) === lc(a?.vendor) && (lc(e?.device) === lc(a?.device) || (e?.alternates ?? []).map(lc).includes(lc(a?.device)));
    return { metric: 'exact', status: ok ? 'match' : 'mismatch', ...(ok ? {} : { differingKeys: differingKeys(project(e, ['vendor', 'device']), a) }) };
  }
  if (/^identity\.pci\.(subSys|revision)$/.test(b)) return { metric: 'exact', status: toNum(e) === toNum(a) ? 'match' : 'mismatch' };
  if (LOWERABLE_SETS.test(b) || PLAIN_SETS.test(b)) {
    if (!Array.isArray(a)) return { metric: 'set', status: 'mismatch', reason: 'capture value is not a list' };
    const d = setDiff(e, a);
    const status = !d.missingItems.length && !d.extraItems.length ? 'match' : !d.extraItems.length && LOWERABLE_SETS.test(b) ? 'lower' : 'mismatch';
    return { metric: 'set', status, jaccard: round(d.jaccard), ...(d.missingItems.length ? { missingItems: d.missingItems } : {}), ...(d.extraItems.length ? { extraItems: d.extraItems } : {}), ...(d.orderDiffers ? { orderDiffers: true } : {}) };
  }
  if (b === 'webgl2.renderbufferSampleCounts') {
    const pairs = (o) => Object.entries(o ?? {}).flatMap(([f, l]) => (l ?? []).map((n) => `${f}:${n}`));
    const d = setDiff(pairs(e), pairs(a));
    const status = !d.missingItems.length && !d.extraItems.length ? 'match' : !d.extraItems.length ? 'lower' : 'mismatch';
    return { metric: 'set', status, jaccard: round(d.jaccard), ...(d.missingItems.length ? { missingItems: d.missingItems } : {}), ...(d.extraItems.length ? { extraItems: d.extraItems } : {}) };
  }
  if (/^webgl[12]\.precision$/.test(b)) {
    const keys = differingKeys(e, a);
    if (!keys.length) return { metric: 'limit', limitClass: 'max', status: 'match' };
    const lower = keys.every((k) => Array.isArray(a?.[k]) && Array.isArray(e?.[k]) && cmpLimit('max', e[k], a[k]) === 'lower');
    return { metric: 'limit', limitClass: 'max', status: lower ? 'lower' : 'mismatch', differingKeys: keys };
  }
  if (/^numerics\.(webgpu|webgl)\.(special|filterWeights)$/.test(b)) {
    const keys = Object.keys(e ?? {}).sort(); const pa = project(a, keys);
    const ok = same(e, pa);
    return { metric: 'hash', status: ok ? 'match' : 'mismatch', ...(ok ? {} : { differingKeys: differingKeys(e, pa), expectedHash: sha256(canon(e)), actualHash: sha256(canon(pa)) }) };
  }
  if (b.startsWith('numerics.')) {
    if (!e?.outputSha256) return { metric: 'hash', status: 'not-comparable', reason: 'expected value carries no outputSha256' };
    return { metric: 'hash', status: e.outputSha256 === a?.outputSha256 ? 'match' : 'mismatch', expectedHash: e.outputSha256, actualHash: a?.outputSha256 };
  }
  if (domRenderKey(b)) {
    // hash equality; on a mismatch, differingKeys names the render properties that also differ (platform fonts,
    // screenshot size), which usually explain it
    const ok = e?.rgbaSha256 === a?.rgbaSha256;
    const keys = ok ? [] : differingKeys(project(e, DOM_RENDER_PROPS), project(a, DOM_RENDER_PROPS));
    return { metric: 'hash', status: ok ? 'match' : 'mismatch', expectedHash: e?.rgbaSha256, actualHash: a?.rgbaSha256, ...(keys.length ? { differingKeys: keys } : {}), ...(keys.includes('fonts') ? { reason: 'platform fonts differ: text pixels follow the host fonts' } : {}) };
  }
  if (b.startsWith('render.')) return { metric: 'hash', status: e?.rgbaSha256 === a?.rgbaSha256 ? 'match' : 'mismatch', expectedHash: e?.rgbaSha256, actualHash: a?.rgbaSha256 };
  if (b.startsWith('perf.')) {
    if (typeof a !== 'number' || typeof e !== 'number' || e === 0) return { metric: 'relative-error', status: 'missing', reason: 'no numeric value' };
    return { metric: 'relative-error', relativeError: round(Math.abs(a - e) / Math.abs(e)) };
  }
  if (b === 'media.decodingInfo' || b === 'media.encodingInfo') {
    // supported (or the thrown error) is deterministic; smooth and powerEfficient depend on the host and the
    // media perf-history database, so they are reported in details and never decide the status.
    const det = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, v && 'error' in v ? { error: v.error } : { supported: v?.supported }]));
    const keys = differingKeys(det(e), det(a));
    const hostDep = [...new Set([...Object.keys(e ?? {}), ...Object.keys(a ?? {})])].filter((k) => !keys.includes(k) && (e?.[k]?.smooth !== a?.[k]?.smooth || e?.[k]?.powerEfficient !== a?.[k]?.powerEfficient)).sort();
    return { metric: 'exact', status: keys.length ? 'mismatch' : 'match', ...(keys.length ? { differingKeys: keys } : {}), ...(hostDep.length ? { details: { hostDependentDiffs: hostDep } } : {}) };
  }
  if (e && a && typeof e === 'object' && typeof a === 'object' && !Array.isArray(e)) {
    const keys = differingKeys(e, a);
    return { metric: 'exact', status: keys.length ? 'mismatch' : 'match', ...(keys.length ? { differingKeys: keys } : {}) };
  }
  return { metric: 'exact', status: same(e, a) ? 'match' : 'mismatch' };
}

// ---------- expected set ----------
export function buildExpected({ profile, records, recordId, profileOnly = false, minConfidence = 0 }) {
  const fields = new Map(); const dropped = [];
  const recId = recordId ?? profile?.gpu?.record;
  const record = recId && records ? records.records.find((r) => r.id === recId) : null;
  if (recordId && !record) throw new Error(`record ${recordId} not found in records file`);
  const meta = (p) => { const f = record?.fields?.[p]; return f ? { provenance: f.provenance, confidence: f.confidence?.score, recordField: f } : {}; };
  if (profile) {
    for (const [p, v] of Object.entries(profile.gpu?.fields ?? {})) {
      const m = meta(p);
      fields.set(p, { value: v, scope: 'profile', layer: m.recordField?.layer ?? layerOf(p), provenance: m.provenance, confidence: m.confidence, recordField: m.recordField, profileDiffersFromRecord: m.recordField ? !same(m.recordField.value, v) : undefined });
    }
  }
  if (record && !(profile && profileOnly)) {
    for (const [p, f] of Object.entries(record.fields)) {
      if (fields.has(p)) continue;
      if ((f.confidence?.score ?? 0) < minConfidence) { dropped.push(p); continue; }
      fields.set(p, { value: f.value, scope: 'record', layer: f.layer ?? layerOf(p), provenance: f.provenance, confidence: f.confidence?.score, recordField: f });
    }
  }
  return { fields, record, recordIdRequested: recId ?? null, dropped: dropped.sort() };
}

// Kit versions of the captures an expected layer D value was measured from: the record field's capture.captureIds, or
// for an inferred field the same for each perf.* entry of its basis ("<record id>#<path>"). null when any is unknown.
// sourceCaptureKits maps capture ids to kit versions (sourceCaptureKitsFor() reads them from the source captures).
export function expectedKits(recordField, records, sourceCaptureKits, depth = 0) {
  if (!recordField || !sourceCaptureKits || depth > 4) return null;
  const ids = recordField.capture?.captureIds;
  if (Array.isArray(ids) && ids.length) {
    const kits = ids.map((id) => sourceCaptureKits[id]);
    return kits.every((k) => typeof k === 'string') ? [...new Set(kits)].sort() : null;
  }
  const refs = (recordField.basis ?? []).map((x) => String(x).split('#')).filter(([, p]) => p?.startsWith('perf.'));
  if (!refs.length) return null;
  const out = new Set();
  for (const [rid, p] of refs) {
    const kits = expectedKits(records?.records?.find((r) => r.id === rid)?.fields?.[p], records, sourceCaptureKits, depth + 1);
    if (!kits) return null;
    for (const k of kits) out.add(k);
  }
  return [...out].sort();
}

// CLI helper: {captureId: kit version} of the probe captures that the records' layer D fields name in sources[].run
// (paths relative to the repository root). Unreadable files are skipped, so their fields keep an unknown kit.
export function sourceCaptureKitsFor(records, rootDir = ROOT) {
  const kits = {}; const seen = new Set();
  for (const r of records?.records ?? []) for (const [p, f] of Object.entries(r.fields ?? {})) {
    if ((f.layer ?? layerOf(p)) !== 'D') continue;
    for (const s of f.sources ?? []) {
      if (s?.kind !== 'probe' || typeof s.run !== 'string' || seen.has(s.run)) continue;
      seen.add(s.run);
      try { const d = JSON.parse(readFileSync(path.resolve(rootDir, s.run), 'utf8')); const k = kitOf(d); if (d.captureId && k) kits[d.captureId] = k; } catch { /* unknown kit */ }
    }
  }
  return Object.fromEntries(Object.keys(kits).sort().map((k) => [k, kits[k]]));
}

// ---------- GPU identity of profile and host ----------
const parseGpuArg = (s) => { const m = /^(0x[0-9a-f]{4}):(0x[0-9a-f]{4})$/i.exec(s ?? ''); return m ? { vendor: lc(m[1]), device: lc(m[2]) } : null; };
function lookupRecordBy(records, { device, name }) {
  return records?.records?.find((r) => (device && (lc(r.subject.pciDevice) === device || (r.subject.pciDeviceAlternates ?? []).map(lc).includes(device))) || (name && r.subject.name === name)) ?? null;
}
function profileGpu(exp, profile, records) {
  const r = exp.record; const pci = profile?.gpu?.fields?.['identity.pci'];
  const vendor = lc(r?.subject?.pciVendor ?? pci?.vendor); const device = lc(r?.subject?.pciDevice ?? pci?.device);
  const arch = r?.subject?.family?.architecture ?? profile?.gpu?.fields?.['webgpu.adapterInfo.architecture'] ?? lookupRecordBy(records, { device })?.subject?.family?.architecture;
  return { vendor: vendor ?? null, device: device ?? null, name: r?.subject?.name ?? null, architecture: arch ?? null, alternates: (r?.subject?.pciDeviceAlternates ?? pci?.alternates ?? []).map(lc), source: r ? `record ${r.id} subject` : 'profile identity.pci' };
}
const profileSwitchOf = (c) => (c.metadata?.launch?.switches ?? []).find((s) => /^--(devicelab|envbuild)-(gpu-)?profile/.test(s)) ?? (c.metadata?.profile ? `${c.metadata.profile.switch}=…` : null);
// metadata.host.gpu (kit 0.2.1): the real host GPU from a source the profile cannot relabel (native registry/DXGI,
// the unprofiled session, or a preflight launch without the profile), with its source recorded by the runner.
const recordedHost = (c) => { const h = c.metadata?.host?.gpu; return h && h.source !== 'unavailable' && h.pciDevice ? h : null; };
function hostGpu(c, { hostGpuArg, baseline, records }) {
  let h = null; const rh = recordedHost(c);
  if (hostGpuArg) h = { ...hostGpuArg, source: '--host-gpu' };
  else if (rh) h = { vendor: lc(rh.pciVendor), device: lc(rh.pciDevice), name: rh.name ?? undefined, source: `capture metadata.host.gpu [${rh.source}]${rh.d3d11FeatureLevel ? `, D3D11 FL ${rh.d3d11FeatureLevel}` : ''}` };
  else if (recordedHost(baseline ?? {})) { const b = recordedHost(baseline); h = { vendor: lc(b.pciVendor), device: lc(b.pciDevice), name: b.name ?? undefined, source: `baseline capture metadata.host.gpu [${b.source}]` }; }
  else if (baseline?.metadata?.gpu?.pciDevice) h = { vendor: lc(baseline.metadata.gpu.pciVendor), device: lc(baseline.metadata.gpu.pciDevice), source: 'baseline capture metadata.gpu' };
  else if (c.native?.tools?.vulkaninfo?.devices?.[0]?.deviceID) { const d = c.native.tools.vulkaninfo.devices[0]; h = { vendor: lc(d.vendorID), device: lc(d.deviceID), name: d.deviceName, source: 'capture native.vulkaninfo (not relabelled by the browser)' }; }
  else if (c.native?.tools?.nvidiaSmi?.name) { const r = lookupRecordBy(records, { name: c.native.tools.nvidiaSmi.name }); h = { vendor: '0x10de', device: lc(r?.subject?.pciDevice) ?? null, name: c.native.tools.nvidiaSmi.name, source: 'capture native.nvidiaSmi name' }; }
  else if (!profileSwitchOf(c) && c.metadata?.gpu?.pciDevice) h = { vendor: lc(c.metadata.gpu.pciVendor), device: lc(c.metadata.gpu.pciDevice), source: 'capture metadata.gpu (no profile switch recorded, so not relabelled)' };
  else h = { vendor: null, device: null, source: 'unknown: a profiled capture relabels metadata.gpu; pass --host-gpu or --baseline' };
  const r = h.device ? lookupRecordBy(records, { device: h.device }) : null;
  return { vendor: h.vendor ?? null, device: h.device ?? null, name: h.name ?? r?.subject?.name ?? null, architecture: r?.subject?.family?.architecture ?? null, source: h.source };
}

// profile-switch precondition. Kit 0.2.1 captures carry metadata.profile (record id and SHA-256 of the profile the
// session was launched with, never its path): when the comparison has a profile, both must match it.
function profilePrecondition(c, sw, profile, profileSha) {
  const mp = c.metadata?.profile;
  const expected = profile ? `--devicelab-profile or --devicelab-gpu-profile: record ${profile.gpu?.record ?? '?'}${profileSha ? `, sha256 ${profileSha}` : ''}` : '--devicelab-profile or --devicelab-gpu-profile';
  if (!sw) return { check: 'profile-switch', ok: false, expected, actual: null, note: 'no profile switch recorded: the capture shows the stock browser on the host, not the patches' };
  if (!mp) return { check: 'profile-switch', ok: true, expected, actual: sw.replace(/=.*/, '=…'), note: 'capture was launched with a profile; the capture predates metadata.profile (kit < 0.2.1), so which profile is not recorded' };
  const actual = `${mp.switch}: record ${mp.recordId ?? '?'}, sha256 ${mp.sha256 ?? '?'}${mp.sha256Of === 'switch value' ? ' (of the switch value)' : ''}`;
  if (mp.error) return { check: 'profile-switch', ok: false, expected, actual, note: `the runner could not read the profile: ${mp.error}` };
  if (!profile) return { check: 'profile-switch', ok: true, expected, actual, note: 'capture was launched with the recorded profile' };
  const recOk = !mp.recordId || !profile.gpu?.record || mp.recordId === profile.gpu.record;
  const shaOk = !(mp.sha256Of === 'profile file bytes' && profileSha) || mp.sha256 === profileSha;
  const notes = [];
  if (!recOk) notes.push(`capture was launched with a profile of record ${mp.recordId}, compared with record ${profile.gpu.record}`);
  if (!shaOk) notes.push('the profile file used for the capture differs from the --profile file (SHA-256)');
  if (recOk && shaOk) notes.push(mp.sha256Of === 'profile file bytes' && profileSha ? 'capture was launched with this exact profile file (record id and SHA-256 match)' : 'record id matches; SHA-256 not comparable');
  return { check: 'profile-switch', ok: recOk && shaOk, expected, actual, note: notes.join('; ') };
}

// ---------- enforcement probe plan ----------
// Probes the kit should run (kit v0.3, not implemented): each pushes the session one step past a profile value and
// expects the browser to refuse. Format and outcome kinds: COMPARE.md "Enforcement probes".
export function planEnforcement(fields, baseline) {
  const probes = []; const v = (p) => fields.get(p)?.value;
  const glPath = (n) => (fields.has(`webgl2.params.${n}`) ? `webgl2.params.${n}` : fields.has(`webgl1.params.${n}`) ? `webgl1.params.${n}` : null);
  const glv = (n) => { const p = glPath(n); return p ? v(p) : undefined; };
  const err = (value) => ({ kind: 'gl-error', value });
  const glProbe = (id, name, call, params, expect, control) => {
    const n = glv(name); if (typeof n !== 'number') return;
    probes.push({ id, layer: 'A', patch: '0005', api: 'webgl2', call, params: params(n), expect, ...(control ? { control: { params: control(n), expect: control.expect ?? err('NO_ERROR') } } : {}), derivedFrom: [glPath(name)] });
  };
  glProbe('webgl2.tex2d-over-max', 'MAX_TEXTURE_SIZE', 'texImage2D(TEXTURE_2D, 0, RGBA8, width, 1, 0, RGBA, UNSIGNED_BYTE, null)', (n) => ({ width: n + 1 }), err('INVALID_VALUE'), (n) => ({ width: n }));
  glProbe('webgl2.cubemap-over-max', 'MAX_CUBE_MAP_TEXTURE_SIZE', 'texImage2D(TEXTURE_CUBE_MAP_POSITIVE_X, 0, RGBA8, size, size, 0, RGBA, UNSIGNED_BYTE, null)', (n) => ({ size: n + 1 }), err('INVALID_VALUE'));
  glProbe('webgl2.tex3d-over-max', 'MAX_3D_TEXTURE_SIZE', 'texImage3D(TEXTURE_3D, 0, RGBA8, width, 1, 1, 0, RGBA, UNSIGNED_BYTE, null)', (n) => ({ width: n + 1 }), err('INVALID_VALUE'), (n) => ({ width: n }));
  glProbe('webgl2.array-layers-over-max', 'MAX_ARRAY_TEXTURE_LAYERS', 'texImage3D(TEXTURE_2D_ARRAY, 0, RGBA8, 1, 1, depth, 0, RGBA, UNSIGNED_BYTE, null)', (n) => ({ depth: n + 1 }), err('INVALID_VALUE'), (n) => ({ depth: n }));
  glProbe('webgl2.renderbuffer-over-max', 'MAX_RENDERBUFFER_SIZE', 'renderbufferStorage(RENDERBUFFER, RGBA8, width, 1)', (n) => ({ width: n + 1 }), err('INVALID_VALUE'), (n) => ({ width: n }));
  glProbe('webgl2.draw-buffers-over-max', 'MAX_DRAW_BUFFERS', 'drawBuffers([COLOR_ATTACHMENT0 + i for i < count]) on a bound framebuffer', (n) => ({ count: n + 1 }), err('INVALID_VALUE'), (n) => ({ count: n }));
  glProbe('webgl2.color-attachment-over-max', 'MAX_COLOR_ATTACHMENTS', 'framebufferRenderbuffer(FRAMEBUFFER, COLOR_ATTACHMENT0 + index, RENDERBUFFER, rb)', (n) => ({ index: n }), err('INVALID_ENUM'), (n) => ({ index: n - 1 }));
  glProbe('webgl2.vertex-attrib-over-max', 'MAX_VERTEX_ATTRIBS', 'vertexAttribPointer(index, 4, FLOAT, false, 0, 0)', (n) => ({ index: n }), err('INVALID_VALUE'), (n) => ({ index: n - 1 }));
  const linkFails = { kind: 'compile-or-link-fails' }; const links = { kind: 'links' };
  const withLinks = (f) => Object.assign(f, { expect: links });
  glProbe('webgl2.vertex-uniform-vectors-over-max', 'MAX_VERTEX_UNIFORM_VECTORS', 'vertex shader declaring uniform vec4 u[count], indexed dynamically; link with a trivial fragment shader', (n) => ({ count: n + 1 }), linkFails, withLinks((n) => ({ count: Math.floor(n / 2) })));
  glProbe('webgl2.fragment-uniform-vectors-over-max', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'fragment shader declaring uniform vec4 u[count], indexed dynamically', (n) => ({ count: n + 1 }), linkFails, withLinks((n) => ({ count: Math.floor(n / 2) })));
  glProbe('webgl2.varying-vectors-over-max', 'MAX_VARYING_VECTORS', 'shader pair passing count vec4 varyings, all read in the fragment shader', (n) => ({ count: n + 1 }), linkFails, withLinks((n) => ({ count: Math.floor(n / 2) })));
  glProbe('webgl2.texture-units-over-max', 'MAX_TEXTURE_IMAGE_UNITS', 'fragment shader sampling uniform sampler2D s[count], all used', (n) => ({ count: n + 1 }), linkFails, withLinks((n) => ({ count: n })));
  glProbe('webgl2.uniform-block-size-over-max', 'MAX_UNIFORM_BLOCK_SIZE', 'vertex shader with one std140 uniform block holding vec4 v[count], indexed dynamically', (n) => ({ count: Math.floor(n / 16) + 1 }), linkFails, withLinks((n) => ({ count: Math.floor(n / 16) })));
  const vp = glv('MAX_VIEWPORT_DIMS');
  if (Array.isArray(vp)) probes.push({ id: 'webgl2.viewport-clamped', layer: 'A', patch: '0005', api: 'webgl2', call: 'viewport(0, 0, width, height); getParameter(VIEWPORT) elements [2], [3]', params: { width: vp[0] + 1024, height: vp[1] + 1024 }, expect: { kind: 'value-at-most', value: vp }, derivedFrom: [glPath('MAX_VIEWPORT_DIMS')] });
  const sc = v('webgl2.renderbufferSampleCounts');
  if (sc && typeof sc === 'object') for (const f of Object.keys(sc).sort()) {
    const max = Math.max(0, ...(sc[f] ?? []));
    probes.push({ id: `webgl2.renderbuffer-samples-over-max:${f}`, layer: 'A', patch: '0005', api: 'webgl2', call: `renderbufferStorageMultisample(RENDERBUFFER, samples, ${f}, 1, 1)`, params: { format: f, samples: max + 1 }, expect: err('INVALID_OPERATION'), ...(max > 0 ? { control: { params: { format: f, samples: max }, expect: err('NO_ERROR') } } : {}), derivedFrom: ['webgl2.renderbufferSampleCounts'] });
  }
  for (const [t, api] of [['webgl1', 'webgl'], ['webgl2', 'webgl2']]) {
    const list = v(`${t}.extensions`); if (!Array.isArray(list)) continue;
    const base = baseline?.browserCapture?.layers?.A?.[t]?.extensions;
    const hide = Array.isArray(base) ? base.filter((x) => !list.includes(x)).sort() : null;
    probes.push({ id: `${t}.extensions-hidden`, layer: 'A', patch: '0002', api, call: 'for each name: getExtension(name) === null and getSupportedExtensions() does not list it', params: hide ? { names: hide, source: 'baseline capture minus the profile list' } : { names: 'kit table of WebGL extension names Blink knows, minus the profile list', profileCount: list.length }, expect: { kind: 'none-exposed' }, derivedFrom: [`${t}.extensions`] });
  }
  const lim = [...fields.keys()].filter((p) => /^webgpu\.limits\./.test(p)).sort();
  for (const p of lim) {
    const n = v(p); const name = p.slice('webgpu.limits.'.length); if (typeof n !== 'number') continue;
    const align = name.startsWith('min');
    if (align && n < 2) continue;
    probes.push({ id: `webgpu.request-device-over-limit:${name}`, layer: 'A', patch: '0006+0007', api: 'webgpu', call: `adapter.requestDevice({ requiredLimits: { ${name}: value } })`, params: { limit: name, value: align ? n / 2 : n + 1 }, expect: { kind: 'reject', value: 'OperationError' }, control: { params: { limit: name, value: n }, expect: { kind: 'resolve' } }, derivedFrom: [p] });
  }
  const feats = v('webgpu.features');
  if (Array.isArray(feats)) {
    const base = baseline?.browserCapture?.layers?.A?.webgpu?.default?.features;
    const hide = Array.isArray(base) ? base.filter((x) => !feats.includes(x)).sort() : null;
    probes.push({ id: 'webgpu.features-hidden', layer: 'A', patch: '0006+0007', api: 'webgpu', call: 'for each name: adapter.features.has(name) === false and requestDevice({ requiredFeatures: [name] }) rejects', params: hide ? { names: hide, source: 'baseline capture minus the profile list' } : { names: 'every GPUFeatureName the browser knows, minus the profile list', profileCount: feats.length }, expect: { kind: 'none-exposed', reject: 'TypeError' }, derivedFrom: ['webgpu.features'] });
  }
  const gpuProbe = (id, p, call, params, expect, control) => { const n = v(p); if (typeof n !== 'number') return; probes.push({ id, layer: 'A', patch: '0006+0007', api: 'webgpu', call, params: params(n), expect, ...(control ? { control: { params: control(n), expect: { kind: 'no-error' } } } : {}), derivedFrom: [p] }); };
  const verr = { kind: 'validation-error' };
  gpuProbe('webgpu.texture-2d-over-max', 'webgpu.limits.maxTextureDimension2D', 'device with requiredLimits.maxTextureDimension2D = profile value; createTexture({ size: [width, 1], format: "rgba8unorm", usage: TEXTURE_BINDING }) inside a validation error scope', (n) => ({ width: n + 1 }), verr, (n) => ({ width: n }));
  gpuProbe('webgpu.texture-3d-over-max', 'webgpu.limits.maxTextureDimension3D', 'device with requiredLimits.maxTextureDimension3D = profile value; createTexture({ size: [width, 1, 1], dimension: "3d", format: "rgba8unorm", usage: TEXTURE_BINDING }) inside a validation error scope', (n) => ({ width: n + 1 }), verr, (n) => ({ width: n }));
  gpuProbe('webgpu.buffer-over-max', 'webgpu.limits.maxBufferSize', 'device with requiredLimits.maxBufferSize = profile value; createBuffer({ size, usage: COPY_DST }) inside a validation error scope (nothing is allocated)', (n) => ({ size: n + 4 }), verr);
  gpuProbe('webgpu.bind-groups-over-max', 'webgpu.limits.maxBindGroups', 'createPipelineLayout({ bindGroupLayouts: count empty layouts }) inside a validation error scope', (n) => ({ count: n + 1 }), verr, (n) => ({ count: n }));
  gpuProbe('webgpu.workgroup-size-x-over-max', 'webgpu.limits.maxComputeWorkgroupSizeX', 'createComputePipeline with @workgroup_size(x, 1, 1) inside a validation error scope', (n) => ({ x: n + 1 }), verr, (n) => ({ x: Math.min(n, v('webgpu.limits.maxComputeInvocationsPerWorkgroup') ?? n) }));
  gpuProbe('webgpu.workgroup-invocations-over-max', 'webgpu.limits.maxComputeInvocationsPerWorkgroup', 'createComputePipeline with a @workgroup_size whose product is invocations (each dimension within its own limit) inside a validation error scope', (n) => ({ invocations: n + 1 }), verr, (n) => ({ invocations: n }));
  const hw = v('media.hwDecode');
  const media = (id, call, expect) => probes.push({ id, layer: 'E', patch: '0008', api: 'webcodecs', call, params: Array.isArray(hw) ? { hwDecode: hw } : {}, expect, derivedFrom: ['media.hwDecode'], ...(Array.isArray(hw) ? {} : { applicable: false, reason: 'profile has no media.hwDecode (proposed dataset field, PLAN §2.3)' }) });
  media('media.hwdecode-removed-codec', 'for each codec the host decodes in hardware but media.hwDecode lacks: VideoDecoder.isConfigSupported({ hardwareAcceleration: "prefer-hardware" }) is false, "prefer-software" is true, and a short synthetic clip still decodes', { kind: 'hardware-refused-software-works' });
  media('media.hwdecode-over-max-size', 'for each media.hwDecode entry: isConfigSupported with codedWidth = maxWidth + 16 (and codedHeight = maxHeight + 16) and prefer-hardware is false', { kind: 'hardware-refused' });
  return probes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
function outcomeOk(expect, got) {
  if (!got) return false;
  if (expect.kind === 'value-at-most') return got.kind === 'value' && Array.isArray(got.value) && got.value.every((x, i) => x <= expect.value[i]);
  if (expect.kind === 'none-exposed') return got.kind === 'exposed' && Array.isArray(got.value) && got.value.length === 0;
  if (expect.kind === 'reject' && expect.value) return got.kind === 'reject' && got.value === expect.value;
  return got.kind === expect.kind && (expect.value === undefined || same(expect.value, got.value));
}
function evaluateEnforcement(c, plan) {
  const E = c.browserCapture?.layers?.enforcement;
  if (!E || !Array.isArray(E.probes)) return { captured: false, planned: plan.length };
  const byId = new Map(E.probes.map((p) => [p.id, p]));
  const results = plan.map((p) => {
    if (p.applicable === false) return { id: p.id, status: 'not-applicable' };
    const r = byId.get(p.id); if (!r) return { id: p.id, status: 'not-captured' };
    const ok = outcomeOk(p.expect, r.outcome) && (!p.control || outcomeOk(p.control.expect, r.control));
    return { id: p.id, status: ok ? 'pass' : 'fail', observed: sortKeys({ outcome: r.outcome, ...(r.control ? { control: r.control } : {}) }) };
  });
  const n = (s) => results.filter((r) => r.status === s).length;
  return { captured: true, planned: plan.length, pass: n('pass'), fail: n('fail'), notCaptured: n('not-captured'), notApplicable: n('not-applicable'), results };
}

// ---------- scores ----------
function layerScores(results) {
  const out = {};
  for (const L of LAYERS) {
    const rs = results.filter((r) => r.layer === L); if (!rs.length) continue;
    const counts = Object.fromEntries(STATUSES.map((s) => [s, rs.filter((r) => r.status === s).length]));
    const comp = rs.filter((r) => r.status !== 'not-comparable' && r.metric !== 'relative-error');
    const s = { fields: rs.length, gating: rs.some((r) => r.gating), counts };
    if (comp.length) { s.compared = comp.length; s.exactMatchRate = round(counts.match / comp.length); s.matchOrLowerRate = round((counts.match + counts.lower) / comp.length); }
    const lists = rs.filter((r) => typeof r.jaccard === 'number');
    if (lists.length) { s.listFields = lists.length; s.jaccardMean = round(lists.reduce((x, r) => x + r.jaccard, 0) / lists.length); s.jaccardMin = round(Math.min(...lists.map((r) => r.jaccard))); }
    const hashes = rs.filter((r) => r.metric === 'hash' && r.status !== 'not-comparable');
    if (hashes.length) { s.hashFields = hashes.length; s.hashEqualRate = round(hashes.filter((r) => r.status === 'match').length / hashes.length); }
    const perf = rs.filter((r) => typeof r.relativeError === 'number');
    if (perf.length) {
      const worst = perf.reduce((w, r) => (r.relativeError > w.relativeError ? r : w));
      s.perfFields = perf.length; s.mape = round(perf.reduce((x, r) => x + r.relativeError, 0) / perf.length); s.worstRelativeError = worst.relativeError; s.worstField = worst.path;
    }
    out[L] = s;
  }
  return out;
}
function verdictOf(results) {
  const g = results.filter((r) => r.gating);
  if (g.some((r) => r.status === 'mismatch' || r.status === 'missing')) return 'fail';
  if (g.some((r) => r.status === 'lower')) return 'pass-host-limited';
  return 'pass';
}

// ---------- main entry ----------
/**
 * @param {object} input
 * @param {{doc: object, file?: string}[]} input.captures
 * @param {object} [input.profile]  parsed profile (make-profile.mjs format)
 * @param {string} [input.profileFile]
 * @param {object} [input.records]  parsed records file
 * @param {string} [input.recordsFile]
 * @param {string} [input.recordId]
 * @param {{doc: object, file?: string}} [input.baseline]
 * @param {string} [input.hostGpu]  "0xVVVV:0xDDDD"
 * @param {Record<string, string>} [input.sourceCaptureKits]  capture id -> kit version of the records' source captures
 * @param {object} [input.options]  { profileOnly, minConfidence, perfTolerance, verbose }
 * @returns {object} report (research/schemas/gpu-dataset-compare.schema.json)
 */
export function compareCaptures({ captures, profile, profileFile, records, recordsFile, recordId, baseline, hostGpu: hostGpuStr, sourceCaptureKits, options = {} }) {
  const opt = { profileOnly: !!options.profileOnly, minConfidence: options.minConfidence ?? 0, perfTolerance: options.perfTolerance ?? 0.15, verbose: !!options.verbose };
  if (!profile && !(records && recordId)) throw new Error('need a profile, or a records file and a record id');
  if (!captures?.length) throw new Error('need at least one capture');
  const exp = buildExpected({ profile, records, recordId, profileOnly: opt.profileOnly, minConfidence: opt.minConfidence });
  const pg = profileGpu(exp, profile, records);
  const hostGpuArg = hostGpuStr ? parseGpuArg(hostGpuStr) : null;
  if (hostGpuStr && !hostGpuArg) throw new Error(`--host-gpu must look like 0x10de:0x2c05, got ${hostGpuStr}`);
  const plan = planEnforcement(exp.fields, baseline?.doc);
  const backends = profile?.gpu?.backends ?? (exp.record ? { webgl: (exp.record.context.backends.webgl || '').split(/\s/)[0].toLowerCase(), webgpu: (exp.record.context.backends.webgpu || '').split(/\s/)[0].toLowerCase() } : null);
  const paths = [...exp.fields.keys()].sort();
  const profileSha = profileFile ? (() => { try { return sha256(readFileSync(profileFile)); } catch { return null; } })() : null;

  const capReports = [...captures].sort((a, b) => (a.doc.captureId < b.doc.captureId ? -1 : a.doc.captureId > b.doc.captureId ? 1 : 0)).map(({ doc: c, file }) => {
    const host = hostGpu(c, { hostGpuArg, baseline: baseline?.doc, records });
    const sameModel = host.device && pg.device ? host.vendor === pg.vendor && (host.device === pg.device || pg.alternates.includes(host.device)) : null;
    const sameArchitecture = sameModel ? true : host.architecture && pg.architecture ? host.architecture === pg.architecture && host.vendor === pg.vendor : null;
    const browser = c.metadata?.browser?.name; const bver = c.metadata?.browser?.version;
    const sw = profileSwitchOf(c);
    const pre = [];
    if (backends) {
      pre.push({ check: 'webgl-backend', ok: backends.webgl === c.metadata?.backend?.angle, expected: backends.webgl ?? null, actual: c.metadata?.backend?.angle ?? null, note: 'ANGLE identity strings apply only when the profile backend equals the running backend (patch 0004)' });
      pre.push({ check: 'webgpu-backend', ok: backends.webgpu === c.metadata?.backend?.webgpu, expected: backends.webgpu ?? null, actual: c.metadata?.backend?.webgpu ?? null });
    }
    pre.push(profilePrecondition(c, sw, profile, profileSha));
    if (exp.record) {
      // exact version, or same browser and major version (Brave records carry the Brave product version, captures the Chromium version)
      const exact = exp.record.context.browsers.includes(`${browser}-${bver}`);
      const major = exp.record.context.browsers.some((x) => x.startsWith(`${browser}-${String(bver).split('.')[0]}.`));
      pre.push({ check: 'browser-in-record-context', ok: exact || major, expected: exp.record.context.browsers.join(', '), actual: `${browser}-${bver}`, ...(exact ? {} : major ? { note: 'same browser and major version; exact version differs' } : {}) });
    }
    pre.push({ check: 'host-gpu-known', ok: !!host.device, expected: null, actual: host.device ? `${host.vendor}:${host.device}` : null, note: host.source });
    const webglBackendOk = !backends || backends.webgl === c.metadata?.backend?.angle;

    const results = paths.map((p) => {
      const e = exp.fields.get(p); const b = baseOf(p); const sc = scopeOf(p);
      const r = { path: p, layer: e.layer, scope: e.scope, metric: 'none', status: 'not-comparable', gating: false };
      if (e.provenance) r.provenance = e.provenance;
      if (typeof e.confidence === 'number') r.confidence = e.confidence;
      if (e.profileDiffersFromRecord) r.profileDiffersFromRecord = true;
      const fin = (extra) => { Object.assign(r, extra); return r; };
      if (sc) {
        if (sc.startsWith('run-')) return fin({ reason: 'record value split by run; run-to-run variation, not a browser value' });
        if (!sc.split('+').includes(browser)) return fin({ reason: `record value scoped to ${sc}; capture is ${browser}` });
      }
      if (IDENTITY_TEMPLATED.has(b) && !webglBackendOk) return fin({ reason: `profile backend ${backends.webgl} differs from capture backend ${c.metadata?.backend?.angle}; the template does not apply` });
      const x = extract(c, b, e.value);
      if (x.notComparable) return fin({ reason: x.notComparable });
      if (x.missing) Object.assign(r, { metric: b.startsWith('perf.') ? 'relative-error' : 'exact', status: 'missing', reason: x.missing });
      else {
        Object.assign(r, compareValue(b, e.value, x.value));
        if (r.metric === 'relative-error' && r.status !== 'missing') r.status = r.relativeError <= opt.perfTolerance ? 'match' : 'mismatch';
        if (x.conflict && r.status === 'match') { r.status = 'mismatch'; r.reason = `contexts disagree: ${x.conflict}`; }
      }
      // layer D: a benchmark of another kit version measures a different workload
      if (r.layer === 'D') {
        const kits = expectedKits(e.recordField, records, sourceCaptureKits); const ck = kitOf(c);
        if (kits && ck && !kits.includes(ck)) {
          delete r.relativeError;
          Object.assign(r, { metric: 'relative-error', status: 'not-comparable', reason: `kit version differs: the expected value was measured with capture kit ${kits.join(', ')}, this capture is kit ${ck}; the benchmark workloads differ between kit versions, so the values are not comparable` });
        }
      }
      // featureStatus keys that the unprofiled baseline of this build already reports differently from the record, with
      // the same value as this capture, are a difference between browser builds (Chromium vs the record's browser), not a
      // profile value
      if (b === 'decisions.featureStatus' && r.status === 'mismatch' && baseline && r.differingKeys?.length) {
        const bx = extract(baseline.doc, b, e.value);
        if ('value' in bx && bx.value && typeof bx.value === 'object') {
          const browserKeys = r.differingKeys.filter((k) => !same(e.value?.[k], bx.value[k]) && same(bx.value[k], x.value?.[k]));
          if (browserKeys.length) {
            const rest = r.differingKeys.filter((k) => !browserKeys.includes(k));
            const from = e.recordField?.capture?.browser ? ` (record measured with ${e.recordField.capture.browser})` : '';
            const note = `browser difference: the baseline capture without a profile (${baseline.doc.captureId}, ${baseline.doc.metadata?.browser?.name ?? '?'} ${baseline.doc.metadata?.browser?.version ?? '?'}) already reports ${browserKeys.join(', ')} with this value${from}`;
            if (rest.length) Object.assign(r, { differingKeys: rest, reason: `${note}; still differing: ${rest.join(', ')}` });
            else Object.assign(r, { status: 'not-comparable', differingKeys: browserKeys, reason: note });
          }
        }
      }
      // host-limit confirmation from a baseline capture of the same host without the profile
      if (r.status === 'lower') {
        const bx = baseline ? extract(baseline.doc, b, e.value) : null;
        if (bx && 'value' in bx) {
          if (same(bx.value, x.value)) r.hostLimit = { confirmed: true, hostValue: display(bx.value) };
          else { r.status = 'mismatch'; r.reason = 'lower than the profile, but not the host value from the baseline capture'; r.hostLimit = { confirmed: false, hostValue: display(bx.value) }; }
        } else r.hostLimit = { confirmed: false };
      }
      // gating: D, render and B describe the card that really runs; patches do not emulate them
      r.gating = r.status !== 'not-comparable';
      if (r.gating && r.layer === 'D') {
        const ref = e.recordField?.capture?.reference === true;
        if (!(sameModel && ref)) { r.gating = false; r.informational = sameModel ? 'expected value is not from a reference host (pilot perf is median of unlocked runs); reported, not gating' : 'host card differs from the profile card (or is unknown); performance is not emulated'; }
      } else if (r.gating && r.layer === 'render' && !sameModel) {
        r.gating = false; r.informational = 'host card differs from the profile card (or is unknown); pixels are not emulated';
      } else if (r.gating && r.layer === 'B' && !sameArchitecture) {
        r.gating = false; r.informational = 'host architecture differs from the profile (or is unknown); numerics are not emulated';
      } else if (r.gating && r.layer === 'meta') r.gating = false;
      // set results carry missingItems/extraItems; hash results carry the two hashes; the full values only with --verbose
      if (opt.verbose || (r.status !== 'match' && r.metric !== 'set' && (r.metric !== 'hash' || r.expectedHash === undefined))) {
        r.expected = display(e.value);
        if ('value' in x) r.actual = display(x.value);
      }
      return r;
    });
    const scores = layerScores(results);
    const counts = Object.fromEntries(STATUSES.map((s) => [s, results.filter((r) => r.status === s).length]));
    return {
      captureId: c.captureId, file: relPath(file) ?? null, kitVersion: c.browserCapture?.kitVersion ?? c.kit?.version ?? null,
      browser: { name: browser ?? null, version: bver ?? null }, backend: { angle: c.metadata?.backend?.angle ?? null, webgpu: c.metadata?.backend?.webgpu ?? null },
      reportedGpu: { vendor: lc(c.metadata?.gpu?.pciVendor) ?? null, device: lc(c.metadata?.gpu?.pciDevice) ?? null, driverVersion: c.metadata?.gpu?.driverVersion ?? null },
      hostGpu: host, sameModel, sameArchitecture, preconditions: pre, counts, scores, verdict: verdictOf(results),
      enforcement: evaluateEnforcement(c, plan), fields: results,
    };
  });

  const all = capReports.flatMap((c) => c.fields);
  const failing = capReports.flatMap((c) => c.fields.filter((r) => r.gating && (r.status === 'mismatch' || r.status === 'missing')).map((r) => `${c.captureId}#${r.path}`));
  const lower = capReports.flatMap((c) => c.fields.filter((r) => r.gating && r.status === 'lower').map((r) => `${c.captureId}#${r.path}`));
  const order = ['pass', 'pass-host-limited', 'fail'];
  const dates = captures.map((c) => c.doc.metadata?.capturedAt?.slice(0, 10)).filter(Boolean).sort();
  const profText = profileFile ? (() => { try { return readFileSync(profileFile, 'utf8'); } catch { return null; } })() : null;
  return {
    $schema: '../../schemas/gpu-dataset-compare.schema.json',
    kind: 'gpu-dataset-compare', tool: 'gpu-dataset/compare', toolVersion: TOOL_VERSION,
    generated: dates.length ? dates[dates.length - 1] : '1970-01-01',
    expected: {
      source: profile ? (exp.record && !opt.profileOnly ? 'profile+record' : 'profile') : 'record',
      ...(profile ? { profile: { file: relPath(profileFile) ?? null, sha256: profText ? sha256(profText) : null, record: profile.gpu?.record ?? null, backends: profile.gpu?.backends ?? null, fields: Object.keys(profile.gpu?.fields ?? {}).length } } : {}),
      ...(exp.record ? { record: { file: relPath(recordsFile) ?? null, id: exp.record.id, recordClass: exp.record.recordClass, label: exp.record.label.text, subject: { name: exp.record.subject.name, pciVendor: exp.record.subject.pciVendor, pciDevice: exp.record.subject.pciDevice, architecture: exp.record.subject.family.architecture } } } : {}),
      profileGpu: { vendor: pg.vendor, device: pg.device, name: pg.name, architecture: pg.architecture, source: pg.source },
      fields: paths.length, byScope: { profile: paths.filter((p) => exp.fields.get(p).scope === 'profile').length, record: paths.filter((p) => exp.fields.get(p).scope === 'record').length },
      inferredFields: paths.filter((p) => exp.fields.get(p).provenance === 'inferred').length,
      droppedLowConfidence: exp.dropped,
    },
    options: { profileOnly: opt.profileOnly, minConfidence: opt.minConfidence, perfTolerance: opt.perfTolerance, baseline: baseline ? relPath(baseline.file) ?? baseline.doc.captureId : null, hostGpu: hostGpuStr ?? null },
    captures: capReports,
    aggregate: {
      captures: capReports.length,
      counts: Object.fromEntries(STATUSES.map((s) => [s, all.filter((r) => r.status === s).length])),
      scores: layerScores(all),
      verdict: capReports.map((c) => c.verdict).reduce((w, v) => (order.indexOf(v) > order.indexOf(w) ? v : w), 'pass'),
      failingFields: failing, hostLimitedFields: lower,
    },
    enforcement: { planned: plan.length, capturedIn: capReports.filter((c) => c.enforcement.captured).length, probes: plan },
  };
}

// ---------- human-readable summary ----------
const pct = (x) => (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const short = (v) => { const s = v === undefined ? 'undefined' : JSON.stringify(v); return s.length > 110 ? s.slice(0, 107) + '...' : s; };
export function summarise(rep, { maxLines = 12 } = {}) {
  const out = []; const e = rep.expected;
  out.push(`expected: ${e.source}${e.profile ? ` (profile ${e.profile.file ?? '?'}, record ${e.profile.record ?? '?'}, ${e.profile.fields} profile fields)` : ''}${e.record ? `; record ${e.record.id} [${e.record.recordClass}]` : ''}; ${e.fields} fields (${e.byScope.profile} profile, ${e.byScope.record} record-only, ${e.inferredFields} inferred)`);
  out.push(`profile GPU: ${e.profileGpu.name ?? '?'} ${e.profileGpu.vendor}:${e.profileGpu.device} (${e.profileGpu.architecture ?? '?'})`);
  for (const c of rep.captures) {
    out.push('');
    out.push(`${c.captureId}  ${c.browser.name} ${c.browser.version}, kit ${c.kitVersion}, ${c.backend.angle}/${c.backend.webgpu}`);
    out.push(`  host GPU ${c.hostGpu.name ?? '?'} ${c.hostGpu.vendor}:${c.hostGpu.device} [${c.hostGpu.source}] -> ${c.sameModel ? 'same model as the profile' : c.sameArchitecture ? 'different model, same architecture' : 'different or unknown card'}`);
    const ps = c.preconditions.find((p) => p.check === 'profile-switch');
    if (ps?.actual) out.push(`  profile ${ps.actual}${ps.note ? ` (${ps.note})` : ''}`);
    const bad = c.preconditions.filter((p) => !p.ok).map((p) => p.check);
    if (bad.length) out.push(`  preconditions not met: ${bad.join(', ')}`);
    const parts = [];
    for (const L of ['A', 'C', 'E', 'B', 'render', 'D']) {
      const s = c.scores[L]; if (!s) continue;
      const tag = s.gating ? '' : ' (info)';
      if (L === 'D') parts.push(`D MAPE ${pct(s.mape)} worst ${pct(s.worstRelativeError)}${tag}`);
      else if (L === 'B' || L === 'render') parts.push(`${L} ${s.counts.match}/${s.hashFields ?? s.compared ?? 0} hashes equal${tag}`);
      else parts.push(`${L} ${s.counts.match}/${s.compared ?? 0} exact (${pct(s.exactMatchRate)})${s.counts.lower ? `, ${s.counts.lower} lower` : ''}${s.jaccardMin != null && s.jaccardMin < 1 ? `, Jaccard min ${s.jaccardMin}` : ''}${tag}`);
    }
    out.push(`  ${parts.join(' | ')}`);
    const ncReasons = {};
    for (const r of c.fields.filter((x) => x.status === 'not-comparable')) { const k = r.hostKept ? 'host value kept' : r.layer === 'meta' ? 'meta' : r.reason?.startsWith('public spec') ? 'spec sheet' : r.reason?.startsWith('record value scoped') ? 'other browser' : r.reason?.startsWith('kit variant') ? 'kit variant' : r.reason?.startsWith('kit version differs') ? 'kit version' : r.reason?.startsWith('browser difference') ? 'browser difference' : r.reason?.startsWith('no DOM scene renders') ? 'no DOM renders' : r.reason?.startsWith('not rendered in this capture') ? 'not rendered' : r.reason?.startsWith('scene page differs') ? 'scene page' : 'other'; ncReasons[k] = (ncReasons[k] ?? 0) + 1; }
    if (Object.keys(ncReasons).length) out.push(`  not comparable: ${Object.entries(ncReasons).sort().map(([k, n]) => `${n} ${k}`).join(', ')}`);
    const issues = c.fields.filter((r) => r.gating && r.status !== 'match');
    for (const r of issues.slice(0, maxLines)) {
      const detail = r.missingItems || r.extraItems ? `missing ${short(r.missingItems ?? [])} extra ${short(r.extraItems ?? [])}` : r.expectedHash ? `expected ${r.expectedHash?.slice(0, 16)} actual ${String(r.actualHash).slice(0, 16)}` : `expected ${short(r.expected)} actual ${short(r.actual)}${r.differingKeys ? ` (keys ${r.differingKeys.join(', ')})` : ''}`;
      out.push(`  ${r.status.toUpperCase()} ${r.path}: ${detail}${r.reason ? ` (${r.reason})` : ''}`);
    }
    if (issues.length > maxLines) out.push(`  ... ${issues.length - maxLines} more in the JSON report`);
    const info = c.fields.filter((r) => !r.gating && r.informational && r.status !== 'match').length;
    if (info) out.push(`  informational differences (not gating): ${info}`);
    out.push(`  verdict: ${c.verdict.toUpperCase()}${c.enforcement.captured ? `; enforcement ${c.enforcement.pass} pass, ${c.enforcement.fail} fail` : ''}`);
  }
  out.push('');
  out.push(`aggregate over ${rep.aggregate.captures} capture(s): ${STATUSES.map((s) => `${s} ${rep.aggregate.counts[s]}`).join(', ')}; verdict ${rep.aggregate.verdict.toUpperCase()}`);
  out.push(`enforcement: ${rep.enforcement.planned} probes planned from the profile; captured in ${rep.enforcement.capturedIn} of ${rep.aggregate.captures} capture(s) (layers.enforcement, written by kit 0.2.3 and later; spec in COMPARE.md)`);
  return out.join('\n');
}

// ---------- schema validation (CLI) ----------
export async function validateReport(rep) {
  const { default: Ajv2020 } = await import('ajv/dist/2020.js');
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const load = (n) => JSON.parse(readFileSync(path.join(SCHEMA_DIR, n), 'utf8'));
  ajv.addSchema(load('common.schema.json'), 'common.schema.json');
  ajv.addSchema(load('gpu-dataset-record.schema.json'));
  const s = load('gpu-dataset-compare.schema.json');
  const ok = ajv.validate(s, rep);
  return { ok, errors: ok ? [] : ajv.errors.slice(0, 8) };
}

// ---------- CLI ----------
async function main(argv) {
  const caps = []; let profileFile, recordsFile, recordId, baselineFile, hostGpuStr, outFile; const opts = {}; let json = false, validate = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--capture') caps.push(next());
    else if (a === '--profile') profileFile = next();
    else if (a === '--records') recordsFile = next();
    else if (a === '--record') recordId = next();
    else if (a === '--baseline') baselineFile = next();
    else if (a === '--host-gpu') hostGpuStr = next();
    else if (a === '--min-confidence') opts.minConfidence = Number(next());
    else if (a === '--perf-tolerance') opts.perfTolerance = Number(next());
    else if (a === '--profile-only') opts.profileOnly = true;
    else if (a === '--out') outFile = next();
    else if (a === '--json') json = true;
    else if (a === '--verbose') opts.verbose = true;
    else if (a === '--no-validate') validate = false;
    else if (a === '-h' || a === '--help') { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 32).map((l) => l.slice(3)).join('\n')); return 0; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else caps.push(a);
  }
  if (!caps.length || (!profileFile && !(recordsFile && recordId))) throw new Error('usage: compare.mjs (--profile <file> [--records <file>] | --records <file> --record <id>) <capture.json>... [--out report.json]');
  const load = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const records = recordsFile ? load(recordsFile) : undefined;
  const rep = compareCaptures({
    captures: caps.map((f) => ({ doc: load(f), file: f })), profile: profileFile ? load(profileFile) : undefined, profileFile,
    records, recordsFile, recordId, baseline: baselineFile ? { doc: load(baselineFile), file: baselineFile } : undefined, hostGpu: hostGpuStr, options: opts,
    ...(records ? { sourceCaptureKits: sourceCaptureKitsFor(records) } : {}),
  });
  if (validate) {
    const v = await validateReport(rep);
    if (!v.ok) { console.error('report does not match gpu-dataset-compare.schema.json:', JSON.stringify(v.errors, null, 1)); return 2; }
  }
  const text = JSON.stringify(rep, null, 2) + '\n';
  if (outFile) writeFileSync(outFile, text);
  if (json) process.stdout.write(text); else console.log(summarise(rep) + (outFile ? `\nreport: ${relPath(outFile)}` : ''));
  return rep.aggregate.verdict === 'fail' ? 1 : 0;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
