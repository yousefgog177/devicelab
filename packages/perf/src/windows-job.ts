/**
 * Windows job object executor: starts a process inside a job object, or puts a running one (by PID) into it, with the limits a
 * {@link ResourcePlan}'s Windows part describes (plans/04-full-engine.md section 11.3), reads them back, and returns
 * one result per limit with an ADR 0010 status and reason. With the Linux executor (linux-scope.ts) it is one of the two
 * modules of @devicelab/perf that change the system; everything else stays data.
 *
 * How: a child Windows PowerShell process compiles a small C# P/Invoke helper with `Add-Type`
 * (windows-job-helper.ts) and calls `CreateJobObjectW`, `SetInformationJobObject` (`JobObjectExtendedLimitInformation`:
 * `JOB_OBJECT_LIMIT_AFFINITY`, `JOB_OBJECT_LIMIT_JOB_MEMORY` / `JOB_OBJECT_LIMIT_PROCESS_MEMORY`;
 * `JobObjectCpuRateControlInformation`: `ENABLE | HARD_CAP`), `AssignProcessToJobObject`, then
 * `QueryInformationJobObject` and `GetProcessAffinityMask` for the read-back. No native addon, no npm dependency, no
 * install, no registry change. A process the user owns needs no elevation; `ERROR_ACCESS_DENIED` (another user's or an
 * elevated process) is reported as `unsupported` / `host-limited`, never thrown.
 *
 * Two paths. {@link PreparedWindowsJob.launch} has the helper create the process itself, suspended, inside the job
 * (`PROC_THREAD_ATTRIBUTE_JOB_LIST`, or `AssignProcessToJobObject` before `ResumeThread` where the attribute is
 * missing), passing its stdio through (stderr, and fds 3 and 4 for Chromium's `--remote-debugging-pipe`): every
 * child the process ever starts inherits the job by construction. {@link PreparedWindowsJob.apply} is the fallback for
 * a process started by someone else: assignment by PID right after the spawn; children the target started before it
 * joined are not moved by the kernel, so the helper finds them (`CreateToolhelp32Snapshot`, parent PIDs) and assigns
 * them too; one already in another job that cannot nest under this one (a Chromium sandbox job, for example) stays
 * outside. Either way {@link WindowsJobHandle.verify} later tests every process of the tree with `IsProcessInJob`; a
 * process outside the job (or one the helper could not assign) makes every limit `approximate` /
 * `readback-mismatch`, with the processes named, never `exact`.
 *
 * Job lifetime: the helper keeps its job handle until `release()` or until the process exits;
 * `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` is never set (the plan lists it for a launcher whose handle lives as long as the
 * session; here closing the handle would kill the process tree). A job lives while any handle or any process in it
 * remains, so the limits stay on the process, and on every child it starts (children inherit the job; no breakaway is
 * allowed), for the life of the process tree. Nothing can lift them: once the handle is closed the job cannot be
 * opened again (it is unnamed), and a process can never leave a job. The kernel destroys the job when its last
 * process exits. `release()` therefore frees nothing in the kernel: it stops the helper.
 *
 * Not applied by this executor (reported `unsupported` / `not-applied`): processor-group affinity on hosts with more
 * than 64 logical processors (`JobObjectGroupInformationEx`) and the disk rate (`SetIoRateControlInformationJobObject`).
 * The Linux cgroup scope has its own executor (linux-scope.ts). macOS has no resource container here.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { Reason } from '@devicelab/schema';
import { reason } from './plan.js';
import type { ResourcePlan, WindowsJobPlan } from './resources.js';
import { encodedHelperCommand, HELPER_SOURCE } from './windows-job-helper.js';

/** Limits of the Windows job object. */
export type WindowsLimitKind = 'affinity' | 'group-affinity' | 'job-memory' | 'process-memory' | 'cpu-rate' | 'io-rate';
/** Limits of the Linux cgroup (linux-scope.ts), named after the cgroup v2 file read back. */
export type CgroupLimitKind = 'cpuset' | 'memory-max' | 'cpu-max' | 'io-max';
/** `cgroup`: a limit of a plan no executor applied here (results of {@link notAppliedResults}). */
export type JobLimitKind = WindowsLimitKind | CgroupLimitKind | 'cgroup';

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
  /** Browser processes outside the job, when they are why the limit is `approximate`. */
  outside?: OutsideProcess[];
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
  failed: Array<{ pid: number; name?: string; stage: string; error: number }>;
}

