/**
 * The capability matrix (plans/08 "The capability matrix"; PLAN.md M4): per profile and engine, which report fields
 * devicelab delivers and at what ADR 0010 status (`exact`, `close`, `reported`, `approximate`, `simulated`,
 * `unsupported`), with the reason codes behind every `approximate` and `unsupported` cell.
 *
 * The matrix is built from applied reports only. Each report becomes one column (profile x engine); the engine column
 * is the report's engine kind and phase:
 * - `full-planned`: a full-mode dry run, no browser. The cell shows the plan's `expected` status, because a planned
 *   report has no `exact` entries by construction (every planned `exact` is `approximate` / `no-evidence` until a
 *   session reads it back, ADR 0010 §2 and §7). The report's own status is kept next to it (`reportStatus`). Nothing
 *   in such a column is verified.
 * - `lite-session`: a lite session (in-process), after lite's own read-back probe in its first page.
 * - `full-session`: a full-mode session on a real browser, after its read-back probe.
 * - `lite-planned`: a lite dry run, treated like `full-planned`.
 *
 * Rows are report fields, grouped into areas (`MATRIX_AREAS`). Per area and engine the matrix counts the cells at each
 * status and ranks the reason codes. The evidence store is not consulted yet (plans/08 step 2): a cell's status is
 * the status its report gives.
 */
import { REPORT_STATUSES, type ReportStatus } from '@devicelab/schema';
import { byString } from '../util.js';

// ---------------------------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------------------------

/** The part of an applied report entry (ADR 0010 `ReportEntry`) the matrix reads. */
export interface MatrixReportEntry {
  status: string;
  expected?: string | undefined;
  reason?: { code: string } | undefined;
  mechanism?: string | undefined;
  basis?: string | undefined;
}

/** The part of an applied report document (`devicelab` `AppliedReportDocument`) the matrix reads. */
export interface MatrixReportInput {
  phase: string;
  profile: { id: string; hash: string };
  engine: {
    kind: 'full' | 'lite';
    browser: { name: string; version: string; build?: string | undefined; product?: string | undefined };
  };
  entries: Readonly<Record<string, MatrixReportEntry>>;
}

export interface CapabilityMatrixOptions {
  /** Date written into the matrix (`YYYY-MM-DD`). Default: today. */
  generated?: string;
  /** How many reason codes each area and engine lists, most frequent first. Default 3. */
  topReasons?: number;
  /** Words appended to an engine's note: how its reports were produced (no machine names or paths). */
  engineNotes?: Partial<Record<MatrixEngineId, string>>;
}

// ---------------------------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------------------------

export type MatrixEngineId = 'full-planned' | 'full-session' | 'lite-session' | 'lite-planned';

export interface MatrixEngine {
  id: MatrixEngineId;
  kind: 'full' | 'lite';
  phase: 'planned' | 'session';
  label: string;
  /** Which entry field the cells show: `expected` for planned reports, `status` for sessions. */
  shows: 'expected' | 'status';
  /** Whether a session ran and read values back (false for planned reports: nothing is verified). */
  verified: boolean;
  /** The browsers the reports name (`edge 159.0.4402.72`), sorted. */
  browsers: string[];
  profiles: number;
  note: string;
}

export interface MatrixProfile {
  id: string;
  hash: string;
  /** Browser of the profile (from its planned or lite report), which also names its column group. */
  browser: string;
  /** Engines that have a report for the profile. */
  engines: MatrixEngineId[];
}

export interface MatrixCell {
  /** The status the matrix shows: the report's status, or for a planned report the plan's `expected` status. */
  status: ReportStatus;
  /** The report's own status where it differs from `status` (planned reports). */
  reportStatus?: ReportStatus;
  /** Reason code of the entry (ADR 0010 §3), when it has one. */
  reason?: string;
  mechanism?: string;
  basis?: string;
}

export interface ReasonCount {
  code: string;
  count: number;
}

export type MatrixStatusCounts = Record<ReportStatus, number>;

export interface AreaEngineSummary {
  /** Cells (field x profile) the engine's reports have in this area. */
  cells: number;
  counts: MatrixStatusCounts;
  /** Reason codes of the `approximate` and `unsupported` cells, most frequent first (top N). */
  reasons: ReasonCount[];
  /** Fields of the area that the engine reports for at least one profile. */
  fieldsReported: number;
  /** Fields of the area that no report of this engine has. */
  fieldsNotReported: string[];
}

