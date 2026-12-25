/**
 * TypeScript port of Chromium's GpuControlList matching (gpu/config/gpu_control_list.cc) and the helpers it uses from
 * gpu/config/gpu_util.cc (GetIntelGpuSeriesType, GetIntelGpuGeneration), at the Chromium tag the lists are bundled
 * from. Ported from tools/collectors/gpu-lists/control-list.mjs, which reproduces the measured RTX 5070 Ti workarounds.
 *
 * Evaluation is three-valued. A GPUInfo field that is `undefined` is UNKNOWN (the caller could not supply it); a
 * condition that depends on an unknown field evaluates to UNKNOWN and is reported as an open condition, never
 * guessed. A field known to be empty is passed as '' and gets Chromium's empty-string semantics (StringMismatch
 * ignores empty input; Conditions::NeedsMoreInfo then keeps the entry out of the decision). When every field an entry
 * reads is known, the result is exactly GpuControlList::MakeDecision's.
 *
 * One policy choice the C++ does not need: for NeedsMoreInfo an unknown field counts as collected (non-empty),
 * because the decision modelled is the final GPU-process decision, made after GL strings and driver info have been
 * collected. Pass '' to model a field the platform really leaves empty.
 */
import type { ControlList, ListConditions, ListEntry, ListFeature, ListOsType, ListVersion } from './data-types.js';

// ---------------------------------------------------------------------------------------------------------------
// gpu_util.cc: GetIntelGpuSeriesType / GetIntelGpuGeneration (complete port).

export type IntelGpuSeries =
  | 'broadwater'
  | 'eaglelake'
  | 'ironlake'
  | 'sandybridge'
  | 'baytrail'
  | 'ivybridge'
  | 'haswell'
  | 'cherrytrail'
  | 'broadwell'
  | 'apollolake'
  | 'skylake'
  | 'geminilake'
  | 'kabylake'
  | 'amberlake'
  | 'coffeelake'
  | 'whiskeylake'
  | 'cometlake'
  | 'cannonlake'
  | 'icelake'
  | 'elkhartlake'
  | 'jasperlake'
  | 'tigerlake'
  | 'rocketlake'
  | 'dg1'
  | 'alderlake'
  | 'alchemist'
  | 'raptorlake'
  | 'meteorlake'
  | 'arrowlake'
  | 'lunarlake'
  | 'battlemage'
  | 'pantherlake'
  | 'unknown';

export function intelGpuSeriesType(vendor: number, device: number): IntelGpuSeries {
  if (vendor !== 0x8086) return 'unknown';
  const d = device;
  switch (device & 0xff00) {
    case 0x2900:
      return 'broadwater';
    case 0x2a00:
      if (d === 0x2a02 || d === 0x2a12) return 'broadwater';
      if (d === 0x2a42) return 'eaglelake';
      break;
    case 0x2e00:
      return 'eaglelake';
    case 0x0000:
      return 'ironlake';
    case 0x0100:
      if ([0x0152, 0x0156, 0x015a, 0x0162, 0x0166, 0x016a].includes(d)) return 'ivybridge';
      if (d === 0x0155 || d === 0x0157) return 'baytrail';
      return 'sandybridge';
    case 0x0f00:
      return 'baytrail';
    case 0x0a00:
      return d === 0x0a84 ? 'apollolake' : 'haswell';
    case 0x0400:
    case 0x0c00:
    case 0x0d00:
      return 'haswell';
    case 0x2200:
      return 'cherrytrail';
    case 0x1600:
      return 'broadwell';
    case 0x5a00:
      return d === 0x5a85 || d === 0x5a84 ? 'apollolake' : 'cannonlake';
    case 0x1900:
      return 'skylake';
    case 0x1a00:
      return 'apollolake';
    case 0x3100:
      return 'geminilake';
    case 0x5900:
      return d === 0x591c ? 'amberlake' : 'kabylake';
    case 0x8700:
      if (d === 0x87c0) return 'kabylake';
      if (d === 0x87ca) return 'coffeelake';
      break;
    case 0x3e00:
      return [0x3ea0, 0x3ea1, 0x3ea2, 0x3ea4, 0x3ea3].includes(d) ? 'whiskeylake' : 'coffeelake';
    case 0x9b00:
      return 'cometlake';
    case 0x8a00:
      return 'icelake';
    case 0x4500:
      return 'elkhartlake';
    case 0x4e00:
      return 'jasperlake';
    case 0x9a00:
      return 'tigerlake';
    case 0x4c00:
      return 'rocketlake';
    case 0x4900:
      return 'dg1';
    case 0x4600:
      return 'alderlake';
    case 0x4f00:
    case 0x5600:
      return 'alchemist';
    case 0xa700:
      return 'raptorlake';
    case 0x7d00:
    case 0xb600:
      return [0x7d41, 0x7d51, 0x7d67, 0x7dd1, 0xb640].includes(d) ? 'arrowlake' : 'meteorlake';
    case 0x6400:
      return 'lunarlake';
    case 0xe200:
      return 'battlemage';
    case 0xb000:
      return 'pantherlake';
    default:
      break;
  }
  return 'unknown';
}

