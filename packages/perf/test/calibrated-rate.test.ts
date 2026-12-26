import { describe, expect, it } from 'vitest';
import {
  type CpuEvidence,
  type CpuEvidenceEntry,
  deriveCalibratedRate,
  normaliseCpuModel,
  parseCpuEvidence,
  QUIET_HOST_MAX_BUSY,
  SUITE_BENCHMARK,
  validateCpuEvidence,
  weakerPolicy,
} from '../src/calibrated-rate.js';
import { CPU_CATEGORIES, type CpuCategory } from '../src/calibration.js';
import type { CalibrationRecord } from '../src/calibration-record.js';
import { planResources } from '../src/resources.js';
import { HOST, syntheticPasses, syntheticRecord } from './calibration-fixtures.js';

const record = syntheticRecord({}, { noise: 0.01 });
const RATES: Record<CpuCategory, number> = { dom: 3.2, js: 2.9, graphics: 2.5 };

/** Target suite runs measured on the device: the host's medians divided by RATES, with a little spread. */
function suiteEntry(c: CpuCategory, over: Partial<CpuEvidenceEntry> = {}): CpuEvidenceEntry {
  const t = record.categories[c].median / RATES[c];
  return {
    category: c,
    benchmark: SUITE_BENCHMARK,
    basis: 'measured',
    source: 'device-farm:dev-0142 run 17',
    browser: 'edge-159',
    target: { score: t, runs: [t * 0.99, t, t * 1.01, t * 1.005, t * 0.995] },
    ...over,
  };
}
const measured = (over: Partial<CpuEvidenceEntry> = {}): CpuEvidence => ({
  schema: 'devicelab.cpu-evidence/1',
  cpu: 'intel-core-i5-8250u',
  entries: CPU_CATEGORIES.map((c) => suiteEntry(c, over)),
});

/** A verification record: the suite under CDP throttling at `rate`, every workload `rate` times slower. */
function shaped(rate: number, slowdown: Partial<Record<CpuCategory, number>> = {}): CalibrationRecord {
  const speed = Object.fromEntries(CPU_CATEGORIES.map((c) => [c, 1 / (slowdown[c] ?? rate)]));
  return syntheticRecord({ shapingRate: rate }, { noise: 0.01, speed });
}

describe('deriveCalibratedRate: no evidence', () => {
  it('is unsupported / no-evidence when the target CPU has no scores', () => {
    const r = deriveCalibratedRate(record, undefined);
    expect(r.status).toBe('unsupported');
    expect(r.status === 'unsupported' && r.reason.code).toBe('no-evidence');
    expect(r.skipped.map((s) => s.category)).toEqual(['dom', 'js', 'graphics']);
    const empty = deriveCalibratedRate(record, { schema: 'devicelab.cpu-evidence/1', cpu: 'x', entries: [] });
    expect(empty.status).toBe('unsupported');
  });

  it('does not use a public score without the host CPU on the same benchmark', () => {
    const ev: CpuEvidence = {
      schema: 'devicelab.cpu-evidence/1',
      cpu: 'intel-core-i7-1165g7',
      entries: [
        {
          category: 'dom',
          benchmark: 'speedometer3',
          basis: 'public',
          source: 'https://example.test/sp3',
          target: { score: 10 },
          host: { cpu: 'AMD Ryzen 9 7950X', score: 30 },
        },
      ],
    };
    const r = deriveCalibratedRate(record, ev);
    expect(r.status).toBe('unsupported');
    expect(r.skipped.find((s) => s.category === 'dom')?.detail).toMatch(/AMD Ryzen 9 7950X/);
  });

  it('rejects records measured under shaping', () => {
    const r = deriveCalibratedRate(shaped(2), measured());
    expect(r.status === 'unsupported' && r.reason.code).toBe('unknown-input');
  });
});

