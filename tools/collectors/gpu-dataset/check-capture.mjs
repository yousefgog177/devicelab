// Submission checker for GPU dataset captures: phase0-plan.md section 5.4 item 2 (internal consistency at ingestion).
//   node tools/collectors/gpu-dataset/check-capture.mjs [capture.json ...] [--corpus <dir>]... [--records <dir>] [--json]
// With no files it checks every capture in research/gpu-dataset/pilot/captures/. Exit code 1 when any check fails.
//
// Purpose: protect the dataset from malformed, inconsistent or replayed submissions. Every check compares a capture
// with itself or with pinned reference tables (ANGLE string templates, Dawn gpu_info.json and limit tiers, the pilot's
// D3D11 caps, the family's known numerics clusters). It does not judge whether a browser looks like real hardware.
//
// Each check returns pass | warn | fail | skip (skip = not applicable to this capture), with reasons, or browser-modified
// (below). The verdict is fail if any check fails, else warn if any warns or is browser-modified, else pass. API: checkCapture(capture, loadCheckContext(opts), { file });
// pass file when the capture sits in a corpus directory, so its own entry is not reported as a duplicate.
//   schema              valid against research/schemas/gpu-dataset-capture.schema.json
//   renderer-template   UNMASKED_RENDERER_WEBGL matches the ANGLE template of the browser and backend
//                       (research/hardware/angle-strings.json); its vendor and device id match metadata.gpu and the
//                       CDP device list; unmasked vendor, masked strings and the non-WebGL GL_RENDERER agree
//   pci-architecture    metadata.gpu PCI ids map through Dawn gpu_info.json (vendor id, then device-set masks) to the
//                       GPUAdapterInfo vendor and architecture the page reported
//   webgpu-limit-tiers  every WebGPU limit is exactly one of its Dawn tier values (research/hardware/webgpu-tiers.json);
//                       limits of one tier group should sit in a common tier (warn otherwise)
//   d3d11-caps-pattern  WebGL caps on ANGLE D3D11 equal the feature-level pattern (pilot values as the FL 11_x
//                       reference), with vendor-keyed exceptions (NVIDIA skipVSConstantRegisterZero) and per-GPU values
//                       (MAX_SAMPLES) range-checked
//   numerics-clusters   layer B output hashes match a cluster already measured for the family in research/gpu-dataset/
//                       records (warn "new cluster" otherwise: new clusters are expected, not errors)
//   duplicate-payload   the measured payload (browserCapture + systemInfo + native, + renders for kit 0.3.0) hash differs
//                       from every capture in the corpus directories (warn on a replay); captureId not reused
//   render-records      kit 0.3.0 renders: keys unique and equal to render.<scene>[.<variantId>]@<dpr>x[.software]; scene
//                       ids in reference/scenes/manifest.json with the render's DPR in the scene's list (warn otherwise);
//                       screenshot size = viewport x DPR; captureRecord agrees with the render and the capture metadata
//                       (sha256, dpr, gpuPath, path, switches); the software path carries its switch; unstable
//                       screenshots and render errors warn
//
// Browser modifications (Brave). Brave (metadata.browser.name "brave", or "Brave" in browser.product / userAgent)
// farbles some web-visible values with a per-site token that is reset every browser session
// (research/browsers/brave-diff.json: brave-farbling-farbling-token-per-site, brave-farbling-farbling-token-session-reset,
// brave-farbling-canvas, brave-farbling-excluded-schemes; research/browsers/brave.md "Farbling algorithm"). These values
// are browser output, not GPU properties:
//   - d3d11-caps-pattern: a WebGL 2 parameter in BRAVE_WEBGL2_FARBLED that is exactly one below the expected D3D11 value
//     (after the vendor-keyed adjustment) gets status browser-modified instead of fail. Any other deviation, including
//     -1 on another parameter, a WebGL 1 parameter, or a difference other than -1, still fails. brave-diff.json does not
//     carry the WebGL getParameter path (brave.md "Gaps"; only brave-feature-kWebGLBalancedFingerprintingProtection),
//     so the parameter list is the one observed in the Brave 1.101.67 reference captures (3 of 3 runs on http, a
//     different subset each run, every one exactly -1; the Edge 159 runs on the same host match the pattern).
//   - canvas readback is farbled (brave-diff.json brave-farbling-canvas: 512 low-bit flips per readback, new token per
//     session), so canvas pixels differ per run.
// The result carries gpuFactsUsable (false for every Brave capture unless the page was served from file:, where Brave
// does not farble; also false when a browser-modified status was given) and browserModified { browser, reasons, source }.
// Consumers (build-records, the submissions service) should not take GPU facts from a capture with gpuFactsUsable false.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, RESEARCH, stableStringify } from '../lib/fetch-cached.mjs';

const require = createRequire(import.meta.url);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const DEFAULT_CAPDIR = path.join(RESEARCH, 'gpu-dataset', 'pilot', 'captures');
const DAWN_REV = '0538bada48babf48af3401c0a34706536fd46a3d';
const CHROMIUM_BROWSERS = new Set(['chrome', 'edge', 'brave', 'chromium']);

// PCI vendor id -> ANGLE vendor constant (keys of angle-strings.json vendorNames). Values are the PCI-SIG vendor ids
// ANGLE uses in src/libANGLE/renderer/driver_utils.h (QUALCOMM_DXGI is the ACPI-style id Qualcomm reports through DXGI).
const ANGLE_VENDOR_BY_ID = { 0x1002: 'AMD', 0x13b5: 'ARM', 0x106b: 'APPLE', 0x14e4: 'BROADCOM', 0x1ae0: 'GOOGLE', 0x8086: 'INTEL', 0x10005: 'MESA', 0x1414: 'MICROSOFT', 0x10de: 'NVIDIA', 0x1010: 'POWERVR', 0x4d4f4351: 'QUALCOMM_DXGI', 0x5143: 'QUALCOMM_DXGI', 0x144d: 'SAMSUNG', 0x15ad: 'VMWARE', 0x1af4: 'VIRTIO' };

