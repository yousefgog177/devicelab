/**
 * Performance shaping for `launch()`, from @devicelab/perf (plans/07-performance.md, plans/04-full-engine.md section 11):
 * - the resource-shaping plan (cores, memory, CPU throttle split between the job object / cgroup and CDP, disk) for
 *   the planning host;
 * - the GPU clock lock as planned vendor commands (they need Administrator or root; never executed here);
 * - for an inferred profile GPU (a dataset part scaled from an anchor card), the predicted GPU microbenchmark
 *   expectations, whose fidelity is `predicted` (ADR 0010 section 5).
 *
 * Nothing in this module runs a command or changes the system by default: every `PlannedCommand` has
 * `executed: false`. With launch's opt-in `perf: { apply: true }`, {@link perfContainer} starts the browser inside the
 * plan's resource container and the report carries the read-back per limit: on Windows the job object (cores, memory,
 * CPU rate cap) through @devicelab/perf's `prepareWindowsJob` (assignment by PID is the fallback); on Linux a cgroup v2
 * scope (a transient systemd user scope, or a child cgroup of a delegated subtree) through `prepareLinuxScope`, or
 * `unsupported` with the host's reason when neither is available. Host facts come from what launch already knows (the
 * planning host, `node:os`); inputs nobody supplied (core-type sets, cgroup delegation, elevation, the session disk)
 * are left undefined so the plan marks them `unknown-input`.
 */
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { type BrowserProcess, type HostInfo, nodeLauncher, type ResourceContainer } from '@devicelab/full';
import {
  DELEGATION_UNCHECKED,
  type GpuClockHost,
  type GpuClockPlan,
  type GpuClockTarget,
  type GpuDatasetRecord,
  type GpuVendor,
  type HostOs,
  type HostResources,
  type JobLimitResult,
  type JobTreeCheck,
  type JobVia,
  type LaunchedProcess,
  type LinuxHostDetection,
  type LinuxScopeHandle,
  type LinuxScopeMechanism,
  type LinuxScopeOptions,
  type PerfPlanEntry,
  type PlannedCommand,
  type PredictedMetric,
  type PreparedLinuxScope,
  type PreparedWindowsJob,
  type ProfileResources,
  planGpuClocks,
  planResources,
  predictGpuPerf,
  prepareLinuxScope,
  prepareWindowsJob,
  type ResourcePlan,
  type WindowsJobHandle,
  type WindowsJobOptions,
} from '@devicelab/perf';
import type { Resolution } from '@devicelab/profiles';
import { type Basis, type EvidenceRecord, fidelityOf, type ReportEntry, type ReportStatus } from '@devicelab/schema';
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
export function profileResources(
  value: Obj,
  hostLogicalProcessors?: number,
): { resources: ProfileResources; notes: string[]; logicalFromProfile: boolean } {
  const notes: string[] = [];
  const cpu = obj(value.cpu) ?? {};
  const memory = obj(value.memory) ?? {};
  const performance = obj(value.performance) ?? {};
  const threads = posNum(cpu.threads);
  const given = posNum(cpu.enforceCores) ?? posNum(cpu.hardwareConcurrency) ?? threads;
  // A profile without a logical processor count keeps the host's: nothing is confined, nothing is overridden.
  const logical = given ?? hostLogicalProcessors ?? 1;
  if (given === undefined)
    notes.push("cpu: the profile gives no logical processor count; the host's stays (no confinement, no override)");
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
  return { resources, notes, logicalFromProfile: given !== undefined };
}