const GENERATION: Partial<Record<IntelGpuSeries, number>> = {
  broadwater: 4,
  eaglelake: 4,
  ironlake: 5,
  sandybridge: 6,
  baytrail: 7,
  ivybridge: 7,
  haswell: 7,
  cherrytrail: 8,
  broadwell: 8,
  apollolake: 9,
  skylake: 9,
  geminilake: 9,
  kabylake: 9,
  amberlake: 9,
  coffeelake: 9,
  whiskeylake: 9,
  cometlake: 9,
  cannonlake: 10,
  icelake: 11,
  elkhartlake: 11,
  jasperlake: 11,
  tigerlake: 12,
  rocketlake: 12,
  dg1: 12,
  alderlake: 12,
  alchemist: 12,
  raptorlake: 12,
  meteorlake: 12,
  arrowlake: 12,
  lunarlake: 13,
  battlemage: 13,
  pantherlake: 14,
};

/** 0 = kNonIntel, 1 = kUnknownIntel, otherwise the IntelGpuGeneration value. */
export const intelGpuGeneration = (vendor: number, device: number): number =>
  vendor !== 0x8086 ? 0 : (GENERATION[intelGpuSeriesType(vendor, device)] ?? 1);

// ---------------------------------------------------------------------------------------------------------------
// Three-valued results.

export interface Tri {
  /** true / false, or null when an input the condition needs is unknown. */
  v: boolean | null;
  /** The open (unknown) conditions when `v` is null. */
  open: string[];
}
const res = (v: boolean | null, open: string[] = []): Tri => ({ v, open: v === null ? open : [] });
const YES = res(true);
const NO = res(false);
const unknown = (what: string): Tri => res(null, [what]);
function and(...xs: Tri[]): Tri {
  const open: string[] = [];
  let u = false;
  for (const x of xs) {
    if (x.v === false) return NO;
    if (x.v === null) {
      u = true;
      open.push(...x.open);
    }
  }
  return u ? res(null, open) : YES;
}
function or(xs: Tri[]): Tri {
  const open: string[] = [];
  let u = false;
  for (const x of xs) {
    if (x.v === true) return YES;
    if (x.v === null) {
      u = true;
      open.push(...x.open);
    }
  }
  return u ? res(null, open) : NO;
}
const not = (x: Tri): Tri => (x.v === null ? x : res(!x.v));

// ---------------------------------------------------------------------------------------------------------------
// gpu_control_list.cc: Version::Contains and helpers.

