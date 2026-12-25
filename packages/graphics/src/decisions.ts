/**
 * Chromium GPU decisions (plans/06 B2): evaluates the bundled software_rendering_list.json and gpu_driver_bug_list.json
 * against a GPU, driver, OS and ANGLE backend exactly as GpuControlList::MakeDecision does, and derives the GPU feature
 * status map (ComputeGpuFeatureInfo / Get*FeatureStatus / AdjustGpuFeatureStatusToWorkarounds in gpu_util.cc).
 */
import {
  type ConditionalEntry,
  type DecidedEntry,
  type GlStringsInfo,
  type GpuDeviceInfo,
  type GpuInfoModel,
  type HeldBackEntry,
  type ListDecision,
  type ListOs,
  makeDecision,
} from './control-list.js';
import type { ChromiumGpuListBundle } from './data-types.js';
import { CHROMIUM_GPU_LISTS_159 } from './generated/chromium-gpu-lists.js';
import { angleVendorString } from './identity.js';
import type { AngleBackend, DriverInfo, GpuPart, OsInfo, OsName } from './types.js';
import { fmtHex8, parseId, requireId, sortUnique } from './util.js';

/** Chromium milestones whose lists are bundled, keyed by tag. */
export const CHROMIUM_GPU_LISTS: Readonly<Record<string, ChromiumGpuListBundle>> = {
  [CHROMIUM_GPU_LISTS_159.tag]: CHROMIUM_GPU_LISTS_159,
};
export const DEFAULT_CHROMIUM_TAG = CHROMIUM_GPU_LISTS_159.tag;

export function chromiumLists(tag: string = DEFAULT_CHROMIUM_TAG): ChromiumGpuListBundle {
  const l = CHROMIUM_GPU_LISTS[tag];
  if (!l)
    throw new Error(`no bundled GPU lists for Chromium ${tag} (have ${Object.keys(CHROMIUM_GPU_LISTS).join(', ')})`);
  return l;
}

/** Status of a GPU feature as far as the lists decide it (`kGpuFeatureStatus*`), or `conditional` when open. */
export type GpuFeatureStatus = 'enabled' | 'blocklisted' | 'software' | 'disabled' | 'conditional';

// Get*FeatureStatus results when the software rendering list blocklists the feature (hardware GL path).
const BLOCKLISTED_STATUS: Record<string, Exclude<GpuFeatureStatus, 'enabled' | 'conditional'>> = {
  gpu_tile_rasterization: 'blocklisted',
  accelerated_webgl: 'blocklisted',
  accelerated_webgl2: 'blocklisted',
  accelerated_webgpu: 'software',
  webgpu_on_vk_via_gl_interop: 'disabled',
  accelerated_2d_canvas: 'software',
  accelerated_video_decode: 'blocklisted',
  accelerated_video_encode: 'blocklisted',
  accelerated_gl: 'blocklisted',
  vulkan: 'blocklisted',
  skia_graphite: 'blocklisted',
  webnn: 'software',
  direct_rendering_display_compositor: 'disabled',
};
// Features a software GL (SwiftShader) session enables regardless of the blocklist.
const SOFTWARE_GL_ENABLED = new Set([
  'accelerated_webgl',
  'accelerated_webgl2',
  'accelerated_2d_canvas',
  'accelerated_video_decode',
  'accelerated_video_encode',
  'accelerated_gl',
  'gpu_tile_rasterization',
]);

/** What `enabled` means per feature: the lists allow it; these runtime conditions can still disable it. */
export const FEATURE_STATUS_NOTES: Readonly<Record<string, string>> = {
  gpu_tile_rasterization: 'also needs features::kDefaultEnableGpuRasterization (or --enable-gpu-rasterization)',
  accelerated_webgpu: 'also needs GpuPreferences.enable_webgpu',
  webgpu_on_vk_via_gl_interop: 'only with a GL GrContext and USE_WEBGPU_ON_VULKAN_VIA_GL_INTEROP builds',
  vulkan: 'only when Skia uses native Vulkan (not on Windows D3D11 sessions)',
  skia_graphite:
    'also needs a Graphite GrContext and IsSkiaGraphiteEnabled (Windows Intel: IsSkiaGraphiteWinIntelEnabled)',
  webnn: 'also needs the WebMachineLearningNeuralNetwork feature',
  direct_rendering_display_compositor: 'also needs features::ShouldEnableDrDc',
};

