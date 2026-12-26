/**
 * Read-only host checks for `devicelab doctor` (src/host-check.ts), each against a fake host system: no command runs
 * and no file outside the fake is read.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type CommandResult,
  checkElevation,
  checkFrequencyControl,
  checkGpuClockControl,
  checkGpuDataset,
  checkLinuxCgroups,
  checkWindowsJobObjects,
  DISPLAY_CLASS_KEY,
  DOCTOR_SCHEMA,
  detectHostGpus,
  type HostResources,
  type HostSystem,
  hostFactsFromDoctor,
  parseMatchingDeviceId,
  parseNvidiaSmi,
  parseRegValues,
  planResources,
  windowsBuild,
  withDoctorFacts,
} from '../src/index.js';

interface FakeOptions {
  platform?: NodeJS.Platform;
  release?: string;
  cpus?: number;
  files?: Record<string, string>;
  dirs?: Record<string, string[]>;
  writable?: string[];
  uid?: number;
  commands?: Record<string, CommandResult>;
}

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });
const missing: CommandResult = { code: null, stdout: '', stderr: '', error: 'ENOENT' };

/** A fake host: commands are keyed by `<basename of the command> <args...>`. */
function fakeSystem(o: FakeOptions = {}): HostSystem & { ran: string[] } {
  const ran: string[] = [];
  const files = o.files ?? {};
  const base = (c: string) => c.split(/[\\/]/).pop() as string;
  return {
    ran,
    platform: o.platform ?? 'linux',
    env: { SystemRoot: 'C:\\Windows' },
    osRelease: () => o.release ?? '6.8.0',
    logicalProcessors: () => o.cpus ?? 2,
    readFile: async (f) => files[f],
    exists: async (f) => f in files || f in (o.dirs ?? {}),
    writable: async (f) => (o.writable ?? []).includes(f),
    list: async (d) => o.dirs?.[d] ?? [],
    run: async (command, args) => {
      const key = [base(command), ...args].join(' ');
      ran.push(key);
      return o.commands?.[key] ?? missing;
    },
    uid: () => o.uid,
  };
}

const MOUNTINFO_V2 = '30 23 0:26 / /sys/fs/cgroup rw,nosuid shared:4 - cgroup2 cgroup2 rw,nsdelegate\n';
const MOUNTINFO_HYBRID = `${MOUNTINFO_V2}31 23 0:27 / /sys/fs/cgroup/memory rw shared:5 - cgroup cgroup rw,memory\n`;
const MGR = '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service';

describe('checkElevation', () => {
  it('reads the integrity level on Windows', async () => {
    const medium = fakeSystem({
      platform: 'win32',
      commands: {
        'whoami.exe /groups /fo csv /nh': ok('"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""'),
      },
    });
    expect(await checkElevation(medium)).toEqual({ elevated: false, via: 'integrity level S-1-16-8192' });
    const high = fakeSystem({
      platform: 'win32',
      commands: {
        'whoami.exe /groups /fo csv /nh': ok('"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""'),
      },
    });
    expect((await checkElevation(high)).elevated).toBe(true);
    expect((await checkElevation(fakeSystem({ platform: 'win32' }))).elevated).toBeUndefined();
  });
  it('uses the uid elsewhere', async () => {
    expect((await checkElevation(fakeSystem({ uid: 0 }))).elevated).toBe(true);
    expect((await checkElevation(fakeSystem({ uid: 1000 }))).elevated).toBe(false);
    expect((await checkElevation(fakeSystem({}))).elevated).toBeUndefined();
  });
});

describe('checkWindowsJobObjects', () => {
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  it('is available on Windows 10/11 with PowerShell', async () => {
    const r = await checkWindowsJobObjects(
      fakeSystem({ platform: 'win32', release: '10.0.26300', files: { [ps]: '' } }),
    );
    expect(r).toMatchObject({ available: true, status: 'ok' });
    expect(windowsBuild('10.0.26300')).toBe(26300);
  });
  it('fails without nested jobs or without the helper host', async () => {
    const old = await checkWindowsJobObjects(
      fakeSystem({ platform: 'win32', release: '6.1.7601', files: { [ps]: '' } }),
    );
    expect(old).toMatchObject({ available: false, status: 'fail' });
    expect(old.fix).toBeTruthy();
    const noPs = await checkWindowsJobObjects(fakeSystem({ platform: 'win32', release: '10.0.26300' }));
    expect(noPs).toMatchObject({ available: false, status: 'fail' });
  });
});

