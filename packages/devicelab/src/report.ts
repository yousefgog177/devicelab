/**
 * The applied report (plans/02 "The applied report", plans/09 "Reading the applied report"), in the vocabulary of
 * docs/adr/0010-applied-report-statuses-mechanisms-evidence.md (@devicelab/schema `ReportEntry`, `AppliedReport`).
 *
 * Entries come from the engine that ran: @devicelab/full's launch plan in a dry run (`phase: 'planned'`) or its
 * session's report after launch and read-back (`phase: 'session'`); with `engine: 'lite'`, @devicelab/lite's plan or
 * its session's report after the read-back probe in the first page. Both engines' entries use the same vocabulary,
 * so one document format serves both (`engine.kind` says which ran). Each entry carries `expected` (what the plan expects),
 * `status` (what the session delivers; `exact` only with a matching evidence record, so a planned report has none),
 * `basis` (the provenance label behind the profile value) and the derived `fidelity` (`predicted` for inferred
 * values). This module adds what the engine does not know:
 * - `basis` for entries the engine could not label, from the resolved profile's provenance (`basisInfoAt`), and the
 *   layer that supplied each value (`source`);
 * - the profile hash, parts and layers, the rule findings;
 * - the engine choice and the resolved configuration with the layer of every value.
 */
import {
  type BrowserBuild,
  type ContextReport,
  entriesFromPlan,
  type AppliedReport as FullAppliedReport,
  type ReportEntry as FullReportEntry,
  type LaunchPlan,
} from '@devicelab/full';
import type { LiteAppliedReport, LiteEngineInfo, LitePlatform, SurfaceReport } from '@devicelab/lite';
import { type BasisInfo, basisInfoAt, type Resolution } from '@devicelab/profiles';
import {
  type Basis,
  countStatuses,
  type EvidenceRecord,
  fidelityOf,
  REPORT_STATUSES,
  type ReportEntry,
  type ReportStatus,
  type RuleFinding,
  type RuntimeUpdateRecord,
} from '@devicelab/schema';
import type { CaptureSummary } from './capture.js';
import type { ConfigLayer, EngineChoice, ResolvedConfig } from './config.js';
import type { StoredEvidenceSummary } from './evidence.js';
import type { PerfAppliedSummary, PerformancePlan } from './perf.js';
import { profileHash } from './profile-ref.js';
import { DEVICELAB_VERSION } from './version.js';

export type ReportPhase = 'planned' | 'session';
/** ADR 0010 basis (`measured`, `public`, `inferred`, `authored`, `none`). */
export type EntryBasis = Basis;

/** One entry: schema `ReportEntry` (with `source`, the layer label that supplied the profile value). */
export type AppliedReportEntry = FullReportEntry;

export interface EngineSelection {
  kind: 'full' | 'lite';
  requested: EngineChoice;
  selectedBy: ConfigLayer;
  reason: string;
}

