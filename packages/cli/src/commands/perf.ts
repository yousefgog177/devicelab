/**
 * `devicelab perf plan <profile>`: the resource-shaping plan @devicelab/perf computes for a profile on a given host
 * (CPU throttle split, core confinement, memory limit, the Windows job object and the Linux cgroup scope, GPU clock
 * locks) and, for a GPU part whose values are inferred, the predicted GPU microbenchmark expectations. Everything is
 * data: no job object, scope or command is created or executed.
 */
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GpuPart } from '@devicelab/graphics';
import {
  type GpuClockPlan,
  type GpuDatasetRecord,
  type GpuVendor,
  type HostOs,
  type HostResources,
  type PerfPlanEntry,
  type PredictedMetric,
  type ProfileResources,
  planGpuClocks,
  planResources,
  predictGpuPerf,
  type ResourcePlan,
  splitThrottle,
  type ThrottleSplit,
} from '@devicelab/perf';
import { parseHostGpu } from 'devicelab';
import type { CliContext } from '../context.js';
import { UsageError } from '../context.js';
import { table } from '../format.js';
import { type Command, intFlag, profileArgument, resolveForCommand, str } from './shared.js';

const usage =
  'devicelab perf plan <profile> [--host-cores n] [--host-memory-gb n] [--host-gpu vendor:device[:driver]] [--json]';

/** Exponent share of the CPU rate given to CDP; the container quota applies the rest (perf `splitThrottle`). */
export const CDP_SHARE = 0.5;
const GIB = 1024 ** 3;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const VENDORS: Record<string, GpuVendor> = {
  '0x10de': 'nvidia',
  '0x1002': 'amd',
  '0x8086': 'intel',
  '0x106b': 'apple',
};
const vendorOf = (id: string | undefined): GpuVendor => (id ? (VENDORS[id.toLowerCase()] ?? 'other') : 'other');

function positiveNumber(v: unknown, name: string): number | undefined {
  const s = str(v as string | undefined);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`--${name} must be a positive number, got "${s}"`);
  return n;
}

/** Logical-processor split of a hybrid CPU part (P-cores with two threads each when the thread count says so). */
function coreTypes(cpu: Obj, logical: number): ProfileResources['coreTypes'] {
  const h = cpu.hybrid;
  if (!isObj(h)) return undefined;
  const p = num(h.performance);
  const e = num(h.efficiency);
  if (p === undefined || e === undefined || e === 0) return undefined;
  const threads = num(cpu.threads);
  const types = threads === p * 2 + e ? { performance: p * 2, efficiency: e } : { performance: p, efficiency: e };
  return types.performance + types.efficiency === logical ? types : undefined;
}

interface GpuPerf {
  status: 'predicted' | 'measured' | 'unavailable';
  record?: string;
  anchor?: string;
  metrics: PredictedMetric[];
  note?: string;
}

/** Finds a GPU dataset record by id in `research/gpu-dataset/records/*.json` under `root` (preferring `file`). */
async function findRecord(root: string, id: string, file?: string): Promise<GpuDatasetRecord | undefined> {
  const dir = path.join(root, 'research', 'gpu-dataset', 'records');
  const files: string[] = [];
  if (file) files.push(path.resolve(root, file));
  try {
    for (const f of await readdir(dir)) if (f.endsWith('.json')) files.push(path.join(dir, f));
  } catch {
    // no dataset directory
  }
  for (const f of [...new Set(files)]) {
    try {
      const data = JSON.parse(await readFile(f, 'utf8')) as { records?: unknown };
      const records = Array.isArray(data.records) ? data.records : [];
      const hit = records.find((r): r is GpuDatasetRecord => isObj(r) && r.id === id && isObj(r.fields));
      if (hit) return hit;
    } catch {
      // unreadable file: skip
    }
  }
  return undefined;
}