export interface MatrixArea {
  id: string;
  label: string;
  fields: string[];
  summary: Partial<Record<MatrixEngineId, AreaEngineSummary>>;
}

export interface EngineSummary {
  profiles: number;
  cells: number;
  counts: MatrixStatusCounts;
  /** Counts of the reports' own statuses (differs from `counts` for planned reports, which have no `exact`). */
  reportCounts: MatrixStatusCounts;
  reasons: ReasonCount[];
  byProfile: Record<string, { cells: number; counts: MatrixStatusCounts }>;
}

export interface MatrixField {
  area: string;
  /** engine -> profile -> cell; a profile without the field in that engine's report has no cell. */
  cells: Partial<Record<MatrixEngineId, Record<string, MatrixCell>>>;
}

export interface CapabilityMatrix {
  kind: 'devicelab-capability-matrix';
  schemaVersion: '1';
  generated: string;
  statuses: ReportStatus[];
  engines: MatrixEngine[];
  profiles: MatrixProfile[];
  areas: MatrixArea[];
  summary: Partial<Record<MatrixEngineId, EngineSummary>>;
  fields: Record<string, MatrixField>;
  notes: string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Areas
// ---------------------------------------------------------------------------------------------------------------

/** Field areas in display order. A field belongs to the area with the longest matching prefix. */
export const MATRIX_AREAS: readonly { id: string; label: string; prefixes: readonly string[] }[] = [
  {
    id: 'identity',
    label: 'Browser and OS identity',
    prefixes: ['browser.name', 'browser.version', 'browser.userAgent', 'os'],
  },
  { id: 'browser-settings', label: 'Browser settings', prefixes: ['browser.settings', 'browser'] },
  { id: 'display', label: 'Display', prefixes: ['display'] },
  { id: 'locale-time', label: 'Locale and time zone', prefixes: ['locale', 'timezone'] },
  { id: 'theme', label: 'Theme and media queries', prefixes: ['theme', 'css.media'] },
  { id: 'input', label: 'Input', prefixes: ['input'] },
  { id: 'cpu-memory', label: 'CPU and memory', prefixes: ['cpu', 'memory'] },
  { id: 'performance', label: 'Performance shaping', prefixes: ['performance'] },
  { id: 'fonts', label: 'Fonts', prefixes: ['fonts'] },
  { id: 'network', label: 'Network', prefixes: ['network'] },
  { id: 'permissions', label: 'Permissions', prefixes: ['permissions'] },
  { id: 'gpu-identity', label: 'GPU identity and decisions', prefixes: ['gpu'] },
  { id: 'webgl', label: 'WebGL', prefixes: ['gpu.webgl'] },
  { id: 'webgl2', label: 'WebGL 2', prefixes: ['gpu.webgl2'] },
  { id: 'webgpu', label: 'WebGPU', prefixes: ['gpu.webgpu'] },
  { id: 'gpu-render-video', label: 'GPU rendering and video', prefixes: ['gpu.render', 'gpu.video'] },
  { id: 'surface-engine', label: 'Platform surface and engine areas', prefixes: ['surface', 'area', 'css'] },
  { id: 'automation', label: 'Automation and session', prefixes: ['automation', 'session'] },
  { id: 'other', label: 'Other', prefixes: [] },
];

const matches = (field: string, prefix: string) => field === prefix || field.startsWith(`${prefix}.`);

/** The area id of a report field. */
export function matrixAreaOf(field: string): string {
  let best = 'other';
  let len = -1;
  for (const a of MATRIX_AREAS) {
    for (const p of a.prefixes) {
      if (p.length > len && matches(field, p)) {
        best = a.id;
        len = p.length;
      }
    }
  }
  return best;
}

/** Families of near-identical fields that the markdown page shows as one row (`gpu.webgl.params.*`). */
export const MATRIX_COLLAPSED_PREFIXES: readonly string[] = [
  'gpu.webgl.params',
  'gpu.webgl2.params',
  'gpu.decisions.featureStatus',
  'performance.gpu.predicted.webgl',
  'performance.gpu.predicted.webgpu',
];

/** A composed profile that is a base for others, not a device profile: its id ends in `-base` or it is tagged `base`. */
export function isBaseProfile(id: string, tags?: unknown): boolean {
  return id.endsWith('-base') || (Array.isArray(tags) && tags.includes('base'));
}

// ---------------------------------------------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------------------------------------------

const ENGINE_ORDER: readonly MatrixEngineId[] = ['full-planned', 'full-session', 'lite-session', 'lite-planned'];

const ENGINE_INFO: Readonly<Record<MatrixEngineId, { label: string; note: string }>> = {
  'full-planned': {
    label: 'full (planned)',
    note: 'Full-mode dry run: no browser was started. Cells show the launch plan’s expected status; nothing is verified, and in the report itself every planned exact entry is approximate / no-evidence until a session reads it back (ADR 0010).',
  },
  'full-session': {
    label: 'full (session)',
    note: 'Full-mode sessions on a real browser: statuses after the session’s read-back probe.',
  },
  'lite-session': {
    label: 'lite',
    note: 'Lite sessions (in-process, no browser): statuses after lite’s own read-back probe in the first page.',
  },
  'lite-planned': {
    label: 'lite (planned)',
    note: 'Lite dry run: cells show the lite plan’s expected status; nothing is verified.',
  },
};

const isStatus = (s: unknown): s is ReportStatus =>
  typeof s === 'string' && REPORT_STATUSES.includes(s as ReportStatus);
const emptyCounts = (): MatrixStatusCounts =>
  Object.fromEntries(REPORT_STATUSES.map((s) => [s, 0])) as unknown as MatrixStatusCounts;

export function engineIdOf(report: Pick<MatrixReportInput, 'phase' | 'engine'>): MatrixEngineId {
  const phase = report.phase === 'planned' ? 'planned' : 'session';
  return `${report.engine.kind}-${phase}` as MatrixEngineId;
}

const browserName = (r: MatrixReportInput) => r.engine.browser.name;
const browserLabel = (r: MatrixReportInput) =>
  `${r.engine.browser.name} ${r.engine.browser.product?.split('/')[1] ?? r.engine.browser.version}${r.engine.browser.build === undefined ? '' : ` (${r.engine.browser.build})`}`;

function cellOf(entry: MatrixReportEntry, planned: boolean, field: string, profile: string): MatrixCell {
  const shown = planned ? (entry.expected ?? entry.status) : entry.status;
  if (!isStatus(shown) || !isStatus(entry.status)) {
    throw new Error(`${profile}: the entry ${field} has an unknown status "${shown}"`);
  }
  return {
    status: shown,
    ...(shown !== entry.status ? { reportStatus: entry.status } : {}),
    ...(entry.reason?.code === undefined ? {} : { reason: entry.reason.code }),
    ...(entry.mechanism === undefined ? {} : { mechanism: entry.mechanism }),
    ...(entry.basis === undefined ? {} : { basis: entry.basis }),
  };
}

/** Reason codes counted for a cell: only cells shown `approximate` or `unsupported` (ADR 0010 §3). */
const reasonOf = (c: MatrixCell) =>
  c.status === 'approximate' || c.status === 'unsupported' ? (c.reason ?? 'no reason code') : undefined;

function rankReasons(counts: Map<string, number>, top: number): ReasonCount[] {
  return [...counts]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || byString(a.code, b.code))
    .slice(0, top);
}

