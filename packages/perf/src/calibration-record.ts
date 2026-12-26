/**
 * Host calibration records (plans/07-performance.md A2 "Calibration records"): the devicelab CPU suite's scores on
 * one host, in one browser, with the plan's repetition policy (one warm-up pass discarded, at least 5 measured passes,
 * up to 10 while a category's coefficient of variation is above 3%) and a bootstrap 95% interval of each category's
 * median. The record holds no machine-identifying details: no host name, user name, serial number, path or user-data
 * directory. CPU model, core count, OS family and version, architecture and rounded memory size are kept, because the
 * plan's recalibration triggers depend on them.
 *
 * `CALIBRATION_RECORD_JSON_SCHEMA` is the record's JSON Schema (draft 2020-12); `validateCalibrationRecord` checks a
 * value against that same schema object, so the two cannot drift apart.
 */
import { BOOTSTRAP_DEFAULTS, type BootstrapOptions, bootstrapMedian } from './bootstrap.js';
import {
  type CategoryWeights,
  CPU_CATEGORIES,
  type CpuCategory,
  coefficientOfVariation,
  DEFAULT_COMBINED_WEIGHTS,
  median,
  REPETITION_POLICY,
} from './calibration.js';
import { CPU_SUITE_ID, CPU_SUITE_VERSION, CPU_SUITE_WORKLOADS, passScores, type WorkloadSample } from './cpu-suite.js';

export const CALIBRATION_RECORD_SCHEMA = 'devicelab.cpu-calibration/1';

export type CategoryVerdict = 'accept' | 'noisy-host';

export interface RepetitionPolicy {
  warmUpRuns: number;
  minRuns: number;
  maxRuns: number;
  maxCv: number;
}

export interface CategoryResult {
  /** Category score of each measured pass (warm-up excluded), higher is better. */
  runs: number[];
  /** Scores of the discarded warm-up passes. */
  warmUp: number[];
  median: number;
  /** Bootstrap 95% interval of the median. */
  ci95: [number, number];
  /** Interval width relative to the median: `(upper - lower) / median`. */
  ci95RelWidth: number;
  cv: number;
  /** `accept`: CV within the policy; `noisy-host`: still above it at the maximum run count (plans/07 A2 step 3). */
  verdict: CategoryVerdict;
}

export interface WorkloadResult {
  category: CpuCategory;
  units: number;
  /** Median time of the measured passes, ms. */
  medianMs: number;
  cv: number;
  /** Checksum of the first measured pass; `deterministic` is true when every pass (warm-up too) gave the same one. */
  checksum: number;
  deterministic: boolean;
}

export interface CalibrationHost {
  /** CPU model string as the OS reports it (`os.cpus()[0].model`), trimmed. */
  cpu: string;
  logicalProcessors: number;
  arch: string;
  /** `windows-10.0.26300`, `linux-6.12.0`, `macos-24.1.0`. */
  os: string;
  /** Installed memory, rounded to whole GiB. */
  memoryGB: number;
}

export interface CalibrationBrowser {
  /** `edge`, `chrome`, `chromium`, `brave`, or `unknown`. */
  name: string;
  /** Full version from CDP `Browser.getVersion` (`159.0.4402.78`). */
  version: string;
  /** CDP product string (`Edg/159.0.4402.78`, `HeadlessChrome/...`). */
  product: string;
  headless: boolean;
}

