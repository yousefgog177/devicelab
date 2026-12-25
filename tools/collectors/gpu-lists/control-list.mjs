// Shared port of Chromium's GpuControlList matching (gpu/config/gpu_control_list.cc) and the helpers it uses
// from gpu/config/gpu_util.cc (GetIntelGpuSeriesType, GetIntelGpuGeneration), for the pinned Chromium tag.
// Used by tools/collectors/gpu-lists/index.mjs (static subject evaluation) and
// tools/collectors/gpu-dataset/gpulist-eval.mjs (per-card evaluation for R-GPULIST-EVAL).
//
// Evaluation is three-valued. A GPUInfo field that is `undefined` is UNKNOWN (the caller could not supply it);
// a condition that depends on an unknown field evaluates to UNKNOWN and is reported as an open condition, never
// guessed. A field that is known to be empty is passed as '' and gets Chromium's own empty-string semantics
// (StringMismatch ignores empty input; Conditions::NeedsMoreInfo then keeps the entry out of the decision).
// When every field an entry reads is known, the result is exactly GpuControlList::MakeDecision's.
//
// One policy choice the C++ does not need: for NeedsMoreInfo an unknown field counts as collected (non-empty),
// because the decision devicelab models is the final GPU-process decision, made after GL strings and driver info
// have been collected. Pass '' to model a field the platform really leaves empty.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..', '..');

export const LIST_FILES = {
  sw: 'gpu/config/software_rendering_list.json',
  bug: 'gpu/config/gpu_driver_bug_list.json',
  ctl: 'gpu/config/gpu_control_list.cc',
  util: 'gpu/config/gpu_util.cc',
  perf: 'gpu/config/device_perf_info.h',
};
export const LIST_NAMES = { sw: 'software-rendering-list', bug: 'gpu-driver-bug-list' };

