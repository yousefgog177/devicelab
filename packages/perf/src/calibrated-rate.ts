/**
 * From a host calibration record and a target CPU's benchmark evidence to a throttle rate (plans/07-performance.md A2
 * steps 4 to 6), with a bootstrap interval and the ADR 0010 status the planner should expect.
 *
 * A rate is `score_host / score_target` on the same benchmark, so the two scores must share units. Two kinds of
 * target evidence are accepted, and nothing else:
 *
 * 1. `suite`: the devicelab CPU suite (same id and version as the record) run on the target device itself. The host
 *    side is the record's measured runs; the rate is `median(host runs) / target score`.
 * 2. `public`: a published benchmark (Speedometer 3, JetStream, MotionMark, Geekbench, ...) that lists scores for
 *    both the target CPU and this host's CPU model from the same source. The rate is
 *    `public host score / public target score`; the record's own suite scores do not enter the rate (they are not on
 *    the public benchmark's scale), but its noise verdict still gates the category and its medians give the score the
 *    shaped session should reach on the suite (`expectedShapedScore`), which a verification run can check.
 *
 * A category with no such evidence gets no rate: nothing is extrapolated from clocks, core counts or model names. With
 * no usable category the result is `unsupported` / `no-evidence`, as before calibration existed.
 *
 * Status (ADR 0010 section 2): `close` needs "a measured bound of the target on a named corpus". Here that means all
 * three categories from suite runs measured on the device, in the record's browser, plus a closed-loop verification
 * record (the suite re-run under shaping at this rate) whose category medians land within ±15% of the target
 * (plans/07 A5). Anything less is `approximate`, with the reason that kept it from `close`. Besides missing
 * evidence, these keep a rate from `close`: target suite runs at another workload scale or from another browser, a
 * host record taken with a shortened repetition policy (`devicelab perf calibrate --quick`), workloads whose checksums
 * changed between passes, and a host that was busy before the suite started.
 */
import type { Reason, ReasonCode } from '@devicelab/schema';
import { BOOTSTRAP_DEFAULTS, type BootstrapOptions, mulberry32, quantileSorted } from './bootstrap.js';
import {
  ACCEPTANCE_TOLERANCE,
  type CategoryWeights,
  CPU_CATEGORIES,
  type CpuCategory,
  DEFAULT_COMBINED_WEIGHTS,
  median,
  REPETITION_POLICY,
  withinTolerance,
} from './calibration.js';
import { type CalibrationRecord, validateAgainstSchema } from './calibration-record.js';
import { CPU_SUITE_ID, CPU_SUITE_VERSION } from './cpu-suite.js';

export const CPU_EVIDENCE_SCHEMA = 'devicelab.cpu-evidence/1';
/** Benchmark id of the devicelab suite in evidence entries: `devicelab-cpu-suite/1`. */
export const SUITE_BENCHMARK = `${CPU_SUITE_ID}/${CPU_SUITE_VERSION}`;

/** A benchmark score: higher is better. `runs` (measured runs) or `ci95` give its spread when published. */
export interface BenchmarkScore {
  score: number;
  runs?: number[];
  ci95?: [number, number];
}

export interface CpuEvidenceEntry {
  category: CpuCategory;
  /** `devicelab-cpu-suite/<version>` or the public benchmark's name (`speedometer3`, `jetstream2`, ...). */
  benchmark: string;
  /** `measured`: run on the physical target by devicelab; `public`: published by a third party. */
  basis: 'measured' | 'public';
  /** Citation: URL, dataset name or device-farm run id. */
  source: string;
  /** Browser the target score was taken in: `edge-159`, `chrome-131`. */
  browser?: string;
  /** Suite entries: the workload `scale` the target runs used (scores are compared at the same scale). */
  scale?: number;
  device?: string;
  date?: string;
  target: BenchmarkScore;
  /** Public entries: the same benchmark and source's score for the host CPU model the record names. */
  host?: BenchmarkScore & { cpu: string };
}

export interface CpuEvidence {
  schema: typeof CPU_EVIDENCE_SCHEMA;
  /** Target CPU part id (`intel-core-i7-1165g7`). */
  cpu: string;
  entries: CpuEvidenceEntry[];
}

const scoreSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['score'],
  properties: {
    score: { type: 'number', exclusiveMinimum: 0 },
    runs: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 2 },
    ci95: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 2, maxItems: 2 },
  },
} as const;

