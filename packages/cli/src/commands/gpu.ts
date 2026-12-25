/**
 * `devicelab gpu info <profile>`: the GPU a profile describes, as @devicelab/graphics computes it: WebGL identity
 * strings, limits, Chromium's GPU decisions (feature status, driver-bug workarounds) and the launch tier
 * @devicelab/full would plan on a given host.
 */
import { chromiumOsVersion, effectiveGpuPart, type FullProfile, type LaunchPlan, planLaunch } from '@devicelab/full';
import {
  type AngleBackend,
  type BrowserFamily,
  chromiumWebGpuAdapterInfo,
  computeDecisions,
  type GpuDecisions,
  type GpuPart,
  type IdentityResult,
  identityForPart,
  partBackendKey,
} from '@devicelab/graphics';
import { devicelabError } from 'devicelab';
import { table } from '../format.js';
import { type Command, HOST_OPTIONS, hostInfo, profileArgument, resolveForCommand } from './shared.js';

const usage = 'devicelab gpu info <profile> [--host-gpu vendor:device[:driver]] [--all] [--json]';

const DEFAULT_BACKEND: Record<string, AngleBackend> = {
  windows: 'd3d11',
  macos: 'metal',
  linux: 'opengl',
  chromeos: 'gles',
  android: 'gles',
};

const KEY_WEBGL = [
  'MAX_TEXTURE_SIZE',
  'MAX_RENDERBUFFER_SIZE',
  'MAX_VIEWPORT_DIMS',
  'MAX_SAMPLES',
  'MAX_TEXTURE_MAX_ANISOTROPY_EXT',
  'MAX_COLOR_ATTACHMENTS',
  'MAX_DRAW_BUFFERS',
  'MAX_3D_TEXTURE_SIZE',
  'MAX_ARRAY_TEXTURE_LAYERS',
  'MAX_VERTEX_ATTRIBS',
];
const KEY_WEBGPU = [
  'maxTextureDimension2D',
  'maxBufferSize',
  'maxStorageBufferBindingSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupStorageSize',
  'maxBindGroups',
  'maxColorAttachments',
];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Numeric (and numeric-array) parameters of a WebGL capability block: the limits. */
function numericParams(block: unknown): Obj {
  const out: Obj = {};
  if (!isObj(block)) return out;
  for (const [k, v] of Object.entries(block)) {
    if (!/^[A-Z0-9_]+$/.test(k)) continue;
    if (typeof v === 'number' || (Array.isArray(v) && v.every((x) => typeof x === 'number'))) out[k] = v;
  }
  return out;
}

const familyOf = (browser: string): BrowserFamily =>
  browser === 'firefox' ? 'gecko' : browser === 'safari' ? 'webkit' : 'chromium';

const sameSet = (a: readonly string[], b: readonly string[]) => {
  const sa = new Set(a);
  const sb = new Set(b);
  return { added: a.filter((x) => !sb.has(x)), missing: b.filter((x) => !sa.has(x)) };
};

const pick = (o: Obj, keys: readonly string[]) => keys.filter((k) => k in o).map((k) => [k, JSON.stringify(o[k])]);

