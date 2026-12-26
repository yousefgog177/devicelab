/**
 * Linux cgroup v2 executor: starts a process inside a cgroup with the limits a {@link ResourcePlan}'s Linux part
 * describes (plans/04-full-engine.md section 11.2, plans/07-performance.md B2 and C2), reads them back from the cgroup
 * files, and returns one result per limit with an ADR 0010 status and reason, in the same shape as the Windows job
 * executor (windows-job.ts). No root, no sudo, no npm dependency.
 *
 * Two mechanisms, detected in this order ({@link detectLinuxHost}):
 * - `systemd-scope`: a transient scope of the user's systemd manager, `systemd-run --user --scope --unit=devicelab-<id>
 *   -p Delegate=yes -p AllowedCPUs=... -p MemoryMax=... -p CPUQuota=... -- <browser> <args>`. systemd-run creates the
 *   scope with its own PID in it, then execs the browser in place: every child the browser starts is in the scope from
 *   its first instruction. Needs the cgroup v2 unified hierarchy and a running user manager (`systemctl --user`); each
 *   controller works only when `user@.service` delegates it (`Delegate=`; upstream delegates `cpu memory pids`, so
 *   `AllowedCPUs` needs `cpuset` added by a drop-in). Detection runs one probe scope (`-- true`) with the same properties.
 * - `cgroup-child`: no user manager, but this process's cgroup sits in a subtree delegated to the user (the parent is
 *   writable: `cgroup.procs`, `cgroup.subtree_control`). A child cgroup `devicelab-<id>` is created next to this
 *   process's cgroup, the limits are written to its files, and the browser is started through `/bin/sh`, which writes
 *   its own PID to the child's `cgroup.procs` and then execs the browser (so the move happens before exec).
 * Neither available: nothing is applied and every limit is `unsupported` / `host-limited` with the reason (cgroup v1 or
 * hybrid hierarchy, no user manager and no delegated subtree, the probe's error); limits off Linux are `not-applied`.
 *
 * Read-back: `/proc/<pid>/cgroup` gives the browser's cgroup; `cpuset.cpus.effective`, `memory.max`, `cpu.max` (and
 * `io.max`) in it are compared with what was requested. A limit is `exact` only when the file matches and no process of
 * the browser's tree is outside the cgroup (the tree is scanned from `/proc/<pid>/stat` parent PIDs, every second while
 * the session runs and once more in `verify()`); a different value or a process outside is `approximate` /
 * `readback-mismatch`; a missing file means the controller is not enabled for the cgroup: `unsupported` /
 * `delegate-missing`.
 *
 * Lifetime: the scope (or child cgroup) holds the browser's process tree; systemd removes a transient scope when its
 * last process exits (`--collect` also when it failed). `release()` stops the helper timers and, once the browser has
 * exited, ends what is left in the cgroup (`systemctl --user stop`, or `cgroup.kill` and `rmdir` for the child).
 *
 * A process started by someone else (`apply(pid)`) is not moved: the executor applies limits only by starting the
 * process inside the cgroup, so that path reports `not-applied`.
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, readdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import type { Reason, ReasonCode } from '@devicelab/schema';
import { reason } from './plan.js';
import type { LinuxScopePlan, ResourcePlan } from './resources.js';
import type {
  CgroupLimitKind,
  JobLaunchSpec,
  JobLimitResult,
  JobTreeCheck,
  LaunchedProcess,
  OutsideProcess,
} from './windows-job.js';

const posix = path.posix;

export type LinuxScopeMechanism = 'systemd-scope' | 'cgroup-child';

/** What a command printed and how it ended (`error`: it could not run, e.g. `ENOENT`, or it timed out). */
export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** A process the executor started (systemd-run or `/bin/sh`, which exec the browser in place). */
export interface SpawnedChild {
  pid: number | undefined;
  stderr: Readable;
  /** fd 3 (to the process) and fd 4 (from the process) with the `pipe` transport. */
  pipe?: { toBrowser: Writable; fromBrowser: Readable };
  /** Resolves once the process runs; rejects when it could not be started. */
  spawned: Promise<void>;
  exited: Promise<{ code: number | null; signal: string | null }>;
  kill(): void;
}

export interface LinuxSpawnOptions {
  pipe: boolean;
  env: NodeJS.ProcessEnv;
  cwd?: string;
}

/** The system calls the executor makes; {@link nodeLinuxSystem} by default, a fake in tests. */
export interface LinuxSystem {
  /** File content, or undefined when it does not exist or cannot be read. */
  readFile(file: string): Promise<string | undefined>;
  /** Throws (with the errno `code`) when the write fails. */
  writeFile(file: string, data: string): Promise<void>;
  mkdir(dir: string): Promise<void>;
  rmdir(dir: string): Promise<void>;
  /** Whether this process may write the file (`access(W_OK)`). */
  writable(file: string): Promise<boolean>;
  /** PIDs of every process (`/proc/<pid>` entries). */
  listPids(): Promise<number[]>;
  run(command: string, args: readonly string[], timeoutMs: number): Promise<CommandResult>;
  spawn(command: string, args: readonly string[], opts: LinuxSpawnOptions): SpawnedChild;
  uid(): number | undefined;
}