const isUint = (s: string): boolean => /^\d+$/.test(s) && Number(s) <= 0xffffffff;
// ProcessVersionString: split, trim, truncate at the first non-number segment; null when every segment is 0.
function processVersionString(s: string, splitter = '.'): string[] | null {
  let v = s.split(splitter).map((x) => x.trim());
  if (splitter === '-') v = [v[v.length - 1] ?? '', ...v.slice(0, -1)];
  let allZero = true;
  for (let i = 0; i < v.length; i++) {
    const seg = v[i] ?? '';
    if (!isUint(seg)) {
      v = v.slice(0, i);
      break;
    }
    if (Number(seg)) allZero = false;
  }
  return allZero ? null : v;
}
const cmpNum = (a: string, b: string): number => Math.sign(Number(a) - Number(b));
function cmpLex(a: string, b: string): number {
  for (let i = 0; i < b.length; i++) {
    const x = i < a.length ? a.charCodeAt(i) - 48 : 0;
    const y = b.charCodeAt(i) - 48;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}
// Version::Compare, plus whether it ran out of components of `version` before deciding (the C++ then says 0).
function compareVersions(version: string[], ref: string[], style: 'lexical' | 'numerical') {
  for (let i = 0; i < ref.length; i++) {
    if (i >= version.length) return { rel: 0, exhausted: true };
    const a = version[i] ?? '';
    const b = ref[i] ?? '';
    const r = i > 0 && style === 'lexical' ? cmpLex(a, b) : cmpNum(a, b);
    if (r) return { rel: r, exhausted: false };
  }
  return { rel: 0, exhausted: false };
}

export const describeVersion = (s: ListVersion): string =>
  (s.op === 'between' ? `between ${s.value} and ${s.value2}` : `${s.op} ${s.value ?? ''}`.trim()) +
  (s.schema ? ` [${s.schema}]` : '') +
  (s.style ? ` [${s.style}]` : '');

export interface VersionOptions {
  splitter?: string;
  /**
   * The caller's string may lack trailing components the real one has (a Windows OS version given as 10.0.26300
   * without the patch); an undecided comparison then becomes unknown instead of equal.
   */
  incomplete?: boolean;
  what?: string;
}

/** Version::Contains. `actual` undefined = unknown. */
export function versionContains(spec: ListVersion, actual: string | undefined, opts: VersionOptions = {}): Tri {
  const { splitter = '.', incomplete = false, what = 'version' } = opts;
  const op = spec.op;
  if (!op || !['=', '<', '<=', '>', '>=', 'any', 'between'].includes(op)) return NO; // kUnknown
  if (op === 'any') return YES;
  if (actual === undefined) return unknown(`${what} ${describeVersion(spec)} (not supplied)`);
  let version = processVersionString(String(actual), splitter);
  if (!version) return NO;
  let r1 = processVersionString(spec.value ?? '', '.') ?? [];
  let r2 = op === 'between' ? (processVersionString(spec.value2 ?? '', '.') ?? []) : null;
  if (spec.schema === 'intel_driver') {
    if (version.length !== 4 || r1.length !== 4 || (op === 'between' && r2?.length !== 4)) return NO;
    version = version.slice(2);
    r1 = r1.slice(2);
    if (r2) r2 = r2.slice(2);
  } else if (spec.schema === 'nvidia_driver') {
    if (version.length !== 4) return NO;
    version = version.slice(2);
    let v0 = (version[0] ?? '').slice(-1);
    let v1 = version[1] ?? '';
    if (v1.length < 3) v0 += '00';
    else if (v1.length < 4) {
      v0 += `0${v1.slice(0, 1)}`;
      v1 = v1.slice(1);
    } else {
      v0 += v1.slice(0, 2);
      v1 = v1.slice(2);
    }
    version = [v0, v1];
  }
  const style = spec.style === 'lexical' ? 'lexical' : 'numerical';
  const c1 = compareVersions(version, r1, style);
  const amb = (c: { exhausted: boolean }) => incomplete && c.exhausted;
  const undecided = () => unknown(`${what} ${describeVersion(spec)} (given ${actual}; needs the full version)`);
  switch (op) {
    case '=':
      return amb(c1) ? undecided() : res(c1.rel === 0);
    case '<':
      return amb(c1) ? undecided() : res(c1.rel < 0);
    case '<=':
      return amb(c1) ? undecided() : res(c1.rel <= 0);
    case '>':
      return amb(c1) ? undecided() : res(c1.rel > 0);
    case '>=':
      return amb(c1) ? undecided() : res(c1.rel >= 0);
    case 'between': {
      if (amb(c1)) return undecided();
      if (c1.rel < 0) return NO;
      const c2 = compareVersions(version, r2 ?? [], style);
      return amb(c2) ? undecided() : res(c2.rel <= 0);
    }
    default:
      return NO;
  }
}

// RE2::FullMatch. RE2's leading (?i) flag becomes the JS 'i' flag; the lists use no other RE2-only syntax.
const reCache = new Map<string, RegExp>();
function fullMatch(input: string, pattern: string): boolean {
  let re = reCache.get(pattern);
  if (!re) {
    let p = pattern;
    let flags = '';
    if (p.startsWith('(?i)')) {
      p = p.slice(4);
      flags = 'i';
    }
    re = new RegExp(`^(?:${p})$`, flags);
    reCache.set(pattern, re);
  }
  return re.test(input);
}
// StringMismatch: a mismatch only if both input and pattern are non-empty.
function stringMismatch(input: string | undefined, pattern: string | undefined, what: string): Tri {
  if (pattern === undefined || pattern === '') return NO;
  if (input === undefined) return unknown(`${what} ~ /${pattern}/ (not supplied)`);
  if (input === '') return NO;
  return res(!fullMatch(input, pattern));
}

export type GlType = 'gl' | 'gles' | 'angle_gl' | 'angle_gles' | 'angle_vulkan';

/** ProcessANGLEGLRenderer. */
export function processAngleGlRenderer(glRenderer: string): {
  type: GlType;
  vendor?: string;
  renderer?: string;
  version?: string;
} {
  const m = /^ANGLE \((.*), (.*), (.*)\)$/.exec(glRenderer);
  if (!m) return { type: 'gles' };
  const [, vendor = '', renderer = '', version = ''] = m;
  if (/^vulkan/i.test(renderer)) return { type: 'angle_vulkan' };
  return { type: version.startsWith('OpenGL ES ') ? 'angle_gles' : 'angle_gl', vendor, renderer, version };
}

// ---------------------------------------------------------------------------------------------------------------
// GPUInfo model.

export interface GpuDeviceInfo {
  vendorId: number;
  deviceId: number;
  revision?: number;
  /** undefined = unknown, '' = known empty. */
  driverVendor?: string;
  driverVersion?: string;
  active: boolean;
}

export interface GlStringsInfo {
  /** Raw GL_RENDERER (the GPU process's non-WebGL ANGLE string). */
  renderer?: string;
  vendor?: string;
  version?: string;
  extensions?: string;
  /** Classification when the raw renderer is only partly known. */
  type?: GlType;
  /** ANGLE renderer parts (vendor, renderer, version) when the raw renderer is only partly known. */
  parts?: { vendor?: string | undefined; renderer?: string | undefined; version?: string | undefined };
}

export type ListOs = Exclude<ListOsType, 'any'>;

export interface GpuInfoModel {
  os: { type: ListOs; version?: string; versionIncomplete?: boolean };
  gpu: GpuDeviceInfo;
  secondaryGpus: GpuDeviceInfo[];
  npus: GpuDeviceInfo[];
  optimus?: boolean;
  amdSwitchable?: boolean;
  inProcessGpu: boolean;
  gl: GlStringsInfo;
  glResetNotificationStrategy?: string | number;
  gpuCount?: number;
  directRenderingVersion?: string;
  pixelShaderVersion?: string;
  /** '12.1' etc.; 0 = known not available. */
  d3d11FeatureLevel?: string | 0;
  subpixelFontRendering?: boolean;
  machineModelName?: string;
  machineModelVersion?: string;
}

const activeGpuSpecified = (info: GpuInfoModel): boolean =>
  !!info.gpu.active || info.secondaryGpus.some((g) => g.active);
function activeGpu(info: GpuInfoModel): GpuDeviceInfo {
  if (info.gpu.active || !info.secondaryGpus.length) return info.gpu;
  return info.secondaryGpus.find((g) => g.active) ?? info.gpu;
}
// GPUInfo::GpuCount counts devices with a non-empty driver vendor.
function gpuCountOf(info: GpuInfoModel): number | undefined {
  if (info.gpuCount !== undefined) return info.gpuCount;
  const all = [info.gpu, ...info.secondaryGpus];
  if (all.some((g) => g.driverVendor === undefined)) return undefined;
  return all.filter((g) => g.driverVendor !== '').length;
}

interface GlView {
  type: GlType | 'none' | undefined;
  vendor: string | undefined;
  renderer: string | undefined;
  version: string | undefined;
}
function glView(info: GpuInfoModel): GlView {
  const gl = info.gl;
  if (gl.renderer !== undefined) {
    if (gl.renderer === '') return { type: 'none', vendor: gl.vendor, renderer: '', version: gl.version };
    const p = processAngleGlRenderer(gl.renderer);
    const substitute = p.type === 'angle_gl' || p.type === 'angle_gles';
    return {
      type: p.type,
      vendor: substitute ? p.vendor : gl.vendor,
      renderer: substitute ? p.renderer : gl.renderer,
      version: substitute ? p.version : gl.version,
    };
  }
  if (gl.type) {
    const substitute = gl.type === 'angle_gl' || gl.type === 'angle_gles';
    return {
      type: gl.type,
      vendor: substitute ? gl.parts?.vendor : gl.vendor,
      renderer: substitute ? gl.parts?.renderer : undefined,
      version: substitute ? gl.parts?.version : gl.version,
    };
  }
  return { type: undefined, vendor: undefined, renderer: undefined, version: undefined };
}

function candidatesFor(category: ListConditions['multi_gpu_category'], info: GpuInfoModel): GpuDeviceInfo[] {
  const prim = info.gpu;
  const sec = info.secondaryGpus;
  switch (category) {
    case 'primary':
      return [prim];
    case 'secondary':
      return [...sec];
    case 'npu':
      return [...info.npus];
    case 'any':
      return [...sec, prim];
    case 'active':
      if (!activeGpuSpecified(info)) return [...sec, prim];
      return activeCandidates(info);
    default:
      return activeCandidates(info);
  }
}
function activeCandidates(info: GpuInfoModel): GpuDeviceInfo[] {
  const c: GpuDeviceInfo[] = [];
  if (info.gpu.active || !info.secondaryGpus.length) c.push(info.gpu);
  for (const g of info.secondaryGpus) if (g.active) c.push(g);
  if (!c.length) c.push(activeGpu(info));
  return c;
}
const hex = (s: string): number => Number.parseInt(s, 16);
const fmtId = (n: number): string => `0x${n.toString(16).padStart(4, '0')}`;

function glVersionInfoMismatch(spec: ListVersion, glVersionString: string | undefined): Tri {
  if (glVersionString === undefined)
    return unknown(`gl_version ${describeVersion(spec)} (GL version string not supplied)`);
  if (glVersionString === '') return NO;
  const seg = glVersionString.split(' ').map((x) => x.trim());
  let number: string;
  if (seg.length > 2 && seg[0] === 'OpenGL' && seg[1] === 'ES') {
    const m = /^([\d.]+).*$/.exec(seg[2] ?? '');
    if (!m?.[1]) return YES;
    number = m[1];
  } else number = seg[0] ?? '';
  return not(versionContains(spec, number, { what: 'gl_version' }));
}

function moreContains(c: ListConditions, info: GpuInfoModel): Tri {
  const checks: Tri[] = [];
  const view = glView(info);
  const haveRenderer = view.type !== 'none';
  let backend: GlType | 'none' | undefined = 'none';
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
    if (backend === undefined)
      checks.push(unknown(`gl_version ${describeVersion(c.gl_version)} (GL renderer not supplied)`));
    else if (backend === 'angle_gl' || backend === 'angle_gles' || backend === 'gles') {
      const vs = backend === 'gles' ? info.gl.version : view.version;
      checks.push(not(glVersionInfoMismatch(c.gl_version, vs)));
    }
  }
  if (c.gl_reset_notification_strategy !== undefined && Number(c.gl_reset_notification_strategy) !== 0) {
    if (info.glResetNotificationStrategy === undefined)
      checks.push(unknown(`gl_reset_notification_strategy = ${c.gl_reset_notification_strategy} (not supplied)`));
    else if (Number(c.gl_reset_notification_strategy) !== Number(info.glResetNotificationStrategy)) return NO;
  }
  if (c.gpu_count) {
    const n = gpuCountOf(info);
    checks.push(versionContains(c.gpu_count, n === undefined ? undefined : String(n), { what: 'gpu_count' }));
  }
  if (c.direct_rendering_version)
    checks.push(
      versionContains(c.direct_rendering_version, info.directRenderingVersion, { what: 'direct_rendering_version' }),
    );
  if (c.in_process_gpu && !info.inProcessGpu) return NO;
  if (c.pixel_shader_version)
    checks.push(versionContains(c.pixel_shader_version, info.pixelShaderVersion, { what: 'pixel_shader_version' }));
  if (c.d3d11_feature_level && info.os.type === 'win') {
    if (info.d3d11FeatureLevel === undefined)
      checks.push(unknown(`d3d11_feature_level ${describeVersion(c.d3d11_feature_level)} (not supplied)`));
    else if (info.d3d11FeatureLevel)
      checks.push(
        versionContains(c.d3d11_feature_level, String(info.d3d11FeatureLevel), { what: 'd3d11_feature_level' }),
      );
  }
  if (c.subpixel_font_rendering === 'unsupported' || c.subpixel_font_rendering === 'supported') {
    if (info.subpixelFontRendering === undefined)
      checks.push(unknown(`subpixel_font_rendering ${c.subpixel_font_rendering} (not supplied)`));
    else if ((c.subpixel_font_rendering === 'unsupported') === !!info.subpixelFontRendering) return NO;
  }
  return and(...checks);
}