// ANGLE D3D11 WebGL caps, feature level 11_x reference: the RTX 5070 Ti pilot captures (5 of 5 identical, Edge 159,
// Chrome 158, Brave 159; ANGLE a7c669049dfa). On D3D11, d3d11::GenerateCaps derives these from the feature level
// (.cache/sources/gpu-identity-options/angle-a7c669049dfa/src_libANGLE_renderer_d3d_d3d11_renderer11_utils.cpp:1111-1285).
const D3D11_FL11_REF = {
  MAX_TEXTURE_SIZE: 16384, MAX_CUBE_MAP_TEXTURE_SIZE: 16384, MAX_RENDERBUFFER_SIZE: 16384, MAX_VIEWPORT_DIMS: [32767, 32767], MAX_TEXTURE_IMAGE_UNITS: 16, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 32,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 16, MAX_VERTEX_ATTRIBS: 16, MAX_VERTEX_UNIFORM_VECTORS: 4095, MAX_FRAGMENT_UNIFORM_VECTORS: 1024, MAX_VARYING_VECTORS: 30, ALIASED_LINE_WIDTH_RANGE: [1, 1],
  ALIASED_POINT_SIZE_RANGE: [1, 1024], SUBPIXEL_BITS: 4, RED_BITS: 8, GREEN_BITS: 8, BLUE_BITS: 8, ALPHA_BITS: 8, DEPTH_BITS: 24, STENCIL_BITS: 0, SAMPLES: 4, SAMPLE_BUFFERS: 1,
  IMPLEMENTATION_COLOR_READ_FORMAT: 6408, IMPLEMENTATION_COLOR_READ_TYPE: 5121, MAX_3D_TEXTURE_SIZE: 2048, MAX_ARRAY_TEXTURE_LAYERS: 2048, MAX_DRAW_BUFFERS: 8, MAX_COLOR_ATTACHMENTS: 8,
  MAX_SAMPLES: 8, MAX_ELEMENT_INDEX: 4294967294, MAX_SERVER_WAIT_TIMEOUT: 0, MAX_CLIENT_WAIT_TIMEOUT_WEBGL: 0, MAX_TEXTURE_LOD_BIAS: 2, MAX_UNIFORM_BUFFER_BINDINGS: 24, MAX_UNIFORM_BLOCK_SIZE: 65536,
  MAX_VERTEX_UNIFORM_COMPONENTS: 16380, MAX_FRAGMENT_UNIFORM_COMPONENTS: 4096, MAX_VARYING_COMPONENTS: 120, MAX_VERTEX_OUTPUT_COMPONENTS: 120, MAX_FRAGMENT_INPUT_COMPONENTS: 120,
  MAX_COMBINED_UNIFORM_BLOCKS: 24, MAX_VERTEX_UNIFORM_BLOCKS: 12, MAX_FRAGMENT_UNIFORM_BLOCKS: 12, MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS: 212988, MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS: 200704,
  MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS: 4, MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS: 120, MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS: 4, MIN_PROGRAM_TEXEL_OFFSET: -8, MAX_PROGRAM_TEXEL_OFFSET: 7,
  UNIFORM_BUFFER_OFFSET_ALIGNMENT: 256, MAX_ELEMENTS_VERTICES: 2147483647, MAX_ELEMENTS_INDICES: 2147483647, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 16, QUERY_COUNTER_BITS_TIME_ELAPSED: 64,
  MAX_DRAW_BUFFERS_WEBGL: 8,
};
// Vendor-keyed: ANGLE enables skipVSConstantRegisterZero only on NVIDIA (renderer11_utils.cpp:2171), which lowers the
// vertex uniform vectors by one (renderer11_utils.cpp:1190-1192). Measured: WARP reports 4096 / 16384 / 212992
// (research/gpu-identity-options.md section 5.6; .cache/sources/gpu-identity-options/probes/out-warp2.json).
const D3D11_VENDOR_KEYED = {
  MAX_VERTEX_UNIFORM_VECTORS: { nvidia: 4095, other: 4096 },
  MAX_VERTEX_UNIFORM_COMPONENTS: { nvidia: 16380, other: 16384 },
  MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS: { nvidia: 212988, other: 212992 },
};
// Per-GPU on D3D11 (resolved per format from CheckMultisampleQualityLevels): NVIDIA 8, WARP 16 measured.
const D3D11_PER_GPU = { MAX_SAMPLES: (v) => [4, 8, 16, 32].includes(v) };
const PRECISION_REF = { FLOAT: [127, 127, 23], INT: [31, 30, 0] };
// Brave: WebGL 2 parameters seen farbled by exactly -1 in the Brave 1.101.67 reference captures
// (research/gpu-dataset/reference/captures/*brave159*; see the header). Only these, only WebGL 2, only -1.
const BRAVE_WEBGL2_FARBLED = new Set(['MAX_VERTEX_UNIFORM_COMPONENTS', 'MAX_FRAGMENT_UNIFORM_COMPONENTS', 'MAX_VARYING_COMPONENTS', 'MAX_VERTEX_OUTPUT_COMPONENTS', 'MAX_FRAGMENT_INPUT_COMPONENTS', 'MAX_COMBINED_UNIFORM_BLOCKS', 'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS']);
const BRAVE_SOURCE = 'research/browsers/brave-diff.json';
const isBrave = (md) => md?.browser?.name === 'brave' || /\bBrave\b/i.test(md?.browser?.product ?? '') || /\bBrave\//.test(md?.browser?.userAgent ?? '');