/** The default system: node:fs and node:child_process. */
export const nodeLinuxSystem: LinuxSystem = {
  async readFile(file) {
    try {
      return await readFile(file, 'utf8');
    } catch {
      return undefined;
    }
  },
  async writeFile(file, data) {
    await writeFile(file, data);
  },
  async mkdir(dir) {
    await mkdir(dir);
  },
  async rmdir(dir) {
    await rmdir(dir);
  },
  async writable(file) {
    try {
      await access(file, fsConstants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
  async listPids() {
    try {
      return (await readdir('/proc')).filter((n) => /^\d+$/.test(n)).map(Number);
    } catch {
      return [];
    }
  },
  run(command, args, timeoutMs) {
    return new Promise((resolve) => {
      execFile(command, [...args], { timeout: timeoutMs, encoding: 'utf8' }, (err, stdout, stderr) => {
        if (!err) return resolve({ code: 0, stdout, stderr });
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        const code = typeof e.code === 'number' ? e.code : null;
        resolve({
          code,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          ...(code === null ? { error: e.killed ? 'timed out' : String(e.code ?? e.message) } : {}),
        });
      });
    });
  },
  spawn(command, args, opts) {
    const child = spawn(command, [...args], {
      stdio: opts.pipe ? ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'],
      env: opts.env,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', () => resolve({ code: null, signal: null }));
    });
    const spawned = new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', reject);
    });
    spawned.catch(() => undefined);
    return {
      get pid() {
        return child.pid;
      },
      stderr: child.stdio[2] as Readable,
      ...(opts.pipe
        ? { pipe: { toBrowser: child.stdio[3] as Writable, fromBrowser: child.stdio[4] as Readable } }
        : {}),
      spawned,
      exited,
      kill: () => {
        child.kill();
      },
    };
  },
  uid: () => process.getuid?.(),
};

// ---------------------------------------------------------------------------------------------------------------
// Parsing /proc and cgroup files

/** `/proc/<pid>/cgroup`: the cgroup v2 path (`0::/path`) and any cgroup v1 hierarchies (hybrid hosts). */
export interface ProcCgroup {
  unified?: string;
  v1: Array<{ controllers: string[]; path: string }>;
}

export function parseProcCgroup(text: string): ProcCgroup {
  const out: ProcCgroup = { v1: [] };
  for (const line of text.split('\n')) {
    const a = line.indexOf(':');
    const b = a < 0 ? -1 : line.indexOf(':', a + 1);
    if (b < 0) continue;
    const id = line.slice(0, a);
    const controllers = line.slice(a + 1, b);
    const p = line.slice(b + 1).trim();
    if (id === '0' && controllers === '') out.unified = p;
    else if (controllers !== '') out.v1.push({ controllers: controllers.split(','), path: p });
  }
  return out;
}

/** cgroup mounts from `/proc/self/mountinfo`: cgroup2 mount points and cgroup v1 hierarchies with their controllers. */
export interface CgroupMounts {
  cgroup2: Array<{ mountPoint: string; root: string }>;
  cgroup1: Array<{ mountPoint: string; controllers: string[] }>;
}

const unescapeMount = (s: string) => s.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));

const V1_CONTROLLERS = new Set(['cpu', 'cpuacct', 'cpuset', 'memory', 'io', 'blkio', 'pids']);

export function parseMountinfo(text: string): CgroupMounts {
  const out: CgroupMounts = { cgroup2: [], cgroup1: [] };
  for (const line of text.split('\n')) {
    const f = line.trim().split(' ');
    const dash = f.indexOf('-');
    if (dash < 6 || f.length < dash + 3) continue;
    const type = f[dash + 1];
    const root = unescapeMount(f[3] as string);
    const mountPoint = unescapeMount(f[4] as string);
    if (type === 'cgroup2') out.cgroup2.push({ mountPoint, root });
    else if (type === 'cgroup') {
      const opts = `${f[5] ?? ''},${f[dash + 3] ?? ''}`.split(',');
      out.cgroup1.push({ mountPoint, controllers: opts.filter((o) => V1_CONTROLLERS.has(o)) });
    }
  }
  return out;
}

/** A cpuset list (`0-3,8,10-11`) as sorted indices; undefined when malformed. */
export function parseCpuList(text: string): number[] | undefined {
  const s = text.trim();
  if (s === '') return [];
  const out = new Set<number>();
  for (const part of s.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) return undefined;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (b < a) return undefined;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

/** `cpu.max` (`max 100000`, `400000 100000`). */
export function parseCpuMax(text: string): { quota: number | 'max'; period: number } | undefined {
  const m = /^(max|\d+)\s+(\d+)$/.exec(text.trim());
  if (!m) return undefined;
  return { quota: m[1] === 'max' ? 'max' : Number(m[1]), period: Number(m[2]) };
}

/** `memory.max` and similar: bytes, or `max`. */
export function parseCgroupValue(text: string): number | 'max' | undefined {
  const s = text.trim();
  if (s === 'max') return 'max';
  return /^\d+$/.test(s) ? Number(s) : undefined;
}

/** `io.max`: device (`8:0`) to its keys (`rbps`, `wbps`, `riops`, `wiops`). */
export function parseIoMax(text: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const line of text.split('\n')) {
    const [dev, ...kv] = line.trim().split(/\s+/);
    if (!dev) continue;
    out.set(dev, Object.fromEntries(kv.map((t) => t.split('=') as [string, string]).filter(([, v]) => v)));
  }
  return out;
}

/** `/proc/<pid>/stat`: PID, command name and parent PID (the name may contain spaces and parentheses). */
export function parseProcStat(text: string): { pid: number; comm: string; ppid: number } | undefined {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return undefined;
  const pid = Number(text.slice(0, open).trim());
  const rest = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const ppid = Number(rest[1]);
  if (!Number.isInteger(pid) || !Number.isInteger(ppid)) return undefined;
  return { pid, comm: text.slice(open + 1, close), ppid };
}

// ---------------------------------------------------------------------------------------------------------------
// Requests and arguments

/** `devicelab-<id>.scope`, with characters systemd does not allow in unit names replaced by `_`. */
export function scopeUnitName(sessionId: string): string {
  const id = sessionId.replace(/[^A-Za-z0-9:_.-]/g, '_').slice(0, 200) || 'session';
  return `devicelab-${id}.scope`;
}

/** `systemd-run` arguments that create the scope (the command follows `--`). */
export function systemdRunArgs(linux: LinuxScopePlan, unit: string): string[] {
  const args = ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, `--slice=${linux.slice}`];
  args.push('-p', 'Delegate=yes');
  for (const [k, v] of linux.properties) args.push('-p', `${k}=${v}`);
  return args;
}

