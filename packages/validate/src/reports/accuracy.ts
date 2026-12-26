/**
 * The accuracy report of one profile: the profile, and devicelab sessions that present it, against real hardware
 * (docs/adr/0005-accuracy-score-definition.md; plans/08 "The accuracy score").
 *
 * The only real-hardware evidence today is GPU dataset captures. A capture is evidence for a profile only when it ran
 * on a card of the profile's GPU model (the device is real), and it is scored through the existing GPU compare
 * (`compareCaptures`) and `accuracyChecksFromGpuCompare`, so inferred expected values are left out by default
 * (ADR 5 A1) and only gating fields count (ADR 5 §7). Two evaluations:
 *
 * - `profile-vs-device`: the profile's browser, unmodified, on a card of the profile's model, against the profile's
 *   values. This measures whether the profile says what the real device shows; it is what a session that delivers
 *   the profile exactly would show.
 * - `devicelab-chromium-session`: devicelab's Chromium build (docs/adr/0015) presenting the profile's card, on a card
 *   of that model, against the profile's values. This measures a devicelab session against the device.
 *
 * Every area without real-hardware input (layout, text, network, consistency) is reported as not measured, so the
 * overall A(p, e) stays null and only the partial indicator over the measured areas is given (ADR 5 §4).
 */
import { type CaptureInput, compareCaptures } from '../gpu/compare.js';
import type {
  DatasetRecord,
  DatasetRecordsFile,
  FieldResult,
  GpuCompareProfile,
  GpuCompareReport,
} from '../gpu/types.js';
import {
  ACCURACY_WEIGHTS,
  ACCURACY_WEIGHTS_VERSION,
  type AccuracyArea,
  accuracyChecksFromGpuCompare,
  accuracyScore,
  GPU_LAYER_ACCURACY_AREA,
  type GpuLayerSubScore,
  gpuLayerSubScores,
} from '../scores.js';
import { display, round } from '../util.js';

/** Where a capture comes from in research/gpu-dataset. */
export type EvidenceSet = 'reference' | 'pilot' | 'patched';

export interface EvidenceCapture {
  input: CaptureInput;
  /** `reference` and `pilot`: unmodified browsers; `patched`: devicelab's Chromium build. */
  set: EvidenceSet;
}

export interface AccuracyProfileInput {
  id: string;
  /** The profile's browser (`edge`, `chrome`, `brave`, `firefox`, ...). */
  browser: string | undefined;
  /** The profile's browser family (`chromium`, `gecko`, ...), when known. */
  family?: string | undefined;
  /** The GPU part and the compare profile built from it; null when the profile has no GPU part. */
  gpu: {
    ref: string | undefined;
    pciDevice: string | undefined;
    profile: GpuCompareProfile;
  } | null;
}

export type AccuracyEvaluationId = 'profile-vs-device' | 'devicelab-chromium-session';

export interface AccuracyAreaReport {
  area: AccuracyArea;
  weight: number;
  measured: boolean;
  checks: number;
  passed: number;
  score: number | null;
  interval: { lower: number; upper: number } | null;
  /**
   * Checks / (checks + gating fields left out because their expected value is inferred), over the GPU fields only;
   * null when not measured. Not C_k: the checks defined for a whole area are not known yet.
   */
  gpuFieldCoverage: number | null;
  basis: string;
}

export interface AccuracyFailure {
  id: string;
  area: AccuracyArea;
  layer: string;
  status: string;
  expected?: unknown;
  actual?: unknown;
  /** List fields: expected items the capture lacks, and items it has that were not expected. */
  missingItems?: unknown[];
  extraItems?: unknown[];
  reason?: string;
}

export interface AccuracyEvaluation {
  id: AccuracyEvaluationId;
  description: string;
  captures: {
    captureId: string;
    set: EvidenceSet;
    browser: string | null;
    browserVersion: string | null;
    kit: string | null;
    /** The dataset record of the profile the session was launched with (devicelab Chromium captures). */
    sessionProfileRecord?: string;
  }[];
  /** A(p, e) when every area has checks (never today), else null. */
  score: number | null;
  /** 100·Σ w·S / Σ w over the measured areas: an indicator only, never the published score (ADR 5 §4). */
  partialScore: number | null;
  publishable: boolean;
  status: 'complete' | 'incomplete';
  incompleteAreas: AccuracyArea[];
  areas: AccuracyAreaReport[];
  /** Comparable fields left out of the checks, summed over the captures. */
  leftOut: { inferred: number; informational: number; notComparable: number };
  /** GPU per-layer sub-scores and support levels over all captures (identity study §19; ADR 5 §7). */
  layers: GpuLayerSubScore[];
  totals: { checks: number; passed: number; failed: number };
  failures: AccuracyFailure[];
}

