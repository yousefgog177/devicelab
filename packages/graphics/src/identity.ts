/**
 * GPU identity strings (plans/06 B1): WebGL unmasked vendor and renderer per browser family and backend, and WebGPU
 * adapter vendor / architecture.
 *
 * Chromium strings follow ANGLE's generateRendererString (Display.cpp) and the backend descriptions recorded as
 * templates in research/hardware/angle-strings.json (bundled as ANGLE_DATA.formats). Firefox strings are a port of
 * SanitizeRenderer / SanitizeVendor (dom/canvas/SanitizeRenderer.cpp at FIREFOX_162_0_1_RELEASE). WebGPU vendor and
 * architecture come from Dawn's gpu_info.json (bundled as DAWN_GPU_INFO) and its generator's js_enum_case.
 */
import { ANGLE_DATA } from './generated/angle.js';
import { DAWN_GPU_INFO } from './generated/dawn-gpu-info.js';
import type { AngleBackend, BrowserFamily, GpuBackendName, GpuPart, WebglIdentityStrings } from './types.js';
import { fmtHex8, parseId, requireId } from './util.js';

// ---------------------------------------------------------------------------------------------------------------
// ANGLE vendor names.

/**
 * ANGLE VENDOR_ID_* values (src/libANGLE/renderer/driver_utils.h). That header is not in the source cache; the ids
 * that Dawn's gpu_info.json also lists (AMD, Apple, ARM, Broadcom, Google, Intel, Mesa, Microsoft, NVIDIA, Imagination,
 * Qualcomm, Samsung) are cross-checked against it in the tests. Vivante, VMware and VirtIO are the well-known PCI ids.
 */
export const ANGLE_VENDOR_IDS: Readonly<Record<string, number>> = {
  AMD: 0x1002,
  ARM: 0x13b5,
  APPLE: 0x106b,
  BROADCOM: 0x14e4,
  GOOGLE: 0x1ae0,
  INTEL: 0x8086,
  MESA: 0x10005,
  MICROSOFT: 0x1414,
  NVIDIA: 0x10de,
  POWERVR: 0x1010,
  QUALCOMM_DXGI: 0x4d4f4351,
  QUALCOMM: 0x5143,
  SAMSUNG: 0x144d,
  VIVANTE: 0x9999,
  VMWARE: 0x15ad,
  VIRTIO: 0x1af4,
};

/** ANGLE GetVendorString(vendorId): the short vendor used in renderer strings (`NVIDIA`, `Intel`, `AMD`, ...). */
export function angleVendorString(vendorId: number | string): string {
  const id = requireId(vendorId, 'vendorId');
  if (id === 0) return 'NULL';
  for (const [sym, v] of Object.entries(ANGLE_VENDOR_IDS)) {
    if (v !== id) continue;
    const name = ANGLE_DATA.vendorNames[sym === 'QUALCOMM' ? 'QUALCOMM_DXGI' : sym];
    if (name) return name;
  }
  return fmtHex8(id);
}

const removeCommas = (s: string): string => s.replace(/,/g, '');

/** Display::generateRendererString: `ANGLE (<vendor>, <renderer>, <version>)` with commas removed from each element. */
export const angleRendererString = (vendor: string, renderer: string, version: string): string =>
  `ANGLE (${removeCommas(vendor)}, ${removeCommas(renderer)}, ${removeCommas(version)})`;

/** Display::initVendorString: `Google Inc. (<backend vendor>)` (commas are kept). */
export const angleUnmaskedVendor = (backendVendor: string): string =>
  backendVendor ? `Google Inc. (${backendVendor})` : 'Google Inc.';

// ---------------------------------------------------------------------------------------------------------------
// Chromium (ANGLE) renderer strings.