/** One limit the executor sets and reads back. */
export interface CgroupLimitRequest {
  limit: CgroupLimitKind;
  /** The report field the limit serves. */
  field: string;
  /** The plan entry's cgroup mechanism (`cgroup:cpuset.cpus`). */
  via: string;
  controller: 'cpuset' | 'memory' | 'cpu' | 'io';
  /** The file read back. */
  file: string;
  /** The file written on the `cgroup-child` path. */
  writeFile: string;
  /** The value the file should read back. */
  requested: string | number;
  /** The plan's value when the requested one differs from it (systemd's whole-percent `CPUQuota`). */
  planned?: string;
}

const DEFAULT_PERIOD_US = 100_000;

/** The `cpu.max` systemd writes for `CPUQuota=<pct>%` (default 100 ms period, at least 1 ms of quota). */
export function systemdCpuMax(cpuQuota: string): string | undefined {
  const m = /^(\d+(?:\.\d+)?)%$/.exec(cpuQuota.trim());
  if (!m) return undefined;
  const quota = Math.max(1000, Math.round(Number(m[1]) * 1000));
  return `${quota} ${DEFAULT_PERIOD_US}`;
}

/** The limits of a plan's Linux part, as the given mechanism sets them. */
export function cgroupRequests(linux: LinuxScopePlan, mechanism: LinuxScopeMechanism): CgroupLimitRequest[] {
  const f = linux.cgroupFiles;
  const out: CgroupLimitRequest[] = [];
  const cpus = f['cpuset.cpus'];
  if (cpus !== undefined)
    out.push({
      limit: 'cpuset',
      field: 'performance.cores',
      via: 'cgroup:cpuset.cpus',
      controller: 'cpuset',
      file: 'cpuset.cpus.effective',
      writeFile: 'cpuset.cpus',
      requested: cpus,
    });
  const mem = f['memory.max'];
  if (mem !== undefined)
    out.push({
      limit: 'memory-max',
      field: 'memory.enforceGB',
      via: 'cgroup:memory.max',
      controller: 'memory',
      file: 'memory.max',
      writeFile: 'memory.max',
      requested: Number(mem),
    });
  const cpuMax = f['cpu.max'];
  if (cpuMax !== undefined) {
    const quota = linux.properties.find(([k]) => k === 'CPUQuota')?.[1];
    const viaSystemd = mechanism === 'systemd-scope' && quota !== undefined ? systemdCpuMax(quota) : undefined;
    const requested = viaSystemd ?? cpuMax;
    out.push({
      limit: 'cpu-max',
      field: 'performance.cpuThrottle',
      via: 'cgroup:cpu.max',
      controller: 'cpu',
      file: 'cpu.max',
      writeFile: 'cpu.max',
      requested,
      ...(requested !== cpuMax ? { planned: cpuMax } : {}),
    });
  }
  const io = f['io.max'];
  if (io !== undefined)
    out.push({
      limit: 'io-max',
      field: 'storage.throughput',
      via: 'cgroup:io.max',
      controller: 'io',
      file: 'io.max',
      writeFile: 'io.max',
      requested: io,
    });
  return out;
}

/** Controllers the plan's files need (`cpuset`, `cpu`, `memory`, `io`, `pids`). */
export function neededControllers(linux: LinuxScopePlan): string[] {
  const order = ['cpuset', 'cpu', 'memory', 'io', 'pids'];
  const used = new Set(Object.keys(linux.cgroupFiles).map((file) => file.split('.')[0] as string));
  return order.filter((c) => used.has(c));
}

/** The files the `cgroup-child` path writes, in order. */
export function cgroupChildWrites(linux: LinuxScopePlan): Array<[string, string]> {
  const order = [
    'cpuset.cpus',
    'cpu.max',
    'memory.max',
    'memory.high',
    'memory.swap.max',
    'memory.oom.group',
    'io.max',
    'pids.max',
  ];
  const f = linux.cgroupFiles;
  const known = order.filter((k) => f[k] !== undefined).map((k): [string, string] => [k, f[k] as string]);
  const rest = Object.keys(f)
    .filter((k) => !order.includes(k))
    .map((k): [string, string] => [k, f[k] as string]);
  return [...known, ...rest];
}

/**
 * The shell script of the `cgroup-child` path: the shell writes its own PID to the cgroup's `cgroup.procs` (`$1`), then
 * execs the command. A failed move does not keep the browser from starting; the read-back reports it.
 */
export const CHILD_SCRIPT =
  '{ echo $$ > "$1"; } 2>/dev/null || echo "devicelab: could not move into $1" >&2; shift; exec "$@"';

