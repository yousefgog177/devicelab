/**
 * `devicelab doctor` with a fake host (src/commands/doctor.ts) and its result feeding `devicelab perf plan --doctor`.
 * The last block runs the real, read-only checks on this machine and checks only the shape of the result.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CommandResult, HostSystem } from '@devicelab/perf';
import { describe, expect, it } from 'vitest';
import type { DoctorDeps, DoctorResult } from '../src/commands/doctor.js';
import { nodeCheck, pnpmCheck, satisfiesEngine } from '../src/commands/doctor.js';
import type { CliDeps } from '../src/index.js';
import { repoRoot, run, tempDir } from './helpers.js';

const FULL_PROFILE = path.join(repoRoot, 'profiles', 'composed', 'example-win11-edge-rtx5070ti-1440p-full.json');
const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });

/** A Linux host with cgroup v2 delegated to the user manager and writable cpufreq on 2 cores. */
function linuxHost(opts: { delegated?: boolean; cpufreqWritable?: boolean } = {}): HostSystem {
  const mgr = '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service';
  const files: Record<string, string> = {
    '/proc/self/mountinfo': '30 23 0:26 / /sys/fs/cgroup rw shared:4 - cgroup2 cgroup2 rw\n',
    '/proc/self/cgroup': '0::/user.slice/user-1000.slice/session-2.scope\n',
    [`${mgr}/cgroup.controllers`]: opts.delegated === false ? 'memory pids' : 'cpuset cpu io memory pids',
    '/sys/devices/system/cpu/cpu0/cpufreq/scaling_driver': 'intel_pstate\n',
    '/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq': '4800000\n',
    '/sys/class/drm/card0/device/vendor': '0x10de\n',
    '/sys/class/drm/card0/device/device': '0x2c05\n',
  };
  const writable =
    opts.cpufreqWritable === false ? [] : [0, 1].map((c) => `/sys/devices/system/cpu/cpu${c}/cpufreq/scaling_max_freq`);
  const commands: Record<string, CommandResult> = { 'systemctl --user is-system-running': ok('running\n') };
  return {
    platform: 'linux',
    env: {},
    osRelease: () => '6.8.0-test',
    logicalProcessors: () => 2,
    readFile: async (f) => files[f],
    exists: async (f) => f in files,
    writable: async (f) => writable.includes(f),
    list: async (d) => (d === '/sys/class/drm' ? ['card0'] : []),
    run: async (c, a) => commands[[c, ...a].join(' ')] ?? { code: null, stdout: '', stderr: '', error: 'ENOENT' },
    uid: () => 1000,
  };
}

function deps(over: Partial<DoctorDeps> = {}, sys: HostSystem = linuxHost()): CliDeps {
  return {
    detect: async () => [
      {
        name: 'edge',
        channel: 'stable',
        executablePath: '/opt/microsoft/msedge/msedge',
        version: '159.0.4402.78',
        engineVersion: '159.0.4402.78',
        chromiumMajor: 159,
        versionSource: 'version-command',
      },
    ],
    doctor: {
      system: sys,
      nodeVersion: '24.16.0',
      pnpmVersion: async () => '12.30.1',
      cachedBrowsers: async () => [{ browser: 'chrome', version: '159.0.8154.112' }],
      openssl: async () => ({ status: 'ok', summary: 'OpenSSL 3.5.6 (openssl)', path: 'openssl', supported: true }),
      loopback: async () => ({ status: 'ok', summary: '127.0.0.1 and ::1 ephemeral ports can be opened' }),
      directory: async (dir) => ({
        path: dir,
        exists: true,
        writable: true,
        sizeBytes: 1234,
        files: 3,
        truncated: false,
      }),
      now: () => new Date('2026-12-26T12:00:00Z'),
      ...over,
    },
  };
}

describe('doctor helpers', () => {
  it('engines ranges and pnpm', () => {
    expect(satisfiesEngine('24.16.0', '>=24')).toBe(true);
    expect(satisfiesEngine('22.11.0', '>=24')).toBe(false);
    expect(satisfiesEngine('24.0.0', '>=24.1')).toBe(false);
    expect(satisfiesEngine('24.0.0', '^24')).toBeUndefined();
    expect(nodeCheck('22.11.0', '>=24')).toMatchObject({ status: 'fail' });
    expect(pnpmCheck(undefined, undefined).status).toBe('ok');
    expect(pnpmCheck(undefined, { pinned: '12.30.1' })).toMatchObject({ status: 'warn' });
    expect(pnpmCheck('11.0.0', { pinned: '12.30.1' })).toMatchObject({ status: 'warn' });
    expect(pnpmCheck('12.31.0', { pinned: '12.30.1' }).status).toBe('ok');
  });
});

