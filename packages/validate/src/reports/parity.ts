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
 * Every other area (platform surface, CSS and layout, rendering, events and timing, networking and storage, media and
 * devices) has no input in an applied report, so it is reported as not measured: its score is null, never 0 or 100.
 *
 * Full-mode baseline (ADR 6 §1): with a second full-mode report of the same profile, a check whose full-mode value
 * differs between the two runs is excluded and listed.
 */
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
  id: string;
  requirement: string;
  value: number | boolean | null;
  met: boolean | null;
  /** Why the condition is not measured, or what the value is based on. */
  note: string;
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
  /** P(p) when every area has checks (never today), else null. */
  score: number | null;
  /** 100·Σ v·Q / Σ v over the measured areas: an indicator only, never the published score (ADR 5 §4). */
  partialScore: number | null;
  publishable: boolean;
  status: 'complete' | 'incomplete';
  areas: ParityAreaReport[];
  notMeasured: ParityArea[];
  bar: { meetsBar: boolean; met: number; total: number; conditions: ParityBarConditionReport[] };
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

/** The realms the ADR 6 condition 1 denominator needs (page, same-origin iframe, cross-origin iframe, workers). */
export const PARITY_PROBE_REALMS = ['window', 'same-origin-iframe', 'cross-origin-iframe', 'worker'] as const;
/** ADR 6 condition 1: the probe has at least 300 keys. */
export const PARITY_MIN_PROBE_KEYS = 300;

/** Fields that are not profile values: the session and the automation record. */
const isProfileField = (field: string, e: ParityReportEntry | undefined) =>
  field !== 'session' && !field.startsWith('automation.') && e !== undefined && e.basis !== 'none';

/**
 * The comparable form of an observed value. One rule: when one engine observed a plain string and the other an
 * object that carries the same reading as `string` (lite reads the User-Agent through `navigator.userAgentData` and
 * keeps the string next to it), the strings are compared.
 */
function comparable(a: unknown, b: unknown): [unknown, unknown] {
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
    'not measured: no platform-surface probe runs in full mode (lite reports its own feature gating only)',
  'profile-values': '',
  'css-layout': 'not measured: no reference suite, computed-style or geometry comparison, and no WPT runs',
  rendering: 'not measured: no screenshot, Canvas, WebGL or WebGPU comparison between the engines',
  'events-timing': 'not measured: no event-order suite or performance-entry comparison',
  'networking-storage': 'not measured: no network lab scenarios or storage suites run on both engines',
  'media-devices': 'not measured: no media or device contract tests run on both engines',
  'developer-experience': '',
};

const BAR_NOTES: Readonly<Record<string, string>> = {
  probe: `not measured: ADR 6 condition 1 counts every probe key x realm over ${PARITY_PROBE_REALMS.join(', ')} with at least ${PARITY_MIN_PROBE_KEYS} keys; the applied reports carry window-realm read-backs only`,
  wpt: 'not measured: no web-platform-tests run in either engine',
  geometry: 'not measured: no reference suite',
  screenshots: 'not measured: no reference suite or screenshot comparators',
  events: 'not measured: no event-order suite',
  netlab: 'not measured: no network lab scenarios run on both engines',
  'high-severity-bugs': 'not measured: no issue tracker with parity severity labels',
};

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
    const [a, b] = comparable(lo, fo);
    const pass = canon(a) === canon(b);
    fields.push({
      id,
      field,
      area: 'profile-values',
      kind: 'probe-value',
      pass,
      lite: lo,
      full: fo,
      ...(a !== lo || b !== fo ? { note: 'compared the string reading of both' } : {}),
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
  const subjectExclusions = excluded.filter((x) => x.area === 'developer-experience').length;
  const result: ParityResult = parityScore(
    checks,
    {},
    {
      defined: {
        'profile-values': probeDefined,
        'developer-experience': fields.filter((r) => r.kind === 'report-subject').length + subjectExclusions,
      },
      ...(options.bootstrap ? { bootstrap: options.bootstrap } : {}),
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
          : `${a.checks} report subjects: presence in both reports and equal requested values (ADR 6 report parity)`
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
    conditions: bar.conditions.map((c) => ({
      id: c.id,
      requirement: c.requirement,
      value: c.value,
      met: c.met,
      note: c.met === null ? (BAR_NOTES[c.id] ?? 'not measured') : 'measured',
    })),
  };
}

/** The parity areas in weight-table order, for summaries. */
export const PARITY_AREAS = Object.keys(PARITY_WEIGHTS) as ParityArea[];
