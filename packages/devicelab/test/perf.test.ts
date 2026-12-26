import os from 'node:os';
import { AppliedReport } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { type FullLaunchOptions, launch } from '../src/index.js';
import { cleanEnv, PROFILE, repoRoot } from './helpers.js';

/** The RTX 5080 part's PCI ids, so the clock plan sees the profile GPU on the host. */
const rtx5080Host = { os: 'windows', arch: 'x64', gpu: '0x10de:0x2c02', logicalCpus: 32, memoryGB: 64 } as const;

/** Intel Core Ultra 7 155H (22 threads, 6 P + 10 E cores) with the inferred RTX 5080 part, clocks locked. */
const overrides = {
  cpu: { ref: 'cpu/intel-core-ultra-7-155h', enforceCores: 22, hardwareConcurrency: 22 },
  gpu: { ref: 'gpu/nvidia-rtx-5080' },
  memory: { enforceGB: 16 },
  performance: { gpuClock: 'locked' },
} as const;

const dry = (extra: FullLaunchOptions = {}): FullLaunchOptions => ({
  dryRun: true,
  cwd: repoRoot,
  env: cleanEnv(),
  config: false,
  overrides,
  host: rtx5080Host,
  ...extra,
});

const PREDICTED = [
  'performance.gpu.predicted.webgpu.fmaChainGflops',
  'performance.gpu.predicted.webgpu.copyBandwidthGBs',
  'performance.gpu.predicted.webgl.blendFillGpixs',
  'performance.gpu.predicted.webgl.drawCallUs',
  'performance.gpu.predicted.webgl.shaderCompileMs',
];

