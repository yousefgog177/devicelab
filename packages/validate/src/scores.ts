/**
 * Score definitions of plans/08-validation.md, with the source section of each formula.
 *
 * - Accuracy score A(p, e) and sub-scores S_k: plans/08 "The accuracy score / Definition".
 * - Coverage C_k, Wilson intervals, stratified bootstrap: plans/08 "Coverage, confidence and significance".
 * - Parity score P(p), areas Q_a and the parity bar: plans/08 "The parity score / Definition" and "Engines, profiles
 *   and terms used in this plan" (parity bar).
 * - GPU per-layer sub-scores and the reporting rule: research/gpu-identity-options.md §19 (Layer G) and
 *   research/gpu-dataset/phase0-plan.md §3.3 "Effect in the product".
 *
 * Inputs that exist today: GPU compare reports (capture vs profile). Their fields become checks of the accuracy areas
 * `apis`, `graphics` and `performance`. Every other area is typed and computed the same way once its checks exist.
 */
import type { Fidelity } from '@devicelab/schema';
import type { CaptureResult, FieldResult, GpuCompareReport, GpuLayer, LayerScore } from './gpu/types.js';
import {
  type BootstrapStratum,
  effectiveN,
  type Interval,
  type McNemarResult,
  mcnemar,
  stratifiedBootstrap,
  wilsonInterval,
  Z_95,
} from './stats.js';
import { round } from './util.js';

// ---------------------------------------------------------------------------------------------------------------
// Checks and weighted pass rates
// ---------------------------------------------------------------------------------------------------------------

/** One check i of an area: m_i ∈ {0, 1} and weight c_i (1 by default, 2 for representative pages). */
export interface Check<A extends string = string> {
  id: string;
  area: A;
  pass: boolean;
  /** c_i; default 1. plans/08: 2 for pages marked as representative of common real-world layouts. */
  weight?: number;
  /** Where the check came from (a compare report field, a WPT test...). */
  source?: string;
}

export const REPRESENTATIVE_CHECK_WEIGHT = 2;

/** S_k = Σ_i c_i·m_i / Σ_i c_i (plans/08 "The accuracy score"); null for no checks. */
export function weightedPassRate(checks: readonly Pick<Check, 'pass' | 'weight'>[]): number | null {
  let num = 0;
  let den = 0;
  for (const c of checks) {
    const w = c.weight ?? 1;
    den += w;
    if (c.pass) num += w;
  }
  return den > 0 ? num / den : null;
}

export interface AreaScore<A extends string = string> {
  area: A;
  /** Area weight (w_k or v_a). */
  weight: number;
  checks: number;
  passed: number;
  /** Weighted pass rate S_k / Q_a in [0, 1]; null when the area has no checks yet. */
  score: number | null;
  /** C_k = checks run / checks defined; null when the number of defined checks is unknown. */
  coverage: number | null;
  /** 95% Wilson interval of the score (effective n for weighted checks). */
  interval: Interval | null;
}

export interface WeightedScore<A extends string = string> {
  /** 100·Σ weight·score over every area; null unless every area has checks. */
  score: number | null;
  /** 95% interval of `score` from the stratified bootstrap; null when `score` is null. */
  interval: Interval | null;
  /** Whether the score can be published: every area has coverage ≥ 0.9 (plans/08). */
  publishable: boolean;
  /** "incomplete" when not publishable (plans/08: the profile shows "incomplete" and lists the missing checks). */
  status: 'complete' | 'incomplete';
  /** Areas with no checks, or coverage below the minimum, or unknown coverage. */
  incompleteAreas: A[];
  /**
   * 100·Σ w·S / Σ w over the areas that have checks: an indicator while areas are missing, never the published score.
   */
  partialScore: number | null;
  areas: AreaScore<A>[];
  weightsVersion: string;
}