// ---------- reference loading ----------
function jsEnumCase(name) { // dawn generator/dawn_gpu_info_generator.py Name.js_enum_case
  const ch = name.split(' '); let r = ch[0].toLowerCase();
  for (const c of ch.slice(1)) { if (!/\d$/.test(r)) r += '-'; r += c.toLowerCase(); }
  return r;
}
function loadDawn(root) {
  const file = path.join(root, '.cache', 'sources', 'webgpu-tiers', DAWN_REV, 'src_dawn_gpu_info.json');
  const j = readJson(file); const vendors = [];
  for (const [key, v] of Object.entries(j.vendors)) {
    if (key.startsWith('_')) continue;
    const sets = (v.devices ?? []).filter((d) => !d.internal).map((d) => ({ mask: d.mask ? Number(d.mask) >>> 0 : 0xffffffff, archs: Object.entries(d.architecture ?? {}).filter(([a]) => !a.startsWith('_')).map(([a, ids]) => [a, ids.map((x) => Number(x) >>> 0)]) }));
    vendors.push({ id: Number(v.id), name: v.name_override ?? key, sets });
  }
  return { file: path.relative(root, file).replace(/\\/g, '/'), vendors };
}
function dawnLookup(dawn, vendorId, deviceId) {
  const v = dawn.vendors.find((x) => x.id === vendorId);
  if (!v) return { vendor: '', architecture: '', vendorKnown: false };
  for (const s of v.sets) for (const [arch, ids] of s.archs) if (ids.includes(((deviceId & s.mask) >>> 0))) return { vendor: jsEnumCase(v.name), architecture: jsEnumCase(arch), vendorKnown: true, dawnVendor: v.name, dawnArchitecture: arch, mask: '0x' + s.mask.toString(16).toUpperCase() };
  return { vendor: jsEnumCase(v.name), architecture: '', vendorKnown: true, dawnVendor: v.name };
}
// "{name}" / "{name:0x%08X}" placeholders -> regex groups; a repeated name must repeat the same text.
function compileTemplate(t) {
  let re = '^'; let last = 0; const names = []; const m = /\{([^{}]*)\}/g; let x;
  while ((x = m.exec(t))) {
    re += t.slice(last, x.index).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const [name, fmt] = x[1].split(':').map((s) => s.trim()); const seen = names.indexOf(name);
    if (seen >= 0) re += `\\${seen + 1}`;
    else { names.push(name); re += fmt && /0x%08X/i.test(fmt) ? '(0x[0-9A-F]{8})' : name === 'sm' ? '(\\d_\\d)' : '(.+?)'; }
    last = m.lastIndex;
  }
  re += t.slice(last).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
  const rx = new RegExp(re);
  return (s) => { const r = rx.exec(s); if (!r) return null; return Object.fromEntries(names.map((n, i) => [n, r[i + 1]])); };
}
function loadAngle(root) {
  const a = readJson(path.join(root, 'research', 'hardware', 'angle-strings.json'));
  const rec = (id) => a.records.find((r) => r.id === id);
  const d3d = rec('angle-d3d11').template;
  const masked = /RENDERER = "([^"]+)"; VENDOR = "([^"]+)"/.exec(rec('chromium-masked').template);
  return {
    vendorNames: a.vendorNames,
    templates: { d3d11: compileTemplate(d3d), d3d11on12: compileTemplate(d3d.replace('Direct3D11 ', 'Direct3D11on12 ')), vulkan: compileTemplate(rec('angle-vulkan').template), metal: compileTemplate(rec('angle-metal').template), opengl: compileTemplate(rec('angle-opengl').template) },
    unmaskedVendor: compileTemplate(rec('chromium-unmasked-vendor').template),
    masked: { renderer: masked[1], vendor: masked[2] },
  };
}
function loadTiers(root) {
  const t = readJson(path.join(root, 'research', 'hardware', 'webgpu-tiers.json'));
  const limits = {}; const groups = {};
  for (const g of t.records.filter((r) => r.kind === 'limit-group')) {
    groups[g.group] = g.limits.map((l) => l.name);
    for (const l of g.limits) limits[l.name] = { group: g.group, cls: l.class, values: l.values };
  }
  return { limits, groups };
}
function loadClusters(recordsDir) {
  const byFamily = new Map(); // "vendor/architecture" -> { fn: Map(api.fn -> Set(sha)), special: Map(api -> Set), filter: Set, records: [] }
  if (!existsSync(recordsDir)) return byFamily;
  for (const f of readdirSync(recordsDir).filter((x) => x.endsWith('.json')).sort()) {
    for (const r of readJson(path.join(recordsDir, f)).records ?? []) {
      const fam = `${r.subject.family.vendor}/${r.subject.family.architecture}`;
      if (!byFamily.has(fam)) byFamily.set(fam, { fn: new Map(), special: new Map(), filter: new Set(), records: [] });
      const c = byFamily.get(fam); if (Object.values(r.fields).some((v) => v.provenance === 'measured')) c.records.push(r.id);
      for (const [k, v] of Object.entries(r.fields)) {
        if (v.provenance !== 'measured') continue; // inferred copies are not evidence of a cluster
        const b = k.replace(/@.*$/, ''); let m;
        if ((m = /^numerics\.(webgpu|webgl)\.(\w+?)(\.perRange)?$/.exec(b)) && v.value?.outputSha256) { const key = `${m[1]}.${m[2]}`; if (!c.fn.has(key)) c.fn.set(key, new Set()); c.fn.get(key).add(v.value.outputSha256); }
        else if ((m = /^numerics\.(webgpu|webgl)\.special$/.exec(b))) { if (!c.special.has(m[1])) c.special.set(m[1], new Set()); c.special.get(m[1]).add(sha256(stableStringify(v.value))); }
        else if (b === 'numerics.webgpu.filterWeights') c.filter.add(sha256(stableStringify(v.value)));
      }
    }
  }
  return byFamily;
}
export const payloadSha256 = (cap) => sha256(stableStringify({ browserCapture: cap.browserCapture ?? null, systemInfo: cap.systemInfo ?? null, native: cap.native ?? null, ...(cap.renders ? { renders: cap.renders } : {}) }));
function loadCorpus(dirs) {
  const out = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((x) => x.endsWith('.json')).sort()) {
      const p = path.resolve(d, f); let c; try { c = readJson(p); } catch { continue; }
      if (!c?.captureId) continue;
      out.push({ file: p, captureId: c.captureId, payloadSha256: payloadSha256(c) });
    }
  }
  return out;
}

