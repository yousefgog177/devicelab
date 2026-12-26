/**
 * `launch({ perf: { apply: true } })`: the Windows job part of the perf plan, on the fake browser with an injected job
 * helper (no PowerShell, no real browser): assigned by PID when the session has its own launcher, started inside the
 * job through the container's launcher otherwise, and the membership check before close; and the Linux cgroup part with
 * a fake system (no /proc, no systemd). The real executors are tested in @devicelab/perf (test/windows-job.test.ts,
 * test/linux-scope.test.ts) and, with Edge, in test/e2e-real-browsers.test.ts.
 */
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { CommandResult, HelperOutput, JobHelper, JobTreeCheck, LinuxSystem, SpawnedChild } from '@devicelab/perf';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FullLaunchOptions, launch, perfContainer } from '../src/index.js';
import type { PerfExecutorOptions } from '../src/perf.js';
import { FakeBrowser, FakeLauncher } from './fake-browser.js';
import { cleanEnv, PROFILE, repoRoot, rtxHost, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

const GIB = 1024 ** 3;
/** 8 logical processors, an 8 GB job memory limit and a fixed 2x CPU throttle (job CPU rate cap 1667 on 24 LPs). */
const overrides = {
  cpu: { enforceCores: 8, hardwareConcurrency: 8 },
  memory: { enforceGB: 8 },
  performance: { cpuThrottle: 2 },
} as const;
const host = { ...rtxHost, logicalCpus: 24, memoryGB: 32 };

/** A helper that answers like the real one: every limit set and read back as requested (or as `readback` says). */
function fakeHelper(
  sent: string[],
  readback: Partial<NonNullable<HelperOutput['readback']>> = {},
  fail?: HelperOutput,
  check: JobTreeCheck = { root: 4242, processes: 1, outside: [] },
) {
  return (): JobHelper => ({
    request: async (line) => {
      sent.push(line);
      if (line === 'check') return JSON.stringify({ ok: true, check });
      if (fail) return JSON.stringify(fail);
      const v: Record<string, string> = Object.fromEntries(
        line.split(' ').map((t) => t.split('=') as [string, string]),
      );
      const out: HelperOutput = {
        ok: true,
        pid: Number(v.pid),
        elevated: false,
        set: { affinity: 0, jobMemory: 0, cpuRate: 0 },
        assign: 0,
        readback: {
          limitFlags: 0x210,
          affinity: v.affinity ?? '',
          processAffinity: v.affinity ?? '',
          jobMemoryLimit: Number(v.jobmem),
          processMemoryLimit: 0,
          cpuRateFlags: 5,
          cpuRate: Number(v.cpurate),
          inJob: true,
          ...readback,
        },
        children: { found: 0, inJob: 0, assigned: 0, failed: [] },
      };
      return `ready\n${JSON.stringify(out)}\n`;
    },
    dispose: () => undefined,
  });
}

function sessionOptions(launcher: FakeLauncher, extra: FullLaunchOptions = {}): FullLaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    host,
    overrides,
    timeout: 2000,
    executablePath: 'C:\\fake\\msedge.exe',
    full: { sessionsDir: path.join(dir, 'sessions'), browsersPath: path.join(dir, 'cache') },
    ...extra,
    hooks: { launcher, detect: async () => [], ...extra.hooks },
  };
}

