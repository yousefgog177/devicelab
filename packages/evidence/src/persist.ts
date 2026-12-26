/**
 * Moving a session's own evidence into the store (ADR 0010 section 4: "Before the evidence store exists, the session
 * writes its own records into an `evidence` array of the report"). Each `ev_session_<n>` record is completed from the
 * session's key where it lacks a member, stored under its content id, and the entries' citations are rewritten to the
 * stored ids. Probe-verified fields so renew their evidence on every run (plans/08 step 3).
 *
 * The key must describe the same session that wrote the records: its engine configuration is used only for records
 * without one, never to overwrite what the session recorded.
 */
import type { EvidenceRecord, ReportEntry } from '@devicelab/schema';
import type { EvidenceKey } from './currency.js';
import type { EvidenceInput, StoredEvidence } from './store.js';

export interface EvidenceWriter {
  put(input: EvidenceInput): StoredEvidence;
}

export interface PersistedEvidence {
  entries: Record<string, ReportEntry>;
  /** The stored records, in the order of the input records. */
  evidence: StoredEvidence[];
  /** Session id -> stored id. */
  ids: Map<string, string>;
}

/** Stores a report's session evidence and returns the entries citing the stored ids. */
export function persistSessionEvidence(
  store: EvidenceWriter,
  report: { entries: Readonly<Record<string, ReportEntry>>; evidence: readonly EvidenceRecord[] },
  key: EvidenceKey,
  opts: { now?: () => Date } = {},
): PersistedEvidence {
  const now = opts.now ?? (() => new Date());
  const ids = new Map<string, string>();
  const evidence: StoredEvidence[] = [];
  for (const r of report.evidence) {
    const input: EvidenceInput = {
      ...r,
      profileHash: r.profileHash ?? key.profileHash,
      components: r.components ?? { ...key.components },
      at: r.at ?? now().toISOString(),
    };
    if (input.profile === undefined && key.profile !== undefined) input.profile = key.profile;
    if (Object.keys(r.engineConfig).length === 0) input.engineConfig = { ...key.engineConfig };
    const stored = store.put(input);
    ids.set(r.id, stored.id);
    evidence.push(stored);
  }
  const entries: Record<string, ReportEntry> = {};
  for (const [field, e] of Object.entries(report.entries)) {
    entries[field] = e.evidence ? { ...e, evidence: e.evidence.map((id) => ids.get(id) ?? id) } : e;
  }
  return { entries, evidence, ids };
}
