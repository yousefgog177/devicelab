/**
 * The parity bar of docs/adr/0006-parity-score-and-parity-bar.md §3: the seven plan conditions with the ADR's
 * definitions (denominators, minimum suite sizes, per-directory floors, exclusion caps) and the ADR's conditions 8–10
 * (coverage, contract tests, stability over 3 nightly runs).
 *
 * Each condition has one of four statuses:
 * - `met` / `unmet`: evaluated on an input that satisfies the condition's definition.
 * - `not-measurable`: the input exists but does not satisfy the definition (a suite below its minimum size, realms
 *   missing, exclusions that cannot be bounded, too few runs). The measured values are shown and never presented
 *   as meeting the condition. One exception makes such a condition `unmet`: a 100% condition with a failing check
 *   that is part of its denominator cannot be met by measuring more.
 * - `not-measured`: no input; the note names the input the condition needs.
 *
 * A profile meets the bar only when all ten conditions are `met`. The parity score is not part of the bar.
 */
import { round } from './util.js';

/** The parity areas of ADR 6 §2 (the same keys as `PARITY_WEIGHTS`). */
type Area =
  | 'platform-surface'
  | 'profile-values'
  | 'css-layout'
  | 'rendering'
  | 'events-timing'
  | 'networking-storage'
  | 'media-devices'
  | 'developer-experience';

export type ParityBarConditionId =
  | 'probe'
  | 'wpt'
  | 'geometry'
  | 'screenshots'
  | 'events'
  | 'netlab'
  | 'high-severity-bugs'
  | 'coverage'
  | 'contract-tests'
  | 'stability';

export type ParityBarStatus = 'met' | 'unmet' | 'not-measurable' | 'not-measured';

/** One part of a condition's definition, with the measured value. `met` is null when it cannot be told. */
export interface ParityBarRequirement {
  id: string;
  requirement: string;
  value: number | boolean | string | null;
  met: boolean | null;
}

export interface ParityBarCondition {
  id: ParityBarConditionId;
  /** The ADR 6 condition number: 1–7 from the plans, 8–10 added by the ADR. */
  number: number;
  requirement: string;
  /** The headline value (a rate, a count, `1 of 3 runs`); null when not measured. */
  value: number | boolean | string | null;
  /** true only when `met`, false only when `unmet`, null otherwise. */
  met: boolean | null;
  status: ParityBarStatus;
  /** The parts of the definition that were checked, with their values. Empty when not measured. */
  requirements: ParityBarRequirement[];
  /** What the evaluation rests on, why the condition is not measurable, or the input it needs. */
  note: string;
}