export function loadCheckContext({ root = ROOT, corpusDirs = [DEFAULT_CAPDIR], recordsDir = path.join(RESEARCH, 'gpu-dataset', 'records') } = {}) {
  const Ajv2020 = require('ajv/dist/2020.js'); const addFormats = require('ajv-formats');
  const ajv = new Ajv2020({ allErrors: true, strict: false }); (addFormats.default ?? addFormats)(ajv);
  const S = path.join(root, 'research', 'schemas');
  ajv.addSchema(readJson(path.join(S, 'common.schema.json')), 'common.schema.json');
  const capSchema = readJson(path.join(S, 'gpu-dataset-capture.schema.json')); ajv.addSchema(capSchema);
  const manifestFile = path.join(root, 'reference', 'scenes', 'manifest.json');
  const manifest = existsSync(manifestFile) ? readJson(manifestFile) : null;
  return { root, validate: ajv.getSchema(capSchema.$id), angle: loadAngle(root), dawn: loadDawn(root), tiers: loadTiers(root), clusters: loadClusters(recordsDir), corpus: loadCorpus(corpusDirs), manifest };
}

// ---------- checks ----------
const hexId = (v) => (v == null || v === '' ? null : (typeof v === 'number' ? v : parseInt(String(v), 16)) >>> 0);
const fmtHex = (n, w = 4) => '0x' + n.toString(16).padStart(w, '0');
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const worst = (rs) => (rs.some((r) => r[0] === 'fail') ? 'fail' : rs.some((r) => r[0] === 'browser-modified') ? 'browser-modified' : rs.some((r) => r[0] === 'warn') ? 'warn' : rs.some((r) => r[0] === 'pass') ? 'pass' : 'skip');
const result = (id, rs) => ({ id, status: worst(rs), reasons: rs.map(([s, t]) => `${s}: ${t}`) });

function checkSchema(cap, ctx) {
  const ok = ctx.validate(cap);
  if (ok) return result('schema', [['pass', `valid against gpu-dataset-capture.schema.json (schemaVersion ${cap.schemaVersion})`]]);
  return result('schema', ctx.validate.errors.slice(0, 8).map((e) => ['fail', `${e.instancePath || '/'} ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`]));
}

const ANGLE_BACKEND = { d3d11: 'd3d11', d3d11on12: 'd3d11on12', vulkan: 'vulkan', swiftshader: 'vulkan', metal: 'metal', gl: 'opengl', gles: 'opengl' };
function checkRenderer(cap, ctx) {
  const rs = []; const md = cap.metadata; const A = cap.browserCapture?.layers?.A;
  if (!cap.browserCapture) return result('renderer-template', [['skip', 'no probe page in the capture (browserCapture null, run-cdp.mjs --no-probe)']]);
  if (!CHROMIUM_BROWSERS.has(md.browser.name)) return result('renderer-template', [['skip', `browser "${md.browser.name}": only Chromium-family ANGLE strings have templates here`]]);
  const gl = A?.webgl2?.available !== false && A?.webgl2?.unmaskedRenderer ? A.webgl2 : A?.webgl1;
  if (!gl?.unmaskedRenderer) return result('renderer-template', [['warn', 'no WebGL unmasked renderer in the capture']]);
  const ur = gl.unmaskedRenderer;
  let parsed = null, backend = null;
  for (const [b, t] of Object.entries(ctx.angle.templates)) { const p = t(ur); if (p) { parsed = p; backend = b; break; } }
  if (!parsed) return result('renderer-template', [['fail', `"${ur}" matches no Chromium ANGLE template in angle-strings.json`]]);
  const claimed = ANGLE_BACKEND[md.backend.angle];
  rs.push([claimed === backend ? 'pass' : 'fail', `renderer matches template angle-${backend === 'd3d11on12' ? 'd3d11 (Direct3D11on12 form)' : backend}; metadata.backend.angle is "${md.backend.angle}"`]);
  if (md.backend.glImplementationParts && !md.backend.glImplementationParts.includes(`angle=${backend === 'opengl' ? 'gl' : backend}`)) rs.push(['warn', `glImplementationParts "${md.backend.glImplementationParts}" does not name angle=${backend}`]);
  // vendor
  const vid = hexId(md.gpu.pciVendor); const vkey = ANGLE_VENDOR_BY_ID[vid]; const vshort = vkey ? ctx.angle.vendorNames[vkey] : null;
  if ('vendorShort' in parsed) {
    if (!vshort) rs.push(['warn', `PCI vendor ${md.gpu.pciVendor} has no ANGLE vendor name in the table; vendor element "${parsed.vendorShort}" unchecked`]);
    else rs.push([parsed.vendorShort === vshort ? 'pass' : 'fail', `vendor element "${parsed.vendorShort}"; ANGLE name for PCI vendor ${md.gpu.pciVendor} is "${vshort}"`]);
  }
  // device id
  const devKey = Object.keys(parsed).find((k) => /^device(Id|ID)$/.test(k));
  const did = hexId(md.gpu.pciDevice);
  if (devKey) {
    const inStr = parseInt(parsed[devKey], 16) >>> 0;
    rs.push([did != null && inStr === did ? 'pass' : 'fail', `device id in renderer ${parsed[devKey]}; metadata.gpu.pciDevice ${md.gpu.pciDevice}`]);
  } else rs.push(['skip', `template angle-${backend} carries no device id`]);
  const active = cap.systemInfo?.devices?.[0];
  if (active) {
    rs.push([active.vendorId === vid && active.deviceId === did ? 'pass' : 'fail', `CDP active device ${fmtHex(active.vendorId)}:${fmtHex(active.deviceId)} vs metadata.gpu ${md.gpu.pciVendor}:${md.gpu.pciDevice}`]);
    if (parsed.dxgiAdapterDescription && active.deviceString) rs.push([parsed.dxgiAdapterDescription === active.deviceString ? 'pass' : 'warn', `adapter description "${parsed.dxgiAdapterDescription}"; CDP deviceString "${active.deviceString}"`]);
  }
  if (parsed.sm && !['5_0', '4_1', '4_0'].includes(parsed.sm)) rs.push(['fail', `shader model ${parsed.sm} is not one ANGLE D3D11 prints (5_0, 4_1, 4_0)`]);
  // the other strings
  if (A?.webgl1?.unmaskedRenderer && A?.webgl2?.unmaskedRenderer) rs.push([A.webgl1.unmaskedRenderer === A.webgl2.unmaskedRenderer ? 'pass' : 'fail', 'WebGL 1 and WebGL 2 unmasked renderers ' + (A.webgl1.unmaskedRenderer === A.webgl2.unmaskedRenderer ? 'identical' : 'differ')]);
  if (vshort && ['d3d11', 'd3d11on12', 'vulkan', 'metal'].includes(backend)) rs.push([gl.unmaskedVendor === `Google Inc. (${vshort})` && ctx.angle.unmaskedVendor(gl.unmaskedVendor) ? 'pass' : 'fail', `unmasked vendor "${gl.unmaskedVendor}"; template gives "Google Inc. (${vshort})"`]);
  for (const t of ['webgl2', 'webgl1']) if (A?.[t]?.renderer !== undefined) rs.push([A[t].renderer === ctx.angle.masked.renderer && A[t].vendor === ctx.angle.masked.vendor ? 'pass' : 'fail', `${t} masked strings "${A[t].vendor}" / "${A[t].renderer}"`]);
  const nonWebgl = cap.systemInfo?.auxAttributes?.glRenderer;
  if (nonWebgl) {
    if (backend === 'd3d11' || backend === 'd3d11on12') { const want = ur.replace(/, D3D11\)$/, `, D3D11-${md.gpu.driverVersion})`); rs.push([nonWebgl === want ? 'pass' : 'fail', `non-WebGL GL_RENDERER "${nonWebgl}"; expected WebGL string with "-${md.gpu.driverVersion}" appended to the version element`]); }
    else rs.push([nonWebgl.startsWith(ur.slice(0, -1)) ? 'pass' : 'fail', 'non-WebGL GL_RENDERER extends the WebGL string']);
  }
  return result('renderer-template', rs);
}

