import { REASON_CODES, REPORT_STATUSES } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import {
  DEVICELAB_POWER_SCHEME_GUID,
  type FrequencyCapPlan,
  type HostResources,
  POWERCFG_GUIDS,
  type ProfileResources,
  planFrequencyCap,
  planResources,
} from '../src/index.js';

function assertPlan(p: ReturnType<typeof planFrequencyCap>): FrequencyCapPlan {
  if (!('commands' in p)) throw new Error('expected commands');
  return p;
}

describe('planFrequencyCap: Windows', () => {
  const host = { os: 'windows' as const, frequencyControl: true, maxMHz: 3400, baseMHz: 1600 };
  const plan = assertPlan(planFrequencyCap(1850, [0, 1, 2, 3], host, 'abc'));

  it('plans a dedicated power scheme with explicit GUIDs, paired undo, never executed, admin required', () => {
    expect(plan.commands.length).toBeGreaterThan(0);
    for (const c of plan.commands) {
      expect(c.executed).toBe(false);
      expect(c.requiresAdmin).toBe(true);
      expect(c.argv[0]).toBe('powercfg');
      expect(c.undo?.[0]).toBe('powercfg');
    }
    const [dup] = plan.commands;
    expect(dup?.argv).toEqual([
      'powercfg',
      '/duplicatescheme',
      POWERCFG_GUIDS.schemeBalanced,
      DEVICELAB_POWER_SCHEME_GUID,
    ]);
    expect(dup?.undo).toEqual(['powercfg', '/delete', DEVICELAB_POWER_SCHEME_GUID]);
    const last = plan.commands[plan.commands.length - 1];
    expect(last?.argv).toEqual(['powercfg', '/setactive', DEVICELAB_POWER_SCHEME_GUID]);
    expect(last?.undo).toEqual(['powercfg', '/setactive', POWERCFG_GUIDS.schemeBalanced]);
  });

  it('caps PROCFREQMAX and PROCTHROTTLEMAX on AC and DC and disables boost', () => {
    const argvs = plan.commands.map((c) => c.argv.join(' '));
    const s = DEVICELAB_POWER_SCHEME_GUID;
    expect(argvs).toContain(`powercfg /setacvalueindex ${s} SUB_PROCESSOR PROCFREQMAX 1850`);
    expect(argvs).toContain(`powercfg /setdcvalueindex ${s} SUB_PROCESSOR PROCFREQMAX 1850`);
    // ceil(100 * 1850 / 1600) = 116 -> clamped to 100.
    expect(argvs).toContain(`powercfg /setacvalueindex ${s} SUB_PROCESSOR PROCTHROTTLEMAX 100`);
    expect(argvs).toContain(`powercfg /setacvalueindex ${s} SUB_PROCESSOR PERFBOOSTMODE 0`);
    const freq = plan.commands.find((c) => c.argv.includes('PROCFREQMAX'));
    expect(freq?.undo).toEqual(['powercfg', '/setacvalueindex', s, 'SUB_PROCESSOR', 'PROCFREQMAX', '0']);
  });

  it('derives PROCTHROTTLEMAX below base and restores the previous scheme', () => {
    const prev = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
    const p = assertPlan(
      planFrequencyCap(
        1200,
        [],
        { ...host, baseMHz: 2400, previousScheme: prev, schemeGuid: prev.replace('8c', '9c') },
        's',
      ),
    );
    expect(p.commands.some((c) => c.argv.join(' ').endsWith('PROCTHROTTLEMAX 50'))).toBe(true);
    expect(p.commands[p.commands.length - 1]?.undo).toEqual(['powercfg', '/setactive', prev]);
    expect(() => planFrequencyCap(1200, [], { ...host, schemeGuid: 'not-a-guid' }, 's')).toThrow(RangeError);
  });

  it('caps the efficiency-class-1 (performance) cores too on a hybrid host', () => {
    const p = assertPlan(planFrequencyCap(1850, [], { ...host, hybrid: true, performanceBaseMHz: 3200 }, 's'));
    const argvs = p.commands.map((c) => c.argv.join(' '));
    const s = DEVICELAB_POWER_SCHEME_GUID;
    expect(argvs).toContain(`powercfg /setacvalueindex ${s} SUB_PROCESSOR PROCFREQMAX1 1850`);
    expect(argvs).toContain(`powercfg /setdcvalueindex ${s} SUB_PROCESSOR PROCFREQMAX1 1850`);
    // ceil(100 * 1850 / 3200) = 58
    expect(argvs).toContain(`powercfg /setacvalueindex ${s} SUB_PROCESSOR PROCTHROTTLEMAX1 58`);
    const f1 = p.commands.find((c) => c.argv.includes('PROCFREQMAX1'));
    expect(f1?.undo).toEqual(['powercfg', '/setacvalueindex', s, 'SUB_PROCESSOR', 'PROCFREQMAX1', '0']);
    expect(p.entry.note).not.toMatch(/hybrid CPU not checked/);
    const plain = assertPlan(planFrequencyCap(1850, [], { ...host, hybrid: false }, 's'));
    expect(plain.commands.some((c) => c.argv.includes('PROCFREQMAX1'))).toBe(false);
    expect(POWERCFG_GUIDS.procFreqMax1).toBe('75b0ae3f-bce0-45a7-8c89-c9611c25e101');
  });

  it('notes when a hybrid CPU was not checked', () => {
    expect(plan.entry.note).toMatch(/hybrid CPU not checked/);
  });

  it('reports close for a calibrated cap and notes the machine-wide scope', () => {
    expect(plan.entry).toMatchObject({
      field: 'performance.cpuFrequencyCap',
      requested: 1850,
      mechanism: 'host',
      expected: 'close',
    });
    expect(plan.entry.note).toMatch(/machine-wide/);
    expect(plan.cpus).toEqual([]);
  });
});