export interface ChromiumIdentityInput {
  backend: AngleBackend;
  vendorId?: number | string;
  deviceId?: number | string;
  /**
   * D3D11: DXGI_ADAPTER_DESC.Description. Vulkan: VkPhysicalDeviceProperties.deviceName. Metal: MTLDevice.name.
   * Comes from the driver; harvested per GPU and driver (angle-strings.json marks it `needs-probe`).
   */
  deviceName?: string;
  /** D3D feature level (`12_1` or `12.1`); decides the shader model. Default 11_0 or higher (shader model 5_0). */
  d3dFeatureLevel?: string;
  /** Driver version for the non-WebGL form (`D3D11-<driver>`); WebGL strings never include it. */
  driverVersion?: string;
  /** false: the GPU process's non-WebGL GL_RENDERER (what GPUInfo and the GPU lists read). Default true. */
  webgl?: boolean;
  /** Vulkan backend: device apiVersion (`1.4.357`) and VkPhysicalDeviceDriverProperties.driverName. */
  vulkan?: { apiVersion: string; driverName?: string; decodedDriverVersion?: string };
  /** OpenGL / OpenGL ES backends: the native driver strings. */
  gl?: { vendor: string; renderer: string; version: string; amdSanitize?: boolean };
  /** SwiftShader JIT backend shown in the device name. Default `Subzero` (measured on Edge 159). */
  swiftshaderJit?: 'Subzero' | 'LLVM';
}

/** Every identity string resolved. */
export type ResolvedIdentityStrings = { [K in keyof WebglIdentityStrings]-?: string };

export interface IdentityResult extends ResolvedIdentityStrings {
  family: BrowserFamily;
  /** angle-strings.json format id the string follows. */
  format: string;
  /** `data`: copied from a part. `derived`: computed from the format and the inputs. */
  provenance: 'data' | 'derived';
  /** Inputs that were filled with defaults or fallbacks, with the value used. */
  assumptions: string[];
}

const SM: Record<string, string> = {
  '12_2': '5_0',
  '12_1': '5_0',
  '12_0': '5_0',
  '11_1': '5_0',
  '11_0': '5_0',
  '10_1': '4_1',
  '10_0': '4_0',
};

/** SanitizeRendererString (DisplayGL.cpp): AMD Mesa strings lose the DRM / kernel suffix. */
export function sanitizeAmdGlRenderer(renderer: string): string {
  let pos = renderer.indexOf(', DRM ');
  if (pos >= 0) return `${renderer.slice(0, pos)})`;
  pos = renderer.indexOf(' (DRM ');
  if (pos >= 0) return renderer.slice(0, pos);
  return renderer;
}

/** SanitizeVersionString (DisplayGL.cpp). */
export function sanitizeGlVersion(version: string, isES: boolean, includeFullVersion: boolean): string {
  const GL = 'OpenGL ';
  const ES = 'ES ';
  let pos = version.indexOf(GL);
  pos = pos < 0 ? 0 : pos + GL.length + (isES ? ES.length : 0);
  const prefix = GL + (isES ? ES : '');
  if (includeFullVersion) return prefix + version.slice(pos);
  const space = version.indexOf(' ', pos);
  return prefix + version.slice(pos, space < 0 ? undefined : space);
}

/** Masked WebGL strings in Chromium and Safari (Blink and WebKit constants). */
export const WEBKIT_MASKED = { vendor: 'WebKit', renderer: 'WebKit WebGL' } as const;

/**
 * Chromium WebGL identity (Chrome, Edge, Brave) for one ANGLE backend.
 * Throws when an input the backend's format needs is missing (it does not guess driver-provided names).
 */
