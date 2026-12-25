/**
 * Step 3 (normalise): plans/03 section 5 source records with their provenance label (phase0-plan.md section 3.1),
 * plus the values research could not give. A value research marks needs-probe, needs-device, needs-decision or
 * needs-build never becomes a record: it becomes a {@link MissingValue} with that status, and merge keeps the path
 * out of the part's data.
 */
import {
  type CaptureMeta,
  type Confidence,
  type PartKind,
  type RecordSource,
  SourceRecord,
  type ValidFor,
  type VerificationStatus,
} from '@devicelab/schema';
import { compareStrings } from './json.js';
import type { ResearchReview } from './research.js';

/** Why a value is missing. The first four are research statuses (research/conventions.md); the last is ours. */
export const MISSING_STATUSES = [
  'needs-probe',
  'needs-device',
  'needs-build',
  'needs-decision',
  'not-in-research',
] as const;
export type MissingStatus = (typeof MISSING_STATUSES)[number];

export interface Subject {
  kind: PartKind;
  id: string;
}

/** Where a value comes from in the research tree: `file#key`, plus the field inside that record. */
export interface Origin {
  file: string;
  key: string;
  field: string;
}

/** A normalised value: the schema-valid source record, its research origin and the registry sources it cites. */
/**
 * Where a value goes in the part: `data` (the default) or `schemaPending`, for values the @devicelab/schema part-data
 * shape has no field for yet. Merge writes those under `meta.schemaPending` with the same provenance format, so they
 * keep their source and label without failing the strict part-data schema. The resolver ignores them.
 */
export type ValueTarget = 'data' | 'schemaPending';

export interface NormalisedValue {
  record: SourceRecord;
  origin: Origin;
  /** Registry ids (registry.ts) of the record's sources, in citation order. */
  sourceIds: readonly string[];
  /** Note copied into the part's provenance entry. */
  note?: string;
  /** Capture metadata copied into a measured value's provenance entry. */
  capture?: CaptureMeta;
  /** Default `data`. */
  target?: ValueTarget;
}

/** A value research does not have. Merge records it under `meta.missing` and never writes a value for it. */
export interface MissingValue {
  subject: Subject;
  path: string;
  status: MissingStatus;
  reason: string;
  origin: Origin;
  /** The planned probe or the decision needed, when research names it. */
  probe?: string;
  /** Default `data`. */
  target?: ValueTarget;
}

export interface Normalised {
  values: NormalisedValue[];
  missing: MissingValue[];
}

/** Confidence object with the band that phase0-plan.md section 3.3 couples to the score. */
export function confidence(score: number, basis?: string): Confidence {
  if (!(score >= 0 && score <= 1)) throw new Error(`confidence score ${score} outside [0, 1]`);
  const band = score >= 0.8 ? 'high' : score >= 0.5 ? 'medium' : 'low';
  return (basis === undefined ? { band, score } : { band, score, basis }) as Confidence;
}

/** phase0-plan.md section 3.3 default scores for the labels the generators use. */
export const CONFIDENCE = {
  /** Public: vendor document, source code or curated dataset. */
  publicPrimary: 0.9,
  /** Public: secondary source. */
  publicSecondary: 0.75,
  /** Measured, deterministic, on a non-reference host. */
  measuredNonReference: 0.9,
} as const;

/** Record id `rec-<kind>-<subject>-<path>`, restricted to the characters SourceRecord allows. */
export function recordId(subject: Subject, path: string): string {
  return `rec-${subject.kind}-${subject.id}-${path}`.replace(/[^A-Za-z0-9._@+-]/g, '_');
}

/** Maps a research review state onto the record review vocabulary. `approved` is never carried over from research. */
export function reviewFromResearch(state: ResearchReview | undefined): NonNullable<SourceRecord['review']> {
  switch (state) {
    case 'cross-checked':
      return { state: 'cross-checked' };
    case 'conflict':
      return { state: 'flagged' };
    case 'rejected':
      return { state: 'rejected' };
    default:
      // draft, missing, and also 'approved': a research file cannot approve a pipeline record; a person does that in
      // the review queue (review.ts).
      return { state: 'draft' };
  }
}

interface BaseInput {
  subject: Subject;
  path: string;
  value: unknown;
  sources: readonly RecordSource[];
  origin: Origin;
  sourceIds: readonly string[];
  review?: ResearchReview;
  validFor?: ValidFor;
  validFrom?: string;
  note?: string;
  capture?: CaptureMeta;
  target?: ValueTarget;
}