describe('devicelab doctor (fake host)', () => {
  it('prints every area, exits 0 when nothing fails', async () => {
    const r = await run(['doctor'], { deps: deps() });
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    for (const area of ['runtime', 'browsers (pinned stable versions)', 'gpu', 'resource controls', 'network lab']) {
      expect(r.stdout).toContain(`\n${area}\n`);
    }
    expect(r.stdout).toMatch(/ok {4}node +Node 24\.16\.0/);
    expect(r.stdout).toMatch(/ok {4}browser\.chrome +159\.0\.8154\.112 in the browser cache/);
    expect(r.stdout).toMatch(/warn {2}browser\.edge +159\.0\.4402\.78 installed .*version-mismatch/);
    expect(r.stdout).toMatch(/ok {4}gpu\.part +gpu\/nvidia-rtx-5070-ti describes the host GPU 0x10de:0x2c05/);
    expect(r.stdout).toMatch(/ok {4}resources\.cgroup +cgroup v2, user systemd running, delegated/);
    expect(r.stdout).toMatch(/ok {4}resources\.frequency-control +cpufreq intel_pstate/);
    expect(r.stdout).toContain('read-only: nothing was installed, downloaded or changed');
    expect(r.stdout).toMatch(/\d+ ok, \d+ warn, 0 fail\n$/);
  });

  it('--json: the devicelab.doctor/1 document with the planning facts', async () => {
    const r = await run(['doctor', '--json'], { deps: deps() });
    expect(r.code).toBe(0);
    const j = r.json() as DoctorResult;
    expect(j.schema).toBe('devicelab.doctor/1');
    expect(j.createdAt).toBe('2026-12-26T12:00:00.000Z');
    expect(j.host).toMatchObject({ os: 'linux', release: '6.8.0-test' });
    expect(j.perf).toMatchObject({
      os: 'linux',
      admin: false,
      frequencyControl: true,
      cgroupDelegation: true,
      jobObjects: null,
      cpufreqDriver: 'intel_pstate',
      maxMHz: 4800,
      gpu: { vendorId: '0x10de', deviceId: '0x2c05' },
    });
    for (const c of j.checks) {
      expect(['ok', 'warn', 'fail']).toContain(c.status);
      expect(c.summary.length).toBeGreaterThan(0);
      if (c.status !== 'ok') expect(c.fix, c.id).toBeTruthy();
    }
    expect(j.counts.ok + j.counts.warn + j.counts.fail).toBe(j.checks.length);
  });

  it('exits 1 with a fix line when a check fails', async () => {
    const r = await run(['doctor'], { deps: deps({ nodeVersion: '22.11.0' }) });
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/fail {2}node +Node 22\.11\.0 does not satisfy engines >=24/);
    expect(r.stdout).toMatch(/fix: install Node 24 or later/);
    const loop = await run(['doctor', '--json'], {
      deps: deps({
        loopback: async () => ({ status: 'fail', summary: 'cannot listen on 127.0.0.1 (EACCES)', fix: 'allow it' }),
      }),
    });
    expect(loop.code).toBe(1);
    expect((loop.json() as DoctorResult).counts.fail).toBe(1);
  });

  it('a configured devicelab Chromium build that is missing fails', async () => {
    const r = await run(['doctor', '--json'], {
      deps: deps(),
      env: { DEVICELAB_BUILD: 'devicelab-chromium', DEVICELAB_EXECUTABLE_PATH: '/nowhere/chrome' },
    });
    expect(r.code).toBe(1);
    const c = (r.json() as DoctorResult).checks.find((x) => x.id === 'build.devicelab-chromium');
    expect(c).toMatchObject({ status: 'fail' });
  });

  it('warns on undelegated cgroups and unwritable cpufreq', async () => {
    const r = await run(['doctor', '--json'], {
      deps: deps({}, linuxHost({ delegated: false, cpufreqWritable: false })),
    });
    expect(r.code).toBe(0);
    const j = r.json() as DoctorResult;
    expect(j.perf).toMatchObject({ cgroupDelegation: false, frequencyControl: false });
    expect(j.checks.find((c) => c.id === 'resources.cgroup')?.fix).toContain('Delegate=cpu cpuset io memory pids');
  });
});