/** Predicted GPU perf for an inferred GPU part: the anchor's measured microbenchmarks scaled by public specs. */
async function gpuPerf(ctx: CliContext, file: GpuPart | undefined): Promise<GpuPerf | null> {
  if (!file) return null;
  const meta = (isObj(file.meta) ? file.meta : {}) as Obj;
  const counts = isObj(meta.counts) ? meta.counts : {};
  const inferred = (num(counts.inferred) ?? 0) > 0 && (num(counts.measured) ?? 0) === 0;
  if (!inferred) {
    return {
      status: 'measured',
      metrics: [],
      note: 'GPU part values are measured; no prediction needed',
    };
  }
  const anchorId = typeof meta.anchor === 'string' ? meta.anchor : undefined;
  const recordId = typeof meta.recordId === 'string' ? meta.recordId : undefined;
  const recordFile = typeof meta.recordFile === 'string' ? meta.recordFile : undefined;
  if (!anchorId) return { status: 'unavailable', metrics: [], note: 'inferred GPU part names no anchor record' };
  const profilesDir = path.resolve(ctx.cwd, (await ctx.config()).values.profilesDir);
  const root = path.dirname(profilesDir);
  const anchor = await findRecord(root, anchorId, recordFile);
  if (!anchor) {
    return { status: 'unavailable', anchor: anchorId, metrics: [], note: `anchor record ${anchorId} not found` };
  }
  const record = recordId ? await findRecord(root, recordId, recordFile) : undefined;
  // Without the target record, the part's own public spec figures stand in for its spec.* fields.
  const specs = isObj((file.data as Obj).specs) ? ((file.data as Obj).specs as Obj) : {};
  const target: GpuDatasetRecord = record ?? {
    id: `part:${file.id}`,
    fields: Object.fromEntries(Object.entries(specs).map(([k, v]) => [`spec.${k}`, { value: v }])),
  };
  return {
    status: 'predicted',
    ...(recordId ? { record: recordId } : {}),
    anchor: anchorId,
    metrics: predictGpuPerf(anchor, target),
  };
}

function entryLine(e: PerfPlanEntry): string[] {
  const applied = e.applied === undefined ? '' : ` -> ${JSON.stringify(e.applied)}`;
  const why = e.reason ? ` (${e.reason.code}${e.reason.detail ? `: ${e.reason.detail}` : ''})` : '';
  return [e.field, `${JSON.stringify(e.requested)}${applied}`, e.expected + why, e.via];
}

