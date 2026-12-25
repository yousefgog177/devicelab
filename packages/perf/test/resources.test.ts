import { REASON_CODES, REPORT_STATUSES } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import {
  affinityMask,
  cpuList,
  type HostResources,
  type PerfPlanEntry,
  type ProfileResources,
  planResources,
  selectCpus,
} from '../src/index.js';

const GIB = 1024 ** 3;
const ids = { sessionId: 'abc' };
const linuxHost: HostResources = {
  os: 'linux',
  logicalProcessors: 32,
  memoryGB: 64,
  cgroupDelegation: true,
  ioDevice: '259:0',
};
const winHost: HostResources = { os: 'windows', logicalProcessors: 32, memoryGB: 64, ioVolume: 'C:' };
const lowEnd: ProfileResources = {
  logicalProcessors: 4,
  enforceGB: 8,
  swapGB: 0,
  readMBps: 400,
  writeMBps: 400,
  cpu: { mode: 'calibrated', rate: 2.7, calibrationRecord: 'calibration/h/full/chrome-131/intel-core-i5-8250u.json' },
};

function entry(entries: PerfPlanEntry[], field: string): PerfPlanEntry {
  const e = entries.find((x) => x.field === field);
  if (!e) throw new Error(`no entry ${field}`);
  return e;
}

function checkVocabulary(entries: PerfPlanEntry[]): void {
  for (const e of entries) {
    expect(REPORT_STATUSES).toContain(e.expected);
    if (e.expected === 'approximate' || e.expected === 'unsupported') {
      expect(e.reason).toBeDefined();
      expect(REASON_CODES).toContain(e.reason?.code);
    } else {
      expect(e.reason).toBeUndefined();
    }
  }
}

describe('helpers', () => {
  it('cpuList compresses ranges', () => {
    expect(cpuList([3, 0, 1, 2, 8, 10, 11])).toBe('0-3,8,10-11');
    expect(cpuList([5])).toBe('5');
  });
  it('affinityMask handles 64-bit masks', () => {
    expect(affinityMask([0, 1, 2, 3])).toBe('0xf');
    expect(affinityMask([63])).toBe('0x8000000000000000');
  });
  it('selectCpus prefers P-cores and honours hybrid splits (plans/07 B2)', () => {
    const host: HostResources = {
      os: 'linux',
      logicalProcessors: 20,
      memoryGB: 32,
      cpuSets: { performance: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], efficiency: [12, 13, 14, 15, 16, 17, 18, 19] },
    };
    expect(selectCpus({ logicalProcessors: 4 }, host).cpus).toEqual([0, 1, 2, 3]);
    const hybrid = selectCpus({ logicalProcessors: 6, coreTypes: { performance: 4, efficiency: 2 } }, host);
    expect(hybrid).toEqual({ cpus: [0, 1, 2, 3, 12, 13], expected: 'exact' });
    const { cpuSets: _sets, ...plainHost } = host;
    const unknown = selectCpus({ logicalProcessors: 6, coreTypes: { performance: 4, efficiency: 2 } }, plainHost);
    expect(unknown.expected).toBe('approximate');
    expect(unknown.reasonCode).toBe('unknown-input');
  });
});

