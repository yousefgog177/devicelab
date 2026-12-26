/**
 * Report statuses from stored evidence (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md sections 2-4;
 * plans/08-validation.md "How a report entry gets its status").
 *
 * `applyStoredEvidence()` takes the entries a session built from its own read-backs and the store, and returns new
 * entries. The input is not changed. For each entry it reads the stored records about the same subject that belong to
 * the session's profile: the same profile hash, or the same profile id with another hash (an edited profile). Of
 * those, a record is current when profile hash, engine configuration and component versions all equal the session's
 * (`isCurrent`); the rest are stale.
 *
 * Among the current records the newest of each kind counts, and the strongest kind decides. Strength runs from
 * real-device, through parity and the suites (wpt, netlab, contract), down to probe (plans/08 step 2).
 *
 * - **Planned `exact` that the session could not verify** (`approximate` with `no-evidence`, or `stale-evidence` from
 *   an earlier pass):
 *   - the deciding record matches and the matching records cover every realm the entry lists: `exact`, citing them;
 *   - the deciding record disagrees: `approximate` / `readback-mismatch`, citing it;
 *   - no current record, but a stale one: `approximate` / `stale-evidence`, naming the newest stale record and what
 *     changed. Stale records are not cited in `evidence`, which holds only ids that back the status.
 * - **`exact` from the session's own read-back:** stays `exact` unless a current record of a stronger kind than the
 *   session's own disagrees; then `approximate` / `readback-mismatch`, citing it.
 * - **Everything else is left alone:** a session read-back that disagrees wins over the store (it is the newest
 *   observation), nothing makes `reported` `exact`, and `close` needs measurements the store does not carry.
 */
import { fidelityOf, type Reason, type ReportEntry, type ReportStatus, type VerifiedBy } from '@devicelab/schema';
import { canonicalJson } from './canonical.js';
import { describeStaleFields, type EvidenceKey, isCurrent, staleness } from './currency.js';
import { byNewest, type EvidenceLookup, type StoredEvidence } from './store.js';

/** Evidence strength (plans/08 step 2): real-device over parity over the suites over probe. */
export const EVIDENCE_STRENGTH: Readonly<Record<VerifiedBy, number>> = Object.freeze({
  'real-device': 3,
  parity: 2,
  wpt: 1,
  netlab: 1,
  contract: 1,
  probe: 0,
});

export interface EvidenceChange {
  field: string;
  from: { status: ReportStatus; reason?: Reason };
  to: { status: ReportStatus; reason?: Reason };
  /** Stored evidence ids the entry now cites. */
  cited: string[];
}

export interface StoredEvidenceResult {
  /** Every entry; changed ones are new objects. */
  entries: Record<string, ReportEntry>;
  /** The stored records the entries now cite, for the report's `evidence` array (the report stays self-contained). */
  evidence: StoredEvidence[];
  changes: EvidenceChange[];
}

/** Upgrades and downgrades report statuses from the store, per ADR 0010. Reads the lookup; writes nothing. */
export function applyStoredEvidence(
  entries: Readonly<Record<string, ReportEntry>>,
  lookup: EvidenceLookup,
  key: EvidenceKey,
): StoredEvidenceResult {
  const out: Record<string, ReportEntry> = {};
  const cited = new Map<string, StoredEvidence>();
  const changes: EvidenceChange[] = [];

  for (const [field, entry] of Object.entries(entries)) {
    const next = decide(field, entry, lookup, key);
    if (!next) {
      out[field] = entry;
      continue;
    }
    out[field] = next.entry;
    for (const r of next.cite) cited.set(r.id, r);
    changes.push({
      field,
      from: summary(entry),
      to: summary(next.entry),
      cited: next.cite.map((r) => r.id),
    });
  }
  return { entries: out, evidence: [...cited.values()].sort(byNewest), changes };
}

interface Decision {
  entry: ReportEntry;
  cite: StoredEvidence[];
}

