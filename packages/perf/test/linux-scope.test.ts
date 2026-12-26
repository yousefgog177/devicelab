/**
 * The Linux cgroup executor (src/linux-scope.ts). Everything above the Linux-only block runs on every OS with fixtures
 * and a fake system (no /proc, no systemd). The Linux-only block starts a harmless child with a grandchild inside a real
 * transient systemd user scope; it skips when the host has no user manager (GitHub-hosted runners have none).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { REASON_CODES } from '@devicelab/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHILD_SCRIPT,
  type CommandResult,
  cgroupChildCommand,
  cgroupChildWrites,
  cgroupRequests,
  checkTree,
  detectLinuxHost,
  type LinuxSystem,
  linuxNotApplied,
  mapScopeResults,
  neededControllers,
  parseCgroupValue,
  parseCpuList,
  parseCpuMax,
  parseIoMax,
  parseMountinfo,
  parseProcCgroup,
  parseProcStat,
  planResources,
  prepareLinuxScope,
  type ResourcePlan,
  type ScopeReadback,
  type SpawnedChild,
  scopeUnitName,
  systemdCpuMax,
  systemdRunArgs,
} from '../src/index.js';

const GIB = 1024 ** 3;
const linuxHost = { os: 'linux', logicalProcessors: 8, memoryGB: 16, cgroupDelegation: true } as const;
/** 4 logical processors, a 2 GiB memory limit and a 3x CPU rate: cpu.max 133333 100000, CPUQuota=133%. */
const linuxPlan = (): ResourcePlan =>
  planResources({ logicalProcessors: 4, enforceGB: 2, cpu: { mode: 'rate', rate: 3 } }, linuxHost, { sessionId: 't' });
const L = () => linuxPlan().linux as NonNullable<ResourcePlan['linux']>;

// --- fixtures ---------------------------------------------------------------------------------------------------

const MOUNTINFO_V2 = [
  '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
  '24 30 0:22 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime shared:9 - cgroup2 cgroup2 rw,nsdelegate,memory_recursiveprot',
  '25 22 0:23 / /proc rw,nosuid,nodev,noexec,relatime shared:12 - proc proc rw',
].join('\n');
const MOUNTINFO_HYBRID = [
  '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
  '26 22 0:24 / /sys/fs/cgroup ro,nosuid,nodev,noexec shared:9 - tmpfs tmpfs ro,mode=755',
  '27 26 0:25 / /sys/fs/cgroup/unified rw,nosuid,nodev,noexec,relatime shared:10 - cgroup2 cgroup2 rw,nsdelegate',
  '28 26 0:26 / /sys/fs/cgroup/systemd rw,nosuid,nodev,noexec,relatime shared:11 - cgroup cgroup rw,xattr,name=systemd',
  '35 26 0:30 / /sys/fs/cgroup/cpu,cpuacct rw,nosuid,nodev,noexec,relatime shared:12 - cgroup cgroup rw,cpu,cpuacct',
  '36 26 0:31 / /sys/fs/cgroup/memory rw,nosuid,nodev,noexec,relatime shared:13 - cgroup cgroup rw,memory',
].join('\n');
const MOUNTINFO_V1 = [
  '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
  '35 26 0:30 / /sys/fs/cgroup/cpu,cpuacct rw,nosuid,nodev,noexec,relatime shared:12 - cgroup cgroup rw,cpu,cpuacct',
].join('\n');
const MANAGER = '/user.slice/user-1000.slice/user@1000.service';
const OWN = `${MANAGER}/app.slice/run-u7.service`;
const SCOPE = `${MANAGER}/devicelab.slice/devicelab-t1.scope`;
const CG = '/sys/fs/cgroup';

// --- fake system ------------------------------------------------------------------------------------------------

type Errno = Error & { code?: string };
const errno = (code: string, message: string): Errno => Object.assign(new Error(message), { code });

class FakeSystem implements LinuxSystem {
  files = new Map<string, string>();
  writable_ = new Set<string>();
  runs: string[][] = [];
  writes: Array<[string, string]> = [];
  dirs: string[] = [];
  removed: string[] = [];
  spawns: Array<{ command: string; args: readonly string[]; pipe: boolean; env: NodeJS.ProcessEnv }> = [];
  failWrites = new Map<string, Errno>();
  /** Answers per command line (`systemctl --user is-system-running`). */
  answer: (cmd: string, args: readonly string[]) => CommandResult = (cmd, args) => {
    if (cmd === 'systemctl' && args[1] === 'is-system-running') return { code: 0, stdout: 'running\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  /** Called when a process is spawned, with its PID: sets its cgroup and the limit files. */
  onSpawn: (pid: number, command: string, args: readonly string[]) => void = () => undefined;
  exit: (code: number | null) => void = () => undefined;
  nextPid = 4300;

  constructor(mountinfo = MOUNTINFO_V2, own = OWN) {
    this.files.set('/proc/self/mountinfo', mountinfo);
    this.files.set('/proc/self/cgroup', `0::${own}\n`);
  }
  async readFile(file: string) {
    return this.files.get(file);
  }
  async writeFile(file: string, data: string) {
    const fail = this.failWrites.get(file);
    if (fail) throw fail;
    this.writes.push([file, data]);
    this.files.set(file, data);
  }
  async mkdir(dir: string) {
    this.dirs.push(dir);
  }
  async rmdir(dir: string) {
    this.removed.push(dir);
  }
  async writable(file: string) {
    return this.writable_.has(file);
  }
  async listPids() {
    return [...this.files.keys()]
      .map((f) => /^\/proc\/(\d+)\/stat$/.exec(f)?.[1])
      .filter((x): x is string => x !== undefined)
      .map(Number);
  }
  async run(command: string, args: readonly string[]) {
    this.runs.push([command, ...args]);
    return this.answer(command, args);
  }
  spawn(command: string, args: readonly string[], opts: { pipe: boolean; env: NodeJS.ProcessEnv }): SpawnedChild {
    const pid = this.nextPid++;
    this.spawns.push({ command, args, pipe: opts.pipe, env: opts.env });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      this.exit = (code) => resolve({ code, signal: null });
    });
    const stderr = new PassThrough();
    this.onSpawn(pid, command, args);
    return {
      pid,
      stderr,
      ...(opts.pipe ? { pipe: { toBrowser: new PassThrough(), fromBrowser: new PassThrough() } } : {}),
      spawned: Promise.resolve(),
      exited,
      kill: () => this.exit(null),
    };
  }
  uid() {
    return 1000;
  }
  /** A process: its stat line and cgroup. */
  proc(pid: number, ppid: number, comm: string, cgroup: string) {
    this.files.set(`/proc/${pid}/stat`, `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 -1 4194560`);
    this.files.set(`/proc/${pid}/cgroup`, `0::${cgroup}\n`);
  }
  /** The limit files of a cgroup as the kernel would show them. */
  limits(cgroup: string, files: Record<string, string>) {
    for (const [k, v] of Object.entries(files)) this.files.set(`${CG}${cgroup}/${k}`, `${v}\n`);
  }
}