describe('checkLinuxCgroups', () => {
  const running = { 'systemctl --user is-system-running': ok('running\n') };
  it('ok when the user manager has every shaping controller (no probe scope is started)', async () => {
    const sys = fakeSystem({
      uid: 1000,
      files: {
        '/proc/self/mountinfo': MOUNTINFO_V2,
        '/proc/self/cgroup': '0::/user.slice/user-1000.slice/session-2.scope\n',
        [`${MGR}/cgroup.controllers`]: 'cpuset cpu io memory pids\n',
      },
      commands: running,
    });
    const r = await checkLinuxCgroups(sys);
    expect(r).toMatchObject({ status: 'ok', unified: true, delegation: true, missingControllers: [] });
    expect(sys.ran).toEqual(['systemctl --user is-system-running']);
  });
  it('warns with the drop-in fix when controllers are not delegated', async () => {
    const r = await checkLinuxCgroups(
      fakeSystem({
        uid: 1000,
        files: {
          '/proc/self/mountinfo': MOUNTINFO_V2,
          '/proc/self/cgroup': '0::/user.slice/user-1000.slice/session-2.scope\n',
          [`${MGR}/cgroup.controllers`]: 'memory pids\n',
        },
        commands: running,
      }),
    );
    expect(r).toMatchObject({ status: 'warn', delegation: false, missingControllers: ['cpu', 'cpuset', 'io'] });
    expect(r.fix).toContain('Delegate=cpu cpuset io memory pids');
  });
  it('accepts a writable delegated parent cgroup without a user manager', async () => {
    const parent = '/sys/fs/cgroup/ci';
    const r = await checkLinuxCgroups(
      fakeSystem({
        uid: 1000,
        files: {
          '/proc/self/mountinfo': MOUNTINFO_V2,
          '/proc/self/cgroup': '0::/ci/job\n',
          [`${parent}/cgroup.controllers`]: 'cpu cpuset io memory pids',
        },
        writable: [parent, `${parent}/cgroup.procs`, `${parent}/cgroup.subtree_control`],
      }),
    );
    expect(r).toMatchObject({ status: 'ok', delegation: true, delegatedParent: '/ci' });
  });
  it('warns on cgroup v1 and hybrid hosts', async () => {
    const v1 = await checkLinuxCgroups(fakeSystem({ files: { '/proc/self/mountinfo': '' } }));
    expect(v1).toMatchObject({ status: 'warn', unified: false, delegation: false });
    expect(v1.fix).toContain('unified_cgroup_hierarchy');
    const hybrid = await checkLinuxCgroups(fakeSystem({ files: { '/proc/self/mountinfo': MOUNTINFO_HYBRID } }));
    expect(hybrid.summary).toContain('memory on cgroup v1');
  });
});