export interface AppliedReportDocument {
  schemaVersion: '1';
  kind: 'devicelab-applied-report';
  phase: ReportPhase;
  devicelabVersion: string;
  session: { id: string | null; startedAt?: string; endedAt?: string; host: LaunchPlan['host'] };
  profile: {
    id: string;
    hash: string;
    parts: { ref: string; version: number; usedAt: string }[];
    layers: string[];
    findings: RuleFinding[];
  };
  engine: EngineSelection & {
    browser: {
      name: string;
      version: string;
      /**
       * Full engine: `stock`, or `devicelab-chromium` for devicelab's own Chromium build (docs/adr/0015). Absent for the
       * lite engine, which runs no browser build.
       */
      build?: BrowserBuild;
      /** Full engine: where the executable came from (`cache`, `local-install`, ...); lite engine: `lite`. */
      source: string;
      product?: string;
      executablePath?: string;
    };
    gpu: { tier: string };
    /** Lite engine: realm, DOM, GPU tier and transport of the session (@devicelab/lite `engineInfo()`). */
    lite?: LiteEngineInfo;
  };
  config: { file?: string; values: ResolvedConfig['values']; sources: ResolvedConfig['sources'] };
  entries: Record<string, AppliedReportEntry>;
  /** Evidence records the session wrote; entries cite them by id (empty in a dry run). */
  evidence: EvidenceRecord[];
  /**
   * The performance-shaping plan (@devicelab/perf): host facts, resource container, GPU clock commands (planned,
   * `executed: false`, never run by launch()), predicted GPU metrics. Its entries are merged into `entries`.
   */
  performance?: PerformancePlan;
  /**
   * What launch's opt-in executor (`perf: { apply: true }`) applied to the browser process: one result per job limit
   * with the read-back, children that existed before the assignment, the job lifetime. Absent when not requested.
   */
  performanceApplied?: PerfAppliedSummary;
  /**
   * GPU captures of the session (`env.capture()`, capture.ts): the capture kit run in a page of the session and the
   * @devicelab/validate comparison with the profile. Their evidence records (`ev_capture_<n>`, kind `probe`) are in
   * `evidence`. Absent when nothing was captured.
   */
  captures?: CaptureSummary[];
  /**
   * The evidence store (opt-in configuration `evidence.store`, evidence.ts): the store and key, the session records
   * stored under content ids, and which entries used stored evidence (`reused` exact from current records, `stale`
   * `approximate` / `stale-evidence`, `mismatched` lowered by disagreeing records; `changes` lists each with the
   * stored ids it cites). Absent when the store is off.
   */
  storedEvidence?: StoredEvidenceSummary;
  summary: Record<ReportStatus, number>;
  /**
   * Launching-side record of the protocol and the launch switches with the fields each serves. The lite engine runs
   * in this process and speaks no protocol: `{ protocol: 'none', transport: 'in-process', launchSwitches: [] }`.
   */
  automation: {
    protocol: 'cdp' | 'none';
    transport: 'pipe' | 'websocket' | 'in-process';
    launchSwitches: { switch: string; fields: string[] }[];
    /**
     * Isolation level of `env.newContext()` (plans/13 §5.3): `context` (browser contexts of one browser, with the
     * number opened) or `browser` (a browser of the context's own). Absent until a context is opened.
     */
    contexts?: { isolation: 'context' | 'browser'; count: number };
  };
  /**
   * The report of a context (`env.newContext()`): the browser's launch profile, the context profile's browser-wide
   * values that differ (`approximate` / `mechanism-limited`, or noted) and the browser-wide settings it inherits.
   */
  context?: ContextReport;
  /** Lite engine: feature gating of the probed window (counts and the ids removed and missing). */
  surface?: SurfaceReport;
  /**
   * `env.update()` history, oldest first (schema `RuntimeUpdateRecord`): the patch, its provenance source
   * (`runtime:<n>`), the profile paths that changed, the entries rebuilt and read back, how the change was delivered
   * and the evidence of its read-back. `entries` show the latest values. Absent when nothing was updated.
   */
  runtimeUpdates?: RuntimeUpdateRecord[];
  notes: string[];
  warnings: string[];
}

export interface ReportSummary extends Record<ReportStatus, number> {
  total: number;
  byMechanism: Record<string, number>;
  /** Counts per derived fidelity (`predicted` counts inferred profile values). */
  byFidelity: Record<string, number>;
}

export interface ReportDiff {
  added: string[];
  removed: string[];
  changed: { path: string; from: ReportStatus; to: ReportStatus }[];
}

/** Basis of a report field from the resolved profile's provenance (`none` for entries that are not profile values). */
export function reportBasis(resolution: Resolution, field: string): BasisInfo {
  if (field === 'session' || field.startsWith('automation.')) return { basis: 'none' };
  return basisInfoAt(resolution.resolved, field);
}

/** Adds `source` (the layer that supplied each value); fidelity stays derived from status and basis. */
function annotate(
  entries: Record<string, FullReportEntry | ReportEntry>,
  resolution: Resolution,
): Record<string, AppliedReportEntry> {
  const out: Record<string, AppliedReportEntry> = {};
  for (const [field, e] of Object.entries(entries)) {
    const info = reportBasis(resolution, field);
    const entry: AppliedReportEntry = { ...e };
    if (info.source !== undefined && entry.source === undefined) entry.source = info.source;
    entry.fidelity = fidelityOf(entry.status, entry.basis);
    out[field] = entry;
  }
  return out;
}

