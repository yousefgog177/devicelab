import { describe, expect, it } from 'vitest';
import {
  bootstrapCalibration,
  bootstrapCategoryRate,
  bootstrapMedian,
  combinedRate,
  median,
  mulberry32,
  quantileSorted,
} from '../src/index.js';

describe('mulberry32', () => {
  it('is deterministic for a seed and stays in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(Array.from({ length: 1000 }, () => b())).toEqual(xs);
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it('gives different streams for different seeds', () => {
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });

  it('matches the reference mulberry32 output for seed 0', () => {
    // Reference values of the public-domain mulberry32 (first outputs for seed 0).
    const r = mulberry32(0);
    expect(r()).toBeCloseTo(0.26642920868471265, 15);
    expect(r()).toBeCloseTo(0.0003297457005828619, 15);
  });
});

describe('quantileSorted', () => {
  it('interpolates between order statistics', () => {
    expect(quantileSorted([1, 2, 3, 4], 0)).toBe(1);
    expect(quantileSorted([1, 2, 3, 4], 1)).toBe(4);
    expect(quantileSorted([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(() => quantileSorted([], 0.5)).toThrow(RangeError);
  });
});

const hostDom = [32.1, 31.8, 32.4, 31.9, 32.0, 32.3];
const targetDom = [10.0, 10.2, 9.9, 10.1, 10.05];

describe('bootstrapMedian', () => {
  it('brackets the median and is reproducible with a fixed seed', () => {
    const a = bootstrapMedian(hostDom, { seed: 7 });
    const b = bootstrapMedian(hostDom, { seed: 7 });
    expect(a).toEqual(b);
    expect(a.estimate).toBe(median(hostDom));
    expect(a.lower).toBeLessThanOrEqual(a.estimate);
    expect(a.upper).toBeGreaterThanOrEqual(a.estimate);
    expect(a.lower).toBeGreaterThanOrEqual(Math.min(...hostDom));
    expect(a.upper).toBeLessThanOrEqual(Math.max(...hostDom));
    expect(a).toMatchObject({ confidence: 0.95, resamples: 2000, seed: 7 });
  });

  it('collapses to a point for identical runs', () => {
    const ci = bootstrapMedian([5, 5, 5, 5, 5], { seed: 3, resamples: 200 });
    expect(ci).toMatchObject({ estimate: 5, lower: 5, upper: 5 });
  });

  it('narrows as the confidence level drops', () => {
    const wide = bootstrapMedian(hostDom, { seed: 11, confidence: 0.95 });
    const narrow = bootstrapMedian(hostDom, { seed: 11, confidence: 0.5 });
    expect(narrow.upper - narrow.lower).toBeLessThanOrEqual(wide.upper - wide.lower);
  });

  it('rejects bad input', () => {
    expect(() => bootstrapMedian([])).toThrow(RangeError);
    expect(() => bootstrapMedian([1, -2, 3])).toThrow(RangeError);
    expect(() => bootstrapMedian([1, 2, 3], { confidence: 1 })).toThrow(RangeError);
    expect(() => bootstrapMedian([1, 2, 3], { resamples: 0 })).toThrow(RangeError);
  });
});

describe('bootstrapCategoryRate', () => {
  it('estimates median(host) / median(target) with a bracketing interval', () => {
    const ci = bootstrapCategoryRate(hostDom, targetDom, { seed: 123 });
    expect(ci.estimate).toBeCloseTo(median(hostDom) / median(targetDom), 12);
    expect(ci.lower).toBeLessThanOrEqual(ci.estimate);
    expect(ci.upper).toBeGreaterThanOrEqual(ci.estimate);
    expect(ci.lower).toBeGreaterThan(3.0);
    expect(ci.upper).toBeLessThan(3.4);
    expect(bootstrapCategoryRate(hostDom, targetDom, { seed: 123 })).toEqual(ci);
    expect(bootstrapCategoryRate(hostDom, targetDom, { seed: 124 })).not.toEqual(ci);
  });
});

describe('bootstrapCalibration', () => {
  const host = {
    dom: hostDom,
    js: [330, 328, 333, 331, 329],
    graphics: [1205, 1190, 1220, 1198, 1210],
  };
  const target = {
    dom: targetDom,
    js: [112, 111, 113, 112.5, 111.5],
    graphics: [480, 476, 485, 479, 482],
  };

  it('gives category and combined intervals, deterministic for a seed', () => {
    const r = bootstrapCalibration(host, target, { seed: 2026 });
    expect(bootstrapCalibration(host, target, { seed: 2026 })).toEqual(r);
    for (const c of ['dom', 'js', 'graphics'] as const) {
      const ci = r.categories[c];
      expect(ci.estimate).toBeCloseTo(median(host[c]) / median(target[c]), 12);
      expect(ci.lower).toBeLessThanOrEqual(ci.estimate);
      expect(ci.upper).toBeGreaterThanOrEqual(ci.estimate);
    }
    const point = {
      dom: r.categories.dom.estimate,
      js: r.categories.js.estimate,
      graphics: r.categories.graphics.estimate,
    };
    expect(r.combined.estimate).toBeCloseTo(combinedRate(point), 12);
    expect(r.combined.lower).toBeLessThanOrEqual(r.combined.estimate);
    expect(r.combined.upper).toBeGreaterThanOrEqual(r.combined.estimate);
    // The joint combined interval lies inside the span of the category bounds.
    const lows = Object.values(r.categories).map((c) => c.lower);
    const highs = Object.values(r.categories).map((c) => c.upper);
    expect(r.combined.lower).toBeGreaterThanOrEqual(Math.min(...lows));
    expect(r.combined.upper).toBeLessThanOrEqual(Math.max(...highs));
  });

  it('honours combined weights', () => {
    const domOnly = bootstrapCalibration(host, target, { seed: 5, resamples: 500 }, { dom: 1, js: 0, graphics: 0 });
    expect(domOnly.combined.estimate).toBeCloseTo(domOnly.categories.dom.estimate, 12);
    expect(domOnly.combined.lower).toBeCloseTo(domOnly.categories.dom.lower, 12);
    expect(domOnly.combined.upper).toBeCloseTo(domOnly.categories.dom.upper, 12);
  });

  it('rejects a category with no runs', () => {
    expect(() => bootstrapCalibration({ ...host, js: [] }, target)).toThrow(RangeError);
  });
});