describe('checkFrequencyControl', () => {
  const winCommands = {
    'powercfg.exe /getactivescheme': ok('Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)'),
    'powercfg.exe /qh SCHEME_CURRENT SUB_PROCESSOR PROCFREQMAX': ok(
      '    Current AC Power Setting Index: 0x00000000\n    Current DC Power Setting Index: 0x00000000\n',
    ),
  };
  it('Windows: queries powercfg read-only and needs elevation', async () => {
    const sys = fakeSystem({ platform: 'win32', commands: winCommands });
    const no = await checkFrequencyControl(sys, { elevated: false, via: 'integrity level S-1-16-8192' });
    expect(no).toMatchObject({ frequencyControl: false, status: 'warn' });
    expect(no.summary).toContain('Balanced');
    expect(no.fix).toContain('Administrator');
    const yes = await checkFrequencyControl(sys, { elevated: true, via: 'integrity level S-1-16-12288' });
    expect(yes).toMatchObject({ frequencyControl: true, status: 'ok' });
    expect(yes.details?.procFreqMaxAcMHz).toBe(0);
    // Only queries ran: nothing that sets, duplicates or activates a scheme.
    expect(sys.ran.every((c) => /\/getactivescheme|\/qh /.test(c))).toBe(true);
  });
  it('Windows: powercfg that does not answer is a warning, not frequency control', async () => {
    const r = await checkFrequencyControl(fakeSystem({ platform: 'win32' }), { elevated: true, via: 'x' });
    expect(r).toMatchObject({ frequencyControl: false, status: 'warn' });
  });
  it('Linux: cpufreq writability by access(W_OK), with the driver and maximum', async () => {
    const cpufreq = (c: number) => `/sys/devices/system/cpu/cpu${c}/cpufreq/scaling_max_freq`;
    const files = {
      '/sys/devices/system/cpu/cpu0/cpufreq/scaling_driver': 'intel_pstate\n',
      '/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq': '5400000\n',
    };
    const all = await checkFrequencyControl(fakeSystem({ cpus: 2, files, writable: [cpufreq(0), cpufreq(1)] }), {
      elevated: true,
      via: 'uid 0',
    });
    expect(all).toMatchObject({ frequencyControl: true, status: 'ok', driver: 'intel_pstate', maxMHz: 5400 });
    const some = await checkFrequencyControl(fakeSystem({ cpus: 2, files, writable: [cpufreq(0)] }), {
      elevated: false,
      via: 'uid 1000',
    });
    expect(some).toMatchObject({ frequencyControl: false, status: 'warn' });
    expect(some.summary).toContain('1 of 2 cores');
    const none = await checkFrequencyControl(fakeSystem({}), { via: 'uid 1000', elevated: false });
    expect(none.summary).toContain('no cpufreq');
  });
  it('macOS: not used', async () => {
    const r = await checkFrequencyControl(fakeSystem({ platform: 'darwin' }), { via: 'uid 501', elevated: false });
    expect(r.status).toBe('ok');
    expect(r.frequencyControl).toBeUndefined();
  });
});

describe('host GPU', () => {
  const KEY = 'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';
  it('parses registry, MatchingDeviceId and nvidia-smi output', () => {
    expect(parseRegValues('    DriverVersion    REG_SZ    32.0.16.2147\r\n').get('DriverVersion')).toBe('32.0.16.2147');
    expect(parseMatchingDeviceId('pci\\ven_10de&dev_2c05&subsys_89f41043')).toEqual({
      vendorId: '0x10de',
      deviceId: '0x2c05',
    });
    expect(
      parseNvidiaSmi('NVIDIA GeForce RTX 5070 Ti, 621.47, 0x2C0510DE, 16303, 3090, 300.00, Disabled', 'nvidia-smi'),
    ).toMatchObject({ vendorId: '0x10de', deviceId: '0x2c05', driverVersion: '621.47', maxGraphicsClockMHz: 3090 });
  });
  it('Windows: display-class registry entries and nvidia-smi, skipping the basic render driver', async () => {
    const sys = fakeSystem({
      platform: 'win32',
      files: { 'C:\\Windows\\System32\\nvidia-smi.exe': '' },
      commands: {
        [`reg.exe query ${DISPLAY_CLASS_KEY} /s /v MatchingDeviceId`]: ok(
          `\r\n${KEY}\\0000\r\n    MatchingDeviceId    REG_SZ    pci\\ven_10de&dev_2c05\r\n\r\n${KEY}\\0001\r\n    MatchingDeviceId    REG_SZ    pci\\ven_1414&dev_008c\r\n`,
        ),
        [`reg.exe query ${KEY}\\0000`]: ok(
          '    MatchingDeviceId    REG_SZ    pci\\ven_10de&dev_2c05\r\n    DriverVersion    REG_SZ    32.0.16.2147\r\n    DriverDesc    REG_SZ    NVIDIA GeForce RTX 5070 Ti\r\n',
        ),
        [`reg.exe query ${KEY}\\0001`]: ok('    MatchingDeviceId    REG_SZ    pci\\ven_1414&dev_008c\r\n'),
        'nvidia-smi.exe --query-gpu=name,driver_version,pci.device_id,memory.total,clocks.max.graphics,power.limit,persistence_mode --format=csv,noheader,nounits':
          ok('NVIDIA GeForce RTX 5070 Ti, 621.47, 0x2C0510DE, 16303, 3090, 300.00, Disabled\n'),
      },
    });
    const r = await detectHostGpus(sys);
    expect(r.gpus).toEqual([
      {
        vendorId: '0x10de',
        deviceId: '0x2c05',
        name: 'NVIDIA GeForce RTX 5070 Ti',
        driverVersion: '32.0.16.2147',
        source: 'registry',
      },
    ]);
    expect(r.nvidiaSmi?.driverVersion).toBe('621.47');
    expect(sys.ran.every((c) => c.startsWith('reg.exe query') || c.startsWith('nvidia-smi.exe --query-gpu'))).toBe(
      true,
    );
  });
  it('Linux: sysfs DRM cards; nvidia-smi absent is recorded', async () => {
    const r = await detectHostGpus(
      fakeSystem({
        dirs: { '/sys/class/drm': ['card0', 'card0-DP-1', 'renderD128'] },
        files: { '/sys/class/drm/card0/device/vendor': '0x8086\n', '/sys/class/drm/card0/device/device': '0x9a49\n' },
      }),
    );
    expect(r.gpus).toEqual([{ vendorId: '0x8086', deviceId: '0x9a49', source: 'sysfs' }]);
    expect(r.nvidiaSmiError).toBe('ENOENT');
  });
});

