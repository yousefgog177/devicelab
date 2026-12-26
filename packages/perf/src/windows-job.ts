/**
 * Windows job object executor: puts a running process (by PID) into a job object with the limits a
 * {@link ResourcePlan}'s Windows part describes (plans/04-full-engine.md section 11.3), reads them back, and returns
 * one result per limit with an ADR 0010 status and reason. This is the only module of @devicelab/perf that changes the
 * system; everything else stays data.
 *
 * How: a child Windows PowerShell process compiles a small C# P/Invoke helper with `Add-Type`
 * (windows-job-helper.ts) and calls `CreateJobObjectW`, `SetInformationJobObject` (`JobObjectExtendedLimitInformation`:
 * `JOB_OBJECT_LIMIT_AFFINITY`, `JOB_OBJECT_LIMIT_JOB_MEMORY` / `JOB_OBJECT_LIMIT_PROCESS_MEMORY`;
 * `JobObjectCpuRateControlInformation`: `ENABLE | HARD_CAP`), `AssignProcessToJobObject`, then
 * `QueryInformationJobObject` and `GetProcessAffinityMask` for the read-back. No native addon, no npm dependency, no
 * install, no registry change. A process the user owns needs no elevation; `ERROR_ACCESS_DENIED` (another user's or an
 * elevated process) is reported as `unsupported` / `host-limited`, never thrown.
 *
 * Job lifetime: the helper closes its job handle and exits; `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` is never set (the
 * plan lists it for a launcher that keeps the handle; here closing the only handle would kill the process at once). A
 * job lives while any handle or any process in it remains, so the limits stay on the process, and on every child it
 * starts afterwards (children inherit the job; no breakaway is allowed), for the life of the process tree, with no
 * helper kept running. Nothing can lift them: once the handle is closed the job cannot be opened again (it is
 * unnamed), and a process can never leave a job. The kernel destroys the job when its last process exits.
 * `release()` therefore frees nothing in the kernel: it stops a helper that has not finished and marks the handle
 * released.
 *
 * Processes that already existed: children the target started before it joined the job are not moved by the kernel.
 * The helper finds them (`CreateToolhelp32Snapshot`, parent PIDs) and assigns them too; one already in another job
 * that cannot nest under this one (a Chromium sandbox job, for example) stays outside and is listed in `children`.
 * {@link prepareWindowsJob} starts and compiles the helper before the process exists (await its `ready` before spawning),
 * so the gap between spawn and assignment is a few milliseconds and usually no child exists yet.
 *
 * Not applied by this executor (reported `unsupported` / `not-applied`): processor-group affinity on hosts with more
 * than 64 logical processors (`JobObjectGroupInformationEx`), the disk rate (`SetIoRateControlInformationJobObject`),
 * and the Linux cgroup scope (the plan exists; it is not executed). macOS has no resource container here.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Reason } from '@devicelab/schema';
import { reason } from './plan.js';
import type { ResourcePlan, WindowsJobPlan } from './resources.js';
import { encodedHelperCommand, HELPER_SOURCE } from './windows-job-helper.js';

export type JobLimitKind =
  'affinity' | 'group-affinity' | 'job-memory' | 'process-memory' | 'cpu-rate' | 'io-rate' | 'cgroup';

/** One limit's outcome. `exact` only when the read-back matches what was requested. */
export interface JobLimitResult {
  limit: JobLimitKind;
  /** The report field the limit serves (`performance.cores`, `memory.enforceGB`, ...). */
  field: string;
  /** `job:JOB_OBJECT_LIMIT_AFFINITY`, ... (the job-object part of the plan entry's `via`). */
  via: string;
  /** The job-level value: hex affinity mask, bytes, CPU rate in hundredths of a percent. */
  requested: unknown;
  /** What the read-back returned. */
  observed?: unknown;
  status: 'exact' | 'approximate' | 'unsupported';
  /** Set for `approximate` and `unsupported` (ADR 0010 section 3 codes). */
  reason?: Reason;
  note?: string;
}

/** The job request the helper runs (built from a {@link WindowsJobPlan} by {@link jobRequest}). */
export interface JobRequest {
  /** Hex mask within processor group 0 (`0xff`). */
  affinityMask?: string;
  jobMemoryLimitBytes?: number;
  processMemoryLimitBytes?: number;
  /** Hard CPU cap, hundredths of a percent of all host processors (1..10000). */
  cpuRate?: number;
  /** Also assign descendants the process started before it joined the job (default true). */
  assignExistingChildren: boolean;
}

