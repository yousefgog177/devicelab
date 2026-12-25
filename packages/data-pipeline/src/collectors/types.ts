import type { CorePartKind } from '@devicelab/schema';
import type { SecondSource } from '../crosscheck.js';
import type { Normalised } from '../records.js';

/** One subject a collector found in research, normalised and ready to cross-check and merge. */
export interface CollectedSubject {
  kind: Exclude<CorePartKind, 'gpu'>;
  /** Id of the subject in research (`intel-core-i7-1165g7`, `1080p-100pct`, `windows-11-26100`). */
  subjectId: string;
  /** Part id: the subject id, unless an existing hand-written part already uses it (see PART_ID_OVERRIDES). */
  partId: string;
  normalised: Normalised;
  /** Second sources for the cross-check step. */
  seconds: SecondSource[];
  /** Part metadata beyond what merge sets. */
  meta: Record<string, unknown>;
  /** Date of the research inputs. */
  generated: string;
}

/** A research subject no part is generated for, and why. */
export interface SkippedSubject {
  kind: CorePartKind;
  subjectId: string;
  status: string;
  note: string;
  /**
   * What research does give for the subject, when a part cannot be written only because a value the part-data
   * schema requires is missing (fonts `families`). Never merged; kept for inspection and tests.
   */
  collected?: CollectedSubject;
}

export interface CollectorOutput {
  subjects: CollectedSubject[];
  skipped: SkippedSubject[];
}

/**
 * Part ids that differ from the research subject id because a hand-written example part (meta.status "example")
 * already uses the subject id. The examples are owned by another package and are never overwritten.
 */
export const PART_ID_OVERRIDES: Readonly<Record<string, string>> = {
  'display/1080p-100pct': '1080p-100pct-generated',
  'display/1440p-125pct': '1440p-125pct-generated',
  'os/windows-11-26100': 'windows-11-26100-generated',
};

/**
 * Part id of a research subject: the override if there is one, else the subject id with dots replaced by dashes
 * (part ids are `[a-z0-9-]{3,120}`, so `ubuntu-24.04` becomes `ubuntu-24-04`).
 */
export function partIdFor(kind: CorePartKind, subjectId: string): string {
  return PART_ID_OVERRIDES[`${kind}/${subjectId}`] ?? subjectId.replace(/\./g, '-');
}