describe('checkGpuClockControl', () => {
  const nvidia = {
    gpus: [{ vendorId: '0x10de', deviceId: '0x2c05', source: 'registry' as const }],
    nvidiaSmi: { path: 'nvidia-smi' },
  };
  it('NVIDIA: capable only when elevated; never tries', () => {
    expect(checkGpuClockControl(nvidia, { elevated: true, via: 'x' }, 'win32')).toMatchObject({
      capable: true,
      status: 'ok',
    });
    const no = checkGpuClockControl(nvidia, { elevated: false, via: 'x' }, 'win32');
    expect(no).toMatchObject({ capable: false, status: 'warn' });
    expect(no.summary).toContain('not tried');
    expect(checkGpuClockControl({ gpus: nvidia.gpus }, { elevated: true, via: 'x' }, 'linux').status).toBe('warn');
  });
  it('Intel needs no lock; no GPU and AMD on Windows warn', () => {
    const intel = { gpus: [{ vendorId: '0x8086', deviceId: '0x9a49', source: 'sysfs' as const }] };
    expect(checkGpuClockControl(intel, { via: 'x' }, 'linux').status).toBe('ok');
    expect(checkGpuClockControl({ gpus: [] }, { via: 'x' }, 'linux').status).toBe('warn');
    const amd = { gpus: [{ vendorId: '0x1002', deviceId: '0x7480', source: 'registry' as const }] };
    expect(checkGpuClockControl(amd, { elevated: true, via: 'x' }, 'win32').summary).toContain('no clock-lock tool');
  });
});

describe('checkGpuDataset', () => {
  // The check joins with the platform separator; the fake keys follow it.
  const root = path.resolve('/repo');
  const rec = path.join(root, 'research', 'gpu-dataset', 'records');
  const caps = path.join(root, 'research', 'gpu-dataset', 'pilot', 'captures');
  const doc = (records: unknown[]) => JSON.stringify({ records });
  const good = {
    id: 'gpurec-a',
    recordClass: 'measured',
    summary: {},
    fields: { 'webgl.x': { value: 1, provenance: 'measured', capture: { captureIds: ['cap-1'] } } },
  };
  it('ok when records are well formed and cite existing captures', async () => {
    const r = await checkGpuDataset(
      fakeSystem({
        dirs: { [rec]: ['a.json'], [caps]: ['cap-1.json'] },
        files: { [path.join(rec, 'a.json')]: doc([good]) },
      }),
      root,
    );
    expect(r).toMatchObject({ status: 'ok', files: 1, records: 1, problems: [] });
  });
  it('fails on a missing capture, a measured field in an inferred record and bad JSON', async () => {
    const inferred = {
      ...good,
      id: 'gpurec-b',
      recordClass: 'inferred',
      fields: { 'spec.y': { value: 2, provenance: 'measured' } },
    };
    const r = await checkGpuDataset(
      fakeSystem({
        dirs: { [rec]: ['a.json', 'b.json'] },
        files: { [path.join(rec, 'a.json')]: doc([good, inferred]), [path.join(rec, 'b.json')]: '{' },
      }),
      root,
    );
    expect(r.status).toBe('fail');
    expect(r.problems).toEqual([
      'gpurec-a webgl.x: missing capture cap-1',
      'gpurec-b spec.y: measured field in an inferred record',
      'b.json: not valid JSON',
    ]);
    expect(r.fix).toContain('validate.mjs');
  });
  it('is not required outside the repository', async () => {
    expect((await checkGpuDataset(fakeSystem({}), root)).status).toBe('ok');
  });
});