describe('launch() perf.apply (opt-in Windows job object)', () => {
  it('off by default: host entries stay planned, not executed; no helper starts', async () => {
    const sent: string[] = [];
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, { hooks: { windowsJob: { platform: 'win32', helper: fakeHelper(sent) } } }),
    );
    try {
      expect(sent).toEqual([]);
      const doc = env.report().toJSON();
      expect(doc.performanceApplied).toBeUndefined();
      expect(env.report().entry('memory.enforceGB')).toMatchObject({
        status: 'unsupported',
        reason: { code: 'not-applied', detail: 'launch() plans resource shaping but never executes it' },
        delegatedTo: 'grid agent (plans/04 section 11)',
      });
    } finally {
      await env.close();
    }
  });

  it('applies the job to the browser PID and reports each limit exact with evidence', async () => {
    const sent: string[] = [];
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, {
        perf: { apply: true },
        hooks: { windowsJob: { platform: 'win32', helper: fakeHelper(sent) } },
      }),
    );
    try {
      expect(sent).toEqual([`apply pid=4242 affinity=0xff jobmem=${8 * GIB} cpurate=1667 children=1`]);
      const report = env.report();
      const doc = report.toJSON();
      expect(report.entry('performance.cores')).toMatchObject({
        requested: 8,
        expected: 'exact',
        status: 'exact',
        mechanism: 'host',
        mechanismDetail: 'job:JOB_OBJECT_LIMIT_AFFINITY',
        observed: { jobAffinity: '0xff', processAffinity: '0xff' },
        verifiedBy: ['probe'],
        evidence: ['ev_perf_affinity'],
      });
      expect(report.entry('performance.cores')?.delegatedTo).toBeUndefined();
      expect(report.entry('memory.enforceGB')).toMatchObject({
        requested: 8,
        status: 'exact',
        observed: 8 * GIB,
        evidence: ['ev_perf_job-memory'],
      });
      // The numeric throttle stays the engine's CDP entry; the job's CPU rate cap is in performanceApplied.
      expect(report.entry('performance.cpuThrottle')?.mechanismDetail).toBe('cdp:Emulation.setCPUThrottlingRate');
      expect(doc.performanceApplied).toMatchObject({
        requested: true,
        applied: true,
        pid: 4242,
        lifetime: 'process-tree',
        killOnJobClose: false,
      });
      expect(doc.performanceApplied?.results.map((r) => [r.limit, r.status, r.observed])).toEqual([
        ['affinity', 'exact', { jobAffinity: '0xff', processAffinity: '0xff' }],
        ['job-memory', 'exact', 8 * GIB],
        ['cpu-rate', 'exact', { cpuRate: 1667, hardCap: true, enabled: true }],
      ]);
      const ev = doc.evidence.find((x) => x.id === 'ev_perf_job-memory');
      expect(ev).toMatchObject({ kind: 'probe', subject: 'memory.enforceGB', expected: 8 * GIB, match: true });
      const parsed = AppliedReport.safeParse(doc);
      expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    } finally {
      await env.close();
    }
  });

  it('a read-back mismatch is approximate with a deviation; access denied is unsupported / host-limited', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, {
        perf: { apply: true },
        hooks: { windowsJob: { platform: 'win32', helper: fakeHelper([], { processAffinity: '0xf' }) } },
      }),
    );
    try {
      expect(env.report().entry('performance.cores')).toMatchObject({
        status: 'approximate',
        reason: { code: 'readback-mismatch' },
        deviation: expect.stringContaining('read back'),
      });
      expect(env.report().entry('memory.enforceGB')?.status).toBe('exact');
      expect(AppliedReport.safeParse(env.report().toJSON()).success).toBe(true);
    } finally {
      await env.close();
    }

    const denied = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher({ product: 'Edg/159.0.4402.72' }), {
        perf: { apply: true },
        hooks: {
          windowsJob: {
            platform: 'win32',
            helper: fakeHelper([], {}, { ok: false, pid: 4242, stage: 'open-process', error: 5, elevated: false }),
          },
        },
      }),
    );
    try {
      expect(denied.report().entry('memory.enforceGB')).toMatchObject({
        status: 'unsupported',
        mechanism: 'none',
        reason: { code: 'host-limited', detail: expect.stringContaining('Administrator') },
      });
      expect(denied.report().toJSON().performanceApplied?.applied).toBe(false);
    } finally {
      await denied.close();
    }
  });

  it('a browser process outside the job, found by the check before close, makes the entries approximate', async () => {
    const sent: string[] = [];
    const check = { root: 4242, processes: 3, outside: [{ pid: 4300, name: 'msedge.exe', affinity: '0xffffff' }] };
    const env = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher({ product: 'Edg/159.0.4402.72' }), {
        perf: { apply: true },
        hooks: { windowsJob: { platform: 'win32', helper: fakeHelper(sent, {}, undefined, check) } },
      }),
    );
    expect(env.report().entry('performance.cores')?.status).toBe('exact');
    const report = await env.close();
    expect(sent.at(-1)).toBe('check');
    const detail = '1 browser process(es) outside the job: msedge.exe pid 4300 (affinity 0xffffff)';
    for (const field of ['performance.cores', 'memory.enforceGB']) {
      expect(report.entry(field), field).toMatchObject({
        status: 'approximate',
        reason: { code: 'readback-mismatch', detail },
      });
    }
    expect(report.entry('performance.cores')?.deviation).toBe(
      `affinity: set and read back as requested, but ${detail}`,
    );
    const doc = report.toJSON();
    expect(doc.performanceApplied).toMatchObject({ applied: true, via: 'pid', check });
    expect(doc.performanceApplied?.results.every((r) => r.status === 'approximate')).toBe(true);
    expect(doc.evidence.find((x) => x.id === 'ev_perf_affinity')?.match).toBe(false);
    expect(AppliedReport.safeParse(doc).success).toBe(true);
  });

  it("the container's launcher starts the browser inside the job; assign does not apply it again", async () => {
    // Only the plan's Windows job part matters here: affinity 0x3 and an 8 GB job memory limit.
    const performance = {
      resources: {
        host: 'windows',
        cpus: [0, 1],
        cdp: {},
        entries: [],
        windows: {
          steps: [],
          basicLimitFlags: [],
          cpuSetIndices: [0, 1],
          affinityMask: '0x3',
          jobMemoryLimitBytes: 8 * GIB,
        },
      },
    } as unknown as Parameters<typeof perfContainer>[0];
    const sent: string[] = [];
    const streams = { toBrowser: new PassThrough(), fromBrowser: new PassThrough(), stderr: new PassThrough() };
    let exit: (code: number | null) => void = () => undefined;
    const helper: JobHelper = {
      streams,
      processExit: new Promise((resolve) => {
        exit = resolve;
      }),
      request: async (line) => {
        sent.push(line.split(' ')[0] as string);
        if (line === 'kill') exit(1);
        if (line === 'check') return JSON.stringify({ ok: true, check: { root: 77, processes: 4, outside: [] } });
        const v: Record<string, string> = Object.fromEntries(
          line.split(' ').map((t) => t.split('=') as [string, string]),
        );
        return JSON.stringify({
          ok: true,
          pid: 77,
          via: 'job-list',
          set: { affinity: 0, jobMemory: 0 },
          assign: 0,
          readback: {
            limitFlags: 0x210,
            affinity: v.affinity ?? '',
            processAffinity: v.affinity ?? '',
            jobMemoryLimit: Number(v.jobmem),
            inJob: true,
          },
        } satisfies HelperOutput);
      },
      dispose: () => undefined,
    };
    const executor = perfContainer(performance, { platform: 'win32', helper: () => helper });
    const launcher = executor.container.launcher;
    if (!launcher) throw new Error('no container launcher');
    const proc = await launcher.launch({
      executable: 'C:\\b\\msedge.exe',
      args: ['--remote-debugging-pipe'],
      transport: 'pipe',
    });
    expect(proc.pid).toBe(77);
    expect(proc.pipe?.toBrowser).toBe(streams.toBrowser);
    const lines: string[] = [];
    proc.onStderrLine((l) => lines.push(l));
    streams.stderr.write('DevTools listening on ws://x\n');
    await new Promise((r) => setImmediate(r));
    expect(lines).toEqual(['DevTools listening on ws://x']);
    await executor.container.assign(77);
    expect(sent).toEqual(['launch']);
    await executor.verify();
    expect(executor.applied().job).toMatchObject({ via: 'job-list', check: { processes: 4, outside: [] } });
    expect(executor.applied().job?.results.map((r) => [r.limit, r.status])).toEqual([
      ['affinity', 'exact'],
      ['job-memory', 'exact'],
    ]);
    proc.kill();
    expect(await proc.exited).toEqual({ code: 1, signal: null });
    await executor.container.dispose();
    expect(sent).toEqual(['launch', 'check', 'kill']);
  });
});