export interface ReportInput {
  resolution: Resolution;
  plan: LaunchPlan;
  engine: EngineSelection;
  config: ResolvedConfig;
  /** The session's report; omitted in a dry run. */
  session?: FullAppliedReport;
  executablePath?: string;
  warnings?: string[];
  /** The performance plan and its report entries (perf.ts `perfReportEntries`), merged into the engine's entries. */
  performance?: {
    plan: PerformancePlan;
    entries: Record<string, FullReportEntry>;
    /** Evidence of the applied job limits (perf.ts `perfEvidence`), cited by the perf entries. */
    evidence?: EvidenceRecord[];
    applied?: PerfAppliedSummary;
  };
}

/** A perf entry replaces an engine entry only when the engine delegated that field to @devicelab/perf. */
function mergePerf(
  base: Record<string, FullReportEntry>,
  perf: Record<string, FullReportEntry> | undefined,
): Record<string, FullReportEntry> {
  if (!perf) return base;
  const out = { ...base };
  for (const [field, e] of Object.entries(perf)) {
    const prev = out[field];
    if (prev && prev.delegatedTo !== '@devicelab/perf') continue;
    out[field] = e;
  }
  return out;
}

function profileBlock(resolution: Resolution): AppliedReportDocument['profile'] {
  return {
    id: resolution.id,
    hash: profileHash(resolution),
    parts: resolution.resolved.parts.map((p) => ({ ref: p.ref, version: p.version, usedAt: p.usedAt })),
    layers: resolution.resolved.layers.map((l) => `${l.layer}:${l.source}`),
    findings: [...resolution.rules.findings],
  };
}

function configBlock(config: ResolvedConfig): AppliedReportDocument['config'] {
  return {
    ...(config.file === undefined ? {} : { file: config.file }),
    values: config.values,
    sources: config.sources,
  };
}

/** Builds the report document from a plan (dry run) or a session report. */
export function buildReportDocument(input: ReportInput): AppliedReportDocument {
  const { resolution, plan, engine, config, session } = input;
  const entries = annotate(
    mergePerf(
      session ? session.entries : entriesFromPlan(plan, { basisOf: (f) => reportBasis(resolution, f).basis }),
      input.performance?.entries,
    ),
    resolution,
  );
  const notes = session
    ? [
        'statuses after launch and read-back: exact only with a matching evidence record; planned-exact entries nothing read back are approximate / no-evidence (ADR 0010)',
      ]
    : [
        'dry run: `expected` is what the launch plan expects; nothing is exact until a session reads it back (ADR 0010)',
      ];
  const transport = plan.args.includes('--remote-debugging-pipe') ? 'pipe' : 'websocket';
  const browser: AppliedReportDocument['engine']['browser'] = {
    name: plan.browser.name,
    version: plan.browser.version,
    build: plan.browser.build ?? 'stock',
    source: plan.browser.source,
    ...(session?.engine.browser.product === undefined ? {} : { product: session.engine.browser.product }),
    ...(input.executablePath === undefined ? {} : { executablePath: input.executablePath }),
  };
  return {
    schemaVersion: '1',
    kind: 'devicelab-applied-report',
    phase: session ? 'session' : 'planned',
    devicelabVersion: DEVICELAB_VERSION,
    session: {
      id: session?.session.id ?? null,
      ...(session ? { startedAt: session.session.startedAt } : {}),
      ...(session?.session.endedAt === undefined ? {} : { endedAt: session.session.endedAt }),
      host: plan.host,
    },
    profile: profileBlock(resolution),
    engine: { ...engine, browser, gpu: { tier: plan.gpu.tier } },
    config: configBlock(config),
    entries,
    evidence: [...(session ? session.evidence : []), ...(input.performance?.evidence ?? [])],
    ...(input.performance ? { performance: structuredClone(input.performance.plan) } : {}),
    ...(input.performance?.applied ? { performanceApplied: structuredClone(input.performance.applied) } : {}),
    summary: countStatuses(entries),
    ...(session?.context ? { context: structuredClone(session.context) } : {}),
    automation: session?.automation ?? {
      protocol: 'cdp',
      transport,
      launchSwitches: plan.switches.map((s) => ({ switch: `--${s.name}`, fields: s.fields })),
    },
    notes,
    warnings: [...(session?.warnings ?? plan.warnings), ...config.warnings, ...(input.warnings ?? [])],
  };
}