/** A process of the tree found outside the job: with its affinity, or with the Win32 error that kept it from a check. */
export interface OutsideProcess {
  pid: number;
  /** Executable file name (`msedge.exe`). */
  name?: string;
  affinity?: string;
  /** `assign` / `open-process` for a child the PID path could not assign. */
  stage?: string;
  error?: number;
  /** Linux: the cgroup the process is in (`/proc/<pid>/cgroup`). */
  cgroup?: string;
}

/**
 * The membership check (`check`): every process of the tree tested with `IsProcessInJob`. The helper scans the tree
 * every 250 ms while it runs, so this covers the session so far, processes that already exited included.
 */
export interface JobTreeCheck {
  root?: number;
  /** Distinct processes of the tree checked so far. */
  processes: number;
  /** Every process found outside the job so far. */
  outside: OutsideProcess[];
}

/** How the process got into the job: created inside it, or assigned by PID after it started. */
export type JobVia = 'job-list' | 'suspended-assign' | 'pid';

/** The helper's answer (one JSON line). */
export interface HelperOutput {
  ok: boolean;
  pid?: number;
  elevated?: boolean;
  /**
   * Failing stage when `ok` is false: `input`, `helper`, `platform`, `open-process`, `create-job`, `assign`,
   * `stdio`, `create-process`, `check`.
   */
  stage?: string;
  via?: JobVia;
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
  check?: JobTreeCheck;
}

export interface WindowsJobHandle {
  pid: number;
  /** The process is in the job (assignment succeeded). */
  applied: boolean;
  /** One result per limit; {@link WindowsJobHandle.verify} updates them. */
  results: JobLimitResult[];
  /** How the process got into the job; undefined when it did not. */
  via?: JobVia;
  children?: JobChildren;
  /** The last membership check of the tree ({@link WindowsJobHandle.verify}). */
  check?: JobTreeCheck;
  /** Whether the helper ran elevated; undefined when it did not run. */
  elevated?: boolean;
  /** Limits stay until the last process of the job exits; nothing is held open (see the module comment). */
  lifetime: 'process-tree';
  killOnJobClose: false;
  notes: string[];
  /**
   * Tests every process of the tree with `IsProcessInJob` and updates `results` (any process outside the job makes
   * them `approximate`). Never throws; resolves with the check, or undefined when the helper is gone.
   */
  verify(timeoutMs?: number): Promise<JobTreeCheck | undefined>;
  /** Stops a helper still running; idempotent. Job limits cannot be lifted and end with the process tree. */
  release(): Promise<void>;
}

/** The process stdio the default helper passes through to a process it launches (its fds 3, 4 and 5). */
export interface HelperStreams {
  toBrowser: Writable;
  fromBrowser: Readable;
  stderr: Readable;
}

/** A running helper: `request` sends a line once compiled and resolves with its answer (or all output if it exited). */
export interface JobHelper {
  /** Resolves once the helper is compiled and waiting for requests (or has exited); never rejects. */
  ready?: Promise<void>;
  request(line: string): Promise<string>;
  /** Stdio for a process the helper launches; without it `launch` is not attempted. */
  streams?: HelperStreams;
  /** The exit code of the process the helper serves, or null when the helper ends first. */
  processExit?: Promise<number | null>;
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

const FIELD: Record<WindowsLimitKind, { field: string; via: string }> = {
  affinity: { field: 'performance.cores', via: 'job:JOB_OBJECT_LIMIT_AFFINITY' },
  'group-affinity': { field: 'performance.cores', via: 'job:JobObjectGroupInformationEx' },
  'job-memory': { field: 'memory.enforceGB', via: 'job:JOB_OBJECT_LIMIT_JOB_MEMORY' },
  'process-memory': { field: 'memory.enforceGB', via: 'job:JOB_OBJECT_LIMIT_PROCESS_MEMORY' },
  'cpu-rate': { field: 'performance.cpuThrottle', via: 'job:JobObjectCpuRateControlInformation' },
  'io-rate': { field: 'storage.throughput', via: 'job:SetIoRateControlInformationJobObject' },
};

const result = (
  limit: WindowsLimitKind,
  requested: unknown,
  status: JobLimitResult['status'],
  extra: Partial<JobLimitResult> = {},
): JobLimitResult => ({ limit, ...FIELD[limit], requested, status, ...extra });

const notApplied = (limit: WindowsLimitKind, requested: unknown, detail: string): JobLimitResult =>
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

/** The limit tokens of a request line (`affinity=0x... jobmem=... procmem=... cpurate=...`). */
function limitTokens(request: JobRequest): string[] {
  const t: string[] = [];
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
  return t;
}

/** The helper's request line (`apply pid=... affinity=0x... jobmem=... procmem=... cpurate=... children=1`). */
export function helperRequestLine(pid: number, request: JobRequest): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new RangeError(`pid must be a positive integer, got ${pid}`);
  return ['apply', `pid=${pid}`, ...limitTokens(request), `children=${request.assignExistingChildren ? 1 : 0}`].join(
    ' ',
  );
}