export interface CalibrationRecord {
  schema: typeof CALIBRATION_RECORD_SCHEMA;
  suite: {
    id: typeof CPU_SUITE_ID;
    version: number;
    scale: number;
    weights: CategoryWeights;
    /** How a category score is formed. */
    scoring: 'geomean-throughput';
  };
  host: CalibrationHost;
  browser: CalibrationBrowser;
  engine: 'full';
  /** Shaping in effect while the suite ran: none for a calibration, a CDP rate for a closed-loop verification. */
  shaping: { mechanism: 'none' } | { mechanism: 'cdp:Emulation.setCPUThrottlingRate'; rate: number };
  policy: RepetitionPolicy;
  bootstrap: { resamples: number; confidence: number; seed: number };
  categories: Record<CpuCategory, CategoryResult>;
  /** Weighted geometric mean of the category medians (ADR 0005 A6 weights). */
  combined: { score: number; ci95: [number, number] };
  workloads: Record<string, WorkloadResult>;
  /**
   * Host CPU busy share (all logical processors, 0..1): `busyBefore` over the second before the browser starts
   * (competing load), `busyAfter` over half a second after the suite, with the browser idle.
   */
  load: { busyBefore: number; busyAfter: number };
  measuredPasses: number;
  durationMs: number;
  createdAt: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Aggregation (pure)
// ---------------------------------------------------------------------------------------------------------------

/** Category verdict under a repetition policy: plans/07 A2 step 3 (`runVerdict`) with the policy as a parameter. */
export function categoryVerdict(
  runs: readonly number[],
  policy: RepetitionPolicy = REPETITION_POLICY,
): 'accept' | 'repeat' | 'noisy-host' {
  if (runs.length < policy.minRuns) return 'repeat';
  if (coefficientOfVariation(runs) <= policy.maxCv) return 'accept';
  return runs.length >= policy.maxRuns ? 'noisy-host' : 'repeat';
}

/** Whether the runner should measure another pass: some category still says `repeat`. */
export function needsAnotherPass(passes: readonly WorkloadSample[][], policy: RepetitionPolicy): boolean {
  const measured = passes.slice(policy.warmUpRuns);
  if (measured.length >= policy.maxRuns) return false;
  if (measured.length < policy.minRuns) return true;
  const scores = measured.map(passScores);
  return CPU_CATEGORIES.some(
    (c) =>
      categoryVerdict(
        scores.map((s) => s[c]),
        policy,
      ) === 'repeat',
  );
}

export interface RecordInput {
  host: CalibrationHost;
  browser: CalibrationBrowser;
  scale: number;
  /** Every pass in order, warm-up passes first. */
  passes: WorkloadSample[][];
  policy?: RepetitionPolicy;
  bootstrap?: BootstrapOptions;
  weights?: CategoryWeights;
  shapingRate?: number;
  load: { busyBefore: number; busyAfter: number };
  durationMs: number;
  createdAt: string;
}

const round = (v: number, digits = 6): number => Number(v.toPrecision(digits));

/** Builds a calibration record from raw suite passes (scoring, medians, CV, bootstrap intervals, verdicts). */
export function buildCalibrationRecord(input: RecordInput): CalibrationRecord {
  const policy = input.policy ?? { ...REPETITION_POLICY };
  const weights = input.weights ?? { ...DEFAULT_COMBINED_WEIGHTS };
  const boot = { ...BOOTSTRAP_DEFAULTS, ...input.bootstrap };
  const warm = input.passes.slice(0, policy.warmUpRuns);
  const measured = input.passes.slice(policy.warmUpRuns);
  if (measured.length < 2) throw new RangeError(`need at least 2 measured passes, got ${measured.length}`);
  const warmScores = warm.map(passScores);
  const scores = measured.map(passScores);

  const categories = {} as Record<CpuCategory, CategoryResult>;
  for (const c of CPU_CATEGORIES) {
    const runs = scores.map((s) => s[c]);
    const ci = bootstrapMedian(runs, boot);
    const m = median(runs);
    const v = categoryVerdict(runs, policy);
    categories[c] = {
      runs: runs.map((r) => round(r)),
      warmUp: warmScores.map((s) => round(s[c])),
      median: round(m),
      ci95: [round(ci.lower), round(ci.upper)],
      ci95RelWidth: round((ci.upper - ci.lower) / m, 4),
      cv: round(coefficientOfVariation(runs), 4),
      verdict: v === 'accept' ? 'accept' : 'noisy-host',
    };
  }

  // Combined score: weighted geometric mean of the category medians, bootstrapped per pass (each measured pass's
  // three category scores stay together, so the interval keeps their correlation).
  const passCombined = scores.map((s) => weightedGeomean(s, weights));
  const combinedCi = bootstrapMedian(passCombined, boot);
  const combinedScore = weightedGeomean(
    {
      dom: median(scores.map((s) => s.dom)),
      js: median(scores.map((s) => s.js)),
      graphics: median(scores.map((s) => s.graphics)),
    },
    weights,
  );

  const workloads: Record<string, WorkloadResult> = {};
  for (const w of CPU_SUITE_WORKLOADS) {
    const ms = measured.map((p) => p.find((s) => s.id === w.id)?.ms ?? Number.NaN);
    const all = input.passes.map((p) => p.find((s) => s.id === w.id)?.checksum);
    const first = measured[0]?.find((s) => s.id === w.id);
    workloads[w.id] = {
      category: w.category,
      units: first?.units ?? 0,
      medianMs: round(median(ms), 5),
      cv: round(coefficientOfVariation(ms), 4),
      checksum: first?.checksum ?? 0,
      deterministic: all.every((c) => c === all[0]),
    };
  }

  return {
    schema: CALIBRATION_RECORD_SCHEMA,
    suite: { id: CPU_SUITE_ID, version: CPU_SUITE_VERSION, scale: input.scale, weights, scoring: 'geomean-throughput' },
    host: input.host,
    browser: input.browser,
    engine: 'full',
    shaping:
      input.shapingRate !== undefined && input.shapingRate !== 1
        ? { mechanism: 'cdp:Emulation.setCPUThrottlingRate', rate: input.shapingRate }
        : { mechanism: 'none' },
    policy,
    bootstrap: { resamples: boot.resamples, confidence: boot.confidence, seed: boot.seed },
    categories,
    combined: { score: round(combinedScore), ci95: [round(combinedCi.lower), round(combinedCi.upper)] },
    workloads,
    load: { busyBefore: round(input.load.busyBefore, 3), busyAfter: round(input.load.busyAfter, 3) },
    measuredPasses: measured.length,
    durationMs: Math.round(input.durationMs),
    createdAt: input.createdAt,
  };
}

function weightedGeomean(s: Readonly<Record<CpuCategory, number>>, w: Readonly<CategoryWeights>): number {
  let sw = 0;
  let sl = 0;
  for (const c of CPU_CATEGORIES) {
    sw += w[c];
    sl += w[c] * Math.log(s[c]);
  }
  return Math.exp(sl / sw);
}

// ---------------------------------------------------------------------------------------------------------------
// JSON Schema and validation
// ---------------------------------------------------------------------------------------------------------------

type JsonSchema = Readonly<Record<string, unknown>>;

const posNum = { type: 'number', exclusiveMinimum: 0 } as const;
const unit = { type: 'number', minimum: 0, maximum: 1 } as const;
const interval = { type: 'array', items: posNum, minItems: 2, maxItems: 2 } as const;
const weightsSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...CPU_CATEGORIES],
  properties: {
    dom: { type: 'number', minimum: 0 },
    js: { type: 'number', minimum: 0 },
    graphics: { type: 'number', minimum: 0 },
  },
} as const;
const categorySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['runs', 'warmUp', 'median', 'ci95', 'ci95RelWidth', 'cv', 'verdict'],
  properties: {
    runs: { type: 'array', items: posNum, minItems: 2 },
    warmUp: { type: 'array', items: posNum },
    median: posNum,
    ci95: interval,
    ci95RelWidth: { type: 'number', minimum: 0 },
    cv: { type: 'number', minimum: 0 },
    verdict: { enum: ['accept', 'noisy-host'] },
  },
} as const;

