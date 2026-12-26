/**
 * `devicelab perf plan <profile>`: the resource-shaping plan @devicelab/perf computes for a profile on a given host
 * (CPU throttle split, core confinement, memory limit, the Windows job object and the Linux cgroup scope, GPU clock
 * locks) and, for a GPU part whose values are inferred, the predicted GPU microbenchmark expectations. Everything is
 * data: no job object, scope or command is created or executed.
 *
 * `--calibration <file>` plans the CPU speed from a host calibration record (`devicelab perf calibrate`): the rate is
 * `host score / target score` per category on the same benchmark, so it also needs the target CPU's scores
 * (`--evidence <file>`, a `devicelab.cpu-evidence/1` document). Without target scores the CPU throttle stays
 * `unsupported` / `no-evidence`: nothing is extrapolated from clocks or core counts. `--verification <file>` is the
 * suite re-run under CDP throttling at the derived rate (`devicelab perf calibrate --throttle-rate <rate>`).
 *
 * `--doctor <file>` takes this host's facts from a `devicelab doctor --out <file>` result: cgroup delegation (Linux),
 * frequency-control access and elevation, and the host GPU when `--host-gpu` is not given. They apply to the plan for
 * the OS the doctor ran on; the other OS's plan keeps its "not checked" reasons. `--cap-mhz <MHz>` plans the CPU
 * speed as a frequency cap (plans/07 A3) instead of a quota and CDP throttle.
 */
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GpuPart } from '@devicelab/graphics';
import {
  type CalibratedRate,
  type CalibrationRecord,
  type CpuEvidence,
  type DoctorHostFacts,
  deriveCalibratedRate,
  type GpuClockPlan,
  type GpuDatasetRecord,
  type GpuVendor,
  type HostOs,
  type HostResources,
  hostFactsFromDoctor,
  type PerfPlanEntry,
  type PredictedMetric,
  type ProfileResources,
  parseCalibrationRecord,
  parseCpuEvidence,
  planGpuClocks,
  planResources,
  predictGpuPerf,
  type ResourcePlan,
  splitThrottle,
  type ThrottleSplit,
  withDoctorFacts,
} from '@devicelab/perf';
import { parseHostGpu } from 'devicelab';
import type { CliContext } from '../context.js';
import { UsageError } from '../context.js';
import { table } from '../format.js';
import { type Command, intFlag, profileArgument, readJsonFile, resolveForCommand, str } from './shared.js';

const usage =
  'devicelab perf plan <profile> [--host-cores n] [--host-memory-gb n] [--host-gpu vendor:device[:driver]] [--doctor <doctor-result>] [--cap-mhz <MHz>] [--calibration <record> [--evidence <target-scores>] [--verification <record>]] [--json]';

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

/** Reads a file flag (`--calibration`, `--evidence`, `--verification`): a usage error when given empty. */
function fileFlag(values: Record<string, unknown>, name: string): string | undefined {
  const v = values[name];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v === '') throw new UsageError(`--${name} needs a file path`);
  return v;
}

/** The planning facts of a `devicelab doctor --out <file>` result (a usage error when the file is not one). */
async function readDoctorFacts(ctx: CliContext, file: string): Promise<DoctorHostFacts> {
  const doc = await readJsonFile(path.resolve(ctx.cwd, file), 'doctor result');
  try {
    return hostFactsFromDoctor(doc);
  } catch (e) {
    throw new UsageError(`--doctor ${file}: ${(e as Error).message}; write one with devicelab doctor --out <file>`);
  }
}

async function readRecord(ctx: CliContext, file: string, what: string): Promise<CalibrationRecord> {
  return parseCalibrationRecord(await readJsonFile(path.resolve(ctx.cwd, file), what));
}

interface CalibrationInput {
  file: string;
  record: CalibrationRecord;
  evidence?: { file: string; value: CpuEvidence };
  verification?: { file: string; record: CalibrationRecord };
}

/** The profile's browser name and major version, for the record's browser check. */
function profileBrowserOf(v: Obj, partFiles: Record<string, { data?: unknown } | undefined>) {
  const section = isObj(v.browser) ? v.browser : {};
  const ref = typeof section.ref === 'string' ? section.ref : undefined;
  const part = ref && isObj(partFiles[ref]?.data) ? (partFiles[ref]?.data as Obj) : {};
  const merged: Obj = { ...part, ...section };
  const name = typeof merged.name === 'string' ? merged.name : undefined;
  if (!name) return undefined;
  const ver = typeof merged.version === 'string' || typeof merged.version === 'number' ? String(merged.version) : '';
  const major = /^(\d+)/.exec(ver)?.[1];
  return { name, ...(major ? { major: Number(major) } : {}) };
}