/** The files systemd leaves for the plan's properties (cpuset delegated). */
const scopeFiles = (over: Record<string, string> = {}) => ({
  'cpuset.cpus': '0-3',
  'cpuset.cpus.effective': '0-3',
  'memory.max': String(2 * GIB),
  'memory.high': String(Math.round(2 * GIB * 0.9)),
  'memory.swap.max': '0',
  'cpu.max': '133000 100000',
  'pids.max': '4096',
  ...over,
});

/** A fake host with a running user manager that delegates `cpu cpuset io memory pids`. */
function systemdHost(): FakeSystem {
  const sys = new FakeSystem();
  sys.files.set(`${CG}${MANAGER}/cgroup.controllers`, 'cpuset cpu io memory pids\n');
  sys.onSpawn = (pid, command) => {
    if (command !== 'systemd-run') return;
    sys.proc(pid, 1, 'chrome', SCOPE);
    sys.limits(SCOPE, scopeFiles());
  };
  return sys;
}

// --- parsing ----------------------------------------------------------------------------------------------------

describe('parsing /proc and cgroup files', () => {
  it('/proc/<pid>/cgroup: the unified path, and v1 hierarchies on hybrid hosts', () => {
    expect(parseProcCgroup(`0::${SCOPE}\n`)).toEqual({ unified: SCOPE, v1: [] });
    expect(parseProcCgroup('0::/\n')).toEqual({ unified: '/', v1: [] });
    const hybrid = parseProcCgroup(
      [
        '12:cpu,cpuacct:/user.slice',
        '11:memory:/user.slice/x',
        '1:name=systemd:/user.slice/x',
        '0::/user.slice/x',
      ].join('\n'),
    );
    expect(hybrid.unified).toBe('/user.slice/x');
    expect(hybrid.v1.map((h) => h.controllers)).toEqual([['cpu', 'cpuacct'], ['memory'], ['name=systemd']]);
    expect(parseProcCgroup('0::/a:b/c\n').unified).toBe('/a:b/c');
    expect(parseProcCgroup('')).toEqual({ v1: [] });
  });

  it('mountinfo: cgroup2 mounts and cgroup v1 controllers, with octal escapes', () => {
    expect(parseMountinfo(MOUNTINFO_V2)).toEqual({
      cgroup2: [{ mountPoint: '/sys/fs/cgroup', root: '/' }],
      cgroup1: [],
    });
    const h = parseMountinfo(MOUNTINFO_HYBRID);
    expect(h.cgroup2).toEqual([{ mountPoint: '/sys/fs/cgroup/unified', root: '/' }]);
    expect(h.cgroup1.map((m) => m.controllers)).toEqual([[], ['cpu', 'cpuacct'], ['memory']]);
    expect(parseMountinfo('30 1 0:40 /x /mnt/my\\040cg rw - cgroup2 cgroup2 rw').cgroup2).toEqual([
      { mountPoint: '/mnt/my cg', root: '/x' },
    ]);
  });

  it('cpu lists, cpu.max, memory values, io.max and /proc/<pid>/stat', () => {
    expect(parseCpuList('0-3,8,10-11\n')).toEqual([0, 1, 2, 3, 8, 10, 11]);
    expect(parseCpuList('')).toEqual([]);
    expect(parseCpuList('3-1')).toBeUndefined();
    expect(parseCpuList('a')).toBeUndefined();
    expect(parseCpuMax('max 100000\n')).toEqual({ quota: 'max', period: 100000 });
    expect(parseCpuMax('133000 100000')).toEqual({ quota: 133000, period: 100000 });
    expect(parseCpuMax('133000')).toBeUndefined();
    expect(parseCgroupValue('max\n')).toBe('max');
    expect(parseCgroupValue('2147483648\n')).toBe(2 * GIB);
    expect(parseCgroupValue('2G')).toBeUndefined();
    expect(parseIoMax('8:0 rbps=1000 wbps=max riops=max wiops=max\n259:0 rbps=5')).toEqual(
      new Map([
        ['8:0', { rbps: '1000', wbps: 'max', riops: 'max', wiops: 'max' }],
        ['259:0', { rbps: '5' }],
      ]),
    );
    expect(parseProcStat('4321 (Web Content (x)) S 4300 4321 4321 0 -1')).toEqual({
      pid: 4321,
      comm: 'Web Content (x)',
      ppid: 4300,
    });
    expect(parseProcStat('garbage')).toBeUndefined();
  });
});

