/**
 * Performance shaping for `launch()`, from @devicelab/perf (plans/07-performance.md, plans/04-full-engine.md section 11):
 * - the resource-shaping plan (cores, memory, CPU throttle split between the job object / cgroup and CDP, disk) for
 *   the planning host;
 * - the GPU clock lock as planned vendor commands (they need Administrator or root; never executed here);
 * - for an inferred profile GPU (a dataset part scaled from an anchor card), the predicted GPU microbenchmark
 *   expectations, whose fidelity is `predicted` (ADR 0010 section 5).
 *
 * Nothing in this module runs a command or changes the system: every `PlannedCommand` has `executed: false`. Host
 * facts come from what launch already knows (the planning host, `node:os`); inputs nobody supplied (core-type sets,
 * cgroup delegation, elevation, the session disk) are left undefined so the plan marks them `unknown-input`.
 */
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HostInfo } from '@devicelab/full';
import {
  type GpuClockHost,
  type GpuClockPlan,
  type GpuClockTarget,
  type GpuDatasetRecord,
  type GpuVendor,
  type HostOs,
  type HostResources,
  type PerfPlanEntry,
  type PlannedCommand,
  type PredictedMetric,
  type ProfileResources,
  planGpuClocks,
  planResources,
  predictGpuPerf,
  type ResourcePlan,
} from '@devicelab/perf';
import type { Resolution } from '@devicelab/profiles';
import { type Basis, fidelityOf, type ReportEntry, type ReportStatus } from '@devicelab/schema';
import { reportBasis } from './report.js';

const GIB = 1024 ** 3;

/** Host facts the perf plan was made with; `unknown` lists the inputs nobody supplied. */
export interface PerfHostFacts {
  os: string;
  logicalProcessors: number;
  memoryGB: number;
  /** Where each value came from: a launch option, the planning host, or `node:os` on this machine. */
  sources: Record<string, 'option' | 'planning-host' | 'node:os'>;
  gpu?: { vendorId: string; deviceId: string };
  /** Elevation of the agent that would run the GPU commands; undefined when unchecked. */
  admin?: boolean;
  unknown: string[];
}

/** The GPU prediction: anchor and target records and the predicted metrics (all `inferred`, fidelity `predicted`). */
export interface GpuPerfPrediction {
  anchor: string;
  target: string;
  metrics: PredictedMetric[];
}

export interface PerformancePlan {
  kind: 'devicelab-performance-plan';
  host: PerfHostFacts;
  /** The resource container plan; absent when the host OS has no resource-shaping technique here. */
  resources?: ResourcePlan;
  gpuClocks?: GpuClockPlan;
  gpuPerf?: GpuPerfPrediction;
  /** Every planned command (scope creation, GPU clock locks). None is executed by devicelab. */
  commands: PlannedCommand[];
  /** Plan entries in the ADR 0010 vocabulary, one per shaped field. */
  entries: PerfPlanEntry[];
  notes: string[];
}