export interface GpuDeviceInput {
  vendorId: number | string;
  deviceId: number | string;
  revision?: number | string;
  /** DXGI adapter description, used to synthesise the GPU process GL_RENDERER for GL-string conditions. */
  deviceName?: string;
}

export interface SecondaryGpuInput extends GpuDeviceInput {
  driver?: DriverInfo;
  active?: boolean;
}

export interface DecisionOptions {
  /** D3D11 feature level (`12.1`), 0 when D3D11 is unavailable. Unknown -> d3d11_feature_level entries stay open. */
  d3d11FeatureLevel?: string | 0;
  /** GPUInfo::GpuCount. Default: 1 + secondary GPUs. */
  gpuCount?: number;
  secondaryGpus?: SecondaryGpuInput[];
  optimus?: boolean;
  amdSwitchable?: boolean;
  /** NPUs present (AdjustGpuFeatureStatusToWorkarounds: disable_webnn_for_gpu sets WebNN to software without one). */
  npus?: GpuDeviceInput[];
  /** Raw GPU-process GL strings; when omitted they are synthesised from the backend's ANGLE format. */
  gl?: { renderer?: string; vendor?: string; version?: string; extensions?: string };
  inProcessGpu?: boolean;
  glResetNotificationStrategy?: number;
  directRenderingVersion?: string;
  pixelShaderVersion?: string;
  subpixelFontRendering?: boolean;
  machineModelName?: string;
  machineModelVersion?: string;
  /** Android desktop inserts enable_webgl_timer_query_extensions (ComputeGpuFeatureInfo). */
  androidDesktop?: boolean;
  /** Switches that change ComputeGpuFeatureInfo's inputs. */
  commandLine?: {
    workarounds?: string[];
    disabledGlExtensions?: string[];
    ignoreGpuBlocklist?: boolean;
    disableGpuDriverBugWorkarounds?: boolean;
  };
  testGroup?: number;
  ignoredEntries?: number[];
  /** Chromium tag of the lists (default: the bundled pin). */
  chromium?: string;
}

export interface GpuDecisions {
  /** `chromium@<tag>` as in the applied report. */
  lists: string;
  chromium: string;
  /** GPU feature type -> status. */
  featureStatus: Record<string, GpuFeatureStatus>;
  /** plans/06 B2 summary of the statuses that gate web features. */
  summary: {
    gpuCompositing: 'enabled' | 'software' | 'conditional';
    acceleratedCanvas: GpuFeatureStatus;
    webgl: GpuFeatureStatus;
    webgl2: GpuFeatureStatus;
    webgpu: GpuFeatureStatus;
    rasterization: GpuFeatureStatus;
    skiaGraphite: GpuFeatureStatus;
    videoDecode: GpuFeatureStatus;
    videoEncode: GpuFeatureStatus;
  };
  /** Driver-bug workarounds as chrome://gpu and CDP SystemInfo.getInfo list them (sorted, with disabled_extension_*). */
  workarounds: string[];
  /** Workaround types only (no disabled_extension_* names). */
  workaroundTypes: string[];
  /** GL extensions disabled by the driver-bug list and --disable-gl-extensions. */
  disabledExtensions: string[];
  /** WebGL extensions disabled by the driver-bug list (no switch reproduces these). */
  disabledWebglExtensions: string[];
  /** GPU feature types the software rendering list blocklists. */
  blocklistedFeatures: string[];
  /** Results the inputs cannot settle. */
  conditional: {
    workarounds: string[];
    blocklistedFeatures: string[];
    softwareRenderingList: ConditionalEntry[];
    gpuDriverBugList: ConditionalEntry[];
  };
  applied: { softwareRenderingList: DecidedEntry[]; gpuDriverBugList: DecidedEntry[] };
  heldBack: { softwareRenderingList: HeldBackEntry[]; gpuDriverBugList: HeldBackEntry[] };
  /** True when nothing is conditional. */
  settled: boolean;
  /** Inputs filled with defaults, and their values. */
  assumptions: string[];
  /** The GPUInfo the lists were evaluated against. */
  gpuInfo: GpuInfoModel;
}

const OS_TYPES: Partial<Record<OsName, ListOs>> = {
  windows: 'win',
  macos: 'macosx',
  linux: 'linux',
  chromeos: 'chromeos',
  android: 'android',
  fuchsia: 'fuchsia',
};

const isPart = (g: GpuPart | GpuDeviceInput): g is GpuPart => 'data' in g && !!(g as GpuPart).data?.pci;