export interface LiteReportInput {
  resolution: Resolution;
  engine: EngineSelection;
  config: ResolvedConfig;
  /** The values the lite session presents and its per-field plan. */
  platform: LitePlatform;
  liteEngine: LiteEngineInfo;
  /** The host the session runs on (this process). */
  host: LaunchPlan['host'];
  /** The lite session's report; omitted in a dry run. */
  session?: LiteAppliedReport;
  /** Planned entries (@devicelab/lite `plannedEntries`) for a dry run. */
  planned?: Record<string, ReportEntry>;
  warnings?: string[];
}

/** Builds the report document of a lite environment: the same format as full mode's, with `engine.kind: 'lite'`. */
export function buildLiteReportDocument(input: LiteReportInput): AppliedReportDocument {
  const { resolution, engine, config, platform, session } = input;
  const entries = annotate(session ? session.entries : (input.planned ?? {}), resolution);
  const notes = session
    ? [
        `lite engine (phase ${input.liteEngine.phase}: ${input.liteEngine.dom.name} on Node's V8): statuses after the read-back probe in the first page; exact only with a matching evidence record (ADR 0010)`,
      ]
    : ['dry run: `expected` is what the lite plan expects; nothing is exact until a session reads it back (ADR 0010)'];
  return {
    schemaVersion: '1',
    kind: 'devicelab-applied-report',
    phase: session ? 'session' : 'planned',
    devicelabVersion: DEVICELAB_VERSION,
    session: {
      id: session?.session.id ?? null,
      ...(session ? { startedAt: session.session.startedAt } : {}),
      ...(session?.session.endedAt === undefined ? {} : { endedAt: session.session.endedAt }),
      host: input.host,
    },
    profile: profileBlock(resolution),
    engine: {
      ...engine,
      browser: { name: platform.browser.name, version: platform.browser.version, source: 'lite' },
      gpu: { tier: input.liteEngine.gpu.tier },
      lite: input.liteEngine,
    },
    config: configBlock(config),
    entries,
    evidence: session ? [...session.evidence] : [],
    summary: countStatuses(entries),
    automation: { protocol: 'none', transport: 'in-process', launchSwitches: [] },
    ...(session?.surface ? { surface: structuredClone(session.surface) } : {}),
    notes,
    warnings: [...(session?.warnings ?? platform.warnings), ...config.warnings, ...(input.warnings ?? [])],
  };
}

/** `code: detail`, or the deviation or note when there is no reason. */
export function reasonText(e: Pick<AppliedReportEntry, 'reason' | 'deviation' | 'note'>): string {
  if (e.reason) return e.reason.detail ? `${e.reason.code}: ${e.reason.detail}` : e.reason.code;
  return e.deviation ?? e.note ?? '';
}