function decide(field: string, entry: ReportEntry, lookup: EvidenceLookup, key: EvidenceKey): Decision | undefined {
  const unverified =
    entry.expected === 'exact' &&
    entry.status === 'approximate' &&
    (entry.reason?.code === 'no-evidence' || entry.reason?.code === 'stale-evidence');
  const sessionExact = entry.status === 'exact';
  if (!unverified && !sessionExact) return undefined;

  const candidates = lookup
    .query({ subject: field })
    .filter((r) => r.profileHash === key.profileHash || (key.profile !== undefined && r.profile === key.profile));
  const current = candidates.filter((r) => isCurrent(r, key));
  const stale = candidates.filter((r) => !isCurrent(r, key));

  // The newest current record of each kind; the strongest kind decides.
  const latest = new Map<VerifiedBy, StoredEvidence>();
  for (const r of current) if (!latest.has(r.kind)) latest.set(r.kind, r);
  const ranked = [...latest.values()].sort((a, b) => EVIDENCE_STRENGTH[b.kind] - EVIDENCE_STRENGTH[a.kind]);
  const deciding = ranked[0];

  if (sessionExact) {
    const own = Math.max(-1, ...(entry.verifiedBy ?? []).map((k) => EVIDENCE_STRENGTH[k]));
    if (!deciding || deciding.match || EVIDENCE_STRENGTH[deciding.kind] <= own) return undefined;
    return { entry: mismatch(entry, deciding), cite: [deciding] };
  }

  if (deciding) {
    if (!deciding.match) return { entry: mismatch(entry, deciding), cite: [deciding] };
    const matching = ranked.filter((r) => r.match);
    const covered = new Set(matching.flatMap((r) => r.realms));
    const missing = (entry.realms ?? []).filter((realm) => !covered.has(realm));
    if (missing.length) {
      const next = copy(entry);
      next.reason = {
        code: 'no-evidence',
        detail: `stored evidence ${matching.map((r) => r.id).join(', ')} does not cover realm ${missing.join(', ')}`,
      };
      return { entry: next, cite: [] };
    }
    const next = copy(entry);
    next.status = 'exact';
    next.fidelity = fidelityOf('exact', next.basis);
    next.observed = deciding.observed;
    next.evidence = unique([...(entry.evidence ?? []), ...matching.map((r) => r.id)]);
    next.verifiedBy = unique([...(entry.verifiedBy ?? []), ...matching.map((r) => r.kind)]);
    next.realms = unique([...(entry.realms ?? []), ...covered]);
    delete next.reason;
    delete next.deviation;
    return { entry: next, cite: matching };
  }

  const newestStale = stale[0];
  if (!newestStale) return undefined;
  const { fields, differences } = staleness(newestStale, key);
  const next = copy(entry);
  next.reason = {
    code: 'stale-evidence',
    detail: `stored ${newestStale.kind} evidence ${newestStale.id} (${newestStale.at}) was recorded with ${describeStaleFields(fields)}: ${differences.join('; ')}`,
  };
  return { entry: next, cite: [] };
}

function mismatch(entry: ReportEntry, r: StoredEvidence): ReportEntry {
  const next = copy(entry);
  next.status = 'approximate';
  next.fidelity = fidelityOf('approximate', next.basis);
  next.observed = r.observed;
  next.evidence = unique([...(entry.evidence ?? []), r.id]);
  next.verifiedBy = unique([...(entry.verifiedBy ?? []), r.kind]);
  next.deviation = `stored ${r.kind} evidence observed ${canonicalJson(r.observed)}, expected ${canonicalJson(r.expected)}`;
  next.reason = { code: 'readback-mismatch', detail: `stored ${r.kind} evidence ${r.id} (${r.at}) disagrees` };
  return next;
}

function copy(e: ReportEntry): ReportEntry {
  const next: ReportEntry = { ...e };
  if (e.evidence) next.evidence = [...e.evidence];
  if (e.verifiedBy) next.verifiedBy = [...e.verifiedBy];
  if (e.realms) next.realms = [...e.realms];
  if (e.reason) next.reason = { ...e.reason };
  return next;
}

function summary(e: ReportEntry): { status: ReportStatus; reason?: Reason } {
  return e.reason ? { status: e.status, reason: { ...e.reason } } : { status: e.status };
}

const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
