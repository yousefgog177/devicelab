/**
 * GPU section of the launch plan. The tier choice, decisions, identity strings, capability overlay and host-superset
 * check come from @devicelab/graphics (`planGpuMechanisms`, research/gpu-identity-options.md section 8); this module adds
 * the parts graphics does not own: the backend's existence on the profile OS, `powerPreference`, the secondary GPU and
 * the host placement entry for `gpu.ref`.
 */
import { planGpuMechanisms } from '@devicelab/graphics';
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
    b.addSwitch({ name: 'force-high-performance-gpu', fields: ['gpu.powerPreference'] });
    b.entry({
      field: 'gpu.powerPreference',
      requested: 'high-performance',
      mechanism: 'switch',
      via: 'switch:--force-high-performance-gpu',
      expected: 'exact',
    });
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
  b.entries.push(...plan.entries.filter((e) => !(dropBackend && e.field === 'gpu.backend')));
  b.scriptOverlay.push(...plan.scriptOverlay);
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
  };
}