function checkArchitecture(cap, ctx) {
  const md = cap.metadata; const W = cap.browserCapture?.layers?.A?.webgpu;
  const vid = hexId(md.gpu.pciVendor), did = hexId(md.gpu.pciDevice);
  if (vid == null || did == null) return result('pci-architecture', [['warn', 'metadata.gpu carries no PCI ids']]);
  const want = dawnLookup(ctx.dawn, vid, did);
  const rs = [];
  if (!want.vendorKnown) rs.push(['warn', `PCI vendor ${md.gpu.pciVendor} is not in Dawn gpu_info.json; Dawn reports empty vendor and architecture`]);
  else if (!want.architecture) rs.push(['warn', `device ${md.gpu.pciDevice} matches no ${want.dawnVendor} device set in gpu_info.json; Dawn reports an empty architecture`]);
  for (const k of ['default', 'lowPower', 'highPerformance', 'compatibility']) if (W?.[k]?.available && !W[k].info) rs.push(['warn', `${k} adapter is available but carries no adapter info`]);
  const adapters = ['default', 'lowPower', 'highPerformance', 'compatibility'].map((k) => [k, W?.[k]]).filter(([, a]) => a?.available && a.info);
  if (!adapters.length) return result('pci-architecture', [...rs, ['skip', 'no WebGPU adapter in the capture']]);
  for (const [k, a] of adapters) {
    if (a.info.isFallbackAdapter) { rs.push(['skip', `${k} adapter is a fallback adapter (not the PCI device)`]); continue; }
    const ok = a.info.vendor === want.vendor && a.info.architecture === want.architecture;
    rs.push([ok ? 'pass' : 'fail', `${k} adapter reports ${a.info.vendor}/${a.info.architecture || '""'}; ${md.gpu.pciVendor}:${md.gpu.pciDevice} maps to ${want.vendor || '""'}/${want.architecture || '""'}${want.mask ? ` (Dawn "${want.dawnVendor}" device set, mask ${want.mask}, architecture "${want.dawnArchitecture}")` : ''}`]);
  }
  return result('pci-architecture', rs);
}

function checkTiers(cap, ctx) {
  const W = cap.browserCapture?.layers?.A?.webgpu; const rs = [];
  const adapters = ['default', 'lowPower', 'highPerformance', 'compatibility'].map((k) => [k, W?.[k]]).filter(([, a]) => a?.available && a.limits && !a.info?.isFallbackAdapter);
  if (!adapters.length) return result('webgpu-limit-tiers', [['skip', 'no hardware WebGPU adapter in the capture']]);
  for (const [k, a] of adapters) {
    let n = 0; const bad = [], unknown = [], symbolic = [], tiersOf = {};
    for (const [name, v] of Object.entries(a.limits)) {
      const t = ctx.tiers.limits[name];
      if (!t) { unknown.push(name); continue; }
      n++;
      const hit = Object.entries(t.values).filter(([, tv]) => typeof tv === 'number' && tv === v).map(([tn]) => tn);
      const sym = Object.entries(t.values).filter(([, tv]) => typeof tv !== 'number').map(([tn]) => tn);
      if (!hit.length && sym.length) { symbolic.push(`${name}=${v}`); tiersOf[name] = null; continue; }
      if (!hit.length) { bad.push(`${name}=${v} (tiers: ${Object.entries(t.values).map(([tn, tv]) => `${tn} ${typeof tv === 'number' ? tv : tv.symbolic}`).join(', ')})`); continue; }
      tiersOf[name] = new Set([...hit, ...sym]);
    }
    if (bad.length) rs.push(['fail', `${k} adapter: ${bad.length} limit(s) not equal to any Dawn tier value: ${bad.join('; ')}`]);
    else rs.push(['pass', `${k} adapter: ${n - symbolic.length} of ${n} tabled limits are exact tier values`]);
    if (symbolic.length) rs.push(['warn', `${k} adapter: only a symbolic tier value is known for ${symbolic.join(', ')}`]);
    if (unknown.length) rs.push(['warn', `${k} adapter: ${unknown.length} limit(s) not in webgpu-tiers.json, unchecked: ${unknown.join(', ')}`]);
    for (const [g, names] of Object.entries(ctx.tiers.groups)) {
      const sets = names.filter((x) => tiersOf[x]).map((x) => tiersOf[x]); if (sets.length < 2) continue;
      const common = [...sets[0]].filter((tn) => sets.every((s) => s.has(tn)));
      if (!common.length) rs.push(['warn', `${k} adapter: limits of group ${g} sit in no common tier (${names.filter((x) => tiersOf[x]).map((x) => `${x}: ${[...tiersOf[x]].join('/')}`).join('; ')}); Dawn clamps a whole group to one tier`]);
    }
  }
  return result('webgpu-limit-tiers', rs);
}