export interface AccuracyProfileReport {
  kind: 'devicelab-accuracy-report';
  schemaVersion: '1';
  weightsVersion: string;
  profile: {
    id: string;
    browser: string | null;
    gpu: { ref: string | null; record: string | null; recordClass: string | null; name: string | null } | null;
  };
  status: 'scored' | 'no-evidence';
  /** Why the profile has no evidence. */
  reason?: string;
  evaluations: AccuracyEvaluation[];
  /** Captures of the profile's card (or presenting it) that were not used, with the reason. */
  notUsed: { captureId: string; set: EvidenceSet; reason: string }[];
}

export interface AccuracyReportOptions {
  /** Count inferred expected values (delivery view). Default false (ADR 5 A1). */
  includeInferred?: boolean;
  /** Oldest capture kit whose workloads match the records' (older kits miss scenes and numerics). Default 0.2.0. */
  minKit?: string;
}

const CHROMIUM_BROWSERS = new Set(['chrome', 'chromium', 'edge', 'brave', 'opera', 'vivaldi']);

const kitAtLeast = (kit: string | undefined, min: string) => {
  if (!kit) return false;
  const a = kit.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
};

const lower = (s: string | null | undefined) => (typeof s === 'string' ? s.toLowerCase() : undefined);

/** The card the capture ran on (a source the profile cannot relabel when the kit records one). */
function hostDevice(c: CaptureInput): string | undefined {
  const m = c.doc.metadata;
  const host = m?.host?.gpu;
  if (host?.source === 'native' && host.pciDevice) return lower(host.pciDevice);
  // Captures without a profile switch report the host card through the browser.
  if (!m?.profile) return lower(host?.pciDevice ?? m?.gpu?.pciDevice);
  return lower(host?.pciDevice);
}

const presentedDevice = (c: CaptureInput) => lower(c.doc.metadata?.gpu?.pciDevice);

const EVALUATION_TEXT: Record<AccuracyEvaluationId, string> = {
  'profile-vs-device':
    "the profile's browser, unmodified, on a card of the profile's GPU model, compared with the profile's values: does the profile say what the real device shows",
  'devicelab-chromium-session':
    "devicelab's Chromium build presenting the profile's card, on a card of that model, compared with the profile's values: does a devicelab session show what the real device shows",
};

const AREA_NOT_MEASURED: Readonly<Record<AccuracyArea, string>> = {
  layout: 'not measured: no layout pages captured on real devices',
  apis: 'not measured: no comparable GPU layer A, C or E field',
  graphics: 'not measured: no comparable GPU layer B or render field',
  text: 'not measured: no typography pages captured on real devices',
  network: 'not measured: no network lab runs against the real browser',
  performance: 'not measured: no gating GPU layer D field (needs a reference measurement on the same model)',
  consistency: 'not measured: rules-engine findings are not wired as accuracy checks yet',
};

const AREA_BASIS: Partial<Record<AccuracyArea, string>> = {
  apis: 'GPU layers A (WebGL/WebGPU values), C (decision lists) and E (media support answers), one check per capture x field',
  graphics: 'GPU layers B (numeric probe hashes) and render (scene hashes), one check per capture x field',
  performance: 'GPU layer D microbenchmarks within ±15% of the reference measurement, one check per capture x field',
};

function failureOf(captureId: string, f: FieldResult): AccuracyFailure | null {
  const area = GPU_LAYER_ACCURACY_AREA[f.layer];
  if (!area) return null;
  const out: AccuracyFailure = { id: `${captureId}#${f.path}`, area, layer: f.layer, status: f.status };
  if (f.metric === 'hash') {
    if (f.expectedHash !== undefined) out.expected = { sha256: f.expectedHash };
    if (f.actualHash !== undefined && f.actualHash !== null) out.actual = { sha256: f.actualHash };
  } else {
    if (f.expected !== undefined) out.expected = display(f.expected);
    if (f.actual !== undefined) out.actual = display(f.actual);
  }
  if (f.missingItems?.length) out.missingItems = f.missingItems;
  if (f.extraItems?.length) out.extraItems = f.extraItems;
  if (f.relativeError !== undefined) out.reason = `relative error ${round(f.relativeError)}`;
  if (f.differingKeys?.length) out.reason = `differing keys: ${f.differingKeys.join(', ')}`;
  if (f.reason) out.reason = f.reason;
  return out;
}