/** `/bin/sh -c <script> devicelab-cgroup <cgroup.procs> <executable> <args...>`. */
export function cgroupChildCommand(procsFile: string, spec: Pick<JobLaunchSpec, 'executable' | 'args'>) {
  return {
    command: '/bin/sh',
    args: ['-c', CHILD_SCRIPT, 'devicelab-cgroup', procsFile, spec.executable, ...spec.args],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Result mapping

/** What the read-back found: the process's cgroup and the files in it (undefined: missing). */
export interface ScopeReadback {
  /** The cgroup the executor put the process in. */
  expected: string;
  /** The process's cgroup (`/proc/<pid>/cgroup`). */
  cgroup?: string;
  inScope: boolean;
  files: Record<string, string | undefined>;
}

const result = (
  req: CgroupLimitRequest,
  status: JobLimitResult['status'],
  extra: Partial<JobLimitResult> = {},
): JobLimitResult => ({
  limit: req.limit,
  field: req.field,
  via: req.via,
  requested: req.requested,
  status,
  ...extra,
});

const sameSet = (a: number[] | undefined, b: number[] | undefined) =>
  a !== undefined && b !== undefined && a.length === b.length && a.every((x, i) => x === b[i]);

/** Largest page size Linux uses (arm64 64K pages); `memory.max` reads back rounded down to a page. */
const MAX_PAGE = 65_536;

function compare(req: CgroupLimitRequest, files: ScopeReadback['files']): { observed: unknown; match: boolean } {
  const raw = (files[req.file] ?? '').trim();
  switch (req.limit) {
    case 'cpuset': {
      const cpus = files['cpuset.cpus']?.trim();
      const observed = { ...(cpus === undefined ? {} : { cpus }), effective: raw };
      return { observed, match: sameSet(parseCpuList(raw), parseCpuList(String(req.requested))) };
    }
    case 'memory-max': {
      const v = parseCgroupValue(raw);
      const want = req.requested as number;
      return { observed: v ?? raw, match: typeof v === 'number' && v <= want && want - v < MAX_PAGE };
    }
    case 'cpu-max': {
      const got = parseCpuMax(raw);
      const want = parseCpuMax(String(req.requested));
      return {
        observed: raw,
        match: got !== undefined && want !== undefined && got.quota === want.quota && got.period === want.period,
      };
    }
    case 'io-max': {
      const lines = parseIoMax(raw);
      const [dev, want] = [...parseIoMax(String(req.requested))][0] ?? [];
      if (!dev || !want) return { observed: raw, match: false };
      const candidates = /^\d+:\d+$/.test(dev) ? [lines.get(dev)] : [...lines.values()];
      const match = candidates.some((got) => got && Object.entries(want).every(([k, v]) => got[k] === v));
      return { observed: raw, match };
    }
  }
}

function describeOutside(list: OutsideProcess[]): string {
  const one = (p: OutsideProcess) => `${p.name || 'process'} pid ${p.pid}${p.cgroup ? ` (cgroup ${p.cgroup})` : ''}`;
  const shown = list.slice(0, 8).map(one).join(', ');
  return `${list.length} browser process(es) outside the cgroup: ${shown}${list.length > 8 ? ', ...' : ''}`;
}

export interface ScopeResultOptions {
  mechanism?: LinuxScopeMechanism;
  /** The tree check: processes outside the cgroup make every limit `approximate`. */
  check?: JobTreeCheck;
  /** `cgroup-child`: write errors per file (errno code and message). */
  writeErrors?: Record<string, { code?: string; message: string }>;
}

/**
 * Maps the read-back to one result per limit: `exact` when the file reads back what was requested and no process of
 * the tree is outside the cgroup; `approximate` / `readback-mismatch` for a different value or a process outside;
 * `unsupported` when the process is not in the cgroup (`not-applied`) or the controller's file is missing
 * (`delegate-missing`).
 */
export function mapScopeResults(
  requests: CgroupLimitRequest[],
  rb: ScopeReadback,
  opts: ScopeResultOptions = {},
): JobLimitResult[] {
  const outside = opts.check?.outside ?? [];
  return requests.map((req) => {
    const plannedNote = req.planned
      ? {
          note: `systemd's CPUQuota takes whole percents: cpu.max ${req.requested} (the plan's value is ${req.planned})`,
        }
      : {};
    if (!rb.inScope) {
      return result(req, 'unsupported', {
        reason: reason('not-applied', `the process is in ${rb.cgroup ?? 'an unknown cgroup'}, not in ${rb.expected}`),
      });
    }
    const failed = opts.writeErrors?.[req.writeFile];
    if (failed) {
      const code: ReasonCode =
        failed.code === 'ENOENT' ? 'delegate-missing' : failed.code === 'EACCES' ? 'host-limited' : 'not-applied';
      return result(req, 'unsupported', {
        reason: reason(code, `writing ${req.writeFile} in ${rb.expected} failed: ${failed.message}`),
      });
    }
    if (rb.files[req.file] === undefined) {
      const where =
        opts.mechanism === 'cgroup-child'
          ? `it is not enabled in the parent's cgroup.subtree_control`
          : `user@.service does not delegate it (Delegate= lacks ${req.controller})`;
      return result(req, 'unsupported', {
        reason: reason(
          'delegate-missing',
          `${req.file} is missing in ${rb.cgroup ?? rb.expected}: the ${req.controller} controller is not enabled for the cgroup; ${where}`,
        ),
      });
    }
    const { observed, match } = compare(req, rb.files);
    if (match && outside.length === 0) return result(req, 'exact', { observed, ...plannedNote });
    return result(req, 'approximate', {
      observed,
      reason: reason(
        'readback-mismatch',
        match ? describeOutside(outside) : 'the value read back differs from the one set',
      ),
      ...(match ? { outside } : {}),
      ...plannedNote,
    });
  });
}

/** Results for a Linux plan the executor does not apply here (every limit `unsupported` with the reason). */
export function linuxNotApplied(plan: ResourcePlan, why: Reason): JobLimitResult[] {
  if (!plan.linux) return [];
  return cgroupRequests(plan.linux, 'systemd-scope').map((req) => result(req, 'unsupported', { reason: why }));
}

// ---------------------------------------------------------------------------------------------------------------
// Detection

/** What the host offers, and the mechanism the executor uses. */
export interface LinuxHostDetection {
  /** Undefined when nothing can be applied (see `reason`). */
  mechanism?: LinuxScopeMechanism;
  /** Why nothing can be applied. */
  reason?: Reason;
  /** The cgroup v2 unified hierarchy is mounted and no controller the plan needs is on cgroup v1. */
  unified: boolean;
  /** cgroup2 mount point (`/sys/fs/cgroup`). */
  cgroupRoot?: string;
  /** This process's cgroup. */
  ownCgroup?: string;
  userSystemd: {
    running: boolean;
    /** `systemctl --user is-system-running` output (`running`, `degraded`, `offline`) or why it did not run. */
    state?: string;
    /** The user manager's cgroup and the controllers delegated to it. */
    cgroup?: string;
    controllers?: string[];
    /** The probe scope's error, when it failed. */
    probe?: string;
  };
  /** `cgroup-child`: the delegated cgroup the session's cgroup is created in. */
  delegatedParent?: string;
  /** Controllers the plan needs that the chosen subtree does not have. */
  missingControllers: string[];
  notes: string[];
}

export interface LinuxScopeOptions {
  /** Default `process.platform`; the executor runs only on `linux`. */
  platform?: NodeJS.Platform;
  /** Default {@link nodeLinuxSystem}; tests inject a fake. */
  system?: LinuxSystem;
  /** Names the scope (`devicelab-<sessionId>.scope`); default a random id. */
  sessionId?: string;
  /** `auto` (default): the systemd scope, else a delegated child cgroup. */
  mechanism?: 'auto' | LinuxScopeMechanism;
  /** Limit for each detection command and for the process to appear in the cgroup, ms; default 10000. */
  timeoutMs?: number;
  /** How often the process tree is checked while the session runs, ms; default 1000, 0 turns it off. */
  checkIntervalMs?: number;
}

const firstLine = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean) ?? '';

const RUNNING_STATES = new Set(['running', 'degraded', 'starting', 'initializing']);

/**
 * Detects the mechanism: cgroup v2 unified hierarchy, then the user manager (`systemctl --user is-system-running`,
 * a probe scope with the plan's properties), then a delegated, writable parent of this process's cgroup.
 */
export async function detectLinuxHost(
  sys: LinuxSystem,
  linux: LinuxScopePlan,
  opts: { mechanism?: 'auto' | LinuxScopeMechanism; timeoutMs?: number; probeUnit?: string } = {},
): Promise<LinuxHostDetection> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const mode = opts.mechanism ?? 'auto';
  const det: LinuxHostDetection = {
    unified: false,
    userSystemd: { running: false },
    missingControllers: [],
    notes: [],
  };
  const fail = (code: ReasonCode, detail: string): LinuxHostDetection => ({ ...det, reason: reason(code, detail) });
  const mounts = parseMountinfo((await sys.readFile('/proc/self/mountinfo')) ?? '');
  const v2 = mounts.cgroup2.find((m) => m.root === '/') ?? mounts.cgroup2[0];
  if (!v2)
    return fail(
      'host-limited',
      'no cgroup2 filesystem is mounted (a cgroup v1 host): the limits need the cgroup v2 unified hierarchy',
    );
  const needed = neededControllers(linux);
  const onV1 = [...new Set(mounts.cgroup1.flatMap((m) => m.controllers))].filter(
    (c) =>
      needed.includes(c) || (c === 'blkio' && needed.includes('io')) || (c === 'cpuacct' && needed.includes('cpu')),
  );
  if (onV1.length)
    return fail(
      'host-limited',
      `hybrid cgroup hierarchy: ${onV1.join(', ')} ${onV1.length > 1 ? 'are' : 'is'} on cgroup v1; the limits need the cgroup v2 unified hierarchy (systemd.unified_cgroup_hierarchy=1)`,
    );
  const own = parseProcCgroup((await sys.readFile('/proc/self/cgroup')) ?? '').unified;
  if (own === undefined) return fail('host-limited', 'no cgroup v2 entry in /proc/self/cgroup');
  det.unified = true;
  det.cgroupRoot = v2.mountPoint;
  det.ownCgroup = own;
  const root = v2.mountPoint;
  const controllersAt = async (cg: string) => {
    const text = await sys.readFile(posix.join(root, cg, 'cgroup.controllers'));
    return text === undefined ? undefined : text.trim().split(/\s+/).filter(Boolean);
  };
  const uid = sys.uid();

  let systemdFailure: string | undefined;
  if (mode !== 'cgroup-child') {
    const st = await sys.run('systemctl', ['--user', 'is-system-running'], timeoutMs);
    const state = st.error ? `systemctl: ${st.error}` : firstLine(st.stdout) || firstLine(st.stderr) || 'no answer';
    det.userSystemd.state = state;
    det.userSystemd.running = !st.error && RUNNING_STATES.has(firstLine(st.stdout));
    if (det.userSystemd.running) {
      if (uid !== undefined) {
        const mgr = `/user.slice/user-${uid}.slice/user@${uid}.service`;
        const controllers = await controllersAt(mgr);
        if (controllers) {
          det.userSystemd.cgroup = mgr;
          det.userSystemd.controllers = controllers;
        }
      }
      const unit = opts.probeUnit ?? scopeUnitName(`probe-${randomUUID().slice(0, 8)}`);
      const probe = await sys.run('systemd-run', [...systemdRunArgs(linux, unit), '--', 'true'], timeoutMs);
      if (probe.code === 0) {
        det.mechanism = 'systemd-scope';
        const have = det.userSystemd.controllers;
        if (have) det.missingControllers = needed.filter((c) => !have.includes(c));
        else
          det.notes.push('the user manager cgroup was not found; delegated controllers are known after the read-back');
      } else {
        const why = probe.error ?? (firstLine(probe.stderr) || `exit code ${probe.code}`);
        det.userSystemd.probe = why;
        systemdFailure = `systemd-run --user --scope failed: ${why}`;
      }
    } else {
      systemdFailure = `no user systemd manager (systemctl --user is-system-running: ${state})`;
    }
    if (det.missingControllers.length)
      det.notes.push(
        `user@.service does not delegate ${det.missingControllers.join(', ')}: those limits cannot be set (a drop-in with Delegate=${needed.join(' ')} adds them)`,
      );
  }

  let childFailure: string | undefined;
  if (!det.mechanism && mode !== 'systemd-scope') {
    if (own === '/') childFailure = 'this process is in the root cgroup';
    else {
      const parent = posix.dirname(own);
      const dir = posix.join(root, parent);
      const ok =
        (await sys.writable(dir)) &&
        (await sys.writable(posix.join(dir, 'cgroup.procs'))) &&
        (await sys.writable(posix.join(dir, 'cgroup.subtree_control')));
      if (ok) {
        det.mechanism = 'cgroup-child';
        det.delegatedParent = parent;
        const have = await controllersAt(parent);
        if (have) det.missingControllers = needed.filter((c) => !have.includes(c));
        if (det.missingControllers.length)
          det.notes.push(`the cgroup ${parent} does not have ${det.missingControllers.join(', ')}`);
      } else {
        childFailure = `the cgroup ${parent} is not writable${uid === undefined ? '' : ` by uid ${uid}`} (not delegated)`;
      }
    }
  }
  if (!det.mechanism) {
    const parts = [systemdFailure, childFailure].filter(Boolean);
    return fail('host-limited', parts.join('; and '));
  }
  return det;
}

