import { describe, expect, it } from 'vitest';
import {
  CLOSED_LOOP_MAX_ITERATIONS,
  categoryRate,
  categoryRates,
  cdpThrottlingRate,
  closedLoop,
  coefficientOfVariation,
  combinedRate,
  cpuQuota,
  DEFAULT_COMBINED_WEIGHTS,
  liteTaskDuration,
  median,
  needsRecalibration,
  rateAt,
  relativeError,
  runVerdict,
  secantStep,
  splitThrottle,
  withinTolerance,
} from '../src/index.js';

// plans/07 A4a worked example: target i5-8250u (dev-0142) vs grid-cpu-04 (Ryzen 9 7950X), Chrome 131.
const target = { dom: 9.8, js: 112, graphics: 410 };
const host = { dom: 31.2, js: 330, graphics: 1030 };

describe('category rates (plans/07 A2 step 4)', () => {
  it('rate = host score / target score', () => {
    expect(categoryRate(31.2, 9.8)).toBeCloseTo(3.1837, 4);
    const r = categoryRates(host, target);
    expect(r.dom.toFixed(2)).toBe('3.18');
    expect(r.js.toFixed(2)).toBe('2.95'); // A4a says 2.95; the A2 record says 2.94
    expect(r.graphics.toFixed(2)).toBe('2.51');
  });
  it('rejects non-positive scores', () => {
    expect(() => categoryRate(0, 1)).toThrow(RangeError);
    expect(() => categoryRate(1, -1)).toThrow(RangeError);
    expect(() => categoryRate(Number.NaN, 1)).toThrow(RangeError);
  });
});

describe('combined rate (plans/07 A2 step 6, ADR 0005 A6)', () => {
  it('uses equal weights by default', () => {
    expect(DEFAULT_COMBINED_WEIGHTS.dom).toBeCloseTo(1 / 3);
    expect(combinedRate({ dom: 2, js: 2, graphics: 2 })).toBeCloseTo(2);
    expect(combinedRate({ dom: 1, js: 8, graphics: 1 })).toBeCloseTo(2);
  });
  it('gives 2.86 for the plan record rates (the plan states 2.88: ADR 0005 A6 mismatch)', () => {
    const c = combinedRate({ dom: 3.18, js: 2.94, graphics: 2.51 });
    expect(c.toFixed(2)).toBe('2.86');
    expect(c.toFixed(2)).not.toBe('2.88');
  });
  it('the 0.45/0.20/0.35 split ADR 0005 A6 mentions reproduces 2.88', () => {
    expect(
      combinedRate({ dom: 3.18, js: 2.94, graphics: 2.51 }, { dom: 0.45, js: 0.2, graphics: 0.35 }).toFixed(2),
    ).toBe('2.88');
  });
  it('normalises weights and rejects bad ones', () => {
    const r = { dom: 3, js: 2, graphics: 1.5 };
    expect(combinedRate(r, { dom: 1, js: 1, graphics: 1 })).toBeCloseTo(combinedRate(r));
    expect(() => combinedRate(r, { dom: 0, js: 0, graphics: 0 })).toThrow(RangeError);
    expect(() => combinedRate(r, { dom: -1, js: 1, graphics: 1 })).toThrow(RangeError);
  });
});

describe('repetitions (plans/07 A2 step 3)', () => {
  it('median and CV', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow(RangeError);
    expect(coefficientOfVariation([10, 10, 10])).toBe(0);
    expect(coefficientOfVariation([9, 11])).toBeCloseTo(Math.SQRT2 / 10, 6);
  });
  it('accepts at CV <= 3% with at least 5 runs, repeats otherwise, marks noisy at 10', () => {
    expect(runVerdict([10, 10, 10, 10])).toBe('repeat');
    expect(runVerdict([10, 10.1, 9.9, 10, 10.05])).toBe('accept');
    expect(runVerdict([8, 12, 9, 11, 10])).toBe('repeat');
    expect(runVerdict([8, 12, 9, 11, 10, 8, 12, 9, 11, 10])).toBe('noisy-host');
  });
});