function evaluate(
  id: AccuracyEvaluationId,
  profile: GpuCompareProfile,
  captures: readonly EvidenceCapture[],
  records: DatasetRecordsFile | undefined,
  sourceCaptureKits: Record<string, string>,
  options: AccuracyReportOptions,
): AccuracyEvaluation {
  const rep: GpuCompareReport = compareCaptures({
    captures: captures.map((c) => c.input),
    profile,
    ...(records ? { records } : {}),
    sourceCaptureKits,
  });
  const include = options.includeInferred === true;
  const checks = accuracyChecksFromGpuCompare(rep, { includeInferred: include });
  const withInferred = accuracyChecksFromGpuCompare(rep, { includeInferred: true });
  const withInformational = accuracyChecksFromGpuCompare(rep, { includeInferred: include, includeInformational: true });
  const notComparable = rep.captures.reduce(
    (n, c) => n + c.fields.filter((f) => f.status === 'not-comparable').length,
    0,
  );
  const score = accuracyScore(checks);
  const areaChecks = (a: AccuracyArea, cs: typeof checks) => cs.filter((c) => c.area === a).length;
  const failing = new Set(checks.filter((c) => !c.pass).map((c) => c.id));
  const failures: AccuracyFailure[] = [];
  for (const c of rep.captures) {
    for (const f of c.fields) {
      if (!failing.has(`${c.captureId}#${f.path}`)) continue;
      const x = failureOf(c.captureId, f);
      if (x) failures.push(x);
    }
  }
  const byId = new Map(captures.map((c) => [c.input.doc.captureId, c]));
  return {
    id,
    description: EVALUATION_TEXT[id],
    captures: rep.captures.map((c) => {
      const src = byId.get(c.captureId);
      const recordId = src?.input.doc.metadata?.profile?.recordId;
      return {
        captureId: c.captureId,
        set: src?.set ?? 'reference',
        browser: c.browser.name,
        browserVersion: c.browser.version,
        kit: c.kitVersion,
        ...(id === 'devicelab-chromium-session' && recordId ? { sessionProfileRecord: recordId } : {}),
      };
    }),
    score: score.score === null ? null : round(score.score, 2),
    partialScore: score.partialScore === null ? null : round(score.partialScore, 2),
    publishable: score.publishable,
    status: score.status,
    incompleteAreas: score.incompleteAreas,
    areas: score.areas.map((a) => {
      const measured = a.score !== null;
      const inferredLeftOut = areaChecks(a.area, withInferred) - (include ? a.checks : areaChecks(a.area, checks));
      return {
        area: a.area,
        weight: a.weight,
        measured,
        checks: a.checks,
        passed: a.passed,
        score: a.score === null ? null : round(a.score),
        interval: a.interval ? { lower: round(a.interval.lower), upper: round(a.interval.upper) } : null,
        gpuFieldCoverage:
          measured || inferredLeftOut > 0
            ? round(a.checks / Math.max(1, a.checks + Math.max(0, inferredLeftOut)))
            : null,
        basis: measured ? (AREA_BASIS[a.area] ?? 'measured') : AREA_NOT_MEASURED[a.area],
      };
    }),
    leftOut: {
      inferred: include ? 0 : withInferred.length - checks.length,
      informational: withInformational.length - checks.length,
      notComparable,
    },
    layers: gpuLayerSubScores(rep).map((s) => ({ ...s, ...(s.value === null ? {} : { value: round(s.value) }) })),
    totals: { checks: checks.length, passed: checks.length - failing.size, failed: failing.size },
    failures,
  };
}

/**
 * Accuracy of one profile against the real-hardware captures (ADR 5). `records` are every dataset records file; the
 * one that holds the profile GPU part's record is used for the record-only fields (B, render, D).
 */