function checkD3D11Caps(cap) {
  const md = cap.metadata; const A = cap.browserCapture?.layers?.A;
  if (!cap.browserCapture) return result('d3d11-caps-pattern', [['skip', 'no probe page in the capture (browserCapture null, run-cdp.mjs --no-probe)']]);
  if (!CHROMIUM_BROWSERS.has(md.browser.name) || !['d3d11', 'd3d11on12'].includes(md.backend.angle)) return result('d3d11-caps-pattern', [['skip', `applies to Chromium on ANGLE D3D11 (this capture: ${md.browser.name}, angle ${md.backend.angle})`]]);
  const sm = /vs_(\d_\d) ps_/.exec(A?.webgl2?.unmaskedRenderer ?? A?.webgl1?.unmaskedRenderer ?? '')?.[1];
  if (sm !== '5_0') return result('d3d11-caps-pattern', [['warn', `shader model ${sm ?? 'unknown'} means feature level below 11_0; only an FL 11_x reference exists, caps unchecked`]]);
  const nvidia = hexId(md.gpu.pciVendor) === 0x10de; const brave = isBrave(md); const rs = [];
  for (const t of ['webgl2', 'webgl1']) {
    const P = A?.[t]?.params; if (!P) continue;
    const bad = [], extra = [], keyed = [], farbled = [];
    // Brave farbling: exactly one below the expected value, on a listed WebGL 2 parameter (see BRAVE_WEBGL2_FARBLED)
    const braveFarbled = (k, v, want) => brave && t === 'webgl2' && BRAVE_WEBGL2_FARBLED.has(k) && typeof v === 'number' && typeof want === 'number' && v === want - 1;
    for (const [k, v] of Object.entries(P)) {
      if (D3D11_VENDOR_KEYED[k]) { const want = D3D11_VENDOR_KEYED[k][nvidia ? 'nvidia' : 'other']; if (v === want) keyed.push(`${k}=${v}`); else if (braveFarbled(k, v, want)) farbled.push(`${k}=${v} (expected ${want}, vendor-keyed)`); else bad.push(`${k}=${JSON.stringify(v)} (vendor-keyed: ${nvidia ? 'NVIDIA' : 'non-NVIDIA'} value is ${want})`); continue; }
      if (D3D11_PER_GPU[k]) { if (!D3D11_PER_GPU[k](v)) bad.push(`${k}=${JSON.stringify(v)} (per-GPU, must be 4, 8, 16 or 32)`); continue; }
      if (!(k in D3D11_FL11_REF)) { extra.push(k); continue; }
      if (eq(v, D3D11_FL11_REF[k])) continue;
      if (braveFarbled(k, v, D3D11_FL11_REF[k])) farbled.push(`${k}=${v} (expected ${D3D11_FL11_REF[k]})`);
      else bad.push(`${k}=${JSON.stringify(v)} (FL 11_x pattern ${JSON.stringify(D3D11_FL11_REF[k])})`);
    }
    rs.push(bad.length ? ['fail', `${t}: ${bad.length} parameter(s) off the D3D11 FL 11_x pattern${brave ? ' and not Brave farbling' : ''}: ${bad.join('; ')}`] : ['pass', `${t}: ${Object.keys(P).length - extra.length - farbled.length} parameters follow the FL 11_x pattern${keyed.length ? `; vendor-keyed values for ${nvidia ? 'NVIDIA (ANGLE skipVSConstantRegisterZero)' : 'a non-NVIDIA vendor'}: ${keyed.join(', ')}` : ''}`]);
    if (farbled.length) rs.push(['browser-modified', `${t}: ${farbled.length} parameter(s) exactly one below the pattern, Brave WebGL farbling (per-session token, ${BRAVE_SOURCE}; browser output, not a GPU property): ${farbled.join('; ')}`]);
    if (extra.length) rs.push(['warn', `${t}: parameter(s) without a reference value: ${extra.join(', ')}`]);
    const prec = A[t].precision ?? {}; const pbad = Object.entries(prec).filter(([k, v]) => !eq(v, PRECISION_REF[k.endsWith('FLOAT') ? 'FLOAT' : 'INT'])).map(([k, v]) => `${k}=${JSON.stringify(v)}`);
    rs.push(pbad.length ? ['fail', `${t}: precision formats off the D3D11 pattern (float [127,127,23], int [31,30,0]): ${pbad.join('; ')}`] : ['pass', `${t}: ${Object.keys(prec).length} precision formats follow the D3D11 pattern`]);
  }
  return result('d3d11-caps-pattern', rs.length ? rs : [['warn', 'no WebGL parameters in the capture']]);
}