// --- argument building ------------------------------------------------------------------------------------------

describe('argument building', () => {
  it('names the scope devicelab-<session>, replacing characters systemd does not allow', () => {
    expect(scopeUnitName('t1')).toBe('devicelab-t1.scope');
    expect(scopeUnitName('a b/c@d')).toBe('devicelab-a_b_c_d.scope');
    expect(scopeUnitName('')).toBe('devicelab-session.scope');
  });

  it('systemd-run --user --scope with Delegate=yes and the plan properties in order', () => {
    expect(systemdRunArgs(L(), 'devicelab-t1.scope')).toEqual([
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      '--unit=devicelab-t1.scope',
      '--slice=devicelab.slice',
      '-p',
      'Delegate=yes',
      '-p',
      'AllowedCPUs=0-3',
      '-p',
      'CPUQuota=133%',
      '-p',
      `MemoryMax=${2 * GIB}`,
      '-p',
      `MemoryHigh=${Math.round(2 * GIB * 0.9)}`,
      '-p',
      'MemorySwapMax=0',
      '-p',
      'TasksMax=4096',
    ]);
  });

  it('requests per limit: systemd rounds CPUQuota to whole percents, the child cgroup gets the plan value', () => {
    expect(systemdCpuMax('133%')).toBe('133000 100000');
    expect(systemdCpuMax('0%')).toBe('1000 100000');
    expect(systemdCpuMax('12.5%')).toBe('12500 100000');
    expect(systemdCpuMax('x')).toBeUndefined();
    const viaSystemd = cgroupRequests(L(), 'systemd-scope');
    expect(viaSystemd.map((r) => [r.limit, r.field, r.file, r.requested, r.planned])).toEqual([
      ['cpuset', 'performance.cores', 'cpuset.cpus.effective', '0-3', undefined],
      ['memory-max', 'memory.enforceGB', 'memory.max', 2 * GIB, undefined],
      ['cpu-max', 'performance.cpuThrottle', 'cpu.max', '133000 100000', '133333 100000'],
    ]);
    expect(cgroupRequests(L(), 'cgroup-child').find((r) => r.limit === 'cpu-max')).toMatchObject({
      requested: '133333 100000',
    });
    expect(cgroupRequests(L(), 'cgroup-child').find((r) => r.limit === 'cpu-max')?.planned).toBeUndefined();
    expect(neededControllers(L())).toEqual(['cpuset', 'cpu', 'memory', 'pids']);
  });

  it('the child cgroup: files written in order, and the shell that moves itself in before exec', () => {
    expect(cgroupChildWrites(L()).map(([f]) => f)).toEqual([
      'cpuset.cpus',
      'cpu.max',
      'memory.max',
      'memory.high',
      'memory.swap.max',
      'memory.oom.group',
      'pids.max',
    ]);
    expect(
      cgroupChildCommand('/sys/fs/cgroup/x/cgroup.procs', { executable: '/opt/chrome', args: ['--a', 'b c'] }),
    ).toEqual({
      command: '/bin/sh',
      args: ['-c', CHILD_SCRIPT, 'devicelab-cgroup', '/sys/fs/cgroup/x/cgroup.procs', '/opt/chrome', '--a', 'b c'],
    });
  });

  it.skipIf(process.platform === 'win32' || !existsSync('/bin/sh'))(
    'the shell writes the PID of the process it then becomes (exec in place, arguments unchanged)',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-sh-'));
      try {
        const procs = path.join(dir, 'cgroup.procs');
        const { command, args } = cgroupChildCommand(procs, {
          executable: process.execPath,
          args: ['-e', 'console.log(JSON.stringify([process.pid, process.argv.slice(1)]))', 'a b', '$x'],
        });
        const out = execFileSync(command, args, { encoding: 'utf8' });
        const [pid, argv] = JSON.parse(out) as [number, string[]];
        expect(Number((await readFile(procs, 'utf8')).trim())).toBe(pid);
        expect(argv).toEqual(['a b', '$x']);
        // A cgroup.procs that cannot be written: the command still runs, the shell says so on stderr.
        const r = spawnSync(
          command,
          cgroupChildCommand(path.join(dir, 'missing', 'x'), { executable: 'true', args: [] }).args,
          {
            encoding: 'utf8',
          },
        );
        expect(r.status).toBe(0);
        expect(r.stderr).toContain('devicelab: could not move into');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});

// --- result mapping ---------------------------------------------------------------------------------------------

describe('mapScopeResults (result mapping)', () => {
  const reqs = cgroupRequests(L(), 'systemd-scope');
  const rb = (files: Record<string, string | undefined>, extra: Partial<ScopeReadback> = {}): ScopeReadback => ({
    expected: 'devicelab-t1.scope',
    cgroup: SCOPE,
    inScope: true,
    files,
    ...extra,
  });

  it('exact only when every file reads back what was requested', () => {
    const r = mapScopeResults(reqs, rb(scopeFiles()), { mechanism: 'systemd-scope' });
    expect(r.map((x) => [x.limit, x.status, x.observed])).toEqual([
      ['cpuset', 'exact', { cpus: '0-3', effective: '0-3' }],
      ['memory-max', 'exact', 2 * GIB],
      ['cpu-max', 'exact', '133000 100000'],
    ]);
    expect(r[2]?.note).toMatch(/whole percents: cpu\.max 133000 100000 \(the plan's value is 133333 100000\)/);
    expect(r.every((x) => x.reason === undefined)).toBe(true);
  });

  it('a different value is approximate / readback-mismatch; memory.max rounded down to a page still matches', () => {
    const r = mapScopeResults(
      reqs,
      rb(scopeFiles({ 'cpuset.cpus.effective': '0-1', 'memory.max': String(2 * GIB - 4096), 'cpu.max': 'max 100000' })),
    );
    expect(r.map((x) => [x.limit, x.status, x.reason?.code])).toEqual([
      ['cpuset', 'approximate', 'readback-mismatch'],
      ['memory-max', 'exact', undefined],
      ['cpu-max', 'approximate', 'readback-mismatch'],
    ]);
    expect(r[0]?.observed).toEqual({ cpus: '0-3', effective: '0-1' });
    const big = mapScopeResults(reqs, rb(scopeFiles({ 'memory.max': 'max' })));
    expect(big[1]).toMatchObject({ status: 'approximate', observed: 'max' });
  });

  it('a missing controller file is unsupported / delegate-missing, naming the controller and where it is missing', () => {
    const files: Record<string, string | undefined> = scopeFiles();
    delete files['cpuset.cpus'];
    delete files['cpuset.cpus.effective'];
    const r = mapScopeResults(reqs, rb(files), { mechanism: 'systemd-scope' });
    expect(r[0]).toMatchObject({ limit: 'cpuset', status: 'unsupported', reason: { code: 'delegate-missing' } });
    expect(r[0]?.reason?.detail).toBe(
      `cpuset.cpus.effective is missing in ${SCOPE}: the cpuset controller is not enabled for the cgroup; user@.service does not delegate it (Delegate= lacks cpuset)`,
    );
    expect(r.slice(1).map((x) => x.status)).toEqual(['exact', 'exact']);
    const child = mapScopeResults(reqs, rb(files), { mechanism: 'cgroup-child' });
    expect(child[0]?.reason?.detail).toMatch(/not enabled in the parent's cgroup\.subtree_control$/);
  });

  it('a process not in the cgroup: every limit unsupported / not-applied', () => {
    const r = mapScopeResults(reqs, rb(scopeFiles(), { inScope: false, cgroup: OWN }));
    expect(r.map((x) => [x.status, x.reason?.code])).toEqual([
      ['unsupported', 'not-applied'],
      ['unsupported', 'not-applied'],
      ['unsupported', 'not-applied'],
    ]);
    expect(r[0]?.reason?.detail).toBe(`the process is in ${OWN}, not in devicelab-t1.scope`);
  });

  it('a process of the tree outside the cgroup is never exact: every limit approximate, the processes named', () => {
    const check = { root: 4300, processes: 3, outside: [{ pid: 4310, name: 'chrome_crashpad', cgroup: OWN }] };
    const r = mapScopeResults(reqs, rb(scopeFiles()), { check });
    const detail = `1 browser process(es) outside the cgroup: chrome_crashpad pid 4310 (cgroup ${OWN})`;
    for (const x of r)
      expect(x).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch', detail } });
    expect(r[0]?.outside).toEqual(check.outside);
  });

  it('write errors of the child cgroup: ENOENT is delegate-missing, EACCES host-limited', () => {
    const child = cgroupRequests(L(), 'cgroup-child');
    const r = mapScopeResults(child, rb(scopeFiles({ 'cpu.max': '133333 100000' })), {
      mechanism: 'cgroup-child',
      writeErrors: {
        'cpuset.cpus': { code: 'ENOENT', message: 'no such file' },
        'memory.max': { code: 'EACCES', message: 'permission denied' },
      },
    });
    expect(r.map((x) => [x.limit, x.status, x.reason?.code])).toEqual([
      ['cpuset', 'unsupported', 'delegate-missing'],
      ['memory-max', 'unsupported', 'host-limited'],
      ['cpu-max', 'exact', undefined],
    ]);
  });

  it('io.max: compares the requested keys on the device line', () => {
    const plan = planResources(
      { logicalProcessors: 2, readMBps: 100, writeMBps: 50 },
      { ...linuxHost, ioDevice: '8:0' },
      { sessionId: 'io' },
    );
    const io = cgroupRequests(plan.linux as NonNullable<ResourcePlan['linux']>, 'systemd-scope').filter(
      (r) => r.limit === 'io-max',
    );
    expect(io.map((r) => r.requested)).toEqual(['8:0 rbps=100000000 wbps=50000000']);
    const ok = mapScopeResults(io, rb({ 'io.max': '8:0 rbps=100000000 wbps=50000000 riops=max wiops=max' }));
    expect(ok[0]?.status).toBe('exact');
    const off = mapScopeResults(io, rb({ 'io.max': '8:16 rbps=100000000 wbps=50000000 riops=max wiops=max' }));
    expect(off[0]?.status).toBe('approximate');
  });

  it('linuxNotApplied gives every limit the reason; every code is in the ADR 0010 vocabulary', () => {
    const r = linuxNotApplied(linuxPlan(), { code: 'host-limited', detail: 'x' });
    expect(r.map((x) => [x.limit, x.via, x.status, x.reason?.code])).toEqual([
      ['cpuset', 'cgroup:cpuset.cpus', 'unsupported', 'host-limited'],
      ['memory-max', 'cgroup:memory.max', 'unsupported', 'host-limited'],
      ['cpu-max', 'cgroup:cpu.max', 'unsupported', 'host-limited'],
    ]);
    for (const code of ['delegate-missing', 'readback-mismatch', 'not-applied', 'host-limited'])
      expect(REASON_CODES).toContain(code);
  });
});

// --- detection --------------------------------------------------------------------------------------------------

describe('detectLinuxHost (fallback reasons)', () => {
  it('cgroup v1 and hybrid hosts are host-limited before anything runs', async () => {
    const v1 = new FakeSystem(MOUNTINFO_V1);
    const d1 = await detectLinuxHost(v1, L());
    expect(d1).toMatchObject({ unified: false, reason: { code: 'host-limited' } });
    expect(d1.reason?.detail).toMatch(/no cgroup2 filesystem is mounted/);
    const hy = new FakeSystem(MOUNTINFO_HYBRID);
    const d2 = await detectLinuxHost(hy, L());
    expect(d2.reason?.detail).toBe(
      'hybrid cgroup hierarchy: cpu, cpuacct, memory are on cgroup v1; the limits need the cgroup v2 unified hierarchy (systemd.unified_cgroup_hierarchy=1)',
    );
    expect([...v1.runs, ...hy.runs]).toEqual([]);
  });

  it('a running user manager and a probe scope that starts: systemd-scope, with the controllers it lacks', async () => {
    const sys = new FakeSystem();
    sys.files.set(`${CG}${MANAGER}/cgroup.controllers`, 'cpu memory pids\n');
    const d = await detectLinuxHost(sys, L(), { probeUnit: 'devicelab-p.scope' });
    expect(d).toMatchObject({
      mechanism: 'systemd-scope',
      unified: true,
      cgroupRoot: CG,
      ownCgroup: OWN,
      userSystemd: { running: true, state: 'running', cgroup: MANAGER, controllers: ['cpu', 'memory', 'pids'] },
      missingControllers: ['cpuset'],
    });
    expect(d.reason).toBeUndefined();
    expect(d.notes.join()).toMatch(/user@\.service does not delegate cpuset/);
    expect(sys.runs[0]).toEqual(['systemctl', '--user', 'is-system-running']);
    expect(sys.runs[1]).toEqual(['systemd-run', ...systemdRunArgs(L(), 'devicelab-p.scope'), '--', 'true']);
  });

  it('a degraded manager still counts; a failed probe falls back to a delegated child cgroup', async () => {
    const sys = new FakeSystem();
    sys.answer = (cmd) =>
      cmd === 'systemctl'
        ? { code: 1, stdout: 'degraded\n', stderr: '' }
        : { code: 1, stdout: '', stderr: 'Failed to start transient scope unit: Access denied\n' };
    const parent = path.posix.dirname(OWN);
    for (const f of ['', '/cgroup.procs', '/cgroup.subtree_control']) sys.writable_.add(`${CG}${parent}${f}`);
    sys.files.set(`${CG}${parent}/cgroup.controllers`, 'cpu memory pids\n');
    const d = await detectLinuxHost(sys, L());
    expect(d).toMatchObject({
      mechanism: 'cgroup-child',
      delegatedParent: parent,
      missingControllers: ['cpuset'],
      userSystemd: { running: true, probe: 'Failed to start transient scope unit: Access denied' },
    });
  });

  it('no user manager and no delegated subtree: host-limited with both reasons', async () => {
    const sys = new FakeSystem();
    sys.answer = () => ({ code: 1, stdout: 'offline\n', stderr: 'Failed to connect to bus: No medium found\n' });
    const d = await detectLinuxHost(sys, L());
    expect(d.mechanism).toBeUndefined();
    expect(d.reason).toEqual({
      code: 'host-limited',
      detail: `no user systemd manager (systemctl --user is-system-running: offline); and the cgroup ${path.posix.dirname(OWN)} is not writable by uid 1000 (not delegated)`,
    });
    expect(sys.runs.map((r) => r[0])).toEqual(['systemctl']);
    const missing = new FakeSystem();
    missing.answer = () => ({ code: null, stdout: '', stderr: '', error: 'ENOENT' });
    expect((await detectLinuxHost(missing, L(), { mechanism: 'systemd-scope' })).reason?.detail).toBe(
      'no user systemd manager (systemctl --user is-system-running: systemctl: ENOENT)',
    );
    const rootCg = new FakeSystem(MOUNTINFO_V2, '/');
    rootCg.answer = missing.answer;
    expect((await detectLinuxHost(rootCg, L(), { mechanism: 'cgroup-child' })).reason?.detail).toBe(
      'this process is in the root cgroup',
    );
  });
});

// --- tree check -------------------------------------------------------------------------------------------------

describe('checkTree (processes outside the cgroup)', () => {
  it('walks the tree from the root by parent PID and names processes outside; others are ignored', async () => {
    const sys = new FakeSystem();
    sys.proc(100, 1, 'chrome', SCOPE);
    sys.proc(101, 100, 'chrome', `${SCOPE}/sub`);
    sys.proc(102, 101, 'chrome_crashpad', OWN);
    sys.proc(200, 1, 'bash', OWN);
    const check = await checkTree(sys, 100, SCOPE);
    expect(check).toEqual({ root: 100, processes: 3, outside: [{ pid: 102, name: 'chrome_crashpad', cgroup: OWN }] });
    expect(await checkTree(sys, 999, SCOPE)).toEqual({ root: 999, processes: 0, outside: [] });
  });
});

// --- the executor with a fake system ----------------------------------------------------------------------------

describe('prepareLinuxScope with a fake system', () => {
  const spec = { executable: '/opt/chrome/chrome', args: ['--remote-debugging-pipe'], transport: 'pipe' as const };

  it('off Linux: not-applied, nothing runs', async () => {
    const sys = systemdHost();
    const prepared = prepareLinuxScope(linuxPlan(), { platform: 'win32', system: sys });
    expect(prepared.canLaunch).toBe(false);
    const h = await prepared.apply(7);
    expect(h.results.map((r) => [r.limit, r.status, r.reason?.detail])).toEqual([
      ['cpuset', 'unsupported', 'planned for a Linux host; this process runs on win32'],
      ['memory-max', 'unsupported', 'planned for a Linux host; this process runs on win32'],
      ['cpu-max', 'unsupported', 'planned for a Linux host; this process runs on win32'],
    ]);
    expect(sys.runs).toEqual([]);
    const win = planResources(
      { logicalProcessors: 2 },
      { os: 'windows', logicalProcessors: 8, memoryGB: 8 },
      {
        sessionId: 'w',
      },
    );
    expect(prepareLinuxScope(win, { platform: 'linux', system: sys }).canLaunch).toBe(false);
  });

  it('systemd scope: starts the browser through systemd-run, reads every limit back exact, checks the tree', async () => {
    const sys = systemdHost();
    const prepared = prepareLinuxScope(linuxPlan(), {
      platform: 'linux',
      system: sys,
      sessionId: 't1',
      checkIntervalMs: 0,
    });
    await prepared.ready;
    expect(prepared.detection()?.mechanism).toBe('systemd-scope');
    const r = await prepared.launch({ ...spec, env: { DEVICELAB_X: '1' } });
    if (!r.ok) throw new Error(r.error);
    expect(sys.spawns[0]?.command).toBe('systemd-run');
    expect(sys.spawns[0]?.args).toEqual([
      ...systemdRunArgs(L(), 'devicelab-t1.scope'),
      '--',
      ...[spec.executable, ...spec.args],
    ]);
    expect(sys.spawns[0]?.env.DEVICELAB_X).toBe('1');
    expect(r.process.pid).toBe(4300);
    expect(r.process.pipe).toBeDefined();
    const h = r.handle;
    expect(h).toMatchObject({ applied: true, mechanism: 'systemd-scope', unit: 'devicelab-t1.scope', cgroup: SCOPE });
    expect(h.results.map((x) => [x.limit, x.status])).toEqual([
      ['cpuset', 'exact'],
      ['memory-max', 'exact'],
      ['cpu-max', 'exact'],
    ]);
    expect(h.check).toEqual({ root: 4300, processes: 1, outside: [] });
    // A child process appears outside the scope: verify() makes every limit approximate.
    sys.proc(4301, 4300, 'chrome', SCOPE);
    sys.proc(4302, 4301, 'crashpad', OWN);
    const check = await h.verify();
    expect(check).toEqual({ root: 4300, processes: 3, outside: [{ pid: 4302, name: 'crashpad', cgroup: OWN }] });
    expect(h.results.every((x) => x.status === 'approximate' && x.reason?.code === 'readback-mismatch')).toBe(true);
    // Release after the browser exited stops what is left of the scope.
    r.process.kill();
    await r.process.exited;
    await h.release();
    expect(sys.runs.at(-1)).toEqual(['systemctl', '--user', 'stop', 'devicelab-t1.scope']);
    expect((await prepared.launch(spec)).ok).toBe(false);
  });

  it('a controller the user manager does not delegate: that limit unsupported / delegate-missing, the rest exact', async () => {
    const sys = systemdHost();
    sys.files.set(`${CG}${MANAGER}/cgroup.controllers`, 'cpu memory pids\n');
    sys.onSpawn = (pid) => {
      sys.proc(pid, 1, 'chrome', SCOPE);
      const f: Record<string, string> = scopeFiles();
      delete f['cpuset.cpus'];
      delete f['cpuset.cpus.effective'];
      sys.limits(SCOPE, f);
    };
    const prepared = prepareLinuxScope(linuxPlan(), {
      platform: 'linux',
      system: sys,
      sessionId: 't1',
      checkIntervalMs: 0,
    });
    const r = await prepared.launch(spec);
    if (!r.ok) throw new Error(r.error);
    expect(r.handle.results.map((x) => [x.limit, x.status, x.reason?.code])).toEqual([
      ['cpuset', 'unsupported', 'delegate-missing'],
      ['memory-max', 'exact', undefined],
      ['cpu-max', 'exact', undefined],
    ]);
    expect(r.handle.notes.join()).toMatch(/does not delegate cpuset/);
  });

  it('systemd-run that exits before the scope exists: launch fails (the caller starts the browser), apply says why', async () => {
    const sys = systemdHost();
    sys.onSpawn = (pid) => {
      sys.proc(pid, 1, 'systemd-run', OWN);
      setTimeout(() => sys.exit(1), 30);
    };
    const prepared = prepareLinuxScope(linuxPlan(), { platform: 'linux', system: sys, sessionId: 't1' });
    const r = await prepared.launch(spec);
    expect(r).toEqual({ ok: false, error: 'systemd-run exited (code 1) before the process was in the cgroup' });
    const h = await prepared.apply(5555);
    expect(h.applied).toBe(false);
    expect(h.results[0]?.reason).toEqual({
      code: 'not-applied',
      detail:
        'starting the browser inside the cgroup failed: systemd-run exited (code 1) before the process was in the cgroup',
    });
  });

  it('a process started by another launcher is not moved: not-applied; a host without a mechanism: host-limited', async () => {
    const sys = systemdHost();
    const prepared = prepareLinuxScope(linuxPlan(), { platform: 'linux', system: sys, sessionId: 't1' });
    const h = await prepared.apply(5555);
    expect(h.results.map((x) => x.reason?.code)).toEqual(['not-applied', 'not-applied', 'not-applied']);
    expect(h.results[0]?.reason?.detail).toMatch(/started by another launcher/);
    expect(sys.spawns).toEqual([]);

    const none = new FakeSystem(MOUNTINFO_V1);
    const p2 = prepareLinuxScope(linuxPlan(), { platform: 'linux', system: none });
    const launched = await p2.launch(spec);
    expect(launched.ok).toBe(false);
    const h2 = await p2.apply(5555);
    expect(h2.results.map((x) => x.reason?.code)).toEqual(['host-limited', 'host-limited', 'host-limited']);
    expect(h2.host?.unified).toBe(false);
  });

  it('child cgroup: a limit file the kernel does not offer (controller not enabled) is delegate-missing', async () => {
    const sys = new FakeSystem();
    sys.answer = () => ({ code: 1, stdout: 'offline\n', stderr: '' });
    const parent = path.posix.dirname(OWN);
    const child = `${parent}/devicelab-t3`;
    for (const f of ['', '/cgroup.procs', '/cgroup.subtree_control']) sys.writable_.add(`${CG}${parent}${f}`);
    sys.failWrites.set(
      `${CG}${child}/cpuset.cpus`,
      errno('ENOENT', "ENOENT: no such file or directory, open 'cpuset.cpus'"),
    );
    sys.onSpawn = (pid) => sys.proc(pid, 1, 'chrome', child);
    const prepared = prepareLinuxScope(linuxPlan(), {
      platform: 'linux',
      system: sys,
      sessionId: 't3',
      checkIntervalMs: 0,
    });
    const r = await prepared.launch(spec);
    if (!r.ok) throw new Error(r.error);
    expect(r.handle.results.map((x) => [x.limit, x.status, x.reason?.code])).toEqual([
      ['cpuset', 'unsupported', 'delegate-missing'],
      ['memory-max', 'exact', undefined],
      ['cpu-max', 'exact', undefined],
    ]);
    expect(r.handle.results[0]?.reason?.detail).toMatch(/^writing cpuset\.cpus in .*devicelab-t3 failed: ENOENT/);
  });

  it('child cgroup: creates devicelab-<id> next to this cgroup, writes the limits, the shell moves itself in', async () => {
    const sys = new FakeSystem();
    sys.answer = () => ({ code: 1, stdout: 'offline\n', stderr: '' });
    const parent = path.posix.dirname(OWN);
    const child = `${parent}/devicelab-t2`;
    for (const f of ['', '/cgroup.procs', '/cgroup.subtree_control']) sys.writable_.add(`${CG}${parent}${f}`);
    sys.files.set(`${CG}${parent}/cgroup.controllers`, 'cpuset cpu io memory pids\n');
    sys.files.set(`${CG}${parent}/cgroup.subtree_control`, 'cpu memory pids\n');
    sys.onSpawn = (pid, command) => {
      expect(command).toBe('/bin/sh');
      sys.proc(pid, 1, 'chrome', child);
      // The kernel shows what was written (cpuset.cpus.effective follows cpuset.cpus).
      sys.files.set(`${CG}${child}/cpuset.cpus.effective`, sys.files.get(`${CG}${child}/cpuset.cpus`) ?? '');
    };
    const prepared = prepareLinuxScope(linuxPlan(), {
      platform: 'linux',
      system: sys,
      sessionId: 't2',
      checkIntervalMs: 0,
    });
    const r = await prepared.launch(spec);
    if (!r.ok) throw new Error(r.error);
    expect(sys.writes[0]).toEqual([`${CG}${parent}/cgroup.subtree_control`, '+cpuset']);
    expect(sys.dirs).toEqual([`${CG}${child}`]);
    expect(sys.writes.slice(1).map(([f, v]) => [f.slice(`${CG}${child}/`.length), v])).toEqual(cgroupChildWrites(L()));
    expect(sys.spawns[0]?.args).toEqual(cgroupChildCommand(`${CG}${child}/cgroup.procs`, spec).args);
    expect(r.handle).toMatchObject({ applied: true, mechanism: 'cgroup-child', cgroup: child });
    expect(r.handle.unit).toBeUndefined();
    expect(r.handle.results.map((x) => [x.limit, x.status, x.requested])).toEqual([
      ['cpuset', 'exact', '0-3'],
      ['memory-max', 'exact', 2 * GIB],
      ['cpu-max', 'exact', '133333 100000'],
    ]);
    r.process.kill();
    await r.process.exited;
    await r.handle.release();
    expect(sys.writes.at(-1)).toEqual([`${CG}${child}/cgroup.kill`, '1']);
    expect(sys.removed).toEqual([`${CG}${child}`]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Linux only: a real transient systemd user scope around a harmless child with a grandchild. Skips without a user
// manager (no `systemctl --user`, as on GitHub-hosted runners) and checks every claim of the executor against /proc and
// the cgroup files read independently, so it holds whichever controllers the host delegates.

/** A probe the same way the executor detects it: a user manager that can start a transient scope. */
function userSystemdProbe(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const r = spawnSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'true'], {
      timeout: 15_000,
      stdio: 'ignore',
    });
    return r.status === 0;
  } catch {
    return false;
  }
}
const userSystemdAvailable = userSystemdProbe();

const pids: number[] = [];
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
afterEach(() => {
  for (const pid of pids.splice(0)) {
    if (alive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // exited meanwhile
      }
    }
  }
});

/** Node code for a child that starts a grandchild at once and prints its PID on stderr; it echoes fd 3 to fd 4. */
const SPAWNS_AT_ONCE = [
  "const { spawn } = require('node:child_process');",
  "const fs = require('node:fs');",
  "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
  "process.stderr.write('grandchild ' + g.pid + ' ' + (process.env.DEVICELAB_SCOPE_TEST || '') + '\\n');",
  "fs.createReadStream(null, { fd: 3 }).on('data', (d) => fs.writeSync(4, 'echo:' + d));",
  'setInterval(() => {}, 1000);',
].join('\n');

const cgroupOf = (pid: number) => parseProcCgroup(readFileSync(`/proc/${pid}/cgroup`, 'utf8')).unified;
const readCg = (cg: string, file: string) => {
  const f = path.posix.join('/sys/fs/cgroup', cg, file);
  return existsSync(f) ? readFileSync(f, 'utf8').trim() : undefined;
};
async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return test();
}

describe.skipIf(process.platform !== 'linux')('Linux cgroup scope on a real process', () => {
  it.skipIf(process.platform !== 'linux' || !userSystemdAvailable)(
    'a transient user scope: the child and its grandchild are in it, and each limit is exact exactly when the file says so',
    async () => {
      const logical = os.availableParallelism();
      const plan = planResources(
        { logicalProcessors: Math.min(2, logical), enforceGB: 0.5, cpu: { mode: 'rate', rate: 2 } },
        { os: 'linux', logicalProcessors: logical, memoryGB: Math.max(1, Math.floor(os.totalmem() / GIB)) },
        { sessionId: 'itest' },
      );
      const prepared = prepareLinuxScope(plan, {
        mechanism: 'systemd-scope',
        sessionId: `itest-${process.pid}-${Date.now()}`,
        checkIntervalMs: 200,
      });
      await prepared.ready;
      expect(prepared.detection()?.mechanism, JSON.stringify(prepared.detection())).toBe('systemd-scope');
      const r = await prepared.launch({
        executable: process.execPath,
        args: ['-e', SPAWNS_AT_ONCE],
        transport: 'pipe',
        env: { DEVICELAB_SCOPE_TEST: 'env-ok' },
      });
      if (!r.ok) throw new Error(r.error);
      const { process: proc, handle } = r;
      pids.push(proc.pid);
      try {
        const line = await new Promise<string>((resolve) => {
          let buf = '';
          proc.stderr.on('data', (d: Buffer) => {
            buf += d.toString();
            if (/grandchild \d+ \S*\n/.test(buf)) resolve(buf);
          });
        });
        const m = /grandchild (\d+) (\S*)/.exec(line);
        const grandchild = Number(m?.[1]);
        pids.push(grandchild);
        expect(m?.[2]).toBe('env-ok');
        // Membership, read independently of the executor.
        const scope = cgroupOf(proc.pid) as string;
        expect(scope.split('/').at(-1)).toBe(handle.unit);
        expect(handle).toMatchObject({ applied: true, mechanism: 'systemd-scope', cgroup: scope });
        expect(cgroupOf(grandchild)).toBe(scope);
        // The debugging pipe passes through systemd-run's exec.
        const echoed = new Promise<string>((resolve) => {
          proc.pipe?.fromBrowser.once('data', (d: Buffer) => resolve(String(d)));
          setTimeout(() => resolve('no echo within 10 s'), 10_000).unref();
        });
        proc.pipe?.toBrowser.write('ping');
        expect(await echoed).toBe('echo:ping');
        // Each limit: exact when the cgroup file (read here) matches, delegate-missing when the file is missing.
        await handle.verify();
        expect(handle.check?.outside, JSON.stringify(handle.check)).toEqual([]);
        expect(handle.check?.processes).toBeGreaterThanOrEqual(2);
        const want: Record<string, { file: string; value: (s: string) => boolean }> = {
          cpuset: {
            file: 'cpuset.cpus.effective',
            value: (s) => JSON.stringify(parseCpuList(s)) === JSON.stringify(plan.cpus),
          },
          'memory-max': { file: 'memory.max', value: (s) => Number(s) <= GIB / 2 && GIB / 2 - Number(s) < 65536 },
          'cpu-max': {
            file: 'cpu.max',
            value: (s) => s === systemdCpuMax(plan.linux?.properties.find(([k]) => k === 'CPUQuota')?.[1] ?? ''),
          },
        };
        expect(handle.results.map((x) => x.limit)).toEqual(['cpuset', 'memory-max', 'cpu-max']);
        for (const res of handle.results) {
          const w = want[res.limit];
          if (!w) throw new Error(`unexpected limit ${res.limit}`);
          const text = readCg(scope, w.file);
          if (text === undefined) {
            expect(res, res.limit).toMatchObject({ status: 'unsupported', reason: { code: 'delegate-missing' } });
          } else if (res.limit === 'cpuset') {
            // The effective set is the requested one within the parent's; a host that withholds CPUs gives a mismatch.
            const status = w.value(text) ? 'exact' : 'approximate';
            expect(res, `${w.file} = ${text}: ${JSON.stringify(res)}`).toMatchObject({ status });
          } else {
            expect(w.value(text), `${w.file} = ${text}`).toBe(true);
            expect(res, `${res.limit}: ${JSON.stringify(res)}`).toMatchObject({ status: 'exact' });
          }
        }
      } finally {
        proc.kill();
        await proc.exited;
        // The grandchild outlives its parent inside the scope; release() stops the scope, which ends it.
        await handle.release();
        prepared.dispose();
      }
      const grandchildPid = pids.at(-1) as number;
      expect(await until(() => !alive(grandchildPid), 10_000), 'the grandchild ended with the scope').toBe(true);
    },
    60_000,
  );

  it('the executor falls back with a reason instead of failing on this host when no mechanism is found', async () => {
    const plan = planResources(
      { logicalProcessors: 1, enforceGB: 0.5 },
      { os: 'linux', logicalProcessors: 1, memoryGB: 1 },
      {
        sessionId: 'fallback',
      },
    );
    const prepared = prepareLinuxScope(plan, { sessionId: `fb-${process.pid}-${Date.now()}` });
    await prepared.ready;
    const d = prepared.detection();
    if (d?.mechanism) {
      expect(d.reason).toBeUndefined();
    } else {
      expect(d?.reason?.code).toBe('host-limited');
      const h = await prepared.apply(process.pid);
      expect(h.results.every((x) => x.status === 'unsupported' && x.reason?.code === 'host-limited')).toBe(true);
    }
    prepared.dispose();
  }, 30_000);
});
