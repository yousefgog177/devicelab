/**
 * Step 6 (merge): writes part files with a provenance map (plans/03 section 2).
 *
 * - Each value becomes `data.<path>` with a provenance entry that names its research record (`file#key`, `field`)
 *   and carries its label and confidence. Unlabelled values (subject definitions) get a record-only entry.
 * - Missing values are listed under `meta.missing` with their status and never appear in `data`.
 * - Values (and missing values) whose target is `schemaPending` (the part-data schema has no field for them yet) go
 *   under `meta.schemaPending` as `{ note, data, provenance, missing? }`, in the same format. No collector uses it at
 *   present (fonts and theme values have schema fields and go into `data`); it stays for the next value that
 *   research finds before the schema has a field for it.
 * - Rejected records are never merged. With `requireApproved` (the default) only records a person approved or
 *   corrected are merged; generators that publish not-yet-reviewed parts pass `requireApproved: false`, and the part
 *   is then `meta.status: "preview"`.
 * - `version` increments only when the content (data, provenance, missing) changes, so re-runs are byte-identical.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type CorePartKind,
  PART_SCHEMAS,
  type PartFile,
  ProvenanceEntry,
  partDirectory,
  type SourceRecord,
} from '@devicelab/schema';
import { compareStrings, getPath, jsonEqual, setPath, sha256Of, sortKeysDeep } from './json.js';
import type { MissingValue, NormalisedValue } from './records.js';
import type { ReviewQueue } from './review.js';

/** `$schema` of generated parts, relative to `profiles/parts/<kind>/`. */
export const PART_SCHEMA_REF = '../../../packages/schema/json-schema/part.schema.json';

export interface MergeInput {
  kind: Exclude<CorePartKind, 'gpu'>;
  id: string;
  values: readonly NormalisedValue[];
  missing: readonly MissingValue[];
  /** Generator path written to `meta.generator`. */
  generator: string;
  /** Date of the research inputs (not today), so output is deterministic. */
  generated: string;
  /** Extra metadata (label, subject, notes). Keys the merge sets itself win. */
  meta?: Record<string, unknown>;
  /** The part currently on disk, for the version number. */
  previous?: PartFile | undefined;
  /** Merge only approved or corrected records (default true). */
  requireApproved?: boolean;
}

export interface MergeResult {
  part: PartFile;
  /** Records left out: rejected, or not approved while `requireApproved` is set. */
  skipped: { id: string; reason: string }[];
}

const APPROVED_STATES = new Set(['approved', 'corrected']);

function provenanceEntry(v: NormalisedValue): ProvenanceEntry {
  const rec = v.record as SourceRecord & Record<string, unknown>;
  const base: Record<string, unknown> = { record: `${v.origin.file}#${v.origin.key}`, field: v.origin.field };
  if (rec.validFor !== undefined) base.validFor = rec.validFor;
  if (v.note !== undefined) base.note = v.note;
  if (!('provenance' in rec) || rec.provenance === undefined) return base as ProvenanceEntry;
  base.provenance = rec.provenance;
  base.confidence = rec.confidence;
  if (rec.status !== undefined) base.status = rec.status;
  if (rec.provenance === 'inferred') base.method = rec.method;
  if (rec.provenance === 'measured' && v.capture !== undefined) base.capture = v.capture;
  return base as ProvenanceEntry;
}

/** Note written to `meta.schemaPending`. */
export const SCHEMA_PENDING_NOTE =
  'Values the @devicelab/schema part-data shape has no field for yet, in the same data/provenance/missing format as the part itself. The resolver ignores them until the schema adds the fields.';

interface ValueMaps {
  data: Record<string, unknown>;
  provenance: Record<string, ProvenanceEntry>;
  missing: Record<string, unknown>;
}