function calibrationLines(input: CalibrationInput, cal: CalibratedRate): string[] {
  const r = input.record;
  const f3 = (n: number) => n.toFixed(3);
  const lines = [
    `cpu calibration: record ${input.file} (${r.host.cpu}, ${r.browser.name} ${r.browser.version}, suite v${r.suite.version} scale ${r.suite.scale}, ${r.measuredPasses} runs, ${r.createdAt})`,
    `  target scores: ${input.evidence ? `${input.evidence.file} (${input.evidence.value.cpu}, ${input.evidence.value.entries.length} entries)` : 'none'}; verification: ${input.verification ? input.verification.file : 'none'}`,
  ];
  if (cal.status === 'unsupported') {
    lines.push(`  status unsupported (${cal.reason.code}: ${cal.reason.detail ?? ''})`);
  } else {
    lines.push(
      `  status ${cal.status}: rate ${f3(cal.rate)}${cal.interval ? `, ${Math.round(cal.confidence * 100)}% CI [${f3(cal.interval[0])}, ${f3(cal.interval[1])}]` : ', no interval'}${cal.reason ? ` (${cal.reason.code}: ${cal.reason.detail ?? ''})` : ''}`,
    );
    for (const c of Object.values(cal.categories)) {
      lines.push(
        `  ${c.category}: rate ${f3(c.rate)}${c.interval ? ` [${f3(c.interval[0])}, ${f3(c.interval[1])}]` : ''} from ${c.benchmark} (${c.method}, ${c.basis}: ${c.source})`,
      );
    }
    for (const n of cal.notes) lines.push(`  note: ${n}`);
  }
  for (const s of cal.skipped) lines.push(`  ${s.category}: no rate (${s.code}: ${s.detail})`);
  return lines;
}

