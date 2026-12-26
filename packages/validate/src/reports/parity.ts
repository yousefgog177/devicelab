/**
 * The parity report of one profile: lite mode against full mode, from the applied reports the two engines produce for
 * the same profile (docs/adr/0006-parity-score-and-parity-bar.md; plans/08 "The parity score").
 *
 * What two applied reports can measure today, per ADR 6 §2:
 * - `profile-values`: one check per probe key × realm. A key is a report field that carries a profile value and that
 *   at least one engine read back in the page (`observed`); the check passes when both engines observed the same
 *   value (exact, canonical JSON). Only the window realm is probed today, so every check is `<field>@window`.
 * - `developer-experience`, report parity only (ADR 6 §2 "Report parity"): one check per report subject in either
 *   report; it passes when both engines report the subject with the same `requested` value. `status`, `mechanism`
 *   and `evidence` differ by design and are not compared.
 *
 * - WPT agreement (`options.wpt`, a `reports/wpt/wpt-report.json` of the same profile): one check per compared
 *   subtest (ADR 6 §2 check unit), in the area of its directory (`WPT_DIRECTORY_RULES`: `dom/`, `webidl/`,
 *   `html/syntax/` and the other L1 directories are platform surface, CSS directories CSS and layout, `html/canvas/`
 *   rendering). The check passes when both engines gave the subtest the same normalised status.
 *
 * Every other area has no input, so it is reported as not measured: its score is null, never 0 or 100.
 *
 * Full-mode baseline (ADR 6 §1): with a second full-mode report of the same profile, a check whose full-mode value
 * differs between the two runs is excluded and listed.
 *
 * The parity bar (ADR 6 §3, `parityBar`): condition 1 from the probe values, condition 2 from the WPT agreement,
 * condition 8 from the areas' coverage, condition 10 from this single run ("1 of 3 runs"); the others are not
 * measured and name the input they need.
 */
import {
  PARITY_WPT_DEFAULT_FLOOR,
  type ParityBarConditionId,
  type ParityBarRequirement,
  type ParityBarStatus,
  type ParityBarWptInput,
  parityBarCounts,
  wptDirectoryRule,
} from '../parity-bar.js';
import {
  type Check,
  PARITY_AREA_CHECKS,
  PARITY_WEIGHTS,
  PARITY_WEIGHTS_VERSION,
  type ParityArea,
  type ParityBar,
  type ParityResult,
  parityScore,
} from '../scores.js';
import { canon, round } from '../util.js';

/** The part of a report entry the parity report reads (an applied report entry, ADR 0010). */
export interface ParityReportEntry {
  requested: unknown;
  observed?: unknown;
  status: string;
  basis: string;
  verifiedBy?: readonly string[] | undefined;
  reason?: { code: string } | undefined;
}

/** The part of an applied report document (`devicelab` `AppliedReportDocument`) the parity report reads. */
export interface ParityReportInput {
  phase: string;
  profile: { id: string; hash: string };
  engine: {
    kind: 'full' | 'lite';
    browser: { name: string; version: string; build?: string | undefined; product?: string | undefined };
  };
  entries: Readonly<Record<string, ParityReportEntry>>;
}

export type ParityCheckKind = 'probe-value' | 'report-subject';

export interface ParityFieldResult {
  /** Check id: `<field>@window` for probe values, the subject for report checks. */
  id: string;
  field: string;
  area: ParityArea;
  kind: ParityCheckKind;
  pass: boolean;
  lite?: unknown;
  full?: unknown;
  /** Why a check failed, or how it was compared. */
  note?: string;
}

export interface ParityExclusion {
  id: string;
  area: ParityArea;
  reason: string;
}

export interface ParityAreaReport {
  area: ParityArea;
  weight: number;
  /** What the area checks (plans/08 table). */
  checksWhat: string;
  measured: boolean;
  checks: number;
  passed: number;
  /** Q_a in [0, 1]; null when not measured. */
  score: number | null;
  /** Checks run / checks defined; null when not measured. */
  coverage: number | null;
  interval: { lower: number; upper: number } | null;
  /** How the area was measured, or why it was not. */
  basis: string;
}

