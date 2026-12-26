/**
 * Vocabulary shared by the packages that check and apply a profile: rule findings (plans/03 section 6) and the
 * applied report (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md, accepted 2026-12-25).
 *
 * Every report entry answers four questions with four fields (ADR 0010 section 1):
 * - `status`: does the session deliver the profile's value or behaviour? (`ReportStatus`, set only after the run;
 *   plan entries carry the same enum as `expected`);
 * - `basis`: where did the profile's value come from? (`Basis`, from the profile's provenance chain);
 * - `fidelity`: how close is the session to the real target device? (`Fidelity`, derived by `fidelityOf()` from
 *   `status` and `basis`, never written by hand);
 * - `dataStatus`: what is still unverified in the data behind it? (`ReportDataStatus`).
 *
 * @devicelab/full and @devicelab/graphics import these instead of declaring their own unions.
 */
import * as z from 'zod';

// ---------------------------------------------------------------------------------------------------------------
// Statuses (ADR 0010 section 2)
// ---------------------------------------------------------------------------------------------------------------

/** Report statuses in rank order, highest first (ADR 0010 section 2). */
export const REPORT_STATUSES = ['exact', 'close', 'reported', 'approximate', 'simulated', 'unsupported'] as const;
export const ReportStatus = z.enum(REPORT_STATUSES).meta({
  id: 'ReportStatus',
  description: 'Does the session deliver the profile value? exact needs current evidence (ADR 0010 section 2)',
});
export type ReportStatus = z.infer<typeof ReportStatus>;

/** Rank of each status (higher is better). When several plan entries cover one field, the lowest rank wins. */
export const STATUS_RANK: Readonly<Record<ReportStatus, number>> = Object.freeze({
  exact: 5,
  close: 4,
  reported: 3,
  approximate: 2,
  simulated: 1,
  unsupported: 0,
});

/** The lower-ranked of two statuses. */
export function lowerStatus(a: ReportStatus, b: ReportStatus): ReportStatus {
  return STATUS_RANK[b] < STATUS_RANK[a] ? b : a;
}

/** A zeroed count per status. */
export function emptyStatusCounts(): Record<ReportStatus, number> {
  return { exact: 0, close: 0, reported: 0, approximate: 0, simulated: 0, unsupported: 0 };
}

/** Counts per status. */
export function countStatuses(
  entries: Iterable<{ status: ReportStatus }> | Readonly<Record<string, { status: ReportStatus }>>,
): Record<ReportStatus, number> {
  const s = emptyStatusCounts();
  const list =
    Symbol.iterator in entries ? [...(entries as Iterable<{ status: ReportStatus }>)] : Object.values(entries);
  for (const e of list) s[e.status]++;
  return s;
}

// ---------------------------------------------------------------------------------------------------------------
// Basis and fidelity (ADR 0010 section 5)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Where the profile's value came from: the dataset label of the provenance entry that applies (`measured`, `public`,
 * `inferred`), `authored` for a value written without a labelled record (hand-written values, built-in defaults),
 * `none` for an entry without a requested value.
 */
export const BASES = ['measured', 'public', 'inferred', 'authored', 'none'] as const;
export const Basis = z.enum(BASES).meta({ id: 'Basis', description: 'ADR 0010 section 5' });
export type Basis = z.infer<typeof Basis>;

/** How close the session is to the real target device. Derived by {@link fidelityOf}; never written by hand. */
export const FIDELITIES = ['exact', 'close', 'approximate', 'predicted', 'none'] as const;
export const Fidelity = z.enum(FIDELITIES).meta({ id: 'Fidelity', description: 'ADR 0010 section 5, derived' });
export type Fidelity = z.infer<typeof Fidelity>;

/**
 * ADR 0010 section 5 table. An `inferred` value without a validated transfer is `predicted` whatever the session
 * delivers (research/gpu-dataset/phase0-plan.md section 3.3: inferred values are "never reported as backed"; owner
 * decision 5 in docs/OWNER-QUESTIONS.md). `none` basis is treated like an authored value.
 */
export function fidelityOf(status: ReportStatus, basis: Basis, opts: { validatedTransfer?: boolean } = {}): Fidelity {
  if (status === 'simulated' || status === 'unsupported') return 'none';
  if (basis === 'inferred' && !opts.validatedTransfer) return 'predicted';
  if (status === 'exact') return 'exact';
  if (status === 'close') return 'close';
  return 'approximate';
}