/** JSON Schema (draft 2020-12) of a calibration record. Host objects admit only the listed, non-identifying keys. */
export const CALIBRATION_RECORD_JSON_SCHEMA: JsonSchema = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://devicelab.dev/schema/cpu-calibration-1.json',
  title: 'devicelab CPU calibration record',
  description:
    'Host scores of the devicelab CPU suite in one browser (plans/07-performance.md A2). Holds no host name, user name, serial number or path.',
  type: 'object',
  additionalProperties: false,
  required: [
    'schema',
    'suite',
    'host',
    'browser',
    'engine',
    'shaping',
    'policy',
    'bootstrap',
    'categories',
    'combined',
    'workloads',
    'load',
    'measuredPasses',
    'durationMs',
    'createdAt',
  ],
  properties: {
    schema: { const: CALIBRATION_RECORD_SCHEMA },
    suite: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'version', 'scale', 'weights', 'scoring'],
      properties: {
        id: { const: CPU_SUITE_ID },
        version: { type: 'integer', minimum: 1 },
        scale: posNum,
        weights: weightsSchema,
        scoring: { const: 'geomean-throughput' },
      },
    },
    host: {
      type: 'object',
      additionalProperties: false,
      required: ['cpu', 'logicalProcessors', 'arch', 'os', 'memoryGB'],
      properties: {
        cpu: { type: 'string', minLength: 1, maxLength: 128 },
        logicalProcessors: { type: 'integer', minimum: 1 },
        arch: { type: 'string', pattern: '^[a-z0-9_]+$' },
        os: { type: 'string', pattern: '^(windows|linux|macos|other)-[0-9A-Za-z._-]+$' },
        memoryGB: { type: 'integer', minimum: 0 },
      },
    },
    browser: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'version', 'product', 'headless'],
      properties: {
        name: { enum: ['edge', 'chrome', 'chromium', 'brave', 'unknown'] },
        version: { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)*$' },
        product: { type: 'string', maxLength: 64 },
        headless: { type: 'boolean' },
      },
    },
    engine: { const: 'full' },
    shaping: {
      type: 'object',
      additionalProperties: false,
      required: ['mechanism'],
      properties: {
        mechanism: { enum: ['none', 'cdp:Emulation.setCPUThrottlingRate'] },
        rate: { type: 'number', minimum: 1 },
      },
    },
    policy: {
      type: 'object',
      additionalProperties: false,
      required: ['warmUpRuns', 'minRuns', 'maxRuns', 'maxCv'],
      properties: {
        warmUpRuns: { type: 'integer', minimum: 0 },
        minRuns: { type: 'integer', minimum: 2 },
        maxRuns: { type: 'integer', minimum: 2 },
        maxCv: posNum,
      },
    },
    bootstrap: {
      type: 'object',
      additionalProperties: false,
      required: ['resamples', 'confidence', 'seed'],
      properties: {
        resamples: { type: 'integer', minimum: 1 },
        confidence: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
        seed: { type: 'number' },
      },
    },
    categories: {
      type: 'object',
      additionalProperties: false,
      required: [...CPU_CATEGORIES],
      properties: { dom: categorySchema, js: categorySchema, graphics: categorySchema },
    },
    combined: {
      type: 'object',
      additionalProperties: false,
      required: ['score', 'ci95'],
      properties: { score: posNum, ci95: interval },
    },
    workloads: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['category', 'units', 'medianMs', 'cv', 'checksum', 'deterministic'],
        properties: {
          category: { enum: [...CPU_CATEGORIES] },
          units: { type: 'integer', minimum: 1 },
          medianMs: posNum,
          cv: { type: 'number', minimum: 0 },
          checksum: { type: 'integer', minimum: 0 },
          deterministic: { type: 'boolean' },
        },
      },
    },
    load: {
      type: 'object',
      additionalProperties: false,
      required: ['busyBefore', 'busyAfter'],
      properties: { busyBefore: unit, busyAfter: unit },
    },
    measuredPasses: { type: 'integer', minimum: 2 },
    durationMs: { type: 'integer', minimum: 0 },
    createdAt: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$' },
  },
});