describe('doctor facts for planning', () => {
  const doctorDoc = (perf: Record<string, unknown>) => ({
    schema: DOCTOR_SCHEMA,
    createdAt: '2026-12-26T00:00:00Z',
    perf,
  });
  it('reads the perf section and rejects other documents', () => {
    expect(
      hostFactsFromDoctor(
        doctorDoc({
          os: 'linux',
          admin: false,
          frequencyControl: null,
          cgroupDelegation: true,
          cpufreqDriver: 'amd-pstate-epp',
          maxMHz: 5100,
          gpu: { vendorId: '0x8086', deviceId: '0x9a49' },
        }),
      ),
    ).toEqual({
      os: 'linux',
      createdAt: '2026-12-26T00:00:00Z',
      admin: false,
      cgroupDelegation: true,
      cpufreqDriver: 'amd-pstate',
      maxMHz: 5100,
      gpu: { vendorId: '0x8086', deviceId: '0x9a49' },
    });
    expect(() => hostFactsFromDoctor({ schema: 'other' })).toThrow(TypeError);
    expect(() => hostFactsFromDoctor({ schema: DOCTOR_SCHEMA, perf: {} })).toThrow(/perf section/);
  });

  const profile = {
    logicalProcessors: 4,
    enforceGB: 8,
    cpu: { mode: 'rate' as const, technique: 'frequency-cap' as const, capMHz: 2400 },
  };
  const host = (os: 'linux' | 'windows'): HostResources => ({ os, logicalProcessors: 16, memoryGB: 32 });
  const reasons = (h: HostResources) =>
    planResources(profile, h, { sessionId: 's1' }).entries.map((e) => `${e.field}: ${e.reason?.detail ?? e.expected}`);

  it('replaces the "not checked" reasons for the OS the doctor ran on', () => {
    const before = reasons(host('linux'));
    expect(before.some((r) => r.includes('cgroup delegation not checked (devicelab doctor)'))).toBe(true);
    expect(before.some((r) => r.includes('frequency-control access not checked (devicelab doctor)'))).toBe(true);

    const linuxFacts = hostFactsFromDoctor(doctorDoc({ os: 'linux', cgroupDelegation: true, frequencyControl: true }));
    const after = reasons(withDoctorFacts(host('linux'), linuxFacts));
    expect(after.some((r) => r.includes('not checked'))).toBe(false);
    expect(after).toContain('performance.cores: exact');
    expect(after).toContain('performance.cpuFrequencyCap: exact');

    const denied = hostFactsFromDoctor(doctorDoc({ os: 'linux', cgroupDelegation: false, frequencyControl: false }));
    const deniedReasons = reasons(withDoctorFacts(host('linux'), denied));
    expect(deniedReasons.some((r) => r.includes('Delegate=cpu cpuset io memory pids'))).toBe(true);
    expect(deniedReasons.some((r) => r.includes('no frequency-control access on this host'))).toBe(true);

    const winFacts = hostFactsFromDoctor(doctorDoc({ os: 'windows', frequencyControl: false, cgroupDelegation: null }));
    expect(withDoctorFacts(host('linux'), winFacts)).toEqual(host('linux'));
    expect(withDoctorFacts(host('windows'), winFacts).frequency?.frequencyControl).toBe(false);
    expect(withDoctorFacts(host('windows'), undefined)).toEqual(host('windows'));
  });
});
