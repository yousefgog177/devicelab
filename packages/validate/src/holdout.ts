/**
 * Hold-out validation of the GPU inference rules and confidence calibration
 * (research/gpu-dataset/phase0-plan.md §3.4 "Validation: hold-out prediction error").
 *
 * Method (§3.4): for every family with at least two measured cards, hold one card out, build its inferred record from
 * the other cards plus public data with the production rules (the caller's inference function), compare the result
 * field by field with the held-out measurement, and repeat for every card (leave-one-card-out).
 *
 * Metrics (§3.4 table): exact-match rate per rule (A, C, E; plus Jaccard for lists), share of identical hashes (B,
 * render), absolute percentage error per microbenchmark with MAPE and the worst case (D).
 *
 * Calibration (§3.4):
 * - discrete rule: confidence = observed exact-match rate, or the lower bound of the 90% Wilson interval when fewer
 *   than 20 cards were held out;
 * - performance rule: confidence = 1 − MAPE/0.5, clipped to [0.1, 0.9];
 * - a rule whose hold-out rate is below 0.5 is demoted: its fields are reported `predicted, low`.
 * Inferred confidences never exceed 0.9 (phase0-plan §3.1 and the record schema).
 *
 * Choices this module makes where §3.4 is not specific (all options):
 * - The Wilson bound counts held-out cards as trials (`wilsonUnit: 'card'`, the default): fields of one card are not
 *   independent (one ANGLE feature level decides every D3D11 cap), so n = cards with p̂ = the field exact rate.
 *   `'comparison'` uses n = field comparisons instead.
 * - A performance rule's hold-out rate is the share of predictions within ±15% of the measurement (plans/08
 *   "Comparison methods", performance threshold).
 * - A demoted rule's confidence is capped at 0.49, so its band is `low` (the schema couples band and score).
 */
import { baseOf, isGpuLayer, layerOf, setDiff } from './gpu/fields.js';
import type { DatasetRecord, DatasetRecordField, GpuLayer } from './gpu/types.js';
import { wilsonInterval, Z_90 } from './stats.js';
import { byString, isPlainObject, round, same } from './util.js';

export const INFERRED_CONFIDENCE_CAP = 0.9;
export const WILSON_CARD_THRESHOLD = 20;
export const DEMOTION_RATE = 0.5;
export const DEMOTED_CONFIDENCE_CAP = 0.49;
export const HOLDOUT_PERF_TOLERANCE = 0.15;

/** What the inference function may see of the held-out card: its identity, context and public facts only. */
export interface HoldOutTarget {
  subject: DatasetRecord['subject'];
  context: DatasetRecord['context'];
  /** The held-out record's fields labelled `public` (spec sheet, PCI ids): never a measured value. */
  publicFields: Record<string, DatasetRecordField>;
  /** Record id of the held-out measurement (for naming the predicted record). */
  heldOutRecordId: string;
}

/**
 * Production inference: predicts a record for `target` from `anchors` (measured records of the same family, the held-out
 * card excluded). Fields it infers must carry `provenance: 'inferred'` and `method` (the rule id); other fields are
 * ignored by the hold-out.
 */
export type InferenceFn = (
  target: HoldOutTarget,
  anchors: readonly DatasetRecord[],
) => Record<string, DatasetRecordField>;

export interface HoldOutOptions {
  /** Whether a record counts as a measurement. Default: recordClass measured-pilot, measured-reference or community-accepted. */
  isMeasured?: (r: DatasetRecord) => boolean;
  /** Family key. Default: subject.family.id, else vendor + architecture. */
  familyOf?: (r: DatasetRecord) => string;
  /** Card key: records with the same key are held out together. Default: PCI vendor + device. */
  cardOf?: (r: DatasetRecord) => string;
  /** Trials for the Wilson bound: held-out cards (default) or field comparisons. */
  wilsonUnit?: 'card' | 'comparison';
  /** Relative error within which a performance prediction counts towards the hold-out rate. Default 0.15. */
  perfTolerance?: number;
  /** Default confidence per rule (phase0-plan §3.2), reported next to the calibrated value. */
  defaultConfidence?: Readonly<Record<string, number>>;
  /** Keep every per-field comparison in the report. Default false. */
  includeComparisons?: boolean;
}

export interface FieldComparison {
  family: string;
  heldOutCard: string;
  heldOutRecord: string;
  rule: string;
  path: string;
  layer: GpuLayer;
  kind: 'discrete' | 'performance';
  exact: boolean;
  jaccard?: number;
  /** |predicted − measured| / |measured| (layer D). */
  ape?: number;
  predicted?: unknown;
  measured?: unknown;
}