/** What {@link PreparedWindowsJob.launch} starts (the shape of @devicelab/full's `LaunchSpec`). */
export interface JobLaunchSpec {
  executable: string;
  args: readonly string[];
  /** `pipe`: the process gets fds 3 and 4 (`--remote-debugging-pipe`); `websocket`: stderr only. */
  transport: 'pipe' | 'websocket';
  /** Added to this process's environment (undefined removes a variable). */
  env?: Record<string, string | undefined>;
  cwd?: string;
}

/**
 * One argument quoted for a Windows command line the way libuv (Node's `spawn`) quotes it, so the C runtime's parser
 * (`CommandLineToArgvW` rules) gives the argument back unchanged.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg === '') return '""';
  if (!/[ \t"]/.test(arg)) return arg;
  if (!/["\\]/.test(arg)) return `"${arg}"`;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      slashes++;
      continue;
    }
    out += ch === '"' ? `${'\\'.repeat(slashes * 2 + 1)}"` : `${'\\'.repeat(slashes)}${ch}`;
    slashes = 0;
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`;
}

/** The command line for `CreateProcessW`: the executable and its arguments, each quoted. */
export function windowsCommandLine(executable: string, args: readonly string[]): string {
  return [executable, ...args].map(quoteWindowsArg).join(' ');
}

/** The environment block entries (`K=V`), sorted case-insensitively as Windows expects, as Node's `spawn` sends them. */
export function environmentEntries(base: NodeJS.ProcessEnv, extra: Record<string, string | undefined> = {}): string[] {
  const merged = new Map<string, [string, string]>();
  for (const [k, v] of Object.entries({ ...base, ...extra })) {
    if (k === '' || v === undefined || k.includes('\0') || v.includes('\0')) continue;
    merged.set(k.toUpperCase(), [k, v]);
  }
  return [...merged.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, [k, v]]) => `${k}=${v}`);
}

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

/**
 * The helper's launch line: the limits, `stdio=pipe|std`, and the executable, command line, working directory and
 * environment block as UTF-8 base64 (`exe= cmd= cwd= env=`; the environment entries joined with NUL).
 */