/** Perf entries that state a profile CPU count; left out when the profile has none (it would be invented). */
const CPU_COUNT_FIELDS = new Set(['cpu.hardwareConcurrency', 'performance.cores']);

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
  const { resources: wanted, notes, logicalFromProfile } = profileResources(value, facts.logicalProcessors);
  const entries: PerfPlanEntry[] = [];
  const commands: PlannedCommand[] = [];
  const out: PerformancePlan = { kind: 'devicelab-performance-plan', host: facts, commands, entries, notes };

  const osName = hostOs(facts.os);
  if (osName) {
    const hostRes: HostResources = { os: osName, logicalProcessors: facts.logicalProcessors, memoryGB: facts.memoryGB };
    const resources = planResources(wanted, hostRes, { sessionId: input.sessionId ?? 'planned' });
    out.resources = resources;
    entries.push(...resources.entries.filter((e) => logicalFromProfile || !CPU_COUNT_FIELDS.has(e.field)));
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

/** What launch's opt-in executor (`perf: { apply: true }`) did for the session. */
export interface PerfApplied {
  /** Windows: the job handle with one result per limit; undefined when the browser process had no PID. */
  job?: WindowsJobHandle;
  /** Linux: the cgroup handle with one result per limit. */
  scope?: LinuxScopeHandle;
  /** ISO time of the assignment. */
  at?: string;
  /** Why the browser was not started inside the job or cgroup (it was started normally instead). */
  launchFallback?: string;
}

/** The handle of whichever executor ran (the Windows job or the Linux cgroup). */
const executorHandle = (applied: PerfApplied | undefined): WindowsJobHandle | LinuxScopeHandle | undefined =>
  applied?.job ?? applied?.scope;

/** Report fields a job limit (or the Linux cgroup scope) serves; other host entries (GPU clocks) are not applied. */
const JOB_FIELDS = new Set(['performance.cores', 'memory.enforceGB', 'performance.cpuThrottle', 'storage.throughput']);

/** Evidence id of one applied limit (`ev_perf_affinity`, `ev_perf_job-memory`, ...). */
const evidenceId = (r: JobLimitResult) => `ev_perf_${r.limit}`;

/**
 * Evidence records for the applied limits: one per limit the executor set and read back (`match` false for a
 * read-back mismatch). Entries cite them by id; an entry is `exact` only with a matching record (ADR 0010 section 4).
 */
export function perfEvidence(applied: PerfApplied | undefined, profileHash?: string): EvidenceRecord[] {
  const job = executorHandle(applied);
  if (!job) return [];
  const linux = applied?.job === undefined;
  return job.results
    .filter((r) => r.observed !== undefined && r.status !== 'unsupported')
    .map((r) => ({
      id: evidenceId(r),
      kind: 'probe' as const,
      subject: r.field,
      ...(profileHash === undefined ? {} : { profileHash }),
      engineConfig: {
        executor: linux ? '@devicelab/perf prepareLinuxScope' : '@devicelab/perf applyWindowsJob',
        via: r.via,
      },
      realms: [linux ? 'host:cgroup' : 'host:job-object'],
      expected: r.requested,
      observed: r.observed,
      match: r.status === 'exact',
      ...(applied?.at === undefined ? {} : { at: applied.at }),
    }));
}

/** The session status of a job-served entry from the executor's per-limit results. */
function appliedStatus(
  e: PerfPlanEntry,
  applied: PerfApplied,
): Pick<ReportEntry, 'status' | 'reason' | 'observed' | 'evidence' | 'verifiedBy' | 'note' | 'deviation'> {
  const handle = executorHandle(applied);
  if (!handle) {
    return {
      status: 'unsupported',
      reason: { code: 'not-applied', detail: 'perf.apply: the browser process has no PID; no job was applied' },
    };
  }
  const linux = applied.job === undefined;
  const results = handle.results.filter((r) => r.field === e.field);
  if (results.length === 0) {
    return {
      status: 'unsupported',
      reason: { code: 'not-applied', detail: 'perf.apply: the plan has no job limit the executor can apply here' },
    };
  }
  const failed = results.find((r) => r.status === 'unsupported');
  if (failed) return { status: 'unsupported', ...(failed.reason ? { reason: failed.reason } : {}) };
  const evidence = results.filter((r) => r.observed !== undefined).map(evidenceId);
  const observed =
    results.length === 1 ? results[0]?.observed : Object.fromEntries(results.map((r) => [r.limit, r.observed]));
  const proof = {
    ...(observed === undefined ? {} : { observed }),
    ...(evidence.length ? { evidence, verifiedBy: ['probe' as const] } : {}),
  };
  const off = results.find((r) => r.status === 'approximate');
  if (off) {
    const deviation = off.outside?.length
      ? `${off.limit}: set and read back as requested, but ${off.reason?.detail}`
      : `${off.limit}: set ${JSON.stringify(off.requested)}, read back ${JSON.stringify(off.observed)}`;
    return { status: 'approximate', ...(off.reason ? { reason: off.reason } : {}), ...proof, deviation };
  }
  const what = linux ? 'cgroup' : 'job';
  const notes = [
    ...results.map((r) => r.note).filter((n): n is string => Boolean(n)),
    ...(e.via.endsWith('+cdp')
      ? [
          `the ${linux ? 'cgroup cpu.max quota' : 'job CPU rate cap'} is set and read back; the CDP half (Emulation.setCPUThrottlingRate) is the engine`,
        ]
      : []),
  ];
  const cdp = notes.length ? { note: notes.join('; ') } : {};
  // The plan could not know whether the cgroup controllers are delegated; the read-back that matched answers it.
  const planned: ReportStatus =
    linux && e.reason?.code === 'unknown-input' && e.reason.detail === DELEGATION_UNCHECKED
      ? e.requested === 'calibrated'
        ? 'close'
        : 'exact'
      : e.expected;
  if (planned === 'exact') return { status: 'exact', ...proof, ...cdp };
  if (planned === 'close') {
    return {
      status: 'approximate',
      reason: {
        code: 'no-evidence',
        detail: `the ${what} limit is set and read back; the calibrated bound is not measured in this session`,
      },
      ...proof,
      ...cdp,
    };
  }
  return { status: planned, ...(e.reason ? { reason: e.reason } : {}), ...proof, ...cdp };
}

/**
 * Report entries for the perf plan. Planned `exact` and `close` are `approximate` / `no-evidence` (nothing is read
 * back). In a session, host-mechanism entries are `unsupported` / `not-applied`, because launch() does not execute the
 * resource-shaping or clock commands by default (a grid agent does), unless `applied` is given (launch option
 * `perf: { apply: true }`): then the cores, memory, CPU rate and disk entries take the executor's per-limit results
 * (the Windows job or the Linux cgroup),
 * `exact` only when the planned status is `exact` and the read-back matched (with an `ev_perf_*` evidence id, see
 * {@link perfEvidence}). Predicted GPU metrics are `reported` in both phases.
 */
export function perfReportEntries(
  plan: PerformancePlan,
  resolution: Resolution,
  phase: PerfPhase,
  applied?: PerfApplied,
): Record<string, ReportEntry> {
  const out: Record<string, ReportEntry> = {};
  for (const e of plan.entries) {
    let basis: Basis = e.basis ?? reportBasis(resolution, PROFILE_PATH[e.field] ?? e.field).basis;
    if (basis === 'none' && e.requested !== undefined) basis = 'authored';
    let status: ReportStatus = e.expected;
    let reason = e.reason;
    let mechanism = e.mechanism;
    let extra: Partial<ReportEntry> = {};
    const executed = applied !== undefined && phase === 'session' && JOB_FIELDS.has(e.field);
    if (executed && e.mechanism === 'host' && e.expected !== 'unsupported') {
      const a = appliedStatus(e, applied);
      status = a.status;
      reason = a.reason;
      extra = {
        ...(a.observed === undefined ? {} : { observed: a.observed }),
        ...(a.evidence ? { evidence: a.evidence } : {}),
        ...(a.verifiedBy ? { verifiedBy: a.verifiedBy } : {}),
        ...(a.note ? { note: a.note } : {}),
        ...(a.deviation ? { deviation: a.deviation } : {}),
      };
    } else if (e.mechanism === 'host' && phase === 'session' && e.expected !== 'unsupported') {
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
    if (e.mechanism === 'host' && !executed) r.delegatedTo = 'grid agent (plans/04 section 11)';
    if (e.applied !== undefined) r.applied = e.applied;
    if (reason) r.reason = reason;
    if (e.note) r.note = e.note;
    if (e.sources?.length) r.sources = [...e.sources];
    if (e.mechanism === 'data') r.dataStatus = 'unverified';
    Object.assign(r, extra);
    if (e.note && extra.note) r.note = `${e.note}; ${extra.note}`;
    out[e.field] = r;
  }
  return out;
}

/** The executor summary the report document carries next to the plan (`performanceApplied`). */
export interface PerfAppliedSummary {
  requested: true;
  applied: boolean;
  /** Which executor ran: the Windows job object or the Linux cgroup. */
  executor?: 'windows-job' | 'linux-cgroup';
  pid?: number;
  /** Linux: how the browser got into a cgroup (a transient systemd user scope, or a child of a delegated cgroup). */
  mechanism?: LinuxScopeMechanism;
  /** Linux: the transient scope unit. */
  unit?: string;
  /** Linux: the browser's cgroup. */
  cgroup?: string;
  /** Linux: what the host offers (cgroup v2, user manager, delegated controllers). */
  linuxHost?: LinuxHostDetection;
  /** How the browser got into the job: created inside it (`job-list`, `suspended-assign`) or assigned by PID. */
  via?: JobVia;
  results: JobLimitResult[];
  children?: WindowsJobHandle['children'];
  /** The membership check of the browser's process tree (run before the session closes). */
  check?: JobTreeCheck;
  elevated?: boolean;
  lifetime?: WindowsJobHandle['lifetime'];
  killOnJobClose?: false;
  notes: string[];
}

export function perfAppliedSummary(applied: PerfApplied): PerfAppliedSummary {
  const scope = applied.job ? undefined : applied.scope;
  if (scope) {
    return {
      requested: true,
      applied: scope.applied,
      executor: 'linux-cgroup',
      pid: scope.pid,
      ...(scope.mechanism ? { mechanism: scope.mechanism } : {}),
      ...(scope.unit ? { unit: scope.unit } : {}),
      ...(scope.cgroup ? { cgroup: scope.cgroup } : {}),
      results: scope.results.map((r) => ({ ...r })),
      ...(scope.check ? { check: structuredClone(scope.check) } : {}),
      ...(scope.host ? { linuxHost: structuredClone(scope.host) } : {}),
      lifetime: scope.lifetime,
      notes: [...scope.notes],
    };
  }
  const job = applied.job;
  if (!job) return { requested: true, applied: false, results: [], notes: ['the browser process has no PID'] };
  return {
    requested: true,
    applied: job.applied,
    executor: 'windows-job',
    pid: job.pid,
    ...(job.via ? { via: job.via } : {}),
    results: job.results.map((r) => ({ ...r })),
    ...(job.children ? { children: job.children } : {}),
    ...(job.check ? { check: structuredClone(job.check) } : {}),
    ...(job.elevated === undefined ? {} : { elevated: job.elevated }),
    lifetime: job.lifetime,
    killOnJobClose: job.killOnJobClose,
    notes: [...job.notes],
  };
}

/** A process the job helper started, as @devicelab/full's session expects it. */
function browserProcess(p: LaunchedProcess): BrowserProcess {
  const lines = createInterface({ input: p.stderr });
  return {
    pid: p.pid,
    ...(p.pipe ? { pipe: p.pipe } : {}),
    onStderrLine: (cb) => {
      lines.on('line', cb);
    },
    exited: p.exited,
    kill: () => p.kill(),
  };
}

/** Options of the opt-in executors: the Windows job helper's, and the Linux cgroup executor's under `linux`. */
export interface PerfExecutorOptions extends WindowsJobOptions {
  linux?: LinuxScopeOptions;
}

/**
 * The resource container launch passes to @devicelab/full's session when `perf: { apply: true }`. The executor for the
 * plan's host starts now (the Windows job helper compiles; the Linux executor detects cgroup v2, the user manager and
 * delegation); launch awaits `ready` before the session starts the browser.
 *
 * Windows: the container's launcher has the helper create the browser suspended inside the job (stdio and the
 * debugging pipe passed through), so every child process inherits the job; when that fails, or when the session was
 * given a launcher of its own, the browser is started normally and `assign(pid)` applies the job by PID (children that
 * already existed are assigned when they can be).
 *
 * Linux: the container's launcher starts the browser through `systemd-run --user --scope` (or `/bin/sh` moving itself
 * into a child cgroup of a delegated subtree before exec), so every child process is in the cgroup. When no mechanism
 * is available, or the start fails, the browser is started normally and its entries are `unsupported` with the reason
 * (`host-limited`: cgroup v1, no user manager and no delegated subtree; `not-applied`: the start failed, or the session
 * had its own launcher: a running process is not moved).
 *
 * `verify()` (launch runs it before the session closes) reads the limits back again and checks every process of the
 * browser's tree: one outside the job or cgroup makes the limits `approximate`. `dispose()` stops the helper; the
 * limits end with the browser's process tree.
 */
export function perfContainer(
  plan: PerformancePlan,
  opts: PerfExecutorOptions = {},
): {
  container: ResourceContainer;
  ready: Promise<void>;
  applied: () => PerfApplied;
  verify: () => Promise<void>;
} {
  const resources = plan.resources;
  if (resources?.host === 'linux') return linuxContainer(resources, opts);
  const state: PerfApplied = {};
  let prepared: PreparedWindowsJob | undefined;
  let launchedPid: number | undefined;
  if (resources) prepared = prepareWindowsJob(resources, opts);
  const job = prepared;
  const container: ResourceContainer = {
    ...(job?.canLaunch
      ? {
          launcher: {
            launch: async (spec) => {
              const r = await job.launch(spec);
              if (r.ok) {
                state.at = new Date().toISOString();
                state.job = r.handle;
                launchedPid = r.process.pid;
                return browserProcess(r.process);
              }
              state.launchFallback = r.error;
              return nodeLauncher.launch(spec);
            },
          },
        }
      : {}),
    assign: async (pid) => {
      if (pid === launchedPid) return;
      state.at = new Date().toISOString();
      state.job = job
        ? await job.apply(pid)
        : {
            pid,
            applied: false,
            results: [],
            lifetime: 'process-tree',
            killOnJobClose: false,
            notes: ['no resource plan for this host OS'],
            verify: async () => undefined,
            release: async () => undefined,
          };
      if (state.launchFallback)
        state.job.notes.unshift(
          `the job helper could not start the browser inside the job (${state.launchFallback}); it was started normally and assigned by PID`,
        );
    },
    dispose: async () => {
      job?.dispose();
      await state.job?.release();
    },
  };
  return {
    ready: job?.ready ?? Promise.resolve(),
    container,
    applied: () => state,
    verify: async () => {
      await state.job?.verify().catch(() => undefined);
    },
  };
}

/** The Linux half of {@link perfContainer}: the browser started inside the cgroup by @devicelab/perf's executor. */
function linuxContainer(resources: ResourcePlan, opts: PerfExecutorOptions): ReturnType<typeof perfContainer> {
  const state: PerfApplied = {};
  let launchedPid: number | undefined;
  const scope: PreparedLinuxScope = prepareLinuxScope(resources, {
    ...(opts.platform === undefined ? {} : { platform: opts.platform }),
    ...opts.linux,
  });
  const container: ResourceContainer = {
    ...(scope.canLaunch
      ? {
          launcher: {
            launch: async (spec) => {
              const r = await scope.launch(spec);
              if (r.ok) {
                state.at = new Date().toISOString();
                state.scope = r.handle;
                launchedPid = r.process.pid;
                return browserProcess(r.process);
              }
              state.launchFallback = r.error;
              return nodeLauncher.launch(spec);
            },
          },
        }
      : {}),
    assign: async (pid) => {
      if (pid === launchedPid) return;
      state.at = new Date().toISOString();
      state.scope = await scope.apply(pid);
      if (state.launchFallback)
        state.scope.notes.unshift(`the browser was not started inside a cgroup (${state.launchFallback})`);
    },
    dispose: async () => {
      scope.dispose();
      await state.scope?.release();
    },
  };
  return {
    ready: scope.ready,
    container,
    applied: () => state,
    verify: async () => {
      await state.scope?.verify().catch(() => undefined);
    },
  };
}
