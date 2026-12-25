/**
 * Statistics used by the scores and the hold-out calibration. All deterministic (the bootstrap takes a seed).
 *
 * - Wilson score interval: plans/08 "Coverage, confidence and significance" (95% per sub-score) and
 *   research/gpu-dataset/phase0-plan.md §3.4 (lower 90% bound for calibration with fewer than 20 held-out cards).
 * - Stratified bootstrap: plans/08 "Coverage, confidence and significance" (1,000 resamples within each area).
 * - McNemar test: plans/08 "Significance across releases" (paired, significant when p < 0.01).
 */

/** Two-sided normal quantiles: z for a 95% and a 90% interval. */
export const Z_95 = 1.959963984540054;
export const Z_90 = 1.6448536269514722;

export interface Interval {
  lower: number;
  upper: number;
}

/**
 * Wilson score interval for a proportion `p` observed over `n` trials (`p` = successes / n). `n` may be an effective
 * sample size (not an integer). Returns [0, 1] for n = 0.
 *
 * centre = (p + z²/2n) / (1 + z²/n), half-width = z·sqrt(p(1−p)/n + z²/4n²) / (1 + z²/n)
 */
export function wilsonInterval(p: number, n: number, z = Z_95): Interval {
  if (!(n > 0)) return { lower: 0, upper: 1 };
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { lower: Math.max(0, centre - half), upper: Math.min(1, centre + half) };
}

/** Wilson interval from counts. */
export const wilsonFromCounts = (successes: number, n: number, z = Z_95): Interval =>
  wilsonInterval(n > 0 ? successes / n : 0, n, z);

/** Kish effective sample size of a weighted mean: (Σw)² / Σw². Equals the count for unit weights. */
export function effectiveN(weights: readonly number[]): number {
  let s = 0;
  let s2 = 0;
  for (const w of weights) {
    s += w;
    s2 += w * w;
  }
  return s2 > 0 ? (s * s) / s2 : 0;
}

/** mulberry32: small seeded PRNG returning floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Percentile with linear interpolation between order statistics (q in [0, 1]); `sorted` must be ascending. */
export function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

/** One stratum of a stratified bootstrap: its weight and its weighted pass/fail items. */
export interface BootstrapStratum {
  weight: number;
  items: readonly { weight: number; pass: boolean }[];
}

/**
 * Percentile interval of `scale · Σ_s weight_s · (Σ c·m / Σ c)` under a stratified bootstrap: items are resampled with
 * replacement within each stratum (plans/08: "a stratified bootstrap of 1,000 resamples of pages within each area").
 * Empty strata contribute 0.
 */
export function stratifiedBootstrap(
  strata: readonly BootstrapStratum[],
  {
    resamples = 1000,
    seed = 1,
    level = 0.95,
    scale = 100,
  }: { resamples?: number; seed?: number; level?: number; scale?: number } = {},
): Interval {
  const rnd = seededRandom(seed);
  const stats: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let total = 0;
    for (const s of strata) {
      const n = s.items.length;
      if (!n) continue;
      let num = 0;
      let den = 0;
      for (let i = 0; i < n; i++) {
        const it = s.items[Math.floor(rnd() * n)] as { weight: number; pass: boolean };
        num += it.pass ? it.weight : 0;
        den += it.weight;
      }
      total += s.weight * (den > 0 ? num / den : 0);
    }
    stats.push(scale * total);
  }
  stats.sort((a, b) => a - b);
  const alpha = (1 - level) / 2;
  return { lower: quantile(stats, alpha), upper: quantile(stats, 1 - alpha) };
}

function logChoose(n: number, k: number): number {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}

/** Exact two-sided binomial p-value for k successes out of n at p = 0.5 (capped at 1). */
export function binomialTwoSidedHalf(k: number, n: number): number {
  if (n === 0) return 1;
  const lo = Math.min(k, n - k);
  let tail = 0;
  for (let i = 0; i <= lo; i++) tail += Math.exp(logChoose(n, i) - n * Math.LN2);
  return Math.min(1, 2 * tail);
}

export interface McNemarResult {
  /** Checks that passed before and fail now. */
  regressions: number;
  /** Checks that failed before and pass now. */
  fixes: number;
  pValue: number;
  significant: boolean;
  /** plans/08: "Otherwise the change is labelled within noise". */
  label: 'significant' | 'within noise';
}

/**
 * Paired McNemar test over the same checks in two releases (exact binomial form on the discordant pairs, valid for
 * small counts). Checks present in only one release are ignored. Significant when p < alpha (plans/08: 0.01).
 */
export function mcnemar(
  before: ReadonlyMap<string, boolean>,
  after: ReadonlyMap<string, boolean>,
  alpha = 0.01,
): McNemarResult {
  let regressions = 0;
  let fixes = 0;
  for (const [id, b] of before) {
    const a = after.get(id);
    if (a === undefined) continue;
    if (b && !a) regressions++;
    else if (!b && a) fixes++;
  }
  const pValue = binomialTwoSidedHalf(regressions, regressions + fixes);
  const significant = pValue < alpha;
  return { regressions, fixes, pValue, significant, label: significant ? 'significant' : 'within noise' };
}
