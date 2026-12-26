/**
 * Mechanism planning for full mode (gpu-identity-options section 8).
 *
 * `identity` tier (stock Chrome, Edge, Brave on any capable host): the profile GPU's decisions are applied with
 * Chromium's own switches (per-workaround switches after --disable-gpu-driver-bug-workarounds, --disable-gl-extensions,
 * feature switches, --enable/--disable-angle-features, --enable/--disable-dawn-features); web-visible values that no
 * switch changes are listed for the all-realm overlay of @devicelab/instrumentation, clamped to the host (a reported
 * value never exceeds what the host can back). Pixels, timing and hardware decode stay the host's (`approximate`).
 *
 * `hardware` tier: the host has the profile's GPU and driver; only the backend is selected.
 * `native` tier: the devicelab Chromium build reads the profile at the source (research/gpu-dataset/chromium-patches);
 * this module builds its --envbuild-gpu-profile payload (see CHROMIUM_GPU_PROFILE_SWITCH), and plans what the build does
 * not take from the profile but a supported mechanism gives: the video capability answers of the overlay (lowering
 * only) and feature statuses set by a base::Feature switch.
 */
import { type AngleBackendFeatureDiff, type AngleBackendSubject, angleBackendFeatureDiff } from './angle-backends.js';
import { type AngleFeatureDiff, angleD3D11FeatureDiff } from './angle-features.js';
import {
  chromiumLists,
  computeDecisions,
  type DecisionOptions,
  driverFromPartContext,
  type GpuDecisions,
  type GpuDeviceInput,
  inProcessOracleSwitches,
} from './decisions.js';
import { type HostStabilityWorkaround, type HostVendor, hostStabilityWorkarounds } from './host-workarounds.js';
import {
  chromiumIdentity,
  chromiumWebGpuAdapterInfo,
  type IdentityResult,
  identityForPart,
  type PartIdentityOptions,
  partBackendKey,
} from './identity.js';
import {
  isMediaAnswer,
  lowerMediaAnswer,
  MEDIA_APIS,
  type MediaApi,
  mediaField,
  mediaLoweredKeys,
  videoAnswersFor,
} from './media.js';
import type {
  AngleBackend,
  Basis,
  BrowserFamily,
  DriverInfo,
  GpuAdapterInfoValues,
  GpuBackendName,
  GpuPart,
  GpuTier,
  OsInfo,
  OsName,
  Reason,
  ReasonCode,
  ReportStatus,
  WebGpuCaps,
  WebglBackendCaps,
} from './types.js';
import { deepEqual, parseId, requireId, sameSet, sortUnique } from './util.js';
import { clampSet, clampWebGpuLimits, classifyLimitTiers } from './webgpu.js';

// ---------------------------------------------------------------------------------------------------------------
// Plan types. @devicelab/full imports these (its launch plan entries and switches are the same types).

export type MechanismKind =
  | 'acquisition'
  | 'switch'
  | 'policy'
  | 'preference'
  | 'local-state'
  | 'cdp'
  | 'script-override'
  | 'host'
  | 'os-user'
  | 'resource-control'
  | 'grid'
  | 'browser-default'
  | 'none';

export type DataStatus =
  'documented' | 'needs-probe' | 'needs-device' | 'unverified' | 'unsupported' | 'not-applied' | 'not-in-data';

export interface SwitchSpec {
  /** Switch name without leading dashes. */
  name: string;
  value?: string;
  /** Report fields this switch serves. */
  fields: string[];
  /** `gpu-workaround`: a driver-bug workaround name passed as a switch (AppendWorkaroundsFromCommandLine). */
  kind?: 'switch' | 'gpu-workaround';
}

/**
 * One planned report entry (ADR 0010). `expected` is the plan-time status: the session's report sets `status`, and
 * awards `exact` only with matching evidence. `reason` is required for `approximate` and `unsupported`.
 */
export interface PlanEntry {
  /** Dotted report path (`gpu.webgl.unmaskedRenderer`). */
  field: string;
  requested: unknown;
  /** The value actually reported or applied, when it differs from `requested` (clamped to the host). */
  applied?: unknown;
  mechanism: MechanismKind;
  /** `switch:--use-angle=d3d11`, `script-override:WebGLRenderingContext.getParameter`, `host`, ... */
  via: string;
  expected: ReportStatus;
  reason?: Reason;
  /** Caveat that does not change the status (unverified encodings, data that disagrees, probes still needed). */
  note?: string;
  delegatedTo?: string;
  dataStatus?: DataStatus;
  /** Research citations for the mechanism (never verification evidence). */
  sources?: string[];
  /** Label of the profile value's provenance, when the planner knows it (GPU part provenance). */
  basis?: Basis;
}

export interface ScriptOverlayValue {
  /** Report path (`gpu.webgl.unmaskedRenderer`). */
  field: string;
  value: unknown;
}

export interface SupersetIssue {
  field: string;
  profile: unknown;
  host: unknown;
  reason: string;
}

export interface SupersetResult {
  /** True when no failure was found. */
  ok: boolean;
  /** False when the host's capabilities are unknown (no host part), so only identity-level checks ran. */
  verified: boolean;
  failures: SupersetIssue[];
  /** Checks that could not run, and why. */
  unverified: string[];
}

export interface GpuMechanismPlan {
  tier: GpuTier;
  switches: SwitchSpec[];
  entries: PlanEntry[];
  /**
   * Values @devicelab/instrumentation installs in every realm, already clamped to the host: the identity tier's, and
   * on the native tier the video capability answers only.
   */
  scriptOverlay: ScriptOverlayValue[];
  /** Browser preferences (Firefox `webgl.override-unmasked-*`). */
  preferences: Record<string, string>;
  notes: string[];
  warnings: string[];
  /** `--name[=value]` rendering of `switches`. */
  args: string[];
  hostSuperset: SupersetResult;
  decisions?: { profile: GpuDecisions; host?: GpuDecisions };
  angleFeatures?: AngleFeatureDiff;
  /** ANGLE Vulkan / GL feature diff (vk_renderer.cpp / renderergl_utils.cpp conditions) for those backends. */
  angleBackendFeatures?: AngleBackendFeatureDiff;
  /** CI oracle: switches that make the browser evaluate its own lists for the profile GPU, and what it must report. */
  oracle?: { switches: string[]; expectedWorkarounds: string[] };
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs.

export interface GpuSubject {
  /** The GPU part (identity, capabilities). Required for the profile; for the host, needed for the superset check. */
  part?: GpuPart;
  /** PCI ids when there is no part. */
  pci?: { vendor: string; device: string };
  driver?: DriverInfo;
  os: OsInfo;
  /** WebGL ANGLE backend. */
  backend: AngleBackend;
  d3d11FeatureLevel?: string;
  /**
   * Vulkan driver as ANGLE sees it, for the Vulkan feature conditions: `version` in ANGLE's parsed form
   * (`552.44.0`, Intel Windows `101.6000`, Mesa `24.1.0`), `driverId` the VkDriverId (`MESA_RADV`, ...).
   * Unknown parts leave the conditions that read them `conditional`.
   */
  vulkanDriver?: { version?: string; driverId?: string };
  /** Vulkan identity inputs (apiVersion, driverName, decodedDriverVersion) for the ANGLE Vulkan renderer string. */
  vulkan?: PartIdentityOptions['vulkan'];
  /** DXGI adapter description (the device part of the D3D renderer string). */
  adapterDescription?: string;
  /** Extra inputs for the list evaluation (secondary GPUs, GPU count, GL strings, ...). */
  decisionOptions?: DecisionOptions;
}

export interface PlanOptions {
  family?: BrowserFamily;
  /** Browser name (`edge`, `chrome`, ...): picks a part's per-browser alternatives (video answers). */
  browserName?: string;
  /** Chromium tag of the lists (default: the bundled pin). */
  chromium?: string;
  /**
   * Allow --ignore-gpu-blocklist when the host's software rendering list blocks a feature the profile has. The host
   * list then no longer protects the host; every profile-blocklisted feature gets its own switch.
   */
  allowIgnoreGpuBlocklist?: boolean;
  /** Dawn toggles to pass through (Dawn's per-vendor toggle conditions are not bundled). */
  dawnToggles?: { enable?: string[]; disable?: string[] };
  /** Host-GPU stability workarounds kept on cross-vendor profiles (default: host-workarounds.ts, owner decision 7). */
  hostStabilityWorkarounds?: Readonly<Record<HostVendor, readonly HostStabilityWorkaround[]>>;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers.

const OVERLAY = '@devicelab/instrumentation';
const IDENTITY_STUDY = 'research/gpu-identity-options.md';
const why = (code: ReasonCode, detail?: string): Reason => (detail ? { code, detail } : { code });

const BACKEND_OS: Record<AngleBackend, readonly OsName[]> = {
  d3d11: ['windows'],
  d3d11on12: ['windows'],
  'd3d11-warp': ['windows'],
  d3d9: ['windows'],
  vulkan: ['windows', 'linux', 'android', 'chromeos'],
  swiftshader: ['windows', 'linux', 'macos', 'chromeos', 'android'],
  metal: ['macos'],
  opengl: ['linux', 'chromeos', 'macos'],
  gles: ['android', 'linux', 'chromeos'],
};

/** `--use-angle=` value for a backend. */
export function useAngleValue(backend: AngleBackend): string {
  return backend === 'opengl' ? 'gl' : backend;
}

export function renderArgs(switches: readonly SwitchSpec[]): string[] {
  return switches.map((s) => (s.value === undefined ? `--${s.name}` : `--${s.name}=${s.value}`));
}

const isD3D11 = (b: AngleBackend) => b === 'd3d11' || b === 'd3d11on12';
const pciOf = (s: GpuSubject): { vendor: number; device: number } => {
  const p = s.part?.data.pci ?? s.pci;
  if (!p) throw new Error('a GPU subject needs a part or pci ids');
  return { vendor: requireId(p.vendor, 'vendor'), device: requireId(p.device, 'device') };
};
const driverOf = (s: GpuSubject): DriverInfo | undefined => {
  if (s.driver?.version) return s.driver;
  const inferred = s.part ? driverFromPartContext(s.part) : undefined;
  return inferred ? { ...s.driver, version: inferred } : s.driver;
};
function decisionsFor(s: GpuSubject, chromium: string | undefined): GpuDecisions {
  const gpu: GpuPart | GpuDeviceInput = s.part ?? { vendorId: pciOf(s).vendor, deviceId: pciOf(s).device };
  const opts: DecisionOptions = {
    ...s.decisionOptions,
    ...(s.d3d11FeatureLevel !== undefined ? { d3d11FeatureLevel: s.d3d11FeatureLevel } : {}),
    ...(chromium ? { chromium } : {}),
  };
  if (!s.part && s.adapterDescription) (gpu as GpuDeviceInput).deviceName = s.adapterDescription;
  return computeDecisions(gpu, driverOf(s), s.os, s.backend, opts);
}

type ParamRule = 'max' | 'min' | 'alignment' | 'range' | 'dims' | 'value';
/** How a WebGL parameter compares between profile and host (chromium-patches PLAN section 2.2). */
export function webglParamRule(name: string): ParamRule {
  if (name === 'MIN_PROGRAM_TEXEL_OFFSET') return 'min';
  if (name.endsWith('_ALIGNMENT')) return 'alignment';
  if (name.startsWith('ALIASED_') && name.endsWith('_RANGE')) return 'range';
  if (name === 'MAX_VIEWPORT_DIMS') return 'dims';
  if (name === 'MAX_CLIENT_WAIT_TIMEOUT_WEBGL' || name === 'MAX_SERVER_WAIT_TIMEOUT') return 'value';
  if (name.startsWith('MAX_') || name === 'QUERY_COUNTER_BITS_TIME_ELAPSED') return 'max';
  return 'value';
}

/** -1: profile less capable (lowerable), 0: equal, 1: profile more capable (host cannot back it), NaN: not comparable. */
function compareParam(rule: ParamRule, p: unknown, h: unknown): number {
  if (deepEqual(p, h)) return 0;
  const num = (x: unknown) => (typeof x === 'number' ? x : Number.NaN);
  switch (rule) {
    case 'max':
      return Math.sign(num(p) - num(h));
    case 'min':
      return Math.sign(num(h) - num(p));
    case 'alignment': {
      const pv = num(p);
      const hv = num(h);
      if (pv < hv) return 1;
      return pv % hv === 0 && (pv & (pv - 1)) === 0 ? -1 : Number.NaN;
    }
    case 'range':
    case 'dims': {
      if (!Array.isArray(p) || !Array.isArray(h)) return Number.NaN;
      const cmp =
        rule === 'range'
          ? [Math.sign(num(h[0]) - num(p[0])), Math.sign(num(p[1]) - num(h[1]))]
          : p.map((x, i) => Math.sign(num(x) - num(h[i])));
      if (cmp.some((c) => c > 0)) return 1;
      return cmp.some((c) => c < 0) ? -1 : 0;
    }
    default:
      return Number.NaN;
  }
}

class PlanBuilder {
  switches: SwitchSpec[] = [];
  entries: PlanEntry[] = [];
  overlay: ScriptOverlayValue[] = [];
  failures: SupersetIssue[] = [];
  unverified: string[] = [];
  notes: string[] = [];
  warnings: string[] = [];
  preferences: Record<string, string> = {};