// ---------------------------------------------------------------------------------------------------------------
// Reasons (ADR 0010 section 3)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Stable reason codes for `approximate` and `unsupported`. The first nine are ADR 0010 section 3's; the next three
 * were added when the vocabulary was implemented (2026-12-25):
 * - `mechanism-limited`: the mechanism cannot express the requested value; the nearest value it supports applies
 *   (a snapped zoom step, a clamped device memory, hdr10 for Rec. 2020);
 * - `unknown-input`: the plan depends on an input nobody supplied (host capabilities, conditional list entries);
 * - `host-workaround`: a reviewed host-GPU stability workaround is kept on a cross-vendor profile (owner decision 7
 *   in docs/OWNER-QUESTIONS.md), so the profile vendor's workaround set is not delivered alone.
 *
 * Added 2026-12-26 for Brave in full mode:
 * - `browser-modified`: the browser itself changes the value pages read, on purpose and outside devicelab's control
 *   (Brave's farbling randomises some values per site and per browser session; its language reduction keeps only the
 *   first language), so no read-back can make the entry `exact`.
 */
export const REASON_CODES = [
  'host-limited',
  'readback-mismatch',
  'version-mismatch',
  'no-evidence',
  'stale-evidence',
  'data-version-mismatch',
  'not-applied',
  'delegate-missing',
  'no-mechanism',
  'mechanism-limited',
  'unknown-input',
  'host-workaround',
  'browser-modified',
] as const;
export const ReasonCode = z.enum(REASON_CODES).meta({ id: 'ReasonCode', description: 'ADR 0010 section 3' });
export type ReasonCode = z.infer<typeof ReasonCode>;

/** A reason: a stable code plus optional free text. */
export const Reason = z.strictObject({ code: ReasonCode, detail: z.string().optional() }).meta({ id: 'Reason' });
export type Reason = z.infer<typeof Reason>;

// ---------------------------------------------------------------------------------------------------------------
// Mechanisms and verifiers (ADR 0010 sections 4 and 6)
// ---------------------------------------------------------------------------------------------------------------

/** How the value is delivered. `none` is allowed only with `unsupported`. */
export const REPORT_MECHANISMS = [
  'real-component',
  'native-hook',
  'data',
  'implementation',
  'script-override',
  'host',
  'none',
] as const;
export const ReportMechanism = z.enum(REPORT_MECHANISMS).meta({ id: 'ReportMechanism' });
export type ReportMechanism = z.infer<typeof ReportMechanism>;

/** Evidence kinds (ADR 0010 section 4). plans/09's `automation` kind is left to the ADR that owns that area. */
export const VERIFIERS = ['probe', 'wpt', 'parity', 'netlab', 'real-device', 'contract'] as const;
export const VerifiedBy = z.enum(VERIFIERS).meta({ id: 'VerifiedBy' });
export type VerifiedBy = z.infer<typeof VerifiedBy>;

/** Data verification state: the GPU dataset's terms plus the mechanism-data terms, unchanged (ADR 0010 section 1). */
export const REPORT_DATA_STATUSES = [
  'unverified',
  'needs-probe',
  'needs-device',
  'blocked-licence',
  'documented',
  'unsupported',
  'not-applied',
  'not-in-data',
] as const;
export const ReportDataStatus = z.enum(REPORT_DATA_STATUSES).meta({ id: 'ReportDataStatus' });
export type ReportDataStatus = z.infer<typeof ReportDataStatus>;

// ---------------------------------------------------------------------------------------------------------------
// Evidence (ADR 0010 section 4; plans/08 "The evidence record")
// ---------------------------------------------------------------------------------------------------------------

export const EVIDENCE_ID_PATTERN = /^ev_[A-Za-z0-9_-]+$/;
/** Evidence-record id (`ev_session_1` for records a session writes before the evidence store exists). */
export const EvidenceId = z.string().regex(EVIDENCE_ID_PATTERN, 'expected an evidence id such as ev_session_1');

/**
 * One verification observation. Current evidence has the session's profile hash, engine config and components.
 * @devicelab/evidence stores these records content-addressed and decides which are current (ADR 0010 section 4).
 */
