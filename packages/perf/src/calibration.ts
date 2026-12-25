/**
 * CPU calibration math (plans/07-performance.md Part A). Pure functions: no benchmark is run here; callers pass the
 * scores the device farm and the host measured.
 *
 * Section references are to plans/07-performance.md unless noted.
 */

/** Benchmark categories and the benchmark that sets each (plans/07 A2, "Benchmarks and categories"). */
export const CPU_CATEGORIES = ['dom', 'js', 'graphics'] as const;
export type CpuCategory = (typeof CPU_CATEGORIES)[number];

export const CATEGORY_BENCHMARK: Readonly<Record<CpuCategory, string>> = Object.freeze({
  dom: 'speedometer3',
  js: 'jetstream',
  graphics: 'motionmark',
});

export type CategoryRates = Record<CpuCategory, number>;
export type CategoryWeights = Record<CpuCategory, number>;

/**
 * Default weights of the combined rate: equal thirds. plans/07 A2 step 6 defers the weights to ADR 5; ADR 0005
 * amendment A6 proposes equal weights until device-farm data supports another split.
 *
 * Known mismatch (ADR 0005 A6): the plans/07 worked example (rates 3.18, 2.94, 2.51) states combined 2.88, but
 * equal weights give 2.86. A split of 0.45 / 0.20 / 0.35 would reproduce 2.88, and nothing in the plans supports it,
 * so equal weights are used. plans/07 A4a also lists `js` as 2.95 where the A2 record shows 2.94 (330 / 112 = 2.946).
 */
export const DEFAULT_COMBINED_WEIGHTS: Readonly<CategoryWeights> = Object.freeze({
  dom: 1 / 3,
  js: 1 / 3,
  graphics: 1 / 3,
});