describe('planFrequencyCap: Linux', () => {
  it('writes scaling_max_freq per core with root, turbo off, and restores previous values', () => {
    const p = assertPlan(
      planFrequencyCap(
        1850,
        [2, 3],
        { os: 'linux', frequencyControl: true, driver: 'intel_pstate', previousScalingMaxKHz: 4_800_000 },
        'x',
        false,
      ),
    );
    expect(p.commands.map((c) => c.argv)).toEqual([
      ['sh', '-c', 'echo 1 > /sys/devices/system/cpu/intel_pstate/no_turbo'],
      ['sh', '-c', 'echo 1850000 > /sys/devices/system/cpu/cpu2/cpufreq/scaling_max_freq'],
      ['sh', '-c', 'echo 1850000 > /sys/devices/system/cpu/cpu3/cpufreq/scaling_max_freq'],
    ]);
    expect(p.commands[0]?.undo).toEqual(['sh', '-c', 'echo 0 > /sys/devices/system/cpu/intel_pstate/no_turbo']);
    expect(p.commands[1]?.undo).toEqual([
      'sh',
      '-c',
      'echo 4800000 > /sys/devices/system/cpu/cpu2/cpufreq/scaling_max_freq',
    ]);
    for (const c of p.commands) expect(c).toMatchObject({ executed: false, requiresAdmin: true });
    expect(p.entry.expected).toBe('exact');
    expect(p.cpus).toEqual([2, 3]);
  });

  it('falls back to cpuinfo_max_freq for undo and turns boost off on amd-pstate', () => {
    const p = assertPlan(
      planFrequencyCap(2000, [0], { os: 'linux', frequencyControl: true, driver: 'amd-pstate' }, 'x'),
    );
    expect(p.commands[0]?.argv).toEqual(['sh', '-c', 'echo 0 > /sys/devices/system/cpu/cpufreq/boost']);
    expect(p.commands[1]?.undo?.[2]).toBe(
      'cat /sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq > /sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq',
    );
  });

  it('plans cpupower when asked', () => {
    const p = assertPlan(
      planFrequencyCap(
        1850,
        [0, 1, 2, 3],
        { os: 'linux', frequencyControl: true, linuxTool: 'cpupower', maxMHz: 4200 },
        'x',
      ),
    );
    expect(p.commands).toHaveLength(1);
    expect(p.commands[0]?.argv).toEqual(['cpupower', '-c', '0-3', 'frequency-set', '--max', '1850MHz']);
    expect(p.commands[0]?.undo).toEqual(['cpupower', '-c', '0-3', 'frequency-set', '--max', '4200MHz']);
  });
});