/** Host options launch accepts beyond @devicelab/full's `HostInfo`. */
export interface PerfHostOptions {
  memoryGB?: number;
  admin?: boolean;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const posNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;

function hostOs(name: string): HostOs | undefined {
  if (name === 'windows' || name === 'linux' || name === 'macos') return name;
  return undefined;
}

const VENDORS: Record<string, GpuVendor> = {
  '0x10de': 'nvidia',
  '0x1002': 'amd',
  '0x8086': 'intel',
  '0x106b': 'apple',
};
const vendorOf = (pciVendor: unknown): GpuVendor =>
  (typeof pciVendor === 'string' && VENDORS[pciVendor.toLowerCase()]) || 'other';

/** The profile's resource requests (plans/07 B2, C2, A2) from the resolved profile. */
export function profileResources(value: Obj): { resources: ProfileResources; notes: string[] } {
  const notes: string[] = [];
  const cpu = obj(value.cpu) ?? {};
  const memory = obj(value.memory) ?? {};
  const performance = obj(value.performance) ?? {};
  const threads = posNum(cpu.threads);
  const logical = posNum(cpu.enforceCores) ?? posNum(cpu.hardwareConcurrency) ?? threads ?? 1;
  const resources: ProfileResources = { logicalProcessors: logical };
  const hybrid = obj(cpu.hybrid);
  const eCores = posNum(hybrid?.efficiency);
  if (hybrid && eCores !== undefined && threads !== undefined) {
    if (logical === threads) {
      // Part data counts cores; E-cores have one thread each, so the rest of the threads are on P-cores.
      resources.coreTypes = { performance: threads - eCores, efficiency: eCores };
    } else {
      notes.push(
        `cpu: the part has a P/E split for ${threads} threads but ${logical} logical processors are enforced; no core-type split planned`,
      );
    }
  }
  const enforceGB = posNum(memory.enforceGB);
  if (enforceGB !== undefined) resources.enforceGB = enforceGB;
  const throttle = performance.cpuThrottle;
  if (throttle === 'calibrated') resources.cpu = { mode: 'calibrated' };
  else if (typeof throttle === 'number') resources.cpu = { mode: 'rate', rate: throttle };
  return { resources, notes };
}

/** Facts about the planning host: launch's `host` option, then the detected platform, then `node:os`. */
export function perfHostFacts(host: HostInfo, extra: PerfHostOptions = {}): PerfHostFacts {
  const sources: PerfHostFacts['sources'] = { os: 'planning-host' };
  const logical = host.logicalCpus ?? os.availableParallelism();
  sources.logicalProcessors = host.logicalCpus === undefined ? 'node:os' : 'planning-host';
  const memoryGB = extra.memoryGB ?? Math.round((os.totalmem() / GIB) * 10) / 10;
  sources.memoryGB = extra.memoryGB === undefined ? 'node:os' : 'option';
  const unknown = ['cpuSets'];
  if (host.os === 'linux') unknown.push('cgroupDelegation', 'ioDevice');
  if (host.os === 'windows') unknown.push('ioVolume');
  if (extra.admin === undefined) unknown.push('admin');
  if (host.gpu === undefined) unknown.push('gpu');
  const facts: PerfHostFacts = { os: host.os, logicalProcessors: logical, memoryGB, sources, unknown };
  if (host.gpu) {
    facts.gpu = { vendorId: host.gpu.vendorId, deviceId: host.gpu.deviceId };
    sources.gpu = 'planning-host';
  }
  if (extra.admin !== undefined) {
    facts.admin = extra.admin;
    sources.admin = 'option';
  }
  return facts;
}

const PREDICTED_PREFIX = 'performance.gpu.predicted';

/** Reads the GPU dataset record file a provenance record path names (`research/.../x.json#id`). */
async function loadRecords(file: string, roots: string[]): Promise<GpuDatasetRecord[] | undefined> {
  for (const root of roots) {
    try {
      const doc = JSON.parse(await readFile(path.resolve(root, file), 'utf8')) as { records?: GpuDatasetRecord[] };
      if (Array.isArray(doc.records)) return doc.records;
    } catch {
      // try the next root
    }
  }
  return undefined;
}

interface GpuPartInfo {
  ref: string;
  id: string;
  meta: Obj;
  provenance: Obj;
}

function gpuPart(resolution: Resolution): GpuPartInfo | undefined {
  const part = resolution.resolved.parts.find((p) => p.kind === 'gpu');
  if (!part) return undefined;
  const file = obj((resolution.resolved.partFiles as Record<string, unknown> | undefined)?.[part.ref]);
  return { ref: part.ref, id: part.id, meta: obj(file?.meta) ?? {}, provenance: obj(file?.provenance) ?? {} };
}

/** Whether the profile GPU part is inferred (scaled from an anchor card, no measured values of its own). */
function isInferredGpu(meta: Obj): boolean {
  const counts = obj(meta.counts);
  const inferred = typeof counts?.inferred === 'number' ? counts.inferred : 0;
  const measured = typeof counts?.measured === 'number' ? counts.measured : 0;
  return typeof meta.anchor === 'string' || (inferred > 0 && measured === 0);
}

/** `research/...json#record-id` of the GPU part's spec values, from the part file's provenance. */
function specRecord(part: GpuPartInfo): { file: string; id: string } | undefined {
  const entry = obj(part.provenance['data.specs.fp32Tflops']) ?? obj(part.provenance['data.specs']);
  const m = typeof entry?.record === 'string' ? /^(research\/[^#]+\.json)#(.+)$/.exec(entry.record) : null;
  return m?.[1] && m[2] ? { file: m[1], id: m[2] } : undefined;
}

async function predictedGpu(
  part: GpuPartInfo,
  specs: Obj,
  roots: string[],
): Promise<{ prediction?: GpuPerfPrediction; entries: PerfPlanEntry[] }> {
  const anchorId = typeof part.meta.anchor === 'string' ? part.meta.anchor : undefined;
  const rec = specRecord(part);
  const missing = (detail: string): { entries: PerfPlanEntry[] } => ({
    entries: [
      {
        field: PREDICTED_PREFIX,
        requested: { gpu: part.ref, anchor: anchorId },
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: { code: 'unknown-input', detail },
        basis: 'inferred',
      },
    ],
  });
  if (!anchorId) return missing(`GPU part ${part.ref} names no anchor record`);
  if (!rec) return missing(`GPU part ${part.ref} names no dataset record for its specs`);
  const records = await loadRecords(rec.file, roots);
  const anchor = records?.find((r) => r.id === anchorId);
  if (!anchor) return missing(`anchor record ${anchorId} not found in ${rec.file}`);
  const target: GpuDatasetRecord = {
    id: rec.id,
    fields: {
      'spec.fp32Tflops': { value: specs.fp32Tflops },
      'spec.memoryBandwidthGBs': { value: specs.memoryBandwidthGBs },
      'spec.pixelFillGpixs': { value: specs.pixelFillGpixs },
    },
  };
  const metrics = predictGpuPerf(anchor, target);
  if (metrics.length === 0) return missing(`no perf.* metric of ${anchorId} could be scaled to ${target.id}`);
  const entries: PerfPlanEntry[] = metrics.map((m) => ({
    field: `${PREDICTED_PREFIX}.${m.field.replace(/^perf\./, '')}`,
    requested: m.value,
    mechanism: 'data',
    via: `model:${m.method}`,
    expected: 'reported',
    basis: 'inferred',
    note: `${m.unit}; ${m.method} factor ${m.factor.toFixed(3)} from anchor ${anchorId}; confidence ${m.confidence}; a prediction, not a measurement`,
    sources: m.basis,
  }));
  return { prediction: { anchor: anchorId, target: target.id, metrics }, entries };
}

function gpuClocks(
  part: GpuPartInfo,
  gpu: Obj,
  specs: Obj,
  facts: PerfHostFacts,
  basis: Basis,
): { plan?: GpuClockPlan; entry: PerfPlanEntry } {
  const pci = obj(gpu.pci) ?? {};
  const base = posNum(specs.baseClockGHz);
  const boost = posNum(specs.boostClockGHz);
  const target: GpuClockTarget = { vendor: vendorOf(pci.vendor), model: part.id, basis };
  if (base !== undefined && boost !== undefined) target.gpuClockMHz = [base * 1000, boost * 1000];
  const tgp = posNum(specs.tgpW);
  if (tgp !== undefined) target.powerLimitW = tgp;
  if (!facts.gpu) {
    return {
      entry: {
        field: 'performance.gpu.clocks',
        requested: { gpuClockMHz: target.gpuClockMHz, powerLimitW: target.powerLimitW },
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: { code: 'unknown-input', detail: 'host GPU not given (launch option host.gpu)' },
        basis,
      },
    };
  }
  const sameDevice =
    facts.gpu.vendorId.toLowerCase() === String(pci.vendor ?? '').toLowerCase() &&
    facts.gpu.deviceId.toLowerCase() === String(pci.device ?? '').toLowerCase();
  const host: GpuClockHost = {
    vendor: vendorOf(facts.gpu.vendorId),
    model: sameDevice ? part.id : `pci ${facts.gpu.vendorId}:${facts.gpu.deviceId}`,
    ...(facts.admin === undefined ? {} : { admin: facts.admin }),
  };
  const plan = planGpuClocks(target, host);
  const entry: PerfPlanEntry = { ...plan.entry };
  if (target.gpuClockMHz && plan.commands.length > 0) {
    const caveat = 'clock range from the public base/boost spec, not a MotionMark device measurement (plans/07 E1)';
    entry.note = entry.note ? `${entry.note}; ${caveat}` : caveat;
  }
  return { plan: { ...plan, entry }, entry };
}

export interface PlanPerformanceInput {
  resolution: Resolution;
  host: HostInfo;
  hostExtra?: PerfHostOptions;
  /** Directories record paths (`research/...`) are resolved against, in order. */
  roots: string[];
  sessionId?: string;
}

/** Plans performance shaping for a launch. Pure apart from reading the GPU dataset record file. */
export async function planPerformance(input: PlanPerformanceInput): Promise<PerformancePlan> {
  const { resolution } = input;
  const value = (obj(resolution.resolved.value) ?? {}) as Obj;
  const facts = perfHostFacts(input.host, input.hostExtra);
  const { resources: wanted, notes } = profileResources(value);
  const entries: PerfPlanEntry[] = [];
  const commands: PlannedCommand[] = [];
  const out: PerformancePlan = { kind: 'devicelab-performance-plan', host: facts, commands, entries, notes };

  const osName = hostOs(facts.os);
  if (osName) {
    const hostRes: HostResources = { os: osName, logicalProcessors: facts.logicalProcessors, memoryGB: facts.memoryGB };
    const resources = planResources(wanted, hostRes, { sessionId: input.sessionId ?? 'planned' });
    out.resources = resources;
    entries.push(...resources.entries);
    if (resources.linux) commands.push(resources.linux.command);
  } else {
    notes.push(`resources: no resource-shaping technique for host OS ${facts.os}`);
  }

  const part = gpuPart(resolution);
  const gpu = obj(value.gpu) ?? {};
  const specs = obj(gpu.specs) ?? {};
  const performance = obj(value.performance) ?? {};
  if (part && performance.gpuClock === 'locked') {
    const { plan, entry } = gpuClocks(
      part,
      gpu,
      specs,
      facts,
      reportBasis(resolution, 'gpu.specs.boostClockGHz').basis,
    );
    if (plan) {
      out.gpuClocks = plan;
      commands.push(...plan.commands);
    }
    entries.push(entry);
  }
  if (part && isInferredGpu(part.meta)) {
    const { prediction, entries: perfEntries } = await predictedGpu(part, specs, input.roots);
    if (prediction) out.gpuPerf = prediction;
    entries.push(...perfEntries);
  }
  return out;
}

/** Profile path behind each perf report field, for the basis lookup. */
const PROFILE_PATH: Record<string, string> = {
  'performance.cores': 'cpu.enforceCores',
  'memory.enforceGB': 'memory.enforceGB',
  'memory.swapGB': 'memory.enforceGB',
  'performance.cpuThrottle': 'performance.cpuThrottle',
  'performance.gpu.clocks': 'gpu.specs.boostClockGHz',
};

export type PerfPhase = 'planned' | 'session';

/**
 * Report entries for the perf plan. Planned `exact` and `close` are `approximate` / `no-evidence` (nothing is read
 * back); in a session, host-mechanism entries are `unsupported` / `not-applied`, because launch() never executes the
 * resource-shaping or clock commands (a grid agent does). Predicted GPU metrics are `reported` in both phases.
 */
export function perfReportEntries(
  plan: PerformancePlan,
  resolution: Resolution,
  phase: PerfPhase,
): Record<string, ReportEntry> {
  const out: Record<string, ReportEntry> = {};
  for (const e of plan.entries) {
    let basis: Basis = e.basis ?? reportBasis(resolution, PROFILE_PATH[e.field] ?? e.field).basis;
    if (basis === 'none' && e.requested !== undefined) basis = 'authored';
    let status: ReportStatus = e.expected;
    let reason = e.reason;
    let mechanism = e.mechanism;
    if (e.mechanism === 'host' && phase === 'session' && e.expected !== 'unsupported') {
      status = 'unsupported';
      mechanism = 'none';
      reason = { code: 'not-applied', detail: 'launch() plans resource shaping but never executes it' };
    } else if (status === 'exact' || status === 'close') {
      status = 'approximate';
      reason = { code: 'no-evidence' };
    }
    if (status === 'unsupported') mechanism = 'none';
    const r: ReportEntry = {
      requested: e.requested,
      expected: e.expected,
      status,
      mechanism,
      mechanismDetail: e.via,
      basis,
      fidelity: fidelityOf(status, basis),
    };
    if (e.mechanism === 'host') r.delegatedTo = 'grid agent (plans/04 section 11)';
    if (e.applied !== undefined) r.applied = e.applied;
    if (reason) r.reason = reason;
    if (e.note) r.note = e.note;
    if (e.sources?.length) r.sources = [...e.sources];
    if (e.mechanism === 'data') r.dataStatus = 'unverified';
    out[e.field] = r;
  }
  return out;
}