function buildMaps(
  label: string,
  values: readonly NormalisedValue[],
  missingValues: readonly MissingValue[],
): ValueMaps {
  const data: Record<string, unknown> = {};
  const provenance: Record<string, ProvenanceEntry> = {};
  for (const v of values) {
    setPath(data, v.record.path, v.record.value);
    provenance[`data.${v.record.path}`] = provenanceEntry(v);
  }
  const missing: Record<string, unknown> = {};
  for (const m of [...missingValues].sort((a, b) => compareStrings(a.path, b.path))) {
    const clash = values.find(
      (v) => isAncestorOrSelf(m.path, v.record.path) || isAncestorOrSelf(v.record.path, m.path),
    );
    if (clash) throw new Error(`${label}: ${m.path} is listed missing (${m.status}) but has a value`);
    const entry: Record<string, unknown> = {
      status: m.status,
      reason: m.reason,
      record: `${m.origin.file}#${m.origin.key}`,
      field: m.origin.field,
    };
    if (m.probe !== undefined) entry.probe = m.probe;
    missing[`data.${m.path}`] = entry;
  }
  return { data, provenance, missing };
}

const isPending = (x: { target?: string }) => x.target === 'schemaPending';

function isAncestorOrSelf(a: string, b: string): boolean {
  return a === b || b.startsWith(`${a}.`);
}

/** Builds and validates one part. Throws when the part fails its schema or a missing path also has a value. */
export function mergePart(input: MergeInput): MergeResult {
  const requireApproved = input.requireApproved ?? true;
  const skipped: MergeResult['skipped'] = [];
  const merged: NormalisedValue[] = [];
  for (const v of [...input.values].sort((a, b) => compareStrings(a.record.path, b.record.path))) {
    const state = v.record.review?.state ?? 'draft';
    if (state === 'rejected') skipped.push({ id: v.record.id, reason: 'rejected' });
    else if (requireApproved && !APPROVED_STATES.has(state))
      skipped.push({ id: v.record.id, reason: `review ${state}` });
    else merged.push(v);
  }

  const label = `${input.kind}/${input.id}`;
  const { data, provenance, missing } = buildMaps(
    label,
    merged.filter((v) => !isPending(v)),
    input.missing.filter((m) => !isPending(m)),
  );
  const pendingValues = merged.filter(isPending);
  const pendingMissing = input.missing.filter(isPending);
  const pending =
    pendingValues.length > 0 || pendingMissing.length > 0
      ? buildMaps(`${label} (schemaPending)`, pendingValues, pendingMissing)
      : undefined;
  if (pending) {
    for (const [k, e] of Object.entries(pending.provenance)) {
      const r = ProvenanceEntry.safeParse(e);
      if (!r.success) throw new Error(`${label}: meta.schemaPending.provenance ${k}: ${r.error.message}`);
    }
  }

  const counts = {
    measured: 0,
    public: 0,
    inferred: 0,
    unlabelled: 0,
    missing: Object.keys(missing).length + Object.keys(pending?.missing ?? {}).length,
  };
  for (const v of merged) {
    const label = 'provenance' in v.record ? v.record.provenance : undefined;
    if (label === undefined) counts.unlabelled++;
    else counts[label]++;
  }
  const allApproved = merged.length > 0 && merged.every((v) => APPROVED_STATES.has(v.record.review?.state ?? ''));
  const reviewCounts: Record<string, number> = {};
  for (const v of merged) {
    const s = v.record.review?.state ?? 'draft';
    reviewCounts[s] = (reviewCounts[s] ?? 0) + 1;
  }
  const crossChecks: Record<string, number> = {};
  for (const v of merged) {
    const s = v.record.crossCheck?.verdict ?? 'pending';
    crossChecks[s] = (crossChecks[s] ?? 0) + 1;
  }
  const sourceIds = [...new Set(merged.flatMap((v) => v.sourceIds))].sort(compareStrings);

  // schemaPending joins the hash only when present, so parts without it keep their earlier hash.
  const contentSha256 = sha256Of({
    kind: input.kind,
    id: input.id,
    data,
    provenance,
    missing,
    ...(pending ? { schemaPending: pending } : {}),
  });
  const prev = input.previous;
  const prevSha = prev?.meta && typeof prev.meta.contentSha256 === 'string' ? prev.meta.contentSha256 : undefined;
  const version = prev === undefined ? 1 : prevSha === contentSha256 ? prev.version : prev.version + 1;

  const meta: Record<string, unknown> = {
    ...(input.meta ?? {}),
    status: allApproved ? 'reviewed' : 'preview',
    generator: input.generator,
    generated: input.generated,
    counts,
    review: reviewCounts,
    crossChecks,
    sources: sourceIds,
    contentSha256,
  };
  if (Object.keys(missing).length > 0) meta.missing = missing;
  if (pending) {
    const sp: Record<string, unknown> = {
      note: SCHEMA_PENDING_NOTE,
      data: pending.data,
      provenance: pending.provenance,
    };
    if (Object.keys(pending.missing).length > 0) sp.missing = pending.missing;
    meta.schemaPending = sp;
  }

  const raw = {
    $schema: PART_SCHEMA_REF,
    kind: input.kind,
    id: input.id,
    version,
    data,
    provenance,
    meta,
  };
  const part = PART_SCHEMAS[input.kind].parse(raw) as PartFile;
  // Zod strips nothing here (strict objects), but check that every value survived parsing unchanged.
  for (const v of merged.filter((x) => !isPending(x))) {
    if (!jsonEqual(getPath(part.data, v.record.path), v.record.value)) {
      throw new Error(`${input.kind}/${input.id}: ${v.record.path} changed during validation`);
    }
  }
  return { part, skipped };
}