/** Driver version from a preview part's context (`r620 (621.47 = 32.0.16.2147)`), labelled inferred. */
export function driverFromPartContext(part: GpuPart): string | undefined {
  const m = /=\s*([\d.]+)\s*\)?\s*$/.exec(part.meta?.context?.driverBranch ?? '');
  return m?.[1];
}

function partBackendKey(backend: AngleBackend): 'd3d11' | 'vulkan' | 'metal' | 'opengl' | 'gles' | undefined {
  if (backend === 'd3d11' || backend === 'd3d11on12') return 'd3d11';
  if (backend === 'vulkan' || backend === 'metal' || backend === 'opengl' || backend === 'gles') return backend;
  return undefined;
}

/** GPU process GL strings for an ANGLE backend (the non-WebGL GL_RENDERER the lists' GL conditions read). */
function synthesiseGl(
  backend: AngleBackend,
  vendorId: number,
  deviceId: number,
  deviceName: string | undefined,
  driverVersion: string | undefined,
  assumptions: string[],
): GlStringsInfo {
  const short = angleVendorString(vendorId);
  const vendor = `Google Inc. (${short})`;
  switch (backend) {
    case 'd3d11':
    case 'd3d11on12':
    case 'd3d9': {
      const api = backend === 'd3d9' ? 'Direct3D9Ex' : backend === 'd3d11on12' ? 'Direct3D11on12' : 'Direct3D11';
      const sm = backend === 'd3d9' ? '3_0' : '5_0';
      const tag = backend === 'd3d9' ? 'D3D9Ex' : 'D3D11';
      assumptions.push(
        'GL_RENDERER synthesised from the ANGLE D3D format (angle-strings.json angle-d3d11) with the non-WebGL driver suffix',
      );
      return {
        type: 'angle_gl',
        parts: {
          vendor: short,
          renderer: deviceName
            ? `${deviceName.replace(/,/g, '')} (${fmtHex8(deviceId)}) ${api} vs_${sm} ps_${sm}`
            : undefined,
          version: driverVersion ? `${tag}-${driverVersion}` : undefined,
        },
        vendor,
      };
    }
    case 'd3d11-warp':
      return {
        type: 'angle_gl',
        parts: {
          vendor: 'Microsoft',
          renderer: `Microsoft Basic Render Driver (${fmtHex8(0x8c)}) Direct3D11 vs_5_0 ps_5_0`,
          version: undefined,
        },
        vendor: 'Google Inc. (Microsoft)',
      };
    case 'vulkan':
    case 'swiftshader':
      return { type: 'angle_vulkan', vendor };
    case 'metal':
      return {
        type: 'angle_gl',
        parts: {
          vendor: short,
          renderer: deviceName ? `ANGLE Metal Renderer: ${deviceName}` : undefined,
          version: undefined,
        },
        vendor,
      };
    case 'opengl':
      assumptions.push(
        'ANGLE OpenGL backend on a desktop GL driver; native GL strings unknown unless options.gl is given',
      );
      return { type: 'angle_gl', parts: {} };
    case 'gles':
      return { type: 'angle_gles', parts: {} };
    default:
      return {};
  }
}

export interface BuiltGpuInfo {
  info: GpuInfoModel;
  assumptions: string[];
}

