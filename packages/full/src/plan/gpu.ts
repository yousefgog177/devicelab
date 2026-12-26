/**
 * GPU section of the launch plan. The tier choice, decisions, identity strings, capability overlay and host-superset
 * check come from @devicelab/graphics (`planGpuMechanisms`, research/gpu-identity-options.md section 8); this module adds
 * the parts graphics does not own: the backend's existence on the profile OS, `powerPreference`, the secondary GPU and
 * the host placement entry for `gpu.ref`.
 */
import {
  buildGpuOverlay,
  gpuReadbackCovers,
  mediaApiOf,
  mediaReadbackKeys,
  planGpuMechanisms,
} from '@devicelab/graphics';
import type {
  BrowserResolution,
  FullProfile,
  GpuBackendName,
  GraphicsPlanner,
  HostInfo,
  LaunchPlan,
  OsName,
} from '../types.js';
import type { PlanBuilder } from './builder.js';

const TIERS_SOURCE = 'research/gpu-identity-options.md#8-recommendation';

/** The default planner: @devicelab/graphics. */
export const defaultGraphics: GraphicsPlanner = { planGpuMechanisms };

/** OSes on which ANGLE has each profile backend (d3d12 runs as d3d11on12; WebGPU uses D3D12 through Dawn). */
const BACKEND_OS: Record<GpuBackendName, readonly OsName[]> = {
  d3d11: ['windows'],
  d3d12: ['windows'],
  metal: ['macos'],
  vulkan: ['windows', 'linux', 'android', 'chromeos'],
  opengl: ['windows', 'linux', 'macos', 'chromeos'],
  gles: ['linux', 'android', 'chromeos'],
};

/** Chromium's OS version for the GPU lists: Windows 11 builds report as `10.0.<build>`. */
export function chromiumOsVersion(os: FullProfile['os']): string | undefined {
  if (os.name === 'windows' && os.build !== undefined) return `10.0.${os.build}`;
  return undefined;
}

