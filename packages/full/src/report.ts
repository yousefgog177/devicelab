/**
 * The applied report for a full-mode session (plans/02 "The applied report"), in the vocabulary of
 * docs/adr/0010-applied-report-statuses-mechanisms-evidence.md (@devicelab/schema `ReportEntry`, `AppliedReport`).
 *
 * Built from the launch plan and the session's read-back evidence:
 * - each entry keeps the plan's `expected` status and research `sources`;
 * - `status` starts as what can be said before verification: an entry expected `exact` or `close` starts as
 *   `approximate` with reason `no-evidence` (or `data-version-mismatch` when the mechanism data is for another
 *   browser version); the session raises it to `exact` only with a matching evidence record (session/lifecycle.ts);
 * - `fidelity` is always derived with `fidelityOf(status, basis)`; use {@link setStatus} to change a status.
 */
import type { InitCommandResult } from '@devicelab/instrumentation';
import {
  type Basis,
  countStatuses,
  type EvidenceRecord,
  fidelityOf,
  type Reason,
  type ReportMechanism,
  type ReportStatus,
  type ReportEntry as SchemaReportEntry,
  STATUS_RANK,
} from '@devicelab/schema';
import type { BrowserWideDifference, InheritedSetting } from './session/contexts.js';
import type { BrowserBuild, LaunchPlan, MechanismKind, PlanEntry } from './types.js';

export type { ReportMechanism } from '@devicelab/schema';

/** One report entry (schema `ReportEntry`). */
export type ReportEntry = SchemaReportEntry;

export interface AppliedReport {
  schemaVersion: '1';
  session: { id: string; startedAt: string; endedAt?: string; host: LaunchPlan['host'] };
  profile: { id: string };
  engine: {
    kind: 'full';
    browser: { name: string; version: string; build: BrowserBuild; product?: string; source: string };
    gpu: { tier: string };
  };
  entries: Record<string, ReportEntry>;
  /** Evidence records written by this session (ids `ev_session_<n>`); entries cite them by id. */
  evidence: EvidenceRecord[];
  automation: {
    protocol: 'cdp';
    transport: 'pipe' | 'websocket';
    launchSwitches: { switch: string; fields: string[] }[];
    /**
     * Browser contexts (plans/13 §5.3): `context` isolation, with the number of contexts opened in this browser (a
     * context's own report counts itself, 1). Absent until a context is opened.
     */
    contexts?: { isolation: 'context' | 'browser'; count: number };
  };
  /**
   * A browser context's report (FullSession.newContext): the context, the profile the browser was launched with, the
   * per-context proxy, the context profile's values that are browser-wide and differ (`approximate` or noted in
   * `entries`), and the launch profile's browser-wide settings the context inherits.
   */
  context?: ContextReport;
  /** Per-command init results (@devicelab/instrumentation `InitApplier`): one per command and target. */
  init?: InitCommandResult[];
  summary: Record<ReportStatus, number>;
  warnings: string[];
}

export interface ContextReport {
  id: string;
  browserContextId: string;
  isolation: 'context';
  /** Id of the profile the shared browser was launched with: its per-process values apply to this context. */
  browserProfile: string;
  proxy?: { server: string; bypassList?: string };
  browserWide: BrowserWideDifference[];
  inherited: InheritedSetting[];
}

/** ADR 0010 section 6 mapping from the planner's mechanism kinds. */
export function reportMechanism(kind: MechanismKind): ReportMechanism {
  switch (kind) {
    case 'switch':
    case 'policy':
    case 'preference':
    case 'local-state':
    case 'cdp':
      return 'native-hook';
    case 'acquisition':
    case 'browser-default':
      return 'real-component';
    case 'script-override':
      return 'script-override';
    case 'host':
    case 'os-user':
    case 'resource-control':
    case 'grid':
      return 'host';
    case 'none':
      return 'none';
  }
}

/**
 * Sets an entry's status and reason and re-derives its fidelity. `unsupported` also sets mechanism `none` (the
 * planned mechanism stays visible in `mechanismDetail`); any other status clears a reason that is not given.
 */
export function setStatus(e: ReportEntry, status: ReportStatus, reason?: Reason): void {
  e.status = status;
  if (reason) e.reason = reason;
  else if (status !== 'approximate' && status !== 'unsupported') delete e.reason;
  if (status === 'unsupported') e.mechanism = 'none';
  e.fidelity = fidelityOf(status, e.basis);
}

export interface ReportEntryOptions {
  /** Basis of the profile value when the plan entry carries none (from the resolved profile's provenance). */
  basis?: Basis | undefined;
  /** False when the mechanism data was extracted for another browser version. */
  mechanismDataMatchesVersion?: boolean;
}

export function toReportEntry(e: PlanEntry, opts: ReportEntryOptions = {}): ReportEntry {
  const basis: Basis = e.basis ?? opts.basis ?? (e.requested === undefined ? 'none' : 'authored');
  const unverified = e.expected === 'exact' || e.expected === 'close';
  const status: ReportStatus = unverified ? 'approximate' : e.expected;
  const reason: Reason | undefined = unverified
    ? opts.mechanismDataMatchesVersion === false
      ? { code: 'data-version-mismatch', detail: 'the mechanism data was extracted for another browser version' }
      : { code: 'no-evidence' }
    : e.reason;
  const r: ReportEntry = {
    requested: e.requested,
    expected: e.expected,
    status,
    mechanism: status === 'unsupported' ? 'none' : reportMechanism(e.mechanism),
    mechanismDetail: e.via,
    basis,
    fidelity: fidelityOf(status, basis),
  };
  if (e.applied !== undefined) r.applied = e.applied;
  if (reason) r.reason = reason;
  if (e.note) r.note = e.note;
  if (e.delegatedTo) r.delegatedTo = e.delegatedTo;
  if (e.simulatedBy) r.simulatedBy = e.simulatedBy;
  if (e.dataStatus) r.dataStatus = e.dataStatus;
  if (e.sources?.length) r.sources = [...e.sources];
  return r;
}

export interface EntriesOptions {
  /** Basis lookup for fields whose plan entry has none (@devicelab/profiles `basisAt` on the resolved profile). */
  basisOf?: (field: string) => Basis | undefined;
}

/** Entries keyed by field; a field with several plan entries keeps the one with the lowest expected status. */
export function entriesFromPlan(plan: LaunchPlan, opts: EntriesOptions = {}): Record<string, ReportEntry> {
  const chosen = new Map<string, PlanEntry>();
  for (const e of plan.entries) {
    const prev = chosen.get(e.field);
    if (!prev || STATUS_RANK[e.expected] < STATUS_RANK[prev.expected]) chosen.set(e.field, e);
  }
  const out: Record<string, ReportEntry> = {};
  for (const [field, e] of chosen) {
    out[field] = toReportEntry(e, {
      basis: opts.basisOf?.(field),
      mechanismDataMatchesVersion: plan.browser.mechanismDataMatchesVersion,
    });
  }
  return out;
}

export function summarise(entries: Record<string, ReportEntry>): Record<ReportStatus, number> {
  return countStatuses(entries);
}