describe('launch() performance plan (@devicelab/perf), dry run', () => {
  it('plans cores, memory, CPU throttle and the GPU clock lock with ADR 0010 statuses', async () => {
    const env = await launch(PROFILE, dry());
    const perf = env.plan.performance;
    expect(perf.kind).toBe('devicelab-performance-plan');
    expect(perf.host).toMatchObject({ os: 'windows', logicalProcessors: 32, memoryGB: 64 });
    expect(perf.host.unknown).toEqual(expect.arrayContaining(['cpuSets', 'admin']));

    const report = env.report();
    // 22 logical processors with a P/E split; the host's core-type sets are unknown: plain affinity, approximate.
    expect(report.entry('performance.cores')).toMatchObject({
      requested: 22,
      expected: 'approximate',
      status: 'approximate',
      mechanism: 'host',
      mechanismDetail: 'job:JOB_OBJECT_LIMIT_AFFINITY',
      reason: { code: 'unknown-input' },
    });
    expect(perf.resources?.windows).toMatchObject({ affinityMask: '0x3fffff', jobMemoryLimitBytes: 16 * 1024 ** 3 });
    // Planned exact: nothing reads it back in a dry run.
    expect(report.entry('memory.enforceGB')).toMatchObject({
      requested: 16,
      expected: 'exact',
      status: 'approximate',
      mechanism: 'host',
      mechanismDetail: 'job:JOB_OBJECT_LIMIT_JOB_MEMORY',
      reason: { code: 'no-evidence' },
    });
    expect(report.entry('memory.swapGB')).toMatchObject({ status: 'unsupported', reason: { code: 'no-mechanism' } });
    // Calibrated throttle without a calibration record replaces the engine entry delegated to @devicelab/perf.
    const throttle = report.entry('performance.cpuThrottle');
    expect(throttle).toMatchObject({
      requested: 'calibrated',
      expected: 'unsupported',
      status: 'unsupported',
      mechanism: 'none',
      reason: { code: 'no-evidence' },
    });
    expect(throttle?.delegatedTo).toBeUndefined();
    // Same GPU on the host, elevation unchecked: approximate / unknown-input; commands need admin.
    expect(report.entry('performance.gpu.clocks')).toMatchObject({
      expected: 'approximate',
      status: 'approximate',
      mechanism: 'host',
      mechanismDetail: 'host:nvidia-smi --lock-gpu-clocks',
      basis: 'public',
      reason: { code: 'unknown-input' },
      requested: { gpuClockMHz: [2300, 2620], powerLimitW: 360 },
    });
    expect(perf.gpuClocks?.commands.map((c) => c.argv.slice(3))).toEqual([
      ['--persistence-mode=1'],
      ['--lock-gpu-clocks=2300,2620'],
      ['--power-limit=360'],
    ]);

    const parsed = AppliedReport.safeParse(report.toJSON());
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
  });

  it('never executes a command: every planned command is executed: false, admin-only ones flagged', async () => {
    const env = await launch(PROFILE, dry());
    const { commands } = env.plan.performance;
    expect(commands.length).toBeGreaterThan(0);
    for (const c of commands) {
      expect(c.executed).toBe(false);
      expect(c.requiresAdmin).toBe(true);
      expect(c.argv[0]).toBe('nvidia-smi');
    }
    expect(env.session).toBeUndefined();
    expect(env.report().toJSON().performance?.commands).toEqual(commands);

    // Not elevated: the lock is unsupported (host-limited), the commands are still listed and still not executed.
    const notAdmin = await launch(PROFILE, dry({ host: { ...rtx5080Host, admin: false } }));
    expect(notAdmin.report().entry('performance.gpu.clocks')).toMatchObject({
      status: 'unsupported',
      mechanism: 'none',
      reason: { code: 'host-limited' },
    });
    expect(notAdmin.plan.performance.commands.every((c) => c.executed === false)).toBe(true);
  });

  it('adds predicted GPU performance for the inferred RTX 5080 part (fidelity predicted)', async () => {
    const env = await launch(PROFILE, dry());
    const report = env.report();
    for (const field of PREDICTED) {
      expect(report.entry(field), field).toMatchObject({
        expected: 'reported',
        status: 'reported',
        mechanism: 'data',
        basis: 'inferred',
        fidelity: 'predicted',
        dataStatus: 'unverified',
      });
    }
    // Same values as the dataset's inferred RTX 5080 record (R-PERF-SCALE from the measured RTX 5070 Ti).
    expect(report.entry(PREDICTED[0] as string)?.requested).toBeCloseTo(10713.237, 2);
    expect(report.entry('performance.gpu.predicted.webgl.drawCallUs')?.mechanismDetail).toBe('model:R-PERF-HOST-BOUND');
    expect(env.plan.performance.gpuPerf).toMatchObject({
      anchor: 'gpurec-nvidia-rtx-5070-ti-reference-win11',
      target: 'gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti',
    });
    expect(report.summary().byFidelity.predicted).toBeGreaterThanOrEqual(PREDICTED.length);
  });

  it('adds no prediction for a measured GPU part and no clock lock when the profile keeps default clocks', async () => {
    // A Windows host, so the plan doesn't follow the machine running the test (Linux adds a systemd-run scope).
    const env = await launch(PROFILE, {
      dryRun: true,
      cwd: repoRoot,
      env: cleanEnv(),
      config: false,
      host: { os: 'windows', arch: 'x64' },
    });
    const report = env.report();
    expect(Object.keys(report.area('performance.gpu.predicted'))).toEqual([]);
    expect(report.entry('performance.gpu.clocks')).toBeUndefined();
    expect(env.plan.performance.commands).toEqual([]);
  });

  it('marks unknown host inputs: no host GPU, unchecked cgroup delegation, host facts from node:os', async () => {
    const env = await launch(PROFILE, dry({ host: { os: 'linux', arch: 'x64' } }));
    const perf = env.plan.performance;
    expect(perf.host.logicalProcessors).toBe(os.availableParallelism());
    expect(perf.host.sources).toMatchObject({ logicalProcessors: 'node:os', memoryGB: 'node:os' });
    expect(perf.host.unknown).toEqual(expect.arrayContaining(['cpuSets', 'cgroupDelegation', 'gpu', 'admin']));
    const report = env.report();
    expect(report.entry('performance.gpu.clocks')).toMatchObject({
      status: 'unsupported',
      reason: { code: 'unknown-input', detail: expect.stringMatching(/host GPU/) },
    });
    const cores = report.entry('performance.cores');
    expect(cores?.mechanismDetail).toBe('cgroup:cpuset.cpus');
    expect(['approximate', 'unsupported']).toContain(cores?.status);
    expect(cores?.reason?.code).toMatch(/unknown-input|host-limited/);
    expect(perf.resources?.linux?.command).toMatchObject({ requiresAdmin: false, executed: false });
    expect(perf.commands.every((c) => c.executed === false)).toBe(true);
  });
});

describe('a profile without a CPU count', () => {
  it('invents no logical processor count: no hardwareConcurrency or cores entry, nothing confined', async () => {
    const env = await launch('example-win11-chromium-base', {
      dryRun: true,
      cwd: repoRoot,
      env: cleanEnv(),
      config: false,
      host: { os: 'windows', arch: 'x64', logicalCpus: 12, memoryGB: 32 },
    });
    const report = env.report();
    expect(report.entry('cpu.hardwareConcurrency')).toBeUndefined();
    expect(report.entry('performance.cores')).toBeUndefined();
    expect(env.plan.cdp.some((c) => c.method === 'Emulation.setHardwareConcurrencyOverride')).toBe(false);
    // The host's 12 processors stay usable: no affinity narrower than the host.
    const mask = env.plan.performance.resources?.windows?.affinityMask;
    if (mask !== undefined) expect(BigInt(mask)).toBe((1n << 12n) - 1n);
    expect(env.plan.performance.notes.join('\n')).toMatch(/no logical processor count/);
  });
});