function glStringsContains(c: ListConditions, info: GpuInfoModel): Tri {
  const view = glView(info);
  return and(
    not(stringMismatch(info.gl.extensions, c.gl_extensions, 'gl_extensions')),
    not(stringMismatch(view.vendor, c.gl_vendor, 'gl_vendor')),
    not(stringMismatch(view.renderer, c.gl_renderer, 'gl_renderer')),
    not(stringMismatch(view.version, c.gl_version_string, 'gl_version_string')),
  );
}

function machineModelContains(c: ListConditions, info: GpuInfoModel): Tri {
  const checks: Tri[] = [];
  if (c.machine_model_name?.length) {
    const name = info.machineModelName;
    if (name === undefined)
      checks.push(unknown(`machine_model_name in ${JSON.stringify(c.machine_model_name)} (not supplied)`));
    else if (name === '' || !c.machine_model_name.some((p) => fullMatch(name, p))) return NO;
  }
  if (c.machine_model_version?.op && c.machine_model_version.op !== 'any') {
    if (info.machineModelVersion === '') return NO;
    checks.push(versionContains(c.machine_model_version, info.machineModelVersion, { what: 'machine_model_version' }));
  }
  return and(...checks);
}

/** Conditions::Contains. */
export function conditionsContain(c: ListConditions, info: GpuInfoModel): Tri {
  const checks: Tri[] = [];
  if (c.os?.type && c.os.type !== 'any') {
    if (c.os.type !== info.os.type) return NO;
    if (c.os.version) {
      const r = versionContains(c.os.version, info.os.version, {
        incomplete: !!info.os.versionIncomplete,
        what: 'os.version',
      });
      if (r.v === false) return NO;
      checks.push(r);
    }
  }
  const cand = candidatesFor(c.multi_gpu_category, info);
  const vendorId = c.vendor_id ? hex(c.vendor_id) : 0;
  const revisionApplies = info.os.type === 'win' || info.os.type === 'chromeos';
  const series = c.intel_gpu_series;
  const generation = c.intel_gpu_generation;
  if (series?.length) {
    const hit = cand.some((g) => {
      const s = intelGpuSeriesType(g.vendorId, g.deviceId);
      return s !== 'unknown' && series.includes(s);
    });
    if (!hit) return NO;
  } else if (generation) {
    const r = or(
      cand.map((g) => {
        const gen = intelGpuGeneration(g.vendorId, g.deviceId);
        return gen <= 1 ? NO : versionContains(generation, String(gen), { what: 'intel_gpu_generation' });
      }),
    );
    if (r.v === false) return NO;
    checks.push(r);
  } else if (vendorId) {
    const devices = (c.device_id ?? []).map(hex);
    const revisions = (c.device_revision ?? []).map(hex);
    if (!devices.length) {
      if (!cand.some((g) => g.vendorId === vendorId)) return NO;
    } else {
      const pairs: [number, number][] = revisions.length
        ? devices.flatMap((d) => revisions.map((rv): [number, number] => [d, rv]))
        : devices.map((d): [number, number] => [d, 0]);
      const r = or(
        pairs.flatMap(([d, rv]) =>
          cand.map((g) => {
            if (g.vendorId !== vendorId || g.deviceId !== d) return NO;
            if (revisionApplies && rv) {
              if (g.revision === undefined)
                return unknown(`device_revision ${fmtId(rv)} for ${fmtId(d)} (revision not supplied)`);
              if (g.revision !== rv) return NO;
            }
            return YES;
          }),
        ),
      );
      if (r.v === false) return NO;
      checks.push(r);
    }
  }
  const sw = (flag: boolean | undefined, name: string, value: () => boolean): Tri =>
    flag === undefined ? unknown(`multi_gpu_style ${name} (not supplied)`) : res(value());
  switch (c.multi_gpu_style) {
    case 'optimus':
      checks.push(sw(info.optimus, 'optimus', () => !!info.optimus));
      break;
    case 'amd_switchable':
      checks.push(sw(info.amdSwitchable, 'amd_switchable', () => !!info.amdSwitchable));
      break;
    case 'amd_switchable_discrete':
      checks.push(sw(info.amdSwitchable, 'amd_switchable_discrete', () => !!info.amdSwitchable && !!info.gpu.active));
      break;
    case 'amd_switchable_integrated':
      checks.push(
        sw(
          info.amdSwitchable,
          'amd_switchable_integrated',
          () => !!info.amdSwitchable && !!info.secondaryGpus[0]?.active,
        ),
      );
      break;
    default:
      break;
  }
  if (checks.some((x) => x.v === false)) return NO;
  if (c.driver_vendor !== undefined || c.driver_version) {
    const filtered = cand.filter((g) => !(vendorId && vendorId !== g.vendorId));
    const dv = c.driver_version;
    checks.push(
      or(
        filtered.map((g) =>
          and(
            not(stringMismatch(g.driverVendor, c.driver_vendor, 'driver_vendor')),
            dv?.op && g.driverVersion !== '' ? versionContains(dv, g.driverVersion, { what: 'driver_version' }) : YES,
          ),
        ),
      ),
    );
  }
  checks.push(glStringsContains(c, info), machineModelContains(c, info), moreContains(c, info));
  return and(...checks);
}