describe('planFrequencyCap: statuses and reasons', () => {
  it('clamps to the host maximum as host-limited', () => {
    const p = assertPlan(planFrequencyCap(5000, [0], { os: 'linux', frequencyControl: true, maxMHz: 4200 }, 'x'));
    expect(p.appliedMHz).toBe(4200);
    expect(p.entry).toMatchObject({ expected: 'approximate', applied: 4200, reason: { code: 'host-limited' } });
  });

  it('is approximate when frequency control was not checked', () => {
    const p = planFrequencyCap(1850, [0], { os: 'linux' }, 'x');
    expect(p.entry).toMatchObject({ expected: 'approximate', reason: { code: 'unknown-input' } });
  });

  it('plans no commands without access, without a cap, or on macOS', () => {
    const noAccess = planFrequencyCap(1850, [0], { os: 'windows', frequencyControl: false }, 'x');
    expect('commands' in noAccess).toBe(false);
    expect(noAccess.entry).toMatchObject({ expected: 'unsupported', reason: { code: 'not-applied' } });
    const noCap = planFrequencyCap(undefined, [0], { os: 'linux', frequencyControl: true }, 'x');
    expect(noCap.entry).toMatchObject({ expected: 'unsupported', reason: { code: 'unknown-input' } });
    const mac = planFrequencyCap(1850, [0], { os: 'macos' }, 'x');
    expect(mac.entry).toMatchObject({ expected: 'unsupported', mechanism: 'none', reason: { code: 'no-mechanism' } });
  });

  it('uses only ADR 0010 statuses and reason codes', () => {
    const entries = [
      planFrequencyCap(5000, [0], { os: 'linux', frequencyControl: true, maxMHz: 4200 }, 'x').entry,
      planFrequencyCap(1850, [0], { os: 'windows' }, 'x').entry,
      planFrequencyCap(1850, [0], { os: 'windows', frequencyControl: false }, 'x').entry,
      planFrequencyCap(1850, [0], { os: 'macos' }, 'x').entry,
    ];
    for (const e of entries) {
      expect(REPORT_STATUSES).toContain(e.expected);
      if (e.reason) expect(REASON_CODES).toContain(e.reason.code);
    }
  });
});

describe('planResources: frequency-cap technique', () => {
  const linuxHost: HostResources = {
    os: 'linux',
    logicalProcessors: 16,
    memoryGB: 32,
    cgroupDelegation: true,
    frequency: { frequencyControl: true, driver: 'acpi-cpufreq', maxMHz: 4000 },
  };
  const profile: ProfileResources = {
    logicalProcessors: 4,
    cpu: { mode: 'calibrated', rate: 2.7, technique: 'frequency-cap', capMHz: 1850, calibrationRecord: 'rec.json' },
  };

  it('plans the cap instead of the quota and CDP throttling', () => {
    const plan = planResources(profile, linuxHost, { sessionId: 's1' });
    expect(plan.frequencyCap?.appliedMHz).toBe(1850);
    expect(plan.frequencyCap?.cpus).toEqual(plan.cpus);
    expect(plan.cdp.setCPUThrottlingRate).toBeUndefined();
    expect(plan.linux?.cgroupFiles['cpu.max']).toBeUndefined();
    expect(plan.entries.find((e) => e.field === 'performance.cpuThrottle')).toBeUndefined();
    const e = plan.entries.find((x) => x.field === 'performance.cpuFrequencyCap');
    expect(e).toMatchObject({ expected: 'close', via: 'sysfs:cpufreq/scaling_max_freq', note: 'record rec.json' });
  });

  it('does not plan a cap for the default quota technique', () => {
    const quota: ProfileResources = { logicalProcessors: 4, cpu: { mode: 'calibrated', rate: 2.7, capMHz: 1850 } };
    const plan = planResources(quota, linuxHost, { sessionId: 's1' });
    expect(plan.frequencyCap).toBeUndefined();
    expect(plan.cdp.setCPUThrottlingRate).toBeDefined();
    expect(plan.entries.find((e) => e.field === 'performance.cpuFrequencyCap')).toBeUndefined();
  });

  it('plans a Windows power scheme on Windows hosts', () => {
    const win: HostResources = {
      os: 'windows',
      logicalProcessors: 16,
      memoryGB: 32,
      frequency: { frequencyControl: true },
    };
    const plan = planResources(profile, win, { sessionId: 's2' });
    expect(plan.frequencyCap?.commands[0]?.argv[0]).toBe('powercfg');
    expect(plan.windows?.cpuRateControl).toBeUndefined();
  });
});