export function planGpu(
  b: PlanBuilder,
  profile: FullProfile,
  host: HostInfo,
  browser: BrowserResolution,
  graphics: GraphicsPlanner,
): LaunchPlan['gpu'] {
  const g = profile.gpu;
  if (!g) return { tier: 'identity', notes: ['profile has no gpu section'] };
  const os = profile.os.name;

  const gecko = browser.family === 'gecko';
  if (g.powerPreference === 'high-performance' && gecko) {
    b.entry({
      field: 'gpu.powerPreference',
      requested: 'high-performance',
      mechanism: 'host',
      via: 'host:discrete-gpu',
      expected: 'approximate',
      reason: {
        code: 'no-mechanism',
        detail:
          'Firefox has no launch option for the adapter choice in the research data; it follows the host GPU arrangement',
      },
    });
  } else if (g.powerPreference === 'high-performance') {
    planHighPerformance(b, host);
  } else if (g.powerPreference === 'low-power') {
    b.entry({
      field: 'gpu.powerPreference',
      requested: 'low-power',
      mechanism: 'host',
      via: 'host:integrated-gpu',
      expected: 'approximate',
      reason: {
        code: 'host-limited',
        detail: 'no switch forces the low-power adapter; it follows the host GPU arrangement',
      },
    });
  }
  if (g.secondary !== undefined) {
    b.entry({
      field: 'gpu.secondary',
      requested: g.secondary,
      mechanism: 'grid',
      via: 'grid:dual-gpu-host',
      expected: 'exact',
      delegatedTo: '@devicelab/grid',
      note: 'needs a dual-GPU host with the secondary adapter',
    });
  }

  // A backend ANGLE does not have on the profile OS cannot be applied; graphics then plans the OS default.
  let backend: GpuBackendName | undefined = g.backend;
  if (backend !== undefined && !BACKEND_OS[backend].includes(os)) {
    b.entry({
      field: 'gpu.backend',
      requested: backend,
      mechanism: 'none',
      via: 'switch:--use-angle',
      expected: 'unsupported',
      reason: { code: 'no-mechanism', detail: `backend ${backend} does not exist for ANGLE on ${os}` },
    });
    backend = undefined;
  }

  if (!g.part) {
    if (g.ref !== undefined) {
      b.entry({
        field: 'gpu.ref',
        requested: g.ref,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: {
          code: 'unknown-input',
          detail: 'GPU part not resolved; resolve the profile with @devicelab/profiles so the part is inlined',
        },
      });
    }
    return { tier: 'identity', notes: ['no GPU part: no GPU mechanisms planned'] };
  }

  const osVersion = chromiumOsVersion(profile.os);
  let plan: ReturnType<GraphicsPlanner['planGpuMechanisms']>;
  try {
    plan = graphics.planGpuMechanisms({
      profileGpu: {
        part: g.part,
        ...(g.ref === undefined ? {} : { ref: g.ref }),
        ...(backend === undefined ? {} : { backend }),
        ...(g.driver ? { driver: g.driver } : {}),
      },
      hostGpu: host.gpu,
      browser: { family: browser.family, name: browser.name, major: browser.chromiumMajor },
      os,
      ...(osVersion === undefined ? {} : { osVersion }),
      hostOs: { name: host.os, ...(host.osVersion === undefined ? {} : { version: host.osVersion }) },
      // devicelab's Chromium build reads the profile GPU at the source (ADR 0015): the native tier.
      ...(browser.build === 'devicelab-chromium' ? { tier: 'native' as const } : {}),
    });
  } catch (e) {
    // The planner needs inputs the profile or host does not give (for example native GL strings for ANGLE GL).
    const reason = `GPU planner: ${(e as Error).message}`;
    b.entry({
      field: 'gpu.ref',
      requested: g.ref ?? `gpu/${g.part.id}`,
      mechanism: 'none',
      via: 'none',
      expected: 'unsupported',
      reason: { code: 'unknown-input', detail: reason },
    });
    b.warnings.push(`gpu: ${reason}`);
    return { tier: 'identity', notes: [reason] };
  }
  const dropBackend = g.backend !== undefined && backend === undefined;
  if (gecko) {
    // Firefox: the identity prefs (webgl.override-unmasked-*) go to user.js; Chromium switches do not apply.
    for (const [k, v] of Object.entries(plan.preferences ?? {})) b.preferences[k] = v;
    for (const s of plan.switches) b.warnings.push(`gpu: switch --${s.name} from the GPU planner ignored for Firefox`);
  } else {
    for (const s of plan.switches) if (!(dropBackend && s.fields.includes('gpu.backend'))) b.addSwitch(s);
  }
  let entries = plan.entries.filter((e) => !(dropBackend && e.field === 'gpu.backend'));
  let overlay: NonNullable<LaunchPlan['gpu']['overlay']> | undefined;
  // The native tier (devicelab's build) reports the WebGL and WebGPU values itself: of the GPU values script only the
  // video answers, which the build does not take from the profile, are installed there (lowering only, ADR 0008).
  const native = plan.tier === 'native';
  const scriptValues = native
    ? plan.scriptOverlay.filter((v) => mediaApiOf(v.field) !== undefined)
    : plan.scriptOverlay;
  if (!gecko && (plan.tier === 'identity' || native) && scriptValues.length > 0) {
    const installed = planGpuOverlay(b, scriptValues);
    entries = entries.map((e) => {
      if (!installed.has(e.field) || e.delegatedTo !== OVERLAY_DELEGATE) return e;
      const { delegatedTo: _, ...rest } = e;
      const how = mediaApiOf(e.field) === undefined ? OVERLAY_NOTE : native ? NATIVE_MEDIA_NOTE : MEDIA_NOTE;
      return { ...rest, note: `${e.note ? `${e.note}; ` : ''}${how}` };
    });
    const readback = entries
      .filter((e) => gpuReadbackCovers(e.field) && (installed.has(e.field) || e.mechanism === 'browser-default'))
      .filter((e) => !native || mediaApiOf(e.field) !== undefined)
      .map((e) => e.field);
    const sampleFormats: Record<string, string[]> = {};
    const rb = entries.find((e) => e.field === 'gpu.webgl2.renderbufferSampleCounts');
    if (rb?.requested && typeof rb.requested === 'object') sampleFormats.webgl2 = Object.keys(rb.requested);
    const mediaKeys = mediaReadbackKeys(entries.filter((e) => readback.includes(e.field)));
    overlay = {
      fields: [...installed].sort(),
      readback: [...new Set(readback)].sort(),
      sampleFormats,
      ...(Object.keys(mediaKeys).length ? { mediaKeys } : {}),
    };
  }
  b.entries.push(...entries);
  b.scriptOverlay.push(...scriptValues);
  b.warnings.push(...(plan.warnings ?? []).map((w) => `gpu: ${w}`));
  const superset = plan.hostSuperset;
  if (superset && !superset.ok) {
    b.warnings.push(
      `gpu: the host GPU is not a capability superset of the profile GPU (${superset.failures.length} failure(s): ${superset.failures
        .slice(0, 3)
        .map((f) => f.field)
        .join(', ')}${superset.failures.length > 3 ? ', ...' : ''})`,
    );
  }

  const ref = g.ref ?? `gpu/${g.part.id}`;
  const pci = `${g.part.data.pci.vendor}:${g.part.data.pci.device}`;
  if (plan.tier === 'hardware') {
    b.entry({
      field: 'gpu.ref',
      requested: ref,
      applied: pci,
      mechanism: 'host',
      via: 'host:matching-gpu',
      expected: 'exact',
      sources: [TIERS_SOURCE],
    });
  } else {
    b.entry({
      field: 'gpu.ref',
      requested: ref,
      mechanism: 'grid',
      via: 'grid:superset-gpu-host',
      expected: 'approximate',
      delegatedTo: '@devicelab/grid',
      reason: {
        code: 'host-limited',
        detail: `${plan.tier} tier: the physical GPU stays the host's; the host must be a capability superset of ${ref}`,
      },
      sources: [TIERS_SOURCE],
    });
  }
  return {
    tier: plan.tier,
    notes: plan.notes,
    ...(plan.hostSuperset === undefined ? {} : { hostSuperset: plan.hostSuperset }),
    ...(overlay ? { overlay } : {}),
  };
}