/** Conditions::NeedsMoreInfo (unknown counts as collected; see the header). */
export function conditionsNeedMoreInfo(c: ListConditions, info: GpuInfoModel): boolean {
  if (c.multi_gpu_category === 'active' && !activeGpuSpecified(info)) return true;
  const a = activeGpu(info);
  if (c.driver_vendor !== undefined || c.driver_version) {
    if (c.driver_vendor && a.driverVendor === '') return true;
    if (c.driver_version?.op && c.driver_version.op !== 'any' && a.driverVersion === '') return true;
  }
  if ((c.gl_version || c.gl_version_string) && info.gl.version === '') return true;
  if (c.gl_vendor && info.gl.vendor === '') return true;
  if (c.gl_renderer && info.gl.renderer === '') return true;
  if (c.pixel_shader_version && info.pixelShaderVersion === '') return true;
  if (info.os.type === 'win' && c.d3d11_feature_level && info.d3d11FeatureLevel === 0) return true;
  return false;
}

export interface ExceptionResult {
  index: number;
  applies: Tri;
  comment?: string;
}

/** Entry::Contains: the entry's conditions hold and no exception applies with full info. */
export function evaluateEntry(
  entry: ListEntry,
  info: GpuInfoModel,
): { contains: Tri; main: Tri; exceptions: ExceptionResult[] } {
  const main = conditionsContain(entry, info);
  if (main.v === false) return { contains: NO, main, exceptions: [] };
  const exceptions = (entry.exceptions ?? []).map((x, i): ExceptionResult => {
    const contains = conditionsContain(x, info);
    const applies = contains.v === false ? NO : and(contains, res(!conditionsNeedMoreInfo(x, info)));
    const comment = Array.isArray(x.comment) ? x.comment.join(' ') : x.comment;
    return { index: i, applies, ...(comment ? { comment } : {}) };
  });
  const contains = and(main, ...exceptions.map((e) => not(e.applies)));
  return { contains, main, exceptions };
}