describe('tolerances (plans/07 A5, A2 step 5, recalibration triggers)', () => {
  it('relative error matches the A4a errors', () => {
    expect(relativeError(10.1, 9.8) * 100).toBeCloseTo(3.06, 2);
    expect(relativeError(115, 112) * 100).toBeCloseTo(2.68, 2);
    expect(relativeError(402, 410) * 100).toBeCloseTo(-1.95, 2);
  });
  it('±15% acceptance band, inclusive', () => {
    expect(withinTolerance(11.5, 10).within).toBe(true);
    expect(withinTolerance(8.5, 10).within).toBe(true);
    expect(withinTolerance(11.51, 10).within).toBe(false);
    expect(withinTolerance(7.1 * 1.03, 7.1)).toEqual({ errorPct: 3, within: true });
  });
  it('drift above 5% triggers recalibration', () => {
    expect(needsRecalibration(10.4, 10)).toBe(false);
    expect(needsRecalibration(10.6, 10)).toBe(true);
  });
});

describe('closed loop (plans/07 A2 step 5)', () => {
  it('secant step hits the target on a linear response', () => {
    // score = 40 - 10 * rate
    const next = secantStep(10, { rate: 2, score: 20 }, { rate: 1, score: 30 });
    expect(next).toBeCloseTo(3);
  });
  it('falls back to proportional correction with one point', () => {
    expect(secantStep(10, { rate: 2, score: 15 })).toBeCloseTo(3);
  });
  it('converges within ±5% in at most 4 iterations', () => {
    // A host 3.2x faster than the target, with a non-linear response to the rate.
    const measure = (rate: number) => 31.2 / rate ** 1.08;
    const r = closedLoop(9.8, 2.88, measure);
    expect(r.converged).toBe(true);
    expect(r.iterations).toBeLessThanOrEqual(CLOSED_LOOP_MAX_ITERATIONS);
    expect(withinTolerance(measure(r.rate), 9.8, 0.05).within).toBe(true);
  });
  it('reports non-convergence', () => {
    const r = closedLoop(10, 1, () => 100);
    expect(r.converged).toBe(false);
    expect(r.history).toHaveLength(4);
  });
});

describe('throttle factors (plans/04 section 11.5)', () => {
  it('CDP rate equals the rate, clamped at 1', () => {
    expect(cdpThrottlingRate(2.86)).toBe(2.86);
    expect(cdpThrottlingRate(0.5)).toBe(1);
    expect(() => cdpThrottlingRate(0)).toThrow(RangeError);
  });
  it('container quota: cores / rate', () => {
    const q = cpuQuota(2, 4, 32);
    expect(q.cpuMax).toBe('200000 100000');
    expect(q.systemdCpuQuotaPct).toBe(200);
    expect(q.windowsCpuRate).toBe(625); // 4 of 32 processors at half speed = 6.25% of the machine
    expect(cpuQuota(0.5, 4, 32).rate).toBe(1);
    expect(cpuQuota(1, 64, 32).windowsCpuRate).toBe(10000);
  });
  it('split keeps the product equal to the rate', () => {
    const s = splitThrottle(4, 0.5);
    expect(s.cdpRate).toBeCloseTo(2);
    expect(s.quotaRate).toBeCloseTo(2);
    expect(splitThrottle(3, 0)).toEqual({ cdpRate: 1, quotaRate: 3 });
    expect(splitThrottle(3, 1).cdpRate * splitThrottle(3, 1).quotaRate).toBeCloseTo(3);
    expect(() => splitThrottle(3, 1.5)).toThrow(RangeError);
  });
});

describe('lite clock (plans/07 A4, A4b)', () => {
  it('d_lite = d_host * rate', () => {
    expect(liteTaskDuration(12, 2.9)).toBeCloseTo(34.8);
    expect(() => liteTaskDuration(-1, 2)).toThrow(RangeError);
  });
  it('rate schedule is a step function of busy time', () => {
    const schedule = [
      { afterMs: 240000, rate: 1.6 },
      { afterMs: 60000, rate: 1.25 },
    ];
    expect(rateAt(2, schedule, 0)).toBe(2);
    expect(rateAt(2, schedule, 60000)).toBe(2.5);
    expect(rateAt(2, schedule, 300000)).toBeCloseTo(3.2);
  });
});