describe('Linux systemd transient scope (plans/04 section 11.2)', () => {
  const plan = planResources(lowEnd, linuxHost, ids);
  it('produces systemd-run properties and cgroup files as data', () => {
    const l = plan.linux;
    expect(l).toBeDefined();
    if (!l) return;
    expect(l.unit).toBe('session-abc.scope');
    expect(l.slice).toBe('devicelab.slice');
    expect(Object.fromEntries(l.properties)).toEqual({
      AllowedCPUs: '0-3',
      CPUQuota: '148%',
      MemoryMax: `${8 * GIB}`,
      MemoryHigh: `${Math.round(8 * GIB * 0.9)}`,
      MemorySwapMax: '0',
      IOReadBandwidthMax: '259:0 400000000',
      IOWriteBandwidthMax: '259:0 400000000',
      TasksMax: '4096',
    });
    expect(l.cgroupFiles['cpu.max']).toBe('148148 100000');
    expect(l.cgroupFiles['memory.oom.group']).toBe('0');
    expect(l.cgroupFiles['io.max']).toBe('259:0 rbps=400000000 wbps=400000000');
    expect(l.command.executed).toBe(false);
    expect(l.command.requiresAdmin).toBe(false);
    expect(l.command.argv.slice(0, 3)).toEqual(['systemd-run', '--user', '--scope']);
    expect(l.command.argv).toContain('AllowedCPUs=0-3');
    expect(l.command.undo).toEqual(['systemctl', '--user', 'stop', 'session-abc.scope']);
  });
  it('plans CDP throttling and hardwareConcurrency', () => {
    expect(plan.cdp.setCPUThrottlingRate).toEqual({ rate: 2.7 });
    expect(plan.cdp.setHardwareConcurrencyOverride).toEqual({ hardwareConcurrency: 4 });
  });
  it('entries carry ADR 10 statuses', () => {
    checkVocabulary(plan.entries);
    expect(entry(plan.entries, 'performance.cores')).toMatchObject({ expected: 'exact', via: 'cgroup:cpuset.cpus' });
    expect(entry(plan.entries, 'memory.enforceGB')).toMatchObject({ expected: 'exact', via: 'cgroup:memory.max' });
    expect(entry(plan.entries, 'performance.cpuThrottle')).toMatchObject({ expected: 'close', applied: 2.7 });
    expect(entry(plan.entries, 'storage.throughput').expected).toBe('exact');
  });
  it('missing delegation makes OS limits unsupported with delegate-missing', () => {
    const p = planResources(lowEnd, { ...linuxHost, cgroupDelegation: false }, ids);
    checkVocabulary(p.entries);
    expect(entry(p.entries, 'performance.cores').reason?.code).toBe('delegate-missing');
    expect(entry(p.entries, 'memory.enforceGB').expected).toBe('unsupported');
    expect(entry(p.entries, 'cpu.hardwareConcurrency').expected).toBe('exact');
  });
  it('unchecked delegation is approximate with unknown-input', () => {
    const { cgroupDelegation: _, ...unchecked } = linuxHost;
    const p = planResources(lowEnd, unchecked, ids);
    expect(entry(p.entries, 'performance.cores').reason?.code).toBe('unknown-input');
    expect(entry(p.entries, 'performance.cores').expected).toBe('approximate');
  });
  it('a host with too few cores or too little RAM is host-limited', () => {
    const p = planResources({ ...lowEnd, logicalProcessors: 64, enforceGB: 128 }, linuxHost, ids);
    checkVocabulary(p.entries);
    expect(entry(p.entries, 'performance.cores')).toMatchObject({ expected: 'unsupported', applied: 32 });
    expect(entry(p.entries, 'performance.cores').reason?.code).toBe('host-limited');
    expect(entry(p.entries, 'memory.enforceGB')).toMatchObject({ expected: 'approximate', applied: 64 });
  });
  it('CPU speed: slower host, missing record, fixed rate, disabled', () => {
    const slower = planResources({ ...lowEnd, cpu: { mode: 'calibrated', rate: 0.6 } }, linuxHost, ids);
    expect(entry(slower.entries, 'performance.cpuThrottle').reason?.code).toBe('host-limited');
    expect(slower.cdp.setCPUThrottlingRate).toEqual({ rate: 1 });
    const noRecord = planResources({ ...lowEnd, cpu: { mode: 'calibrated' } }, linuxHost, ids);
    expect(entry(noRecord.entries, 'performance.cpuThrottle').reason?.code).toBe('no-evidence');
    expect(noRecord.linux?.cgroupFiles['cpu.max']).toBeUndefined();
    const fixed = planResources({ ...lowEnd, cpu: { mode: 'rate', rate: 6 } }, linuxHost, ids);
    expect(entry(fixed.entries, 'performance.cpuThrottle').expected).toBe('exact');
    const none = planResources({ ...lowEnd, cpu: { mode: 'none' } }, linuxHost, ids);
    expect(none.entries.find((e) => e.field === 'performance.cpuThrottle')).toBeUndefined();
  });
  it('enforce: false skips confinement', () => {
    const p = planResources({ ...lowEnd, enforceCores: false }, linuxHost, ids);
    expect(p.linux?.cgroupFiles['cpuset.cpus']).toBeUndefined();
    expect(entry(p.entries, 'performance.cores').reason?.code).toBe('not-applied');
  });
});

describe('Windows job object (plans/04 section 11.3)', () => {
  const plan = planResources(lowEnd, winHost, ids);
  it('produces job limits as data', () => {
    const w = plan.windows;
    expect(w).toBeDefined();
    if (!w) return;
    expect(w.affinityMask).toBe('0xf');
    expect(w.basicLimitFlags).toEqual([
      'JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE',
      'JOB_OBJECT_LIMIT_AFFINITY',
      'JOB_OBJECT_LIMIT_JOB_MEMORY',
    ]);
    expect(w.jobMemoryLimitBytes).toBe(8 * GIB);
    expect(w.cpuRateControl).toEqual({
      flags: ['JOB_OBJECT_CPU_RATE_CONTROL_ENABLE', 'JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP'],
      cpuRate: Math.round((10000 * 4) / (2.7 * 32)),
    });
    expect(w.ioRateControl?.maxBandwidthBytesPerSec).toBe(400_000_000);
    expect(w.steps[0]).toBe('CreateJobObjectW');
    expect(w.steps.slice(-3)).toEqual(['CreateProcessW(CREATE_SUSPENDED)', 'AssignProcessToJobObject', 'ResumeThread']);
  });
  it('entries carry ADR 10 statuses; swap 0 has no job mechanism', () => {
    checkVocabulary(plan.entries);
    expect(entry(plan.entries, 'performance.cores').via).toBe('job:JOB_OBJECT_LIMIT_AFFINITY');
    expect(entry(plan.entries, 'memory.swapGB').reason?.code).toBe('no-mechanism');
  });
  it('uses group affinity above 64 logical processors', () => {
    const p = planResources({ ...lowEnd, logicalProcessors: 4 }, { ...winHost, logicalProcessors: 128 }, ids);
    expect(p.windows?.affinityMask).toBeUndefined();
    expect(p.windows?.groupAffinity).toEqual([{ group: 0, mask: '0xf' }]);
    expect(p.windows?.steps).toContain('SetInformationJobObject(JobObjectGroupInformationEx)');
  });
  it('different read and write speeds are mechanism-limited', () => {
    const p = planResources({ ...lowEnd, readMBps: 3500, writeMBps: 3000 }, winHost, ids);
    const io = entry(p.entries, 'storage.throughput');
    expect(io.expected).toBe('approximate');
    expect(io.reason?.code).toBe('mechanism-limited');
    expect(p.windows?.ioRateControl?.maxBandwidthBytesPerSec).toBe(3_000_000_000);
  });
});

describe('macOS', () => {
  it('is left to the VM planner (plans/04 section 11.4)', () => {
    const p = planResources(lowEnd, { os: 'macos', logicalProcessors: 10, memoryGB: 16 }, ids);
    checkVocabulary(p.entries);
    expect(p.entries.every((e) => e.reason?.code === 'no-mechanism')).toBe(true);
    expect(p.linux).toBeUndefined();
    expect(p.windows).toBeUndefined();
  });
});