export const EvidenceRecord = z
  .strictObject({
    id: EvidenceId,
    kind: VerifiedBy,
    /** The report field the observation is about. */
    subject: z.string().min(1),
    /** Id of the profile the observation was made with, so a later edit of that profile reads as stale evidence. */
    profile: z.string().optional(),
    profileHash: z.string().optional(),
    /** Browser name, version and executable hash, or the lite realm, GPU backend and transport. */
    engineConfig: z.record(z.string(), z.unknown()),
    /** Component name -> version. */
    components: z.record(z.string(), z.string()).optional(),
    /** Realms the observation was made in (`window`, `worker`, ...). */
    realms: z.array(z.string()).min(1),
    expected: z.unknown(),
    observed: z.unknown(),
    match: z.boolean(),
    /** ISO time of the observation. */
    at: z.string().optional(),
  })
  .meta({ id: 'EvidenceRecord' });
export type EvidenceRecord = z.infer<typeof EvidenceRecord>;

/** A measured bound for `close` (corpus, metric, bound; thresholds belong to ADR 5 and ADR 6). */
export const Measurement = z
  .strictObject({
    corpus: z.string().min(1),
    metric: z.string().min(1),
    bound: z.number(),
    value: z.number().optional(),
  })
  .meta({ id: 'Measurement' });
export type Measurement = z.infer<typeof Measurement>;

// ---------------------------------------------------------------------------------------------------------------
// Report entry and report
// ---------------------------------------------------------------------------------------------------------------

const reportEntryShape = z.strictObject({
  requested: z.unknown(),
  applied: z.unknown().optional(),
  observed: z.unknown().optional(),
  /** What the plan expected (plan-time status). */
  expected: ReportStatus,
  /** What the session delivers; set after the run (in a dry run: what can be said before it). */
  status: ReportStatus,
  mechanism: ReportMechanism,
  /** `<kind>:<reference>`: `switch:--lang`, `policy:QuicAllowed`, `cdp:Emulation.setTimezoneOverride`. */
  mechanismDetail: z.string(),
  verifiedBy: z.array(VerifiedBy).optional(),
  /** Evidence-record ids. */
  evidence: z.array(EvidenceId).optional(),
  /** Research citations for the mechanism (file paths or URLs). Never evidence; never award a status. */
  sources: z.array(z.string()).optional(),
  basis: Basis,
  /** Derived: always `fidelityOf(status, basis)`. */
  fidelity: Fidelity,
  measurements: z.array(Measurement).optional(),
  deviation: z.string().optional(),
  reason: Reason.optional(),
  realms: z.array(z.string()).optional(),
  dataStatus: ReportDataStatus.optional(),
  /** Human caveat that does not change the status. */
  note: z.string().optional(),
  /** The package that must act for the entry to hold (`@devicelab/instrumentation`). */
  delegatedTo: z.string().optional(),
  /** The layer label that supplied the profile value (`part gpu/nvidia-rtx-5070-ti v1`). */
  source: z.string().optional(),
  /** For `simulated`: the launch option that turned the test double on. */
  simulatedBy: z.string().optional(),
});

/** The rules ADR 0010 sections 2 and 6 attach to each status, as messages (empty when the entry is consistent). */
export function reportEntryIssues(e: z.infer<typeof reportEntryShape>): string[] {
  const issues: string[] = [];
  if (e.fidelity !== fidelityOf(e.status, e.basis)) {
    issues.push(`fidelity ${e.fidelity} is not fidelityOf(${e.status}, ${e.basis}) = ${fidelityOf(e.status, e.basis)}`);
  }
  if (e.mechanism === 'none' && e.status !== 'unsupported')
    issues.push('mechanism none is allowed only with unsupported');
  if (e.status === 'unsupported' && e.mechanism !== 'none') issues.push('unsupported needs mechanism none');
  if ((e.status === 'unsupported' || e.status === 'approximate') && !e.reason)
    issues.push(`${e.status} needs a reason`);
  if ((e.status === 'exact' || e.status === 'close') && !e.evidence?.length) {
    issues.push(`${e.status} needs at least one current evidence id`);
  }
  if (e.status === 'close' && !e.measurements?.length) issues.push('close needs measurements');
  if (e.status === 'simulated' && !e.simulatedBy) issues.push('simulated needs the launch option (simulatedBy)');
  return issues;
}

/** One entry of the applied report (ADR 0010 sections 1-6). */
export const ReportEntry = reportEntryShape
  .superRefine((e, ctx) => {
    for (const message of reportEntryIssues(e)) ctx.addIssue({ code: 'custom', message });
  })
  .meta({ id: 'ReportEntry' });
export type ReportEntry = z.infer<typeof ReportEntry>;

