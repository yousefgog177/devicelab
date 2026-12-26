import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCalibrationRecord,
  type CalibrationRecord,
  type CalibrationRunOptions,
  CdpError,
  CPU_CATEGORIES,
  CPU_SUITE_WORKLOADS,
  type CpuCategory,
  type CpuEvidence,
  DEFAULT_CALIBRATION_SCALE,
  mulberry32,
  SUITE_BENCHMARK,
  validateCalibrationRecord,
  WINDOWS_EDGE_PATH,
  type WorkloadSample,
} from '@devicelab/perf';
import { describe, expect, it } from 'vitest';
import { repoRoot, run, tempDir } from './helpers.js';

const I7_PROFILE = 'win11-26100-edge-core-i7-1165g7-1080p';
const HOST_FLAGS = ['--host-cores', '24', '--host-memory-gb', '32'];

/** Synthetic suite passes: workload i takes `(20 + 3i) / speed[category]` ms with seeded relative noise. */
function passes(count: number, noise = 0.01, speed: Partial<Record<CpuCategory, number>> = {}, scale = 1) {
  const rand = mulberry32(7);
  const out: WorkloadSample[][] = [];
  for (let p = 0; p < count; p++) {
    out.push(
      CPU_SUITE_WORKLOADS.map((w, i) => ({
        id: w.id,
        units: Math.max(1, Math.round(scale * w.unitsPerScale)),
        ms: (((20 + i * 3) * scale) / (speed[w.category] ?? 1)) * (1 + noise * (2 * rand() - 1)),
        checksum: 1000 + i,
      })),
    );
  }
  return out;
}

function fakeRecord(
  opts: { noise?: number; shapingRate?: number; speed?: Partial<Record<CpuCategory, number>>; busy?: number } = {},
  run?: CalibrationRunOptions,
): CalibrationRecord {
  // A fake run without a scale uses the runner's default, as runCalibration does.
  const scale = run ? (run.scale ?? DEFAULT_CALIBRATION_SCALE) : 1;
  return buildCalibrationRecord({
    host: {
      cpu: '12th Gen Intel(R) Core(TM) i9-12900KF',
      logicalProcessors: 24,
      arch: 'x64',
      os: 'windows-10.0.26300',
      memoryGB: 32,
    },
    browser: { name: 'edge', version: '159.0.4402.78', product: 'Edg/159.0.4402.78', headless: true },
    scale,
    passes: passes(run?.policy?.maxRuns ? Math.min(9, run.policy.maxRuns + 1) : 9, opts.noise, opts.speed, scale),
    ...(run?.policy ? { policy: { warmUpRuns: 1, minRuns: 5, maxRuns: 10, maxCv: 0.03, ...run.policy } } : {}),
    ...((opts.shapingRate ?? run?.throttleRate) !== undefined
      ? { shapingRate: (opts.shapingRate ?? run?.throttleRate) as number }
      : {}),
    load: { busyBefore: opts.busy ?? 0.04, busyAfter: 0.05 },
    durationMs: 8123,
    createdAt: '2026-12-26T10:00:00Z',
    bootstrap: { resamples: 400 },
  });
}

/** A fake runner that records the options it was given. */
function fakeRunner(opts: Parameters<typeof fakeRecord>[0] = {}) {
  const calls: CalibrationRunOptions[] = [];
  return {
    calls,
    calibrate: async (o: CalibrationRunOptions) => {
      calls.push(o);
      o.onProgress?.('warm-up pass 1: 400 ms');
      return fakeRecord(opts, o);
    },
  };
}

const BROWSER = process.execPath; // any existing file: the fake runner never starts it

