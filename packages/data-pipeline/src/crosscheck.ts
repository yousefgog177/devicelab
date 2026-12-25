/**
 * Step 4 (cross-check): compares a record against a second source and records the verdict (plans/03 section 5).
 * A conflict flags the record for review; agreement marks it cross-checked. Neither approves it: only a person does
 * that in the review queue (research/conventions.md, common.schema.json `review`).
 */
import { type RecordSource, SourceRecord } from '@devicelab/schema';
import { jsonEqual, stableStringify } from './json.js';
import type { NormalisedValue, Subject } from './records.js';

/** A value for the same subject and path from another source. */
export interface SecondSource {
  subject: Subject;
  path: string;
  value: unknown;
  sources: readonly RecordSource[];
  /** Short name for notes, e.g. `research/crosscheck/R3-verdicts.json X3.14` or `pins.json`. */
  label: string;
  /** Compare only the keys the second source gives (it states part of an object value, e.g. width and height). */
  subset?: boolean;
}

export interface Tolerance {
  /** Allowed absolute difference for numbers. */
  abs?: number;
  /** Allowed relative difference for numbers (fraction of the larger magnitude). */
  rel?: number;
}

export type Verdict = 'agree' | 'conflict' | 'single-source';

export interface CrossCheckResult {
  recordId: string;
  subject: Subject;
  path: string;
  verdict: Verdict;
  note: string;
  value: unknown;
  other?: { value: unknown; label: string };
}

export interface CrossCheckOptions {
  /** Who ran the check (an agent or script name; never a reviewer). */
  by: string;
  /** Date of the check, YYYY-MM-DD. Passed in so output stays deterministic. */
  at: string;
  tolerance?: Tolerance;
}

function numbersAgree(a: number, b: number, t: Tolerance): boolean {
  const diff = Math.abs(a - b);
  if (diff === 0) return true;
  if (t.abs !== undefined && diff <= t.abs) return true;
  if (t.rel !== undefined && diff <= t.rel * Math.max(Math.abs(a), Math.abs(b))) return true;
  return false;
}

/** Deep comparison with numeric tolerance. Arrays compare element-wise in order; objects key by key. */
export function valuesAgree(a: unknown, b: unknown, t: Tolerance = {}): boolean {
  if (typeof a === 'number' && typeof b === 'number') return numbersAgree(a, b, t);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => valuesAgree(x, b[i], t));
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (!jsonEqual(ka, kb)) return false;
    return ka.every((k) => valuesAgree((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], t));
  }
  return a === b;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function sameSubject(a: Subject, b: Subject): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/**
 * Cross-checks one value. Returns the value with `record.crossCheck` set and the review state moved:
 * conflict -> flagged, agree -> cross-checked (only from draft). An approved, corrected or rejected state is never
 * changed here.
 */
export function crossCheck(
  value: NormalisedValue,
  second: SecondSource | undefined,
  opts: CrossCheckOptions,
): { value: NormalisedValue; result: CrossCheckResult } {
  const rec = value.record;
  const subject = rec.subject as Subject;
  let verdict: Verdict;
  let note: string;
  if (second === undefined) {
    verdict = 'single-source';
    note = 'no second source in research for this value';
  } else {
    if (!sameSubject(subject, second.subject) || second.path !== rec.path) {
      throw new Error(
        `cross-check of ${rec.id} against ${second.subject.id} ${second.path}: different subject or path`,
      );
    }
    const mine =
      second.subset === true && isObject(rec.value) && isObject(second.value)
        ? Object.fromEntries(Object.keys(second.value).map((k) => [k, (rec.value as Record<string, unknown>)[k]]))
        : rec.value;
    const ok = valuesAgree(mine, second.value, opts.tolerance ?? {});
    verdict = ok ? 'agree' : 'conflict';
    note = ok
      ? `agrees with ${second.label}`
      : `conflicts with ${second.label}: ${stableStringify(rec.value, 0)} vs ${stableStringify(second.value, 0)}`;
  }
  const state = rec.review?.state ?? 'draft';
  let review = rec.review ?? { state: 'draft' as const };
  if (verdict === 'conflict' && (state === 'draft' || state === 'cross-checked')) {
    review = { state: 'flagged', note };
  } else if (verdict === 'agree' && state === 'draft') {
    review = { state: 'cross-checked' };
  }
  const record = SourceRecord.parse({ ...rec, crossCheck: { verdict, by: opts.by, at: opts.at, note }, review });
  const result: CrossCheckResult = { recordId: rec.id, subject, path: rec.path, verdict, note, value: rec.value };
  if (second !== undefined) result.other = { value: second.value, label: second.label };
  return { value: { ...value, record }, result };
}

/**
 * Cross-checks every value against the second sources that match its subject and path. Values with no match get
 * `single-source`. More than one second source for a value is checked in order; the first conflict wins.
 */
export function crossCheckAll(
  values: readonly NormalisedValue[],
  seconds: readonly SecondSource[],
  opts: CrossCheckOptions,
): { values: NormalisedValue[]; results: CrossCheckResult[] } {
  const outValues: NormalisedValue[] = [];
  const results: CrossCheckResult[] = [];
  for (const v of values) {
    const matches = seconds.filter(
      (s) => sameSubject(s.subject, v.record.subject as Subject) && s.path === v.record.path,
    );
    if (matches.length === 0) {
      const r = crossCheck(v, undefined, opts);
      outValues.push(r.value);
      results.push(r.result);
      continue;
    }
    let checked = crossCheck(v, matches[0], opts);
    for (const m of matches.slice(1)) {
      if (checked.result.verdict === 'conflict') break;
      checked = crossCheck(v, m, opts);
    }
    outValues.push(checked.value);
    results.push(checked.result);
  }
  return { values: outValues, results };
}

/** The conflicts of a cross-check run. */
export function conflicts(results: readonly CrossCheckResult[]): CrossCheckResult[] {
  return results.filter((r) => r.verdict === 'conflict');
}