// --- Linux: the cgroup scope -----------------------------------------------------------------------------------

const MANAGER = '/user.slice/user-1000.slice/user@1000.service';
const SCOPE = `${MANAGER}/devicelab.slice/devicelab-dl1.scope`;
const MOUNTINFO_V2 = '24 30 0:22 / /sys/fs/cgroup rw,nosuid - cgroup2 cgroup2 rw,nsdelegate';
const MOUNTINFO_V1 = '35 26 0:30 / /sys/fs/cgroup/memory rw,nosuid - cgroup cgroup rw,memory';

/**
 * A Linux host with a running user manager that delegates every controller: systemd-run "starts" the fake browser
 * (the command after `--`) in the scope, whose files read back as systemd writes them.
 */
function fakeLinux(opts: { mountinfo?: string; files?: Record<string, string> } = {}) {
  const runs: string[][] = [];
  const spawns: Array<{ command: string; args: readonly string[] }> = [];
  const files = new Map<string, string>([
    ['/proc/self/mountinfo', opts.mountinfo ?? MOUNTINFO_V2],
    ['/proc/self/cgroup', `0::${MANAGER}/app.slice/run-u1.service`],
    [`/sys/fs/cgroup${MANAGER}/cgroup.controllers`, 'cpuset cpu io memory pids'],
  ]);
  const system: LinuxSystem = {
    readFile: async (f) => files.get(f),
    writeFile: async (f, d) => {
      files.set(f, d);
    },
    mkdir: async () => undefined,
    rmdir: async () => undefined,
    writable: async () => false,
    listPids: async () => [4242],
    run: async (command, args): Promise<CommandResult> => {
      runs.push([command, ...args]);
      return {
        code: 0,
        stdout: command === 'systemctl' && args[1] === 'is-system-running' ? 'running\n' : '',
        stderr: '',
      };
    },
    spawn: (command, args): SpawnedChild => {
      spawns.push({ command, args });
      const cmd = args.slice(args.indexOf('--') + 1);
      const browser = new FakeBrowser({
        executable: cmd[0] as string,
        args: cmd.slice(1),
        transport: 'pipe',
      });
      files.set('/proc/4242/stat', '4242 (msedge) S 1 4242 4242 0 -1');
      files.set('/proc/4242/cgroup', `0::${SCOPE}`);
      for (const [k, v] of Object.entries({
        'cpuset.cpus': '0-7',
        'cpuset.cpus.effective': '0-7',
        'memory.max': String(8 * GIB),
        'cpu.max': '400000 100000',
        ...opts.files,
      }))
        files.set(`/sys/fs/cgroup${SCOPE}/${k}`, v);
      return {
        pid: browser.pid,
        stderr: new PassThrough(),
        pipe: browser.pipe,
        spawned: Promise.resolve(),
        exited: browser.exited,
        kill: () => browser.kill(),
      };
    },
    uid: () => 1000,
  };
  return { system, runs, spawns };
}