export interface RuleCalibration {
  /** Family key, or `*` for the pool over every family. */
  family: string;
  rule: string;
  kind: 'discrete' | 'performance';
  layers: GpuLayer[];
  /** Field comparisons. */
  n: number;
  /** Distinct held-out cards with at least one comparison for this rule. */
  cards: number;
  exactMatches: number;
  exactRate: number;
  /** Lower bound of the 90% Wilson interval (only when fewer than 20 cards were held out). */
  wilsonLower90?: number;
  /** Mean Jaccard similarity over list fields. */
  jaccardMean?: number;
  mape?: number;
  worstApe?: number;
  worstField?: string;
  /** Share of performance predictions within the tolerance. */
  withinToleranceRate?: number;
  /** The rate that decides demotion: exactRate (discrete) or withinToleranceRate (performance). */
  holdOutRate: number;
  defaultConfidence?: number;
  calibratedConfidence: number;
  band: 'high' | 'medium' | 'low';
  demoted: boolean;
  /** How fields of this rule are reported in the applied report (phase0-plan §3.3, identity study §19-§20). */
  reportAs: 'predicted' | 'predicted, low';
}

export interface HoldOutFold {
  family: string;
  heldOutCard: string;
  heldOutRecord: string;
  anchors: string[];
  compared: number;
  exact: number;
  /** Inferred fields the held-out record has no measured value for. */
  unmatched: number;
}

export interface HoldOutReport {
  kind: 'gpu-holdout-validation';
  method: 'leave-one-card-out';
  source: 'research/gpu-dataset/phase0-plan.md#34-validation-hold-out-prediction-error';
  options: { wilsonUnit: 'card' | 'comparison'; perfTolerance: number; wilsonZ: number; cardThreshold: number };
  families: { family: string; measuredCards: number; measuredRecords: number; heldOut: boolean; reason?: string }[];
  folds: HoldOutFold[];
  /** Per family × rule (the `research/gpu-dataset/validation/<date>.json` content of §3.4). */
  rules: RuleCalibration[];
  /** Per rule, pooled over families. */
  byRule: RuleCalibration[];
  comparisons?: FieldComparison[];
}

const MEASURED_CLASSES = new Set(['measured-pilot', 'measured-reference', 'community-accepted']);
const defaultFamily = (r: DatasetRecord) =>
  r.subject.family.id ?? `${r.subject.family.vendor ?? r.subject.pciVendor}-${r.subject.family.architecture}`;
const defaultCard = (r: DatasetRecord) => `${r.subject.pciVendor.toLowerCase()}:${r.subject.pciDevice.toLowerCase()}`;

export const bandOf = (score: number): 'high' | 'medium' | 'low' =>
  score >= 0.8 ? 'high' : score >= 0.5 ? 'medium' : 'low';

const SET_PATHS =
  /^(webgl[12]\.extensions|webgpu\.features|webgpu\.wgslLanguageFeatures|decisions\.driverBugWorkarounds)$/;
const HASH_KEYS = ['outputSha256', 'rgbaSha256'] as const;

/** Compares a predicted value with the measured truth for the hold-out (no capability direction: wrong is wrong). */
export function compareForHoldOut(
  path: string,
  predicted: unknown,
  measured: unknown,
): { kind: 'discrete' | 'performance'; exact: boolean; jaccard?: number; ape?: number } {
  const b = baseOf(path);
  if (layerOf(path) === 'D' || b.startsWith('perf.')) {
    if (typeof predicted !== 'number' || typeof measured !== 'number' || measured === 0)
      return { kind: 'performance', exact: same(predicted, measured) };
    const ape = Math.abs(predicted - measured) / Math.abs(measured);
    return { kind: 'performance', exact: predicted === measured, ape };
  }
  if (SET_PATHS.test(b) && Array.isArray(predicted) && Array.isArray(measured)) {
    const d = setDiff(predicted, measured);
    return { kind: 'discrete', exact: !d.missingItems.length && !d.extraItems.length, jaccard: d.jaccard };
  }
  if (isPlainObject(predicted) && isPlainObject(measured)) {
    for (const k of HASH_KEYS) {
      if (typeof measured[k] === 'string') return { kind: 'discrete', exact: predicted[k] === measured[k] };
    }
  }
  return { kind: 'discrete', exact: same(predicted, measured) };
}