export interface ParityBarConditionReport {
  id: ParityBarConditionId;
  /** ADR 6 condition number (1–7 from the plans, 8–10 added by the ADR). */
  number: number;
  requirement: string;
  value: number | boolean | string | null;
  met: boolean | null;
  status: ParityBarStatus;
  /** The parts of the ADR 6 definition that were checked, with their values. */
  requirements: ParityBarRequirement[];
  /** What the evaluation rests on, why the condition is not measurable, or the input it needs. */
  note: string;
}

/**
 * The part of a WPT report (`@devicelab/wpt` `WptReportDocument`, `reports/wpt/wpt-report.json`) the parity report
 * reads.
 */
export interface ParityWptInput {
  generated: string;
  wpt: { revision: string | null; checkout: readonly string[] };
  subset: {
    include: readonly string[];
    filter?: readonly string[] | undefined;
    exclude?: readonly string[] | undefined;
    excludeReason?: string | undefined;
  };
  profile: string;
  engines: readonly {
    engine: 'lite' | 'full';
    label: string;
    browser?: { name: string; version: string } | undefined;
  }[];
  /** How the run was made; reports without it are one run with no retries and no stability baseline. */
  protocol?: { runsPerEngine: number; retries: number; fullModeStabilityRuns: number } | undefined;
  summary: {
    tests: { discovered: number; skipped: number; compared: number; liteNotRun: number; fullNotRun: number };
    rows: { compared: number; agree: number };
    agreement: number | null;
    directories: readonly { directory: string; compared: number; agree: number }[];
  };
}

/** One included WPT directory in the parity report: its rows, agreement, area and floor. */
export interface ParityWptDirectory {
  directory: string;
  area: ParityArea | null;
  floor: number;
  /** Where the area and floor come from. */
  basis: string;
  compared: number;
  agree: number;
  agreement: number | null;
  meetsFloor: boolean | null;
}

/** The WPT input of a parity report. */
export interface ParityWptSummary {
  source: string;
  generated: string;
  revision: string | null;
  profile: string;
  full: string;
  lite: string;
  include: string[];
  /** Tests left out by id, with the reason. */
  exclude: { ids: string[]; reason: string | null } | null;
  protocol: { runsPerEngine: number; retries: number; fullModeStabilityRuns: number };
  tests: ParityWptInput['summary']['tests'];
  rows: { compared: number; agree: number };
  agreement: number | null;
  directories: ParityWptDirectory[];
}

export interface EngineParityReport {
  kind: 'devicelab-parity-report';
  schemaVersion: '1';
  weightsVersion: string;
  profile: { id: string; hash: string };
  engines: {
    lite: { phase: string };
    full: { phase: string; browser: { name: string; version: string; build: string | null } };
  };
  /** Whether a second full-mode run was compared to filter unstable checks (ADR 6 §1). */
  fullModeStabilityFilter: boolean;
  /** The WPT agreement of this profile, when a WPT report of it was given; null otherwise. */
  wpt: ParityWptSummary | null;
  /** P(p) when every area has checks (never today), else null. */
  score: number | null;
  /** 100·Σ v·Q / Σ v over the measured areas: an indicator only, never the published score (ADR 5 §4). */
  partialScore: number | null;
  publishable: boolean;
  status: 'complete' | 'incomplete';
  areas: ParityAreaReport[];
  notMeasured: ParityArea[];
  bar: {
    meetsBar: boolean;
    met: number;
    total: number;
    counts: Record<ParityBarStatus, number>;
    conditions: ParityBarConditionReport[];
  };
  totals: { checks: number; passed: number; failed: number; excluded: number };
  failures: ParityFieldResult[];
  excluded: ParityExclusion[];
  fields: ParityFieldResult[];
}

export interface ParityReportOptions {
  /** A second full-mode report of the same profile: checks whose full-mode value differs are excluded (ADR 6 §1). */
  fullRepeat?: ParityReportInput;
  /**
   * Report subjects whose `requested` is a description of what the engine plans rather than a profile value: only
   * the subject's presence is compared. Default `DESCRIPTIVE_REQUESTED`.
   */
  descriptiveRequested?: ReadonlySet<string>;
  bootstrap?: { resamples?: number; seed?: number };
  /** The WPT report of the same profile and full-mode browser (bar condition 2 and its areas' checks). */
  wpt?: ParityWptInput;
  /** Where `wpt` was read from, for the report (default `reports/wpt/wpt-report.json`). */
  wptSource?: string;
  /** Why no WPT report is given, for bar condition 2's note. */
  wptUnavailable?: string;
}