/** Descendants found at assignment time (processes started before the target joined the job). */
export interface JobChildren {
  found: number;
  /** Already in the job (started after the assignment while the helper was still looking). */
  inJob: number;
  /** Assigned by the helper. */
  assigned: number;
  /** Left outside the job, with the Win32 error. */
  failed: Array<{ pid: number; stage: string; error: number }>;
}

/** The helper's answer (one JSON line). */
export interface HelperOutput {
  ok: boolean;
  pid?: number;
  elevated?: boolean;
  /** Failing stage when `ok` is false: `input`, `helper`, `platform`, `open-process`, `create-job`, `assign`. */
  stage?: string;
  error?: number;
  message?: string;
  /** Win32 error per limit set (0 = success). */
  set?: Partial<Record<'affinity' | 'jobMemory' | 'processMemory' | 'cpuRate', number>>;
  assign?: number;
  readback?: {
    limitFlags?: number;
    affinity?: string;
    jobMemoryLimit?: number;
    processMemoryLimit?: number;
    cpuRateFlags?: number;
    cpuRate?: number;
    processAffinity?: string;
    systemAffinity?: string;
    inJob?: boolean;
  };
  children?: JobChildren;
}

export interface WindowsJobHandle {
  pid: number;
  /** The process is in the job (assignment succeeded). */
  applied: boolean;
  results: JobLimitResult[];
  children?: JobChildren;
  /** Whether the helper ran elevated; undefined when it did not run. */
  elevated?: boolean;
  /** Limits stay until the last process of the job exits; nothing is held open (see the module comment). */
  lifetime: 'process-tree';
  killOnJobClose: false;
  notes: string[];
  /** Stops a helper still running; idempotent. Job limits cannot be lifted and end with the process tree. */
  release(): Promise<void>;
}

/** A running helper: `request` sends the line once compiled and resolves with its output. */
export interface JobHelper {
  /** Resolves once the helper is compiled and waiting for the request (or has exited); never rejects. */
  ready?: Promise<void>;
  request(line: string): Promise<string>;
  dispose(): void;
}

export interface WindowsJobOptions {
  /** Default `process.platform`; the executor runs only on `win32`. */
  platform?: NodeJS.Platform;
  /** Helper timeout (compile + apply), ms; default 30000. */
  timeoutMs?: number;
  /** Assign descendants that existed before the assignment (default true). */
  assignExistingChildren?: boolean;
  /**
   * Per-process committed memory limit (`JOB_OBJECT_LIMIT_PROCESS_MEMORY`), bytes. The plan describes a per-job limit
   * (`jobMemoryLimitBytes`, the whole tree like cgroup `memory.max`); this adds a per-process cap when a caller wants one.
   */
  processMemoryLimitBytes?: number;
  /** Starts the helper; default a Windows PowerShell child process. Tests inject a fake. */
  helper?: (timeoutMs: number) => JobHelper;
}

const LIMIT_AFFINITY = 0x10;
const LIMIT_PROCESS_MEMORY = 0x100;
const LIMIT_JOB_MEMORY = 0x200;
const RATE_ENABLE = 0x1;
const RATE_HARD_CAP = 0x4;
const ERROR_ACCESS_DENIED = 5;
const ERROR_INVALID_PARAMETER = 87;

const FIELD: Record<Exclude<JobLimitKind, 'cgroup'>, { field: string; via: string }> = {
  affinity: { field: 'performance.cores', via: 'job:JOB_OBJECT_LIMIT_AFFINITY' },
  'group-affinity': { field: 'performance.cores', via: 'job:JobObjectGroupInformationEx' },
  'job-memory': { field: 'memory.enforceGB', via: 'job:JOB_OBJECT_LIMIT_JOB_MEMORY' },
  'process-memory': { field: 'memory.enforceGB', via: 'job:JOB_OBJECT_LIMIT_PROCESS_MEMORY' },
  'cpu-rate': { field: 'performance.cpuThrottle', via: 'job:JobObjectCpuRateControlInformation' },
  'io-rate': { field: 'storage.throughput', via: 'job:SetIoRateControlInformationJobObject' },
};