/** Builds the GPUInfo model the lists are evaluated against. */
export function buildGpuInfo(
  gpu: GpuPart | GpuDeviceInput,
  driver: DriverInfo | undefined,
  os: OsInfo | OsName,
  backend: AngleBackend,
  options: DecisionOptions = {},
): BuiltGpuInfo {
  const assumptions: string[] = [];
  const osInfo: OsInfo = typeof os === 'string' ? { name: os } : os;
  const osType = OS_TYPES[osInfo.name];
  if (!osType) throw new Error(`Chromium's GPU lists do not apply to ${osInfo.name}`);
  const device: GpuDeviceInput = isPart(gpu) ? { vendorId: gpu.data.pci.vendor, deviceId: gpu.data.pci.device } : gpu;
  const vendorId = requireId(device.vendorId, 'vendorId');
  const deviceId = requireId(device.deviceId, 'deviceId');
  let driverVersion = driver?.version;
  if (driverVersion === undefined && isPart(gpu)) {
    driverVersion = driverFromPartContext(gpu);
    if (driverVersion) assumptions.push(`driver version ${driverVersion} from the part's capture context (inferred)`);
  }
  const revision = parseId(device.revision);
  const primary: GpuDeviceInfo = {
    vendorId,
    deviceId,
    ...(revision !== undefined ? { revision } : {}),
    ...(driver?.vendor !== undefined ? { driverVendor: driver.vendor } : {}),
    ...(driverVersion !== undefined ? { driverVersion } : {}),
    active: true,
  };
  const secondaryGpus = (options.secondaryGpus ?? []).map((g): GpuDeviceInfo => {
    const rev = parseId(g.revision);
    return {
      vendorId: requireId(g.vendorId, 'secondary vendorId'),
      deviceId: requireId(g.deviceId, 'secondary deviceId'),
      ...(rev !== undefined ? { revision: rev } : {}),
      ...(g.driver?.vendor !== undefined ? { driverVendor: g.driver.vendor } : {}),
      ...(g.driver?.version !== undefined ? { driverVersion: g.driver.version } : {}),
      active: !!g.active,
    };
  });
  if (secondaryGpus.some((g) => g.active)) primary.active = false;

  let gl: GlStringsInfo;
  if (options.gl?.renderer !== undefined) {
    gl = {
      renderer: options.gl.renderer,
      ...(options.gl.vendor !== undefined ? { vendor: options.gl.vendor } : {}),
      ...(options.gl.version !== undefined ? { version: options.gl.version } : {}),
      ...(options.gl.extensions !== undefined ? { extensions: options.gl.extensions } : {}),
    };
  } else {
    const key = partBackendKey(backend);
    const stored = isPart(gpu) && key ? gpu.data.decisions?.[key]?.nonWebglRendererString : undefined;
    // The stored string carries the measured driver in its suffix; reuse it only for that driver.
    const storedMatches =
      !!stored &&
      backend !== 'd3d11on12' &&
      (!driverVersion || stored.endsWith(`-${driverVersion})`) || !/-[\d.]+\)$/.test(stored));
    if (stored && storedMatches) {
      gl = { renderer: stored, vendor: `Google Inc. (${angleVendorString(vendorId)})` };
      assumptions.push("GL_RENDERER from the part's measured non-WebGL renderer string");
    } else {
      let name = device.deviceName;
      if (!name && isPart(gpu) && gpu.meta?.name) {
        name = gpu.meta.name;
        assumptions.push(`adapter description = part name "${name}"`);
      }
      gl = synthesiseGl(backend, vendorId, deviceId, name, driverVersion, assumptions);
    }
    if (options.gl?.extensions !== undefined) gl.extensions = options.gl.extensions;
  }

  let gpuCount = options.gpuCount;
  if (gpuCount === undefined) {
    gpuCount = 1 + secondaryGpus.length;
    assumptions.push(`GPU count ${gpuCount} (1 + secondary GPUs)`);
  }
  const multi = gpuCount > 1 || secondaryGpus.length > 0;
  const osVersion = osInfo.version?.replace(/[^0-9.].*$/, '');
  const versionIncomplete = osType === 'win' && osVersion !== undefined && osVersion.split('.').length < 4;
  if (versionIncomplete)
    assumptions.push(
      `OS version ${osVersion} lacks the patch component Chromium reads; entries whose bound needs it stay conditional`,
    );
  if (osVersion === undefined) assumptions.push('OS version unknown: OS-version-bounded entries stay conditional');
  if (multi && options.optimus === undefined)
    assumptions.push('multi-GPU system without optimus / amdSwitchable: multi_gpu_style entries stay conditional');
  const info: GpuInfoModel = {
    os: { type: osType, ...(osVersion !== undefined ? { version: osVersion } : {}), versionIncomplete },
    gpu: primary,
    secondaryGpus,
    npus: (options.npus ?? []).map((n) => ({
      vendorId: requireId(n.vendorId, 'npu vendorId'),
      deviceId: requireId(n.deviceId, 'npu deviceId'),
      active: false,
    })),
    inProcessGpu: !!options.inProcessGpu,
    gl,
    gpuCount,
  };
  const optimus = options.optimus ?? (multi ? undefined : false);
  const amdSwitchable = options.amdSwitchable ?? (multi ? undefined : false);
  if (optimus !== undefined) info.optimus = optimus;
  if (amdSwitchable !== undefined) info.amdSwitchable = amdSwitchable;
  const directRenderingVersion = options.directRenderingVersion ?? (osType === 'win' ? '' : undefined);
  if (directRenderingVersion !== undefined) info.directRenderingVersion = directRenderingVersion;
  if (options.glResetNotificationStrategy !== undefined)
    info.glResetNotificationStrategy = options.glResetNotificationStrategy;
  if (options.pixelShaderVersion !== undefined) info.pixelShaderVersion = options.pixelShaderVersion;
  if (options.d3d11FeatureLevel !== undefined) info.d3d11FeatureLevel = options.d3d11FeatureLevel;
  else if (osType === 'win')
    assumptions.push('D3D11 feature level unknown: d3d11_feature_level entries stay conditional');
  if (options.subpixelFontRendering !== undefined) info.subpixelFontRendering = options.subpixelFontRendering;
  if (options.machineModelName !== undefined) info.machineModelName = options.machineModelName;
  if (options.machineModelVersion !== undefined) info.machineModelVersion = options.machineModelVersion;
  return { info, assumptions };
}