// ---------------------------------------------------------------------------------------------------------------
// Read-back and the tree check

const READ_FILES = [
  'cpuset.cpus',
  'cpuset.cpus.effective',
  'memory.max',
  'memory.high',
  'memory.swap.max',
  'cpu.max',
  'io.max',
  'pids.max',
];

/** Reads `/proc/<pid>/cgroup` and the limit files of that cgroup. */
export async function readScope(
  sys: LinuxSystem,
  cgroupRoot: string,
  pid: number,
  expected: string,
  inside: (cgroup: string) => boolean,
): Promise<ScopeReadback> {
  const cgroup = parseProcCgroup((await sys.readFile(`/proc/${pid}/cgroup`)) ?? '').unified;
  const inScope = cgroup !== undefined && inside(cgroup);
  const dir = posix.join(cgroupRoot, cgroup ?? expected);
  const files: Record<string, string | undefined> = {};
  await Promise.all(
    READ_FILES.map(async (f) => {
      files[f] = (await sys.readFile(posix.join(dir, f)))?.trim();
    }),
  );
  return { expected, ...(cgroup === undefined ? {} : { cgroup }), inScope, files };
}

/** Accumulates tree checks over a session: every process seen, every process found outside. */
export interface TreeTracker {
  seen: Set<number>;
  outside: Map<number, OutsideProcess>;
}