export function chromiumIdentity(input: ChromiumIdentityInput): IdentityResult {
  const webgl = input.webgl !== false;
  const assumptions: string[] = [];
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined || v === '') throw new Error(`chromiumIdentity(${input.backend}): ${what} is required`);
    return v;
  };
  let backendVendor: string;
  let renderer: string;
  let version: string;
  let format: string;
  switch (input.backend) {
    case 'd3d11':
    case 'd3d11on12':
    case 'd3d11-warp': {
      const warp = input.backend === 'd3d11-warp';
      const vendorId = warp ? 0x1414 : requireId(input.vendorId, 'vendorId');
      const deviceId = warp ? 0x8c : requireId(input.deviceId, 'deviceId');
      const name = warp ? 'Microsoft Basic Render Driver' : need(input.deviceName, 'deviceName (DXGI description)');
      const fl = (input.d3dFeatureLevel ?? '11_0').replace('.', '_');
      const sm = SM[fl];
      if (!sm) throw new Error(`chromiumIdentity: unknown D3D feature level ${input.d3dFeatureLevel}`);
      if (!input.d3dFeatureLevel) assumptions.push('D3D feature level >= 11_0 (shader model 5_0)');
      backendVendor = angleVendorString(vendorId);
      renderer = `${name} (${fmtHex8(deviceId)}) Direct3D11${input.backend === 'd3d11on12' ? 'on12' : ''} vs_${sm} ps_${sm}`;
      version = webgl ? 'D3D11' : `D3D11-${need(input.driverVersion, 'driverVersion (non-WebGL form)')}`;
      format = 'angle-d3d11';
      break;
    }
    case 'vulkan':
    case 'swiftshader': {
      const ss = input.backend === 'swiftshader';
      const vendorId = ss ? 0x1ae0 : requireId(input.vendorId, 'vendorId');
      const deviceId = ss ? 0xc0de : requireId(input.deviceId, 'deviceId');
      const name = ss
        ? `SwiftShader Device (${input.swiftshaderJit ?? 'Subzero'})`
        : need(input.deviceName, 'deviceName (VkPhysicalDeviceProperties.deviceName)');
      const api = ss ? (input.vulkan?.apiVersion ?? '1.3.0') : need(input.vulkan?.apiVersion, 'vulkan.apiVersion');
      if (ss && !input.vulkan?.apiVersion) assumptions.push('SwiftShader Vulkan 1.3.0 (measured, Edge 159)');
      backendVendor = angleVendorString(vendorId);
      const nvidiaPrefix = vendorId === 0x10de ? `${backendVendor} ` : '';
      renderer = `Vulkan ${api} (${nvidiaPrefix}${name} (${fmtHex8(deviceId)}))`;
      const driverName = ss ? (input.vulkan?.driverName ?? 'SwiftShader driver') : input.vulkan?.driverName;
      version = driverName || backendVendor;
      if (!webgl) version += `-${need(input.vulkan?.decodedDriverVersion, 'vulkan.decodedDriverVersion')}`;
      format = 'angle-vulkan';
      break;
    }
    case 'opengl':
    case 'gles': {
      const gl = need(input.gl, 'gl (native GL_VENDOR / GL_RENDERER / GL_VERSION)');
      backendVendor = gl.vendor;
      renderer = gl.amdSanitize ? sanitizeAmdGlRenderer(gl.renderer) : gl.renderer;
      version = sanitizeGlVersion(gl.version, input.backend === 'gles', !webgl);
      format = 'angle-opengl';
      break;
    }
    case 'metal': {
      const vendorId = requireId(input.vendorId, 'vendorId');
      backendVendor = angleVendorString(vendorId);
      renderer = `ANGLE Metal Renderer: ${need(input.deviceName, 'deviceName (MTLDevice.name)')}`;
      version = 'Unspecified Version';
      if (!webgl) assumptions.push('non-WebGL Metal version string is not modelled; WebGL form used');
      format = 'angle-metal';
      break;
    }
    default:
      throw new Error(`chromiumIdentity: backend ${input.backend} has no identity format in angle-strings.json`);
  }
  return {
    family: 'chromium',
    format,
    provenance: 'derived',
    assumptions,
    unmaskedVendor: angleUnmaskedVendor(backendVendor),
    unmaskedRenderer: angleRendererString(backendVendor, renderer, version),
    ...WEBKIT_MASKED,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Firefox: SanitizeRenderer / SanitizeVendor (dom/canvas/SanitizeRenderer.cpp, FIREFOX_162_0_1_RELEASE).

const contains = (s: string, part: string): boolean => s.includes(part);

function chooseDeviceReplacement(str: string): string | undefined {
  if (str.startsWith('llvmpipe')) return 'llvmpipe';
  if (str.startsWith('Apple')) return 'Apple M1';
  let m: RegExpExecArray | null;
  // AMD
  {
    const RADEON_HD_3000 = 'Radeon HD 3200 Graphics';
    const RADEON_HD_5850 = 'Radeon HD 5850';
    const RADEON_R9_290 = 'Radeon R9 200 Series';
    const RADEON_D3D_FL10_1 = RADEON_HD_3000;
    if (['REMBRANDT', 'RENOIR', 'Vega', 'VII', 'Fury'].some((k) => contains(str, k))) return RADEON_R9_290;
    m = /Radeon.*?((R[579X]|HD) )?([0-9][0-9][0-9]+)/.exec(str);
    if (m) {
      const rxOrHd = m[2] ?? '';
      const modelNum = Number.parseInt(m[3] ?? '0', 10);
      if (rxOrHd === 'HD') {
        if (modelNum >= 5000) return RADEON_HD_5850;
        if (modelNum >= 3000) return RADEON_HD_3000;
        return RADEON_D3D_FL10_1;
      }
      return RADEON_R9_290;
    }
    m = /FirePro.*?([VDW])[0-9][0-9][0-9]+/.exec(str);
    if (m) return m[1] === 'V' ? RADEON_D3D_FL10_1 : RADEON_R9_290;
    if (contains(str, 'ARUBA')) return RADEON_HD_5850;
    if (contains(str, 'AMD ') || contains(str, 'FirePro') || contains(str, 'Radeon')) return RADEON_D3D_FL10_1;
  }
  const GEFORCE_8800 = 'GeForce 8800 GTX';
  const GEFORCE_480 = 'GeForce GTX 480';
  const GEFORCE_980 = 'GeForce GTX 980';
  if (contains(str, 'NVIDIA') || contains(str, 'GeForce') || contains(str, 'Quadro')) {
    const ret = ((): string => {
      let mm = /GeForce.*?([0-9][0-9][0-9]+)/.exec(str);
      if (mm) {
        const modelNum = Number.parseInt(mm[1] ?? '0', 10);
        if (modelNum >= 8000) return GEFORCE_8800;
        if (modelNum >= 900) return GEFORCE_980;
        if (modelNum >= 400) return GEFORCE_480;
        return GEFORCE_8800;
      }
      mm = /Quadro.*?([KMPVT]?)[0-9][0-9][0-9]+/.exec(str);
      if (mm) {
        if (contains(str, 'RTX')) return GEFORCE_980;
        const arch = mm[1] ?? '';
        if (arch) return 'MPVT'.includes(arch) ? GEFORCE_980 : GEFORCE_480;
        return GEFORCE_8800;
      }
      mm = /TITAN( [BZXVR])?/.exec(str);
      if (mm) {
        const letter = mm[1] ? mm[1].charAt(1) : ' ';
        return letter === ' ' || letter === 'B' || letter === 'Z' ? GEFORCE_480 : GEFORCE_980;
      }
      return GEFORCE_8800; // Tesla, or unknown but NVIDIA.
    })();
    return str.startsWith('NVIDIA') ? `NVIDIA ${ret}` : ret;
  }
  m = /^(?:NV(1?[0-9A-F][0-9A-F]))$/.exec(str);
  if (m) {
    const modelNum = Number.parseInt(m[1] ?? '0', 16);
    if (modelNum >= 0x120) return GEFORCE_980;
    if (modelNum >= 0xc0) return GEFORCE_480;
    return GEFORCE_8800;
  }
  if (contains(str, 'Intel')) {
    if (contains(str, 'Intel(R) Arc(TM)')) return 'Intel(R) Arc(TM) A750 Graphics';
    m = /Intel.*Graphics( P?([0-9][0-9][0-9]+))?/.exec(str);
    if (m) {
      if (!m[1]) return 'Intel(R) HD Graphics';
      const modelNum = Number.parseInt(m[2] ?? '0', 10);
      if (modelNum >= 5000) return 'Intel(R) HD Graphics 400';
      if (modelNum >= 1000) return 'Intel(R) HD Graphics';
      return 'Intel(R) HD Graphics 400';
    }
    return 'Intel 945GM';
  }
  m = /Adreno.*?([A-Z]?[0-9]-?[0-9]+)/.exec(str);
  if (m) {
    const model = m[1] ?? '';
    if (model.startsWith('A')) return 'Adreno (TM) A11';
    if (model.startsWith('X')) return 'Adreno (TM) X1-45';
    const n = Number.parseInt(model, 10);
    if (n >= 600) return 'Adreno (TM) 650';
    if (n >= 500) return 'Adreno (TM) 540';
    if (n >= 400) return 'Adreno (TM) 430';
    if (n >= 300) return 'Adreno (TM) 330';
    return 'Adreno (TM) 225';
  }
  m = /Mali.*?([0-9][0-9]+)/.exec(str);
  if (m) {
    const n = Number.parseInt(m[1] ?? '0', 10);
    if (n >= 800) return 'Mali-T880';
    if (n >= 700) return 'Mali-T760';
    if (n >= 600) return 'Mali-T628';
    if (n >= 400) return 'Mali-400 MP';
    return 'Mali-G51';
  }
  if (contains(str, 'PowerVR')) return contains(str, 'Rogue') ? 'PowerVR Rogue G6200' : 'PowerVR SGX 540';
  if (contains(str, 'Samsung Xclipse')) return 'Samsung Xclipse 920';
  if (contains(str, 'Vivante')) return 'Vivante GC1000';
  if (contains(str, 'VideoCore')) return 'VideoCore IV HW';
  if (contains(str, 'Tegra')) return 'NVIDIA Tegra';
  if (contains(str, 'Microsoft Basic Render Driver')) return str;
  return undefined;
}

/** Firefox SanitizeRenderer: maps a raw GL_RENDERER to its representative bucket plus `, or similar`. */
export function firefoxSanitizeRenderer(raw: string): string {
  const GENERIC = 'Generic Renderer';
  const replacement = ((): string | undefined => {
    let m = /^(?:ANGLE [(]([^,]*), ([^,]*)( Direct3D[^,]*), .*[)])$/.exec(raw);
    if (m) return `ANGLE (${m[1]}, ${chooseDeviceReplacement(m[2] ?? '') ?? GENERIC}${m[3]})`;
    m = /^(?:ANGLE [(]+(.*)[)]( on Vulkan) [0-9.]*[)]*)$/.exec(raw);
    if (m) return `ANGLE (${chooseDeviceReplacement(m[1] ?? '') ?? GENERIC})${m[2]}`;
    m = /^(?:ANGLE [(]([^,]*), ANGLE Metal Renderer: ([^,]*), Version .*[)])$/.exec(raw);
    if (m) return `ANGLE (${m[1]}, ANGLE Metal Renderer: ${chooseDeviceReplacement(m[2] ?? '') ?? GENERIC})`;
    if (contains(raw, 'ANGLE')) return undefined;
    for (const re of [/^(?:(.*) OpenGL Engine)$/, /^(?:(.*)(\/PCIe?\/SSE2))$/, /^(?:(.*)( [(].*[)]))$/]) {
      m = re.exec(raw);
      if (m) return chooseDeviceReplacement(m[1] ?? '');
    }
    return chooseDeviceReplacement(raw);
  })();
  return replacement === undefined ? GENERIC : `${replacement}, or similar`;
}