/** The planned frequency-cap commands of one OS's plan (none unless `--cap-mhz`). */
function frequencyCapLines(plan: ResourcePlan): string[] {
  const fc = plan.frequencyCap;
  if (!fc) return [];
  return [
    `  frequency cap ${fc.appliedMHz} MHz${fc.cpus.length ? ` on cpus ${fc.cpus.join(',')}` : ' (machine-wide)'}: ${fc.commands.length} commands (needs admin, not executed)`,
    ...fc.commands.slice(0, 3).map((c) => `    ${c.argv.join(' ')}`),
    ...(fc.commands.length > 3 ? [`    ... ${fc.commands.length - 3} more (--json lists them with their undo)`] : []),
  ];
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
    calibration: { type: 'string' },
    evidence: { type: 'string' },
    verification: { type: 'string' },
    doctor: { type: 'string' },
    'cap-mhz': { type: 'string' },
  },
  async run(ctx, args, values) {
    const id = await profileArgument(ctx, args, values, usage);
    const hostCores = intFlag(values['host-cores'], 'host-cores', 1) ?? os.cpus().length;
    const hostMemoryGB =
      positiveNumber(values['host-memory-gb'], 'host-memory-gb') ?? Math.round((os.totalmem() / GIB) * 10) / 10;
    const doctorFile = fileFlag(values, 'doctor');
    const facts = doctorFile ? await readDoctorFacts(ctx, doctorFile) : undefined;
    const capMHz = positiveNumber(values['cap-mhz'], 'cap-mhz');
    const hostGpuSpec = str(values['host-gpu']);
    const hostGpu = hostGpuSpec === undefined ? (facts?.gpu ?? undefined) : parseHostGpu(hostGpuSpec);
    const calFile = fileFlag(values, 'calibration');
    const evidenceFile = fileFlag(values, 'evidence');
    const verificationFile = fileFlag(values, 'verification');
    if (!calFile && (evidenceFile || verificationFile)) {
      throw new UsageError('--evidence and --verification go with --calibration <record>');
    }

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

    // CPU speed: a fixed rate is planned as is; `calibrated` needs a calibration record (--calibration).
    const throttle = performance.cpuThrottle;
    const cpuPartId = cpuRef?.replace(/^cpu\//, '');
    let calInput: CalibrationInput | undefined;
    let calibration: CalibratedRate | undefined;
    if (calFile) {
      calInput = { file: calFile, record: await readRecord(ctx, calFile, 'calibration record') };
      if (evidenceFile) {
        const value = parseCpuEvidence(await readJsonFile(path.resolve(ctx.cwd, evidenceFile), 'CPU evidence'));
        if (cpuPartId !== undefined && value.cpu !== cpuPartId) {
          throw new UsageError(`--evidence is for CPU ${value.cpu}, the profile's CPU part is ${cpuPartId}`);
        }
        calInput.evidence = { file: evidenceFile, value };
      }
      if (verificationFile) {
        calInput.verification = {
          file: verificationFile,
          record: await readRecord(ctx, verificationFile, 'verification record'),
        };
      }
      const profileBrowser = profileBrowserOf(v, partFiles);
      calibration = deriveCalibratedRate(
        calInput.record,
        calInput.evidence?.value ?? { schema: 'devicelab.cpu-evidence/1', cpu: cpuPartId ?? 'unknown', entries: [] },
        {
          ...(calInput.verification ? { verification: calInput.verification.record } : {}),
          ...(profileBrowser ? { profileBrowser } : {}),
        },
      );
    }
    let cpuMode: ProfileResources['cpu'];
    let split: ThrottleSplit | undefined;
    let splitRate: number | undefined;
    if (typeof throttle === 'number') {
      splitRate = throttle;
      cpuMode = { mode: 'rate', rate: throttle };
      split = splitThrottle(throttle, CDP_SHARE);
      if (calibration)
        notes.push(`profile fixes performance.cpuThrottle at ${throttle}: the calibration is shown, not applied`);
    } else if (calibration && calInput) {
      cpuMode = { mode: 'calibrated', calibration, calibrationRecord: calInput.file };
      if (calibration.status !== 'unsupported' && calibration.rate >= 1) {
        splitRate = calibration.rate;
        split = splitThrottle(calibration.rate, CDP_SHARE);
      }
      if (throttle !== 'calibrated') {
        notes.push(
          `profile sets performance.cpuThrottle ${throttle === undefined ? '(unset)' : String(throttle)}; --calibration plans it as calibrated`,
        );
      }
    } else if (throttle === 'calibrated') {
      cpuMode = { mode: 'calibrated' };
      notes.push('performance.cpuThrottle is calibrated: the rate comes from a calibration run on the host');
    } else {
      cpuMode = { mode: 'none' };
      if (throttle === undefined) notes.push('profile sets no performance.cpuThrottle: no CPU throttle planned');
    }
    if (capMHz !== undefined) {
      // plans/07 A3: the frequency cap replaces the quota and CDP throttle as the CPU speed technique.
      cpuMode = {
        ...(cpuMode ?? {}),
        mode: cpuMode?.mode === 'calibrated' ? 'calibrated' : 'rate',
        technique: 'frequency-cap',
        capMHz,
      };
      split = undefined;
      splitRate = undefined;
    }
    if (facts) {
      notes.push(
        `doctor result ${doctorFile} (${facts.os}${facts.createdAt ? `, ${facts.createdAt}` : ''}) applies to the ${facts.os} plan`,
      );
      if (hostGpuSpec === undefined && facts.gpu) notes.push('host GPU from the doctor result');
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
        plans[hostOs] = planResources(resources, withDoctorFacts(host, facts), { sessionId: res.id });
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
              ...(facts?.admin === undefined ? {} : { admin: facts.admin }),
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
      doctor: facts ? { file: doctorFile, ...facts } : null,
    };
    if (ctx.flags.json) {
      ctx.json({
        profile: res.id,
        executed: false,
        host,
        resources: resources ?? null,
        cpuThrottle: split ? { rate: splitRate, cdpShare: CDP_SHARE, ...split } : null,
        calibration:
          calInput && calibration
            ? {
                record: calInput.file,
                evidence: calInput.evidence?.file ?? null,
                verification: calInput.verification?.file ?? null,
                applied: typeof throttle !== 'number',
                derived: calibration,
              }
            : null,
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
    if (calInput && calibration) lines.push(...calibrationLines(calInput, calibration));
    if (split) {
      const shown = typeof throttle === 'number' ? String(throttle) : `calibrated ${(splitRate ?? 0).toFixed(3)}`;
      lines.push(
        `cpu throttle: rate ${shown} = quota x${split.quotaRate.toFixed(3)} * CDP x${split.cdpRate.toFixed(3)} (CDP share ${CDP_SHARE})`,
      );
    } else if (capMHz !== undefined) {
      lines.push(`cpu speed: frequency cap ${capMHz} MHz (plans/07 A3; replaces the quota and CDP throttle)`);
    } else if (cpuMode?.mode === 'calibrated' && calibration) {
      lines.push(
        `cpu throttle: calibrated, ${calibration.status === 'unsupported' ? `unsupported (${calibration.reason.code})` : `host slower than the target (rate ${calibration.rate.toFixed(3)} < 1): not throttled`}`,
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
      lines.push(...frequencyCapLines(plans.windows));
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
      lines.push(...frequencyCapLines(plans.linux));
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