function calibrate(
  family: string,
  rule: string,
  cs: readonly FieldComparison[],
  opt: Required<Pick<HoldOutOptions, 'wilsonUnit' | 'perfTolerance'>> & {
    defaultConfidence?: Readonly<Record<string, number>>;
  },
): RuleCalibration {
  const n = cs.length;
  const cards = new Set(cs.map((c) => c.heldOutCard)).size;
  const exactMatches = cs.filter((c) => c.exact).length;
  const exactRate = n ? exactMatches / n : 0;
  const kind: RuleCalibration['kind'] = cs.some((c) => c.kind === 'performance') ? 'performance' : 'discrete';
  const layers = [...new Set(cs.map((c) => c.layer))].sort();
  const out: RuleCalibration = {
    family,
    rule,
    kind,
    layers,
    n,
    cards,
    exactMatches,
    exactRate: round(exactRate),
    holdOutRate: 0,
    calibratedConfidence: 0,
    band: 'low',
    demoted: false,
    reportAs: 'predicted',
  };
  const lists = cs.filter((c): c is FieldComparison & { jaccard: number } => typeof c.jaccard === 'number');
  if (lists.length) out.jaccardMean = round(lists.reduce((s, c) => s + c.jaccard, 0) / lists.length);
  const def = opt.defaultConfidence?.[rule];
  if (def !== undefined) out.defaultConfidence = def;
  let conf: number;
  if (kind === 'performance') {
    const perf = cs.filter((c): c is FieldComparison & { ape: number } => typeof c.ape === 'number');
    const mape = perf.length ? perf.reduce((s, c) => s + c.ape, 0) / perf.length : Number.POSITIVE_INFINITY;
    const within = perf.length ? perf.filter((c) => c.ape <= opt.perfTolerance).length / perf.length : 0;
    if (perf.length) {
      const worst = perf.reduce((w, c) => (c.ape > w.ape ? c : w));
      out.mape = round(mape);
      out.worstApe = round(worst.ape);
      out.worstField = `${worst.heldOutRecord}#${worst.path}`;
    }
    out.withinToleranceRate = round(within);
    out.holdOutRate = round(within);
    // §3.4: 1 − MAPE/0.5, clipped to [0.1, 0.9]
    conf = Number.isFinite(mape) ? Math.min(0.9, Math.max(0.1, 1 - mape / 0.5)) : 0.1;
  } else {
    out.holdOutRate = round(exactRate);
    if (cards < WILSON_CARD_THRESHOLD) {
      const trials = opt.wilsonUnit === 'card' ? cards : n;
      const lower = wilsonInterval(exactRate, trials, Z_90).lower;
      out.wilsonLower90 = round(lower);
      conf = lower;
    } else conf = exactRate;
  }
  conf = Math.min(INFERRED_CONFIDENCE_CAP, conf);
  if (out.holdOutRate < DEMOTION_RATE) {
    out.demoted = true;
    out.reportAs = 'predicted, low';
    conf = Math.min(conf, DEMOTED_CONFIDENCE_CAP);
  }
  out.calibratedConfidence = round(conf);
  out.band = bandOf(out.calibratedConfidence);
  return out;
}