/**
 * Report fields whose `requested` describes the engine's plan (the automation protocol, the generated User-Agent,
 * the WebGPU, GPU-decision and video plans), not a profile value; packages/devicelab/test/engine-parity.test.ts
 * treats the same set the same way.
 */
export const DESCRIPTIVE_REQUESTED: ReadonlySet<string> = new Set([
  'automation.protocol',
  'browser.userAgent',
  'gpu.webgpu',
  'gpu.decisions',
  'gpu.video',
]);

/** Fields that are not profile values: the session and the automation record. */
const isProfileField = (field: string, e: ParityReportEntry | undefined) =>
  field !== 'session' && !field.startsWith('automation.') && e !== undefined && e.basis !== 'none';

/**
 * Fields whose read-back holds more than the profile value in one engine: only the named part is compared. Full
 * mode's keyboard read-back carries the page's layout map (`layoutMap`, what `navigator.keyboard.getLayoutMap()`
 * returns) and the browser's own map (`browserLayoutMap`); lite has only the page's.
 */
export const COMPARED_PART: Readonly<Record<string, string>> = { 'input.keyboardLayout': 'layoutMap' };

/**
 * The comparable form of an observed value. Two rules: a field in `COMPARED_PART` compares that part of both
 * values when both have it; and when one engine observed a plain string and the other an object that carries the
 * same reading as `string` (lite reads the User-Agent through `navigator.userAgentData` and keeps the string next
 * to it), the strings are compared.
 */
function comparable(a: unknown, b: unknown, field?: string): [unknown, unknown] {
  const part = field === undefined ? undefined : COMPARED_PART[field];
  if (part !== undefined) {
    const get = (v: unknown) =>
      typeof v === 'object' && v !== null && part in v ? (v as Record<string, unknown>)[part] : undefined;
    if (get(a) !== undefined && get(b) !== undefined) return [get(a), get(b)];
  }
  const str = (v: unknown) =>
    typeof v === 'object' && v !== null && typeof (v as { string?: unknown }).string === 'string'
      ? (v as { string: string }).string
      : undefined;
  if (typeof a === 'string' && str(b) !== undefined) return [a, str(b)];
  if (typeof b === 'string' && str(a) !== undefined) return [str(a), b];
  return [a, b];
}

const AREA_BASIS: Readonly<Record<ParityArea, string>> = {
  'platform-surface':
    'not measured: no platform-surface probe runs in full mode (lite reports its own feature gating only), and no WPT report of this profile',
  'profile-values': '',
  'css-layout': 'not measured: no reference suite, computed-style or geometry comparison, and no WPT CSS directory run',
  rendering: 'not measured: no screenshot, Canvas, WebGL or WebGPU comparison between the engines',
  'events-timing': 'not measured: no event-order suite or performance-entry comparison',
  'networking-storage': 'not measured: no network lab scenarios or storage suites run on both engines',
  'media-devices': 'not measured: no media or device contract tests run on both engines',
  'developer-experience': '',
};

/** The other components of an area that WPT checks enter (ADR 6 §2), named when only WPT is measured. */
const WPT_AREA_REST: Partial<Record<ParityArea, string>> = {
  'platform-surface': 'the platform-surface probe (globals, members, descriptors, CSS feature queries) is not measured',
  'css-layout': 'computed styles and geometry on the reference suite are not measured',
  rendering: 'screenshots and the scene library are not measured',
};

/** Bar notes for the conditions this report cannot evaluate: the input each needs. */
const BAR_NOTES: Partial<Record<ParityBarConditionId, string>> = {
  geometry: 'not measured: no reference suite (needs at least 300 applicable pages with capture.elements geometry)',
  screenshots: 'not measured: no reference suite or screenshot comparators (pixelmatch, SSIM, FLIP)',
  events: 'not measured: no event-order suite (120 interaction scripts) or interaction step files',
  netlab: "not measured: no network lab scenarios run on both engines on the profile family's transport",
  'high-severity-bugs': 'not measured: no issue tracker with parity severity labels',
  'contract-tests': 'not measured: no shared contract suite runs on both engines (full-mode tests exist per package)',
};