/**
 * Applies review-queue decisions to values before merge: an approved or corrected queue entry replaces the record
 * when its content still matches (a correction always applies); a rejected entry marks the record rejected; pending
 * entries and records not in the queue are unchanged.
 */
export function applyReviewDecisions(values: readonly NormalisedValue[], queue: ReviewQueue): NormalisedValue[] {
  return values.map((v) => {
    const entry = queue.get(v.record.id);
    if (!entry || entry.state === 'pending') return v;
    const sameContent =
      jsonEqual(entry.record.value, v.record.value) && jsonEqual(entry.record.sources, v.record.sources);
    if (entry.state === 'rejected') return sameContent ? { ...v, record: entry.record } : v;
    if (entry.record.review?.state === 'corrected') return { ...v, record: entry.record };
    return sameContent ? { ...v, record: { ...v.record, review: entry.record.review } as SourceRecord } : v;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------------------

const TOP_LEVEL_ORDER = ['$schema', 'kind', 'id', 'version', 'data', 'provenance', 'meta'];

/** Serialises a part: fixed top-level order, sorted keys below, two-space indent, trailing newline. */
export function serialisePart(part: PartFile): string {
  const obj = part as unknown as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const k of TOP_LEVEL_ORDER) if (obj[k] !== undefined) ordered[k] = sortKeysDeep(obj[k]);
  for (const k of Object.keys(obj).sort(compareStrings)) {
    if (!TOP_LEVEL_ORDER.includes(k) && obj[k] !== undefined) ordered[k] = sortKeysDeep(obj[k]);
  }
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export function partPath(partsRoot: string, kind: CorePartKind, id: string): string {
  return join(partsRoot, partDirectory(kind), `${id}.json`);
}

/** Reads a part file if it exists (unvalidated JSON). */
export function readPartFile(file: string): PartFile | undefined {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as PartFile;
}

export type WriteOutcome = 'created' | 'updated' | 'unchanged';

/**
 * Writes a generated part. Refuses to overwrite a file that this generator did not write (hand-written examples and
 * parts from other generators are never touched).
 */
export function writePart(partsRoot: string, part: PartFile, generator: string): WriteOutcome {
  const file = partPath(partsRoot, part.kind as CorePartKind, part.id);
  const text = serialisePart(part);
  if (existsSync(file)) {
    const current = readFileSync(file, 'utf8');
    const existing = JSON.parse(current) as { meta?: { generator?: unknown } };
    if (existing.meta?.generator !== generator) {
      throw new Error(`${file} exists and was not written by ${generator}; refusing to overwrite it`);
    }
    if (current === text) return 'unchanged';
    writeFileSync(file, text);
    return 'updated';
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return 'created';
}