/** Leave-one-card-out validation of `infer` over `records` (phase0-plan §3.4). */
export function runHoldOut(
  records: readonly DatasetRecord[],
  infer: InferenceFn,
  options: HoldOutOptions = {},
): HoldOutReport {
  const isMeasured = options.isMeasured ?? ((r: DatasetRecord) => MEASURED_CLASSES.has(r.recordClass));
  const familyOf = options.familyOf ?? defaultFamily;
  const cardOf = options.cardOf ?? defaultCard;
  const opt = {
    wilsonUnit: options.wilsonUnit ?? 'card',
    perfTolerance: options.perfTolerance ?? HOLDOUT_PERF_TOLERANCE,
    ...(options.defaultConfidence ? { defaultConfidence: options.defaultConfidence } : {}),
  } as const;

  const byFamily = new Map<string, DatasetRecord[]>();
  for (const r of records.filter(isMeasured)) {
    const f = familyOf(r);
    byFamily.set(f, [...(byFamily.get(f) ?? []), r]);
  }
  const families: HoldOutReport['families'] = [];
  const folds: HoldOutFold[] = [];
  const comparisons: FieldComparison[] = [];
  for (const family of [...byFamily.keys()].sort(byString)) {
    const recs = (byFamily.get(family) ?? []).slice().sort((a, b) => byString(a.id, b.id));
    const cards = [...new Set(recs.map(cardOf))].sort(byString);
    if (cards.length < 2) {
      families.push({
        family,
        measuredCards: cards.length,
        measuredRecords: recs.length,
        heldOut: false,
        reason: 'fewer than two measured cards: nothing to hold out (phase0-plan §3.4)',
      });
      continue;
    }
    families.push({ family, measuredCards: cards.length, measuredRecords: recs.length, heldOut: true });
    for (const card of cards) {
      const anchors = recs.filter((r) => cardOf(r) !== card);
      for (const held of recs.filter((r) => cardOf(r) === card)) {
        const publicFields: Record<string, DatasetRecordField> = {};
        for (const [k, f] of Object.entries(held.fields)) if (f.provenance === 'public') publicFields[k] = f;
        const predicted = infer(
          { subject: held.subject, context: held.context, publicFields, heldOutRecordId: held.id },
          anchors,
        );
        let compared = 0;
        let exact = 0;
        let unmatched = 0;
        for (const path of Object.keys(predicted).sort(byString)) {
          const pf = predicted[path] as DatasetRecordField;
          if (pf.provenance !== 'inferred' || !pf.method) continue;
          const mf = held.fields[path];
          if (mf?.provenance !== 'measured') {
            unmatched++;
            continue;
          }
          const r = compareForHoldOut(path, pf.value, mf.value);
          const layer = isGpuLayer(mf.layer) ? mf.layer : layerOf(path);
          const c: FieldComparison = {
            family,
            heldOutCard: card,
            heldOutRecord: held.id,
            rule: pf.method,
            path,
            layer,
            kind: r.kind,
            exact: r.exact,
            ...(r.jaccard === undefined ? {} : { jaccard: r.jaccard }),
            ...(r.ape === undefined ? {} : { ape: r.ape }),
            ...(r.exact ? {} : { predicted: pf.value, measured: mf.value }),
          };
          comparisons.push(c);
          compared++;
          if (r.exact) exact++;
        }
        folds.push({
          family,
          heldOutCard: card,
          heldOutRecord: held.id,
          anchors: anchors.map((a) => a.id),
          compared,
          exact,
          unmatched,
        });
      }
    }
  }
  const group = (key: (c: FieldComparison) => string) => {
    const m = new Map<string, FieldComparison[]>();
    for (const c of comparisons) m.set(key(c), [...(m.get(key(c)) ?? []), c]);
    return m;
  };
  const rules = [...group((c) => `${c.family}\u0000${c.rule}`).entries()]
    .sort(([a], [b]) => byString(a, b))
    .map(([k, cs]) => {
      const [family, rule] = k.split('\u0000') as [string, string];
      return calibrate(family, rule, cs, opt);
    });
  const byRule = [...group((c) => c.rule).entries()]
    .sort(([a], [b]) => byString(a, b))
    .map(([rule, cs]) => calibrate('*', rule, cs, opt));
  return {
    kind: 'gpu-holdout-validation',
    method: 'leave-one-card-out',
    source: 'research/gpu-dataset/phase0-plan.md#34-validation-hold-out-prediction-error',
    options: {
      wilsonUnit: opt.wilsonUnit,
      perfTolerance: opt.perfTolerance,
      wilsonZ: Z_90,
      cardThreshold: WILSON_CARD_THRESHOLD,
    },
    families,
    folds,
    rules,
    byRule,
    ...(options.includeComparisons ? { comparisons } : {}),
  };
}

/**
 * Replaces the confidence of every inferred field whose rule has a calibration (the family's own, else the pooled
 * one), as §3.3 prescribes once a hold-out exists for the rule and family. Returns a new record; fields of rules
 * without a hold-out keep their default confidence.
 */
export function applyCalibration(
  record: DatasetRecord,
  report: Pick<HoldOutReport, 'rules' | 'byRule'>,
  family: string = defaultFamily(record),
): DatasetRecord {
  const own = new Map(report.rules.filter((r) => r.family === family).map((r) => [r.rule, r]));
  const pooled = new Map(report.byRule.map((r) => [r.rule, r]));
  const fields: Record<string, DatasetRecordField> = {};
  for (const [k, f] of Object.entries(record.fields)) {
    const cal = f.provenance === 'inferred' && f.method ? (own.get(f.method) ?? pooled.get(f.method)) : undefined;
    fields[k] = cal
      ? {
          ...f,
          confidence: {
            score: cal.calibratedConfidence,
            band: cal.band,
            basis: `${f.method} calibrated on ${cal.cards} held-out card(s), ${cal.n} comparison(s) (${cal.family === '*' ? 'all families' : cal.family}); ${cal.kind === 'performance' ? `MAPE ${cal.mape}` : `exact rate ${cal.exactRate}`}${cal.demoted ? '; demoted: predicted, low' : ''}`,
          },
        }
      : f;
  }
  return { ...record, fields };
}