const result = (
  limit: Exclude<JobLimitKind, 'cgroup'>,
  requested: unknown,
  status: JobLimitResult['status'],
  extra: Partial<JobLimitResult> = {},
): JobLimitResult => ({ limit, ...FIELD[limit], requested, status, ...extra });

const notApplied = (limit: Exclude<JobLimitKind, 'cgroup'>, requested: unknown, detail: string): JobLimitResult =>
  result(limit, requested, 'unsupported', { reason: reason('not-applied', detail) });

const isMask = (m: string) => /^0x[0-9a-f]{1,16}$/i.test(m) && BigInt(m) !== 0n;
const isBytes = (n: number) => Number.isSafeInteger(n) && n > 0;
const isRate = (n: number) => Number.isInteger(n) && n >= 1 && n <= 10000;

/**
 * The job request for a plan's Windows part, and the limits this executor does not apply (results already final):
 * processor-group affinity, the disk rate, and values outside what the API accepts.
 */
export function jobRequest(
  plan: WindowsJobPlan,
  opts: { assignExistingChildren?: boolean; processMemoryLimitBytes?: number } = {},
): { request: JobRequest; skipped: JobLimitResult[] } {
  const request: JobRequest = { assignExistingChildren: opts.assignExistingChildren !== false };
  const skipped: JobLimitResult[] = [];
  if (plan.affinityMask !== undefined) {
    if (isMask(plan.affinityMask)) request.affinityMask = `0x${BigInt(plan.affinityMask).toString(16)}`;
    else
      skipped.push(
        result('affinity', plan.affinityMask, 'unsupported', {
          reason: reason('unknown-input', `affinity mask ${plan.affinityMask} is not a non-zero 64-bit hex mask`),
        }),
      );
  }
  if (plan.groupAffinity?.length) {
    skipped.push(
      notApplied(
        'group-affinity',
        plan.groupAffinity,
        'processor-group affinity (JobObjectGroupInformationEx, hosts with more than 64 logical processors) is not implemented by the executor',
      ),
    );
  }
  for (const [limit, bytes] of [
    ['job-memory', plan.jobMemoryLimitBytes],
    ['process-memory', opts.processMemoryLimitBytes],
  ] as const) {
    if (bytes === undefined) continue;
    if (!isBytes(bytes)) {
      skipped.push(
        result(limit, bytes, 'unsupported', { reason: reason('unknown-input', `${bytes} is not a byte count`) }),
      );
    } else if (limit === 'job-memory') request.jobMemoryLimitBytes = bytes;
    else request.processMemoryLimitBytes = bytes;
  }
  if (plan.cpuRateControl) {
    const rate = plan.cpuRateControl.cpuRate;
    if (isRate(rate)) request.cpuRate = rate;
    else
      skipped.push(
        result('cpu-rate', rate, 'unsupported', {
          reason: reason('unknown-input', `CPU rate ${rate} is outside 1..10000`),
        }),
      );
  }
  if (plan.ioRateControl) {
    skipped.push(
      notApplied(
        'io-rate',
        plan.ioRateControl,
        'SetIoRateControlInformationJobObject is not implemented by the executor',
      ),
    );
  }
  return { request, skipped };
}

const hasLimits = (r: JobRequest) =>
  r.affinityMask !== undefined ||
  r.jobMemoryLimitBytes !== undefined ||
  r.processMemoryLimitBytes !== undefined ||
  r.cpuRate !== undefined;

/** The helper's request line (`apply pid=... affinity=0x... jobmem=... procmem=... cpurate=... children=1`). */
export function helperRequestLine(pid: number, request: JobRequest): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new RangeError(`pid must be a positive integer, got ${pid}`);
  const t = ['apply', `pid=${pid}`];
  if (request.affinityMask !== undefined) {
    if (!isMask(request.affinityMask)) throw new RangeError(`bad affinity mask ${request.affinityMask}`);
    t.push(`affinity=0x${BigInt(request.affinityMask).toString(16)}`);
  }
  if (request.jobMemoryLimitBytes !== undefined) {
    if (!isBytes(request.jobMemoryLimitBytes)) throw new RangeError(`bad job memory ${request.jobMemoryLimitBytes}`);
    t.push(`jobmem=${request.jobMemoryLimitBytes}`);
  }
  if (request.processMemoryLimitBytes !== undefined) {
    if (!isBytes(request.processMemoryLimitBytes))
      throw new RangeError(`bad process memory ${request.processMemoryLimitBytes}`);
    t.push(`procmem=${request.processMemoryLimitBytes}`);
  }
  if (request.cpuRate !== undefined) {
    if (!isRate(request.cpuRate)) throw new RangeError(`bad CPU rate ${request.cpuRate}`);
    t.push(`cpurate=${request.cpuRate}`);
  }
  t.push(`children=${request.assignExistingChildren ? 1 : 0}`);
  return t.join(' ');
}

