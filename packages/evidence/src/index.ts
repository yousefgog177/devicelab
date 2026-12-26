/**
 * @devicelab/evidence: the evidence store of docs/adr/0010-applied-report-statuses-mechanisms-evidence.md section 4
 * and plans/08-validation.md "Result store and the evidence model".
 *
 * - `EvidenceStore`: content-addressed records under a directory (default `<cache root>/evidence`), with
 *   put/get/query by subject and profile hash; `MemoryEvidenceStore` has the same semantics in memory.
 * - `isCurrent()` / `staleness()`: same profile hash, engine configuration and component versions = current.
 * - `applyStoredEvidence()`: reuses current stored evidence for entries the session could not verify, and marks
 *   entries whose only evidence is stale `approximate` / `stale-evidence`.
 * - `persistSessionEvidence()`: stores a report's `ev_session_<n>` records and rewrites the entries' citations.
 */
export const packageName = '@devicelab/evidence';

export * from './canonical.js';
export * from './currency.js';
export * from './persist.js';
export * from './statuses.js';
export * from './store.js';