function finish(input: BaseInput, labelled: Record<string, unknown>): NormalisedValue {
  if (input.value === undefined) throw new Error(`${input.subject.id} ${input.path}: a record needs a value`);
  const raw: Record<string, unknown> = {
    id: recordId(input.subject, input.path),
    subject: input.subject,
    path: input.path,
    value: input.value,
    sources: input.sources,
    review: reviewFromResearch(input.review),
    ...labelled,
  };
  if (input.validFor !== undefined) raw.validFor = input.validFor;
  if (input.validFrom !== undefined) raw.validFrom = input.validFrom;
  // SourceRecord enforces the label evidence: measured needs a probe source, public a citable source and no probe.
  const record = SourceRecord.parse(raw);
  const out: NormalisedValue = { record, origin: input.origin, sourceIds: input.sourceIds };
  if (input.note !== undefined) out.note = input.note;
  if (input.capture !== undefined) out.capture = input.capture;
  if (input.target !== undefined && input.target !== 'data') out.target = input.target;
  return out;
}

/**
 * A value derived by a named rule from other records (phase0-plan.md section 3.2). The record cites the public sources
 * of the rule; `basis` names the `record#field` inputs, which may be probe outputs (an inferred record carries no
 * probe source itself). Confidence is capped at 0.9 and the status starts `unverified`.
 */
export function inferredValue(
  input: BaseInput & { method: string; basis: readonly string[]; score: number; why: string },
): NormalisedValue {
  return finish(input, {
    provenance: 'inferred',
    confidence: confidence(Math.min(input.score, 0.9), input.why),
    method: input.method,
    basis: [...input.basis],
    status: 'unverified',
  });
}

/** A value stated by a public source (vendor document, source code, spec, dataset). */
export function publicValue(input: BaseInput & { score?: number; basis: string }): NormalisedValue {
  return finish(input, {
    provenance: 'public',
    confidence: confidence(input.score ?? CONFIDENCE.publicPrimary, input.basis),
  });
}

/**
 * A value read by a probe. `reference: false` (the dev host, S8) caps the score at the non-reference default and marks
 * the record `unverified` until a reference host confirms it.
 */
export function measuredValue(
  input: BaseInput & { score?: number; basis: string; reference: boolean; status?: VerificationStatus },
): NormalisedValue {
  if (!input.sources.some((s) => s.kind === 'probe')) {
    throw new Error(`${input.subject.id} ${input.path}: a measured value needs a probe source`);
  }
  const score = Math.min(input.score ?? CONFIDENCE.measuredNonReference, input.reference ? 1 : 0.9);
  const status = input.status ?? (input.reference ? undefined : 'unverified');
  return finish(input, {
    provenance: 'measured',
    confidence: confidence(score, input.basis),
    ...(status === undefined ? {} : { status }),
  });
}

/**
 * A value that defines the subject (an OS build or a display mode chosen by the project, research/pins.json). It is
 * neither measured nor public, so the record carries no label; its source is the decision (`kind: user`).
 */
export function subjectDefinition(input: Omit<BaseInput, 'sources'> & { decision: string }): NormalisedValue {
  return finish({ ...input, sources: [{ kind: 'user', note: input.decision }] }, {});
}

export function missingValue(
  subject: Subject,
  path: string,
  status: MissingStatus,
  reason: string,
  origin: Origin,
  probe?: string,
): MissingValue {
  const out: MissingValue = { subject, path, status, reason, origin };
  if (probe !== undefined) out.probe = probe;
  return out;
}

/** Research status of a valued field (hardware-display.schema.json `valued`, hardware-cpu `status`). */
export type ResearchValueStatus =
  | 'assumed'
  | 'needs-probe'
  | 'needs-device'
  | 'needs-build'
  | 'needs-decision'
  | 'observed'
  | 'observed-on-dev-host'
  | 'derived'
  | 'derived-from-source';

/**
 * The missing status for a research status that gives no usable value, or undefined when the value is usable.
 * `assumed` values are planning guesses without a source, so they are missing until a probe confirms them.
 */
export function missingStatusFor(status: string | undefined): MissingStatus | undefined {
  switch (status) {
    case 'needs-probe':
    case 'needs-device':
    case 'needs-build':
    case 'needs-decision':
      return status;
    case 'assumed':
      return 'needs-probe';
    default:
      return undefined;
  }
}

/** Sorts values and missing entries by subject and path, so generator output does not depend on traversal order. */
export function sortNormalised(n: Normalised): Normalised {
  const key = (s: Subject, p: string) => `${s.kind}/${s.id}\u0000${p}`;
  return {
    values: [...n.values].sort((a, b) =>
      compareStrings(key(a.record.subject as Subject, a.record.path), key(b.record.subject as Subject, b.record.path)),
    ),
    missing: [...n.missing].sort((a, b) => compareStrings(key(a.subject, a.path), key(b.subject, b.path))),
  };
}