describe('deriveCalibratedRate: suite runs measured on the device', () => {
  it('derives each category rate host/target and the equal-weight geometric mean, with bootstrap intervals', () => {
    const r = deriveCalibratedRate(record, measured());
    if (r.status === 'unsupported') throw new Error('expected a rate');
    for (const c of CPU_CATEGORIES) {
      const cat = r.categories[c];
      expect(cat?.method).toBe('suite-measured');
      expect(cat?.rate).toBeCloseTo(RATES[c], 9);
      expect(cat?.intervalCovers).toBe('host+target');
      const [lo, hi] = cat?.interval ?? [0, 0];
      expect(lo).toBeLessThan(RATES[c]);
      expect(hi).toBeGreaterThan(RATES[c]);
      expect(hi / lo).toBeLessThan(1.1);
      expect(cat?.expectedShapedScore).toBeCloseTo(record.categories[c].median / RATES[c], 9);
    }
    const geo = Math.cbrt(RATES.dom * RATES.js * RATES.graphics);
    expect(r.rate).toBeCloseTo(geo, 9);
    expect(r.interval?.[0]).toBeLessThan(geo);
    expect(r.interval?.[1]).toBeGreaterThan(geo);
    expect(r.confidence).toBe(0.95);
    // No verification run yet: approximate, not close.
    expect(r.status).toBe('approximate');
    expect(r.reason).toMatchObject({ code: 'no-evidence' });
    expect(r.reason?.detail).toMatch(/closed-loop verification/);
  });

  it('is deterministic for a seed and narrows with less noise', () => {
    const a = deriveCalibratedRate(record, measured());
    expect(deriveCalibratedRate(record, measured())).toEqual(a);
    const noisy = syntheticRecord({ passes: syntheticPasses(9, { noise: 0.05 }) });
    const b = deriveCalibratedRate(noisy, measured());
    if (a.status === 'unsupported' || b.status === 'unsupported' || !a.interval || !b.interval) throw new Error('rate');
    expect(b.interval[1] - b.interval[0]).toBeGreaterThan(a.interval[1] - a.interval[0]);
  });

  it('is close with a verification run at the derived rate that lands within ±15%', () => {
    const first = deriveCalibratedRate(record, measured());
    if (first.status === 'unsupported') throw new Error('rate');
    // Under shaping at the combined rate each category slows by its own category rate (as a real CPU would).
    const verification = shaped(first.rate, RATES);
    const r = deriveCalibratedRate(record, measured(), { verification });
    expect(r.status).toBe('close');
    if (r.status === 'unsupported') throw new Error('rate');
    expect(r.reason).toBeUndefined();
    expect(r.verification?.within).toBe(true);
    for (const c of CPU_CATEGORIES) expect(Math.abs(r.verification?.categories[c]?.errorPct ?? 99)).toBeLessThan(15);
  });

  it('is approximate / readback-mismatch when the shaped scores miss the target by more than 15%', () => {
    const first = deriveCalibratedRate(record, measured());
    if (first.status === 'unsupported') throw new Error('rate');
    const verification = shaped(first.rate, { dom: RATES.dom * 1.4, js: RATES.js, graphics: RATES.graphics });
    const r = deriveCalibratedRate(record, measured(), { verification });
    expect(r.status).toBe('approximate');
    expect(r.status !== 'unsupported' && r.reason?.code).toBe('readback-mismatch');
    expect(r.status !== 'unsupported' && r.verification?.categories.dom?.within).toBe(false);
  });

  it('a verification at another rate does not count', () => {
    const r = deriveCalibratedRate(record, measured(), { verification: shaped(5, RATES) });
    expect(r.status).toBe('approximate');
  });

  it('is approximate / version-mismatch when the target runs or the profile use another browser', () => {
    const r = deriveCalibratedRate(record, measured({ browser: 'chrome-131' }));
    expect(r.status !== 'unsupported' && r.reason?.code).toBe('version-mismatch');
    const p = deriveCalibratedRate(record, measured(), { profileBrowser: { name: 'edge', major: 160 } });
    expect(p.status !== 'unsupported' && p.reason?.detail).toMatch(/edge-160/);
  });

  it('skips a category from another suite version and a category where the host is noisy', () => {
    const ev = measured();
    (ev.entries[0] as CpuEvidenceEntry).benchmark = 'devicelab-cpu-suite/0';
    const r = deriveCalibratedRate(record, ev);
    expect(r.skipped).toEqual([expect.objectContaining({ category: 'dom', code: 'version-mismatch' })]);
    if (r.status === 'unsupported') throw new Error('rate');
    expect(r.weights).toEqual({ dom: 0, js: 1 / 3, graphics: 1 / 3 });
    expect(r.rate).toBeCloseTo(Math.sqrt(RATES.js * RATES.graphics), 9);
    expect(r.reason?.detail).toMatch(/no rate for dom/);

    const noisy = syntheticRecord({ passes: syntheticPasses(11, { noise: 0.25 }) });
    const n = deriveCalibratedRate(noisy, measured());
    expect(n.status).toBe('unsupported');
    expect(n.status === 'unsupported' && n.reason.code).toBe('host-limited');
  });

  it('keeps a verified rate from close for a scale mismatch, a short policy, unstable checksums or a busy host', () => {
    const first = deriveCalibratedRate(record, measured());
    if (first.status === 'unsupported') throw new Error('rate');
    const verification = shaped(first.rate, RATES);
    const closeOk = deriveCalibratedRate(record, measured({ scale: 1 }), { verification });
    expect(closeOk.status).toBe('close');

    const scaled = deriveCalibratedRate(record, measured({ scale: 0.3 }), { verification });
    expect(scaled.status).toBe('approximate');
    expect(scaled.status !== 'unsupported' && scaled.reason).toMatchObject({ code: 'version-mismatch' });
    expect(scaled.status !== 'unsupported' && scaled.reason?.detail).toMatch(/scale 0\.3, the host record scale 1/);

    const noScale = deriveCalibratedRate(record, measured(), { verification });
    expect(noScale.status).toBe('close');
    expect(noScale.status !== 'unsupported' && noScale.notes.join(' ')).toMatch(/do not name their scale/);

    const short = syntheticRecord({ policy: { warmUpRuns: 1, minRuns: 5, maxRuns: 6, maxCv: 0.03 } });
    const s = deriveCalibratedRate(short, measured(), { verification });
    expect(s.status).toBe('approximate');
    expect(s.status !== 'unsupported' && s.reason?.detail).toMatch(/shortened repetition policy \(at most 6 runs/);
    expect(weakerPolicy(record.policy)).toEqual([]);
    expect(weakerPolicy({ warmUpRuns: 0, minRuns: 3, maxRuns: 4, maxCv: 0.05 })).toHaveLength(4);

    const passes = syntheticPasses(9, { noise: 0.01 });
    (passes[4]?.[5] as { checksum: number }).checksum += 1;
    const unstable = deriveCalibratedRate(syntheticRecord({ passes }), measured(), { verification });
    expect(unstable.status !== 'unsupported' && unstable.reason).toMatchObject({ code: 'unknown-input' });
    expect(unstable.status !== 'unsupported' && unstable.reason?.detail).toMatch(/different checksums/);

    const busy = syntheticRecord({ load: { busyBefore: QUIET_HOST_MAX_BUSY + 0.2, busyAfter: 0.1 } });
    const b = deriveCalibratedRate(busy, measured(), { verification });
    expect(b.status !== 'unsupported' && b.reason).toMatchObject({ code: 'host-limited' });
    expect(b.status !== 'unsupported' && b.reason?.detail).toMatch(/35% busy before the suite/);
  });

  it('rejects a non-positive scale in evidence', () => {
    const ev = measured({ scale: 0 });
    expect(validateCpuEvidence(ev).ok).toBe(false);
  });

  it('a point target score gives a host-only interval and says so', () => {
    const ev = measured();
    for (const e of ev.entries) delete e.target.runs;
    const r = deriveCalibratedRate(record, ev);
    if (r.status === 'unsupported') throw new Error('rate');
    expect(r.categories.js?.intervalCovers).toBe('host');
    expect(r.interval).not.toBeNull();
    expect(r.notes.join(' ')).toMatch(/target spread not published/);
  });
});

describe('deriveCalibratedRate: public benchmark data', () => {
  const pub = (c: CpuCategory, hostCpu: string, h: number, t: number, ci = false): CpuEvidenceEntry => ({
    category: c,
    benchmark: c === 'dom' ? 'speedometer3' : c === 'js' ? 'jetstream2' : 'motionmark1.3',
    basis: 'public',
    source: 'https://example.test/browserbench-results',
    target: ci ? { score: t, ci95: [t * 0.95, t * 1.05] } : { score: t },
    host: ci ? { cpu: hostCpu, score: h, ci95: [h * 0.97, h * 1.03] } : { cpu: hostCpu, score: h },
  });

  it('uses the public host/target ratio when the source lists this host CPU model, and is approximate', () => {
    const ev: CpuEvidence = {
      schema: 'devicelab.cpu-evidence/1',
      cpu: 'intel-core-i7-1165g7',
      entries: [
        pub('dom', 'Intel Core i9-12900KF', 40, 16, true),
        pub('js', 'Intel(R) Core(TM) i9-12900KF CPU', 400, 160, true),
        pub('graphics', 'intel core i9-12900kf', 3000, 1000, true),
      ],
    };
    const r = deriveCalibratedRate(record, ev);
    if (r.status === 'unsupported') throw new Error('rate');
    expect(r.status).toBe('approximate');
    expect(r.categories.dom).toMatchObject({ method: 'public-ratio', rate: 2.5, intervalCovers: 'host+target' });
    expect(r.categories.graphics?.rate).toBe(3);
    expect(r.categories.js?.expectedShapedScore).toBeCloseTo(record.categories.js.median / 2.5, 9);
    expect(r.rate).toBeCloseTo(Math.cbrt(2.5 * 2.5 * 3), 9);
    const [lo, hi] = r.interval ?? [0, 0];
    expect(lo).toBeLessThan(r.rate);
    expect(hi).toBeGreaterThan(r.rate);
    expect(r.reason?.code).toBe('no-evidence');
    expect(r.reason?.detail).toMatch(/public benchmark data/);
  });

  it('gives no interval when neither public score has a spread', () => {
    const ev: CpuEvidence = {
      schema: 'devicelab.cpu-evidence/1',
      cpu: 'x',
      entries: [pub('js', HOST.cpu, 300, 100)],
    };
    const r = deriveCalibratedRate(record, ev);
    if (r.status === 'unsupported') throw new Error('rate');
    expect(r.rate).toBeCloseTo(3, 12);
    expect(r.interval).toBeNull();
    expect(r.categories.js?.interval).toBeNull();
  });
});

describe('evidence schema', () => {
  it('accepts valid evidence and rejects public entries without a host score', () => {
    expect(parseCpuEvidence(measured())).toBeTruthy();
    const bad = {
      schema: 'devicelab.cpu-evidence/1',
      cpu: 'x',
      entries: [{ category: 'js', benchmark: 'jetstream2', basis: 'public', source: 's', target: { score: 1 } }],
    };
    expect(validateCpuEvidence(bad).errors[0]).toMatch(/host: required/);
    expect(validateCpuEvidence({ ...measured(), extra: 1 }).ok).toBe(false);
    expect(() => parseCpuEvidence({})).toThrow(TypeError);
  });

  it('normalises CPU model strings', () => {
    expect(normaliseCpuModel('12th Gen Intel(R) Core(TM) i9-12900KF')).toBe('intel core i9 12900kf');
    expect(normaliseCpuModel('Intel(R) Core(TM) i7-1165G7 @ 2.80GHz')).toBe(normaliseCpuModel('Intel Core i7-1165G7'));
    expect(normaliseCpuModel('AMD Ryzen 9 7950X 16-Core Processor')).toBe('amd ryzen 9 7950x');
  });
});

describe('planResources with a calibration (opt-in)', () => {
  const host = { os: 'windows' as const, logicalProcessors: 24, memoryGB: 32 };
  const ids = { sessionId: 's1' };
  const entryOf = (cal: ReturnType<typeof deriveCalibratedRate>) =>
    planResources(
      { logicalProcessors: 8, cpu: { mode: 'calibrated', calibration: cal, calibrationRecord: 'cal.json' } },
      host,
      ids,
    );

  it('applies the derived rate with its interval and status', () => {
    const cal = deriveCalibratedRate(record, measured());
    const plan = entryOf(cal);
    const e = plan.entries.find((x) => x.field === 'performance.cpuThrottle');
    if (cal.status === 'unsupported') throw new Error('rate');
    expect(e).toMatchObject({ expected: 'approximate', applied: cal.rate, requested: 'calibrated', mechanism: 'host' });
    expect(e?.reason?.code).toBe('no-evidence');
    expect(e?.note).toMatch(/95% CI \[\d\.\d{3}, \d\.\d{3}\]/);
    expect(e?.note).toMatch(/record cal\.json/);
    expect(plan.cdp.setCPUThrottlingRate?.rate).toBe(cal.rate);
    expect(plan.windows?.cpuRateControl?.cpuRate).toBeGreaterThan(0);
  });

  it('is close only for a verified calibration', () => {
    const first = deriveCalibratedRate(record, measured());
    if (first.status === 'unsupported') throw new Error('rate');
    const cal = deriveCalibratedRate(record, measured(), { verification: shaped(first.rate, RATES) });
    const e = entryOf(cal).entries.find((x) => x.field === 'performance.cpuThrottle');
    expect(e?.expected).toBe('close');
    expect(e?.reason).toBeUndefined();
  });

  it('stays unsupported / no-evidence without target data, and host-limited for a slower host', () => {
    const none = entryOf(deriveCalibratedRate(record, undefined)).entries.find(
      (x) => x.field === 'performance.cpuThrottle',
    );
    expect(none).toMatchObject({ expected: 'unsupported', mechanism: 'none', reason: { code: 'no-evidence' } });
    const slow = deriveCalibratedRate(record, {
      schema: 'devicelab.cpu-evidence/1',
      cpu: 'fast',
      entries: CPU_CATEGORIES.map((c) => suiteEntry(c, { target: { score: record.categories[c].median * 2 } })),
    });
    const e = entryOf(slow).entries.find((x) => x.field === 'performance.cpuThrottle');
    expect(e).toMatchObject({ expected: 'unsupported', applied: 1, reason: { code: 'host-limited' } });
  });
});