/** The delegate the graphics planner names for overlay values (the session installs them itself, below). */
const OVERLAY_DELEGATE = '@devicelab/instrumentation';
const OVERLAY_NOTE =
  'set in every page, iframe and worker before their scripts by the @devicelab/graphics GPU values script, installed through the session init path; clamped at run time to what the browser itself reports (ADR 0008)';
const MEDIA_NOTE =
  'answered in every page, iframe and worker by the video answers of the @devicelab/graphics GPU values script (wrapped MediaCapabilities and WebCodecs entry points, installed through the session init path) for the configurations the part lists; the browser is asked first and its answer only lowered, never raised (ADR 0008); other configurations, canPlayType and MediaSource.isTypeSupported get the browser answer';
const NATIVE_MEDIA_NOTE = `${MEDIA_NOTE}; on the devicelab Chromium build only these video answers come from the script, the WebGL and WebGPU values from the build itself`;

/**
 * The identity tier's GPU values, and the native tier's video answers (ADR 0008 sections 1 to 3,
 * research/gpu-identity-options.md section 8): the @devicelab/graphics script, sent to every target while it is
 * paused before its first script, documents through
 * `Page.enable` and `Page.addScriptToEvaluateOnNewDocument` (with `runImmediately` for the document a new target
 * already has) and workers through `Runtime.evaluate`. Returns the fields the script delivers.
 */
function planGpuOverlay(b: PlanBuilder, values: LaunchPlan['scriptOverlay']): Set<string> {
  const overlay = buildGpuOverlay(values.filter((v) => v.field.startsWith('gpu.')));
  if (overlay.fields.length === 0) return new Set();
  // The renderer runs new-document scripts only while the Page domain is enabled; without it the script would reach
  // the target's current document (runImmediately) but not the documents later navigations create.
  b.addCdp({
    method: 'Page.enable',
    params: {},
    target: 'page',
    fields: overlay.fields,
    phase: 'launch',
    realms: ['page', 'iframe'],
  });
  b.addCdp({
    method: 'Page.addScriptToEvaluateOnNewDocument',
    params: { source: overlay.source, runImmediately: true },
    target: 'page',
    fields: overlay.fields,
    phase: 'launch',
    realms: ['page', 'iframe'],
  });
  b.addCdp({
    method: 'Runtime.evaluate',
    params: { expression: overlay.source, silent: true },
    target: 'page',
    fields: overlay.fields,
    phase: 'launch',
    realms: ['worker'],
  });
  return new Set(overlay.fields);
}

/**
 * `gpu.powerPreference: high-performance` on a Chromium browser. `--force-high-performance-gpu` only matters where
 * there is a choice of adapter, and it adds `force_high_performance_gpu` to the browser's driver-bug workaround list
 * (gpu_driver_bug_workaround_type.h), which a single-GPU device does not have. So the switch is planned only on a host
 * with more than one GPU; otherwise the browser's default adapter choice is kept.
 */
function planHighPerformance(b: PlanBuilder, host: HostInfo): void {
  const field = 'gpu.powerPreference';
  const requested = 'high-performance';
  const count = host.gpuCount;
  if (count !== undefined && count > 1) {
    b.addSwitch({ name: 'force-high-performance-gpu', fields: [field] });
    b.entry({
      field,
      requested,
      mechanism: 'switch',
      via: 'switch:--force-high-performance-gpu',
      expected: 'exact',
      note: `the host has ${count} GPUs: the switch selects the high-performance adapter (it also adds force_high_performance_gpu to the workaround list)`,
    });
  } else if (count === 1) {
    b.entry({
      field,
      requested,
      mechanism: 'browser-default',
      via: 'browser-default',
      expected: 'exact',
      note: 'the host has one GPU, which every context uses; the browser default is kept (--force-high-performance-gpu would add force_high_performance_gpu to the workaround list)',
    });
  } else {
    b.entry({
      field,
      requested,
      mechanism: 'browser-default',
      via: 'browser-default',
      expected: 'approximate',
      reason: {
        code: 'unknown-input',
        detail:
          'host GPU count unknown: the browser default adapter choice is kept; give host.gpuCount (more than 1 plans --force-high-performance-gpu)',
      },
    });
  }
}