/**
 * Validates `value` against a JSON Schema using the subset the devicelab perf schemas use: `type` (object, array,
 * string, number, integer, boolean), `const`, `enum`, `required`, `properties`, `additionalProperties` (false or a
 * schema), `items`, `minItems`, `maxItems`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`,
 * `minLength`, `maxLength`, `pattern`. Returns JSON-pointer-style error strings (empty when valid).
 */
export function validateAgainstSchema(schema: JsonSchema, value: unknown, at = ''): string[] {
  const errors: string[] = [];
  const where = at || '/';
  if ('const' in schema && value !== schema.const) errors.push(`${where}: must be ${JSON.stringify(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value as never)) {
    errors.push(`${where}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`);
  }
  const type = schema.type as string | undefined;
  if (type !== undefined && !typeMatches(type, value)) {
    errors.push(`${where}: must be ${type}`);
    return errors;
  }
  if (typeof value === 'number') {
    const n = (k: string) => schema[k] as number | undefined;
    if (n('minimum') !== undefined && value < (n('minimum') as number))
      errors.push(`${where}: must be >= ${n('minimum')}`);
    if (n('maximum') !== undefined && value > (n('maximum') as number))
      errors.push(`${where}: must be <= ${n('maximum')}`);
    if (n('exclusiveMinimum') !== undefined && value <= (n('exclusiveMinimum') as number))
      errors.push(`${where}: must be > ${n('exclusiveMinimum')}`);
    if (n('exclusiveMaximum') !== undefined && value >= (n('exclusiveMaximum') as number))
      errors.push(`${where}: must be < ${n('exclusiveMaximum')}`);
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) errors.push(`${where}: too short`);
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) errors.push(`${where}: too long`);
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${where}: does not match ${schema.pattern}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems)
      errors.push(`${where}: needs at least ${schema.minItems} items`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems)
      errors.push(`${where}: allows at most ${schema.maxItems} items`);
    if (isSchema(schema.items)) {
      value.forEach((v, i) => {
        errors.push(...validateAgainstSchema(schema.items as JsonSchema, v, `${at}/${i}`));
      });
    }
  }
  if (isPlainObject(value)) {
    const props = (isSchema(schema.properties) ? schema.properties : {}) as Record<string, JsonSchema>;
    for (const k of (schema.required as string[] | undefined) ?? []) {
      if (!(k in value)) errors.push(`${at}/${k}: required`);
    }
    for (const [k, v] of Object.entries(value)) {
      const p = props[k];
      if (p) errors.push(...validateAgainstSchema(p, v, `${at}/${k}`));
      else if (schema.additionalProperties === false) errors.push(`${at}/${k}: not allowed`);
      else if (isSchema(schema.additionalProperties))
        errors.push(...validateAgainstSchema(schema.additionalProperties as JsonSchema, v, `${at}/${k}`));
    }
  }
  return errors;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isSchema(v: unknown): v is JsonSchema {
  return isPlainObject(v);
}
function typeMatches(type: string, v: unknown): boolean {
  switch (type) {
    case 'object':
      return isPlainObject(v);
    case 'array':
      return Array.isArray(v);
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'boolean':
      return typeof v === 'boolean';
    default:
      return false;
  }
}

export interface RecordValidation {
  ok: boolean;
  errors: string[];
}

/**
 * Validates a calibration record: the JSON Schema, plus the checks a schema cannot express (interval order, the
 * suite version this build understands, every suite workload present, a rate only on a CDP-shaped record).
 */
export function validateCalibrationRecord(value: unknown): RecordValidation {
  const errors = validateAgainstSchema(CALIBRATION_RECORD_JSON_SCHEMA, value);
  if (errors.length === 0) {
    const r = value as CalibrationRecord;
    for (const c of CPU_CATEGORIES) {
      const ci = r.categories[c].ci95;
      if (ci[0] > ci[1]) errors.push(`/categories/${c}/ci95: lower bound above upper bound`);
      if (r.categories[c].runs.length !== r.measuredPasses)
        errors.push(
          `/categories/${c}/runs: ${r.categories[c].runs.length} runs, measuredPasses is ${r.measuredPasses}`,
        );
    }
    if (r.combined.ci95[0] > r.combined.ci95[1]) errors.push('/combined/ci95: lower bound above upper bound');
    for (const w of CPU_SUITE_WORKLOADS) {
      if (r.suite.version === CPU_SUITE_VERSION && !(w.id in r.workloads)) errors.push(`/workloads/${w.id}: required`);
    }
    if (r.shaping.mechanism === 'none' && 'rate' in r.shaping) errors.push('/shaping/rate: only with a CDP mechanism');
    if (r.shaping.mechanism !== 'none' && !('rate' in r.shaping)) errors.push('/shaping/rate: required');
  }
  return { ok: errors.length === 0, errors };
}

/** Parses and validates a record; throws a `TypeError` listing the problems. */
export function parseCalibrationRecord(value: unknown): CalibrationRecord {
  const v = validateCalibrationRecord(value);
  if (!v.ok) throw new TypeError(`invalid calibration record:\n  ${v.errors.slice(0, 20).join('\n  ')}`);
  return value as CalibrationRecord;
}