const workaroundNames = (types: string[], ext: string[], webglExt: string[]): string[] =>
  sortUnique([
    ...types,
    ...ext.map((e) => `disabled_extension_${e}`),
    ...webglExt.map((e) => `disabled_webgl_extension_${e}`),
  ]);

const EMPTY: Omit<ListDecision, 'list'> = {
  applied: [],
  conditional: [],
  heldBack: [],
  features: [],
  disabledExtensions: [],
  disabledWebglExtensions: [],
  conditionalFeatures: [],
  conditionalDisabledExtensions: [],
  conditionalDisabledWebglExtensions: [],
};

/** Decisions for a GPUInfo model built by buildGpuInfo (or by hand). */
export function decideForGpuInfo(
  info: GpuInfoModel,
  backend: AngleBackend,
  options: DecisionOptions = {},
  assumptions: string[] = [],
): GpuDecisions {
  const L = chromiumLists(options.chromium);
  const cl = options.commandLine ?? {};
  const opts = {
    featureTypes: L.featureTypes,
    testGroup: options.testGroup ?? 0,
    ignoredEntries: options.ignoredEntries ?? [],
  };
  // --use-angle=swiftshader-webgl / d3d11-warp-webgl return ComputeGpuFeatureInfoForSoftwareGL; plain swiftshader and
  // WARP still evaluate the lists, with use_software_gl set.
  const useSoftwareGl = backend === 'swiftshader' || backend === 'd3d11-warp';
  const sw = cl.ignoreGpuBlocklist
    ? { ...EMPTY, list: L.softwareRenderingList.name }
    : makeDecision(L.softwareRenderingList, info, opts);
  const bug = cl.disableGpuDriverBugWorkarounds
    ? { ...EMPTY, list: L.gpuDriverBugList.name }
    : makeDecision(L.gpuDriverBugList, info, opts);
  const extra = [...(cl.workarounds ?? [])];
  if (info.os.type === 'android' && options.androidDesktop) extra.push('enable_webgl_timer_query_extensions');
  const workaroundTypes = sortUnique([...bug.features, ...extra]);
  const disabledExtensions = sortUnique([...bug.disabledExtensions, ...(cl.disabledGlExtensions ?? [])]);
  const workarounds = workaroundNames(workaroundTypes, disabledExtensions, bug.disabledWebglExtensions);
  const conditionalWorkarounds = workaroundNames(
    bug.conditionalFeatures,
    bug.conditionalDisabledExtensions,
    bug.conditionalDisabledWebglExtensions,
  ).filter((n) => !workarounds.includes(n));

  const featureStatus: Record<string, GpuFeatureStatus> = {};
  for (const f of L.featureTypes) {
    let st: GpuFeatureStatus = 'enabled';
    if (sw.features.includes(f)) st = BLOCKLISTED_STATUS[f] ?? 'blocklisted';
    else if (sw.conditionalFeatures.includes(f)) st = 'conditional';
    if (useSoftwareGl) {
      if (SOFTWARE_GL_ENABLED.has(f)) st = 'enabled';
      if (f === 'accelerated_webgpu') st = 'software';
      if (f === 'webgpu_on_vk_via_gl_interop') st = 'disabled';
    }
    featureStatus[f] = st;
  }
  // AdjustGpuFeatureStatusToWorkarounds.
  if (workaroundTypes.includes('disable_d3d11')) featureStatus.accelerated_webgl2 = 'blocklisted';
  if (workaroundTypes.includes('disable_webnn_for_gpu') && !info.npus.length) featureStatus.webnn = 'software';

  const s = (k: string): GpuFeatureStatus => featureStatus[k] ?? 'enabled';
  const gl = s('accelerated_gl');
  return {
    lists: `chromium@${L.tag}`,
    chromium: L.tag,
    featureStatus,
    summary: {
      gpuCompositing: gl === 'blocklisted' ? 'software' : gl === 'conditional' ? 'conditional' : 'enabled',
      acceleratedCanvas: s('accelerated_2d_canvas'),
      webgl: s('accelerated_webgl'),
      webgl2: s('accelerated_webgl2'),
      webgpu: s('accelerated_webgpu'),
      rasterization: s('gpu_tile_rasterization'),
      skiaGraphite: s('skia_graphite'),
      videoDecode: s('accelerated_video_decode'),
      videoEncode: s('accelerated_video_encode'),
    },
    workarounds,
    workaroundTypes,
    disabledExtensions,
    disabledWebglExtensions: bug.disabledWebglExtensions,
    blocklistedFeatures: sw.features,
    conditional: {
      workarounds: conditionalWorkarounds,
      blocklistedFeatures: sw.conditionalFeatures,
      softwareRenderingList: sw.conditional,
      gpuDriverBugList: bug.conditional,
    },
    applied: { softwareRenderingList: sw.applied, gpuDriverBugList: bug.applied },
    heldBack: { softwareRenderingList: sw.heldBack, gpuDriverBugList: bug.heldBack },
    settled: !sw.conditional.length && !bug.conditional.length,
    assumptions,
    gpuInfo: info,
  };
}