export function expandFeatures(features: readonly ListFeature[], featureTypes: readonly string[]): string[] {
  const out = new Set<string>();
  const all = features.includes('all');
  const except = new Set(features.flatMap((f) => (typeof f === 'object' ? (f.exceptions ?? []) : [])));
  if (all) for (const f of featureTypes) if (!except.has(f)) out.add(f);
  for (const f of features) if (typeof f === 'string' && f !== 'all') out.add(f);
  return [...out].sort();
}

export interface DecidedEntry {
  id: number;
  description: string;
  /** 1-based line of the entry in the list file. */
  line: number;
  features?: string[];
  disabledExtensions?: string[];
  disabledWebglExtensions?: string[];
}
export interface ConditionalEntry extends DecidedEntry {
  openConditions?: string[];
  openExceptions?: string[];
  /** The entry would still be held back if it matched (a field it needs is known to be empty). */
  heldBackIfMatched?: boolean;
}
export interface HeldBackEntry extends DecidedEntry {
  reason: string;
}

export interface ListDecision {
  list: string;
  /** Chromium's active entries. */
  applied: DecidedEntry[];
  /** Entries whose match the inputs cannot settle. */
  conditional: ConditionalEntry[];
  /** Entries that match but that Chromium holds back (NeedsMoreInfo with a known-empty field). */
  heldBack: HeldBackEntry[];
  features: string[];
  disabledExtensions: string[];
  disabledWebglExtensions: string[];
  conditionalFeatures: string[];
  conditionalDisabledExtensions: string[];
  conditionalDisabledWebglExtensions: string[];
}

