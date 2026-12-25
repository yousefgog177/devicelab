/** Robust statistics for performance values (phase0-plan.md section 5.4 item 4). */

export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

export const median = (xs: readonly number[]): number =>
  quantile(
    [...xs].sort((a, b) => a - b),
    0.5,
  );

export const mad = (xs: readonly number[]): number => {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
};

/**
 * Modified z-scores (Iglewicz and Hoaglin): 0.6745 (x - median) / MAD. When MAD is 0 (more than half the values
 * identical) the mean absolute deviation stands in: (x - median) / (1.253314 MeanAD). All zero when both are 0.
 */
export function robustZ(xs: readonly number[]): number[] {
  const m = median(xs);
  const d = mad(xs);
  if (d > 0) return xs.map((x) => (0.6745 * (x - m)) / d);
  const meanAd = xs.reduce((s, x) => s + Math.abs(x - m), 0) / (xs.length || 1);
  if (meanAd > 0) return xs.map((x) => (x - m) / (1.253314 * meanAd));
  return xs.map(() => 0);
}

export const OUTLIER_Z = 3.5;

export interface Distribution {
  n: number;
  median: number;
  p25: number;
  p75: number;
  min: number;
  max: number;
  mad: number;
}

export function distribution(xs: readonly number[]): Distribution {
  const s = [...xs].sort((a, b) => a - b);
  const r4 = (x: number) => Number(x.toPrecision(6));
  return {
    n: s.length,
    median: r4(quantile(s, 0.5)),
    p25: r4(quantile(s, 0.25)),
    p75: r4(quantile(s, 0.75)),
    min: r4(s[0] ?? Number.NaN),
    max: r4(s[s.length - 1] ?? Number.NaN),
    mad: r4(mad(s)),
  };
}

/** Log-scale histogram bins (50 per decade, about 4.7 % wide): the form perf values keep after retention. */
export const BINS_PER_DECADE = 50;
export const binOf = (x: number): number => Math.floor(Math.log10(x) * BINS_PER_DECADE);
export const binCentre = (b: number): number => 10 ** ((b + 0.5) / BINS_PER_DECADE);

/** Approximate distribution from a histogram (bin centres). */
export function histogramDistribution(h: Record<string, number>): Distribution | null {
  const xs: number[] = [];
  for (const [b, c] of Object.entries(h)) for (let i = 0; i < c; i++) xs.push(binCentre(Number(b)));
  return xs.length ? distribution(xs) : null;
}