function checkNumerics(cap, ctx) {
  const md = cap.metadata; const B = cap.browserCapture?.layers?.B;
  if (!B || (!B.webgpu && !B.webgl)) return result('numerics-clusters', [['skip', 'no layer B numerics in the capture']]);
  const fam = dawnLookup(ctx.dawn, hexId(md.gpu.pciVendor) ?? -1, hexId(md.gpu.pciDevice) ?? -1);
  const key = `${fam.vendor}/${fam.architecture}`; const cl = ctx.clusters.get(key);
  if (!cl || !cl.records.length) return result('numerics-clusters', [['warn', `no measured record for family ${key || '(unknown)'}: every numerics hash is a new cluster`]]);
  const rs = []; const newFns = []; let known = 0, total = 0;
  for (const api of ['webgpu', 'webgl']) for (const f of B[api]?.functions ?? []) { total++; if (cl.fn.get(`${api}.${f.function}`)?.has(f.outputSha256)) known++; else newFns.push(`${api}.${f.function} ${f.outputSha256.slice(0, 12)}`); }
  rs.push([newFns.length ? 'warn' : 'pass', `${known}/${total} function output hashes match a known ${key} cluster (measured fields of ${cl.records.join(', ')})${newFns.length ? `; new cluster(s): ${newFns.join(', ')}` : ''}`]);
  for (const api of ['webgpu', 'webgl']) if (B[api]?.special) { const h = sha256(stableStringify(B[api].special)); rs.push([cl.special.get(api)?.has(h) ? 'pass' : 'warn', `${api} special values ${cl.special.get(api)?.has(h) ? 'match a known cluster' : `are a new cluster (${h.slice(0, 12)})`}`]); }
  if (B.webgpuFilterWeights) { const w = B.webgpuFilterWeights; const h = sha256(stableStringify({ distinctWeights: w.distinctWeights, impliedSubtexelBits: w.impliedSubtexelBits, weights: w.weights })); rs.push([cl.filter.has(h) ? 'pass' : 'warn', `filter weights ${cl.filter.has(h) ? 'match a known cluster' : `are a new cluster (${h.slice(0, 12)})`}`]); }
  return result('numerics-clusters', rs);
}

function checkDuplicate(cap, ctx, file) {
  const h = payloadSha256(cap); const self = file ? path.resolve(file) : null; const rs = [];
  // the capture's own corpus entry: same file, or (when no file is given) same captureId with an identical payload
  const others = ctx.corpus.filter((c) => (self ? c.file !== self : !(c.captureId === cap.captureId && c.payloadSha256 === h)));
  const same = others.filter((c) => c.payloadSha256 === h);
  rs.push(same.length ? ['warn', `payload ${h.slice(0, 16)} identical to ${same.map((c) => `${c.captureId} (${path.basename(c.file)})`).join(', ')}: replay or duplicate upload`] : ['pass', `payload ${h.slice(0, 16)} differs from ${others.length} corpus capture(s)`]);
  const idClash = others.filter((c) => c.captureId === cap.captureId && c.payloadSha256 !== h);
  if (idClash.length) rs.push(['warn', `captureId ${cap.captureId} already used by ${idClash.map((c) => path.basename(c.file)).join(', ')} with a different payload`]);
  return result('duplicate-payload', rs);
}

function checkRenders(cap, ctx) {
  const R = cap.renders;
  if (!R) return result('render-records', [['skip', 'no renders section (kit < 0.3.0 or run without --scenes)']]);
  const rs = []; const sw = cap.metadata.launch?.switches ?? []; const scenes = R.scenes ?? [];
  const byId = new Map((ctx.manifest?.scenes ?? []).map((s) => [s.scene, s]));
  const softSwitch = ctx.manifest?.captureRecord?.softwarePath?.chromium?.switch ?? '--disable-gpu-rasterization';
  if (R.gpuPath === 'software') rs.push([sw.includes(softSwitch) && (R.gpuPathSwitches ?? []).includes(softSwitch) ? 'pass' : 'fail', `software path: ${softSwitch} ${sw.includes(softSwitch) ? 'is' : 'is NOT'} in metadata.launch.switches`]);
  const keys = new Map(); const bad = [], warnDpr = [], size = [], rec = [], unstable = [];
  for (const x of scenes) {
    const want = `render.${x.scene}${x.variantId ? `.${x.variantId}` : ''}@${x.dpr}x${x.gpuPath !== 'hardware' ? `.${x.gpuPath}` : ''}`;
    if (x.key !== want) bad.push(`${x.key} (expected ${want})`);
    keys.set(x.key, (keys.get(x.key) ?? 0) + 1);
    if (x.gpuPath !== R.gpuPath) bad.push(`${x.key}: gpuPath ${x.gpuPath} differs from renders.gpuPath ${R.gpuPath}`);
    const m = byId.get(x.scene);
    if (ctx.manifest && !m) bad.push(`${x.key}: scene ${x.scene} not in reference/scenes/manifest.json`);
    else if (m && !m.dpr.includes(x.dpr)) warnDpr.push(`${x.key} (manifest DPRs ${m.dpr.join(', ')})`);
    const z = x.zoom ?? 1; const vw = x.cssViewport ?? x.viewport;
    if (Math.abs(x.width - vw[0] * x.dpr * z) > 1 || Math.abs(x.height - vw[1] * x.dpr * z) > 1) size.push(`${x.key} ${x.width}x${x.height} (viewport ${vw.join('x')} x ${x.dpr * z})`);
    const c = x.captureRecord;
    const recBad = [c.sha256 !== x.rgbaSha256 && 'sha256', c.dpr !== x.dpr && 'dpr', c.gpuPath !== x.gpuPath && 'gpuPath', x.png && c.path !== x.png && 'path', JSON.stringify(c.switches) !== JSON.stringify(sw) && 'switches', c.browser !== `${cap.metadata.browser.name}-${cap.metadata.browser.version}` && 'browser', c.device !== cap.metadata.host.label && 'device'].filter(Boolean);
    if (recBad.length) rec.push(`${x.key}: ${recBad.join(', ')}`);
    if (!x.screenshot.stable) unstable.push(x.key);
  }
  const dup = [...keys].filter(([, n]) => n > 1).map(([k]) => k);
  rs.push([bad.length || dup.length ? 'fail' : 'pass', bad.length || dup.length ? `key or scene errors: ${[...bad, ...dup.map((k) => `${k} duplicated`)].slice(0, 6).join('; ')}` : `${scenes.length} render keys well formed and unique; scene ids in the manifest`]);
  if (warnDpr.length) rs.push(['warn', `DPR not in the manifest list (--dpr override): ${warnDpr.slice(0, 4).join('; ')}`]);
  rs.push([size.length ? 'fail' : 'pass', size.length ? `screenshot size off viewport x DPR: ${size.slice(0, 4).join('; ')}` : 'every screenshot is viewport x DPR (within 1 px)']);
  rs.push([rec.length ? 'fail' : 'pass', rec.length ? `captureRecord disagrees: ${rec.slice(0, 4).join('; ')}` : 'every captureRecord agrees with its render and the capture metadata']);
  if (unstable.length) rs.push(['warn', `${unstable.length} render(s) never gave two identical consecutive screenshots: ${unstable.slice(0, 6).join(', ')}`]);
  if (R.errors?.length) rs.push(['warn', `${R.errors.length} render(s) failed: ${R.errors.slice(0, 4).map((e) => `${e.key} (${e.error.slice(0, 80)})`).join('; ')}`]);
  return result('render-records', rs);
}

