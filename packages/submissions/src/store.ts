/**
 * Storage of raw submissions in the data-pipeline review queue (packages/data-pipeline/src/review.ts).
 *
 *   <dataDir>/queue/submissions/{pending,approved,rejected}/rec-sub-<id>.json   raw submissions (pending on arrival)
 *   <dataDir>/queue/consensus/{pending,approved,rejected}/rec-cons-*.json       consensus candidates (consensus.ts)
 *   <dataDir>/aggregates/                                                        per-group aggregates (aggregates.ts)
 *
 * A raw submission is an unlabelled SourceRecord whose value holds the sanitised capture and the submission
 * metadata. Nothing in it is finer than a date: the history events carry dates only, and file times are set back to
 * midnight UTC of the received date after every write (file ctime and directory times are filesystem-owned; see the
 * package report). The deletion token is stored only as its SHA-256.
 *
 * Deletion goes through ReviewQueue.remove, never through the queue files: a pending submission is removed as asked,
 * a decided (approved or rejected) one only with a stated reason ({@link WITHDRAWN_REASON}, {@link RETENTION_PURGE}).
 */
import { existsSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import {
  QUEUE_STATES,
  type QueueEntry,
  type QueueState,
  type RemoveOptions,
  ReviewQueue,
} from '@devicelab/data-pipeline';
import type { SourceRecord } from '@devicelab/schema';
import type { GroupKey } from './group.js';
import { dateMidnight, isRecord, sameDigest, sha256Hex } from './util.js';

export const INGEST_ACTOR = 'submissions-ingest';
/** Reason given to ReviewQueue.remove when a submitter withdraws a rejected submission with its deletion token. */
export const WITHDRAWN_REASON = 'withdrawn by the submitter (deletion token)';
/** Reason given to ReviewQueue.remove when the retention job deletes an expired submission in any state. */
export const RETENTION_PURGE = 'retention purge';

export interface SubmissionMeta {
  id: string;
  receivedDate: string;
  /** Pseudonymous contributor id (`ck-` + hash of the contributor public key), or null for anonymous uploads. */
  contributor: string | null;
  payloadSha256: string;
  deletionTokenSha256: string;
  /** replay, burst-key, consistency-warn */
  flags: string[];
  checks: { verdict: 'pass' | 'warn' | 'skipped'; warnings: string[] };
  group: GroupKey;
}

export interface RawSubmission {
  meta: SubmissionMeta;
  capture: Record<string, unknown>;
  state: QueueState;
}

export const recordIdOf = (submissionId: string): string => `rec-${submissionId}`;
export const SUBMISSION_ID = /^sub-[0-9a-f]{32}$/;

export class SubmissionStore {
  readonly queue: ReviewQueue;
  readonly queueDir: string;
  private payloadIndex: Map<string, string> | undefined;

  constructor(readonly dataDir: string) {
    this.queueDir = join(dataDir, 'queue', 'submissions');
    this.queue = new ReviewQueue(this.queueDir);
  }

  private index(): Map<string, string> {
    if (!this.payloadIndex) {
      this.payloadIndex = new Map();
      for (const s of this.list())
        if (!this.payloadIndex.has(s.meta.payloadSha256)) this.payloadIndex.set(s.meta.payloadSha256, s.meta.id);
    }
    return this.payloadIndex;
  }

  /** The id of a stored submission with the same measured payload, if any. */
  findPayload(payloadSha256: string): string | undefined {
    return this.index().get(payloadSha256);
  }

  add(meta: SubmissionMeta, capture: Record<string, unknown>): QueueEntry {
    const md = isRecord(capture.metadata) ? capture.metadata : {};
    const os = isRecord(md.host) && isRecord(md.host.os) ? md.host.os : {};
    const gpu = isRecord(md.gpu) ? md.gpu : {};
    const record: SourceRecord = {
      id: recordIdOf(meta.id),
      subject: {
        kind: 'gpu',
        id: `pci-${meta.group.pciVendor.replace(/^0x/, '')}-${meta.group.pciDevice.replace(/^0x/, '')}`,
      },
      path: 'community-submission',
      value: { submission: meta, capture },
      sources: [
        {
          kind: 'probe',
          run: `community-submission/${meta.id}`,
          browser: meta.group.browser,
          os: `${String(os.name ?? 'unknown')}-${String(os.version ?? '')}`,
          driver: typeof gpu.driverVersion === 'string' ? gpu.driverVersion : 'unknown',
          backend: meta.group.backend,
          date: meta.receivedDate,
        },
      ],
      review: {
        state: meta.flags.length ? 'flagged' : 'draft',
        ...(meta.flags.length ? { note: `flags: ${meta.flags.join(', ')}` } : {}),
      },
    };
    const entry = this.queue.enqueue(record, { by: INGEST_ACTOR, at: meta.receivedDate });
    this.blurTimes(meta.receivedDate, recordIdOf(meta.id), entry.state);
    if (!this.index().has(meta.payloadSha256)) this.index().set(meta.payloadSha256, meta.id);
    return entry;
  }

  /** Sets the entry file's and its folder's access and modification times to midnight UTC of the date. */
  private blurTimes(date: string, recordId: string, state: QueueState): void {
    const t = dateMidnight(date);
    const dir = join(this.queueDir, state);
    const file = join(dir, `${recordId}.json`);
    try {
      if (existsSync(file)) utimesSync(file, t, t);
      utimesSync(dir, t, t);
    } catch {
      // best effort: some filesystems refuse directory times
    }
  }

  get(submissionId: string): RawSubmission | undefined {
    if (!SUBMISSION_ID.test(submissionId)) return undefined;
    const e = this.queue.get(recordIdOf(submissionId));
    return e ? toRaw(e) : undefined;
  }

  list(state?: QueueState): RawSubmission[] {
    return this.queue
      .list(state)
      .filter((e) => e.id.startsWith('rec-sub-'))
      .map(toRaw)
      .filter((x): x is RawSubmission => x !== undefined);
  }

  /** Number of stored raw submissions (file names only; nothing is parsed). */
  count(state?: QueueState): number {
    let n = 0;
    for (const st of state ? [state] : QUEUE_STATES) {
      const dir = join(this.queueDir, st);
      if (existsSync(dir)) n += readdirSync(dir).filter((f) => f.startsWith('rec-sub-') && f.endsWith('.json')).length;
    }
    return n;
  }

  /**
   * Deletes a submission when the token matches. Pending and rejected submissions can be withdrawn; the result is
   * the same ("not-found") for an unknown id and a wrong token, so the endpoint is no oracle for ids.
   */
  delete(submissionId: string, token: string): 'deleted' | 'not-found' | 'not-deletable' {
    const s = this.get(submissionId);
    if (!s || !sameDigest(sha256Hex(token), s.meta.deletionTokenSha256)) return 'not-found';
    if (s.state === 'approved') return 'not-deletable';
    this.remove(submissionId, s.state === 'rejected' ? { decidedReason: WITHDRAWN_REASON } : {});
    return 'deleted';
  }

  /**
   * Removes a submission without a token (retention job, operator) through ReviewQueue.remove. A pending submission
   * needs no options; an approved or rejected one needs `decidedReason` (the retention job passes
   * {@link RETENTION_PURGE}), otherwise ReviewQueue.remove throws and nothing changes.
   */
  remove(submissionId: string, options: RemoveOptions = {}): boolean {
    const s = this.get(submissionId);
    if (!s) return false;
    if (!this.queue.remove(recordIdOf(submissionId), options)) return false;
    if (this.payloadIndex?.get(s.meta.payloadSha256) === submissionId) this.payloadIndex = undefined;
    return true;
  }
}

function toRaw(e: QueueEntry): RawSubmission | undefined {
  const v = e.record.value;
  if (!isRecord(v) || !isRecord(v.submission) || !isRecord(v.capture)) return undefined;
  return { meta: v.submission as unknown as SubmissionMeta, capture: v.capture, state: e.state };
}