describe('perf calibrate (fake runner)', () => {
  it('runs the suite with the given browser, writes a valid LF record to --out and prints medians and interval widths', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const fake = fakeRunner();
      const out = path.join(dir, 'host.json');
      const r = await run(['perf', 'calibrate', '--browser', BROWSER, '--out', out], { deps: fake });
      expect(r.code).toBe(0);
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]).toMatchObject({ executablePath: BROWSER });
      expect(fake.calls[0]?.scale).toBeUndefined();
      expect(fake.calls[0]?.signal).toBeInstanceOf(AbortSignal);
      expect(r.stderr).toContain('warm-up pass 1');
      const text = await readFile(out, 'utf8');
      expect(text).not.toContain('\r');
      expect(text.endsWith('}\n')).toBe(true);
      expect(validateCalibrationRecord(JSON.parse(text))).toEqual({ ok: true, errors: [] });
      expect(r.stdout).toContain(`CPU calibration record written to ${out}`);
      expect(r.stdout).toMatch(/category\s+median\s+95% CI\s+CI width\s+CV\s+runs\s+verdict/);
      for (const c of CPU_CATEGORIES)
        expect(r.stdout).toMatch(new RegExp(`${c}\\s+[\\d.]+\\s+\\[[\\d.]+, [\\d.]+\\]\\s+[\\d.]+%`));
      expect(r.stdout).toContain('combined');
      expect(r.stdout).toContain('1 warm-up + 8 measured');
      expect(r.stdout).not.toContain('warning:');

      const q = await run(['perf', 'calibrate', '--browser', BROWSER, '--out', out, '--quiet'], { deps: fake });
      expect(q.stderr).toBe('');
    } finally {
      await cleanup();
    }
  });

  it('--quick uses scale 0.3 and at most 6 runs, warns that the record is approximate, and writes the default path', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const fake = fakeRunner();
      const r = await run(['perf', 'calibrate', '--browser', BROWSER, '--quick', '--json'], { deps: fake, cwd: dir });
      expect(r.code).toBe(0);
      expect(fake.calls[0]).toMatchObject({ scale: 0.3, policy: { minRuns: 5, maxRuns: 6 } });
      const j = r.json() as { file: string; warnings: string[]; record: CalibrationRecord };
      expect(j.file).toBe(path.join(dir, 'calibration', 'full', 'edge-159', 'cpu-suite-v1-scale0.3-short.json'));
      expect(existsSync(j.file)).toBe(true);
      expect(j.record.suite.scale).toBe(0.3);
      expect(j.warnings.join(' ')).toMatch(/shortened repetition policy \(at most 6 runs\)/);
    } finally {
      await cleanup();
    }
  });

  it('--throttle-rate makes a CDP-shaped verification record', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const fake = fakeRunner();
      const r = await run(['perf', 'calibrate', '--browser', BROWSER, '--throttle-rate', '2.5', '--json'], {
        deps: fake,
        cwd: dir,
      });
      expect(r.code).toBe(0);
      expect(fake.calls[0]?.throttleRate).toBe(2.5);
      const j = r.json() as { file: string; record: CalibrationRecord };
      expect(j.record.shaping).toEqual({ mechanism: 'cdp:Emulation.setCPUThrottlingRate', rate: 2.5 });
      expect(path.basename(j.file)).toBe('cpu-suite-v1-cdp2.5.json');
    } finally {
      await cleanup();
    }
  });

  it('warns about noisy categories and a busy host', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const r = await run(['perf', 'calibrate', '--browser', BROWSER, '--out', path.join(dir, 'n.json')], {
        deps: fakeRunner({ noise: 0.3, busy: 0.6 }),
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toMatch(/noisy-host/);
      expect(r.stdout).toMatch(/warning: (dom|js|graphics): CV [\d.]+% stayed above 3\.0%/);
      expect(r.stdout).toContain('warning: host was 60% busy before the suite');
    } finally {
      await cleanup();
    }
  });

  it('usage errors: missing browser file, empty --browser, a rate below 1, extra arguments', async () => {
    const deps = fakeRunner();
    const missing = await run(['perf', 'calibrate', '--browser', path.join(repoRoot, 'no-such-browser.exe')], { deps });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('--browser: no such file');
    expect((await run(['perf', 'calibrate', '--browser', ''], { deps })).code).toBe(2);
    const slow = await run(['perf', 'calibrate', '--browser', BROWSER, '--throttle-rate', '0.5'], { deps });
    expect(slow.code).toBe(2);
    expect(slow.stderr).toContain('--throttle-rate must be a number >= 1');
    expect((await run(['perf', 'calibrate', 'extra', '--browser', BROWSER], { deps })).code).toBe(2);
    expect(deps.calls).toHaveLength(0);
  });

  it('a browser failure is an environment error (3); an invalid record from the runner is a failure (1)', async () => {
    const failing = await run(['perf', 'calibrate', '--browser', BROWSER], {
      deps: {
        calibrate: async () => {
          throw new CdpError('browser did not open its DevTools port within 30000 ms');
        },
      },
    });
    expect(failing.code).toBe(3);
    expect(failing.stderr).toContain('EB_BROWSER_LAUNCH');
    expect(failing.stderr).toContain('DevTools port');
    const bad = await run(['perf', 'calibrate', '--browser', BROWSER], {
      deps: { calibrate: async () => ({ ...fakeRecord(), host: { cpu: 'x', hostname: 'box' } }) as never },
    });
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('/host/hostname: not allowed');
  });
});

// ---------------------------------------------------------------------------------------------------------------

interface PlanJson {
  cpuThrottle: { rate: number; cdpShare: number; quotaRate: number; cdpRate: number } | null;
  calibration: {
    record: string;
    evidence: string | null;
    applied: boolean;
    derived: { status: string; rate?: number; reason?: { code: string; detail?: string }; skipped: unknown[] };
  } | null;
  plans: {
    windows: {
      entries: { field: string; expected: string; applied?: number; reason?: { code: string; detail?: string } }[];
    };
  };
  notes: string[];
}