export function pinnedChromiumTag() {
  const pins = JSON.parse(readFileSync(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
  return pins.browsers.chrome.sourceTag;
}

const lineOf = (t, needle) => t.split('\n').findIndex((l) => l.includes(needle)) + 1;

// Anchors: fail loudly if the C++ this file ports has moved or changed shape at the pinned tag.
export function checkPort(text) {
  const anchors = {
    conditionsContains: lineOf(text.ctl, 'bool GpuControlList::Conditions::Contains('),
    entryContains: lineOf(text.ctl, 'bool GpuControlList::Entry::Contains('),
    versionContains: lineOf(text.ctl, 'bool GpuControlList::Version::Contains('),
    makeDecision: lineOf(text.ctl, 'std::set<int32_t> GpuControlList::MakeDecision('),
    needsMoreInfo: lineOf(text.ctl, 'bool GpuControlList::Conditions::NeedsMoreInfo('),
    processAngle: lineOf(text.ctl, 'GpuControlList::GLType GpuControlList::ProcessANGLEGLRenderer('),
    intelSeries: lineOf(text.util, 'IntelGpuSeriesType GetIntelGpuSeriesType('),
    intelGeneration: lineOf(text.util, 'IntelGpuGeneration GetIntelGpuGeneration(uint32_t vendor_id'),
    computeFeatureInfo: lineOf(text.util, 'GpuFeatureInfo ComputeGpuFeatureInfo(const GPUInfo& gpu_info,'),
    generationEnum: lineOf(text.perf, 'enum class IntelGpuGeneration'),
  };
  for (const [k, v] of Object.entries(anchors)) if (!v) throw new Error(`gpu control list port: anchor not found: ${k}`);
  for (const needle of [
    'RE2::FullMatch(gl_renderer, "ANGLE \\\\((.*), (.*), (.*)\\\\)"',
    'if (base::StartsWith(parts[2], "OpenGL ES ", base::CompareCase::SENSITIVE)) {',
    '} else if (schema == kVersionSchemaNvidiaDriver) {',
    'if (i > 0 && version_style == kVersionStyleLexical)',
    'if (exception.Contains(target_os_type, target_os_version, gpu_info) &&\n        !exception.NeedsMoreInfo(gpu_info)) {',
    'if (input.empty() || pattern.empty())',
  ]) if (!text.ctl.includes(needle)) throw new Error(`gpu control list port out of date: ${needle.split('\n')[0]}`);
  for (const needle of ['case 0xE200:', 'return IntelGpuSeriesType::kBattlemage;', 'case 0xB000:', 'return IntelGpuSeriesType::kPantherlake;', 'return IntelGpuGeneration::kXe3;', 'driver_bug_disabled_extensions = list->GetDisabledExtensions();', 'gpu::GpuDriverBugList::AppendWorkaroundsFromCommandLine('])
    if (!text.util.includes(needle)) throw new Error(`gpu_util port out of date: ${needle}`);
  if (!/kXe = 12,\s*kXe2 = 13,\s*kXe3 = 14,/.test(text.perf)) throw new Error('IntelGpuGeneration values changed');
  return anchors;
}

// GPU feature types of the software rendering list, read from ComputeGpuFeatureInfo's status_values assignments
// (gpu_util.cc). The JSON lists name them in lower case without the GPU_FEATURE_TYPE_ prefix; "all" expands to all.
export function featureTypesFrom(utilText) {
  const start = utilText.indexOf('GpuFeatureInfo ComputeGpuFeatureInfo(const GPUInfo& gpu_info,');
  const end = utilText.indexOf('gfx::ExtensionSet all_disabled_extensions;', start);
  const body = utilText.slice(start, end);
  const names = [...new Set([...body.matchAll(/status_values\[GPU_FEATURE_TYPE_([A-Z0-9_]+)\]\s*=/g)].map((m) => m[1].toLowerCase()))];
  if (names.length < 10) throw new Error('could not read GPU feature types from gpu_util.cc');
  return names.sort();
}

// Load the cached sources for a tag (no network: the gpu-lists collector fills the cache).
export function loadLists(tag = pinnedChromiumTag()) {
  const dir = path.join(ROOT, '.cache', 'sources', 'gpu-lists', tag.replace(/[^\w.-]/g, '_'));
  const text = {};
  for (const [k, p] of Object.entries(LIST_FILES)) {
    const f = path.join(dir, p.replace(/[\\/:*?"<>|]/g, '_'));
    if (!existsSync(f)) throw new Error(`missing cached source ${f}; run node tools/collectors/gpu-lists/index.mjs first`);
    text[k] = readFileSync(f, 'utf8');
  }
  return fromTexts(tag, text);
}

export function fromTexts(tag, text) {
  const anchors = checkPort(text);
  const featureTypes = featureTypesFrom(text.util);
  const lists = {
    sw: { name: LIST_NAMES.sw, file: LIST_FILES.sw, json: JSON.parse(text.sw), lines: text.sw.split('\n') },
    bug: { name: LIST_NAMES.bug, file: LIST_FILES.bug, json: JSON.parse(text.bug), lines: text.bug.split('\n') },
  };
  return { tag, text, anchors, featureTypes, lists };
}

export function entryLine(list, id) {
  return list.lines.findIndex((ln) => new RegExp(`"id":\\s*${id},`).test(ln)) + 1;
}

// ---------------------------------------------------------------------------------------------------------------
// gpu_util.cc: GetIntelGpuSeriesType / GetIntelGpuGeneration (complete port).
export function intelGpuSeriesType(vendor, device) {
  if (vendor !== 0x8086) return 'unknown';
  const d = device, m = device & 0xff00;
  switch (m) {
    case 0x2900: return 'broadwater';
    case 0x2a00:
      if (d === 0x2a02 || d === 0x2a12) return 'broadwater';
      if (d === 0x2a42) return 'eaglelake';
      break;
    case 0x2e00: return 'eaglelake';
    case 0x0000: return 'ironlake';
    case 0x0100:
      if ([0x0152, 0x0156, 0x015a, 0x0162, 0x0166, 0x016a].includes(d)) return 'ivybridge';
      if (d === 0x0155 || d === 0x0157) return 'baytrail';
      return 'sandybridge';
    case 0x0f00: return 'baytrail';
    case 0x0a00: return d === 0x0a84 ? 'apollolake' : 'haswell';
    case 0x0400: case 0x0c00: case 0x0d00: return 'haswell';
    case 0x2200: return 'cherrytrail';
    case 0x1600: return 'broadwell';
    case 0x5a00: return d === 0x5a85 || d === 0x5a84 ? 'apollolake' : 'cannonlake';
    case 0x1900: return 'skylake';
    case 0x1a00: return 'apollolake';
    case 0x3100: return 'geminilake';
    case 0x5900: return d === 0x591c ? 'amberlake' : 'kabylake';
    case 0x8700:
      if (d === 0x87c0) return 'kabylake';
      if (d === 0x87ca) return 'coffeelake';
      break;
    case 0x3e00: return [0x3ea0, 0x3ea1, 0x3ea2, 0x3ea4, 0x3ea3].includes(d) ? 'whiskeylake' : 'coffeelake';
    case 0x9b00: return 'cometlake';
    case 0x8a00: return 'icelake';
    case 0x4500: return 'elkhartlake';
    case 0x4e00: return 'jasperlake';
    case 0x9a00: return 'tigerlake';
    case 0x4c00: return 'rocketlake';
    case 0x4900: return 'dg1';
    case 0x4600: return 'alderlake';
    case 0x4f00: case 0x5600: return 'alchemist';
    case 0xa700: return 'raptorlake';
    case 0x7d00: case 0xb600: return [0x7d41, 0x7d51, 0x7d67, 0x7dd1, 0xb640].includes(d) ? 'arrowlake' : 'meteorlake';
    case 0x6400: return 'lunarlake';
    case 0xe200: return 'battlemage';
    case 0xb000: return 'pantherlake';
    default: break;
  }
  return 'unknown';
}
const GENERATION = {
  broadwater: 4, eaglelake: 4, ironlake: 5, sandybridge: 6, baytrail: 7, ivybridge: 7, haswell: 7, cherrytrail: 8, broadwell: 8,
  apollolake: 9, skylake: 9, geminilake: 9, kabylake: 9, amberlake: 9, coffeelake: 9, whiskeylake: 9, cometlake: 9, cannonlake: 10,
  icelake: 11, elkhartlake: 11, jasperlake: 11, tigerlake: 12, rocketlake: 12, dg1: 12, alderlake: 12, alchemist: 12, raptorlake: 12,
  meteorlake: 12, arrowlake: 12, lunarlake: 13, battlemage: 13, pantherlake: 14,
};
// 0 = kNonIntel, 1 = kUnknownIntel, otherwise the IntelGpuGeneration value.
export const intelGpuGeneration = (vendor, device) => (vendor !== 0x8086 ? 0 : GENERATION[intelGpuSeriesType(vendor, device)] ?? 1);

// ---------------------------------------------------------------------------------------------------------------
// Three-valued results: { v: true | false | null, open: [text] }.
const res = (v, open = []) => ({ v, open: v === null ? open : [] });
const YES = res(true), NO = res(false);
const unknown = (what) => res(null, [what]);
function and(...xs) {
  const open = [];
  let u = false;
  for (const x of xs) { if (x.v === false) return NO; if (x.v === null) { u = true; open.push(...x.open); } }
  return u ? res(null, open) : YES;
}
function or(xs) {
  const open = [];
  let u = false;
  for (const x of xs) { if (x.v === true) return YES; if (x.v === null) { u = true; open.push(...x.open); } }
  return u ? res(null, open) : NO;
}
const not = (x) => (x.v === null ? x : res(!x.v));

// ---------------------------------------------------------------------------------------------------------------
// gpu_control_list.cc: Version::Contains and helpers.
const isUint = (s) => /^\d+$/.test(s) && Number(s) <= 0xffffffff;
// ProcessVersionString: split, trim, truncate at the first non-number segment; null when every segment is 0.
function processVersionString(s, splitter = '.') {
  let v = s.split(splitter).map((x) => x.trim());
  if (splitter === '-') v = [v[v.length - 1], ...v.slice(0, -1)];
  let allZero = true;
  for (let i = 0; i < v.length; i++) {
    if (!isUint(v[i])) { v = v.slice(0, i); break; }
    if (Number(v[i])) allZero = false;
  }
  return allZero ? null : v;
}
const cmpNum = (a, b) => Math.sign(Number(a) - Number(b));
function cmpLex(a, b) {
  for (let i = 0; i < b.length; i++) {
    const x = i < a.length ? a.charCodeAt(i) - 48 : 0, y = b.charCodeAt(i) - 48;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}
// Version::Compare, plus whether it ran out of components of `version` before deciding (the C++ then says 0).
function compareVersions(version, ref, style) {
  for (let i = 0; i < ref.length; i++) {
    if (i >= version.length) return { rel: 0, exhausted: true };
    const r = i > 0 && style === 'lexical' ? cmpLex(version[i], ref[i]) : cmpNum(version[i], ref[i]);
    if (r) return { rel: r, exhausted: false };
  }
  return { rel: 0, exhausted: false };
}
// spec: the JSON VERSION object { op, value, value2, style, schema }. `actual` undefined = unknown.
// opts.incomplete: the caller's string may lack trailing components the real one has (e.g. a Windows OS version
// given as 10.0.26300 without the patch); an undecided comparison then becomes unknown instead of equal.
export function versionContains(spec, actual, { splitter = '.', incomplete = false, what = 'version' } = {}) {
  const op = spec.op;
  if (!op || !['=', '<', '<=', '>', '>=', 'any', 'between'].includes(op)) return NO; // kUnknown
  if (op === 'any') return YES;
  if (actual === undefined) return unknown(`${what} ${describeVersion(spec)} (not supplied)`);
  let version = processVersionString(String(actual), splitter);
  if (!version) return NO;
  const ref1 = processVersionString(spec.value, '.');
  const ref2 = op === 'between' ? processVersionString(spec.value2, '.') : null;
  let r1 = ref1, r2 = ref2;
  if (spec.schema === 'intel_driver') {
    if (version.length !== 4 || r1.length !== 4 || (op === 'between' && r2.length !== 4)) return NO;
    version = version.slice(2); r1 = r1.slice(2); if (r2) r2 = r2.slice(2);
  } else if (spec.schema === 'nvidia_driver') {
    if (version.length !== 4) return NO;
    version = version.slice(2);
    version[0] = version[0].slice(-1);
    if (version[1].length < 3) version[0] += '00';
    else if (version[1].length < 4) { version[0] += '0' + version[1].slice(0, 1); version[1] = version[1].slice(1); }
    else { version[0] += version[1].slice(0, 2); version[1] = version[1].slice(2); }
  }
  const style = spec.style === 'lexical' ? 'lexical' : 'numerical';
  const c1 = compareVersions(version, r1, style);
  const amb = (c) => incomplete && c.exhausted;
  const verdict = (b) => res(b);
  const undecided = () => unknown(`${what} ${describeVersion(spec)} (given ${actual}; needs the full version)`);
  switch (op) {
    case '=': return amb(c1) ? undecided() : verdict(c1.rel === 0);
    case '<': return amb(c1) ? undecided() : verdict(c1.rel < 0);
    case '<=': return amb(c1) ? undecided() : verdict(c1.rel <= 0);
    case '>': return amb(c1) ? undecided() : verdict(c1.rel > 0);
    case '>=': return amb(c1) ? undecided() : verdict(c1.rel >= 0);
    case 'between': {
      if (amb(c1)) return undecided();
      if (c1.rel < 0) return NO;
      const c2 = compareVersions(version, r2, style);
      return amb(c2) ? undecided() : verdict(c2.rel <= 0);
    }
    default: return NO;
  }
}
export const describeVersion = (s) => (s.op === 'between' ? `between ${s.value} and ${s.value2}` : `${s.op} ${s.value ?? ''}`.trim()) + (s.schema ? ` [${s.schema}]` : '') + (s.style ? ` [${s.style}]` : '');

// RE2::FullMatch. RE2's leading (?i) flag becomes the JS 'i' flag; the patterns in the lists use no other RE2-only syntax.
const reCache = new Map();
function fullMatch(input, pattern) {
  let re = reCache.get(pattern);
  if (!re) {
    let p = pattern, flags = '';
    if (p.startsWith('(?i)')) { p = p.slice(4); flags = 'i'; }
    re = new RegExp(`^(?:${p})$`, flags);
    reCache.set(pattern, re);
  }
  return re.test(input);
}
// StringMismatch: a mismatch only if both input and pattern are non-empty.
function stringMismatch(input, pattern, what) {
  if (pattern === undefined || pattern === '') return NO;
  if (input === undefined) return unknown(`${what} ~ /${pattern}/ (not supplied)`);
  if (input === '') return NO;
  return res(!fullMatch(input, pattern));
}

// ProcessANGLEGLRenderer.
export function processAngleGlRenderer(glRenderer) {
  const m = /^ANGLE \((.*), (.*), (.*)\)$/.exec(glRenderer);
  if (!m) return { type: 'gles' };
  if (/^vulkan/i.test(m[2])) return { type: 'angle_vulkan' };
  return { type: m[3].startsWith('OpenGL ES ') ? 'angle_gles' : 'angle_gl', vendor: m[1], renderer: m[2], version: m[3] };
}

// ---------------------------------------------------------------------------------------------------------------
// GPUInfo model used by the evaluator:
// {
//   os: { type: 'win'|'macosx'|'linux'|'chromeos'|'android'|'fuchsia', version: '10.0.26300', versionIncomplete: bool },
//   gpu: { vendorId, deviceId, revision?, driverVendor?, driverVersion?, active },   (numbers; strings; undefined = unknown)
//   secondaryGpus: [ same ], npus: [ same ],
//   optimus?, amdSwitchable?, inProcessGpu (default false),
//   gl: { renderer?: raw GL_RENDERER, vendor?: raw GL_VENDOR, version?: raw GL_VERSION, extensions?,
//         type?: classification when the raw renderer is only partly known, parts?: { vendor?, renderer?, version? } },
//   glResetNotificationStrategy?, gpuCount?, directRenderingVersion?, pixelShaderVersion?,
//   d3d11FeatureLevel?: '12.1' | 0, subpixelFontRendering?, machineModelName?, machineModelVersion?
// }
const activeGpuSpecified = (info) => !!info.gpu.active || info.secondaryGpus.some((g) => g.active);
function activeGpu(info) {
  if (info.gpu.active || !info.secondaryGpus.length) return info.gpu;
  return info.secondaryGpus.find((g) => g.active) ?? info.gpu;
}
// GPUInfo::GpuCount counts devices with a non-empty driver vendor.
function gpuCount(info) {
  if (info.gpuCount !== undefined) return info.gpuCount;
  const all = [info.gpu, ...info.secondaryGpus];
  if (all.some((g) => g.driverVendor === undefined)) return undefined;
  return all.filter((g) => g.driverVendor !== '').length;
}
// Resolved GL strings: classification plus the strings GLStrings::Contains compares.
function glView(info) {
  const gl = info.gl ?? {};
  if (gl.renderer !== undefined) {
    if (gl.renderer === '') return { type: 'none', vendor: gl.vendor, renderer: '', version: gl.version, rawRendererEmpty: true };
    const p = processAngleGlRenderer(gl.renderer);
    const substitute = p.type === 'angle_gl' || p.type === 'angle_gles';
    return { type: p.type, vendor: substitute ? p.vendor : gl.vendor, renderer: substitute ? p.renderer : gl.renderer, version: substitute ? p.version : gl.version };
  }
  if (gl.type) {
    const substitute = gl.type === 'angle_gl' || gl.type === 'angle_gles';
    return { type: gl.type, vendor: substitute ? gl.parts?.vendor : gl.vendor, renderer: substitute ? gl.parts?.renderer : undefined, version: substitute ? gl.parts?.version : gl.version };
  }
  return { type: undefined, vendor: undefined, renderer: undefined, version: undefined };
}

function candidatesFor(category, info) {
  const prim = info.gpu, sec = info.secondaryGpus;
  switch (category) {
    case 'primary': return [prim];
    case 'secondary': return [...sec];
    case 'npu': return [...(info.npus ?? [])];
    case 'any': return [...sec, prim];
    case 'active':
      if (!activeGpuSpecified(info)) return [...sec, prim];
    // fall through
    default: {
      const c = [];
      if (prim.active || !sec.length) c.push(prim);
      for (const g of sec) if (g.active) c.push(g);
      if (!c.length) c.push(activeGpu(info));
      return c;
    }
  }
}
const hex = (s) => (typeof s === 'number' ? s : parseInt(s, 16));
const fmtId = (n) => `0x${n.toString(16).padStart(4, '0')}`;

function glVersionInfoMismatch(spec, glVersionString) {
  if (glVersionString === undefined) return unknown(`gl_version ${describeVersion(spec)} (GL version string not supplied)`);
  if (glVersionString === '') return NO;
  const seg = glVersionString.split(' ').map((x) => x.trim());
  let number;
  if (seg.length > 2 && seg[0] === 'OpenGL' && seg[1] === 'ES') {
    const m = /^([\d.]+).*$/.exec(seg[2]);
    if (!m) return YES;
    number = m[1];
  } else number = seg[0];
  return not(versionContains(spec, number, { what: 'gl_version' }));
}

function moreContains(c, info) {
  const checks = [];
  const view = glView(info);
  const haveRenderer = view.type !== 'none';
  let backend = 'none';
  if (haveRenderer) {
    if (view.type === undefined) {
      if (c.gl_type) checks.push(unknown(`gl_type ${c.gl_type} (GL renderer not supplied)`));
      backend = undefined;
    } else {
      backend = view.type;
      if (c.gl_type && c.gl_type !== backend) return NO;
    }
  }
  if (c.gl_version) {
    if (backend === undefined) checks.push(unknown(`gl_version ${describeVersion(c.gl_version)} (GL renderer not supplied)`));
    else if (['angle_gl', 'angle_gles', 'gles'].includes(backend)) {
      const vs = backend === 'gles' ? info.gl?.version : view.version;
      checks.push(not(glVersionInfoMismatch(c.gl_version, vs)));
    }
  }
  if (c.gl_reset_notification_strategy !== undefined && Number(c.gl_reset_notification_strategy) !== 0) {
    if (info.glResetNotificationStrategy === undefined) checks.push(unknown(`gl_reset_notification_strategy = ${c.gl_reset_notification_strategy} (not supplied)`));
    else if (Number(c.gl_reset_notification_strategy) !== Number(info.glResetNotificationStrategy)) return NO;
  }
  if (c.gpu_count) {
    const n = gpuCount(info);
    checks.push(versionContains(c.gpu_count, n === undefined ? undefined : String(n), { what: 'gpu_count' }));
  }
  if (c.direct_rendering_version) checks.push(versionContains(c.direct_rendering_version, info.directRenderingVersion, { what: 'direct_rendering_version' }));
  if (c.in_process_gpu && !info.inProcessGpu) return NO;
  if (c.pixel_shader_version) checks.push(versionContains(c.pixel_shader_version, info.pixelShaderVersion, { what: 'pixel_shader_version' }));
  if (c.d3d11_feature_level && info.os.type === 'win') {
    if (info.d3d11FeatureLevel === undefined) checks.push(unknown(`d3d11_feature_level ${describeVersion(c.d3d11_feature_level)} (not supplied)`));
    else if (info.d3d11FeatureLevel) checks.push(versionContains(c.d3d11_feature_level, String(info.d3d11FeatureLevel), { what: 'd3d11_feature_level' }));
  }
  if (c.subpixel_font_rendering === 'unsupported' || c.subpixel_font_rendering === 'supported') {
    if (info.subpixelFontRendering === undefined) checks.push(unknown(`subpixel_font_rendering ${c.subpixel_font_rendering} (not supplied)`));
    else if ((c.subpixel_font_rendering === 'unsupported') === !!info.subpixelFontRendering) return NO;
  }
  return and(...checks);
}

function glStringsContains(c, info) {
  const view = glView(info);
  return and(
    not(stringMismatch(info.gl?.extensions, c.gl_extensions, 'gl_extensions')),
    not(stringMismatch(view.vendor, c.gl_vendor, 'gl_vendor')),
    not(stringMismatch(view.renderer, c.gl_renderer, 'gl_renderer')),
    not(stringMismatch(view.version, c.gl_version_string, 'gl_version_string')),
  );
}

function machineModelContains(c, info) {
  const checks = [];
  if (c.machine_model_name?.length) {
    if (info.machineModelName === undefined) checks.push(unknown(`machine_model_name in ${JSON.stringify(c.machine_model_name)} (not supplied)`));
    else if (info.machineModelName === '' || !c.machine_model_name.some((p) => fullMatch(info.machineModelName, p))) return NO;
  }
  if (c.machine_model_version && c.machine_model_version.op && c.machine_model_version.op !== 'any') {
    if (info.machineModelVersion === '') return NO;
    checks.push(versionContains(c.machine_model_version, info.machineModelVersion, { what: 'machine_model_version' }));
  }
  return and(...checks);
}

// Conditions::Contains.
export function conditionsContain(c, info) {
  const checks = [];
  if (c.os?.type && c.os.type !== 'any') {
    if (c.os.type !== info.os.type) return NO;
    if (c.os.version) {
      const r = versionContains(c.os.version, info.os.version, { incomplete: !!info.os.versionIncomplete, what: 'os.version' });
      if (r.v === false) return NO;
      checks.push(r);
    }
  }
  const cand = candidatesFor(c.multi_gpu_category, info);
  const vendorId = c.vendor_id ? hex(c.vendor_id) : 0;
  const revisionApplies = info.os.type === 'win' || info.os.type === 'chromeos';
  if (c.intel_gpu_series?.length) {
    if (!cand.some((g) => { const s = intelGpuSeriesType(g.vendorId, g.deviceId); return s !== 'unknown' && c.intel_gpu_series.includes(s); })) return NO;
  } else if (c.intel_gpu_generation) {
    const r = or(cand.map((g) => { const gen = intelGpuGeneration(g.vendorId, g.deviceId); return gen <= 1 ? NO : versionContains(c.intel_gpu_generation, String(gen), { what: 'intel_gpu_generation' }); }));
    if (r.v === false) return NO;
    checks.push(r);
  } else if (vendorId) {
    const devices = (c.device_id ?? []).map(hex);
    const revisions = (c.device_revision ?? []).map(hex);
    if (!devices.length) {
      if (!cand.some((g) => g.vendorId === vendorId)) return NO;
    } else {
      const pairs = revisions.length ? devices.flatMap((d) => revisions.map((rv) => [d, rv])) : devices.map((d) => [d, 0]);
      const r = or(pairs.flatMap(([d, rv]) => cand.map((g) => {
        if (g.vendorId !== vendorId || g.deviceId !== d) return NO;
        if (revisionApplies && rv) {
          if (g.revision === undefined) return unknown(`device_revision ${fmtId(rv)} for ${fmtId(d)} (revision not supplied)`);
          if (g.revision !== rv) return NO;
        }
        return YES;
      })));
      if (r.v === false) return NO;
      checks.push(r);
    }
  }
  switch (c.multi_gpu_style) {
    case 'optimus': checks.push(info.optimus === undefined ? unknown('multi_gpu_style optimus (not supplied)') : res(!!info.optimus)); break;
    case 'amd_switchable': checks.push(info.amdSwitchable === undefined ? unknown('multi_gpu_style amd_switchable (not supplied)') : res(!!info.amdSwitchable)); break;
    case 'amd_switchable_discrete': checks.push(info.amdSwitchable === undefined ? unknown('multi_gpu_style amd_switchable_discrete (not supplied)') : res(!!info.amdSwitchable && !!info.gpu.active)); break;
    case 'amd_switchable_integrated': checks.push(info.amdSwitchable === undefined ? unknown('multi_gpu_style amd_switchable_integrated (not supplied)') : res(!!info.amdSwitchable && !!info.secondaryGpus[0]?.active)); break;
    default: break;
  }
  if (checks.some((x) => x.v === false)) return NO;
  if (c.driver_vendor !== undefined || c.driver_version) {
    const filtered = cand.filter((g) => !(vendorId && vendorId !== g.vendorId));
    checks.push(or(filtered.map((g) => and(
      not(stringMismatch(g.driverVendor, c.driver_vendor, 'driver_vendor')),
      c.driver_version && c.driver_version.op && g.driverVersion !== '' ? versionContains(c.driver_version, g.driverVersion, { what: 'driver_version' }) : YES,
    ))));
  }
  checks.push(glStringsContains(c, info), machineModelContains(c, info), moreContains(c, info));
  return and(...checks);
}

// Conditions::NeedsMoreInfo (unknown counts as collected; see the header).
export function conditionsNeedMoreInfo(c, info) {
  if (c.multi_gpu_category === 'active' && !activeGpuSpecified(info)) return true;
  const a = activeGpu(info);
  if (c.driver_vendor !== undefined || c.driver_version) {
    if (c.driver_vendor && a.driverVendor === '') return true;
    if (c.driver_version?.op && c.driver_version.op !== 'any' && a.driverVersion === '') return true;
  }
  if ((c.gl_version || c.gl_version_string) && info.gl?.version === '') return true;
  if (c.gl_vendor && info.gl?.vendor === '') return true;
  if (c.gl_renderer && info.gl?.renderer === '') return true;
  if (c.pixel_shader_version && info.pixelShaderVersion === '') return true;
  if (info.os.type === 'win' && c.d3d11_feature_level && info.d3d11FeatureLevel === 0) return true;
  return false;
}

// Entry::Contains: the entry's conditions hold and no exception applies with full info.
export function evaluateEntry(entry, info) {
  const main = conditionsContain(entry, info);
  if (main.v === false) return { contains: NO, main, exceptions: [] };
  const exceptions = (entry.exceptions ?? []).map((x, i) => {
    const contains = conditionsContain(x, info);
    const applies = contains.v === false ? NO : and(contains, res(!conditionsNeedMoreInfo(x, info)));
    return { index: i, applies, ...(x.comment ? { comment: x.comment } : {}) };
  });
  const contains = and(main, ...exceptions.map((e) => not(e.applies)));
  return { contains, main, exceptions };
}

export function expandFeatures(features, featureTypes) {
  const out = new Set();
  const all = features.includes('all');
  const except = new Set(features.filter((f) => typeof f === 'object').flatMap((f) => f.exceptions ?? []));
  if (all) for (const f of featureTypes) if (!except.has(f)) out.add(f);
  for (const f of features) if (typeof f === 'string' && f !== 'all') out.add(f);
  return [...out].sort();
}

// GpuControlList::MakeDecision for one list. Returns the applied entries (Chromium's active entries), entries
// whose match cannot be settled from the inputs, and entries that match but that Chromium would hold back because
// a field it needs is known to be empty (needs-more-info).
export function makeDecision(list, info, { featureTypes, testGroup = 0, ignoredEntries = [] } = {}) {
  const applied = [], conditional = [], heldBack = [];
  for (const e of list.json.entries) {
    if (ignoredEntries.includes(e.id)) continue;
    if (e.test_group && e.test_group !== testGroup) continue;
    const r = evaluateEntry(e, info);
    if (r.contains.v === false) continue;
    const features = expandFeatures(e.features ?? [], featureTypes);
    const base = {
      id: e.id, description: e.description ?? e.comment ?? '', line: entryLine(list, e.id),
      ...(features.length ? { features } : {}),
      ...(e.disabled_extensions ? { disabledExtensions: [...e.disabled_extensions].sort() } : {}),
      ...(e.disabled_webgl_extensions ? { disabledWebglExtensions: [...e.disabled_webgl_extensions].sort() } : {}),
    };
    const nmi = conditionsNeedMoreInfo(e, info);
    if (r.contains.v === true) {
      if (nmi) heldBack.push({ ...base, reason: 'matches, but a field this entry needs is known to be empty (Conditions::NeedsMoreInfo); Chromium does not apply it' });
      else applied.push(base);
    } else {
      const open = [...new Set(r.main.open)];
      const exceptionOpen = r.exceptions.filter((x) => x.applies.v === null).map((x) => `exception ${x.index} removes the entry if: ${[...new Set(x.applies.open)].join(' and ')}`);
      conditional.push({ ...base, ...(open.length ? { openConditions: open } : {}), ...(exceptionOpen.length ? { openExceptions: exceptionOpen } : {}), ...(nmi ? { heldBackIfMatched: true } : {}) });
    }
  }
  const union = (xs, k) => [...new Set(xs.flatMap((x) => x[k] ?? []))].sort();
  const features = union(applied, 'features');
  return {
    list: list.name,
    applied, conditional, heldBack,
    features,
    disabledExtensions: union(applied, 'disabledExtensions'),
    disabledWebglExtensions: union(applied, 'disabledWebglExtensions'),
    conditionalFeatures: union(conditional, 'features').filter((f) => !features.includes(f)),
    conditionalDisabledExtensions: union(conditional, 'disabledExtensions').filter((f) => !union(applied, 'disabledExtensions').includes(f)),
    conditionalDisabledWebglExtensions: union(conditional, 'disabledWebglExtensions').filter((f) => !union(applied, 'disabledWebglExtensions').includes(f)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
const OS_TYPES = { win: 'win', windows: 'win', mac: 'macosx', macos: 'macosx', macosx: 'macosx', linux: 'linux', chromeos: 'chromeos', android: 'android', fuchsia: 'fuchsia' };
// ANGLE GetVendorString (research/hardware/angle-strings.json vendorNames), keyed by PCI vendor id.
const ANGLE_VENDOR = { 0x1002: 'AMD', 0x1022: 'AMD', 0x10de: 'NVIDIA', 0x8086: 'Intel', 0x13b5: 'ARM', 0x106b: 'Apple', 0x1414: 'Microsoft', 0x5143: 'Qualcomm', 0x4d4f4351: 'Qualcomm', 0x14e4: 'Broadcom', 0x1af4: 'VirtIO', 0x15ad: 'VMware', 0x1010: 'Imagination Technologies', 0x144d: 'Samsung Electronics Co. Ltd.' };
const num = (s) => (s === undefined || s === null || s === '' ? undefined : typeof s === 'number' ? s : parseInt(String(s), 16));
const fmtHex8 = (n) => `0x${n.toString(16).toUpperCase().padStart(8, '0')}`;

// Normalise a caller's GPU description (gpulist-eval input format) into the GPUInfo model above.
// Normalise the caller's GPU description into the GPUInfo model of control-list.mjs.
export function buildGpuInfo(input) {
  const osType = OS_TYPES[String(input.os ?? '').toLowerCase()];
  if (!osType) throw new Error(`unknown os ${input.os}`);
  const vendorId = num(input.vendorId), deviceId = num(input.deviceId);
  if (vendorId === undefined || deviceId === undefined) throw new Error('vendorId and deviceId are required');
  const osVersion = input.osVersion === undefined ? undefined : String(input.osVersion).replace(/[^0-9.].*$/, '');
  const backend = input.backend ? String(input.backend).toLowerCase() : undefined;
  const secondaryGpus = (input.secondaryGpus ?? []).map((g) => ({ vendorId: num(g.vendorId), deviceId: num(g.deviceId), revision: num(g.revision), driverVendor: g.driverVendor, driverVersion: g.driverVersion, active: !!g.active }));
  const gpu = { vendorId, deviceId, revision: num(input.revision), driverVendor: input.driverVendor, driverVersion: input.driverVersion, active: input.active ?? true };
  const short = ANGLE_VENDOR[vendorId];
  const assumptions = [];
  let gl = {};
  if (input.glRenderer !== undefined) {
    gl = { renderer: input.glRenderer, vendor: input.glVendor, version: input.glVersion, extensions: input.glExtensions };
  } else if (backend === 'd3d11' || backend === 'd3d11on12' || backend === 'd3d9') {
    // GPU-process GL_RENDERER (non-WebGL context): "ANGLE (<vendor>, <DXGI description> (0x%08X) Direct3D11 vs_5_0 ps_5_0, D3D11-<driver>)".
    // ProcessANGLEGLRenderer classifies it as angle_gl (third element does not start with "OpenGL ES ").
    const api = backend === 'd3d9' ? 'Direct3D9Ex' : backend === 'd3d11on12' ? 'Direct3D11on12' : 'Direct3D11';
    const sm = backend === 'd3d9' ? '3_0' : '5_0';
    const tag = backend === 'd3d9' ? 'D3D9Ex' : 'D3D11';
    gl = {
      type: 'angle_gl',
      parts: {
        vendor: short,
        renderer: input.deviceName ? `${input.deviceName.replace(/,/g, '')} (${fmtHex8(deviceId)}) ${api} vs_${sm} ps_${sm}` : undefined,
        version: input.driverVersion ? `${tag}-${input.driverVersion}` : undefined,
      },
      vendor: short ? `Google Inc. (${short})` : undefined,
      extensions: input.glExtensions,
    };
    assumptions.push('GL_RENDERER synthesised from the ANGLE D3D template (research/hardware/angle-strings.json angle-d3d11) with the driver suffix of non-WebGL contexts');
  } else if (backend === 'vulkan' || backend === 'swiftshader') {
    gl = { type: 'angle_vulkan', vendor: short ? `Google Inc. (${short})` : undefined, extensions: input.glExtensions };
  } else if (backend === 'metal') {
    gl = { type: 'angle_gl', parts: { vendor: short, renderer: input.deviceName ? `ANGLE Metal Renderer: ${input.deviceName}` : undefined, version: undefined }, vendor: short ? `Google Inc. (${short})` : undefined, extensions: input.glExtensions };
  } else if (backend === 'opengl') {
    gl = { type: 'angle_gl', parts: { vendor: input.glVendor, renderer: undefined, version: undefined }, extensions: input.glExtensions };
    assumptions.push('ANGLE OpenGL backend on a desktop GL driver (third element "OpenGL <ver> ..." classifies as angle_gl); native GL strings unknown unless --gl-renderer is given');
  } else if (backend === 'gles') {
    gl = { type: 'angle_gles', parts: { vendor: input.glVendor, renderer: undefined, version: undefined }, extensions: input.glExtensions };
  }
  const gpuCount = input.gpuCount === undefined ? undefined : Number(input.gpuCount);
  const multi = (gpuCount ?? 1 + secondaryGpus.length) > 1 || secondaryGpus.length > 0;
  const info = {
    os: { type: osType, version: osVersion, versionIncomplete: osType === 'win' && osVersion !== undefined && osVersion.split('.').length < 4 },
    gpu, secondaryGpus, npus: [],
    optimus: input.optimus ?? (multi ? undefined : false),
    amdSwitchable: input.amdSwitchable ?? (multi ? undefined : false),
    inProcessGpu: !!input.inProcessGpu,
    gl,
    glResetNotificationStrategy: input.glResetNotificationStrategy,
    gpuCount,
    directRenderingVersion: input.directRenderingVersion ?? (osType === 'win' ? '' : undefined),
    pixelShaderVersion: input.pixelShaderVersion,
    d3d11FeatureLevel: input.d3d11FeatureLevel === undefined ? undefined : input.d3d11FeatureLevel === 0 || input.d3d11FeatureLevel === '0' ? 0 : String(input.d3d11FeatureLevel),
    subpixelFontRendering: input.subpixelFontRendering,
    machineModelName: input.machineModelName,
    machineModelVersion: input.machineModelVersion,
  };
  if (info.os.versionIncomplete) assumptions.push(`OS version ${osVersion} lacks the patch component Chromium reads (major.minor.build.patch); entries whose bound needs it stay conditional`);
  if (multi && input.optimus === undefined) assumptions.push('multi-GPU system without optimus/amdSwitchable given: multi_gpu_style entries stay conditional');
  return { info, assumptions };
}

