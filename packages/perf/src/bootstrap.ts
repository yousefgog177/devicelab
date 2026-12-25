/**
 * Bootstrap confidence intervals for calibration rates (plans/07-performance.md A2 step 3: "the score is the median,
 * with a 95% confidence interval from bootstrap resampling"). Pure and deterministic: a seeded PRNG drives the
 * resampling, so the same runs and seed always give the same interval. No benchmark is run here.
 */
import {
  type CategoryWeights,
  CPU_CATEGORIES,
  type CpuCategory,
  combinedRate,
  DEFAULT_COMBINED_WEIGHTS,
  median,
} from './calibration.js';

/**
 * mulberry32: a 32-bit seeded PRNG returning floats in [0, 1). Not cryptographic; used only so that resampling is
 * reproducible in tests and calibration records.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Defaults: 2000 resamples, 95% interval, seed 1 (plans/07 A2 step 3 asks for a 95% interval). */
export const BOOTSTRAP_DEFAULTS = Object.freeze({ resamples: 2000, confidence: 0.95, seed: 1 });

export interface BootstrapOptions {
  /** PRNG seed (default 1). */
  seed?: number;
  /** Number of bootstrap resamples (default 2000). */
  resamples?: number;
  /** Two-sided confidence level in (0, 1) (default 0.95). */
  confidence?: number;
}

export interface ConfidenceInterval {
  /** The point estimate from the original sample (not the bootstrap mean). */
  estimate: number;
  lower: number;
  upper: number;
  confidence: number;
  resamples: number;
  seed: number;
}

function resolve(opts: BootstrapOptions = {}): Required<BootstrapOptions> {
  const resamples = opts.resamples ?? BOOTSTRAP_DEFAULTS.resamples;
  const confidence = opts.confidence ?? BOOTSTRAP_DEFAULTS.confidence;
  const seed = opts.seed ?? BOOTSTRAP_DEFAULTS.seed;
  if (!Number.isInteger(resamples) || resamples < 1) throw new RangeError(`resamples must be a positive integer`);
  if (!(confidence > 0 && confidence < 1)) throw new RangeError(`confidence must be in (0, 1), got ${confidence}`);
  if (!Number.isFinite(seed)) throw new RangeError(`seed must be a finite number`);
  return { resamples, confidence, seed };
}

function assertRuns(name: string, runs: readonly number[]): void {
  if (runs.length === 0) throw new RangeError(`${name}: no runs`);
  for (const v of runs) {
    if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${name}: runs must be positive finite numbers, got ${v}`);
  }
}

/** Quantile `p` in [0, 1] of an ascending-sorted sample, linear interpolation between order statistics. */
export function quantileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new RangeError('quantile of an empty sample');
  if (!(p >= 0 && p <= 1)) throw new RangeError(`p must be in [0, 1], got ${p}`);
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (h - lo) * (b - a);
}

/** One resample with replacement, the same size as `runs`. */
function resample(runs: readonly number[], rand: () => number): number[] {
  const out = new Array<number>(runs.length);
  for (let i = 0; i < runs.length; i++) out[i] = runs[Math.floor(rand() * runs.length)] as number;
  return out;
}

function percentileInterval(estimate: number, replicates: number[], o: Required<BootstrapOptions>): ConfidenceInterval {
  replicates.sort((a, b) => a - b);
  const alpha = (1 - o.confidence) / 2;
  return {
    estimate,
    lower: quantileSorted(replicates, alpha),
    upper: quantileSorted(replicates, 1 - alpha),
    confidence: o.confidence,
    resamples: o.resamples,
    seed: o.seed,
  };
}

/** Percentile-bootstrap interval of the median of one set of benchmark runs (warm-up already discarded). */
export function bootstrapMedian(runs: readonly number[], opts?: BootstrapOptions): ConfidenceInterval {
  assertRuns('runs', runs);
  const o = resolve(opts);
  const rand = mulberry32(o.seed);
  const reps: number[] = [];
  for (let i = 0; i < o.resamples; i++) reps.push(median(resample(runs, rand)));
  return percentileInterval(median(runs), reps, o);
}

/**
 * Percentile-bootstrap interval of one category rate, `median(host runs) / median(target runs)` (plans/07 A2 steps
 * 3 and 4). Host and target runs are resampled independently in each replicate.
 */
export function bootstrapCategoryRate(
  hostRuns: readonly number[],
  targetRuns: readonly number[],
  opts?: BootstrapOptions,
): ConfidenceInterval {
  assertRuns('hostRuns', hostRuns);
  assertRuns('targetRuns', targetRuns);
  const o = resolve(opts);
  const rand = mulberry32(o.seed);
  const reps: number[] = [];
  for (let i = 0; i < o.resamples; i++) {
    reps.push(median(resample(hostRuns, rand)) / median(resample(targetRuns, rand)));
  }
  return percentileInterval(median(hostRuns) / median(targetRuns), reps, o);
}

export type CategoryRuns = Readonly<Record<CpuCategory, readonly number[]>>;

export interface CalibrationIntervals {
  categories: Record<CpuCategory, ConfidenceInterval>;
  /** Weighted geometric mean of the category rates (plans/07 A2 step 6), bootstrapped jointly. */
  combined: ConfidenceInterval;
}

/**
 * Intervals for every category rate and the combined rate. Each replicate resamples the host and target runs of all
 * three categories, then computes the three rates and their combined rate from that same replicate, so the combined
 * interval reflects the joint uncertainty instead of combining the category bounds. Each category also has a
 * marginal interval from the same replicates.
 */
export function bootstrapCalibration(
  host: CategoryRuns,
  target: CategoryRuns,
  opts?: BootstrapOptions,
  weights: Readonly<CategoryWeights> = DEFAULT_COMBINED_WEIGHTS,
): CalibrationIntervals {
  for (const c of CPU_CATEGORIES) {
    assertRuns(`host.${c}`, host[c]);
    assertRuns(`target.${c}`, target[c]);
  }
  const o = resolve(opts);
  const rand = mulberry32(o.seed);
  const reps: Record<CpuCategory, number[]> = { dom: [], js: [], graphics: [] };
  const combinedReps: number[] = [];
  for (let i = 0; i < o.resamples; i++) {
    const rates = { dom: 0, js: 0, graphics: 0 };
    for (const c of CPU_CATEGORIES) {
      rates[c] = median(resample(host[c], rand)) / median(resample(target[c], rand));
      reps[c].push(rates[c]);
    }
    combinedReps.push(combinedRate(rates, weights));
  }
  const point = { dom: 0, js: 0, graphics: 0 };
  for (const c of CPU_CATEGORIES) point[c] = median(host[c]) / median(target[c]);
  const categories = {} as Record<CpuCategory, ConfidenceInterval>;
  for (const c of CPU_CATEGORIES) categories[c] = percentileInterval(point[c], reps[c], o);
  return { categories, combined: percentileInterval(combinedRate(point, weights), combinedReps, o) };
}