export interface ScoreOptions<A extends string> {
  /** Checks defined for the profile, per area (denominator of C_k). Areas left out have unknown coverage. */
  defined?: Partial<Record<A, number>>;
  /** Minimum coverage per area for publication; plans/08: 0.9. */
  minCoverage?: number;
  bootstrap?: { resamples?: number; seed?: number };
}

export const MIN_COVERAGE = 0.9;

function areaScore<A extends string>(
  area: A,
  weight: number,
  checks: readonly Check<A>[],
  defined?: number,
): AreaScore<A> {
  const score = weightedPassRate(checks);
  const nEff = effectiveN(checks.map((c) => c.weight ?? 1));
  return {
    area,
    weight,
    checks: checks.length,
    passed: checks.filter((c) => c.pass).length,
    score,
    coverage: defined === undefined ? null : defined > 0 ? Math.min(1, checks.length / defined) : null,
    interval: score === null ? null : wilsonInterval(score, nEff, Z_95),
  };
}

/** Generic weighted score over areas: the shared form of A(p, e) and P(p). */
export function weightedScore<A extends string>(
  weights: Readonly<Record<A, number>>,
  checks: readonly Check<A>[],
  weightsVersion: string,
  options: ScoreOptions<A> = {},
): WeightedScore<A> {
  const minCoverage = options.minCoverage ?? MIN_COVERAGE;
  const areas = (Object.keys(weights) as A[]).map((a) =>
    areaScore(
      a,
      weights[a],
      checks.filter((c) => c.area === a),
      options.defined?.[a],
    ),
  );
  const unknownArea = checks.find((c) => !(c.area in weights));
  if (unknownArea) throw new Error(`check ${unknownArea.id} names unknown area ${unknownArea.area}`);
  const complete = areas.every((a) => a.score !== null);
  const incompleteAreas = areas
    .filter((a) => a.score === null || a.coverage === null || a.coverage < minCoverage)
    .map((a) => a.area);
  const score = complete ? 100 * areas.reduce((s, a) => s + a.weight * (a.score as number), 0) : null;
  const present = areas.filter((a) => a.score !== null);
  const wSum = present.reduce((s, a) => s + a.weight, 0);
  const partialScore = wSum > 0 ? (100 * present.reduce((s, a) => s + a.weight * (a.score as number), 0)) / wSum : null;
  let interval: Interval | null = null;
  if (score !== null) {
    const strata: BootstrapStratum[] = areas.map((a) => ({
      weight: a.weight,
      items: checks.filter((c) => c.area === a.area).map((c) => ({ weight: c.weight ?? 1, pass: c.pass })),
    }));
    interval = stratifiedBootstrap(strata, options.bootstrap);
  }
  const publishable = incompleteAreas.length === 0;
  return {
    score,
    interval,
    publishable,
    status: publishable ? 'complete' : 'incomplete',
    incompleteAreas,
    partialScore,
    areas,
    weightsVersion,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The accuracy score (plans/08 "The accuracy score")
// ---------------------------------------------------------------------------------------------------------------

/** Areas k and weights w_k of A(p, e) = 100 · Σ_k w_k · S_k(p, e). Versioned in ADR 5 (not written yet). */
export const ACCURACY_WEIGHTS = {
  layout: 0.2,
  apis: 0.2,
  graphics: 0.15,
  text: 0.15,
  network: 0.1,
  performance: 0.1,
  consistency: 0.1,
} as const satisfies Record<string, number>;
export type AccuracyArea = keyof typeof ACCURACY_WEIGHTS;
export const ACCURACY_WEIGHTS_VERSION = 'plans/08@draft';

export function accuracyScore(
  checks: readonly Check<AccuracyArea>[],
  options: ScoreOptions<AccuracyArea> = {},
): WeightedScore<AccuracyArea> {
  return weightedScore(ACCURACY_WEIGHTS, checks, ACCURACY_WEIGHTS_VERSION, options);
}

/** Performance comparison of plans/08 "Comparison methods": r = devicelab / device, pass when |r − 1| ≤ 0.15. */
export const PERFORMANCE_RATIO_TOLERANCE = 0.15;
export const performanceRatioPasses = (devicelab: number, device: number, tolerance = PERFORMANCE_RATIO_TOLERANCE) =>
  device !== 0 && Math.abs(devicelab / device - 1) <= tolerance + 1e-12;

/**
 * Accuracy area of each GPU dataset layer when a compare report scores a session against real-device data:
 * A, C and E values are probe values (`apis`); B numerics and render scenes are graphics (`graphics`); D
 * microbenchmarks are `performance`. `meta` fields are not checks.
 */
export const GPU_LAYER_ACCURACY_AREA: Readonly<Record<GpuLayer, AccuracyArea | null>> = {
  A: 'apis',
  C: 'apis',
  E: 'apis',
  B: 'graphics',
  render: 'graphics',
  D: 'performance',
  meta: null,
};

export interface GpuChecksOptions {
  /** Include comparable fields that do not gate the verdict (other host card, non-reference perf). Default false. */
  includeInformational?: boolean;
  /**
   * Count fields whose expected value is `inferred` (predicted from another card, not measured or published).
   * Default false: accuracy compares an environment with the real device, and a predicted expectation is not
   * the device, so such fields are left out and lower coverage instead (ADR 0005 A1; phase0-plan §3.1: inferred
   * values are never presented as backed). Set true only for delivery checks ("does the session show the profile").
   */
  includeInferred?: boolean;
  areaOf?: (layer: GpuLayer) => AccuracyArea | null;
}

/**
 * Accuracy checks from a GPU compare report: one check per capture × comparable field; m_i = 1 only for `match`
 * (a host-limited `lower` is not equal to the device value, so it fails the check).
 */
export function accuracyChecksFromGpuCompare(
  report: GpuCompareReport,
  options: GpuChecksOptions = {},
): Check<AccuracyArea>[] {
  const areaOf = options.areaOf ?? ((l: GpuLayer) => GPU_LAYER_ACCURACY_AREA[l]);
  const out: Check<AccuracyArea>[] = [];
  for (const c of report.captures) {
    for (const f of c.fields) {
      if (f.status === 'not-comparable') continue;
      if (!f.gating && !options.includeInformational) continue;
      if (f.provenance === 'inferred' && !options.includeInferred) continue;
      const area = areaOf(f.layer);
      if (!area) continue;
      out.push({ id: `${c.captureId}#${f.path}`, area, pass: f.status === 'match', source: 'gpu-dataset-compare' });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The parity score (plans/08 "The parity score")
// ---------------------------------------------------------------------------------------------------------------

/** Areas a and weights v_a of P(p) = 100 · Σ_a v_a · Q_a(p). Versioned in ADR 6 (not written yet). */
export const PARITY_WEIGHTS = {
  'platform-surface': 0.15,
  'profile-values': 0.15,
  'css-layout': 0.2,
  rendering: 0.15,
  'events-timing': 0.1,
  'networking-storage': 0.1,
  'media-devices': 0.05,
  'developer-experience': 0.1,
} as const satisfies Record<string, number>;
export type ParityArea = keyof typeof PARITY_WEIGHTS;
export const PARITY_WEIGHTS_VERSION = 'plans/08@draft';

/** What each parity area checks (plans/08 table), for reports and dashboards. */
export const PARITY_AREA_CHECKS: Readonly<Record<ParityArea, string>> = {
  'platform-surface': 'Globals, members, descriptors, exception types, CSS feature support',
  'profile-values': 'Probe values in every realm',
  'css-layout': 'Computed styles, geometry, WPT agreement in CSS directories',
  rendering: 'Screenshots, Canvas, WebGL, WebGPU, images, colour',
  'events-timing': 'Event-order logs, the frame loop, observers, performance entries',
  'networking-storage': 'Netlab outcomes, fetch semantics, storage, navigation',
  'media-devices': 'Media answers and playback, simulated devices',
  'developer-experience': 'Contract tests, the accessibility tree, the report, DevTools',
};

/**
 * Measured inputs of the parity bar (plans/08 "Engines, profiles and terms"). Each is undefined until its suite exists:
 * the probe comparison (lite vs full), WPT agreement, reference-suite geometry and screenshots, the interaction
 * suite's event logs, the network lab, and the bug tracker.
 */
export interface ParityBarInputs {
  /** Share of probe values equal between lite and full mode. Bar: 100%. */
  probeMatchRate?: number;
  /** Agreement with full mode on the included web-platform-tests. Bar: ≥ 99%. */
  wptAgreement?: number;
  /** Share of reference-suite elements whose geometry is within 1 CSS px. Bar: ≥ 99.5%. */
  geometryWithin1pxRate?: number;
  /** Share of reference pages whose screenshots are within threshold. Bar: ≥ 98%. */
  screenshotPassRate?: number;
  /** Event-order logs identical on the interaction suite. */
  eventLogsIdentical?: boolean;
  /** Identical outcomes on every network lab scenario. */
  netlabIdentical?: boolean;
  /** Open high-severity parity bugs. Bar: 0. */
  openHighSeverityParityBugs?: number;
}

export type ParityBarConditionId =
  'probe' | 'wpt' | 'geometry' | 'screenshots' | 'events' | 'netlab' | 'high-severity-bugs';

export interface ParityBarCondition {
  id: ParityBarConditionId;
  requirement: string;
  value: number | boolean | null;
  /** null while the input has not been measured. */
  met: boolean | null;
}

export interface ParityBar {
  conditions: ParityBarCondition[];
  met: number;
  total: number;
  /** All seven conditions met: full mode becomes optional for the profile. */
  meetsBar: boolean;
}

/** Evaluates the seven parity-bar conditions (plans/08 "Parity bar"). */
export function parityBar(inputs: ParityBarInputs): ParityBar {
  const atLeast = (v: number | undefined, t: number) => (v === undefined ? null : v >= t);
  const conditions: ParityBarCondition[] = [
    {
      id: 'probe',
      requirement: '100% of probe values match',
      value: inputs.probeMatchRate ?? null,
      met: atLeast(inputs.probeMatchRate, 1),
    },
    {
      id: 'wpt',
      requirement: '≥ 99% agreement with full mode on the included WPT',
      value: inputs.wptAgreement ?? null,
      met: atLeast(inputs.wptAgreement, 0.99),
    },
    {
      id: 'geometry',
      requirement: 'geometry within 1 CSS px on ≥ 99.5% of reference elements',
      value: inputs.geometryWithin1pxRate ?? null,
      met: atLeast(inputs.geometryWithin1pxRate, 0.995),
    },
    {
      id: 'screenshots',
      requirement: 'screenshots within threshold on ≥ 98% of reference pages',
      value: inputs.screenshotPassRate ?? null,
      met: atLeast(inputs.screenshotPassRate, 0.98),
    },
    {
      id: 'events',
      requirement: 'identical event-order logs on the interaction suite',
      value: inputs.eventLogsIdentical ?? null,
      met: inputs.eventLogsIdentical ?? null,
    },
    {
      id: 'netlab',
      requirement: 'identical outcomes on every network lab scenario',
      value: inputs.netlabIdentical ?? null,
      met: inputs.netlabIdentical ?? null,
    },
    {
      id: 'high-severity-bugs',
      requirement: 'no open high-severity parity bug',
      value: inputs.openHighSeverityParityBugs ?? null,
      met: inputs.openHighSeverityParityBugs === undefined ? null : inputs.openHighSeverityParityBugs === 0,
    },
  ];
  const met = conditions.filter((c) => c.met === true).length;
  return { conditions, met, total: conditions.length, meetsBar: met === conditions.length };
}

export interface ParityResult extends WeightedScore<ParityArea> {
  bar: ParityBar;
}

/** P(p) with its areas, interval and the parity bar side by side (plans/08: the dashboard shows both). */
export function parityScore(
  checks: readonly Check<ParityArea>[],
  bar: ParityBarInputs = {},
  options: ScoreOptions<ParityArea> = {},
): ParityResult {
  return { ...weightedScore(PARITY_WEIGHTS, checks, PARITY_WEIGHTS_VERSION, options), bar: parityBar(bar) };
}

// ---------------------------------------------------------------------------------------------------------------
// Significance across releases (plans/08 "Coverage, confidence and significance")
// ---------------------------------------------------------------------------------------------------------------

/** Paired McNemar test over the checks two releases share; significant when p < 0.01. */
export function releaseSignificance(previous: readonly Check[], current: readonly Check[]): McNemarResult {
  const toMap = (cs: readonly Check[]) => new Map(cs.map((c) => [c.id, c.pass]));
  return mcnemar(toMap(previous), toMap(current), 0.01);
}

// ---------------------------------------------------------------------------------------------------------------
// GPU per-layer sub-scores (research/gpu-identity-options.md §19; phase0-plan §3.4)
// ---------------------------------------------------------------------------------------------------------------

/** The ADR 10 fidelity levels a GPU layer sub-score can earn under the §19 reporting rule. */
export type GpuSupportLevel = Extract<Fidelity, 'exact' | 'close' | 'predicted'>;

/** Where a layer's sub-score was measured (identity study §19 "Reporting rule"). */
export type GpuMeasurementBasis =
  /** On a real card of the profile's model. */
  | { kind: 'same-model' }
  /** On a held-out card of the same architecture and driver branch, with the transfer rule recorded. */
  | { kind: 'held-out-same-architecture'; transferRule: string }
  /** Not measured on matching hardware (inferred values, other host card). */
  | { kind: 'none' };

export interface GpuLayerSubScore {
  layer: Exclude<GpuLayer, 'meta'>;
  /** §19 metric name for the layer. */
  metric: string;
  /** Share in [0, 1] (A, C, E exact; B, render hash-equal), or null when nothing was comparable. */
  value: number | null;
  /** §19 target, where the study gives one (100% for A, C, E). */
  target: number | null;
  /** Layer D: mean relative error and the worst microbenchmark. */
  mape?: number;
  worstRelativeError?: number;
  worstField?: string;
  /** Jaccard over list fields (phase0-plan §3.4, A/C/E lists). */
  jaccardMean?: number;
  compared: number;
  /** Support level under the §19 reporting rule. */
  level: GpuSupportLevel;
  /** Why the level is not exact. */
  reason?: string;
}

const LAYER_METRIC: Record<Exclude<GpuLayer, 'meta'>, { metric: string; target: number | null }> = {
  A: { metric: 'share of queried values exactly equal', target: 1 },
  B: { metric: 'share of numeric probes bit-exact (output hashes)', target: null },
  render: { metric: 'share of reference scenes with identical hashes (plan 06 L2 metric set later)', target: null },
  C: { metric: 'agreement of the active workaround and feature-status lists', target: 1 },
  D: { metric: 'per-microbenchmark relative error (MAPE, worst case)', target: null },
  E: { metric: 'agreement of support answers', target: 1 },
};

/**
 * Support level of one GPU layer under research/gpu-identity-options.md §19 and phase0-plan §3.3:
 * `exact`/`close` only when the sub-score was measured on a real card of the model or on a held-out card of the same
 * architecture and driver branch (transfer rule recorded), otherwise `predicted`. Among measured layers, `exact`
 * needs a perfect sub-score (every compared value equal, or D within the performance tolerance), else `close`.
 * A layer whose expected values are inferred is `predicted` regardless.
 */
export function gpuSupportLevel(
  s: Pick<GpuLayerSubScore, 'layer' | 'value' | 'mape' | 'worstRelativeError'>,
  basis: GpuMeasurementBasis,
  {
    inferredValues = false,
    perfTolerance = PERFORMANCE_RATIO_TOLERANCE,
  }: { inferredValues?: boolean; perfTolerance?: number } = {},
): { level: GpuSupportLevel; reason?: string } {
  if (inferredValues) return { level: 'predicted', reason: 'expected values are inferred (phase0-plan §3.3)' };
  if (basis.kind === 'none')
    return {
      level: 'predicted',
      reason: 'not measured on a card of this model or a held-out card of its architecture (§19)',
    };
  if (s.layer === 'D') {
    if (s.worstRelativeError === undefined) return { level: 'predicted', reason: 'no performance value compared' };
    return s.worstRelativeError <= perfTolerance
      ? { level: 'exact' }
      : { level: 'close', reason: `worst relative error ${round(s.worstRelativeError)} above ${perfTolerance}` };
  }
  if (s.value === null) return { level: 'predicted', reason: 'no comparable value' };
  return s.value === 1 ? { level: 'exact' } : { level: 'close', reason: `sub-score ${round(s.value)} below 1` };
}

function layerValue(layer: Exclude<GpuLayer, 'meta'>, s: LayerScore): number | null {
  if (layer === 'B' || layer === 'render') return s.hashEqualRate ?? null;
  if (layer === 'D') return null;
  return s.exactMatchRate ?? null;
}

/**
 * Per-layer GPU sub-scores (§19) of one capture result (or the aggregate when `capture` is omitted), with the support
 * level each layer may claim. The basis defaults from the capture: same model, or none.
 */
export function gpuLayerSubScores(
  report: GpuCompareReport,
  capture?: CaptureResult,
  options: { basis?: GpuMeasurementBasis; perfTolerance?: number } = {},
): GpuLayerSubScore[] {
  const scores = capture ? capture.scores : report.aggregate.scores;
  const sameModel = capture ? capture.sameModel === true : report.captures.every((c) => c.sameModel === true);
  const basis: GpuMeasurementBasis = options.basis ?? (sameModel ? { kind: 'same-model' } : { kind: 'none' });
  const fields: FieldResult[] = capture ? capture.fields : report.captures.flatMap((c) => c.fields);
  const out: GpuLayerSubScore[] = [];
  for (const layer of ['A', 'B', 'render', 'C', 'D', 'E'] as const) {
    const s = scores[layer];
    if (!s) continue;
    const comparable = fields.filter((f) => f.layer === layer && f.status !== 'not-comparable');
    // phase0-plan §3.3: an inferred value is reported as predicted, so one inferred value keeps the layer predicted.
    const inferredValues = comparable.some((f) => f.provenance === 'inferred');
    const value = layerValue(layer, s);
    const sub: GpuLayerSubScore = {
      layer,
      metric: LAYER_METRIC[layer].metric,
      value,
      target: LAYER_METRIC[layer].target,
      compared:
        layer === 'D'
          ? (s.perfFields ?? 0)
          : layer === 'B' || layer === 'render'
            ? (s.hashFields ?? 0)
            : (s.compared ?? 0),
      level: 'predicted',
    };
    if (s.mape !== undefined) sub.mape = s.mape;
    if (s.worstRelativeError !== undefined) sub.worstRelativeError = s.worstRelativeError;
    if (s.worstField !== undefined) sub.worstField = s.worstField;
    if (s.jaccardMean !== undefined) sub.jaccardMean = s.jaccardMean;
    const lvl = gpuSupportLevel(sub, basis, {
      inferredValues,
      ...(options.perfTolerance === undefined ? {} : { perfTolerance: options.perfTolerance }),
    });
    sub.level = lvl.level;
    if (lvl.reason) sub.reason = lvl.reason;
    out.push(sub);
  }
  return out;
}