export const gpuInfo: Command = {
  name: 'gpu info',
  summary: 'Identity strings, limits, GPU decisions, workarounds and the planned tier of a profile GPU',
  usage,
  args: [0, 1],
  options: { ...HOST_OPTIONS, all: { type: 'boolean' }, profile: { type: 'string' } },
  async run(ctx, args, values) {
    const id = await profileArgument(ctx, args, values, usage);
    const res = await resolveForCommand(ctx, id);
    const v = res.value;
    const ref = v.gpu?.ref;
    const file = ref === undefined ? undefined : res.resolved.partFiles?.[ref];
    if (!v.gpu || ref === undefined || file?.kind !== 'gpu') {
      throw devicelabError('EB_PROFILE_INVALID', `profile ${res.id} has no GPU part (gpu.ref)`, {
        fix: 'add a gpu section with a ref such as gpu/nvidia-rtx-5070-ti',
      });
    }
    const part = effectiveGpuPart(v.gpu, file as GpuPart);
    const family = familyOf(v.browser.name);
    const backend: AngleBackend =
      v.gpu.backend === 'd3d12' ? 'd3d11on12' : (v.gpu.backend ?? DEFAULT_BACKEND[v.os.name] ?? 'd3d11');
    const key = partBackendKey(backend);
    const name = typeof file.meta?.name === 'string' ? file.meta.name : undefined;
    const notes: string[] = [];

    let identity: IdentityResult | undefined;
    try {
      identity = identityForPart(part, { family, backend });
    } catch (e) {
      notes.push(`identity: ${(e as Error).message}`);
    }
    const webgpuData = part.data.webgpu?.[family as keyof NonNullable<typeof part.data.webgpu>] as Obj | undefined;
    const adapter =
      (isObj(webgpuData?.adapterInfo) ? webgpuData.adapterInfo : undefined) ??
      (family === 'chromium' ? chromiumWebGpuAdapterInfo(part.data.pci.vendor, part.data.pci.device) : undefined);
    const limits = {
      webgl: numericParams(key ? (part.data.webgl as Obj | undefined)?.[key] : undefined),
      webgl2: numericParams(key ? (part.data.webgl2 as Obj | undefined)?.[key] : undefined),
      webgpu: isObj(webgpuData?.limits) ? webgpuData.limits : {},
    };

    let decisions: GpuDecisions | undefined;
    if (family === 'chromium') {
      try {
        const osVersion = chromiumOsVersion(v.os as FullProfile['os']);
        decisions = computeDecisions(
          part,
          undefined,
          { name: v.os.name, ...(osVersion ? { version: osVersion } : {}) },
          backend,
        );
      } catch (e) {
        notes.push(`decisions: ${(e as Error).message}`);
      }
    } else {
      notes.push(`decisions: Chromium's GPU lists do not apply to ${v.browser.name}`);
    }
    const recordedBlock = key ? (part.data.decisions as Obj | undefined)?.[key] : undefined;
    const recorded =
      isObj(recordedBlock) && Array.isArray(recordedBlock.driverBugWorkarounds)
        ? (recordedBlock.driverBugWorkarounds as string[])
        : undefined;
    const recordedCompare = decisions && recorded ? sameSet(decisions.workarounds, recorded) : undefined;

    const host = hostInfo(values);
    let plan: LaunchPlan | undefined;
    try {
      plan = planLaunch(res.resolved, { host });
    } catch (e) {
      notes.push(`launch plan: ${(e as Error).message}`);
    }
    const mechanisms = plan
      ? {
          tier: plan.gpu.tier,
          host: plan.host,
          notes: plan.gpu.notes,
          hostSuperset: plan.gpu.hostSuperset ?? null,
          entries: plan.entries
            .filter((e) => e.field.startsWith('gpu.'))
            .map((e) => ({
              field: e.field,
              expected: e.expected,
              via: e.via,
              ...(e.reason ? { reason: e.reason } : {}),
              ...(e.basis ? { basis: e.basis } : {}),
            })),
        }
      : null;

    if (ctx.flags.json) {
      ctx.json({
        profile: res.id,
        gpu: { ref, name: name ?? null, pci: part.data.pci, backend, family },
        identity: identity ?? null,
        webgpuAdapter: adapter ?? null,
        limits,
        decisions: decisions
          ? {
              lists: decisions.lists,
              settled: decisions.settled,
              summary: decisions.summary,
              featureStatus: decisions.featureStatus,
              workarounds: decisions.workarounds,
              disabledExtensions: decisions.disabledExtensions,
              disabledWebglExtensions: decisions.disabledWebglExtensions,
              blocklistedFeatures: decisions.blocklistedFeatures,
              conditional: {
                workarounds: decisions.conditional.workarounds,
                blocklistedFeatures: decisions.conditional.blocklistedFeatures,
              },
              assumptions: decisions.assumptions,
              recorded: recorded
                ? {
                    workarounds: recorded,
                    matches: recordedCompare?.added.length === 0 && recordedCompare.missing.length === 0,
                    ...recordedCompare,
                  }
                : null,
            }
          : null,
        mechanisms,
        notes,
      });
      return 0;
    }

    const lines: string[] = [
      `${res.id}: ${ref}${name ? ` (${name})` : ''} ${part.data.pci.vendor}:${part.data.pci.device}, backend ${backend}, ${v.browser.name} (${family})`,
    ];
    if (identity) {
      lines.push(`identity (${identity.provenance}, ${identity.format})`);
      lines.push(
        table([
          ['WebGL vendor / renderer', `${identity.vendor} / ${identity.renderer}`],
          ['unmasked vendor', identity.unmaskedVendor],
          ['unmasked renderer', identity.unmaskedRenderer],
          ...(adapter && isObj(adapter)
            ? [['WebGPU adapter', `${String(adapter.vendor ?? '')} / ${String(adapter.architecture ?? '')}`]]
            : []),
        ]),
      );
      for (const a of identity.assumptions) lines.push(`  assumption: ${a}`);
    }
    const all = values.all === true;
    lines.push('limits');
    const limitRows: string[][] = [];
    for (const api of ['webgl2', 'webgl', 'webgpu'] as const) {
      const block = limits[api] as Obj;
      const keys = all ? Object.keys(block) : api === 'webgpu' ? KEY_WEBGPU : KEY_WEBGL;
      for (const [k, val] of pick(block, keys)) limitRows.push([api, k ?? '', val ?? '']);
    }
    lines.push(limitRows.length ? table(limitRows) : '  none in the part');
    if (!all) {
      const total =
        Object.keys(limits.webgl).length + Object.keys(limits.webgl2).length + Object.keys(limits.webgpu).length;
      lines.push(`  (${limitRows.length} of ${total}; --all or --json for every limit)`);
    }
    if (decisions) {
      const s = decisions.summary;
      lines.push(`decisions (${decisions.lists}, ${decisions.settled ? 'settled' : 'not settled'})`);
      lines.push(
        table([
          ['gpu compositing', s.gpuCompositing],
          ['canvas / webgl / webgl2 / webgpu', `${s.acceleratedCanvas} / ${s.webgl} / ${s.webgl2} / ${s.webgpu}`],
          ['rasterization / skia graphite', `${s.rasterization} / ${s.skiaGraphite}`],
          ['video decode / encode', `${s.videoDecode} / ${s.videoEncode}`],
        ]),
      );
      lines.push(`workarounds (${decisions.workarounds.length})`);
      for (const w of decisions.workarounds) lines.push(`  ${w}`);
      if (decisions.conditional.workarounds.length) {
        lines.push(`  conditional: ${decisions.conditional.workarounds.join(', ')}`);
      }
      if (recordedCompare) {
        lines.push(
          recordedCompare.added.length === 0 && recordedCompare.missing.length === 0
            ? "  matches the part's recorded workarounds"
            : `  differs from the part's recorded list: +${recordedCompare.added.join(', +') || '-'} / -${recordedCompare.missing.join(', -') || '-'}`,
        );
      }
      if (decisions.assumptions.length) {
        lines.push('assumptions');
        for (const a of decisions.assumptions) lines.push(`  ${a}`);
      }
    }
    if (mechanisms) {
      const h = mechanisms.host;
      const hostText = `${h.os} ${h.arch}${h.osVersion ? ` ${h.osVersion}` : ''}${h.gpu ? `, gpu ${h.gpu.vendorId}:${h.gpu.deviceId}${h.gpu.driverVersion ? ` driver ${h.gpu.driverVersion}` : ''}` : ', no host GPU given'}`;
      lines.push(`launch tier: ${mechanisms.tier} (host ${hostText})`);
      for (const n of mechanisms.notes) lines.push(`  ${n}`);
      if (mechanisms.hostSuperset) {
        const sup = mechanisms.hostSuperset;
        lines.push(
          `  host superset: ${sup.ok ? 'ok' : `no (${sup.failures.length} failures)`}${sup.verified ? '' : ', unverified'}`,
        );
      }
    }
    for (const n of notes) lines.push(`note: ${n}`);
    ctx.out(lines.join('\n'));
    return 0;
  },
};