describe('launch() perf.apply on a Linux host (cgroup v2 scope)', () => {
  const linuxHost = { ...host, os: 'linux' } as const;
  /** Session options without a launcher of the test's own, so the session starts the browser through the container. */
  function linuxOptions(executor: PerfExecutorOptions): FullLaunchOptions {
    return {
      cwd: repoRoot,
      env: cleanEnv(),
      config: false,
      host: linuxHost,
      overrides,
      timeout: 2000,
      executablePath: '/opt/fake/msedge',
      full: { sessionsDir: path.join(dir, 'sessions'), browsersPath: path.join(dir, 'cache') },
      perf: { apply: true },
      hooks: { detect: async () => [], windowsJob: executor },
    };
  }

  it('starts the browser in a transient systemd user scope; each limit read back exact with evidence', async () => {
    const fake = fakeLinux();
    const env = await launch(
      PROFILE,
      linuxOptions({ platform: 'linux', linux: { system: fake.system, sessionId: 'dl1', checkIntervalMs: 0 } }),
    );
    try {
      expect(fake.spawns).toHaveLength(1);
      expect(fake.spawns[0]?.command).toBe('systemd-run');
      expect(fake.spawns[0]?.args.slice(0, 8)).toEqual([
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        '--unit=devicelab-dl1.scope',
        '--slice=devicelab.slice',
        '-p',
        'Delegate=yes',
      ]);
      expect(fake.spawns[0]?.args).toContain('AllowedCPUs=0-7');
      expect(fake.spawns[0]?.args).toContain(`MemoryMax=${8 * GIB}`);
      expect(fake.spawns[0]?.args).toContain('CPUQuota=400%');
      expect(fake.spawns[0]?.args[fake.spawns[0].args.indexOf('--') + 1]).toBe(path.resolve('/opt/fake/msedge'));
      const report = env.report();
      const doc = report.toJSON();
      expect(report.entry('performance.cores')).toMatchObject({
        requested: 8,
        status: 'exact',
        mechanism: 'host',
        mechanismDetail: 'cgroup:cpuset.cpus',
        observed: { cpus: '0-7', effective: '0-7' },
        evidence: ['ev_perf_cpuset'],
        verifiedBy: ['probe'],
      });
      expect(report.entry('performance.cores')?.delegatedTo).toBeUndefined();
      expect(report.entry('memory.enforceGB')).toMatchObject({
        status: 'exact',
        mechanismDetail: 'cgroup:memory.max',
        observed: 8 * GIB,
        evidence: ['ev_perf_memory-max'],
      });
      expect(doc.performanceApplied).toMatchObject({
        requested: true,
        applied: true,
        executor: 'linux-cgroup',
        mechanism: 'systemd-scope',
        unit: 'devicelab-dl1.scope',
        cgroup: SCOPE,
        pid: 4242,
        lifetime: 'process-tree',
        check: { root: 4242, processes: 1, outside: [] },
      });
      expect(doc.performanceApplied?.results.map((r) => [r.limit, r.status])).toEqual([
        ['cpuset', 'exact'],
        ['memory-max', 'exact'],
        ['cpu-max', 'exact'],
      ]);
      const ev = doc.evidence.find((x) => x.id === 'ev_perf_memory-max');
      expect(ev).toMatchObject({ kind: 'probe', subject: 'memory.enforceGB', match: true, realms: ['host:cgroup'] });
      const parsed = AppliedReport.safeParse(doc);
      expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    } finally {
      await env.close();
    }
    // After close, what is left of the scope is stopped.
    expect(fake.runs.at(-1)).toEqual(['systemctl', '--user', 'stop', 'devicelab-dl1.scope']);
  });

  it('a controller the user manager does not delegate: unsupported / delegate-missing for that entry only', async () => {
    const fake = fakeLinux({ files: { 'cpuset.cpus.effective': '' } });
    // No cpuset files at all: the controller is not enabled for the scope.
    const system: LinuxSystem = {
      ...fake.system,
      readFile: async (f) => (f.includes('/cpuset.') ? undefined : fake.system.readFile(f)),
    };
    const env = await launch(
      PROFILE,
      linuxOptions({ platform: 'linux', linux: { system, sessionId: 'dl1', checkIntervalMs: 0 } }),
    );
    try {
      expect(env.report().entry('performance.cores')).toMatchObject({
        status: 'unsupported',
        mechanism: 'none',
        reason: { code: 'delegate-missing', detail: expect.stringContaining('Delegate= lacks cpuset') },
      });
      expect(env.report().entry('memory.enforceGB')?.status).toBe('exact');
      expect(AppliedReport.safeParse(env.report().toJSON()).success).toBe(true);
    } finally {
      await env.close();
    }
  });

  it('a session launcher of its own: the running browser is not moved, entries unsupported / not-applied', async () => {
    const fake = fakeLinux();
    const env = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher({ product: 'Edg/159.0.4402.72' }), {
        host: linuxHost,
        perf: { apply: true },
        hooks: { windowsJob: { platform: 'linux', linux: { system: fake.system } } as PerfExecutorOptions },
      }),
    );
    try {
      expect(fake.spawns).toEqual([]);
      expect(env.report().entry('memory.enforceGB')).toMatchObject({
        status: 'unsupported',
        mechanismDetail: 'cgroup:memory.max',
        reason: { code: 'not-applied', detail: expect.stringContaining('started by another launcher') },
      });
      expect(env.report().toJSON().performanceApplied).toMatchObject({ applied: false, executor: 'linux-cgroup' });
    } finally {
      await env.close();
    }
  });

  it('a cgroup v1 host: entries unsupported / host-limited with the reason; off Linux: not-applied', async () => {
    const fake = fakeLinux({ mountinfo: MOUNTINFO_V1 });
    const v1 = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher({ product: 'Edg/159.0.4402.72' }), {
        host: linuxHost,
        perf: { apply: true },
        hooks: { windowsJob: { platform: 'linux', linux: { system: fake.system } } as PerfExecutorOptions },
      }),
    );
    try {
      expect(fake.runs).toEqual([]);
      expect(v1.report().entry('memory.enforceGB')).toMatchObject({
        status: 'unsupported',
        reason: { code: 'host-limited', detail: expect.stringContaining('cgroup v2 unified hierarchy') },
      });
      expect(v1.report().toJSON().performanceApplied?.linuxHost).toMatchObject({ unified: false });
    } finally {
      await v1.close();
    }

    const sent: string[] = [];
    const off = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher({ product: 'Edg/159.0.4402.72' }), {
        host: linuxHost,
        perf: { apply: true },
        hooks: { windowsJob: { platform: 'win32', helper: fakeHelper(sent) } },
      }),
    );
    try {
      expect(sent).toEqual([]);
      expect(off.report().entry('memory.enforceGB')).toMatchObject({
        status: 'unsupported',
        mechanismDetail: 'cgroup:memory.max',
        reason: { code: 'not-applied', detail: 'planned for a Linux host; this process runs on win32' },
      });
    } finally {
      await off.close();
    }
  });
});