/** JSON Schema (draft 2020-12) of target CPU benchmark evidence. */
export const CPU_EVIDENCE_JSON_SCHEMA = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://devicelab.dev/schema/cpu-evidence-1.json',
  title: 'devicelab target CPU benchmark evidence',
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'cpu', 'entries'],
  properties: {
    schema: { const: CPU_EVIDENCE_SCHEMA },
    cpu: { type: 'string', minLength: 1 },
    entries: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['category', 'benchmark', 'basis', 'source', 'target'],
        properties: {
          category: { enum: [...CPU_CATEGORIES] },
          benchmark: { type: 'string', minLength: 1 },
          basis: { enum: ['measured', 'public'] },
          source: { type: 'string', minLength: 1 },
          browser: { type: 'string' },
          scale: { type: 'number', exclusiveMinimum: 0 },
          device: { type: 'string' },
          date: { type: 'string' },
          target: scoreSchema,
          host: {
            ...scoreSchema,
            required: ['score', 'cpu'],
            properties: { ...scoreSchema.properties, cpu: { type: 'string', minLength: 1 } },
          },
        },
      },
    },
  },
});

export function validateCpuEvidence(value: unknown): { ok: boolean; errors: string[] } {
  const errors = validateAgainstSchema(CPU_EVIDENCE_JSON_SCHEMA, value);
  if (errors.length === 0) {
    (value as CpuEvidence).entries.forEach((e, i) => {
      for (const [side, s] of [
        ['target', e.target],
        ['host', e.host],
      ] as const) {
        if (s?.ci95 && s.ci95[0] > s.ci95[1]) errors.push(`/entries/${i}/${side}/ci95: lower bound above upper bound`);
      }
      if (e.benchmark !== SUITE_BENCHMARK && !e.benchmark.startsWith(`${CPU_SUITE_ID}/`) && !e.host) {
        errors.push(`/entries/${i}/host: required for a public benchmark (the host CPU's score on the same benchmark)`);
      }
    });
  }
  return { ok: errors.length === 0, errors };
}

export function parseCpuEvidence(value: unknown): CpuEvidence {
  const v = validateCpuEvidence(value);
  if (!v.ok) throw new TypeError(`invalid CPU evidence:\n  ${v.errors.slice(0, 20).join('\n  ')}`);
  return value as CpuEvidence;
}

// ---------------------------------------------------------------------------------------------------------------

export type RateMethod = 'suite-measured' | 'public-ratio';

export interface CategoryRate {
  category: CpuCategory;
  method: RateMethod;
  benchmark: string;
  basis: 'measured' | 'public';
  source: string;
  rate: number;
  /** Bootstrap interval of the rate; null when neither side publishes a spread. */
  interval: [number, number] | null;
  /** Which sides' spread the interval covers. */
  intervalCovers: 'host+target' | 'host' | 'target' | 'none';
  /** Suite score the shaped session should reach in this category: host median / rate. */
  expectedShapedScore: number;
}

export interface SkippedCategory {
  category: CpuCategory;
  code: ReasonCode;
  detail: string;
}

export interface VerificationResult {
  rate: number;
  categories: Partial<Record<CpuCategory, { shaped: number; target: number; errorPct: number; within: boolean }>>;
  within: boolean;
}

interface Common {
  categories: Partial<Record<CpuCategory, CategoryRate>>;
  skipped: SkippedCategory[];
  record: { suite: string; host: string; browser: string; createdAt: string };
}

export type CalibratedRate =
  | (Common & { status: 'unsupported'; reason: Reason })
  | (Common & {
      status: 'close' | 'approximate';
      /** Weighted geometric mean of the category rates used (weights renormalised over those categories). */
      rate: number;
      interval: [number, number] | null;
      confidence: number;
      weights: CategoryWeights;
      reason?: Reason;
      verification?: VerificationResult;
      notes: string[];
    });

export interface DeriveOptions {
  weights?: CategoryWeights;
  bootstrap?: BootstrapOptions;
  /** The suite re-run under shaping (plans/07 A2 step 5): needed for `close`. */
  verification?: CalibrationRecord;
  /** The profile's browser; a record from another browser or major version is `approximate` / `version-mismatch`. */
  profileBrowser?: { name: string; major?: number };
}