export interface MakeDecisionOptions {
  featureTypes: readonly string[];
  testGroup?: number;
  ignoredEntries?: readonly number[];
}

/** GpuControlList::MakeDecision for one list. */
export function makeDecision(list: ControlList, info: GpuInfoModel, opts: MakeDecisionOptions): ListDecision {
  const { featureTypes, testGroup = 0, ignoredEntries = [] } = opts;
  const applied: DecidedEntry[] = [];
  const conditional: ConditionalEntry[] = [];
  const heldBack: HeldBackEntry[] = [];
  for (const e of list.entries) {
    if (ignoredEntries.includes(e.id)) continue;
    if (e.test_group && e.test_group !== testGroup) continue;
    const r = evaluateEntry(e, info);
    if (r.contains.v === false) continue;
    const features = expandFeatures(e.features ?? [], featureTypes);
    const base: DecidedEntry = {
      id: e.id,
      description: e.description ?? '',
      line: list.entryLines[String(e.id)] ?? 0,
      ...(features.length ? { features } : {}),
      ...(e.disabled_extensions ? { disabledExtensions: [...e.disabled_extensions].sort() } : {}),
      ...(e.disabled_webgl_extensions ? { disabledWebglExtensions: [...e.disabled_webgl_extensions].sort() } : {}),
    };
    const nmi = conditionsNeedMoreInfo(e, info);
    if (r.contains.v === true) {
      if (nmi)
        heldBack.push({
          ...base,
          reason:
            'matches, but a field this entry needs is known to be empty (Conditions::NeedsMoreInfo); Chromium does not apply it',
        });
      else applied.push(base);
    } else {
      const open = [...new Set(r.main.open)];
      const exceptionOpen = r.exceptions
        .filter((x) => x.applies.v === null)
        .map((x) => `exception ${x.index} removes the entry if: ${[...new Set(x.applies.open)].join(' and ')}`);
      conditional.push({
        ...base,
        ...(open.length ? { openConditions: open } : {}),
        ...(exceptionOpen.length ? { openExceptions: exceptionOpen } : {}),
        ...(nmi ? { heldBackIfMatched: true } : {}),
      });
    }
  }
  const union = (xs: DecidedEntry[], k: 'features' | 'disabledExtensions' | 'disabledWebglExtensions') =>
    [...new Set(xs.flatMap((x) => x[k] ?? []))].sort();
  const features = union(applied, 'features');
  const disabledExtensions = union(applied, 'disabledExtensions');
  const disabledWebglExtensions = union(applied, 'disabledWebglExtensions');
  return {
    list: list.name,
    applied,
    conditional,
    heldBack,
    features,
    disabledExtensions,
    disabledWebglExtensions,
    conditionalFeatures: union(conditional, 'features').filter((f) => !features.includes(f)),
    conditionalDisabledExtensions: union(conditional, 'disabledExtensions').filter(
      (f) => !disabledExtensions.includes(f),
    ),
    conditionalDisabledWebglExtensions: union(conditional, 'disabledWebglExtensions').filter(
      (f) => !disabledWebglExtensions.includes(f),
    ),
  };
}