/** The included directory a WPT report directory belongs to: the longest include entry it is under, else one under it. */
function includeOf(directory: string, include: readonly string[]): string | null {
  const under = (d: string, p: string) => d === p || d.startsWith(`${p}/`);
  let best: string | null = null;
  for (const i of include) if (under(directory, i) && (!best || i.length > best.length)) best = i;
  return best ?? include.find((i) => under(i, directory)) ?? null;
}

/**
 * The WPT input of the parity report: rows per included directory (the report's per-directory numbers aggregated
 * under the include list), each with its area and plans/05 floor (`WPT_DIRECTORY_RULES`).
 */
export function wptParitySummary(doc: ParityWptInput, source = 'reports/wpt/wpt-report.json'): ParityWptSummary {
  const include = doc.subset.include.map((d) => d.replace(/^\/+|\/+$/g, ''));
  const agg = new Map<string, { compared: number; agree: number }>();
  for (const d of doc.summary.directories) {
    const inc = includeOf(d.directory, include) ?? d.directory;
    const cur = agg.get(inc) ?? { compared: 0, agree: 0 };
    cur.compared += d.compared;
    cur.agree += d.agree;
    agg.set(inc, cur);
  }
  const directories: ParityWptDirectory[] = [...new Set([...include, ...agg.keys()])].sort().map((directory) => {
    const rule = wptDirectoryRule(directory);
    const { compared, agree } = agg.get(directory) ?? { compared: 0, agree: 0 };
    const floor = rule?.floor ?? PARITY_WPT_DEFAULT_FLOOR;
    const agreement = compared ? agree / compared : null;
    return {
      directory,
      area: rule?.area ?? null,
      floor,
      basis: rule?.basis ?? 'no ADR 6 area; default floor 97%',
      compared,
      agree,
      agreement: agreement === null ? null : round(agreement),
      meetsFloor: agreement === null ? null : agreement >= floor,
    };
  });
  const label = (e: 'lite' | 'full') => doc.engines.find((x) => x.engine === e)?.label ?? 'not run';
  return {
    source,
    generated: doc.generated,
    revision: doc.wpt.revision,
    profile: doc.profile,
    full: label('full'),
    lite: label('lite'),
    include,
    exclude: doc.subset.exclude?.length
      ? { ids: [...doc.subset.exclude], reason: doc.subset.excludeReason ?? null }
      : null,
    protocol: { ...(doc.protocol ?? { runsPerEngine: 1, retries: 0, fullModeStabilityRuns: 1 }) },
    tests: { ...doc.summary.tests },
    rows: { compared: doc.summary.rows.compared, agree: doc.summary.rows.agree },
    agreement: doc.summary.agreement === null ? null : round(doc.summary.agreement),
    directories,
  };
}

/** Bar condition 2's input from the WPT summary. */
function wptBarInput(w: ParityWptSummary): ParityBarWptInput {
  return {
    include: w.include,
    ...(w.exclude ? { exclude: w.exclude.ids } : {}),
    rows: w.rows,
    directories: w.directories.map((d) => ({ directory: d.directory, compared: d.compared, agree: d.agree })),
    retries: w.protocol.retries,
    fullModeStabilityRuns: w.protocol.fullModeStabilityRuns,
    // No stability baseline: the flaky subtests, and so their share of the scope, are unknown.
    flakeExcluded: w.protocol.fullModeStabilityRuns > 1 ? 0 : null,
  };
}