export const perfPlan: Command = {
  name: 'perf plan',
  summary: 'Resource-shaping plan of a profile (CPU, cores, memory, job object, cgroup, GPU clocks); runs nothing',
  usage,
  args: [0, 1],
  options: {
    profile: { type: 'string' },
    'host-cores': { type: 'string' },
    'host-memory-gb': { type: 'string' },
    'host-gpu': { type: 'string' },
  },
  async run(ctx, args, values) {
    const id = await profileArgument(ctx, args, values, usage);
    const hostCores = intFlag(values['host-cores'], 'host-cores', 1) ?? os.cpus().length;
    const hostMemoryGB =
      positiveNumber(values['host-memory-gb'], 'host-memory-gb') ?? Math.round((os.totalmem() / GIB) * 10) / 10;
    const hostGpuSpec = str(values['host-gpu']);
    const hostGpu = hostGpuSpec === undefined ? undefined : parseHostGpu(hostGpuSpec);

    const res = await resolveForCommand(ctx, id);
    const v = res.value as unknown as Obj;
    const partFiles = (res.resolved.partFiles ?? {}) as Record<string, { kind?: string; data?: unknown } | undefined>;
    const cpuSection = isObj(v.cpu) ? v.cpu : {};
    const cpuRef = typeof cpuSection.ref === 'string' ? cpuSection.ref : undefined;
    const cpuPart = cpuRef ? partFiles[cpuRef] : undefined;
    const cpu: Obj = { ...(isObj(cpuPart?.data) ? cpuPart.data : {}), ...cpuSection };
    const logical = num(cpu.enforceCores) ?? num(cpu.hardwareConcurrency) ?? num(cpu.threads) ?? num(cpu.cores);
    const memory = isObj(v.memory) ? v.memory : {};
    const performance = isObj(v.performance) ? v.performance : {};
    const notes: string[] = [];

    // CPU speed: a fixed rate is planned as is; `calibrated` needs a calibration record this command does not have.
    const throttle = performance.cpuThrottle;
    let cpuMode: ProfileResources['cpu'];
    let split: ThrottleSplit | undefined;
    if (typeof throttle === 'number') {
      cpuMode = { mode: 'rate', rate: throttle };
      split = splitThrottle(throttle, CDP_SHARE);
    } else if (throttle === 'calibrated') {
      cpuMode = { mode: 'calibrated' };
      notes.push('performance.cpuThrottle is calibrated: the rate comes from a calibration run on the host');
    } else {
      cpuMode = { mode: 'none' };
      if (throttle === undefined) notes.push('profile sets no performance.cpuThrottle: no CPU throttle planned');
    }
    const enforceGB = num(memory.enforceGB);
    if (enforceGB === undefined) notes.push('profile sets no memory.enforceGB: no memory limit planned');

    let resources: ProfileResources | undefined;
    const plans: Partial<Record<HostOs, ResourcePlan>> = {};
    if (logical === undefined) {
      notes.push('profile has no CPU core count (cpu.hardwareConcurrency or a cpu part): no resource plan');
    } else {
      const types = coreTypes(cpu, logical);
      resources = {
        logicalProcessors: logical,
        ...(types ? { coreTypes: types } : {}),
        enforceCores: true,
        ...(enforceGB === undefined ? {} : { enforceGB }),
        swapGB: 0,
        cpu: cpuMode,
      };
      for (const hostOs of ['windows', 'linux'] as const) {
        const host: HostResources = { os: hostOs, logicalProcessors: hostCores, memoryGB: hostMemoryGB };
        plans[hostOs] = planResources(resources, host, { sessionId: res.id });
      }
    }

    // GPU clocks: planned for the profile's GPU when the host GPU is the same device.
    const gpuSection = isObj(v.gpu) ? v.gpu : {};
    const gpuRef = typeof gpuSection.ref === 'string' ? gpuSection.ref : undefined;
    const gpuFile = gpuRef && partFiles[gpuRef]?.kind === 'gpu' ? (partFiles[gpuRef] as unknown as GpuPart) : undefined;
    let clocks: GpuClockPlan | undefined;
    if (gpuFile) {
      const data = gpuFile.data as unknown as Obj;
      const pci = isObj(data.pci) ? data.pci : {};
      const specs = isObj(data.specs) ? data.specs : {};
      const base = num(specs.baseClockGHz);
      const boost = num(specs.boostClockGHz);
      const power = num(specs.tgpW);
      const vendor = vendorOf(typeof pci.vendor === 'string' ? pci.vendor : undefined);
      const sameDevice =
        hostGpu !== undefined &&
        typeof pci.vendor === 'string' &&
        typeof pci.device === 'string' &&
        hostGpu.vendorId.toLowerCase() === pci.vendor.toLowerCase() &&
        hostGpu.deviceId.toLowerCase() === pci.device.toLowerCase();
      clocks = planGpuClocks(
        {
          vendor,
          model: gpuRef as string,
          ...(base !== undefined && boost !== undefined
            ? { gpuClockMHz: [Math.round(base * 1000), Math.round(boost * 1000)] as [number, number] }
            : {}),
          ...(power !== undefined ? { powerLimitW: power } : {}),
        },
        hostGpu === undefined
          ? { vendor: 'other', model: 'unknown (no --host-gpu)' }
          : {
              vendor: vendorOf(hostGpu.vendorId),
              model: sameDevice ? (gpuRef as string) : `${hostGpu.vendorId}:${hostGpu.deviceId}`,
            },
      );
    } else {
      notes.push('profile has no GPU part: no GPU clock plan');
    }
    const predicted = await gpuPerf(ctx, gpuFile);

    const host = {
      logicalProcessors: hostCores,
      memoryGB: hostMemoryGB,
      gpu: hostGpu ?? null,
    };
    if (ctx.flags.json) {
      ctx.json({
        profile: res.id,
        executed: false,
        host,
        resources: resources ?? null,
        cpuThrottle: split ? { rate: throttle, cdpShare: CDP_SHARE, ...split } : null,
        plans: { windows: plans.windows ?? null, linux: plans.linux ?? null },
        gpuClocks: clocks
          ? {
              entry: clocks.entry,
              commands: clocks.commands.map((c) => ({ ...c, note: 'needs admin, not executed' })),
            }
          : null,
        gpuPerf: predicted,
        notes,
      });
      return 0;
    }

    const lines: string[] = [
      `${res.id}: resource-shaping plan (nothing is executed)`,
      `host: ${hostCores} logical processors, ${hostMemoryGB} GB${hostGpu ? `, gpu ${hostGpu.vendorId}:${hostGpu.deviceId}${hostGpu.driverVersion ? ` driver ${hostGpu.driverVersion}` : ''}` : ', no host GPU given'}`,
    ];
    if (resources) {
      const t = resources.coreTypes;
      lines.push(
        `cores: ${resources.logicalProcessors} logical processors${t ? ` (${t.performance} P + ${t.efficiency} E)` : ''}`,
      );
      lines.push(
        `memory: ${enforceGB === undefined ? 'no limit (memory.enforceGB not set)' : `${enforceGB} GB hard limit`}`,
      );
    }
    if (split) {
      lines.push(
        `cpu throttle: rate ${String(throttle)} = quota x${split.quotaRate.toFixed(3)} * CDP x${split.cdpRate.toFixed(3)} (CDP share ${CDP_SHARE})`,
      );
    } else {
      lines.push(`cpu throttle: ${throttle === undefined ? 'none' : String(throttle)}`);
    }
    const win = plans.windows?.windows;
    if (plans.windows) {
      lines.push('windows job object');
      const rows: string[][] = [
        ['steps', plans.windows.windows?.steps.join(' > ') ?? ''],
        ['limit flags', win?.basicLimitFlags.join(', ') ?? ''],
      ];
      if (win?.affinityMask) rows.push(['affinity mask', win.affinityMask]);
      for (const g of win?.groupAffinity ?? []) rows.push([`group ${g.group} affinity`, g.mask]);
      if (win?.cpuRateControl)
        rows.push(['cpu rate', `${win.cpuRateControl.cpuRate} (${win.cpuRateControl.flags.join(', ')})`]);
      if (win?.jobMemoryLimitBytes !== undefined) rows.push(['job memory limit', `${win.jobMemoryLimitBytes} bytes`]);
      lines.push(table(rows));
      lines.push(table(plans.windows.entries.map(entryLine)));
    }
    const linux = plans.linux?.linux;
    if (plans.linux && linux) {
      lines.push(`linux cgroup scope ${linux.unit} in ${linux.slice}`);
      lines.push(table(linux.properties.map(([k, val]) => [k, val])));
      lines.push(
        `  cgroup files: ${Object.entries(linux.cgroupFiles)
          .map(([k, val]) => `${k}=${val}`)
          .join('; ')}`,
      );
      lines.push(`  command (not executed): ${linux.command.argv.join(' ')}`);
      lines.push(table(plans.linux.entries.map(entryLine)));
    }
    if (clocks) {
      const e = clocks.entry;
      lines.push(`gpu clocks: ${e.expected}${e.reason ? ` (${e.reason.code}: ${e.reason.detail ?? ''})` : ''}`);
      for (const c of clocks.commands) {
        lines.push(`  ${c.argv.join(' ')}  [${c.requiresAdmin ? 'needs admin, ' : ''}not executed] ${c.purpose}`);
      }
    }
    if (predicted) {
      if (predicted.status === 'predicted') {
        lines.push(`gpu perf: predicted from anchor ${predicted.anchor} (inferred values, fidelity predicted)`);
        lines.push(
          table(
            predicted.metrics.map((m) => [
              m.field,
              `${m.value} ${m.unit}`,
              `${m.method} x${m.factor.toFixed(3)}`,
              `fidelity ${m.fidelity}, confidence ${m.confidence}`,
            ]),
          ),
        );
      } else {
        lines.push(`gpu perf: ${predicted.status}${predicted.note ? ` (${predicted.note})` : ''}`);
      }
    }
    for (const n of notes) lines.push(`note: ${n}`);
    ctx.out(lines.join('\n'));
    return 0;
  },
};