const RATES: Record<CpuCategory, number> = { dom: 3.2, js: 2.9, graphics: 2.5 };

function evidenceFor(record: CalibrationRecord, cpu = 'intel-core-i7-1165g7'): CpuEvidence {
  return {
    schema: 'devicelab.cpu-evidence/1',
    cpu,
    entries: CPU_CATEGORIES.map((c) => {
      const t = record.categories[c].median / RATES[c];
      return {
        category: c,
        benchmark: SUITE_BENCHMARK,
        basis: 'measured' as const,
        source: 'test fixture: synthetic target runs',
        browser: 'edge-159',
        scale: record.suite.scale,
        target: { score: t, runs: [t * 0.99, t, t * 1.01, t * 1.005, t * 0.995] },
      };
    }),
  };
}

describe('perf plan --calibration', () => {
  it('without target scores the calibrated CPU throttle stays unsupported / no-evidence', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const rec = path.join(dir, 'host.json');
      await writeFile(rec, JSON.stringify(fakeRecord()));
      const r = await run(['perf', 'plan', I7_PROFILE, ...HOST_FLAGS, '--calibration', rec, '--json']);
      expect(r.stderr).toBe('');
      expect(r.code).toBe(0);
      const j = r.json() as PlanJson;
      expect(j.calibration?.derived.status).toBe('unsupported');
      expect(j.calibration?.derived.reason).toMatchObject({ code: 'no-evidence' });
      expect(j.calibration?.derived.reason?.detail).toContain('intel-core-i7-1165g7');
      expect(j.cpuThrottle).toBeNull();
      const e = j.plans.windows.entries.find((x) => x.field === 'performance.cpuThrottle');
      expect(e).toMatchObject({ expected: 'unsupported', reason: { code: 'no-evidence' } });
      // The resolved profile asks for performance.cpuThrottle "calibrated", so the record is applied with no note.
      expect(j.calibration?.applied).toBe(true);
      expect(j.notes.join(' ')).not.toMatch(/cpuThrottle/);

      const human = await run(['perf', 'plan', I7_PROFILE, ...HOST_FLAGS, '--calibration', rec]);
      expect(human.code).toBe(0);
      expect(human.stdout).toContain(`cpu calibration: record ${rec}`);
      expect(human.stdout).toContain('status unsupported (no-evidence');
      expect(human.stdout).toContain('cpu throttle: calibrated, unsupported (no-evidence)');
    } finally {
      await cleanup();
    }
  });

  it('with target suite scores derives the rate and splits it; a verification run at that rate makes it close', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const record = fakeRecord();
      const rec = path.join(dir, 'host.json');
      const ev = path.join(dir, 'i7.json');
      await writeFile(rec, JSON.stringify(record));
      await writeFile(ev, JSON.stringify(evidenceFor(record)));
      const r = await run([
        'perf',
        'plan',
        I7_PROFILE,
        ...HOST_FLAGS,
        '--calibration',
        rec,
        '--evidence',
        ev,
        '--json',
      ]);
      expect(r.code).toBe(0);
      const j = r.json() as PlanJson;
      const geo = Math.cbrt(RATES.dom * RATES.js * RATES.graphics);
      expect(j.calibration?.derived.status).toBe('approximate');
      expect(j.calibration?.derived.rate).toBeCloseTo(geo, 6);
      expect(j.calibration?.derived.reason?.detail).toMatch(/closed-loop verification/);
      expect(j.cpuThrottle?.rate).toBeCloseTo(geo, 6);
      expect((j.cpuThrottle?.quotaRate ?? 0) * (j.cpuThrottle?.cdpRate ?? 0)).toBeCloseTo(geo, 6);
      const e = j.plans.windows.entries.find((x) => x.field === 'performance.cpuThrottle');
      expect(e?.applied).toBeCloseTo(geo, 6);

      const shaped = fakeRecord({
        shapingRate: j.calibration?.derived.rate as number,
        speed: { dom: 1 / RATES.dom, js: 1 / RATES.js, graphics: 1 / RATES.graphics },
      });
      const ver = path.join(dir, 'shaped.json');
      await writeFile(ver, JSON.stringify(shaped));
      const v = await run([
        'perf',
        'plan',
        I7_PROFILE,
        ...HOST_FLAGS,
        '--calibration',
        rec,
        '--evidence',
        ev,
        '--verification',
        ver,
        '--json',
      ]);
      expect(v.code).toBe(0);
      expect((v.json() as PlanJson).calibration?.derived.status).toBe('close');

      const human = await run(['perf', 'plan', I7_PROFILE, ...HOST_FLAGS, '--calibration', rec, '--evidence', ev]);
      expect(human.stdout).toMatch(/status approximate: rate \d\.\d{3}, 95% CI \[\d\.\d{3}, \d\.\d{3}\]/);
      expect(human.stdout).toMatch(/dom: rate 3\.200 \[[\d.]+, [\d.]+\] from devicelab-cpu-suite\/1 \(suite-measured/);
      expect(human.stdout).toMatch(/cpu throttle: rate calibrated \d\.\d{3} = quota x/);
    } finally {
      await cleanup();
    }
  });

  it('a profile with a fixed cpuThrottle keeps it; the calibration is shown, not applied', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const rec = path.join(dir, 'host.json');
      const prof = path.join(dir, 'fixed.json');
      await writeFile(rec, JSON.stringify(fakeRecord()));
      await writeFile(prof, JSON.stringify({ id: 'tmp-fixed', extends: I7_PROFILE, performance: { cpuThrottle: 4 } }));
      const r = await run(['perf', 'plan', prof, ...HOST_FLAGS, '--calibration', rec, '--json']);
      expect(r.code).toBe(0);
      const j = r.json() as PlanJson;
      expect(j.cpuThrottle?.rate).toBe(4);
      expect(j.calibration?.applied).toBe(false);
      expect(j.notes.join(' ')).toContain(
        'profile fixes performance.cpuThrottle at 4: the calibration is shown, not applied',
      );
    } finally {
      await cleanup();
    }
  });

  it('rejects evidence for another CPU, evidence without a record, and an invalid record', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const record = fakeRecord();
      const rec = path.join(dir, 'host.json');
      const ev = path.join(dir, 'other.json');
      await writeFile(rec, JSON.stringify(record));
      await writeFile(ev, JSON.stringify(evidenceFor(record, 'intel-core-i5-8250u')));
      const other = await run(['perf', 'plan', I7_PROFILE, '--calibration', rec, '--evidence', ev]);
      expect(other.code).toBe(2);
      expect(other.stderr).toContain(
        "--evidence is for CPU intel-core-i5-8250u, the profile's CPU part is intel-core-i7-1165g7",
      );
      const alone = await run(['perf', 'plan', I7_PROFILE, '--evidence', ev]);
      expect(alone.code).toBe(2);
      expect(alone.stderr).toContain('--evidence and --verification go with --calibration');
      const bad = path.join(dir, 'bad.json');
      await writeFile(bad, JSON.stringify({ ...record, measuredPasses: 'many' }));
      const invalid = await run(['perf', 'plan', I7_PROFILE, '--calibration', bad]);
      expect(invalid.code).toBe(1);
      expect(invalid.stderr).toContain('invalid calibration record');
      expect((await run(['perf', 'plan', I7_PROFILE, '--calibration', path.join(dir, 'none.json')])).code).toBe(2);
    } finally {
      await cleanup();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------

// Opt-in: runs the full CPU suite in the installed Microsoft Edge (headless, temporary user-data-dir).
const EDGE = process.env.DEVICELAB_CALIBRATE_BROWSER ?? WINDOWS_EDGE_PATH;
const leftovers = async () => (await readdir(os.tmpdir())).filter((d) => d.startsWith('devicelab-calibrate-'));

describe.skipIf(process.env.DEVICELAB_E2E !== '1' || !existsSync(EDGE))(
  'perf calibrate in Edge (DEVICELAB_E2E=1)',
  () => {
    it('calibrates this host with the plan policy, writes a record without machine identifiers, and plans with it', async () => {
      const { dir, cleanup } = await tempDir();
      const before = new Set(await leftovers());
      try {
        const out = path.join(dir, 'host.json');
        const r = await run(['perf', 'calibrate', '--browser', EDGE, '--out', out]);
        expect(r.code).toBe(0);
        const text = await readFile(out, 'utf8');
        const record = JSON.parse(text) as CalibrationRecord;
        expect(validateCalibrationRecord(record)).toEqual({ ok: true, errors: [] });
        expect(record.suite.scale).toBe(DEFAULT_CALIBRATION_SCALE);
        expect(record.measuredPasses).toBeGreaterThanOrEqual(5);
        const lower = text.toLowerCase();
        expect(lower).not.toContain(os.hostname().toLowerCase());
        const user = os.userInfo().username.toLowerCase();
        if (user.length >= 4) expect(lower).not.toContain(user);
        expect(lower).not.toMatch(/[\\/]users[\\/]/);
        for (const w of Object.values(record.workloads)) expect(w.deterministic).toBe(true);
        expect((await leftovers()).filter((d) => !before.has(d))).toEqual([]);

        const plan = await run(['perf', 'plan', I7_PROFILE, '--calibration', out, '--json']);
        expect(plan.code).toBe(0);
        expect((plan.json() as PlanJson).calibration?.derived).toMatchObject({
          status: 'unsupported',
          reason: { code: 'no-evidence' },
        });
        console.log(r.stdout);
      } finally {
        await cleanup();
      }
    }, 900_000);
  },
);