function assertPositive(name: string, v: number): void {
  if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${name} must be a positive finite number, got ${v}`);
}

/**
 * Category rate (plans/07 A2 step 4): `rate_c = score_host,c / score_target,c`. A rate above 1 means the host is
 * faster than the target. Benchmark scores are higher-is-better (Speedometer 3, JetStream, MotionMark).
 */
export function categoryRate(hostScore: number, targetScore: number): number {
  assertPositive('hostScore', hostScore);
  assertPositive('targetScore', targetScore);
  return hostScore / targetScore;
}

/** Category rates from per-category host and target scores (plans/07 A2 step 4). */
export function categoryRates(
  host: Readonly<Record<CpuCategory, number>>,
  target: Readonly<Record<CpuCategory, number>>,
): CategoryRates {
  return {
    dom: categoryRate(host.dom, target.dom),
    js: categoryRate(host.js, target.js),
    graphics: categoryRate(host.graphics, target.graphics),
  };
}

/**
 * Combined rate (plans/07 A2 step 6): the weighted geometric mean of the category rates,
 * `exp(sum_c w_c ln rate_c / sum_c w_c)`. Weights default to {@link DEFAULT_COMBINED_WEIGHTS} (ADR 0005 A6).
 * Weights are normalised, so only their ratio matters.
 */
export function combinedRate(
  rates: Readonly<CategoryRates>,
  weights: Readonly<CategoryWeights> = DEFAULT_COMBINED_WEIGHTS,
): number {
  let sumW = 0;
  let sumLog = 0;
  for (const c of CPU_CATEGORIES) {
    const w = weights[c];
    if (!Number.isFinite(w) || w < 0) throw new RangeError(`weight for ${c} must be a non-negative number, got ${w}`);
    assertPositive(`rate ${c}`, rates[c]);
    sumW += w;
    sumLog += w * Math.log(rates[c]);
  }
  if (sumW <= 0) throw new RangeError('at least one weight must be positive');
  return Math.exp(sumLog / sumW);
}

/** Median of a sample (plans/07 A2 step 3: the score is the median of the measured runs). */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError('median of an empty sample');
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/** Sample coefficient of variation, standard deviation (n - 1) over the mean (plans/07 A2 step 3). */
export function coefficientOfVariation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance) / mean;
}

/** Repetition policy constants (plans/07 A2 step 3). */
export const REPETITION_POLICY = Object.freeze({ warmUpRuns: 1, minRuns: 5, maxRuns: 10, maxCv: 0.03 });

export type RunVerdict = 'accept' | 'repeat' | 'noisy-host';

/**
 * Verdict on a set of measured runs (warm-up already discarded), plans/07 A2 step 3: at least 5 runs; a CV above 3%
 * repeats up to 10 runs; a host still above 3% at 10 runs is marked noisy and leaves the calibration pool.
 */
export function runVerdict(runs: readonly number[]): RunVerdict {
  const { minRuns, maxRuns, maxCv } = REPETITION_POLICY;
  if (runs.length < minRuns) return 'repeat';
  if (coefficientOfVariation(runs) <= maxCv) return 'accept';
  return runs.length >= maxRuns ? 'noisy-host' : 'repeat';
}

/** Signed relative error `(measured - target) / target` (plans/07 A4a reports errors this way: +3.1%, -2.0%). */
export function relativeError(measured: number, target: number): number {
  assertPositive('target', target);
  return (measured - target) / target;
}

/** Acceptance band of a calibrated profile (plans/07 A5 and plans/04 section 11.5/11.7: within ±15%). */
export const ACCEPTANCE_TOLERANCE = 0.15;
/** Convergence band of the closed loop (plans/07 A2 step 5: within ±5%, up to 4 iterations). */
export const CLOSED_LOOP_TOLERANCE = 0.05;
export const CLOSED_LOOP_MAX_ITERATIONS = 4;
/** Drift that triggers a full recalibration (plans/07 A2, "Recalibration triggers": above 5%). */
export const DRIFT_TOLERANCE = 0.05;

export interface ToleranceCheck {
  errorPct: number;
  within: boolean;
}

/** Whether a shaped score lands within `tolerance` of the target (default ±15%, plans/07 A5). */
export function withinTolerance(measured: number, target: number, tolerance = ACCEPTANCE_TOLERANCE): ToleranceCheck {
  const e = relativeError(measured, target);
  // Round the percentage to absorb binary floating-point noise at the boundary (15.000000000000002%).
  const errorPct = Math.round(e * 1e6) / 1e4;
  return { errorPct, within: Math.abs(errorPct) <= tolerance * 100 };
}

/** Drift check (plans/07 A2): true when a re-measured score deviates from the record by more than 5%. */
export function needsRecalibration(measured: number, recorded: number): boolean {
  return !withinTolerance(measured, recorded, DRIFT_TOLERANCE).within;
}

export interface SecantPoint {
  /** Shaping rate applied. */
  rate: number;
  /** Shaped score measured at that rate. */
  score: number;
}

/**
 * One secant step of the closed loop (plans/07 A2 step 5): given two (rate, shaped score) points, the rate at which
 * the line through them reaches the target score. With a single point (or equal scores) it falls back to the
 * proportional correction `rate * score / target`, which is exact when the score scales as 1 / rate.
 */
export function secantStep(target: number, p1: SecantPoint, p0?: SecantPoint): number {
  assertPositive('target', target);
  assertPositive('rate', p1.rate);
  assertPositive('score', p1.score);
  if (p0 && p0.score !== p1.score && p0.rate !== p1.rate) {
    const next = p1.rate + ((target - p1.score) * (p1.rate - p0.rate)) / (p1.score - p0.score);
    if (Number.isFinite(next) && next > 0) return next;
  }
  return (p1.rate * p1.score) / target;
}

export interface ClosedLoopResult {
  rate: number;
  iterations: number;
  converged: boolean;
  history: SecantPoint[];
}

/**
 * Runs the plans/07 A2 step 5 closed loop against a caller-supplied measurement function (a real benchmark run, or a
 * model in tests): start at `initialRate`, correct by secant until the shaped score is within ±5% of the target,
 * up to 4 iterations.
 */
export function closedLoop(target: number, initialRate: number, measure: (rate: number) => number): ClosedLoopResult {
  const history: SecantPoint[] = [];
  let rate = initialRate;
  for (let i = 1; i <= CLOSED_LOOP_MAX_ITERATIONS; i++) {
    const point = { rate, score: measure(rate) };
    history.push(point);
    if (withinTolerance(point.score, target, CLOSED_LOOP_TOLERANCE).within) {
      return { rate, iterations: i, converged: true, history };
    }
    rate = secantStep(target, point, history[history.length - 2]);
  }
  return {
    rate: history[history.length - 1]?.rate ?? rate,
    iterations: CLOSED_LOOP_MAX_ITERATIONS,
    converged: false,
    history,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Throttle factors
// ---------------------------------------------------------------------------------------------------------------

/**
 * CDP `Emulation.setCPUThrottlingRate` factor (plans/04 section 11.5 and table at section 4; plans/07 A4 "rate"
 * semantics): the slowdown factor equals the rate, `1` means no throttling. CDP cannot speed the renderer up, so a
 * rate below 1 (host slower than target) clamps to 1 and is reported by the planner as host-limited.
 */
export function cdpThrottlingRate(rate: number): number {
  assertPositive('rate', rate);
  return Math.max(1, rate);
}

/**
 * Container CPU quota from a rate (plans/04 section 11.5: "the ratio becomes the container's CPU quota").
 * A tree confined to `cores` logical processors gets `cores / rate` processors' worth of CPU time.
 * - Linux `cpu.max`: `<quota> <period>` with `quota = period * cores / rate` (period default 100000 us);
 *   systemd `CPUQuota=` is the same value as a percentage of one CPU.
 * - Windows `JOBOBJECT_CPU_RATE_CONTROL_INFORMATION.CpuRate` is hundredths of a percent of the whole machine:
 *   `10000 * cores / (rate * hostLogicalProcessors)`, clamped to [1, 10000].
 */
export interface CpuQuota {
  /** Effective rate after clamping (a quota cannot speed a CPU up). */
  rate: number;
  cpuMaxQuotaUs: number;
  cpuMaxPeriodUs: number;
  /** `cpu.max` file content. */
  cpuMax: string;
  /** systemd `CPUQuota=` percentage of one CPU. */
  systemdCpuQuotaPct: number;
  /** Windows job CpuRate, hundredths of a percent of all host processors. */
  windowsCpuRate: number;
}

export function cpuQuota(rate: number, cores: number, hostLogicalProcessors: number, periodUs = 100_000): CpuQuota {
  assertPositive('cores', cores);
  assertPositive('hostLogicalProcessors', hostLogicalProcessors);
  const r = cdpThrottlingRate(rate);
  const quota = Math.max(1000, Math.round((periodUs * cores) / r));
  const windowsCpuRate = Math.min(10000, Math.max(1, Math.round((10000 * cores) / (r * hostLogicalProcessors))));
  return {
    rate: r,
    cpuMaxQuotaUs: quota,
    cpuMaxPeriodUs: periodUs,
    cpuMax: `${quota} ${periodUs}`,
    systemdCpuQuotaPct: Math.round((100 * cores) / r),
    windowsCpuRate,
  };
}

export interface ThrottleSplit {
  /** Factor applied by the container quota. */
  quotaRate: number;
  /** Factor applied by CDP `Emulation.setCPUThrottlingRate`. */
  cdpRate: number;
}

/**
 * Splits one rate between the container quota and CDP so the two do not compound past the calibrated value
 * (plans/04 section 11.5 names both; applying the full rate through each would slow the renderer by rate squared).
 * `cdpShare` is the exponent share given to CDP: 0 puts it all on the quota, 1 all on CDP; the product of the two
 * factors always equals the (clamped) rate.
 */
export function splitThrottle(rate: number, cdpShare: number): ThrottleSplit {
  if (!(cdpShare >= 0 && cdpShare <= 1)) throw new RangeError(`cdpShare must be in [0, 1], got ${cdpShare}`);
  const r = cdpThrottlingRate(rate);
  const cdpRate = r ** cdpShare;
  return { cdpRate, quotaRate: r / cdpRate };
}

// ---------------------------------------------------------------------------------------------------------------
// Lite clock scaling and sustained load
// ---------------------------------------------------------------------------------------------------------------

/** Lite task-duration scaling (plans/07 A4): `d_lite = d_host * rate_c`. */
export function liteTaskDuration(hostDurationMs: number, rate: number): number {
  if (!(hostDurationMs >= 0)) throw new RangeError(`hostDurationMs must be >= 0, got ${hostDurationMs}`);
  assertPositive('rate', rate);
  return hostDurationMs * rate;
}

export interface RateStep {
  afterMs: number;
  rate: number;
}

/**
 * Sustained-load rate in effect after `busyMs` of busy time (plans/07 A4b): `rateSchedule` is a step function; the
 * last step with `afterMs <= busyMs` applies, the base rate before the first step. A schedule rate multiplies the
 * base rate (`rate: 1.25` = 25% slower than the calibrated device at rest).
 */
export function rateAt(baseRate: number, schedule: readonly RateStep[], busyMs: number): number {
  assertPositive('baseRate', baseRate);
  let factor = 1;
  let best = -1;
  for (const s of schedule) {
    if (s.afterMs <= busyMs && s.afterMs >= best) {
      best = s.afterMs;
      factor = s.rate;
    }
  }
  return baseRate * factor;
}