export const newTreeTracker = (): TreeTracker => ({ seen: new Set(), outside: new Map() });

/** `cgroup` is the scope itself or a cgroup below it (the scope is delegated). */
export const insideCgroup = (scope: string) => (cgroup: string) => cgroup === scope || cgroup.startsWith(`${scope}/`);

/**
 * Checks the process tree of `root` (parent PIDs from `/proc/<pid>/stat`) against the cgroup and adds to the tracker.
 * Returns the check so far (processes that already exited included).
 */
export async function checkTree(
  sys: LinuxSystem,
  root: number,
  scope: string,
  tracker: TreeTracker = newTreeTracker(),
): Promise<JobTreeCheck> {
  const pids = await sys.listPids();
  const stats = await Promise.all(
    pids.map(async (pid) => parseProcStat((await sys.readFile(`/proc/${pid}/stat`)) ?? '')),
  );
  const children = new Map<number, Array<{ pid: number; comm: string }>>();
  const names = new Map<number, string>();
  for (const s of stats) {
    if (!s) continue;
    names.set(s.pid, s.comm);
    const list = children.get(s.ppid) ?? [];
    list.push({ pid: s.pid, comm: s.comm });
    children.set(s.ppid, list);
  }
  const tree: number[] = [];
  if (names.has(root)) {
    const queue = [root];
    const visited = new Set<number>();
    while (queue.length) {
      const pid = queue.shift() as number;
      if (visited.has(pid)) continue;
      visited.add(pid);
      tree.push(pid);
      for (const c of children.get(pid) ?? []) queue.push(c.pid);
    }
  }
  const inside = insideCgroup(scope);
  await Promise.all(
    tree.map(async (pid) => {
      const cg = parseProcCgroup((await sys.readFile(`/proc/${pid}/cgroup`)) ?? '').unified;
      if (cg === undefined) return; // exited meanwhile
      tracker.seen.add(pid);
      if (!inside(cg)) {
        const name = names.get(pid);
        tracker.outside.set(pid, { pid, ...(name ? { name } : {}), cgroup: cg });
      }
    }),
  );
  return { root, processes: tracker.seen.size, outside: [...tracker.outside.values()] };
}

// ---------------------------------------------------------------------------------------------------------------
// The executor

export interface LinuxScopeHandle {
  pid: number;
  /** The process is in the cgroup. */
  applied: boolean;
  /** One result per limit; {@link LinuxScopeHandle.verify} updates them. */
  results: JobLimitResult[];
  mechanism?: LinuxScopeMechanism;
  /** `systemd-scope`: the transient unit. */
  unit?: string;
  /** The process's cgroup. */
  cgroup?: string;
  /** The last tree check. */
  check?: JobTreeCheck;
  host?: LinuxHostDetection;
  /** Limits stay until the last process of the cgroup exits. */
  lifetime: 'process-tree';
  notes: string[];
  /** Reads the limits back again and checks the tree; never throws. */
  verify(timeoutMs?: number): Promise<JobTreeCheck | undefined>;
  /** Stops the timers; once the process has exited, ends what is left in the cgroup. Idempotent. */
  release(): Promise<void>;
}

export type LinuxLaunchResult =
  { ok: true; process: LaunchedProcess; handle: LinuxScopeHandle } | { ok: false; error: string };

export interface PreparedLinuxScope {
  /** Resolves once detection is done. Await it before starting the process. */
  ready: Promise<void>;
  /** The executor runs here (Linux, a Linux plan with limits); whether a mechanism exists is known after `ready`. */
  canLaunch: boolean;
  /** The detection result, after `ready`. */
  detection(): LinuxHostDetection | undefined;
  /** Starts the process inside the cgroup. On failure nothing runs (or it was ended) and the caller may start it. */
  launch(spec: JobLaunchSpec): Promise<LinuxLaunchResult>;
  /** A process started by someone else is not moved: results `unsupported` / `not-applied` (or the host's reason). */
  apply(pid: number): Promise<LinuxScopeHandle>;
  dispose(): void;
}