// ---------------------------------------------------------------------------------------------------------------
// Runtime updates (plans/03 section 3 "Runtime overrides", plans/09 "Runtime changes during a test")
// ---------------------------------------------------------------------------------------------------------------

/** One profile path a runtime update changed (a leaf, or a whole object that appeared or went). */
export const RuntimeFieldChange = z
  .strictObject({ field: z.string().min(1), from: z.unknown(), to: z.unknown() })
  .meta({ id: 'RuntimeFieldChange' });
export type RuntimeFieldChange = z.infer<typeof RuntimeFieldChange>;

/**
 * One `env.update(patch)` of a running session. The patch is the profile's highest layer (`source`, layer `runtime`
 * in the provenance); the entries it changed are rebuilt and read back, and keep their evidence in `evidence`. The
 * report's `entries` always show the latest values; this list is the history (ADR 0010 allows extra report keys).
 */
export const RuntimeUpdateRecord = z
  .strictObject({
    /** 1 for the session's first update. */
    seq: z.number().int().positive(),
    /** ISO time the update was applied. */
    at: z.string(),
    /** The provenance source of the runtime layer (`runtime:1`). */
    source: z.string().min(1),
    /** The layer's label (`runtime update 1`). */
    label: z.string().optional(),
    /** The patch as given. */
    patch: z.unknown(),
    changes: z.array(RuntimeFieldChange),
    /** Report entries the update rebuilt. */
    entries: z.array(z.string()),
    /** How the change reached the session: `cdp:<method>` (full) or `lite:<surface>` (lite). */
    mechanisms: z.array(z.string()),
    /** Existing targets (pages, iframes, workers) or windows (lite: pages and frames) the change was sent to. */
    targets: z.number().int().nonnegative().optional(),
    /** Read-back evidence recorded for the update. */
    evidence: z.array(EvidenceId).optional(),
    warnings: z.array(z.string()).optional(),
  })
  .meta({ id: 'RuntimeUpdateRecord' });
export type RuntimeUpdateRecord = z.infer<typeof RuntimeUpdateRecord>;

/**
 * The applied report: the shared core of @devicelab/full's session report and the devicelab report document. Other
 * top-level keys (the document's `kind`, `phase`, `config`, ...) are allowed; entries are strict.
 */
export const AppliedReport = z
  .looseObject({
    schemaVersion: z.literal('1'),
    session: z.looseObject({
      id: z.string().nullable(),
      startedAt: z.string().optional(),
      endedAt: z.string().optional(),
      host: z.looseObject({ os: z.string(), arch: z.string() }),
    }),
    profile: z.looseObject({ id: z.string(), hash: z.string().optional() }),
    engine: z.looseObject({
      kind: z.enum(['full', 'lite']),
      browser: z.looseObject({ name: z.string(), version: z.string() }).optional(),
      gpu: z.looseObject({ tier: z.string() }).optional(),
    }),
    entries: z.record(z.string(), ReportEntry),
    /** Evidence records the session wrote (ids `ev_session_<n>`), so the report is self-contained. */
    evidence: z.array(EvidenceRecord),
    summary: z.record(ReportStatus, z.number().int().nonnegative()),
    warnings: z.array(z.string()),
    /** `env.update()` history, oldest first; absent when the session had no runtime update. */
    runtimeUpdates: z.array(RuntimeUpdateRecord).optional(),
  })
  .meta({ id: 'AppliedReport' });
export type AppliedReport = z.infer<typeof AppliedReport>;

// ---------------------------------------------------------------------------------------------------------------
// Rule findings (plans/03 section 6)
// ---------------------------------------------------------------------------------------------------------------

export const RULE_SEVERITIES = ['error', 'warning', 'info'] as const;
export const RuleSeverity = z.enum(RULE_SEVERITIES);
export type RuleSeverity = z.infer<typeof RuleSeverity>;

/**
 * One finding of the rules engine on a resolved profile, as @devicelab/profiles receives it from its `check` hook.
 * `path` is the first offending profile path; `paths` lists all of them.
 */
export const RuleFinding = z
  .strictObject({
    rule: z.string().min(1),
    severity: RuleSeverity,
    path: z.string().optional(),
    message: z.string(),
    paths: z.array(z.string()).optional(),
    /** Spec URLs and data source paths the rule cites. */
    cites: z.array(z.string()).optional(),
    /** Profile paths and values that would satisfy the rule. */
    fix: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: 'RuleFinding' });
export type RuleFinding = z.infer<typeof RuleFinding>;