/** The helper's JSON line from its stdout (the last line that parses as an object). */
export function parseHelperOutput(stdout: string): HelperOutput {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(lines[i] as string) as HelperOutput;
      if (v && typeof v === 'object' && typeof v.ok === 'boolean') return v;
    } catch {
      // keep looking
    }
  }
  return { ok: false, stage: 'helper', error: 0, message: `no answer from the helper: ${stdout.trim().slice(0, 200)}` };
}

const ADMIN = 'needs Administrator or the process owner';

function stageFailure(out: HelperOutput): Reason {
  const err = out.error ?? out.assign ?? 0;
  switch (out.stage) {
    case 'open-process':
      if (err === ERROR_ACCESS_DENIED)
        return reason(
          'host-limited',
          `OpenProcess(${out.pid}) denied: another user's, an elevated or a protected process; ${out.elevated ? 'the helper is elevated' : ADMIN}`,
        );
      if (err === ERROR_INVALID_PARAMETER) return reason('not-applied', `process ${out.pid} not found (it exited)`);
      return reason('not-applied', `OpenProcess failed: Win32 error ${err}`);
    case 'assign':
      if (err === ERROR_ACCESS_DENIED)
        return reason(
          'host-limited',
          'AssignProcessToJobObject denied: the process is in a job this one cannot nest under, or is not accessible',
        );
      return reason('not-applied', `AssignProcessToJobObject failed: Win32 error ${err}`);
    case 'platform':
      return reason('not-applied', out.message ?? 'not a Windows host');
    case 'create-job':
      return reason('not-applied', `CreateJobObjectW failed: Win32 error ${err}`);
    default:
      return reason('not-applied', `job helper failed${out.message ? `: ${out.message}` : ''}`);
  }
}

function setFailure(api: string, err: number, elevated: boolean | undefined): Reason {
  if (err === ERROR_ACCESS_DENIED) return reason('host-limited', `${api} denied; ${elevated ? 'elevated' : ADMIN}`);
  if (err === ERROR_INVALID_PARAMETER)
    return reason('host-limited', `${api} rejected the value (Win32 error 87): outside what the host accepts`);
  return reason('not-applied', `${api} failed: Win32 error ${err}`);
}

const hexEq = (a: string | undefined, b: string) => a !== undefined && BigInt(a) === BigInt(b);

/**
 * Maps the helper's answer to one result per requested limit: `exact` when set and read back equal, `approximate` /
 * `readback-mismatch` when set but read back different, `unsupported` with the Win32 cause when not set.
 */