function plainHandle(pid: number, results: JobLimitResult[], extra: Partial<LinuxScopeHandle> = {}): LinuxScopeHandle {
  return {
    pid,
    applied: false,
    results,
    lifetime: 'process-tree',
    notes: [],
    verify: async () => undefined,
    release: async () => undefined,
    ...extra,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const MECHANISM_NOTE: Record<LinuxScopeMechanism, string> = {
  'systemd-scope':
    'started inside a transient systemd user scope (systemd-run --scope execs the browser in place): every child process is in it',
  'cgroup-child':
    'started inside a child cgroup of the delegated subtree (the shell moved itself in, then exec): every child process is in it',
};

/**
 * Prepares the Linux executor for a plan: detection starts now (`ready`). No system change before `launch`, except the
 * probe scope systemd-run creates and removes during detection.
 */
export function prepareLinuxScope(plan: ResourcePlan, opts: LinuxScopeOptions = {}): PreparedLinuxScope {
  const platform = opts.platform ?? process.platform;
  const sys = opts.system ?? nodeLinuxSystem;
  const unavailable = (error: string) => async (): Promise<LinuxLaunchResult> => ({ ok: false, error });
  const linux = plan.linux;
  if (plan.host !== 'linux' || !linux) {
    return {
      ready: Promise.resolve(),
      canLaunch: false,
      detection: () => undefined,
      launch: unavailable('no Linux cgroup plan for this host'),
      apply: async (pid) => plainHandle(pid, [], { notes: ['no Linux cgroup plan for this host'] }),
      dispose: () => undefined,
    };
  }
  if (platform !== 'linux') {
    const why = reason('not-applied', `planned for a Linux host; this process runs on ${platform}`);
    return {
      ready: Promise.resolve(),
      canLaunch: false,
      detection: () => undefined,
      launch: unavailable(why.detail as string),
      apply: async (pid) => plainHandle(pid, linuxNotApplied(plan, why)),
      dispose: () => undefined,
    };
  }
  if (cgroupRequests(linux, 'systemd-scope').length === 0) {
    return {
      ready: Promise.resolve(),
      canLaunch: false,
      detection: () => undefined,
      launch: unavailable('no cgroup limit to apply'),
      apply: async (pid) => plainHandle(pid, [], { notes: ['no cgroup limit to apply'] }),
      dispose: () => undefined,
    };
  }
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const interval = opts.checkIntervalMs ?? 1000;
  const sessionId = opts.sessionId ?? `${process.pid}-${randomUUID().slice(0, 8)}`;
  const unit = scopeUnitName(sessionId);
  let det: LinuxHostDetection | undefined;
  const ready = detectLinuxHost(sys, linux, {
    mechanism: opts.mechanism ?? 'auto',
    timeoutMs,
    probeUnit: scopeUnitName(`${sessionId}-probe`),
  }).then(
    (d) => {
      det = d;
    },
    (e: Error) => {
      det = {
        unified: false,
        userSystemd: { running: false },
        missingControllers: [],
        notes: [],
        reason: reason('not-applied', `detection failed: ${e.message}`),
      };
    },
  );
  let used = false;
  /** Why the last launch with a detected mechanism failed (the caller then starts the process without limits). */
  let launchError: string | undefined;
  const timers = new Set<NodeJS.Timeout>();
  const hostReason = (d: LinuxHostDetection | undefined) =>
    d?.reason ?? reason('not-applied', 'no cgroup mechanism was detected');

  return {
    ready,
    canLaunch: true,
    detection: () => det,
    async launch(spec) {
      await ready;
      const d = det;
      if (!d?.mechanism || !d.cgroupRoot || !d.ownCgroup) return { ok: false, error: hostReason(d).detail ?? '' };
      if (used) return { ok: false, error: 'the cgroup is already used by a process' };
      used = true;
      const root = d.cgroupRoot;
      const mechanism = d.mechanism;
      const requests = cgroupRequests(linux, mechanism);
      const env = { ...process.env, ...spec.env };
      const notes = [MECHANISM_NOTE[mechanism], ...d.notes];
      let command: string;
      let args: string[];
      let expected: string;
      let inside: (cg: string) => boolean;
      const writeErrors: Record<string, { code?: string; message: string }> = {};
      let childDir: string | undefined;
      if (mechanism === 'systemd-scope') {
        command = 'systemd-run';
        args = [...systemdRunArgs(linux, unit), '--', spec.executable, ...spec.args];
        expected = unit;
        inside = (cg) => cg.split('/').includes(unit);
      } else {
        const parent = d.delegatedParent as string;
        const cg = posix.join(parent, unit.replace(/\.scope$/, ''));
        childDir = posix.join(root, cg);
        // Enable the controllers the plan needs in the parent (fails, harmlessly, when the parent has processes).
        const sub = ((await sys.readFile(posix.join(root, parent, 'cgroup.subtree_control'))) ?? '').split(/\s+/);
        const available = ((await sys.readFile(posix.join(root, parent, 'cgroup.controllers'))) ?? '').split(/\s+/);
        for (const c of neededControllers(linux)) {
          if (sub.includes(c) || !available.includes(c)) continue;
          await sys
            .writeFile(posix.join(root, parent, 'cgroup.subtree_control'), `+${c}`)
            .catch((e: Error) => notes.push(`enabling ${c} in ${parent} failed: ${e.message}`));
        }
        try {
          await sys.mkdir(childDir);
        } catch (e) {
          used = false;
          launchError = `cannot create the cgroup ${childDir}: ${(e as Error).message}`;
          return { ok: false, error: launchError };
        }
        for (const [file, value] of cgroupChildWrites(linux)) {
          try {
            await sys.writeFile(posix.join(childDir, file), value);
          } catch (e) {
            const err = e as NodeJS.ErrnoException;
            writeErrors[file] = { ...(err.code ? { code: err.code } : {}), message: err.message };
          }
        }
        ({ command, args } = cgroupChildCommand(posix.join(childDir, 'cgroup.procs'), spec));
        expected = cg;
        inside = insideCgroup(cg);
      }
      const removeChild = async () => {
        if (childDir) await sys.rmdir(childDir).catch(() => undefined);
      };
      const child = sys.spawn(command, args, {
        pipe: spec.transport === 'pipe',
        env,
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
      });
      try {
        await child.spawned;
      } catch (e) {
        used = false;
        await removeChild();
        launchError = `${command} could not be started: ${(e as Error).message}`;
        return { ok: false, error: launchError };
      }
      const pid = child.pid as number;
      const stderr = new PassThrough();
      let head = '';
      const onHead = (chunk: Buffer | string) => {
        if (head.length < 4096) head += chunk.toString();
      };
      child.stderr.on('data', onHead);
      child.stderr.pipe(stderr);
      let exited = false;
      void child.exited.then(() => {
        exited = true;
      });

      // Wait until the process is in the cgroup (systemd-run moves itself in, then execs) or ends.
      const end = Date.now() + timeoutMs;
      let cgroup: string | undefined;
      for (;;) {
        cgroup = parseProcCgroup((await sys.readFile(`/proc/${pid}/cgroup`)) ?? '').unified;
        if (cgroup !== undefined && inside(cgroup)) break;
        if (exited || Date.now() > end) break;
        await sleep(20);
      }
      const inScope = cgroup !== undefined && inside(cgroup);
      if (!inScope && exited) {
        // Nothing ran inside the cgroup: systemd-run (or the shell) failed before exec.
        const ex = await child.exited;
        child.stderr.off('data', onHead);
        await removeChild();
        used = false;
        launchError = `${command} exited (code ${ex.code}${ex.signal ? `, ${ex.signal}` : ''}) before the process was in the cgroup${head.trim() ? `: ${firstLine(head)}` : ''}`;
        return { ok: false, error: launchError };
      }
      child.stderr.off('data', onHead);
      const scope = inScope ? (cgroup as string) : expected;
      const tracker = newTreeTracker();
      const read = async (): Promise<JobLimitResult[]> => {
        let check: JobTreeCheck | undefined;
        if (inScope) check = await checkTree(sys, pid, scope, tracker);
        let rb = await readScope(sys, root, pid, scope, inside);
        // systemd applies the properties while it starts the unit; give a value that is not there yet a moment.
        for (let i = 0; i < 5 && rb.inScope && !exited; i++) {
          const r = mapScopeResults(requests, rb, { mechanism, writeErrors });
          if (r.every((x) => x.status === 'exact' || x.status === 'unsupported')) break;
          await sleep(100);
          rb = await readScope(sys, root, pid, scope, inside);
        }
        if (check) handle.check = check;
        if (rb.cgroup !== undefined) handle.cgroup = rb.cgroup;
        return mapScopeResults(requests, rb, { mechanism, writeErrors, ...(check ? { check } : {}) });
      };
      let released = false;
      const handle: LinuxScopeHandle = plainHandle(pid, [], {
        applied: inScope,
        mechanism,
        ...(mechanism === 'systemd-scope' ? { unit } : {}),
        ...(cgroup === undefined ? {} : { cgroup }),
        host: d,
        notes,
        verify: async (limitMs = 10_000) => {
          if (!inScope || exited) return handle.check;
          let timer: NodeJS.Timeout | undefined;
          const results = await Promise.race([
            read().catch(() => undefined),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), limitMs);
            }),
          ]);
          clearTimeout(timer);
          if (results && !exited) handle.results = results;
          else if (!results) {
            const note = 'the read-back before close did not finish';
            if (!handle.notes.includes(note)) handle.notes.push(note);
          }
          return handle.check;
        },
        release: async () => {
          if (released) return;
          released = true;
          for (const t of timers) clearInterval(t);
          timers.clear();
          if (!exited) return;
          if (mechanism === 'systemd-scope') {
            // Ends processes the browser left behind; the scope is gone already when there are none.
            await sys.run('systemctl', ['--user', 'stop', unit], timeoutMs).catch(() => undefined);
          } else if (childDir) {
            await sys.writeFile(posix.join(childDir, 'cgroup.kill'), '1').catch(() => undefined);
            for (let i = 0; i < 20; i++) {
              try {
                await sys.rmdir(childDir);
                break;
              } catch {
                await sleep(100);
              }
            }
          }
        },
      });
      handle.results = await read();
      if (!inScope) handle.notes.push(`the process did not appear in ${expected} within ${timeoutMs} ms`);
      if (inScope && interval > 0) {
        const t = setInterval(() => {
          if (exited) {
            clearInterval(t);
            timers.delete(t);
            return;
          }
          void checkTree(sys, pid, scope, tracker)
            .then((c) => {
              if (!exited) handle.check = c;
            })
            .catch(() => undefined);
        }, interval);
        t.unref();
        timers.add(t);
      }
      const proc: LaunchedProcess = {
        pid,
        stderr,
        exited: child.exited,
        ...(child.pipe ? { pipe: child.pipe } : {}),
        kill: () => child.kill(),
      };
      return { ok: true, process: proc, handle };
    },
    async apply(pid) {
      await ready;
      const d = det;
      const why = !d?.mechanism
        ? hostReason(d)
        : launchError
          ? reason('not-applied', `starting the browser inside the cgroup failed: ${launchError}`)
          : reason(
              'not-applied',
              'the browser was started by another launcher; the Linux executor applies the cgroup only by starting the browser inside it',
            );
      return plainHandle(pid, linuxNotApplied(plan, why), { ...(d ? { host: d } : {}) });
    },
    dispose() {
      for (const t of timers) clearInterval(t);
      timers.clear();
    },
  };
}