/**
 * Builds the capability matrix from applied reports: any mix of full planned reports, lite reports and full session
 * reports, one per profile and engine (a second report for the same profile and engine is an error).
 */
export function capabilityMatrix(
  reports: readonly MatrixReportInput[],
  options: CapabilityMatrixOptions = {},
): CapabilityMatrix {
  const top = options.topReasons ?? 3;
  const generated = options.generated ?? new Date().toISOString().slice(0, 10);
  const fields: Record<string, MatrixField> = {};
  const profiles = new Map<string, MatrixProfile & { browserFrom: number }>();
  const engines = new Map<MatrixEngineId, { browsers: Set<string>; profiles: Set<string> }>();
  const seen = new Set<string>();
  const hashNotes: string[] = [];

  for (const r of reports) {
    const engine = engineIdOf(r);
    const key = `${engine} ${r.profile.id}`;
    if (seen.has(key)) throw new Error(`two ${engine} reports for the profile ${r.profile.id}`);
    seen.add(key);
    const e = engines.get(engine) ?? { browsers: new Set<string>(), profiles: new Set<string>() };
    e.browsers.add(browserLabel(r));
    e.profiles.add(r.profile.id);
    engines.set(engine, e);

    // The profile's browser: a planned or lite report names the profile's own browser; a session on another build
    // (devicelab's Chromium build) may not.
    const rank = r.phase === 'planned' ? 0 : r.engine.kind === 'lite' ? 1 : 2;
    const p = profiles.get(r.profile.id);
    if (!p) {
      profiles.set(r.profile.id, {
        id: r.profile.id,
        hash: r.profile.hash,
        browser: browserName(r),
        engines: [engine],
        browserFrom: rank,
      });
    } else {
      p.engines.push(engine);
      if (r.profile.hash !== p.hash) {
        hashNotes.push(
          `${r.profile.id}: the ${engine} report is for profile hash ${r.profile.hash}, the other reports for ${p.hash}; its cells may describe another version of the profile.`,
        );
      }
      if (rank < p.browserFrom) {
        p.browser = browserName(r);
        p.browserFrom = rank;
      }
    }

    const planned = r.phase === 'planned';
    for (const [field, entry] of Object.entries(r.entries)) {
      const f = fields[field] ?? { area: matrixAreaOf(field), cells: {} };
      fields[field] = f;
      const byProfile = f.cells[engine] ?? {};
      f.cells[engine] = byProfile;
      byProfile[r.profile.id] = cellOf(entry, planned, field, r.profile.id);
    }
  }

  const engineIds = ENGINE_ORDER.filter((id) => engines.has(id));
  const fieldNames = Object.keys(fields).sort(byString);
  const sortedFields: Record<string, MatrixField> = {};
  for (const name of fieldNames) {
    const f = fields[name] as MatrixField;
    const cells: MatrixField['cells'] = {};
    for (const id of engineIds) {
      const byProfile = f.cells[id];
      if (!byProfile) continue;
      cells[id] = Object.fromEntries(Object.entries(byProfile).sort(([a], [b]) => byString(a, b)));
    }
    sortedFields[name] = { area: f.area, cells };
  }

  const areas: MatrixArea[] = [];
  for (const a of MATRIX_AREAS) {
    const names = fieldNames.filter((n) => sortedFields[n]?.area === a.id);
    if (names.length === 0) continue;
    const summary: MatrixArea['summary'] = {};
    for (const id of engineIds) {
      const counts = emptyCounts();
      const reasons = new Map<string, number>();
      let cells = 0;
      const notReported: string[] = [];
      for (const n of names) {
        const byProfile = sortedFields[n]?.cells[id];
        if (!byProfile) {
          notReported.push(n);
          continue;
        }
        for (const c of Object.values(byProfile)) {
          cells++;
          counts[c.status]++;
          const code = reasonOf(c);
          if (code !== undefined) reasons.set(code, (reasons.get(code) ?? 0) + 1);
        }
      }
      summary[id] = {
        cells,
        counts,
        reasons: rankReasons(reasons, top),
        fieldsReported: names.length - notReported.length,
        fieldsNotReported: notReported,
      };
    }
    areas.push({ id: a.id, label: a.label, fields: names, summary });
  }

  const summary: CapabilityMatrix['summary'] = {};
  for (const id of engineIds) {
    const counts = emptyCounts();
    const reportCounts = emptyCounts();
    const reasons = new Map<string, number>();
    const byProfile: EngineSummary['byProfile'] = {};
    let cells = 0;
    for (const n of fieldNames) {
      for (const [profile, c] of Object.entries(sortedFields[n]?.cells[id] ?? {})) {
        cells++;
        counts[c.status]++;
        reportCounts[c.reportStatus ?? c.status]++;
        const code = reasonOf(c);
        if (code !== undefined) reasons.set(code, (reasons.get(code) ?? 0) + 1);
        const p = byProfile[profile] ?? { cells: 0, counts: emptyCounts() };
        p.cells++;
        p.counts[c.status]++;
        byProfile[profile] = p;
      }
    }
    summary[id] = {
      profiles: engines.get(id)?.profiles.size ?? 0,
      cells,
      counts,
      reportCounts,
      reasons: rankReasons(reasons, top),
      byProfile: Object.fromEntries(Object.entries(byProfile).sort(([a], [b]) => byString(a, b))),
    };
  }

  return {
    kind: 'devicelab-capability-matrix',
    schemaVersion: '1',
    generated,
    statuses: [...REPORT_STATUSES],
    engines: engineIds.map((id) => {
      const e = engines.get(id) as { browsers: Set<string>; profiles: Set<string> };
      const [kind, phase] = id.split('-') as ['full' | 'lite', 'planned' | 'session'];
      return {
        id,
        kind,
        phase,
        label: ENGINE_INFO[id].label,
        shows: phase === 'planned' ? 'expected' : 'status',
        verified: phase === 'session',
        browsers: [...e.browsers].sort(byString),
        profiles: e.profiles.size,
        note: [ENGINE_INFO[id].note, options.engineNotes?.[id]].filter((x) => x !== undefined).join(' '),
      };
    }),
    profiles: [...profiles.values()]
      .sort((a, b) => byString(a.id, b.id))
      .map(({ browserFrom: _, engines: e, ...p }) => ({
        ...p,
        engines: ENGINE_ORDER.filter((id) => e.includes(id)),
      })),
    areas,
    summary,
    fields: sortedFields,
    notes: [
      'Statuses follow docs/adr/0010-applied-report-statuses-mechanisms-evidence.md. The evidence store is not consulted: a cell has the status its applied report gives.',
      ...engineIds
        .filter((id) => id.endsWith('-planned'))
        .map((id) => `${ENGINE_INFO[id].label}: planned, not verified.`),
      ...hashNotes,
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Per-profile documents (plans/08: one document per profile, cells per engine)
// ---------------------------------------------------------------------------------------------------------------

export interface ProfileMatrixDocument {
  kind: 'devicelab-capability-matrix-profile';
  schemaVersion: '1';
  generated: string;
  profile: { id: string; hash: string; browser: string };
  engines: Partial<
    Record<
      MatrixEngineId,
      {
        label: string;
        verified: boolean;
        counts: MatrixStatusCounts;
        cells: Record<string, MatrixCell & { area: string }>;
      }
    >
  >;
}

/** The matrix of one profile: its cells per engine, keyed by field (the plans/08 `capability-matrix.json` shape). */
export function profileMatrixDocument(matrix: CapabilityMatrix, profileId: string): ProfileMatrixDocument {
  const p = matrix.profiles.find((x) => x.id === profileId);
  if (!p) throw new Error(`the matrix has no profile ${profileId}`);
  const engines: ProfileMatrixDocument['engines'] = {};
  for (const e of matrix.engines) {
    const cells: Record<string, MatrixCell & { area: string }> = {};
    for (const [name, f] of Object.entries(matrix.fields)) {
      const c = f.cells[e.id]?.[profileId];
      if (c) cells[name] = { area: f.area, ...c };
    }
    if (Object.keys(cells).length === 0) continue;
    engines[e.id] = {
      label: e.label,
      verified: e.verified,
      counts: matrix.summary[e.id]?.byProfile[profileId]?.counts ?? emptyCounts(),
      cells,
    };
  }
  return {
    kind: 'devicelab-capability-matrix-profile',
    schemaVersion: '1',
    generated: matrix.generated,
    profile: { id: p.id, hash: p.hash, browser: p.browser },
    engines,
  };
}

/** The matrix without its cells (the index file; the cells are in the per-profile documents). */
export function matrixIndex(matrix: CapabilityMatrix): Omit<CapabilityMatrix, 'fields'> & {
  fields: Record<string, { area: string; engines: MatrixEngineId[] }>;
} {
  const fields: Record<string, { area: string; engines: MatrixEngineId[] }> = {};
  for (const [name, f] of Object.entries(matrix.fields)) {
    fields[name] = { area: f.area, engines: matrix.engines.map((e) => e.id).filter((id) => f.cells[id]) };
  }
  return { ...matrix, fields };
}