export function mapJobResults(request: JobRequest, out: HelperOutput): JobLimitResult[] {
  const wanted: Array<[Exclude<JobLimitKind, 'cgroup'>, unknown]> = [];
  if (request.affinityMask !== undefined) wanted.push(['affinity', request.affinityMask]);
  if (request.jobMemoryLimitBytes !== undefined) wanted.push(['job-memory', request.jobMemoryLimitBytes]);
  if (request.processMemoryLimitBytes !== undefined) wanted.push(['process-memory', request.processMemoryLimitBytes]);
  if (request.cpuRate !== undefined) wanted.push(['cpu-rate', request.cpuRate]);
  if (!out.ok) {
    const why = stageFailure(out);
    return wanted.map(([limit, requested]) => result(limit, requested, 'unsupported', { reason: why }));
  }
  const rb = out.readback ?? {};
  const set = out.set ?? {};
  const inJob = rb.inJob !== false;
  return wanted.map(([limit, requested]): JobLimitResult => {
    const key = (
      {
        affinity: 'affinity',
        'job-memory': 'jobMemory',
        'process-memory': 'processMemory',
        'cpu-rate': 'cpuRate',
      } as const
    )[limit as 'affinity' | 'job-memory' | 'process-memory' | 'cpu-rate'];
    const api =
      limit === 'cpu-rate'
        ? 'SetInformationJobObject(JobObjectCpuRateControlInformation)'
        : 'SetInformationJobObject(JobObjectExtendedLimitInformation)';
    const err = set[key];
    if (err === undefined) return result(limit, requested, 'unsupported', { reason: reason('not-applied', 'not set') });
    if (err !== 0) return result(limit, requested, 'unsupported', { reason: setFailure(api, err, out.elevated) });
    let observed: unknown;
    let match = false;
    const flags = rb.limitFlags ?? 0;
    if (limit === 'affinity') {
      const mask = requested as string;
      observed = { jobAffinity: rb.affinity, processAffinity: rb.processAffinity };
      match = (flags & LIMIT_AFFINITY) !== 0 && hexEq(rb.affinity, mask) && hexEq(rb.processAffinity, mask);
    } else if (limit === 'job-memory') {
      observed = rb.jobMemoryLimit;
      match = (flags & LIMIT_JOB_MEMORY) !== 0 && rb.jobMemoryLimit === requested;
    } else if (limit === 'process-memory') {
      observed = rb.processMemoryLimit;
      match = (flags & LIMIT_PROCESS_MEMORY) !== 0 && rb.processMemoryLimit === requested;
    } else {
      const cf = rb.cpuRateFlags ?? 0;
      observed = { cpuRate: rb.cpuRate, hardCap: (cf & RATE_HARD_CAP) !== 0, enabled: (cf & RATE_ENABLE) !== 0 };
      match = (cf & RATE_ENABLE) !== 0 && (cf & RATE_HARD_CAP) !== 0 && rb.cpuRate === requested;
    }
    const empty =
      observed === undefined ||
      (typeof observed === 'object' && observed !== null && Object.values(observed).every((v) => v === undefined));
    if (empty)
      return result(limit, requested, 'approximate', {
        reason: reason('no-evidence', 'set, but the read-back returned nothing'),
      });
    if (match && inJob) return result(limit, requested, 'exact', { observed });
    return result(limit, requested, 'approximate', {
      observed,
      reason: reason(
        'readback-mismatch',
        inJob ? 'the value read back differs from the one set' : 'the process is not in the job after assignment',
      ),
    });
  });
}

/** Results for a plan the executor cannot run here: not Windows, or not this OS. */
export function notAppliedResults(plan: ResourcePlan, platform: NodeJS.Platform): JobLimitResult[] {
  if (plan.host === 'windows' && plan.windows) {
    const { request, skipped } = jobRequest(plan.windows);
    const detail = `planned for a Windows host; this process runs on ${platform}`;
    return [...mapJobResults(request, { ok: false, stage: 'platform', message: detail }), ...skipped];
  }
  const detail =
    plan.host === 'linux'
      ? 'the executor applies Windows job objects only; the Linux cgroup scope plan is data and is not executed'
      : 'macOS sessions use per-session VMs (plans/04 section 11.4); nothing to apply here';
  return plan.entries
    .filter((e) => e.mechanism === 'host' || (plan.host === 'macos' && e.field !== 'cpu.hardwareConcurrency'))
    .map((e) => ({
      limit: 'cgroup' as const,
      field: e.field,
      via: e.via,
      requested: e.requested,
      status: 'unsupported' as const,
      reason: e.expected === 'unsupported' && e.reason ? e.reason : reason('not-applied', detail),
    }));
}