export function checkCapture(cap, ctx = loadCheckContext(), { file } = {}) {
  const run = (id, fn) => { try { return fn(); } catch (e) { return { id, status: 'fail', reasons: [`fail: check could not evaluate the capture (${e.message})`] }; } };
  const checks = [
    run('schema', () => checkSchema(cap, ctx)),
    run('renderer-template', () => checkRenderer(cap, ctx)),
    run('pci-architecture', () => checkArchitecture(cap, ctx)),
    run('webgpu-limit-tiers', () => checkTiers(cap, ctx)),
    run('d3d11-caps-pattern', () => checkD3D11Caps(cap)),
    run('numerics-clusters', () => checkNumerics(cap, ctx)),
    run('duplicate-payload', () => checkDuplicate(cap, ctx, file)),
    run('render-records', () => checkRenders(cap, ctx)),
  ];
  const verdict = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn' || c.status === 'browser-modified') ? 'warn' : 'pass';
  const browserModified = braveModifications(cap, checks);
  return { captureId: cap?.captureId ?? null, file: file ?? null, verdict, gpuFactsUsable: !browserModified, browserModified, payloadSha256: cap ? payloadSha256(cap) : null, checks };
}

// Brave: null when the capture is not Brave, else why its values are not GPU facts (see the header).
function braveModifications(cap, checks) {
  const md = cap?.metadata; if (!isBrave(md)) return null;
  const reasons = []; const modifiedChecks = checks.filter((c) => c.status === 'browser-modified').map((c) => c.id);
  for (const c of checks) if (c.status === 'browser-modified') reasons.push(`${c.id}: ${c.reasons.filter((r) => r.startsWith('browser-modified')).map((r) => r.replace(/^browser-modified: /, '')).join(' | ')}`);
  const proto = String(cap.browserCapture?.pageProtocol ?? '').replace(/:$/, '');
  if (proto === 'file') { if (!reasons.length) return null; }
  else reasons.push(`page protocol ${proto || 'not recorded'}: Brave farbles canvas readback (512 low-bit flips per readback, brave-farbling-canvas) and other APIs with a token reset every session; only file: pages are excluded (brave-farbling-excluded-schemes)`);
  return { browser: 'brave', checks: modifiedChecks, reasons, source: BRAVE_SOURCE };
}

// ---------- CLI ----------
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2); const files = [], corpusDirs = []; let recordsDir, asJson = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--corpus') corpusDirs.push(path.resolve(args[++i]));
    else if (args[i] === '--records') recordsDir = path.resolve(args[++i]);
    else if (args[i] === '--json') asJson = true;
    else files.push(path.resolve(args[i]));
  }
  if (!files.length) for (const f of readdirSync(DEFAULT_CAPDIR).filter((x) => x.endsWith('.json')).sort()) files.push(path.join(DEFAULT_CAPDIR, f));
  const ctx = loadCheckContext({ corpusDirs: corpusDirs.length ? corpusDirs : [DEFAULT_CAPDIR], ...(recordsDir ? { recordsDir } : {}) });
  const results = files.map((f) => { let cap; try { cap = readJson(f); } catch (e) { return { captureId: null, file: f, verdict: 'fail', checks: [{ id: 'parse', status: 'fail', reasons: [`fail: ${e.message}`] }] }; } return checkCapture(cap, ctx, { file: f }); });
  if (asJson) console.log(JSON.stringify(results, null, 2));
  else for (const r of results) {
    console.log(`${r.verdict.toUpperCase().padEnd(4)} ${r.captureId ?? '(unreadable)'}  ${path.relative(process.cwd(), r.file)}`);
    if (r.gpuFactsUsable === false) { const b = r.browserModified; console.log(`  gpuFactsUsable false (${b.browser}, ${b.source})${b.checks.length ? `; browser-modified: ${b.checks.join(', ')}` : ''}`); for (const x of b.reasons.filter((t) => !b.checks.some((id) => t.startsWith(id + ':')))) console.log(`         ${x}`); }
    for (const c of r.checks) { console.log(`  ${c.status.padEnd(4)} ${c.id}`); if (c.status !== 'pass') for (const x of c.reasons.filter((t) => !t.startsWith('pass'))) console.log(`         ${x}`); }
  }
  process.exit(results.some((r) => r.verdict === 'fail') ? 1 : 0);
}