export function accuracyReport(
  profile: AccuracyProfileInput,
  pool: readonly EvidenceCapture[],
  records: readonly DatasetRecordsFile[],
  options: AccuracyReportOptions = {},
): AccuracyProfileReport {
  const minKit = options.minKit ?? '0.2.0';
  const recordId = profile.gpu?.profile.gpu.record ?? undefined;
  let record: DatasetRecord | undefined;
  let recordsFile: DatasetRecordsFile | undefined;
  for (const f of records) {
    const r = f.records.find((x) => x.id === recordId);
    if (r) {
      record = r;
      recordsFile = f;
      break;
    }
  }
  const base: Omit<AccuracyProfileReport, 'status' | 'evaluations' | 'notUsed'> = {
    kind: 'devicelab-accuracy-report',
    schemaVersion: '1',
    weightsVersion: ACCURACY_WEIGHTS_VERSION,
    profile: {
      id: profile.id,
      browser: profile.browser ?? null,
      gpu: profile.gpu
        ? {
            ref: profile.gpu.ref ?? null,
            record: recordId ?? null,
            recordClass: record?.recordClass ?? null,
            name: record?.subject.name ?? null,
          }
        : null,
    },
  };
  if (!profile.gpu) {
    return {
      ...base,
      status: 'no-evidence',
      reason:
        'no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts',
      evaluations: [],
      notUsed: [],
    };
  }
  const device = lower(profile.gpu.pciDevice ?? record?.subject.pciDevice);
  const alternates = new Set([device, ...(record?.subject.pciDeviceAlternates ?? []).map(lower)].filter(Boolean));
  const chromiumFamily =
    profile.family === 'chromium' || (profile.browser !== undefined && CHROMIUM_BROWSERS.has(profile.browser));
  const sourceCaptureKits: Record<string, string> = {};
  for (const c of pool)
    if (c.input.doc.kit?.version) sourceCaptureKits[c.input.doc.captureId] = c.input.doc.kit.version;

  const unmodified: EvidenceCapture[] = [];
  const sessions: EvidenceCapture[] = [];
  const notUsed: AccuracyProfileReport['notUsed'] = [];
  for (const c of pool) {
    const doc = c.input.doc;
    const host = hostDevice(c.input);
    const onCard = host !== undefined && alternates.has(host);
    const presents = presentedDevice(c.input);
    const kit = doc.kit?.version;
    const browser = doc.metadata?.browser?.name;
    if (!onCard) {
      if (c.set === 'patched' && presents !== undefined && alternates.has(presents)) {
        notUsed.push({
          captureId: doc.captureId,
          set: c.set,
          reason: `devicelab Chromium presented this card on a host with another card (${host ?? 'unknown'}): no real device of this model was measured`,
        });
      }
      continue;
    }
    if (!kitAtLeast(kit, minKit)) {
      notUsed.push({
        captureId: doc.captureId,
        set: c.set,
        reason: `kit ${kit ?? 'unknown'} predates the records' scene and numerics workloads (kit ${minKit} or later needed); its missing scenes would count as failures`,
      });
      continue;
    }
    if (c.set === 'patched') {
      if (!chromiumFamily) {
        notUsed.push({
          captureId: doc.captureId,
          set: c.set,
          reason: 'devicelab Chromium does not run this browser family',
        });
      } else if (!doc.metadata?.profile) {
        notUsed.push({
          captureId: doc.captureId,
          set: c.set,
          reason: 'no profile switch: shows the build on the host, not a session presenting a profile',
        });
      } else if (presents !== undefined && !alternates.has(presents)) {
        notUsed.push({ captureId: doc.captureId, set: c.set, reason: `presents another card (${presents})` });
      } else {
        sessions.push(c);
      }
      continue;
    }
    if (browser !== profile.browser) {
      notUsed.push({
        captureId: doc.captureId,
        set: c.set,
        reason: `captured with ${browser ?? 'an unknown browser'}, not the profile's browser (${profile.browser ?? 'unknown'})`,
      });
      continue;
    }
    unmodified.push(c);
  }

  const evaluations: AccuracyEvaluation[] = [];
  if (unmodified.length)
    evaluations.push(
      evaluate('profile-vs-device', profile.gpu.profile, unmodified, recordsFile, sourceCaptureKits, options),
    );
  if (sessions.length)
    evaluations.push(
      evaluate('devicelab-chromium-session', profile.gpu.profile, sessions, recordsFile, sourceCaptureKits, options),
    );
  // A compare that finds the card is not the profile's model after all leaves no evidence.
  const scored = evaluations.filter((e) => e.totals.checks > 0);
  if (scored.length === 0) {
    const name = record?.subject.name ?? profile.gpu.ref ?? 'this GPU';
    const why =
      notUsed.length > 0
        ? `no usable capture on a ${name} host (${notUsed.length} capture(s) not used, listed with the reason)`
        : `no capture on a ${name} (${device ?? 'unknown device id'}) host`;
    return {
      ...base,
      status: 'no-evidence',
      reason: `${why}; the ${recordId ?? 'GPU'} record is ${record?.recordClass ?? 'unknown'}`,
      evaluations: [],
      notUsed,
    };
  }
  return { ...base, status: 'scored', evaluations: scored, notUsed };
}

/** The accuracy areas in weight-table order, for summaries. */
export const ACCURACY_AREAS = Object.keys(ACCURACY_WEIGHTS) as AccuracyArea[];