export function helperLaunchLine(
  spec: JobLaunchSpec,
  request: JobRequest,
  baseEnv: NodeJS.ProcessEnv = process.env,
): string {
  if (!spec.executable) throw new RangeError('no executable');
  const t = ['launch', ...limitTokens(request), `stdio=${spec.transport === 'pipe' ? 'pipe' : 'std'}`];
  t.push(`exe=${b64(spec.executable)}`, `cmd=${b64(windowsCommandLine(spec.executable, spec.args))}`);
  if (spec.cwd) t.push(`cwd=${b64(spec.cwd)}`);
  t.push(`env=${b64(environmentEntries(baseEnv, spec.env).join('\0'))}`);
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
    case 'create-process':
      return reason('not-applied', `CreateProcessW failed: Win32 error ${err}`);
    case 'stdio':
      return reason('not-applied', out.message ?? 'the helper has no stdio to pass to the process');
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
 * The browser processes outside the job: children the PID path could not assign (not the ones that had already
 * exited) and the processes the last membership check found outside or could not check.
 */
export function processesOutside(out: HelperOutput, check?: JobTreeCheck): OutsideProcess[] {
  const byPid = new Map<number, OutsideProcess>();
  for (const f of out.children?.failed ?? []) {
    if (f.stage === 'open-process' && f.error === ERROR_INVALID_PARAMETER) continue;
    byPid.set(f.pid, { pid: f.pid, ...(f.name ? { name: f.name } : {}), stage: f.stage, error: f.error });
  }
  for (const p of check?.outside ?? []) byPid.set(p.pid, { ...byPid.get(p.pid), ...p });
  return [...byPid.values()];
}

function describeOutside(list: OutsideProcess[]): string {
  const one = (p: OutsideProcess) => {
    const what =
      p.affinity !== undefined
        ? ` (affinity ${p.affinity})`
        : p.error !== undefined
          ? ` (${p.stage === 'assign' ? 'not assigned' : 'not checked'}: Win32 error ${p.error})`
          : '';
    return `${p.name || 'process'} pid ${p.pid}${what}`;
  };
  const shown = list.slice(0, 8).map(one).join(', ');
  return `${list.length} browser process(es) outside the job: ${shown}${list.length > 8 ? ', ...' : ''}`;
}

/**
 * Maps the helper's answer to one result per requested limit: `exact` when set and read back equal and no process of
 * the tree is outside the job (`check`, and children the PID path could not assign), `approximate` /
 * `readback-mismatch` when set but read back different or when a process is outside (the reason names them),
 * `unsupported` with the Win32 cause when not set.
 */
export function mapJobResults(request: JobRequest, out: HelperOutput, check?: JobTreeCheck): JobLimitResult[] {
  const wanted: Array<[WindowsLimitKind, unknown]> = [];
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
  const outside = processesOutside(out, check ?? out.check);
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
    if (match && inJob && outside.length === 0) return result(limit, requested, 'exact', { observed });
    const why = !inJob
      ? 'the process is not in the job after assignment'
      : !match
        ? 'the value read back differs from the one set'
        : describeOutside(outside);
    return result(limit, requested, 'approximate', {
      observed,
      reason: reason('readback-mismatch', why),
      ...(inJob && match ? { outside } : {}),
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
      ? 'the Windows job executor does not apply a Linux plan; the cgroup scope is applied by prepareLinuxScope'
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

/**
 * The default helper: Windows PowerShell with the bootstrap as `-EncodedCommand` and the C# source on stdin. Its fds
 * 3, 4 and 5 are pipes it passes to a process it launches ({@link HelperStreams}). `timeoutMs` bounds the compile and
 * the first answer; afterwards the helper runs until disposed or until the process it serves exits.
 */
export function powershellHelper(timeoutMs: number): JobHelper {
  const child = spawn(
    powershellPath(),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedHelperCommand()],
    { stdio: ['pipe', 'pipe', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  const stdio = child.stdio as unknown as Array<Readable | Writable | null>;
  const stdin = stdio[0] as Writable;
  const stdout = stdio[1] as Readable;
  let all = '';
  let buffer = '';
  let ready = false;
  let closed = false;
  let spawnError: Error | undefined;
  const waiting: Array<(answer: string) => void> = [];
  const unsent: string[] = [];
  let markReady: () => void = () => undefined;
  const readyP = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  let processExited: (code: number | null) => void = () => undefined;
  const processExit = new Promise<number | null>((resolve) => {
    processExited = resolve;
  });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const send = (line: string) => {
    stdin.write(`${line}\n`);
  };
  const onLine = (line: string) => {
    if (!ready && line === 'ready') {
      ready = true;
      markReady();
      for (const l of unsent.splice(0)) send(l);
      return;
    }
    if (!line.startsWith('{')) return;
    let v: { ok?: unknown; event?: unknown; code?: unknown };
    try {
      v = JSON.parse(line) as typeof v;
    } catch {
      return;
    }
    if (v.event === 'exit') processExited(typeof v.code === 'number' ? v.code : null);
    else if (typeof v.ok === 'boolean') {
      clearTimeout(timer);
      waiting.shift()?.(line);
    }
  };
  stdout.setEncoding('utf8');
  stdout.on('data', (d: string) => {
    all += d;
    buffer += d;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      onLine(buffer.slice(0, i).trim());
      buffer = buffer.slice(i + 1);
    }
  });
  stdin.on('error', () => undefined);
  const streams: HelperStreams = {
    toBrowser: stdio[3] as Writable,
    fromBrowser: stdio[4] as Readable,
    stderr: stdio[5] as Readable,
  };
  for (const s of Object.values(streams)) s.on('error', () => undefined);
  child.on('error', (e) => {
    spawnError = e;
  });
  const finish = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    markReady();
    processExited(null);
    for (const w of waiting.splice(0)) w(all);
  };
  child.once('close', finish);
  child.once('error', finish);
  stdin.write(HELPER_SOURCE);
  return {
    ready: readyP,
    streams,
    processExit,
    async request(line) {
      if (closed) {
        if (spawnError) throw spawnError;
        return all;
      }
      const answer = await new Promise<string>((resolve) => {
        waiting.push(resolve);
        if (ready) send(line);
        else unsent.push(line);
      });
      if (spawnError) throw spawnError;
      return answer;
    },
    dispose() {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}

/** A process {@link PreparedWindowsJob.launch} started inside the job (the shape of @devicelab/full's process). */
export interface LaunchedProcess {
  pid: number;
  /** fd 3 (to the process) and fd 4 (from the process) with the `pipe` transport. */
  pipe?: { toBrowser: Writable; fromBrowser: Readable };
  stderr: Readable;
  exited: Promise<{ code: number | null; signal: string | null }>;
  /** Ends the whole tree (`TerminateJobObject`); the process alone when the helper is gone. */
  kill(): void;
}

export type JobLaunchResult =
  { ok: true; process: LaunchedProcess; handle: WindowsJobHandle } | { ok: false; error: string };

/** A job ready to be applied: the helper is already starting (and compiling) when this returns. */
export interface PreparedWindowsJob {
  /**
   * Resolves once the helper is compiled (immediately when no helper is needed). Await it before starting the process,
   * so `launch` or `apply` runs at once.
   */
  ready: Promise<void>;
  /** A helper runs for this plan, so {@link PreparedWindowsJob.launch} can be tried. */
  canLaunch: boolean;
  /**
   * Starts the process inside the job (every child inherits it). On failure nothing was started and the job can still
   * be applied by PID with {@link PreparedWindowsJob.apply}.
   */
  launch(spec: JobLaunchSpec): Promise<JobLaunchResult>;
  /** Puts a running process into the job (the fallback path). */
  apply(pid: number): Promise<WindowsJobHandle>;
  /** Stops the helper (a job already applied stays with its processes); idempotent. */
  dispose(): void;
}

const LIFETIME_NOTE =
  'JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE is not set: the limits stay on the process tree until its last process exits';

function handle(pid: number, results: JobLimitResult[], extra: Partial<WindowsJobHandle> = {}): WindowsJobHandle {
  return {
    pid,
    applied: false,
    results,
    lifetime: 'process-tree',
    killOnJobClose: false,
    notes: [],
    verify: async () => undefined,
    release: async () => undefined,
    ...extra,
  };
}

const VIA_NOTE: Record<JobVia, string> = {
  'job-list':
    'started inside the job (CREATE_SUSPENDED with PROC_THREAD_ATTRIBUTE_JOB_LIST): every child process inherits it',
  'suspended-assign':
    'started suspended and assigned before its first instruction (AssignProcessToJobObject, ResumeThread): every child process inherits the job',
  pid: 'assigned by PID after it started: children started before the assignment may be outside the job',
};

function helperFailure(out: HelperOutput): string {
  return `${out.stage ?? 'helper'}${out.error ? ` (Win32 error ${out.error})` : ''}${out.message ? `: ${out.message}` : ''}`;
}

/** Waits until a process that is not this one's child has exited (polling; for when the helper ended first). */
function pollExit(pid: number, everyMs = 250): Promise<{ code: null; signal: null }> {
  return new Promise((resolve) => {
    const tick = () => {
      try {
        process.kill(pid, 0);
        setTimeout(tick, everyMs);
      } catch {
        resolve({ code: null, signal: null });
      }
    };
    tick();
  });
}

/**
 * Starts the helper for a plan now, so `launch(spec)` or `apply(pid)` only has to send the request: call it before
 * starting the process. No helper is started when there is nothing to apply here (not Windows, no Windows plan, no
 * limit).
 */
export function prepareWindowsJob(plan: ResourcePlan, opts: WindowsJobOptions = {}): PreparedWindowsJob {
  const platform = opts.platform ?? process.platform;
  const unavailable = (detail: string) => async (): Promise<JobLaunchResult> => ({ ok: false, error: detail });
  if (platform !== 'win32' || plan.host !== 'windows' || !plan.windows) {
    return {
      ready: Promise.resolve(),
      canLaunch: false,
      launch: unavailable('no Windows job for this host'),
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
      canLaunch: false,
      launch: unavailable('no job limit to apply'),
      apply: async (pid) => handle(pid, skipped, { notes: ['no job limit to apply'] }),
      dispose: () => undefined,
    };
  }
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let helper: JobHelper | undefined = (opts.helper ?? powershellHelper)(timeoutMs);
  let used = false;
  const stop = () => {
    helper?.dispose();
    helper = undefined;
  };
  const notes = (out: HelperOutput): string[] => {
    const n = [LIFETIME_NOTE];
    if (out.ok) n.unshift(VIA_NOTE[out.via ?? 'pid']);
    if (plan.windows?.basicLimitFlags.includes('JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE'))
      n.push(
        'the plan lists JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE; it is left out (closing the handle would end the tree)',
      );
    const c = out.children;
    if (c && c.found > 0)
      n.push(
        `${c.found} child process(es) existed before the assignment: ${c.assigned} assigned, ${c.inJob} already in the job, ${c.failed.length} left outside`,
      );
    return n;
  };
  /** The handle of an answered request; while the helper runs, `verify` asks it for the membership check. */
  const jobHandle = (pid: number, out: HelperOutput, h: JobHelper): WindowsJobHandle => {
    const via = out.ok ? (out.via ?? 'pid') : undefined;
    let released = false;
    const self = handle(pid, [...mapJobResults(request, out), ...skipped], {
      applied: out.ok,
      ...(via ? { via } : {}),
      ...(out.children ? { children: out.children } : {}),
      ...(out.elevated === undefined ? {} : { elevated: out.elevated }),
      notes: notes(out),
      release: async () => {
        if (released) return;
        released = true;
        if (helper === h) stop();
        else h.dispose();
      },
    });
    if (!out.ok) return self;
    self.verify = async (limitMs = 10_000) => {
      if (helper !== h) return self.check;
      let timer: NodeJS.Timeout | undefined;
      const answer = await Promise.race([
        h.request('check').catch((e: Error) => JSON.stringify({ ok: false, stage: 'helper', message: e.message })),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('{"ok":false,"stage":"check","message":"timed out"}'), limitMs);
        }),
      ]);
      clearTimeout(timer);
      const res = parseHelperOutput(answer);
      if (res.ok && res.check) {
        self.check = res.check;
        self.results = [...mapJobResults(request, out, res.check), ...skipped];
      } else {
        const note = `the membership check did not run: ${helperFailure(res)}`;
        if (!self.notes.includes(note)) self.notes.push(note);
      }
      return self.check;
    };
    return self;
  };
  return {
    ready: helper.ready ?? Promise.resolve(),
    canLaunch: true,
    async launch(spec) {
      const h = helper;
      if (!h || used) return { ok: false, error: h ? 'the job is already applied' : 'the job helper was disposed' };
      if (!h.streams) return { ok: false, error: 'the job helper cannot pass the process stdio' };
      let out: HelperOutput;
      try {
        out = parseHelperOutput(await h.request(helperLaunchLine(spec, request)));
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
      if (!out.ok || out.pid === undefined) return { ok: false, error: helperFailure(out) };
      used = true;
      const pid = out.pid;
      const { toBrowser, fromBrowser, stderr } = h.streams;
      if (spec.transport !== 'pipe') {
        toBrowser.destroy();
        fromBrowser.destroy();
      }
      const exited = (h.processExit ?? Promise.resolve(null)).then(
        (code): Promise<{ code: number | null; signal: string | null }> | { code: number; signal: null } =>
          code === null ? pollExit(pid) : { code, signal: null },
      );
      const proc: LaunchedProcess = {
        pid,
        stderr,
        exited,
        ...(spec.transport === 'pipe' ? { pipe: { toBrowser, fromBrowser } } : {}),
        kill: () => {
          const direct = () => {
            try {
              process.kill(pid);
            } catch {
              // already gone
            }
          };
          if (helper !== h) direct();
          else
            void h
              .request('kill')
              .then((a) => {
                if (!parseHelperOutput(a).ok) direct();
              })
              .catch(direct);
        },
      };
      return { ok: true, process: proc, handle: jobHandle(pid, out, h) };
    },
    async apply(pid) {
      const h = helper;
      if (!h || used) {
        const message = h ? 'the job is already applied' : 'disposed';
        return handle(pid, [...mapJobResults(request, { ok: false, stage: 'helper', message }), ...skipped]);
      }
      used = true;
      let out: HelperOutput;
      try {
        out = parseHelperOutput(await h.request(helperRequestLine(pid, request)));
      } catch (e) {
        out = { ok: false, stage: 'helper', message: (e as Error).message };
      }
      if (!out.ok) stop();
      return jobHandle(pid, out, h);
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