function storedEvidenceHtml(s: StoredEvidenceSummary): string {
  const list = (label: string, fields: string[]) =>
    `<li>${label}: ${fields.length ? fields.map(escapeHtml).join(', ') : 'none'}</li>`;
  return `<h2>Evidence store</h2>
<p>${escapeHtml(s.dir)} · ${Object.keys(s.persisted).length} session record(s) stored${s.reuse ? '' : ' · stored evidence not applied'}${s.error ? ` · error: ${escapeHtml(s.error)}` : ''}</p>
<ul>${list('exact from stored evidence', s.reused)}${list('stale stored evidence only', s.stale)}${list('lowered by stored evidence', s.mismatched)}</ul>
`;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The applied report: a versioned JSON document with lookups and an HTML rendering. */
export class Report {
  readonly schemaVersion = '1';
  readonly #doc: AppliedReportDocument;

  constructor(doc: AppliedReportDocument) {
    this.#doc = doc;
  }

  get phase(): ReportPhase {
    return this.#doc.phase;
  }

  get profileId(): string {
    return this.#doc.profile.id;
  }

  /** The versioned JSON document (a copy). */
  toJSON(): AppliedReportDocument {
    return structuredClone(this.#doc);
  }

  /** One entry by field path (`display.width`, `gpu.backend`). */
  entry(path: string): AppliedReportEntry | undefined {
    const e = this.#doc.entries[path];
    return e === undefined ? undefined : structuredClone(e);
  }

  /** Every entry at or under a path prefix (`gpu`, `browser.settings`). */
  area(prefix: string): Record<string, AppliedReportEntry> {
    const out: Record<string, AppliedReportEntry> = {};
    for (const [k, e] of Object.entries(this.#doc.entries)) {
      if (k === prefix || k.startsWith(`${prefix}.`)) out[k] = structuredClone(e);
    }
    return out;
  }

  /** The `env.update()` history, oldest first (empty when nothing was updated). */
  runtimeUpdates(): RuntimeUpdateRecord[] {
    return structuredClone(this.#doc.runtimeUpdates ?? []);
  }

  /** Counts per status, plus the total and counts per mechanism. */
  summary(): ReportSummary {
    const byMechanism: Record<string, number> = {};
    const byFidelity: Record<string, number> = {};
    for (const e of Object.values(this.#doc.entries)) {
      byMechanism[e.mechanism] = (byMechanism[e.mechanism] ?? 0) + 1;
      byFidelity[e.fidelity] = (byFidelity[e.fidelity] ?? 0) + 1;
    }
    return { ...this.#doc.summary, total: Object.keys(this.#doc.entries).length, byMechanism, byFidelity };
  }

  /** Entries added, removed and whose status changed, from this report to `other`. */
  diff(other: Report): ReportDiff {
    const a = this.#doc.entries;
    const b = other.#doc.entries;
    const changed: ReportDiff['changed'] = [];
    for (const [k, e] of Object.entries(a)) {
      const o = b[k];
      if (o && o.status !== e.status) changed.push({ path: k, from: e.status, to: o.status });
    }
    return {
      added: Object.keys(b).filter((k) => !(k in a)),
      removed: Object.keys(a).filter((k) => !(k in b)),
      changed,
    };
  }

  /** A self-contained HTML rendering. */
  toHTML(): string {
    const d = this.#doc;
    const rows = Object.entries(d.entries)
      .sort(([x], [y]) => (x < y ? -1 : 1))
      .map(
        ([k, e]) =>
          `<tr class="${e.status}"><td>${escapeHtml(k)}</td><td>${e.status}</td><td>${e.expected}</td><td class="fidelity-${e.fidelity}">${e.fidelity}</td><td>${escapeHtml(e.mechanismDetail)}</td><td>${e.basis}</td><td>${escapeHtml(JSON.stringify(e.applied ?? e.requested) ?? '')}</td><td>${escapeHtml(reasonText(e))}</td></tr>`,
      )
      .join('\n');
    const counts = REPORT_STATUSES.map((s) => `${s} ${d.summary[s]}`).join(' · ');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>devicelab report: ${escapeHtml(d.profile.id)}</title>
<style>body{font:14px system-ui,sans-serif;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.25rem .5rem;text-align:left}tr.approximate td:nth-child(2){color:#a60}tr.unsupported td:nth-child(2){color:#b00}tr.reported td:nth-child(2){color:#06a}td.fidelity-predicted{font-style:italic;color:#740}</style>
</head><body>
<h1>${escapeHtml(d.profile.id)}</h1>
<p>${d.phase === 'planned' ? 'Planned (dry run)' : `Session ${escapeHtml(d.session.id ?? '')}`} · engine ${d.engine.kind} · ${escapeHtml(d.engine.browser.name)} ${escapeHtml(d.engine.browser.version)} · ${counts}</p>
<table><thead><tr><th>Field</th><th>Status</th><th>Expected</th><th>Fidelity</th><th>Mechanism</th><th>Basis</th><th>Value</th><th>Reason</th></tr></thead><tbody>
${rows}
</tbody></table>
${d.storedEvidence ? storedEvidenceHtml(d.storedEvidence) : ''}${d.notes.map((n) => `<p><em>${escapeHtml(n)}</em></p>`).join('\n')}
</body></html>
`;
  }
}