/**
 * Chromium's GPU decisions for a GPU (a part or bare PCI ids), driver, OS and ANGLE backend, at the bundled
 * milestone: feature status, active workarounds (chrome://gpu form) and the entries the inputs cannot settle.
 */
export function computeDecisions(
  gpu: GpuPart | GpuDeviceInput,
  driver: DriverInfo | undefined,
  os: OsInfo | OsName,
  backend: AngleBackend,
  options: DecisionOptions = {},
): GpuDecisions {
  const { info, assumptions } = buildGpuInfo(gpu, driver, os, backend, options);
  return decideForGpuInfo(info, backend, options, assumptions);
}

// ---------------------------------------------------------------------------------------------------------------
// The --in-process-gpu oracle (gpu-identity-options section 5.1 b).

export interface OracleGpu {
  vendorId: number | string;
  deviceId: number | string;
  driverVersion: string;
}

/**
 * Launch switches (without dashes) that make a stock Chromium 159 browser evaluate its own lists for `profile` on any
 * host: the GPU runs in the browser process, which reads the internal GPUInfo switches. Values are decimal.
 * For CI only: it removes GPU-process isolation and the switches are internal plumbing.
 */
export function inProcessOracleSwitches(profile: OracleGpu): string[] {
  return [
    'in-process-gpu',
    `gpu-vendor-id=${requireId(profile.vendorId, 'vendorId')}`,
    `gpu-device-id=${requireId(profile.deviceId, 'deviceId')}`,
    `gpu-driver-version=${profile.driverVersion}`,
  ];
}

export interface OracleHost {
  /** The host's GPU-process GL_RENDERER / GL_VENDOR (ANGLE still runs on the host GPU). */
  glRenderer: string;
  glVendor?: string;
  driverVendor?: string;
  d3d11FeatureLevel?: string;
}

/**
 * What the oracle run should report: CollectBasicGraphicsInfo returns one device with the switch values (revision 0),
 * while the GL strings, driver vendor and feature level stay the host's, and in_process_gpu is set.
 */
export function oracleExpectation(
  profile: OracleGpu,
  host: OracleHost,
  os: OsInfo | OsName,
  backend: AngleBackend,
  options: Omit<DecisionOptions, 'gl' | 'inProcessGpu' | 'gpuCount' | 'secondaryGpus'> = {},
): GpuDecisions {
  return computeDecisions(
    { vendorId: profile.vendorId, deviceId: profile.deviceId, revision: 0 },
    { version: profile.driverVersion, ...(host.driverVendor !== undefined ? { vendor: host.driverVendor } : {}) },
    os,
    backend,
    {
      ...options,
      ...(host.d3d11FeatureLevel !== undefined ? { d3d11FeatureLevel: host.d3d11FeatureLevel } : {}),
      gl: { renderer: host.glRenderer, ...(host.glVendor !== undefined ? { vendor: host.glVendor } : {}) },
      inProcessGpu: true,
      gpuCount: 1,
    },
  );
}