/**
 * Normalises a CPU model string for matching: `12th Gen Intel(R) Core(TM) i9-12900KF` ~ `Intel Core i9-12900KF`,
 * `Intel(R) Core(TM) i7-1165G7 CPU @ 2.80GHz` ~ `intel core i7-1165g7`.
 */
export function normaliseCpuModel(s: string): string {
  return s
    .toLowerCase()
    .replace(/\((r|tm|c)\)/g, ' ')
    .replace(/\b\d+(st|nd|rd|th) gen\b/g, ' ')
    .replace(/\b(processor|cpu|with radeon graphics|\d+-core)\b/g, ' ')
    .replace(/@.*$/, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const major = (v: string): number | undefined => {
  const m = /^(\d+)/.exec(v);
  return m ? Number(m[1]) : undefined;
};

/** `edge-159` style tag of a record's browser. */
export function browserTag(r: Pick<CalibrationRecord, 'browser'>): string {
  return `${r.browser.name}-${major(r.browser.version) ?? r.browser.version}`;
}

/** Standard normal draw (Box-Muller) from a uniform PRNG. */
function normal(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

const Z95 = 1.959964;

/** A sampler for one side of a rate: resampled runs, a log-normal draw from a published ci95, or a fixed point. */
interface Side {
  point: number;
  spread: boolean;
  draw(rand: () => number): number;
}

function side(s: BenchmarkScore): Side {
  if (s.runs && s.runs.length >= 2) {
    const runs = s.runs;
    return {
      point: s.score,
      spread: true,
      draw: (rand) => {
        const r = new Array<number>(runs.length);
        for (let i = 0; i < runs.length; i++) r[i] = runs[Math.floor(rand() * runs.length)] as number;
        // Centre the replicate on the stated score (a published score may be a mean, not the runs' median).
        return median(r) * (s.score / median(runs));
      },
    };
  }
  if (s.ci95) {
    const sigma = (Math.log(s.ci95[1]) - Math.log(s.ci95[0])) / (2 * Z95);
    return { point: s.score, spread: sigma > 0, draw: (rand) => s.score * Math.exp(sigma * normal(rand)) };
  }
  return { point: s.score, spread: false, draw: () => s.score };
}

function hostSuiteSide(record: CalibrationRecord, c: CpuCategory): Side {
  const cat = record.categories[c];
  return side({ score: cat.median, runs: cat.runs });
}

/**
 * Host CPU busy share above which the host is not "quiet" (plans/07 A2 step 2: "no competing load"), sampled over all
 * logical processors in the second before the suite starts.
 */
export const QUIET_HOST_MAX_BUSY = 0.15;

/** The ways a record's repetition policy falls short of plans/07 A2 step 3 (empty when it meets it). */
export function weakerPolicy(p: CalibrationRecord['policy']): string[] {
  const out: string[] = [];
  if (p.warmUpRuns < REPETITION_POLICY.warmUpRuns) out.push(`${p.warmUpRuns} warm-up runs`);
  if (p.minRuns < REPETITION_POLICY.minRuns) out.push(`at least ${p.minRuns} runs`);
  if (p.maxRuns < REPETITION_POLICY.maxRuns) out.push(`at most ${p.maxRuns} runs`);
  if (p.maxCv > REPETITION_POLICY.maxCv) out.push(`CV limit ${(p.maxCv * 100).toFixed(1)}%`);
  return out;
}

function reasonFor(code: ReasonCode, detail: string): Reason {
  return { code, detail };
}

/**
 * Derives the calibrated throttle rate for one host record and one target CPU. Pure and deterministic (seeded
 * bootstrap). `evidence` undefined means the target CPU part has no benchmark data.
 */
export function deriveCalibratedRate(
  record: CalibrationRecord,
  evidence: CpuEvidence | undefined,
  opts: DeriveOptions = {},
): CalibratedRate {
  const boot = { ...BOOTSTRAP_DEFAULTS, ...opts.bootstrap };
  const baseWeights = opts.weights ?? DEFAULT_COMBINED_WEIGHTS;
  const recordRef = {
    suite: `${record.suite.id}/${record.suite.version}@scale${record.suite.scale}`,
    host: record.host.cpu,
    browser: browserTag(record),
    createdAt: record.createdAt,
  };
  const skipped: SkippedCategory[] = [];
  const categories: Partial<Record<CpuCategory, CategoryRate>> = {};
  const sides: Partial<Record<CpuCategory, { host: Side; target: Side }>> = {};

  if (record.shaping.mechanism !== 'none') {
    return {
      status: 'unsupported',
      reason: reasonFor('unknown-input', 'the record was measured under shaping; calibrate an unshaped host'),
      categories,
      skipped,
      record: recordRef,
    };
  }
  if (!evidence || evidence.entries.length === 0) {
    return {
      status: 'unsupported',
      reason: reasonFor(
        'no-evidence',
        `target CPU${evidence ? ` ${evidence.cpu}` : ''} has no benchmark scores (measured on the device or public); no rate is derived`,
      ),
      categories,
      skipped: CPU_CATEGORIES.map((c) => ({ category: c, code: 'no-evidence', detail: 'no target score' })),
      record: recordRef,
    };
  }

  const hostModel = normaliseCpuModel(record.host.cpu);
  for (const c of CPU_CATEGORIES) {
    const candidates = evidence.entries.filter((e) => e.category === c);
    if (candidates.length === 0) {
      skipped.push({ category: c, code: 'no-evidence', detail: 'no target score in this category' });
      continue;
    }
    if (record.categories[c].verdict === 'noisy-host') {
      skipped.push({
        category: c,
        code: 'host-limited',
        detail: `host is noisy in ${c}: CV ${(record.categories[c].cv * 100).toFixed(1)}% above ${(record.policy.maxCv * 100).toFixed(0)}% after ${record.measuredPasses} runs (plans/07 A2 step 3)`,
      });
      continue;
    }
    const suite = candidates.find((e) => e.benchmark === SUITE_BENCHMARK);
    const suiteOther = candidates.find(
      (e) => e.benchmark !== SUITE_BENCHMARK && e.benchmark.startsWith(`${CPU_SUITE_ID}/`),
    );
    const pub = candidates.find(
      (e) => !e.benchmark.startsWith(`${CPU_SUITE_ID}/`) && e.host && normaliseCpuModel(e.host.cpu) === hostModel,
    );
    if (suite && suite.target.score > 0 && (suite.basis === 'measured' || !pub)) {
      const host = hostSuiteSide(record, c);
      const target = side(suite.target);
      sides[c] = { host, target };
      categories[c] = {
        category: c,
        method: 'suite-measured',
        benchmark: suite.benchmark,
        basis: suite.basis,
        source: suite.source,
        rate: host.point / target.point,
        interval: null,
        intervalCovers:
          host.spread && target.spread ? 'host+target' : host.spread ? 'host' : target.spread ? 'target' : 'none',
        expectedShapedScore: target.point,
      };
      continue;
    }
    if (pub?.host) {
      const host = side(pub.host);
      const target = side(pub.target);
      sides[c] = { host, target };
      const rate = host.point / target.point;
      categories[c] = {
        category: c,
        method: 'public-ratio',
        benchmark: pub.benchmark,
        basis: pub.basis,
        source: pub.source,
        rate,
        interval: null,
        intervalCovers:
          host.spread && target.spread ? 'host+target' : host.spread ? 'host' : target.spread ? 'target' : 'none',
        expectedShapedScore: record.categories[c].median / rate,
      };
      continue;
    }
    if (suiteOther) {
      skipped.push({
        category: c,
        code: 'version-mismatch',
        detail: `target score is from ${suiteOther.benchmark}; the record is ${SUITE_BENCHMARK} (scores of different suite versions are not comparable)`,
      });
      continue;
    }
    const hostCpus = candidates.flatMap((e) => (e.host ? [e.host.cpu] : []));
    skipped.push({
      category: c,
      code: 'no-evidence',
      detail: hostCpus.length
        ? `public scores name host CPU ${hostCpus.join(', ')}, the record's host is ${record.host.cpu}: no common benchmark`
        : 'public target score has no host score on the same benchmark',
    });
  }

  const used = CPU_CATEGORIES.filter((c) => categories[c] !== undefined);
  if (used.length === 0) {
    const first = skipped.find((s) => s.code !== 'no-evidence') ?? skipped[0];
    return {
      status: 'unsupported',
      reason: reasonFor(first?.code ?? 'no-evidence', skipped.map((s) => `${s.category}: ${s.detail}`).join('; ')),
      categories,
      skipped,
      record: recordRef,
    };
  }

  // Weights renormalised over the categories that have a rate.
  const weights: CategoryWeights = { dom: 0, js: 0, graphics: 0 };
  for (const c of used) weights[c] = baseWeights[c];
  const sumW = used.reduce((a, c) => a + weights[c], 0);
  if (!(sumW > 0)) throw new RangeError('the categories with a rate all have weight 0');
  const geomean = (rates: Partial<Record<CpuCategory, number>>): number =>
    Math.exp(used.reduce((a, c) => a + weights[c] * Math.log(rates[c] as number), 0) / sumW);
  const rate = geomean(Object.fromEntries(used.map((c) => [c, (categories[c] as CategoryRate).rate])));

  // Joint bootstrap: each replicate draws every used category's host and target side, then the combined rate.
  const rand = mulberry32(boot.seed);
  const reps: Record<CpuCategory, number[]> = { dom: [], js: [], graphics: [] };
  const combinedReps: number[] = [];
  for (let i = 0; i < boot.resamples; i++) {
    const r: Partial<Record<CpuCategory, number>> = {};
    for (const c of used) {
      const s = sides[c] as { host: Side; target: Side };
      r[c] = s.host.draw(rand) / s.target.draw(rand);
      reps[c].push(r[c] as number);
    }
    combinedReps.push(geomean(r));
  }
  const alpha = (1 - boot.confidence) / 2;
  const bounds = (xs: number[]): [number, number] => {
    xs.sort((a, b) => a - b);
    return [quantileSorted(xs, alpha), quantileSorted(xs, 1 - alpha)];
  };
  for (const c of used) {
    const cat = categories[c] as CategoryRate;
    if (cat.intervalCovers !== 'none') cat.interval = bounds(reps[c]);
  }
  const anyUnknown = used.some((c) => (categories[c] as CategoryRate).intervalCovers === 'none');
  const interval = anyUnknown ? null : bounds(combinedReps);

  // Status.
  const notes: string[] = [];
  const blockers: Array<{ code: ReasonCode; detail: string }> = [];
  const missing = CPU_CATEGORIES.filter((c) => !used.includes(c));
  if (missing.length) {
    blockers.push({
      code: 'no-evidence',
      detail: `no rate for ${missing.join(', ')}; combined over ${used.join(', ')}`,
    });
  }
  const publicCats = used.filter((c) => (categories[c] as CategoryRate).basis === 'public');
  if (publicCats.length) {
    blockers.push({
      code: 'no-evidence',
      detail: `${publicCats.join(', ')} from public benchmark data, not measured on the device in this browser`,
    });
  }
  for (const c of used) {
    const cat = categories[c] as CategoryRate;
    if (cat.intervalCovers === 'host') notes.push(`${c}: target spread not published; interval covers host runs only`);
    if (cat.intervalCovers === 'target') notes.push(`${c}: host spread not published; interval covers the target only`);
    if (cat.intervalCovers === 'none') notes.push(`${c}: neither score publishes a spread; no interval`);
  }
  const suiteEntries = evidence.entries.filter((e) => e.benchmark === SUITE_BENCHMARK && used.includes(e.category));
  const tag = browserTag(record);
  const otherBrowser = suiteEntries.find((e) => e.browser !== undefined && e.browser !== tag);
  if (otherBrowser) {
    blockers.push({
      code: 'version-mismatch',
      detail: `target suite runs are from ${otherBrowser.browser}, the host record is ${tag}`,
    });
  } else if (suiteEntries.some((e) => e.browser === undefined)) {
    blockers.push({ code: 'no-evidence', detail: 'target suite runs do not name their browser' });
  }
  const suiteUsed = used.filter((c) => (categories[c] as CategoryRate).method === 'suite-measured');
  const scaleOff = suiteEntries.filter(
    (e) => suiteUsed.includes(e.category) && e.scale !== undefined && e.scale !== record.suite.scale,
  );
  if (scaleOff.length) {
    blockers.push({
      code: 'version-mismatch',
      detail: `target suite runs used scale ${[...new Set(scaleOff.map((e) => e.scale))].join(', ')}, the host record scale ${record.suite.scale}`,
    });
  } else if (suiteEntries.some((e) => suiteUsed.includes(e.category) && e.scale === undefined)) {
    notes.push(`target suite runs do not name their scale; assumed ${record.suite.scale} as in the host record`);
  }
  const weaker = weakerPolicy(record.policy);
  if (weaker.length) {
    blockers.push({
      code: 'no-evidence',
      detail: `host record used a shortened repetition policy (${weaker.join(', ')}; plans/07 A2 step 3 asks for 1 warm-up, 5 to 10 runs, CV 3%)`,
    });
  }
  const unstable = Object.entries(record.workloads)
    .filter(([, w]) => used.includes(w.category) && !w.deterministic)
    .map(([id]) => id);
  if (unstable.length) {
    blockers.push({
      code: 'unknown-input',
      detail: `workloads gave different checksums across passes (${unstable.join(', ')}): the passes did not do the same work`,
    });
  }
  if (record.load.busyBefore > QUIET_HOST_MAX_BUSY) {
    blockers.push({
      code: 'host-limited',
      detail: `host was ${(record.load.busyBefore * 100).toFixed(0)}% busy before the suite (quiet means at most ${QUIET_HOST_MAX_BUSY * 100}%, plans/07 A2 step 2)`,
    });
  }
  if (opts.profileBrowser) {
    const pb = opts.profileBrowser;
    const rm = major(record.browser.version);
    if (pb.name !== record.browser.name || (pb.major !== undefined && pb.major !== rm)) {
      blockers.push({
        code: 'version-mismatch',
        detail: `record measured in ${tag}, profile browser is ${pb.name}${pb.major !== undefined ? `-${pb.major}` : ''}`,
      });
    }
  }

  let verification: VerificationResult | undefined;
  if (opts.verification) {
    verification = verify(record, opts.verification, categories, rate);
    if (!verification.within) {
      const off = Object.entries(verification.categories)
        .filter(([, v]) => v && !v.within)
        .map(([c, v]) => `${c} ${v?.errorPct.toFixed(1)}%`);
      blockers.push({
        code: verification.rate === 0 ? 'unknown-input' : 'readback-mismatch',
        detail:
          verification.rate === 0
            ? 'verification record does not match the calibration (suite, scale, browser or shaping)'
            : `shaped suite scores outside ±${ACCEPTANCE_TOLERANCE * 100}% of the target: ${off.join(', ') || `rate ${verification.rate} is not the derived rate`}`,
      });
    }
  } else {
    blockers.push({
      code: 'no-evidence',
      detail: 'no closed-loop verification run under shaping (plans/07 A2 step 5)',
    });
  }

  const order: ReasonCode[] = ['version-mismatch', 'readback-mismatch', 'unknown-input', 'host-limited', 'no-evidence'];
  blockers.sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code));
  const top = blockers[0];
  return {
    status: top ? 'approximate' : 'close',
    rate,
    interval,
    confidence: boot.confidence,
    weights,
    ...(top ? { reason: reasonFor(top.code, blockers.map((b) => b.detail).join('; ')) } : {}),
    ...(verification ? { verification } : {}),
    notes,
    categories,
    skipped,
    record: recordRef,
  };
}

/**
 * Closed-loop check (plans/07 A2 step 5, A5): the verification record is the same suite, scale and browser run under
 * CDP throttling at (within 5% of) the derived rate; each category's shaped median must land within ±15% of the
 * expected shaped score (the target's score in suite units).
 */
export function verify(
  record: CalibrationRecord,
  shaped: CalibrationRecord,
  categories: Partial<Record<CpuCategory, CategoryRate>>,
  rate: number,
): VerificationResult {
  const compatible =
    shaped.shaping.mechanism !== 'none' &&
    shaped.suite.id === record.suite.id &&
    shaped.suite.version === record.suite.version &&
    shaped.suite.scale === record.suite.scale &&
    browserTag(shaped) === browserTag(record) &&
    normaliseCpuModel(shaped.host.cpu) === normaliseCpuModel(record.host.cpu);
  if (!compatible || shaped.shaping.mechanism === 'none') return { rate: 0, categories: {}, within: false };
  const shapedRate = shaped.shaping.rate;
  const out: VerificationResult = { rate: shapedRate, categories: {}, within: true };
  if (Math.abs(shapedRate / rate - 1) > 0.05) out.within = false;
  for (const c of CPU_CATEGORIES) {
    const cat = categories[c];
    if (!cat) continue;
    const t = withinTolerance(shaped.categories[c].median, cat.expectedShapedScore, ACCEPTANCE_TOLERANCE);
    out.categories[c] = {
      shaped: shaped.categories[c].median,
      target: cat.expectedShapedScore,
      errorPct: t.errorPct,
      within: t.within,
    };
    if (!t.within || shaped.categories[c].verdict === 'noisy-host') out.within = false;
  }
  return out;
}