export interface ParityBar {
  conditions: ParityBarCondition[];
  met: number;
  total: number;
  /** Every condition met: full mode becomes optional for the profile. */
  meetsBar: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// ADR 6 numbers
// ---------------------------------------------------------------------------------------------------------------

/** Condition 1: the realms of the (probe key × realm) denominator (plans/08 "Engines, profiles and terms"). */
export const PARITY_PROBE_REALMS = ['window', 'same-origin-iframe', 'cross-origin-iframe', 'worker'] as const;
/** Condition 1: the probe has at least 300 keys. */
export const PARITY_MIN_PROBE_KEYS = 300;
/** Condition 2: overall agreement. */
export const PARITY_WPT_MIN_AGREEMENT = 0.99;
/** Condition 2: flake-excluded subtests at most 2% of the scope; above that the condition is not measurable. */
export const PARITY_WPT_MAX_FLAKE_SHARE = 0.02;
/** Condition 2: retries of a disagreeing test before it counts (plans/08). */
export const PARITY_WPT_RETRIES = 2;
/** Condition 2: the directory floor where plans/05 gives no number. */
export const PARITY_WPT_DEFAULT_FLOOR = 0.97;
/** Condition 2: the v1.0 directories the scope must include. */
export const PARITY_WPT_REQUIRED_SCOPE = [
  'dom',
  'css/cssom',
  'css/cssom-view',
  'css/css-flexbox',
  'css/css-grid',
  'css/CSS2',
  'css/mediaqueries',
  'html/canvas',
] as const;
/** Condition 8: minimum coverage of every area. */
export const PARITY_MIN_AREA_COVERAGE = 0.9;
/** Condition 10: nightly runs before a release in which conditions 1–9 must hold. */
export const PARITY_STABILITY_RUNS = 3;

/**
 * The WPT directories devicelab can run, with their parity area and their plans/05 floor (ADR 6 §2 "Mapping WPT
 * directories to areas", the stand-in for `validation/wpt/scope.yaml`, which does not exist yet). The longest
 * matching prefix applies; a directory with no entry has no area and the 97% floor.
 */
export interface WptDirectoryRule {
  prefix: string;
  area: Area;
  floor: number;
  /** Where the area and floor come from. */
  basis: string;
}

export const WPT_DIRECTORY_RULES: readonly WptDirectoryRule[] = [
  { prefix: 'dom', area: 'platform-surface', floor: 0.99, basis: 'ADR 6 platform-surface row; plans/05 DOM ≥ 99%' },
  {
    prefix: 'domparsing',
    area: 'platform-surface',
    floor: 0.99,
    basis: 'plans/05 DOM paragraph (dom/, shadow-dom/, custom-elements/, domparsing/ ≥ 99%)',
  },
  {
    prefix: 'shadow-dom',
    area: 'platform-surface',
    floor: 0.99,
    basis: 'plans/05 DOM paragraph (dom/, shadow-dom/, custom-elements/, domparsing/ ≥ 99%)',
  },
  {
    prefix: 'custom-elements',
    area: 'platform-surface',
    floor: 0.99,
    basis: 'plans/05 DOM paragraph (dom/, shadow-dom/, custom-elements/, domparsing/ ≥ 99%)',
  },
  {
    prefix: 'html/syntax',
    area: 'platform-surface',
    floor: 0.99,
    basis: 'ADR 6 platform-surface row; plans/05 parser ≥ 99%',
  },
  {
    prefix: 'webidl',
    area: 'platform-surface',
    floor: PARITY_WPT_DEFAULT_FLOOR,
    basis: 'ADR 6 platform-surface row; no plans/05 number, so 97%',
  },
  {
    prefix: 'html/dom',
    area: 'platform-surface',
    floor: PARITY_WPT_DEFAULT_FLOOR,
    basis: 'nearest ADR 6 row (platform surface: interfaces and members); no plans/05 number, so 97%',
  },
  {
    prefix: 'encoding',
    area: 'platform-surface',
    floor: PARITY_WPT_DEFAULT_FLOOR,
    basis: 'nearest ADR 6 row (platform surface: the Encoding API interfaces); no plans/05 number, so 97%',
  },
  { prefix: 'css/cssom', area: 'css-layout', floor: 0.99, basis: 'ADR 6 css-layout row; plans/05 CSSOM ≥ 99%' },
  {
    prefix: 'css/cssom-view',
    area: 'css-layout',
    floor: 0.99,
    basis: 'ADR 6 css-layout row; plans/05 cssom-view ≥ 99%',
  },
  { prefix: 'css/css-flexbox', area: 'css-layout', floor: 0.99, basis: 'ADR 6 css-layout row; plans/05 layout ≥ 99%' },
  { prefix: 'css/css-grid', area: 'css-layout', floor: 0.99, basis: 'ADR 6 css-layout row; plans/05 layout ≥ 99%' },
  { prefix: 'css/CSS2', area: 'css-layout', floor: 0.99, basis: 'ADR 6 css-layout row; plans/05 layout ≥ 99%' },
  {
    prefix: 'css/mediaqueries',
    area: 'css-layout',
    floor: PARITY_WPT_DEFAULT_FLOOR,
    basis: 'ADR 6 css-layout row; no plans/05 number, so 97%',
  },
  { prefix: 'html/canvas', area: 'rendering', floor: 0.99, basis: 'ADR 6 rendering row; plans/05 html/canvas ≥ 99%' },
];

const under = (dir: string, prefix: string) => dir === prefix || dir.startsWith(`${prefix}/`);

/** The rule of a WPT directory (longest matching prefix), or null. */
export function wptDirectoryRule(directory: string): WptDirectoryRule | null {
  const d = directory.replace(/^\/+|\/+$/g, '');
  let best: WptDirectoryRule | null = null;
  for (const r of WPT_DIRECTORY_RULES)
    if (under(d, r.prefix) && (!best || r.prefix.length > best.prefix.length)) best = r;
  return best;
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------------------------

/** Condition 1: the probe comparison, lite against full. */
export interface ParityBarProbeInput {
  /** Probe keys defined (read back by at least one engine). */
  keys: number;
  /** Realms the keys were compared in. */
  realms: readonly string[];
  /** (key × realm) pairs compared in both engines. */
  checks: number;
  passed: number;
  /** Pairs defined but not compared (one engine did not read the value back). */
  notRun: number;
  /** Pairs left out as unstable in full mode (ADR 6 §1), listed in the report. */
  unstable?: number;
}

/** Condition 2: agreement on the included WPT directories. */
export interface ParityBarWptInput {
  /** The scope: the included directories (`dom`, `html/syntax`, ...). */
  include: readonly string[];
  /** Tests left out of the included directories by id (the scope is then incomplete). */
  exclude?: readonly string[];
  /** Compared subtest rows over the scope. */
  rows: { compared: number; agree: number };
  /** Agreement per included directory (aggregated over its sub-directories). */
  directories: readonly { directory: string; compared: number; agree: number }[];
  /** Retries of disagreeing tests (ADR 6: 2). */
  retries: number;
  /** Full-mode runs behind the stability baseline (1: no baseline). */
  fullModeStabilityRuns: number;
  /** Subtests left out as flaky; null when unknown (no stability baseline). */
  flakeExcluded: number | null;
}

/** Condition 9: the contract suite run on both engines. */
export interface ParityBarContractInput {
  total: number;
  /** Tests that pass on both engines. */
  passedBoth: number;
}

/** Condition 10: the runs the bar was evaluated in. */
export interface ParityBarStabilityInput {
  /** Nightly runs evaluated, this one included. */
  runs: number;
  /** Runs immediately before this one, in a row, in which conditions 1–9 were met. Default 0. */
  previousHeld?: number;
}

/**
 * Measured inputs of the parity bar. Each is undefined until its suite exists. The plain rate and flag fields
 * (`probeMatchRate`, `wptAgreement`, `geometryWithin1pxRate`, ...) are for complete suites that already satisfy the
 * ADR 6 definitions; the structured fields carry what is needed to check those definitions.
 */
export interface ParityBarInputs {
  probe?: ParityBarProbeInput;
  /** Share of probe values equal between lite and full mode over a complete probe. Bar: 100%. */
  probeMatchRate?: number;
  wpt?: ParityBarWptInput;
  /** Agreement with full mode over a complete, stable WPT scope. Bar: ≥ 99%. */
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
  /** Coverage C_a per area; null for an area whose defined checks are unknown, 0 for an area with no checks. */
  coverage?: Partial<Record<Area, number | null>>;
  contractTests?: ParityBarContractInput;
  stability?: ParityBarStabilityInput;
}

/** Why a condition is not measured, and the input it needs; callers can replace these (`notes`). */
export const PARITY_BAR_NEEDS: Readonly<Record<ParityBarConditionId, string>> = {
  probe: `not measured: needs the probe comparison, every probe key x realm (${PARITY_PROBE_REALMS.join(', ')}) with at least ${PARITY_MIN_PROBE_KEYS} keys`,
  wpt: 'not measured: needs web-platform-tests runs in both engines over the ADR 6 scope',
  geometry:
    'not measured: needs the reference suite (at least 300 applicable pages) and the geometry comparison of every capture.elements element',
  screenshots:
    'not measured: needs the reference suite and the screenshot comparators (pixelmatch, SSIM, FLIP), viewport and full page',
  events:
    'not measured: needs the 120-script event-order suite and the interaction step files, with the full-mode determinism filter',
  netlab: "not measured: needs the network lab scenarios run on both engines on the profile family's transport",
  'high-severity-bugs': 'not measured: needs an issue tracker with parity severity labels (plans/08 triage table)',
  coverage: 'not measured: needs the coverage C_a of every parity area',
  'contract-tests': 'not measured: needs a shared contract suite run on both engines',
  stability: 'not measured: needs the bar evaluated in each of the last 3 nightly runs before a release',
};

const REQUIREMENTS: Readonly<Record<ParityBarConditionId, [number, string]>> = {
  probe: [1, '100% of probe values match (every probe key x realm, at least 300 keys)'],
  wpt: [2, '≥ 99% WPT agreement with full mode, every included directory at or above its floor'],
  geometry: [3, 'geometry within 1 CSS px on ≥ 99.5% of reference elements, no page below 95%'],
  screenshots: [4, 'viewport and full-page screenshots within threshold on ≥ 98% of reference pages'],
  events: [5, 'identical event-order logs on 100% of the interaction suite'],
  netlab: [6, 'identical outcomes on every network lab scenario'],
  'high-severity-bugs': [7, 'no open high-severity parity bug'],
  coverage: [8, `every parity area has coverage C_a ≥ ${PARITY_MIN_AREA_COVERAGE}`],
  'contract-tests': [9, '100% of contract tests pass on both engines'],
  stability: [10, 'conditions 1–9 hold in each of the last 3 nightly runs before a release'],
};

// ---------------------------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------------------------

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

function condition(
  id: ParityBarConditionId,
  status: ParityBarStatus,
  value: ParityBarCondition['value'],
  requirements: ParityBarRequirement[],
  note: string,
): ParityBarCondition {
  const [number, requirement] = REQUIREMENTS[id];
  return {
    id,
    number,
    requirement,
    value,
    met: status === 'met' ? true : status === 'unmet' ? false : null,
    status,
    requirements,
    note,
  };
}

const notMeasured = (id: ParityBarConditionId, notes: Partial<Record<ParityBarConditionId, string>>) =>
  condition(id, 'not-measured', null, [], notes[id] ?? PARITY_BAR_NEEDS[id]);

/** A plan-number condition on a complete suite: a rate against its threshold. */
function rateCondition(id: ParityBarConditionId, value: number, threshold: number, what: string): ParityBarCondition {
  const met = value >= threshold;
  return condition(
    id,
    met ? 'met' : 'unmet',
    round(value),
    [{ id: 'rate', requirement: `${what} ≥ ${pct(threshold)}`, value: round(value), met }],
    'evaluated on the given rate over a complete suite',
  );
}

function flagCondition(id: ParityBarConditionId, value: boolean, what: string): ParityBarCondition {
  return condition(
    id,
    value ? 'met' : 'unmet',
    value,
    [{ id: 'identical', requirement: what, value, met: value }],
    'evaluated on the given result over a complete suite',
  );
}

function probeCondition(p: ParityBarProbeInput): ParityBarCondition {
  const rate = p.checks > 0 ? p.passed / p.checks : null;
  const missingRealms = PARITY_PROBE_REALMS.filter((r) => !p.realms.includes(r));
  const reqs: ParityBarRequirement[] = [
    {
      id: 'match',
      requirement: '100% of compared (key x realm) pairs equal',
      value: rate === null ? null : round(rate),
      met: rate === null ? null : p.passed === p.checks,
    },
    {
      id: 'keys',
      requirement: `at least ${PARITY_MIN_PROBE_KEYS} probe keys`,
      value: p.keys,
      met: p.keys >= PARITY_MIN_PROBE_KEYS,
    },
    {
      id: 'realms',
      requirement: `every realm: ${PARITY_PROBE_REALMS.join(', ')}`,
      value: `${PARITY_PROBE_REALMS.length - missingRealms.length} of ${PARITY_PROBE_REALMS.length} (${p.realms.join(', ') || 'none'})`,
      met: missingRealms.length === 0,
    },
    {
      id: 'not-run',
      requirement: 'every defined pair compared (nothing excluded but reviewed tolerances and unstable checks)',
      value: p.notRun,
      met: p.notRun === 0,
    },
  ];
  const failed = p.checks - p.passed;
  if (failed > 0) {
    return condition(
      'probe',
      'unmet',
      round(rate as number),
      reqs,
      `${failed} of ${p.checks} compared pairs differ; each is in the condition's denominator, so 100% cannot be reached by measuring more`,
    );
  }
  const short = reqs.filter((r) => r.met !== true && r.id !== 'match');
  if (p.checks === 0 || short.length) {
    return condition(
      'probe',
      'not-measurable',
      rate === null ? null : round(rate),
      reqs,
      `not measurable: ${[
        ...(p.checks === 0 ? ['no pair compared'] : []),
        ...(p.keys < PARITY_MIN_PROBE_KEYS ? [`${p.keys} keys, fewer than ${PARITY_MIN_PROBE_KEYS}`] : []),
        ...(missingRealms.length ? [`realms not probed: ${missingRealms.join(', ')}`] : []),
        ...(p.notRun ? [`${p.notRun} defined pairs not compared`] : []),
      ].join('; ')}`,
    );
  }
  return condition('probe', 'met', 1, reqs, `all ${p.checks} pairs equal`);
}

function wptCondition(w: ParityBarWptInput): ParityBarCondition {
  const overall = w.rows.compared > 0 ? w.rows.agree / w.rows.compared : null;
  const reqs: ParityBarRequirement[] = [
    {
      id: 'overall',
      requirement: `overall agreement ≥ ${pct(PARITY_WPT_MIN_AGREEMENT)}`,
      value: overall === null ? null : round(overall),
      met: overall === null ? null : overall >= PARITY_WPT_MIN_AGREEMENT,
    },
  ];
  for (const d of w.directories) {
    const floor = wptDirectoryRule(d.directory)?.floor ?? PARITY_WPT_DEFAULT_FLOOR;
    const a = d.compared > 0 ? d.agree / d.compared : null;
    reqs.push({
      id: `directory:${d.directory}`,
      requirement: `${d.directory}/ ≥ ${pct(floor)}`,
      value: a === null ? null : round(a),
      met: a === null ? null : a >= floor,
    });
  }
  const scope = w.include.map((d) => d.replace(/^\/+|\/+$/g, ''));
  const missing = PARITY_WPT_REQUIRED_SCOPE.filter((r) => !scope.some((s) => under(r, s)));
  const left = w.exclude ?? [];
  reqs.push({
    id: 'scope',
    requirement: `the scope includes the v1.0 directories (${PARITY_WPT_REQUIRED_SCOPE.map((d) => `${d}/`).join(', ')}), with no test left out`,
    value: [
      missing.length ? `missing ${missing.map((d) => `${d}/`).join(', ')}` : 'all included',
      ...(left.length ? [`left out: ids containing ${left.join(', ')}`] : []),
    ].join('; '),
    met: missing.length === 0 && left.length === 0,
  });
  reqs.push({
    id: 'retries',
    requirement: `disagreeing tests retried ${PARITY_WPT_RETRIES} times`,
    value: w.retries,
    met: w.retries >= PARITY_WPT_RETRIES,
  });
  const scopeRows = w.rows.compared + (w.flakeExcluded ?? 0);
  const flakeShare = w.flakeExcluded === null || scopeRows === 0 ? null : w.flakeExcluded / scopeRows;
  reqs.push({
    id: 'flakes',
    requirement: `full-mode-stable subtests only, flake exclusions ≤ ${pct(PARITY_WPT_MAX_FLAKE_SHARE)} of the scope`,
    value:
      flakeShare === null
        ? `unknown: ${w.fullModeStabilityRuns} full-mode run${w.fullModeStabilityRuns === 1 ? '' : 's'}, no stability baseline`
        : round(flakeShare),
    met: flakeShare === null ? null : flakeShare <= PARITY_WPT_MAX_FLAKE_SHARE,
  });
  const value = overall === null ? null : round(overall);
  const preconditions = reqs.filter((r) => ['scope', 'retries', 'flakes'].includes(r.id));
  const below = reqs.filter((r) => (r.id === 'overall' || r.id.startsWith('directory:')) && r.met === false);
  if (overall === null || preconditions.some((r) => r.met !== true)) {
    const why = [
      ...(overall === null ? ['no subtest compared'] : []),
      ...(missing.length
        ? [`scope lacks ${missing.length} of the ${PARITY_WPT_REQUIRED_SCOPE.length} v1.0 directories`]
        : []),
      ...(left.length ? [`tests left out of the scope (ids containing ${left.join(', ')})`] : []),
      ...(w.retries < PARITY_WPT_RETRIES ? [`${w.retries} retries (needs ${PARITY_WPT_RETRIES})`] : []),
      ...(flakeShare === null
        ? ['flake exclusions cannot be bounded without a full-mode stability baseline']
        : flakeShare > PARITY_WPT_MAX_FLAKE_SHARE
          ? [`flake exclusions ${pct(flakeShare)} of the scope`]
          : []),
    ];
    const shortfall = below.length
      ? `; on this run ${below.map((r) => `${r.id === 'overall' ? 'overall' : r.id.slice('directory:'.length)} ${pct(r.value as number)}`).join(', ')} ${below.length === 1 ? 'is' : 'are'} below the threshold`
      : '';
    return condition('wpt', 'not-measurable', value, reqs, `not measurable: ${why.join('; ')}${shortfall}`);
  }
  if (below.length) {
    return condition('wpt', 'unmet', value, reqs, `below the threshold: ${below.map((r) => r.requirement).join(', ')}`);
  }
  return condition('wpt', 'met', value, reqs, 'overall and every included directory at or above the threshold');
}

const AREAS: readonly Area[] = [
  'platform-surface',
  'profile-values',
  'css-layout',
  'rendering',
  'events-timing',
  'networking-storage',
  'media-devices',
  'developer-experience',
];

function coverageCondition(coverage: Partial<Record<Area, number | null>>): ParityBarCondition {
  const reqs: ParityBarRequirement[] = AREAS.map((a) => {
    const c = coverage[a];
    return {
      id: `area:${a}`,
      requirement: `${a} C_a ≥ ${PARITY_MIN_AREA_COVERAGE}`,
      value: c === undefined || c === null ? null : round(c),
      met: c === undefined || c === null ? null : c >= PARITY_MIN_AREA_COVERAGE,
    };
  });
  const ok = reqs.filter((r) => r.met === true).length;
  const value = `${ok} of ${AREAS.length} areas`;
  const low = reqs.filter((r) => r.met === false);
  if (low.length) {
    return condition(
      'coverage',
      'unmet',
      value,
      reqs,
      `coverage below ${PARITY_MIN_AREA_COVERAGE} (0 for an area with no checks): ${low.map((r) => r.id.slice(5)).join(', ')}`,
    );
  }
  if (ok < AREAS.length) {
    return condition(
      'coverage',
      'not-measurable',
      value,
      reqs,
      `not measurable: the defined checks are unknown for ${reqs
        .filter((r) => r.met === null)
        .map((r) => r.id.slice(5))
        .join(', ')}`,
    );
  }
  return condition('coverage', 'met', value, reqs, 'every area publishable');
}

function contractCondition(c: ParityBarContractInput): ParityBarCondition {
  const rate = c.total > 0 ? c.passedBoth / c.total : null;
  const reqs: ParityBarRequirement[] = [
    {
      id: 'pass',
      requirement: '100% of contract tests pass on both engines',
      value: rate === null ? null : round(rate),
      met: rate === null ? null : c.passedBoth === c.total,
    },
  ];
  if (rate === null)
    return condition('contract-tests', 'not-measurable', null, reqs, 'not measurable: no contract test');
  return condition(
    'contract-tests',
    c.passedBoth === c.total ? 'met' : 'unmet',
    round(rate),
    reqs,
    `${c.passedBoth} of ${c.total} pass on both engines`,
  );
}

function stabilityCondition(s: ParityBarStabilityInput, heldNow: boolean): ParityBarCondition {
  const runs = Math.min(s.runs, PARITY_STABILITY_RUNS);
  const consecutive = heldNow ? Math.min((s.previousHeld ?? 0) + 1, s.runs) : 0;
  const value = `${runs} of ${PARITY_STABILITY_RUNS} runs`;
  const reqs: ParityBarRequirement[] = [
    {
      id: 'runs',
      requirement: `${PARITY_STABILITY_RUNS} nightly runs evaluated`,
      value,
      met: s.runs >= PARITY_STABILITY_RUNS,
    },
    {
      id: 'held',
      requirement: `conditions 1–9 met in each of the last ${PARITY_STABILITY_RUNS} runs`,
      value: `${Math.min(consecutive, runs)} of ${runs} (this run: ${heldNow ? 'met' : 'not met'})`,
      met: s.runs >= PARITY_STABILITY_RUNS ? consecutive >= PARITY_STABILITY_RUNS : null,
    },
  ];
  if (s.runs < PARITY_STABILITY_RUNS) {
    return condition(
      'stability',
      'not-measurable',
      value,
      reqs,
      `not measurable: ${value}; conditions 1–9 ${heldNow ? 'are' : 'are not all'} met in this run`,
    );
  }
  const met = consecutive >= PARITY_STABILITY_RUNS;
  return condition(
    'stability',
    met ? 'met' : 'unmet',
    value,
    reqs,
    met ? 'conditions 1–9 met in each of the last 3 runs' : 'conditions 1–9 not met in each of the last 3 runs',
  );
}

/**
 * Evaluates the ten ADR 6 conditions. `notes` replaces the "not measured" note of a condition (for example to say
 * which run has no WPT input).
 */
export function parityBar(
  inputs: ParityBarInputs,
  notes: Partial<Record<ParityBarConditionId, string>> = {},
): ParityBar {
  const plan: ParityBarCondition[] = [
    inputs.probe
      ? probeCondition(inputs.probe)
      : inputs.probeMatchRate !== undefined
        ? rateCondition('probe', inputs.probeMatchRate, 1, 'probe values equal')
        : notMeasured('probe', notes),
    inputs.wpt
      ? wptCondition(inputs.wpt)
      : inputs.wptAgreement !== undefined
        ? rateCondition('wpt', inputs.wptAgreement, PARITY_WPT_MIN_AGREEMENT, 'WPT agreement')
        : notMeasured('wpt', notes),
    inputs.geometryWithin1pxRate !== undefined
      ? rateCondition('geometry', inputs.geometryWithin1pxRate, 0.995, 'elements within 1 CSS px')
      : notMeasured('geometry', notes),
    inputs.screenshotPassRate !== undefined
      ? rateCondition('screenshots', inputs.screenshotPassRate, 0.98, 'pages within threshold')
      : notMeasured('screenshots', notes),
    inputs.eventLogsIdentical !== undefined
      ? flagCondition('events', inputs.eventLogsIdentical, 'every event-order log identical')
      : notMeasured('events', notes),
    inputs.netlabIdentical !== undefined
      ? flagCondition('netlab', inputs.netlabIdentical, 'every scenario outcome identical')
      : notMeasured('netlab', notes),
    inputs.openHighSeverityParityBugs !== undefined
      ? condition(
          'high-severity-bugs',
          inputs.openHighSeverityParityBugs === 0 ? 'met' : 'unmet',
          inputs.openHighSeverityParityBugs,
          [
            {
              id: 'open',
              requirement: '0 open high-severity parity bugs',
              value: inputs.openHighSeverityParityBugs,
              met: inputs.openHighSeverityParityBugs === 0,
            },
          ],
          'evaluated on the given count',
        )
      : notMeasured('high-severity-bugs', notes),
  ];
  const conditions = [
    ...plan,
    inputs.coverage ? coverageCondition(inputs.coverage) : notMeasured('coverage', notes),
    inputs.contractTests ? contractCondition(inputs.contractTests) : notMeasured('contract-tests', notes),
  ];
  const heldNow = conditions.every((c) => c.status === 'met');
  conditions.push(inputs.stability ? stabilityCondition(inputs.stability, heldNow) : notMeasured('stability', notes));
  const met = conditions.filter((c) => c.status === 'met').length;
  return { conditions, met, total: conditions.length, meetsBar: met === conditions.length };
}

/** Counts of the four statuses, for summaries. */
export function parityBarCounts(bar: Pick<ParityBar, 'conditions'>): Record<ParityBarStatus, number> {
  const out: Record<ParityBarStatus, number> = { met: 0, unmet: 0, 'not-measurable': 0, 'not-measured': 0 };
  for (const c of bar.conditions) out[c.status]++;
  return out;
}