/** Path of Windows PowerShell 5.1 (always present on Windows); `Sysnative` from a 32-bit Node. */
export function powershellPath(env: NodeJS.ProcessEnv = process.env, arch: string = process.arch): string {
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows';
  const sys = arch === 'ia32' && env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32';
  return path.win32.join(root, sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** The default helper: Windows PowerShell with the bootstrap as `-EncodedCommand` and the C# source on stdin. */
export function powershellHelper(timeoutMs: number): JobHelper {
  const child = spawn(
    powershellPath(),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedHelperCommand()],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  let stdout = '';
  let ready = false;
  let pending: string | undefined;
  let spawnError: Error | undefined;
  let markReady: () => void = () => undefined;
  const readyP = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const send = (line: string) => {
    child.stdin.write(`${line}\n`);
    child.stdin.end();
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d: string) => {
    stdout += d;
    if (!ready && /^ready\r?$/m.test(stdout)) {
      ready = true;
      markReady();
      if (pending !== undefined) send(pending);
    }
  });
  child.stdin.on('error', () => undefined);
  child.on('error', (e) => {
    spawnError = e;
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once('close', (code) => resolve(code));
    child.once('error', () => resolve(null));
  });
  child.stdin.write(HELPER_SOURCE);
  const timer = setTimeout(() => child.kill(), timeoutMs);
  exited.then(() => {
    clearTimeout(timer);
    markReady();
  });
  return {
    ready: readyP,
    async request(line) {
      if (ready) send(line);
      else pending = line;
      await exited;
      if (spawnError) throw spawnError;
      return stdout;
    },
    dispose() {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}

/** A job ready to be applied: the helper is already starting (and compiling) when this returns. */
export interface PreparedWindowsJob {
  /**
   * Resolves once the helper is compiled (immediately when no helper is needed). Await it before spawning the process
   * so `apply` runs within milliseconds of the spawn, before the process starts children of its own.
   */
  ready: Promise<void>;
  apply(pid: number): Promise<WindowsJobHandle>;
  /** Stops the helper if `apply` was never called; idempotent. */
  dispose(): void;
}

const LIFETIME_NOTE =
  'no handle is kept and JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE is not set: the limits stay on the process tree until its last process exits';

function handle(pid: number, results: JobLimitResult[], extra: Partial<WindowsJobHandle> = {}): WindowsJobHandle {
  return {
    pid,
    applied: false,
    results,
    lifetime: 'process-tree',
    killOnJobClose: false,
    notes: [],
    release: async () => undefined,
    ...extra,
  };
}

/**
 * Starts the helper for a plan now, so `apply(pid)` only has to send the PID: call it before spawning the process.
 * No helper is started when there is nothing to apply here (not Windows, no Windows plan, no limit).
 */
export function prepareWindowsJob(plan: ResourcePlan, opts: WindowsJobOptions = {}): PreparedWindowsJob {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32' || plan.host !== 'windows' || !plan.windows) {
    return {
      ready: Promise.resolve(),
      apply: async (pid) => handle(pid, notAppliedResults(plan, platform)),
      dispose: () => undefined,
    };
  }
  const { request, skipped } = jobRequest(plan.windows, {
    ...(opts.assignExistingChildren === undefined ? {} : { assignExistingChildren: opts.assignExistingChildren }),
    ...(opts.processMemoryLimitBytes === undefined ? {} : { processMemoryLimitBytes: opts.processMemoryLimitBytes }),
  });
  if (!hasLimits(request)) {
    return {
      ready: Promise.resolve(),
      apply: async (pid) => handle(pid, skipped, { notes: ['no job limit to apply'] }),
      dispose: () => undefined,
    };
  }
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let helper: JobHelper | undefined = (opts.helper ?? powershellHelper)(timeoutMs);
  const stop = () => {
    helper?.dispose();
    helper = undefined;
  };
  return {
    ready: helper.ready ?? Promise.resolve(),
    async apply(pid) {
      const h = helper;
      if (!h)
        return handle(pid, [
          ...mapJobResults(request, { ok: false, stage: 'helper', message: 'disposed' }),
          ...skipped,
        ]);
      let out: HelperOutput;
      try {
        out = parseHelperOutput(await h.request(helperRequestLine(pid, request)));
      } catch (e) {
        out = { ok: false, stage: 'helper', message: (e as Error).message };
      } finally {
        stop();
      }
      const notes = [LIFETIME_NOTE];
      if (plan.windows?.basicLimitFlags.includes('JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE'))
        notes.push('the plan lists JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE; it is left out (no handle is kept to close)');
      const c = out.children;
      if (c && c.found > 0)
        notes.push(
          `${c.found} child process(es) existed before the assignment: ${c.assigned} assigned, ${c.inJob} already in the job, ${c.failed.length} left outside`,
        );
      return handle(pid, [...mapJobResults(request, out), ...skipped], {
        applied: out.ok,
        ...(c ? { children: c } : {}),
        ...(out.elevated === undefined ? {} : { elevated: out.elevated }),
        notes,
      });
    },
    dispose: stop,
  };
}

/** Applies a plan's Windows job to a running process and reads it back. Never throws for Win32 failures. */
export async function applyWindowsJob(
  pid: number,
  plan: ResourcePlan,
  opts: WindowsJobOptions = {},
): Promise<WindowsJobHandle> {
  return prepareWindowsJob(plan, opts).apply(pid);
}