  addSwitch(s: SwitchSpec): void {
    const existing = this.switches.find((x) => x.name === s.name && x.value === s.value);
    if (existing) existing.fields = sortUnique([...existing.fields, ...s.fields]);
    else this.switches.push(s);
  }
  entry(e: PlanEntry): void {
    this.entries.push(e);
  }
  /**
   * A value no native mechanism changes: report it through the overlay (`reported`, with `note`). With `limited`, the
   * host cannot back the profile value and the overlay reports the clamped one (`approximate`, `host-limited`).
   */
  report(field: string, requested: unknown, applied: unknown, via: string, note: string, limited?: string) {
    this.overlay.push({ field, value: applied });
    this.entry({
      field,
      requested,
      ...(deepEqual(requested, applied) ? {} : { applied }),
      mechanism: 'script-override',
      via: `script-override:${via}`,
      expected: limited ? 'approximate' : 'reported',
      ...(limited ? { reason: why('host-limited', limited) } : {}),
      note,
      delegatedTo: OVERLAY,
      sources: [`${IDENTITY_STUDY} section 5.4`],
    });
  }
  native(field: string, value: unknown, note?: string): void {
    this.entry({
      field,
      requested: value,
      mechanism: 'browser-default',
      via: 'host',
      expected: 'exact',
      ...(note ? { note } : {}),
    });
  }
  fail(field: string, profile: unknown, host: unknown, reason: string): void {
    this.failures.push({ field, profile, host, reason });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Decisions: workarounds and feature status.

interface FeatureSwitch {
  name?: string;
  expected: 'exact' | 'approximate';
  /** The reason code when `approximate`. */
  code?: ReasonCode;
  detail: string;
}
/** Switch that reproduces a profile-blocklisted GPU feature on a host where the list allows it. */
const FEATURE_SWITCHES: Record<string, FeatureSwitch> = {
  accelerated_webgl: {
    name: 'disable-webgl',
    expected: 'exact',
    detail: 'pages get no WebGL context, as when blocklisted',
  },
  accelerated_webgl2: {
    name: 'disable-webgl2',
    expected: 'exact',
    detail: 'pages get no WebGL 2 context, as when blocklisted',
  },
  accelerated_2d_canvas: {
    name: 'disable-accelerated-2d-canvas',
    expected: 'exact',
    detail: 'software 2D canvas, as when blocklisted',
  },
  gpu_tile_rasterization: {
    name: 'disable-gpu-rasterization',
    expected: 'exact',
    detail: 'CPU rasterisation, as when blocklisted',
  },
  accelerated_video_decode: {
    name: 'disable-accelerated-video-decode',
    expected: 'exact',
    detail: 'software decode, as when blocklisted',
  },
  accelerated_video_encode: {
    name: 'disable-accelerated-video-encode',
    expected: 'exact',
    detail: 'software encode, as when blocklisted',
  },
  skia_graphite: {
    name: 'disable-skia-graphite',
    expected: 'exact',
    detail: 'Skia Ganesh instead of Graphite, as when blocklisted',
  },
  accelerated_gl: {
    name: 'disable-gpu',
    expected: 'approximate',
    code: 'mechanism-limited',
    detail: 'blocklisted GL turns GPU access off; --disable-gpu does the same through a different path',
  },
  accelerated_webgpu: {
    name: 'use-webgpu-adapter',
    expected: 'approximate',
    code: 'mechanism-limited',
    detail: 'a blocklisted WebGPU runs on the software adapter; SwiftShader is selected explicitly',
  },
  webnn: {
    expected: 'approximate',
    code: 'no-mechanism',
    detail: 'no switch sets WebNN to software; WebNN is off by default at 159',
  },
  vulkan: {
    expected: 'approximate',
    code: 'no-mechanism',
    detail: 'no switch; native Vulkan is not the Skia backend of Windows D3D11 sessions',
  },
  webgpu_on_vk_via_gl_interop: { expected: 'approximate', code: 'no-mechanism', detail: 'no switch' },
  direct_rendering_display_compositor: {
    expected: 'approximate',
    code: 'no-mechanism',
    detail: 'no switch (DrDc is a Finch feature)',
  },
};

/** The host side of a cross-vendor plan: which host-GPU stability workarounds may be kept (owner decision 7). */
interface CrossVendor {
  hostVendor: number;
  hostOs: OsName;
  list?: PlanOptions['hostStabilityWorkarounds'];
}

function planDecisions(
  b: PlanBuilder,
  profile: GpuDecisions,
  host: GpuDecisions | undefined,
  options: PlanOptions,
  chromium: string,
  cross: CrossVendor | undefined,
): void {
  const L = chromiumLists(chromium);
  const sources = [`${IDENTITY_STUDY} section 5.1 (d)`, `chromium/src gpu/config @ ${chromium}`];
  if (!profile.settled)
    b.warnings.push(
      `profile decisions are conditional on unknown inputs: ${[
        ...profile.conditional.softwareRenderingList,
        ...profile.conditional.gpuDriverBugList,
      ]
        .map((e) => `#${e.id} (${[...(e.openConditions ?? []), ...(e.openExceptions ?? [])].join('; ')})`)
        .join(', ')}`,
    );

  // Workarounds.
  const hostWorkarounds = host?.workarounds;
  if (hostWorkarounds && sameSet(profile.workarounds, hostWorkarounds)) {
    b.native('gpu.decisions.workarounds', profile.workarounds, "the host's own list evaluation gives the same set");
  } else {
    const fields = ['gpu.decisions.workarounds'];
    b.addSwitch({ name: 'disable-gpu-driver-bug-workarounds', fields, kind: 'switch' });
    const unknownNames: string[] = [];
    for (const w of profile.workaroundTypes) {
      if (!L.workaroundNames.includes(w)) unknownNames.push(w);
      else b.addSwitch({ name: w, fields, kind: 'gpu-workaround' });
    }
    if (profile.disabledExtensions.length)
      b.addSwitch({ name: 'disable-gl-extensions', value: profile.disabledExtensions.join(','), fields });
    const kept = cross ? planHostWorkarounds(b, profile, host, cross, L.workaroundNames) : [];
    const dropped = hostWorkarounds
      ? hostWorkarounds.filter((w) => !profile.workarounds.includes(w) && !kept.includes(w))
      : [];
    if (dropped.length)
      b.warnings.push(`host workarounds dropped by --disable-gpu-driver-bug-workarounds: ${dropped.join(', ')}`);
    const conditional = profile.conditional.workarounds;
    const detail = [
      unknownNames.length ? `not workaround names of Chromium ${chromium}: ${unknownNames.join(', ')}` : '',
      conditional.length ? `conditional on unknown inputs: ${conditional.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    b.entry({
      field: 'gpu.decisions.workarounds',
      requested: profile.workarounds,
      mechanism: 'switch',
      via: 'switch:--disable-gpu-driver-bug-workarounds + per-workaround switches + --disable-gl-extensions',
      expected: detail ? 'approximate' : 'exact',
      ...(detail ? { reason: why(conditional.length ? 'unknown-input' : 'no-mechanism', detail) } : {}),
      sources,
    });
    if (!hostWorkarounds)
      b.unverified.push('host workarounds unknown (no host part or PCI ids): switches applied unconditionally');
  }
  if (profile.disabledWebglExtensions.length)
    b.notes.push(
      `driver-bug list hides WebGL extensions ${profile.disabledWebglExtensions.join(', ')} for the profile GPU; no switch does this, the overlay's extension list carries it`,
    );

  // Feature status.
  const hostBlocked = new Set(
    host
      ? Object.entries(host.featureStatus)
          .filter(([, s]) => s !== 'enabled')
          .map(([f]) => f)
      : [],
  );
  const profileBlocked = Object.entries(profile.featureStatus).filter(([, s]) => s !== 'enabled');
  const conflicts = [...hostBlocked].filter((f) => profile.featureStatus[f] === 'enabled');
  let ignoreHostList = false;
  if (conflicts.length) {
    if (options.allowIgnoreGpuBlocklist) {
      ignoreHostList = true;
      b.addSwitch({ name: 'ignore-gpu-blocklist', fields: conflicts.map((f) => `gpu.decisions.featureStatus.${f}`) });
      b.warnings.push(`--ignore-gpu-blocklist lifts the host's own blocklist (${conflicts.join(', ')})`);
    } else
      for (const f of conflicts)
        b.fail(
          `gpu.decisions.featureStatus.${f}`,
          'enabled',
          host?.featureStatus[f],
          "the host's software rendering list blocks a feature the profile GPU has",
        );
  }
  for (const [f, st] of profileBlocked) {
    const field = `gpu.decisions.featureStatus.${f}`;
    if (st === 'conditional') {
      b.entry({
        field,
        requested: st,
        mechanism: 'host',
        via: 'host',
        expected: 'approximate',
        reason: why('unknown-input', "conditional on unknown inputs; the host's own list evaluation applies"),
        sources,
      });
      continue;
    }
    if (!ignoreHostList && host?.featureStatus[f] === st) {
      b.native(field, st, 'the host list gives the same status');
      continue;
    }
    const fs: FeatureSwitch = FEATURE_SWITCHES[f] ?? {
      expected: 'approximate',
      code: 'no-mechanism',
      detail: 'no switch known',
    };
    const status =
      fs.expected === 'exact'
        ? { expected: 'exact' as const, note: fs.detail }
        : { expected: 'approximate' as const, reason: why(fs.code ?? 'no-mechanism', fs.detail) };
    if (fs.name) {
      b.addSwitch({
        name: fs.name,
        ...(fs.name === 'use-webgpu-adapter' ? { value: 'swiftshader' } : {}),
        fields: [field],
      });
      b.entry({ field, requested: st, mechanism: 'switch', via: `switch:--${fs.name}`, ...status, sources });
    } else b.entry({ field, requested: st, mechanism: 'host', via: 'host', ...status, sources });
  }
}

/**
 * Owner decision 7: on a cross-vendor profile, keep the host vendor's listed stability workarounds and report each
 * one. A listed workaround is kept when the profile's own set does not already have it, Chromium knows the name, and
 * the host's own list evaluation selects it (or the host decisions are unknown). Returns the names kept.
 */
function planHostWorkarounds(
  b: PlanBuilder,
  profile: GpuDecisions,
  host: GpuDecisions | undefined,
  cross: CrossVendor,
  workaroundNames: readonly string[],
): string[] {
  const kept: string[] = [];
  for (const w of hostStabilityWorkarounds(cross.hostVendor, cross.hostOs, cross.list)) {
    if (profile.workarounds.includes(w.id)) continue;
    if (host && !host.workarounds.includes(w.id)) continue;
    if (!workaroundNames.includes(w.id)) {
      b.warnings.push(`host stability workaround ${w.id} is not a workaround name of this Chromium; not applied`);
      continue;
    }
    const field = `gpu.decisions.hostWorkarounds.${w.id}`;
    b.addSwitch({ name: w.id, fields: [field], kind: 'gpu-workaround' });
    b.entry({
      field,
      requested: false,
      applied: true,
      mechanism: 'switch',
      via: `switch:--${w.id}`,
      expected: 'approximate',
      reason: why('host-workaround', w.reason),
      note: `host-GPU stability workaround kept on a cross-vendor profile (owner decision 7); the profile GPU does not apply it${w.reviewed ? '' : '; entry not yet reviewed'}${host ? '' : '; host decisions unknown, applied unconditionally'}`,
      sources: [w.citation, 'packages/graphics/src/host-workarounds.ts'],
      basis: 'none',
    });
    if (!w.reviewed) b.warnings.push(`host stability workaround ${w.id} is applied but not yet reviewed`);
    kept.push(w.id);
  }
  return kept;
}

// ---------------------------------------------------------------------------------------------------------------
// Web-visible values.

function planIdentityStrings(b: PlanBuilder, p: IdentityResult, h: IdentityResult | undefined): void {
  for (const k of ['unmaskedVendor', 'unmaskedRenderer', 'vendor', 'renderer'] as const) {
    const field = `gpu.webgl.${k}`;
    if (h && p[k] === h[k]) b.native(field, p[k]);
    else
      b.report(
        field,
        p[k],
        p[k],
        'WebGLRenderingContext.getParameter',
        h ? 'no stock-browser mechanism changes the WebGL identity strings at their source' : 'host identity unknown',
      );
  }
}

/** Host parameter values after the ANGLE feature switches (skipVSConstantRegisterZero, measured on Edge 159). */
function angleAdjustedHost(api: 'webgl' | 'webgl2', h: WebglBackendCaps, diff: AngleFeatureDiff | undefined) {
  const out: Record<string, { value: unknown; via: string }> = {};
  if (!diff) return out;
  const delta = diff.disable.includes('skipVSConstantRegisterZero')
    ? 1
    : diff.enable.includes('skipVSConstantRegisterZero')
      ? -1
      : 0;
  if (!delta) return out;
  const via = `switch:--${delta > 0 ? 'disable' : 'enable'}-angle-features=skipVSConstantRegisterZero`;
  const v = h.MAX_VERTEX_UNIFORM_VECTORS;
  if (typeof v === 'number') {
    out.MAX_VERTEX_UNIFORM_VECTORS = { value: v + delta, via };
    if (api === 'webgl2') {
      const c = h.MAX_VERTEX_UNIFORM_COMPONENTS;
      if (typeof c === 'number' && c === v * 4) out.MAX_VERTEX_UNIFORM_COMPONENTS = { value: c + 4 * delta, via };
      const cc = h.MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS;
      if (typeof cc === 'number' && typeof c === 'number' && c === v * 4)
        out.MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS = { value: cc + 4 * delta, via };
    }
  }
  return out;
}

const NON_PARAM_KEYS = new Set(['extensions', 'precision', 'contextAttributes', 'version', 'renderbufferSampleCounts']);

function planWebglCaps(
  b: PlanBuilder,
  api: 'webgl' | 'webgl2',
  p: WebglBackendCaps | undefined,
  h: WebglBackendCaps | undefined,
  hostKnown: boolean,
  diff: AngleFeatureDiff | undefined,
): void {
  const base = `gpu.${api}`;
  if (!p) {
    b.entry({
      field: base,
      requested: undefined,
      mechanism: 'none',
      via: 'none',
      expected: 'unsupported',
      reason: why('unknown-input', 'the profile part has no capabilities for this backend'),
      dataStatus: 'not-in-data',
    });
    return;
  }
  const getter = 'WebGLRenderingContext.getParameter';
  const unknownReason =
    "host capabilities unknown at planning; the GPU values script clamps to the browser's own value at run time";
  if (!h && hostKnown) {
    b.fail(base, 'available', undefined, `the host part has no ${api} capabilities for this backend`);
  }
  const adjusted = h ? angleAdjustedHost(api, h, diff) : {};
  for (const [name, pv] of Object.entries(p)) {
    if (NON_PARAM_KEYS.has(name) || !/^[A-Z]/.test(name)) continue;
    const field = `${base}.params.${name}`;
    if (!h) {
      b.report(
        field,
        pv,
        pv,
        getter,
        webglParamRule(name) === 'value'
          ? 'host capabilities unknown at planning; an execution property, left as the browser reports it (ADR 0008 section 2)'
          : unknownReason,
      );
      continue;
    }
    const adj = adjusted[name];
    const hv = adj ? adj.value : h[name];
    const rule = webglParamRule(name);
    const c = compareParam(rule, pv, hv);
    if (c === 0) {
      if (adj)
        b.entry({
          field,
          requested: pv,
          mechanism: 'switch',
          via: adj.via,
          expected: 'exact',
          note: 'ANGLE feature switch changes the cap natively',
          sources: [`${IDENTITY_STUDY} section 5.1 (e)`],
        });
      else b.native(field, pv);
    } else if (rule === 'value' && hv !== undefined) {
      // Execution properties are not overridden (ADR 0008 section 2): the backend's value stays.
      b.entry({
        field,
        requested: pv,
        applied: hv,
        mechanism: 'host',
        via: 'host',
        expected: 'approximate',
        reason: why('host-limited', "execution property: the backend's value stays (ADR 0008 section 2)"),
      });
    } else if (c < 0) {
      b.report(
        field,
        pv,
        pv,
        getter,
        'lowered below the host; reported only (the GPU values script does not enforce WebGL size limits)',
      );
    } else {
      b.fail(field, pv, hv, hv === undefined ? 'the host does not report this parameter' : 'exceeds the host');
      b.report(field, pv, hv ?? null, getter, 'reported at the host value (clamp-only rule)', 'exceeds the host');
    }
  }
  // Extensions.
  if (p.extensions) {
    const field = `${base}.extensions`;
    if (!h?.extensions)
      b.report(field, p.extensions, p.extensions, `${getter.split('.')[0]}.getSupportedExtensions`, unknownReason);
    else {
      const s = clampSet(p.extensions, h.extensions);
      for (const x of s.removed) b.fail(`${field}.${x}`, true, false, 'extension missing on the host');
      if (!s.removed.length && !s.hidden.length) b.native(field, p.extensions);
      else
        b.report(
          field,
          p.extensions,
          s.values,
          'WebGLRenderingContext.getSupportedExtensions/getExtension',
          s.hidden.length ? `hides ${s.hidden.join(', ')}` : 'clamped to what the host offers',
          s.removed.length ? `${s.removed.join(', ')} cannot be offered` : undefined,
        );
    }
  }
  // Precision formats.
  if (p.precision) {
    const field = `${base}.precision`;
    const hp = h?.precision;
    if (!hp) b.report(field, p.precision, p.precision, 'WebGLRenderingContext.getShaderPrecisionFormat', unknownReason);
    else {
      const applied: Record<string, number[]> = {};
      let lower = false;
      let higher = false;
      for (const [k, pv] of Object.entries(p.precision)) {
        const hv = hp[k];
        if (!hv) {
          higher = true;
          b.fail(`${field}.${k}`, pv, undefined, 'precision format missing on the host');
          continue;
        }
        applied[k] = pv.map((x, i) => Math.min(x, hv[i] ?? x));
        if (pv.some((x, i) => x > (hv[i] ?? x))) {
          higher = true;
          b.fail(`${field}.${k}`, pv, hv, 'exceeds the host precision');
        }
        if (pv.some((x, i) => x < (hv[i] ?? x))) lower = true;
      }
      if (!lower && !higher) b.native(field, p.precision);
      else
        b.report(
          field,
          p.precision,
          applied,
          'WebGLRenderingContext.getShaderPrecisionFormat',
          'reported only: shaders still compute at the host precision',
          higher ? 'the profile precision exceeds the host' : undefined,
        );
    }
  }
  // Renderbuffer sample counts (WebGL 2).
  if (p.renderbufferSampleCounts) {
    const field = `${base}.renderbufferSampleCounts`;
    const hs = h?.renderbufferSampleCounts;
    if (!hs)
      b.report(
        field,
        p.renderbufferSampleCounts,
        p.renderbufferSampleCounts,
        'WebGL2RenderingContext.getInternalformatParameter',
        unknownReason,
      );
    else if (deepEqual(p.renderbufferSampleCounts, hs)) b.native(field, p.renderbufferSampleCounts);
    else {
      const applied: Record<string, number[]> = {};
      for (const [fmt, counts] of Object.entries(p.renderbufferSampleCounts)) {
        const hc = hs[fmt] ?? [];
        const missing = counts.filter((c) => !hc.includes(c));
        if (missing.length) b.fail(`${field}.${fmt}`, counts, hc, 'sample counts missing on the host');
        applied[fmt] = counts.filter((c) => hc.includes(c));
      }
      b.report(
        field,
        p.renderbufferSampleCounts,
        applied,
        'WebGL2RenderingContext.getInternalformatParameter',
        'reported only; renderbufferStorageMultisample is not limited by the GPU values script',
      );
    }
  }
  for (const k of ['contextAttributes', 'version'] as const) {
    if (p[k] === undefined) continue;
    const field = `${base}.${k}`;
    if (h && deepEqual(p[k], h[k])) b.native(field, p[k]);
    else
      b.report(
        field,
        p[k],
        p[k],
        `WebGLRenderingContext.${k === 'version' ? 'getParameter' : 'getContextAttributes'}`,
        h ? 'differs from the host' : unknownReason,
      );
  }
}

function planWebGpu(
  b: PlanBuilder,
  p: WebGpuCaps | undefined,
  h: WebGpuCaps | undefined,
  hostKnown: boolean,
  pIds: { vendor: number; device: number },
  hIds: { vendor: number; device: number } | undefined,
): void {
  const base = 'gpu.webgpu';
  const pInfo: GpuAdapterInfoValues = p?.adapterInfo ?? chromiumWebGpuAdapterInfo(pIds.vendor, pIds.device);
  const hInfo: GpuAdapterInfoValues | undefined =
    h?.adapterInfo ?? (hIds ? chromiumWebGpuAdapterInfo(hIds.vendor, hIds.device) : undefined);
  for (const k of ['vendor', 'architecture', 'device', 'description'] as const) {
    const pv = pInfo[k] ?? '';
    const field = `${base}.adapterInfo.${k}`;
    if (hInfo && pv === (hInfo[k] ?? '')) b.native(field, pv);
    else
      b.report(
        field,
        pv,
        pv,
        'GPUAdapter.info',
        hInfo ? 'no stock-browser mechanism changes the Dawn adapter info' : 'host identity unknown',
      );
  }
  for (const k of ['subgroupMinSize', 'subgroupMaxSize', 'isFallbackAdapter'] as const) {
    const pv = p?.adapterInfo?.[k];
    if (pv === undefined) continue;
    const hv = h?.adapterInfo?.[k];
    const field = `${base}.adapterInfo.${k}`;
    if (hv === pv) b.native(field, pv);
    else
      b.entry({
        field,
        requested: pv,
        ...(hv !== undefined ? { applied: hv } : {}),
        mechanism: 'host',
        via: 'host',
        expected: 'approximate',
        reason:
          hv === undefined
            ? why('unknown-input', 'host value unknown')
            : why('host-limited', 'follows the host device (shaders run with the host values); not reported'),
      });
  }
  if (!p) return;
  if (!h && hostKnown) b.fail(base, 'available', undefined, 'the host part has no WebGPU capabilities');
  const unknownReason =
    "host capabilities unknown at planning; the GPU values script clamps to the browser's own value at run time";
  if (p.limits) {
    const field = `${base}.limits`;
    const notTier = classifyLimitTiers(p.limits).filter((g) => !g.exact && !g.missing.length);
    if (notTier.length)
      b.warnings.push(
        `profile WebGPU limits are not Dawn tier values in groups ${notTier.map((g) => g.group).join(', ')}`,
      );
    if (!h?.limits) b.report(field, p.limits, p.limits, 'GPUAdapter.limits / GPUDevice.limits', unknownReason);
    else {
      const c = clampWebGpuLimits(p.limits, h.limits);
      for (const l of c.lowered) b.fail(`${field}.${l.name}`, l.profile, l.host, 'exceeds the host');
      for (const n of c.missingOnHost)
        b.fail(`${field}.${n}`, p.limits[n], undefined, 'the host does not report this limit');
      if (deepEqual(c.limits, h.limits) && !c.lowered.length) b.native(field, p.limits);
      else
        b.report(
          field,
          p.limits,
          c.limits,
          'GPUAdapter.limits / GPUDevice.limits',
          'lowered below the host where the profile is lower; requestDevice rejects requiredLimits above the reported limits',
          c.lowered.length ? `${c.lowered.map((l) => l.name).join(', ')} lowered to the host` : undefined,
        );
    }
  }
  for (const k of ['features', 'wgslLanguageFeatures'] as const) {
    const pv = p[k];
    if (!pv) continue;
    const field = `${base}.${k}`;
    const via = k === 'features' ? 'GPUAdapter.features' : 'navigator.gpu.wgslLanguageFeatures';
    const hv = h?.[k];
    if (!hv) {
      b.report(field, pv, pv, via, unknownReason);
      continue;
    }
    const s = clampSet(pv, hv);
    for (const x of s.removed) b.fail(`${field}.${x}`, true, false, 'missing on the host');
    if (!s.removed.length && !s.hidden.length) b.native(field, pv);
    else
      b.report(
        field,
        pv,
        s.values,
        via,
        s.hidden.length ? `hides ${s.hidden.join(', ')}` : 'clamped to what the host offers',
        s.removed.length ? `${s.removed.join(', ')} cannot be offered` : undefined,
      );
  }
  if (p.preferredCanvasFormat !== undefined) {
    const field = `${base}.preferredCanvasFormat`;
    if (h?.preferredCanvasFormat === p.preferredCanvasFormat) b.native(field, p.preferredCanvasFormat);
    else
      b.report(
        field,
        p.preferredCanvasFormat,
        p.preferredCanvasFormat,
        'navigator.gpu.getPreferredCanvasFormat',
        'differs from the host',
      );
  }
}

function planPhysical(b: PlanBuilder, sameDevice: boolean, pVideo: unknown, hVideo: unknown, browser?: string): void {
  const reason = why('host-limited', 'comes from the real GPU and driver; only matching hardware reproduces it');
  const physical: [string, string][] = [
    ['gpu.render.pixels', 'WebGL, GPU-rasterised Canvas 2D and composited output'],
    ['gpu.render.timing', 'frame times, shader compile times, timestamp queries'],
    ['gpu.render.precision', 'arithmetic precision and driver behaviour'],
    ['gpu.video.hardwareDecode', 'hardware decode and encode paths'],
  ];
  for (const [field, what] of physical)
    b.entry({
      field,
      requested: what,
      mechanism: 'host',
      via: 'host',
      expected: sameDevice ? 'exact' : 'approximate',
      ...(sameDevice ? {} : { reason }),
      sources: [`${IDENTITY_STUDY} section 7`],
    });
  b.entry({
    field: 'gpu.gpuInfo',
    requested: 'profile GPU in chrome://gpu and SystemInfo.getInfo',
    mechanism: 'host',
    via: 'host',
    expected: sameDevice ? 'exact' : 'approximate',
    ...(sameDevice
      ? {}
      : {
          reason: why('host-limited', 'GPUInfo shows the host GPU on stock browsers (the oracle switches are CI-only)'),
        }),
  });
  if (pVideo !== undefined) planVideo(b, sameDevice, pVideo, hVideo, browser);
}

const MEDIA_GETTERS: Record<MediaApi, string> = {
  decodingInfo: 'MediaCapabilities.decodingInfo',
  encodingInfo: 'MediaCapabilities.encodingInfo',
  videoDecoderConfig: 'VideoDecoder.isConfigSupported',
  videoEncoderConfig: 'VideoEncoder.isConfigSupported',
};

/**
 * Video capability answers (GPU dataset layer E, plans/06 Part K): one entry per page-visible API, answered by the
 * GPU values script for the configurations the part lists (media.ts) and lowered to what the browser itself answers
 * (lower-only, ADR 0008). With a host part the lowering is known at plan time: those answers are `host-limited`.
 */
function planVideo(b: PlanBuilder, sameDevice: boolean, pVideo: unknown, hVideo: unknown, browser?: string): void {
  if (!pVideo || typeof pVideo !== 'object') return;
  const pv = pVideo as Record<string, unknown>;
  const hv = hVideo && typeof hVideo === 'object' ? (hVideo as Record<string, unknown>) : undefined;
  for (const name of Object.keys(pv).sort()) {
    const field = `gpu.video.${name}`;
    const p = videoAnswersFor(pv[name], browser);
    const h = hv ? videoAnswersFor(hv[name], browser) : undefined;
    if (p === undefined) {
      b.entry({
        field,
        requested: pv[name],
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: why('unknown-input', `the part has no ${name} answers for ${browser ?? 'this browser'}`),
      });
      continue;
    }
    const api = (MEDIA_APIS as readonly string[]).includes(name) ? (name as MediaApi) : undefined;
    if (api === undefined) {
      // Not page-visible (SystemInfo.getInfo's video decode list): the host's video engine shows.
      b.entry({
        field,
        requested: p,
        mechanism: 'host',
        via: 'host',
        expected: sameDevice ? 'exact' : 'approximate',
        ...(sameDevice
          ? {}
          : {
              reason: why(
                'host-limited',
                'not visible to pages; GPUInfo shows the host video engine on stock browsers',
              ),
            }),
      });
      continue;
    }
    if (h !== undefined && deepEqual(p, h)) {
      b.native(mediaField(api), p);
      continue;
    }
    // Lowered answers the host part already shows (the browser can only lower; it never claims more than it has).
    let applied = p;
    let lowered: string[] = [];
    if (h && typeof h === 'object' && p && typeof p === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
        const hk = (h as Record<string, unknown>)[k];
        out[k] = isMediaAnswer(api, v) && isMediaAnswer(api, hk) ? lowerMediaAnswer(v, hk) : v;
      }
      lowered = mediaLoweredKeys(p, out);
      if (lowered.length) applied = out;
    }
    b.report(
      mediaField(api),
      p,
      applied,
      MEDIA_GETTERS[api],
      'answered from the GPU part for the configurations it lists (other configurations get the browser answer); actual decode and encode run on the host',
      lowered.length ? `the host browser does not back ${lowered.join(', ')}` : undefined,
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Tiers.

function sameHardware(profile: GpuSubject, host: GpuSubject): boolean {
  const p = pciOf(profile);
  const h = pciOf(host);
  const pd = driverOf(profile)?.version;
  const hd = driverOf(host)?.version;
  return p.vendor === h.vendor && p.device === h.device && !!pd && pd === hd;
}

function hostIdentity(host: GpuSubject, family: BrowserFamily, backend: AngleBackend): IdentityResult | undefined {
  try {
    if (host.part) {
      return identityForPart(host.part, {
        family,
        backend,
        ...(host.adapterDescription ? { deviceName: host.adapterDescription } : {}),
        ...(host.d3d11FeatureLevel ? { d3dFeatureLevel: host.d3d11FeatureLevel } : {}),
        ...(host.vulkan ? { vulkan: host.vulkan } : {}),
      });
    }
    if (!host.adapterDescription) return undefined;
    const ids = pciOf(host);
    return chromiumIdentity({
      backend,
      vendorId: ids.vendor,
      deviceId: ids.device,
      deviceName: host.adapterDescription,
      ...(host.d3d11FeatureLevel ? { d3dFeatureLevel: host.d3d11FeatureLevel } : {}),
    });
  } catch {
    return undefined;
  }
}

/**
 * Plans the stock-browser `identity` tier for a profile GPU on a host GPU: launch switches, the values only the
 * overlay can report (clamped to the host), per-field fidelity, and the host-superset check.
 */
export function planIdentityTier(profile: GpuSubject, host: GpuSubject, options: PlanOptions = {}): GpuMechanismPlan {
  if (!profile.part) throw new Error('planIdentityTier: the profile GPU needs its part');
  const family = options.family ?? 'chromium';
  const chromium = options.chromium ?? chromiumLists().tag;
  const b = new PlanBuilder();
  const backend = profile.backend;
  const pIds = pciOf(profile);
  const hIds = profile.part && (host.part || host.pci) ? pciOf(host) : undefined;
  const hostKnown = !!host.part;
  if (!hostKnown) b.unverified.push('host capabilities unknown (no host part): WebGL / WebGPU superset not checked');

  // Backend.
  if (!BACKEND_OS[backend].includes(host.os.name))
    b.fail('gpu.backend', backend, host.os.name, `ANGLE ${backend} does not run on a ${host.os.name} host`);

  let decisions: GpuMechanismPlan['decisions'];
  let angleFeatures: AngleFeatureDiff | undefined;
  let angleBackendFeatures: AngleBackendFeatureDiff | undefined;
  let oracle: GpuMechanismPlan['oracle'];
  if (family === 'chromium') {
    b.addSwitch({ name: 'use-angle', value: useAngleValue(backend), fields: ['gpu.backend'] });
    b.entry({
      field: 'gpu.backend',
      requested: backend,
      mechanism: 'switch',
      via: `switch:--use-angle=${useAngleValue(backend)}`,
      expected: 'exact',
    });
    const pDec = decisionsFor(profile, chromium);
    let hDec: GpuDecisions | undefined;
    try {
      hDec = hIds
        ? decisionsFor(
            { ...host, backend: BACKEND_OS[backend].includes(host.os.name) ? backend : host.backend },
            chromium,
          )
        : undefined;
    } catch (e) {
      b.unverified.push(`host decisions not computed: ${(e as Error).message}`);
    }
    decisions = { profile: pDec, ...(hDec ? { host: hDec } : {}) };
    planDecisions(b, pDec, hDec, options, chromium, crossVendor(pIds, hIds, host, options));
    const pDriver = driverOf(profile)?.version;
    if (pDriver)
      oracle = {
        switches: inProcessOracleSwitches({ vendorId: pIds.vendor, deviceId: pIds.device, driverVersion: pDriver }),
        expectedWorkarounds: pDec.workarounds,
      };

    // ANGLE features.
    if (hIds && isD3D11(backend) && BACKEND_OS[backend].includes(host.os.name)) {
      angleFeatures = angleD3D11FeatureDiff(
        {
          vendorId: pIds.vendor,
          deviceId: pIds.device,
          ...(pDriver ? { driverVersion: pDriver } : {}),
          ...(profile.d3d11FeatureLevel ? { featureLevel: profile.d3d11FeatureLevel } : {}),
        },
        {
          vendorId: hIds.vendor,
          deviceId: hIds.device,
          ...(driverOf(host)?.version ? { driverVersion: driverOf(host)?.version as string } : {}),
          ...(host.d3d11FeatureLevel ? { featureLevel: host.d3d11FeatureLevel } : {}),
        },
      );
      const fields = [...angleFeatures.enable, ...angleFeatures.disable].map((f) => `gpu.angle.features.${f}`);
      if (angleFeatures.enable.length)
        b.addSwitch({ name: 'enable-angle-features', value: angleFeatures.enable.join(','), fields });
      if (angleFeatures.disable.length)
        b.addSwitch({ name: 'disable-angle-features', value: angleFeatures.disable.join(','), fields });
      for (const f of angleFeatures.enable)
        b.entry({
          field: `gpu.angle.features.${f}`,
          requested: true,
          mechanism: 'switch',
          via: 'switch:--enable-angle-features',
          expected: 'exact',
          sources: [`${IDENTITY_STUDY} section 5.1 (e)`],
        });
      for (const f of angleFeatures.disable)
        b.entry({
          field: `gpu.angle.features.${f}`,
          requested: false,
          mechanism: 'switch',
          via: 'switch:--disable-angle-features',
          expected: 'exact',
          sources: [`${IDENTITY_STUDY} section 5.1 (e)`],
        });
      if (angleFeatures.driverVersionUnknown)
        b.warnings.push('ANGLE driver-version conditions evaluated without a driver version');
    } else if (hIds && (backend === 'vulkan' || backend === 'opengl' || backend === 'gles')) {
      const subject = (
        g: GpuSubject,
        ids: { vendor: string | number; device: string | number },
      ): AngleBackendSubject => ({
        vendorId: ids.vendor,
        deviceId: ids.device,
        os: g.os.name,
        ...(g.vulkanDriver?.version ? { driverVersion: g.vulkanDriver.version } : {}),
        ...(g.vulkanDriver?.driverId ? { driverId: g.vulkanDriver.driverId } : {}),
      });
      const set = backend === 'vulkan' ? 'vulkan' : 'gl';
      angleBackendFeatures = angleBackendFeatureDiff(set, subject(profile, pIds), subject(host, hIds));
      const d = angleBackendFeatures;
      const fields = [...d.enable, ...d.disable].map((f) => `gpu.angle.features.${f}`);
      if (d.enable.length) b.addSwitch({ name: 'enable-angle-features', value: d.enable.join(','), fields });
      if (d.disable.length) b.addSwitch({ name: 'disable-angle-features', value: d.disable.join(','), fields });
      for (const [list, on] of [
        [d.enable, true],
        [d.disable, false],
      ] as const)
        for (const f of list)
          b.entry({
            field: `gpu.angle.features.${f}`,
            requested: on,
            mechanism: 'switch',
            via: `switch:--${on ? 'enable' : 'disable'}-angle-features`,
            expected: 'exact',
            sources: [`ANGLE ${set === 'vulkan' ? 'vk_renderer.cpp' : 'renderergl_utils.cpp'} feature conditions`],
          });
      for (const c of d.conditional)
        b.entry({
          field: `gpu.angle.features.${c.name}`,
          requested: `profile GPU's ${c.name}`,
          mechanism: 'host',
          via: 'host',
          expected: 'approximate',
          reason: why('unknown-input', `${c.source} needs ${c.missing.join(', ')}; the host's value applies`),
        });
    } else if (hIds && pIds.vendor !== hIds.vendor) {
      b.entry({
        field: 'gpu.angle.features',
        requested: `profile vendor's ANGLE ${backend} features`,
        mechanism: 'host',
        via: 'host',
        expected: 'approximate',
        reason: why(
          'unknown-input',
          `ANGLE ${backend} feature conditions are not bundled; the host vendor's paths apply`,
        ),
      });
    }

    // Dawn toggles.
    const dt = options.dawnToggles;
    if (dt?.enable?.length)
      b.addSwitch({ name: 'enable-dawn-features', value: dt.enable.join(','), fields: ['gpu.webgpu.toggles'] });
    if (dt?.disable?.length) {
      b.addSwitch({ name: 'disable-dawn-features', value: dt.disable.join(','), fields: ['gpu.webgpu.toggles'] });
      if (dt.disable.includes('tiered_adapter_limits'))
        b.warnings.push('disabling tiered_adapter_limits exposes raw host limits instead of Dawn tier values');
    }
    if (hIds && pIds.vendor !== hIds.vendor)
      b.entry({
        field: 'gpu.webgpu.toggles',
        requested: "profile vendor's Dawn toggles",
        mechanism: dt ? 'switch' : 'host',
        via: dt ? 'switch:--enable/--disable-dawn-features' : 'host',
        expected: 'approximate',
        reason: why(
          'unknown-input',
          "Dawn's per-vendor toggle conditions are not bundled; only the toggles given in options are applied",
        ),
      });
  } else if (family === 'gecko') {
    // Firefox: native identity prefs (webgl.override-unmasked-*), sanitised by Firefox itself.
    const raw = identityForPart(profile.part, {
      family: 'chromium',
      backend,
      ...(profile.adapterDescription ? { deviceName: profile.adapterDescription } : {}),
    });
    b.preferences['webgl.override-unmasked-renderer'] = raw.unmaskedRenderer;
    b.preferences['webgl.override-unmasked-vendor'] = raw.unmaskedVendor;
    b.notes.push("Firefox: decisions follow Firefox's gfxInfo blocklist, which is not modelled");
  }

  // Identity strings.
  const pId = identityForPart(profile.part, {
    family,
    backend,
    ...(profile.adapterDescription ? { deviceName: profile.adapterDescription } : {}),
    ...(profile.d3d11FeatureLevel ? { d3dFeatureLevel: profile.d3d11FeatureLevel } : {}),
    ...(profile.vulkan ? { vulkan: profile.vulkan } : {}),
  });
  if (pId.assumptions.length) b.notes.push(`profile identity: ${pId.assumptions.join('; ')}`);
  if (family === 'gecko') {
    for (const k of ['unmaskedVendor', 'unmaskedRenderer'] as const)
      b.entry({
        field: `gpu.webgl.${k}`,
        requested: pId[k],
        mechanism: 'preference',
        via: `preference:webgl.override-${k === 'unmaskedVendor' ? 'unmasked-vendor' : 'unmasked-renderer'}`,
        expected: 'exact',
        sources: [`${IDENTITY_STUDY} section 8`],
      });
  } else planIdentityStrings(b, pId, hostIdentity(host, family, backend));

  // Capabilities.
  const pKey = partBackendKey(backend) as GpuBackendName | undefined;
  const hKey = partBackendKey(BACKEND_OS[backend].includes(host.os.name) ? backend : host.backend) as
    | GpuBackendName
    | undefined;
  const capsOf = (part: GpuPart | undefined, api: 'webgl' | 'webgl2', key: GpuBackendName | undefined) =>
    part && key ? part.data[api]?.[key] : undefined;
  planWebglCaps(
    b,
    'webgl',
    capsOf(profile.part, 'webgl', pKey),
    capsOf(host.part, 'webgl', hKey),
    hostKnown,
    angleFeatures,
  );
  planWebglCaps(
    b,
    'webgl2',
    capsOf(profile.part, 'webgl2', pKey),
    capsOf(host.part, 'webgl2', hKey),
    hostKnown,
    angleFeatures,
  );
  const fam = family === 'gecko' ? 'gecko' : 'chromium';
  planWebGpu(b, profile.part.data.webgpu?.[fam], host.part?.data.webgpu?.[fam], hostKnown, pIds, hIds);
  planPhysical(
    b,
    !!hIds && sameHardware(profile, host),
    profile.part.data.video,
    host.part?.data.video,
    options.browserName,
  );

  annotateBasis(b.entries, profile.part, pKey, fam, family);
  return finish(b, 'identity', { decisions, angleFeatures, angleBackendFeatures, oracle, verified: hostKnown });
}

// ---------------------------------------------------------------------------------------------------------------
// Basis (ADR 0010 section 5): the provenance label of the part value behind each entry.

const LABEL_ORDER = ['inferred', 'public', 'measured'] as const;

/**
 * The provenance label that applies at a part path: its own entry or its nearest ancestor's; for a subtree without
 * one (`data.webgpu.chromium.limits`), the weakest label below it. Undefined when the part labels nothing there.
 */
export function partBasisAt(part: GpuPart, path: string): Basis | undefined {
  const prov = part.provenance ?? {};
  for (let p = path; p; p = p.includes('.') ? p.slice(0, p.lastIndexOf('.')) : '') {
    const e = prov[p];
    if (e) return e.provenance;
  }
  const below = new Set(
    Object.entries(prov)
      .filter(([k]) => k.startsWith(`${path}.`))
      .map(([, e]) => e.provenance),
  );
  return LABEL_ORDER.find((l) => below.has(l));
}

/** Part paths behind a GPU report field, most specific first; the PCI ids back values derived from them. */
function partPathsOf(
  field: string,
  key: string | undefined,
  fam: 'chromium' | 'gecko',
  identityFamily: string,
): string[] {
  const seg = field.split('.');
  const [, area, sub, ...rest] = seg;
  const k = key ?? 'd3d11';
  switch (area) {
    case 'webgl':
    case 'webgl2': {
      if (!sub) return [`data.${area}.${k}`];
      if (['unmaskedVendor', 'unmaskedRenderer', 'vendor', 'renderer'].includes(sub))
        return [`data.identity.webgl.${identityFamily}.${k}.${sub}`];
      if (sub === 'params') return [`data.${area}.${k}.${rest.join('.')}`];
      return [`data.${area}.${k}.${[sub, ...rest].join('.')}`];
    }
    case 'webgpu':
      if (sub === 'toggles') return [];
      return [['data.webgpu', fam, sub, ...rest].filter(Boolean).join('.')];
    case 'decisions':
      if (sub === 'hostWorkarounds') return [];
      if (sub === 'workarounds') return [`data.decisions.${k}.driverBugWorkarounds`, 'data.pci'];
      if (sub === 'featureStatus') return [`data.decisions.${k}.featureStatus`, 'data.pci'];
      return [`data.decisions.${k}`, 'data.pci'];
    case 'angle':
      return ['data.pci'];
    case 'video':
      return sub === undefined ? [] : [['data.video', sub, ...rest].join('.')];
    default:
      return [];
  }
}

function valueAt(part: GpuPart, path: string): unknown {
  let cur: unknown = part;
  for (const k of path.split('.')) {
    if (typeof cur !== 'object' || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

/** Sets `basis` on entries whose value comes from the profile's GPU part (entries that already have one keep it). */
function annotateBasis(
  entries: PlanEntry[],
  part: GpuPart,
  key: string | undefined,
  fam: 'chromium' | 'gecko',
  identityFamily: string,
): void {
  for (const e of entries) {
    if (e.basis !== undefined) continue;
    for (const p of partPathsOf(e.field, key, fam, identityFamily)) {
      if (valueAt(part, p) === undefined) continue; // provenance without data (a part edited in place)
      const basis = partBasisAt(part, p);
      if (basis) {
        e.basis = basis;
        break;
      }
    }
  }
}

/** The cross-vendor context when the host GPU's vendor differs from the profile GPU's (owner decision 7). */
function crossVendor(
  pIds: { vendor: number },
  hIds: { vendor: number } | undefined,
  host: GpuSubject,
  options: PlanOptions,
): CrossVendor | undefined {
  if (!hIds || hIds.vendor === pIds.vendor) return undefined;
  return {
    hostVendor: hIds.vendor,
    hostOs: host.os.name,
    ...(options.hostStabilityWorkarounds ? { list: options.hostStabilityWorkarounds } : {}),
  };
}

function finish(
  b: PlanBuilder,
  tier: GpuTier,
  extra: {
    decisions?: GpuMechanismPlan['decisions'] | undefined;
    angleFeatures?: AngleFeatureDiff | undefined;
    angleBackendFeatures?: AngleBackendFeatureDiff | undefined;
    oracle?: GpuMechanismPlan['oracle'] | undefined;
    verified: boolean;
  },
): GpuMechanismPlan {
  return {
    tier,
    switches: b.switches,
    entries: b.entries,
    scriptOverlay: b.overlay,
    preferences: b.preferences,
    notes: b.notes,
    warnings: b.warnings,
    args: renderArgs(b.switches),
    hostSuperset: { ok: !b.failures.length, verified: extra.verified, failures: b.failures, unverified: b.unverified },
    ...(extra.decisions ? { decisions: extra.decisions } : {}),
    ...(extra.angleFeatures ? { angleFeatures: extra.angleFeatures } : {}),
    ...(extra.angleBackendFeatures ? { angleBackendFeatures: extra.angleBackendFeatures } : {}),
    ...(extra.oracle ? { oracle: extra.oracle } : {}),
  };
}

/** Host-superset check alone: can the host back every capability the profile GPU reports? */
export function checkHostSuperset(profile: GpuSubject, host: GpuSubject, options: PlanOptions = {}): SupersetResult {
  return planIdentityTier(profile, host, options).hostSuperset;
}

/** `hardware` tier: the host has the profile's GPU and driver; only the ANGLE backend is selected. */
export function planHardwareTier(profile: GpuSubject, host: GpuSubject): GpuMechanismPlan {
  const b = new PlanBuilder();
  if (!sameHardware(profile, host))
    b.fail('gpu.device', pciOf(profile), pciOf(host), 'the host GPU or driver differs from the profile');
  b.addSwitch({ name: 'use-angle', value: useAngleValue(profile.backend), fields: ['gpu.backend'] });
  for (const field of [
    'gpu.backend',
    'gpu.webgl',
    'gpu.webgl2',
    'gpu.webgpu',
    'gpu.decisions',
    'gpu.render.pixels',
    'gpu.render.timing',
    'gpu.video',
  ])
    b.entry({
      field,
      requested: field === 'gpu.backend' ? profile.backend : 'profile GPU',
      mechanism: field === 'gpu.backend' ? 'switch' : 'host',
      via: field === 'gpu.backend' ? `switch:--use-angle=${useAngleValue(profile.backend)}` : 'host',
      expected: 'exact',
    });
  if (profile.part)
    annotateBasis(
      b.entries,
      profile.part,
      partBackendKey(profile.backend) as GpuBackendName | undefined,
      'chromium',
      'chromium',
    );
  return finish(b, 'hardware', { verified: true });
}

// ---------------------------------------------------------------------------------------------------------------
// Native tier payload (research/gpu-dataset/chromium-patches, patch 0001).

export interface NativeTierProfile {
  devicelabProfile: 1;
  gpu: { record: string; backends: { webgl: string; webgpu: string }; fields: Record<string, unknown> };
}

/** Confidence of a part path: its own provenance entry or its nearest ancestor's (plans/03). */
function confidenceOf(part: GpuPart, path: string): number | undefined {
  const prov = part.provenance ?? {};
  for (let p = path; p.includes('.'); p = p.slice(0, p.lastIndexOf('.'))) {
    const e = prov[p];
    if (e) return e.confidence.score;
  }
  return undefined;
}

/**
 * The `gpu` slice of profile.devicelab.json the devicelab Chromium build reads (same keys as make-profile.mjs, built
 * from a part instead of a record). Fields below `minConfidence` are left out so the host's value stays.
 */
export function buildNativeTierProfile(
  part: GpuPart,
  opts: { webglBackend?: GpuBackendName; webgpuBackend?: string; driverVersion?: string; minConfidence?: number } = {},
): NativeTierProfile {
  const wb = opts.webglBackend ?? 'd3d11';
  const min = opts.minConfidence ?? 0;
  const fields: Record<string, unknown> = {};
  const put = (key: string, partPath: string, value: unknown) => {
    if (value === undefined) return;
    if ((confidenceOf(part, partPath) ?? 1) < min) return;
    fields[key] = value;
  };
  const d = part.data;
  put('identity.pci', 'data.pci', d.pci);
  const driver = opts.driverVersion ?? driverFromPartContext(part);
  if (driver) fields['identity.driverVersion'] = driver;
  const id = d.identity?.webgl?.chromium?.[wb];
  put('identity.webgl.unmaskedVendor', `data.identity.webgl.chromium.${wb}.unmaskedVendor`, id?.unmaskedVendor);
  put('identity.webgl.unmaskedRenderer', `data.identity.webgl.chromium.${wb}.unmaskedRenderer`, id?.unmaskedRenderer);
  put(
    'decisions.nonWebglRendererString',
    `data.decisions.${wb}.nonWebglRendererString`,
    d.decisions?.[wb]?.nonWebglRendererString,
  );
  for (const [api, key] of [
    ['webgl', 'webgl1'],
    ['webgl2', 'webgl2'],
  ] as const) {
    const caps = d[api]?.[wb];
    if (!caps) continue;
    put(`${key}.extensions`, `data.${api}.${wb}.extensions`, caps.extensions);
    for (const [name, v] of Object.entries(caps)) {
      if (!/^[A-Z]/.test(name)) continue;
      if (api === 'webgl' && d.webgl2?.[wb]?.[name] !== undefined) continue;
      put(`${key}.params.${name}`, `data.${api}.${wb}.${name}`, v);
    }
    if (api === 'webgl2') {
      put('webgl2.precision', `data.webgl2.${wb}.precision`, caps.precision);
      put(
        'webgl2.renderbufferSampleCounts',
        `data.webgl2.${wb}.renderbufferSampleCounts`,
        caps.renderbufferSampleCounts,
      );
    }
  }
  const g = d.webgpu?.chromium;
  if (g?.adapterInfo)
    for (const k of ['vendor', 'architecture', 'device', 'description'] as const)
      put(`webgpu.adapterInfo.${k}`, `data.webgpu.chromium.adapterInfo.${k}`, g.adapterInfo[k]);
  if (g?.limits)
    for (const [k, v] of Object.entries(g.limits)) put(`webgpu.limits.${k}`, `data.webgpu.chromium.limits.${k}`, v);
  put('webgpu.features', 'data.webgpu.chromium.features', g?.features);
  return {
    devicelabProfile: 1,
    gpu: {
      record: part.id,
      backends: { webgl: wb, webgpu: opts.webgpuBackend ?? (wb === 'd3d11' ? 'd3d12' : wb) },
      fields,
    },
  };
}

/**
 * Switch names the patched Chromium build reads (research/gpu-dataset/chromium-patches, patches 0001 and 0002). The
 * project was renamed from envbuild to devicelab after that build; the browser-side names keep the old prefix so the
 * existing build works without a rebuild. Rename them together with the patches at the next real rebuild.
 */
export const CHROMIUM_PROFILE_SWITCH = 'envbuild-profile';
export const CHROMIUM_GPU_PROFILE_SWITCH = 'envbuild-gpu-profile';

/** --envbuild-gpu-profile value: base64 of the compact JSON the GPU process parses (patch 0001). */
export function nativeTierSwitch(profile: NativeTierProfile): SwitchSpec {
  const payload = JSON.stringify({ backends: profile.gpu.backends, fields: profile.gpu.fields });
  return {
    name: CHROMIUM_GPU_PROFILE_SWITCH,
    value: Buffer.from(payload).toString('base64'),
    fields: Object.keys(profile.gpu.fields).map((k) => `gpu.${k}`),
  };
}

/**
 * Feature statuses that Chromium reports straight from a base::Feature (content/browser/gpu/compositor_util.cc), with
 * no GPU list or GPU process involved: `--enable-features` / `--disable-features` turn the feature itself on or off, so
 * the reported status is what the browser then does. `trees_in_viz` reads `features::kTreesInViz` (cc/base/features.cc,
 * disabled by default at 159); a development build such as devicelab's applies fieldtrial_testing_config.json, which
 * enables it on Windows, while the profile's browser reported it off.
 */
const FEATURE_FLAG_STATUS: Record<string, { feature: string; on: string; off: string }> = {
  trees_in_viz: { feature: 'TreesInViz', on: 'enabled_on', off: 'disabled_off' },
};

/** Native tier: the profile's feature statuses that a base::Feature switch sets (FEATURE_FLAG_STATUS). */
function planNativeFeatureFlags(
  b: PlanBuilder,
  featureStatus: Record<string, string> | undefined,
  options: PlanOptions,
): void {
  if (!featureStatus) return;
  const sources = [
    `chromium/src content/browser/gpu/compositor_util.cc @ ${options.chromium ?? chromiumLists().tag}`,
    `chromium/src cc/base/features.cc @ ${options.chromium ?? chromiumLists().tag}`,
  ];
  for (const [name, flag] of Object.entries(FEATURE_FLAG_STATUS)) {
    const st = featureStatus[name];
    if (st === undefined) continue;
    const field = `gpu.decisions.featureStatus.${name}`;
    const sw = st === flag.on ? 'enable-features' : st === flag.off ? 'disable-features' : undefined;
    if (!sw) {
      b.entry({
        field,
        requested: st,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: why('no-mechanism', `the ${flag.feature} feature gives only ${flag.on} or ${flag.off}`),
        sources,
      });
      continue;
    }
    b.addSwitch({ name: sw, value: flag.feature, fields: [field] });
    b.entry({
      field,
      requested: st,
      mechanism: 'switch',
      via: `switch:--${sw}=${flag.feature}`,
      expected: 'exact',
      note: `the ${flag.feature} feature is turned ${sw === 'enable-features' ? 'on' : 'off'} in the browser itself (a command-line feature override takes precedence over field trial configurations); the reported status follows from it`,
      sources,
    });
  }
}

export function planNativeTier(profile: GpuSubject, host: GpuSubject, options: PlanOptions = {}): GpuMechanismPlan {
  if (!profile.part) throw new Error('planNativeTier: the profile GPU needs its part');
  const b = new PlanBuilder();
  const pkey = (partBackendKey(profile.backend) ?? 'd3d11') as GpuBackendName;
  const driver = driverOf(profile)?.version;
  const native = buildNativeTierProfile(profile.part, {
    webglBackend: pkey,
    ...(driver ? { driverVersion: driver } : {}),
  });
  b.addSwitch({ name: 'use-angle', value: useAngleValue(profile.backend), fields: ['gpu.backend'] });
  b.addSwitch(nativeTierSwitch(native));
  const via = `switch:--${CHROMIUM_GPU_PROFILE_SWITCH}`;
  const sources = [
    'research/gpu-dataset/chromium-patches/README.md',
    'docs/adr/0015-devicelab-chromium-build-and-profile-config-format.md',
  ];
  // The superset rule still applies: the hooks lower, never raise (ADR 8, chromium-patches/PLAN.md section 2.2).
  const identity = planIdentityTier(profile, host, options);
  b.failures.push(...identity.hostSuperset.failures);
  b.unverified.push(...identity.hostSuperset.unverified);
  const hostKnown = !!(host.part || host.pci);
  if (!hostKnown)
    b.notes.push('native tier without a host GPU: the host-superset check (hooks lower, never raise) was not run');
  // Identity strings: ANGLE's Display vendor and renderer (patches 0003 and 0004), applied when the running ANGLE
  // backend is the profile's (`--use-angle` above). A string has no host ceiling, so it is exact once read back.
  const fields = native.gpu.fields;
  for (const [field, key] of [
    ['gpu.webgl.unmaskedVendor', 'identity.webgl.unmaskedVendor'],
    ['gpu.webgl.unmaskedRenderer', 'identity.webgl.unmaskedRenderer'],
  ] as const) {
    const value = fields[key];
    if (typeof value !== 'string') continue;
    b.entry({
      field,
      requested: value,
      mechanism: 'switch',
      via,
      expected: 'exact',
      note: `devicelab Chromium build: ANGLE Display strings from the profile (${key}); the probe reads them back`,
      sources,
    });
  }
  // Capabilities: reported and enforced lower-only, so a profile value above the host's stays the host's.
  const failed = (prefix: string) => b.failures.filter((f) => f.field === prefix || f.field.startsWith(`${prefix}.`));
  for (const field of ['gpu.webgl', 'gpu.webgl2', 'gpu.webgpu', 'gpu.decisions']) {
    const over = field === 'gpu.decisions' ? [] : failed(field);
    b.entry({
      field,
      requested: 'profile GPU',
      mechanism: 'switch',
      via,
      expected: over.length ? 'approximate' : 'exact',
      ...(over.length
        ? {
            reason: why(
              'host-limited',
              `${over.length} profile value(s) exceed the host and stay the host's (lower-only): ${over
                .slice(0, 3)
                .map((f) => f.field)
                .join(', ')}${over.length > 3 ? ', ...' : ''}`,
            ),
          }
        : {}),
      note: `devicelab Chromium build hooks (chromium-patches 0001-0009); not read back field by field${hostKnown ? '' : '; host GPU unknown, so the lower-only ceiling was not checked'}`,
      dataStatus: 'unverified',
      sources,
    });
  }
  // Owner decision 7: the hooks deliver the profile vendor's decisions; listed host stability workarounds are kept.
  const hIds = host.part || host.pci ? pciOf(host) : undefined;
  const cross = crossVendor(pciOf(profile), hIds, host, options);
  if (cross && identity.decisions)
    planHostWorkarounds(
      b,
      identity.decisions.profile,
      identity.decisions.host,
      cross,
      chromiumLists(options.chromium ?? chromiumLists().tag).workaroundNames,
    );
  planNativeFeatureFlags(b, profile.part.data.decisions?.[pkey]?.featureStatus, options);
  // Video capability answers: the build's hooks do not cover MediaCapabilities or WebCodecs, so the GPU values
  // script answers them as on the identity tier (lowering only, ADR 0008); the WebGL and WebGPU values are the
  // build's own, so this tier plans no other overlay value.
  planPhysical(
    b,
    !!(host.part || host.pci) && sameHardware(profile, host),
    profile.part.data.video,
    host.part?.data.video,
    options.browserName,
  );
  annotateBasis(b.entries, profile.part, pkey, 'chromium', 'chromium');
  return finish(b, 'native', { decisions: identity.decisions, verified: !!host.part });
}

// ---------------------------------------------------------------------------------------------------------------
// planGpuMechanisms: the entry point @devicelab/full calls.

/** The host GPU as the launcher knows it. */
export interface HostGpu {
  /** PCI ids as `0x10de` / `0x2c05` strings. */
  vendorId: string;
  deviceId: string;
  /** DXGI adapter description. */
  description?: string;
  driverVersion?: string;
  /** The host GPU's part, when the grid knows it; the host-superset check needs it. */
  part?: GpuPart;
  backend?: AngleBackend;
  d3d11FeatureLevel?: string;
}

export interface GpuPlanInput {
  profileGpu: {
    ref?: string;
    backend?: GpuBackendName | AngleBackend;
    part?: GpuPart;
    driver?: DriverInfo;
    d3d11FeatureLevel?: string;
    adapterDescription?: string;
    [key: string]: unknown;
  };
  /** The host GPU (ids, plus its part when the grid knows it; the superset check needs the part). */
  hostGpu: HostGpu | undefined;
  browser: { family: 'chromium' | 'gecko'; name: string; major: number };
  /** Profile OS. */
  os: OsName;
  osVersion?: string;
  /** Host OS (default: the profile OS). */
  hostOs?: OsInfo;
  /** Force a tier; default `hardware` when the host matches the profile GPU and driver, else `identity`. */
  tier?: GpuTier;
  options?: PlanOptions;
}

const DEFAULT_BACKEND: Partial<Record<OsName, AngleBackend>> = {
  windows: 'd3d11',
  macos: 'metal',
  linux: 'opengl',
  chromeos: 'gles',
  android: 'gles',
};

/** Chooses the tier and plans it (the default `GraphicsPlanner` of @devicelab/full). */
export function planGpuMechanisms(input: GpuPlanInput): GpuMechanismPlan {
  const pg = input.profileGpu;
  if (!pg.part) throw new Error(`planGpuMechanisms: profile GPU ${pg.ref ?? ''} is not resolved to a part`);
  const backend = (
    pg.backend === 'd3d12' ? 'd3d11' : (pg.backend ?? DEFAULT_BACKEND[input.os] ?? 'd3d11')
  ) as AngleBackend;
  const profile: GpuSubject = {
    part: pg.part,
    ...(pg.driver ? { driver: pg.driver } : {}),
    os: { name: input.os, ...(input.osVersion ? { version: input.osVersion } : {}) },
    backend,
    ...(pg.d3d11FeatureLevel ? { d3d11FeatureLevel: pg.d3d11FeatureLevel } : {}),
    ...(pg.adapterDescription ? { adapterDescription: pg.adapterDescription } : {}),
  };
  const hg = input.hostGpu;
  const host: GpuSubject = {
    ...(hg?.part ? { part: hg.part } : {}),
    ...(hg ? { pci: { vendor: hg.vendorId, device: hg.deviceId } } : {}),
    ...(hg?.driverVersion ? { driver: { version: hg.driverVersion } } : {}),
    os: input.hostOs ?? profile.os,
    backend: hg?.backend ?? backend,
    ...(hg?.d3d11FeatureLevel ? { d3d11FeatureLevel: hg.d3d11FeatureLevel } : {}),
    ...(hg?.description ? { adapterDescription: hg.description } : {}),
  };
  const options: PlanOptions = { family: input.browser.family, browserName: input.browser.name, ...input.options };
  const sameHw =
    !!hg &&
    parseId(hg.vendorId) === parseId(pg.part.data.pci.vendor) &&
    parseId(hg.deviceId) === parseId(pg.part.data.pci.device) &&
    !!hg.driverVersion &&
    hg.driverVersion === (pg.driver?.version ?? driverFromPartContext(pg.part));
  const tier = input.tier ?? (sameHw ? 'hardware' : 'identity');
  // The native tier runs without a host GPU too: the hooks deliver the profile; only the superset check is skipped.
  if (!hg && tier === 'hardware') throw new Error(`planGpuMechanisms: tier ${tier} needs the host GPU`);
  switch (tier) {
    case 'hardware':
      return planHardwareTier(profile, host);
    case 'native':
      return planNativeTier(profile, host, options);
    default: {
      const plan = planIdentityTier(profile, host, options);
      if (!hg) plan.notes.push('no host GPU given: decisions are applied as switches without comparing to the host');
      return plan;
    }
  }
}
