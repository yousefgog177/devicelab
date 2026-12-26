/**
 * `launch({ perf: { apply: true } })`: the Windows job part of the perf plan applied to the browser's main process, on
 * the fake browser with an injected job helper (no PowerShell, no real process). The real executor is tested in
 * @devicelab/perf (test/windows-job.test.ts) and, with Edge, in test/e2e-real-browsers.test.ts.
 */
import path from 'node:path';
import type { HelperOutput, JobHelper } from '@devicelab/perf';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FullLaunchOptions, launch } from '../src/index.js';
import { FakeLauncher } from './fake-browser.js';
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
) {
  return (): JobHelper => ({
    request: async (line) => {
      sent.push(line);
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

  it('on a non-Windows planning host the entries say not applied, and no helper starts', async () => {
    const sent: string[] = [];
    const env = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher({ product: 'Edg/159.0.4402.72' }), {
        host: { ...host, os: 'linux' },
        perf: { apply: true },
        hooks: { windowsJob: { platform: 'linux', helper: fakeHelper(sent) } },
      }),
    );
    try {
      expect(sent).toEqual([]);
      expect(env.report().entry('memory.enforceGB')).toMatchObject({
        status: 'unsupported',
        mechanismDetail: 'cgroup:memory.max',
        reason: { code: 'not-applied', detail: expect.stringContaining('cgroup scope plan is data') },
      });
    } finally {
      await env.close();
    }
  });
});