describe('perf plan --doctor', () => {
  interface Entry {
    field: string;
    expected: string;
    reason?: { code: string; detail?: string };
  }
  const reasonsOf = (plan: { entries: Entry[] } | null) =>
    (plan?.entries ?? []).map((e) => `${e.field}: ${e.expected}${e.reason?.detail ? ` (${e.reason.detail})` : ''}`);
  /** The composed RTX 5070 Ti profile with a memory limit, whose Linux entry depends on cgroup delegation only. */
  const limitedProfile = async (dir: string) => {
    const file = path.join(dir, 'limited.json');
    await writeFile(
      file,
      JSON.stringify({
        id: 'tmp-limited',
        extends: 'example-win11-edge-rtx5070ti-1440p-full',
        memory: { enforceGB: 8 },
      }),
    );
    return file;
  };

  it('replaces the "not checked" reasons with the doctor result for its OS', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const file = path.join(dir, 'doctor.json');
      const d = await run(['doctor', '--out', file, '--quiet'], { deps: deps() });
      expect(d.code).toBe(0);
      expect(JSON.parse(await readFile(file, 'utf8')).schema).toBe('devicelab.doctor/1');

      const profile = await limitedProfile(dir);
      const args = ['perf', 'plan', profile, '--host-cores', '32', '--host-memory-gb', '64', '--cap-mhz', '2400'];
      const before = await run([...args, '--json']);
      expect(before.code).toBe(0);
      const b = before.json() as { plans: { linux: { entries: Entry[] }; windows: { entries: Entry[] } } };
      expect(reasonsOf(b.plans.linux).join('\n')).toContain('cgroup delegation not checked (devicelab doctor)');
      expect(reasonsOf(b.plans.linux).join('\n')).toContain('frequency-control access not checked (devicelab doctor)');

      const after = await run([...args, '--doctor', file, '--json']);
      expect(after.stderr).toBe('');
      expect(after.code).toBe(0);
      const a = after.json() as {
        host: { gpu: { vendorId: string } | null; doctor: { os: string } | null };
        plans: {
          linux: { entries: Entry[]; frequencyCap?: { appliedMHz: number; commands: unknown[] } };
          windows: { entries: Entry[] };
        };
      };
      const linux = reasonsOf(a.plans.linux);
      expect(linux.join('\n')).not.toContain('not checked');
      expect(linux).toContain('memory.enforceGB: exact');
      // The profile's CPU speed is calibrated: a converged cap is accepted within ±15% (plans/07 A5).
      expect(linux).toContain('performance.cpuFrequencyCap: close');
      expect(a.plans.linux.frequencyCap?.appliedMHz).toBe(2400);
      // The Windows plan was not checked by a Linux doctor run.
      expect(reasonsOf(a.plans.windows).join('\n')).toContain(
        'frequency-control access not checked (devicelab doctor)',
      );
      expect(a.host.doctor?.os).toBe('linux');
      expect(a.host.gpu?.vendorId).toBe('0x10de');

      const text = await run([...args, '--doctor', file]);
      expect(text.code).toBe(0);
      expect(text.stdout).toContain('cpu speed: frequency cap 2400 MHz');
      expect(text.stdout).toMatch(/frequency cap 2400 MHz on cpus [\d,]+: \d+ commands \(needs admin, not executed\)/);
      expect(text.stdout).toContain(
        `note: doctor result ${file} (linux, 2026-12-26T12:00:00.000Z) applies to the linux plan`,
      );
    } finally {
      await cleanup();
    }
  });

  it('a denied doctor result makes the entries unsupported with the doctor reason', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const file = path.join(dir, 'doctor.json');
      await run(['doctor', '--out', file, '--quiet'], {
        deps: deps({}, linuxHost({ delegated: false, cpufreqWritable: false })),
      });
      const profile = await limitedProfile(dir);
      const r = await run([
        'perf',
        'plan',
        profile,
        '--host-cores',
        '32',
        '--cap-mhz',
        '2400',
        '--doctor',
        file,
        '--json',
      ]);
      expect(r.code).toBe(0);
      const linux = reasonsOf((r.json() as { plans: { linux: { entries: Entry[] } } }).plans.linux).join('\n');
      expect(linux).toContain('memory.enforceGB: unsupported (user@.service lacks Delegate=cpu cpuset io memory pids');
      expect(linux).toContain('no frequency-control access on this host (devicelab doctor)');
    } finally {
      await cleanup();
    }
  });

  it('rejects a file that is not a doctor result (usage error)', async () => {
    const r = await run(['perf', 'plan', FULL_PROFILE, '--doctor', path.join(repoRoot, 'package.json')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('not a devicelab doctor result');
  });
});

describe('devicelab doctor (this machine, read-only)', () => {
  it('runs every check and returns a well-formed result', { timeout: 60_000 }, async () => {
    const r = await run(['doctor', '--json'], { env: {} });
    expect([0, 1]).toContain(r.code);
    const j = r.json() as DoctorResult;
    expect(j.schema).toBe('devicelab.doctor/1');
    expect(r.code).toBe(j.counts.fail > 0 ? 1 : 0);
    const ids = j.checks.map((c) => c.id);
    for (const id of [
      'node',
      'browsers.usable',
      'gpu.host',
      'resources.frequency-control',
      'net.openssl',
      'net.loopback',
    ]) {
      expect(ids).toContain(id);
    }
    for (const c of j.checks) if (c.status !== 'ok') expect(c.fix, c.id).toBeTruthy();
  });
});