/** Compares the lite and full applied reports of one profile (ADR 6 §2). */
export function engineParityReport(
  lite: ParityReportInput,
  full: ParityReportInput,
  options: ParityReportOptions = {},
): EngineParityReport {
  if (lite.engine.kind !== 'lite') throw new Error(`the lite report was made by the ${lite.engine.kind} engine`);
  if (full.engine.kind !== 'full') throw new Error(`the full report was made by the ${full.engine.kind} engine`);
  if (lite.profile.id !== full.profile.id || lite.profile.hash !== full.profile.hash) {
    throw new Error(
      `the reports are for different profiles: ${lite.profile.id} (${lite.profile.hash}) and ${full.profile.id} (${full.profile.hash})`,
    );
  }
  const repeat = options.fullRepeat;
  if (repeat && (repeat.engine.kind !== 'full' || repeat.profile.hash !== full.profile.hash)) {
    throw new Error('the repeated full-mode report is not a full-mode report of the same profile');
  }
  const wptDoc = options.wpt;
  if (wptDoc && wptDoc.profile !== full.profile.id) {
    throw new Error(`the WPT report is for profile ${wptDoc.profile}, not ${full.profile.id}`);
  }
  const wpt = wptDoc ? wptParitySummary(wptDoc, options.wptSource) : null;
  const descriptive = options.descriptiveRequested ?? DESCRIPTIVE_REQUESTED;
  const fields: ParityFieldResult[] = [];
  const excluded: ParityExclusion[] = [];

  const subjects = [...new Set([...Object.keys(lite.entries), ...Object.keys(full.entries)])].sort();

  // Profile values: probe keys read back by at least one engine.
  let probeDefined = 0;
  for (const field of subjects) {
    const l = lite.entries[field];
    const f = full.entries[field];
    if (!isProfileField(field, l ?? f)) continue;
    const lo = l?.observed;
    const fo = f?.observed;
    if (lo === undefined && fo === undefined) continue;
    probeDefined++;
    const id = `${field}@window`;
    if (lo === undefined || fo === undefined) {
      excluded.push({
        id,
        area: 'profile-values',
        reason: `not run: only ${lo === undefined ? 'full' : 'lite'} mode read the value back`,
      });
      continue;
    }
    const ro = repeat?.entries[field]?.observed;
    if (repeat && canon(ro) !== canon(fo)) {
      excluded.push({
        id,
        area: 'profile-values',
        reason: 'unstable in full mode: two runs observed different values',
      });
      continue;
    }
    const [a, b] = comparable(lo, fo, field);
    const pass = canon(a) === canon(b);
    fields.push({
      id,
      field,
      area: 'profile-values',
      kind: 'probe-value',
      pass,
      lite: lo,
      full: fo,
      ...(a !== lo || b !== fo
        ? {
            note:
              COMPARED_PART[field] !== undefined
                ? `compared the ${COMPARED_PART[field]} part of both`
                : 'compared the string reading of both',
          }
        : {}),
      ...(pass
        ? {}
        : {
            note:
              f?.reason?.code === 'readback-mismatch'
                ? 'values differ; full mode read back a value other than the profile value'
                : l?.reason?.code === 'readback-mismatch'
                  ? 'values differ; lite mode read back a value other than the profile value'
                  : 'values differ',
          }),
    });
  }

  // Report parity: one check per subject in either report.
  for (const field of subjects) {
    const l = lite.entries[field];
    const f = full.entries[field];
    if (repeat && f && repeat.entries[field] && canon(repeat.entries[field]?.requested) !== canon(f.requested)) {
      if (!descriptive.has(field)) {
        excluded.push({
          id: field,
          area: 'developer-experience',
          reason: 'unstable in full mode: two runs requested different values',
        });
        continue;
      }
    }
    let pass: boolean;
    let note: string | undefined;
    if (!l || !f) {
      pass = false;
      note = `reported by ${l ? 'lite' : 'full'} mode only`;
    } else if (descriptive.has(field)) {
      pass = true;
      note = 'subject compared; requested describes the engine plan and is not compared';
    } else {
      pass = canon(l.requested) === canon(f.requested);
      if (!pass) note = 'requested values differ';
    }
    fields.push({
      id: field,
      field,
      area: 'developer-experience',
      kind: 'report-subject',
      pass,
      // Values only where the check fails (a passing subject has the same requested value in both reports).
      ...(!pass && l && !descriptive.has(field) ? { lite: l.requested } : {}),
      ...(!pass && f && !descriptive.has(field) ? { full: f.requested } : {}),
      ...(note === undefined ? {} : { note }),
    });
  }

  const checks: Check<ParityArea>[] = fields.map((r) => ({ id: r.id, area: r.area, pass: r.pass, source: r.kind }));
  // WPT: one check per compared subtest row, in its directory's area. The rows are counts in the WPT report.
  const wptAreas = new Map<ParityArea, { rows: number; dirs: string[] }>();
  for (const d of wpt?.directories ?? []) {
    if (!d.area) continue;
    for (let i = 0; i < d.compared; i++) {
      checks.push({ id: `wpt:${d.directory}#${i}`, area: d.area, pass: i < d.agree, source: 'wpt' });
    }
    const cur = wptAreas.get(d.area) ?? { rows: 0, dirs: [] };
    cur.rows += d.compared;
    cur.dirs.push(`${d.directory}/`);
    wptAreas.set(d.area, cur);
  }
  const subjectExclusions = excluded.filter((x) => x.area === 'developer-experience').length;
  const probeNotRun = excluded.filter((x) => x.area === 'profile-values' && x.reason.startsWith('not run')).length;
  const probeUnstable = excluded.filter((x) => x.area === 'profile-values' && x.reason.startsWith('unstable')).length;
  const probeChecks = fields.filter((r) => r.kind === 'probe-value');
  const result: ParityResult = parityScore(
    checks,
    {
      probe: {
        keys: probeDefined,
        realms: ['window'],
        checks: probeChecks.length,
        passed: probeChecks.filter((r) => r.pass).length,
        notRun: probeNotRun,
        unstable: probeUnstable,
      },
      ...(wpt ? { wpt: wptBarInput(wpt) } : {}),
      stability: { runs: 1 },
    },
    {
      // WPT areas have no `defined` count: the area's other components and the rest of the WPT scope are not run,
      // so their coverage is unknown (null).
      defined: {
        'profile-values': probeDefined,
        'developer-experience': fields.filter((r) => r.kind === 'report-subject').length + subjectExclusions,
      },
      ...(options.bootstrap ? { bootstrap: options.bootstrap } : {}),
    },
    {
      ...BAR_NOTES,
      wpt: `not measured: ${options.wptUnavailable ?? 'no WPT report of this profile was given'}`,
    },
  );
  const areas: ParityAreaReport[] = result.areas.map((a) => {
    const measured = a.score !== null;
    return {
      area: a.area,
      weight: a.weight,
      checksWhat: PARITY_AREA_CHECKS[a.area],
      measured,
      checks: a.checks,
      passed: a.passed,
      score: a.score === null ? null : round(a.score),
      coverage: measured && a.coverage !== null ? round(a.coverage) : null,
      interval: a.interval ? { lower: round(a.interval.lower), upper: round(a.interval.upper) } : null,
      basis: measured
        ? a.area === 'profile-values'
          ? `${a.checks} probe keys read back by both engines, window realm only, exact comparison`
          : a.area === 'developer-experience'
            ? `${a.checks} report subjects: presence in both reports and equal requested values (ADR 6 report parity)`
            : `${a.checks} WPT subtests (${wptAreas.get(a.area)?.dirs.join(', ')}) with the same normalised status in both engines, one run; ${WPT_AREA_REST[a.area] ?? 'the area has no other measured component'}, so coverage is unknown`
        : AREA_BASIS[a.area] || 'not measured: no checks',
    };
  });
  const bar = barReport(result.bar);
  return {
    kind: 'devicelab-parity-report',
    schemaVersion: '1',
    weightsVersion: PARITY_WEIGHTS_VERSION,
    profile: { id: full.profile.id, hash: full.profile.hash },
    engines: {
      lite: { phase: lite.phase },
      full: {
        phase: full.phase,
        browser: {
          name: full.engine.browser.name,
          version: full.engine.browser.product?.split('/')[1] ?? full.engine.browser.version,
          build: full.engine.browser.build ?? null,
        },
      },
    },
    fullModeStabilityFilter: repeat !== undefined,
    wpt,
    score: result.score === null ? null : round(result.score, 2),
    partialScore: result.partialScore === null ? null : round(result.partialScore, 2),
    publishable: result.publishable,
    status: result.status,
    areas,
    notMeasured: areas.filter((a) => !a.measured).map((a) => a.area),
    bar,
    totals: {
      checks: fields.length,
      passed: fields.filter((r) => r.pass).length,
      failed: fields.filter((r) => !r.pass).length,
      excluded: excluded.length,
    },
    failures: fields.filter((r) => !r.pass),
    excluded,
    fields,
  };
}

function barReport(bar: ParityBar): EngineParityReport['bar'] {
  return {
    meetsBar: bar.meetsBar,
    met: bar.met,
    total: bar.total,
    counts: parityBarCounts(bar),
    conditions: bar.conditions.map((c) => ({
      id: c.id,
      number: c.number,
      requirement: c.requirement,
      value: c.value,
      met: c.met,
      status: c.status,
      requirements: c.requirements,
      note: c.note,
    })),
  };
}

/** The parity areas in weight-table order, for summaries. */
export const PARITY_AREAS = Object.keys(PARITY_WEIGHTS) as ParityArea[];