/** Firefox SanitizeVendor (used only under the WebGLVendorSanitize fingerprinting-protection target). */
export function firefoxSanitizeVendor(raw: string): string {
  if (contains(raw, 'NVIDIA')) return 'NVIDIA Corporation';
  if (contains(raw, 'Intel')) return 'Intel';
  if (contains(raw, 'AMD') || contains(raw, 'ATI') || contains(raw, 'Advanced Micro Devices')) return 'AMD';
  if (contains(raw, 'Apple')) return 'Apple';
  return 'Other';
}

export interface FirefoxIdentityInput {
  /** Raw GL_RENDERER Firefox's GL context reports (an ANGLE string on Windows). */
  rawRenderer: string;
  /** Raw GL_VENDOR. */
  rawVendor: string;
  /** Firefox prefs (defaults: sanitize true, renderer query true, no overrides). */
  prefs?: {
    'webgl.sanitize-unmasked-renderer'?: boolean;
    'webgl.enable-renderer-query'?: boolean;
    'webgl.override-unmasked-renderer'?: string;
    'webgl.override-unmasked-vendor'?: string;
  };
}

/** Firefox WebGL identity with default fingerprinting-protection settings (ClientWebGLContext::GetParameter). */
export function firefoxIdentity(input: FirefoxIdentityInput): IdentityResult {
  const p = input.prefs ?? {};
  const rawRenderer = p['webgl.override-unmasked-renderer'] || input.rawRenderer;
  const rawVendor = p['webgl.override-unmasked-vendor'] || input.rawVendor;
  const sanitized = firefoxSanitizeRenderer(rawRenderer);
  return {
    family: 'gecko',
    format: 'firefox-webgl',
    provenance: 'derived',
    assumptions: [],
    unmaskedRenderer: p['webgl.sanitize-unmasked-renderer'] === false ? rawRenderer : sanitized,
    unmaskedVendor: rawVendor,
    vendor: 'Mozilla',
    renderer: p['webgl.enable-renderer-query'] === false ? 'Mozilla' : sanitized,
  };
}

/** Safari: fixed strings (plans/06 B1 table; not harvested in angle-strings.json yet). */
export function safariIdentity(): IdentityResult {
  return {
    family: 'webkit',
    format: 'safari-fixed (plans/06 B1)',
    provenance: 'derived',
    assumptions: ['Safari strings from plans/06 B1; no harvest record in research/hardware/angle-strings.json yet'],
    unmaskedVendor: 'Apple Inc.',
    unmaskedRenderer: 'Apple GPU',
    ...WEBKIT_MASKED,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// WebGPU adapter info (Dawn gpu_info.json).

/** Dawn generator Name.js_enum_case(): lower case, `-` between chunks unless the previous chunk ends in a digit. */
export function dawnJsEnumCase(name: string): string {
  const chunks = name.split(' ');
  let out = (chunks[0] ?? '').toLowerCase();
  for (const c of chunks.slice(1)) {
    if (!/\d$/.test(out)) out += '-';
    out += c.toLowerCase();
  }
  return out;
}

export interface DawnAdapterIdentity {
  /** GPUAdapterInfo.vendor (`nvidia`), '' when Dawn does not know the vendor id. */
  vendor: string;
  /** GPUAdapterInfo.architecture (`blackwell`), '' when no device set matches. */
  architecture: string;
  /** gpu_info.json names, for reports. */
  dawnVendor?: string;
  dawnArchitecture?: string;
}

/**
 * GPUAdapterInfo vendor and architecture Dawn derives from PCI ids. Apple adapters report a Metal family as the
 * architecture (set by Dawn's Metal backend, not gpu_info.json), so they come back with an empty architecture here.
 */
export function dawnAdapterIdentity(vendorId: number | string, deviceId: number | string): DawnAdapterIdentity {
  const vid = requireId(vendorId, 'vendorId');
  const did = requireId(deviceId, 'deviceId');
  const vendor = DAWN_GPU_INFO.vendors.find((v) => parseId(v.id) === vid);
  if (!vendor) return { vendor: '', architecture: '' };
  const out: DawnAdapterIdentity = {
    vendor: dawnJsEnumCase(vendor.nameOverride ?? vendor.name),
    architecture: '',
    dawnVendor: vendor.name,
  };
  for (const set of vendor.deviceSets) {
    if (set.internal) continue;
    const mask = set.mask === undefined ? 0xffffffff : (parseId(set.mask) ?? 0xffffffff);
    const masked = (did & mask) >>> 0;
    const arch = set.architectures.find((a) => a.deviceIds.some((d) => (parseId(d) ?? -1) >>> 0 === masked));
    if (arch) {
      out.architecture = dawnJsEnumCase(arch.name);
      out.dawnArchitecture = arch.name;
      break;
    }
  }
  return out;
}

/** Chromium GPUAdapterInfo for an ordinary session: device and description are empty (dev-host probe, Edge 159). */
export function chromiumWebGpuAdapterInfo(vendorId: number | string, deviceId: number | string) {
  const { vendor, architecture } = dawnAdapterIdentity(vendorId, deviceId);
  return { vendor, architecture, device: '', description: '' };
}

// ---------------------------------------------------------------------------------------------------------------
// Identity of a part.

export interface PartIdentityOptions {
  family?: BrowserFamily;
  backend: AngleBackend;
  /** DXGI description / Vulkan device name; defaults to the part's marketing name (labelled as an assumption). */
  deviceName?: string;
  d3dFeatureLevel?: string;
  vulkan?: ChromiumIdentityInput['vulkan'];
  gl?: ChromiumIdentityInput['gl'];
  /** Firefox only: raw GL vendor (defaults to the ANGLE `Google Inc. (<vendor>)` form). */
  rawVendor?: string;
}

/** Part backend key for an ANGLE backend (d3d11on12 and WARP share the d3d11 data). */
export function partBackendKey(backend: AngleBackend): GpuBackendName | undefined {
  switch (backend) {
    case 'd3d11':
    case 'd3d11on12':
      return 'd3d11';
    case 'vulkan':
      return 'vulkan';
    case 'metal':
      return 'metal';
    case 'opengl':
      return 'opengl';
    case 'gles':
      return 'gles';
    default:
      return undefined;
  }
}

/**
 * WebGL identity of a part in one browser family and backend: the harvested strings when the part has them (and the
 * backend is the one harvested), otherwise derived from the format with the part's PCI ids.
 */
export function identityForPart(part: GpuPart, opts: PartIdentityOptions): IdentityResult {
  const family = opts.family ?? 'chromium';
  const key = partBackendKey(opts.backend);
  const stored = key && opts.backend !== 'd3d11on12' ? part.data.identity?.webgl?.[family]?.[key] : undefined;
  if (stored?.unmaskedRenderer && stored.unmaskedVendor) {
    return {
      family,
      format: family === 'chromium' ? `angle-${key}` : 'firefox-webgl',
      provenance: 'data',
      assumptions: [],
      unmaskedVendor: stored.unmaskedVendor,
      unmaskedRenderer: stored.unmaskedRenderer,
      vendor: stored.vendor ?? (family === 'gecko' ? 'Mozilla' : WEBKIT_MASKED.vendor),
      renderer: stored.renderer ?? WEBKIT_MASKED.renderer,
    };
  }
  const assumptions: string[] = [];
  let deviceName = opts.deviceName;
  if (!deviceName && part.meta?.name) {
    deviceName = part.meta.name;
    assumptions.push(`deviceName = part name "${deviceName}" (the driver's adapter description is not in the part)`);
  }
  if (family === 'webkit') return safariIdentity();
  const chromium = chromiumIdentity({
    backend: opts.backend,
    vendorId: part.data.pci.vendor,
    deviceId: part.data.pci.device,
    ...(deviceName ? { deviceName } : {}),
    ...(opts.d3dFeatureLevel ? { d3dFeatureLevel: opts.d3dFeatureLevel } : {}),
    ...(opts.vulkan ? { vulkan: opts.vulkan } : {}),
    ...(opts.gl ? { gl: opts.gl } : {}),
  });
  if (family === 'gecko') {
    const ff = firefoxIdentity({
      rawRenderer: chromium.unmaskedRenderer,
      rawVendor: opts.rawVendor ?? chromium.unmaskedVendor,
    });
    return {
      ...ff,
      assumptions: [...assumptions, ...chromium.assumptions, 'raw GL strings taken from the ANGLE form'],
    };
  }
  return { ...chromium, assumptions: [...assumptions, ...chromium.assumptions] };
}
