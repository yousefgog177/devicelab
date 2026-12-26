/**
 * Reviewer path into the data-pipeline review queues (phase0-plan.md section 5.5, plans/03 section 5 review CLI).
 *
 *   submissions  raw submissions (<dataDir>/queue/submissions): a reviewer rejects a poisoned or broken upload, so it
 *                is left out of consensus and aggregates; an approved one can no longer be withdrawn by its token.
 *   consensus    candidate values (<dataDir>/queue/consensus): approval promotes a value to community-accepted.
 *
 * Decisions go through ReviewQueue.approve / reject, which refuse empty and automated reviewer names. Listings show
 * the review facts only (ids, received date, group, flags, check results), never the capture body.
 */
import type { HumanDecision, QueueEntry, QueueState } from '@devicelab/data-pipeline';
import { consensusQueue } from './consensus.js';
import { groupKeyString } from './group.js';
import { recordIdOf, type SubmissionStore } from './store.js';
import { isRecord } from './util.js';

/** The value at a member path of a parsed JSON document, or undefined. */
const at = (v: unknown, ...path: string[]): unknown => {
  let x = v;
  for (const p of path) x = isRecord(x) ? x[p] : undefined;
  return x;
};
const str = (v: unknown): string => (v === undefined || v === null ? 'n/a' : String(v));

export type ReviewQueueName = 'submissions' | 'consensus';

export interface ReviewItem {
  queue: ReviewQueueName;
  /** sub-... for raw submissions, rec-cons-... for candidates. */
  id: string;
  state: QueueState;
  received?: string;
  group?: string;
  contributor?: string | null;
  flags?: string[];
  checks?: { verdict: string; warnings: string[] };
  path?: string;
  value?: unknown;
  note?: string;
  decision?: { state: string; by?: string; at?: string; note?: string };
}

const decisionOf = (e: QueueEntry): ReviewItem['decision'] => {
  const r = e.record.review;
  if (!r || (r.state !== 'approved' && r.state !== 'rejected' && r.state !== 'corrected')) return undefined;
  return {
    state: r.state,
    ...(r.by ? { by: r.by } : {}),
    ...(r.at ? { at: r.at } : {}),
    ...(r.note ? { note: r.note } : {}),
  };
};

export function listForReview(store: SubmissionStore, queue: ReviewQueueName, state?: QueueState): ReviewItem[] {
  if (queue === 'submissions') {
    return store.list(state).map((s) => {
      const e = store.queue.get(recordIdOf(s.meta.id));
      const decision = e ? decisionOf(e) : undefined;
      return {
        queue,
        id: s.meta.id,
        state: s.state,
        received: s.meta.receivedDate,
        group: groupKeyString(s.meta.group),
        contributor: s.meta.contributor,
        flags: s.meta.flags,
        checks: s.meta.checks,
        ...(decision ? { decision } : {}),
      };
    });
  }
  return consensusQueue(store.dataDir)
    .list(state)
    .map((e) => {
      const decision = decisionOf(e);
      return {
        queue,
        id: e.id,
        state: e.state,
        path: e.record.path,
        value: e.record.value,
        ...(e.record.crossCheck?.note ? { note: e.record.crossCheck.note } : {}),
        ...(e.record.review?.state === 'flagged' ? { flags: ['anchor-conflict'] } : {}),
        ...(decision ? { decision } : {}),
      };
    });
}

/** One raw submission's review facts plus a short summary of what it measured (no raw capture). */
export function showSubmission(
  store: SubmissionStore,
  id: string,
): (ReviewItem & { summary: Record<string, unknown> }) | undefined {
  const s = store.get(id);
  if (!s) return undefined;
  const item = listForReview(store, 'submissions').find((x) => x.id === id) as ReviewItem;
  const c = s.capture;
  const layers = at(c, 'browserCapture', 'layers');
  const errors = at(c, 'browserCapture', 'errors');
  return {
    ...item,
    summary: {
      kit: `${str(at(c, 'kit', 'version'))} ${str(at(c, 'kit', 'buildSha256')).slice(0, 12)}`,
      browser: `${str(at(c, 'metadata', 'browser', 'name'))} ${str(at(c, 'metadata', 'browser', 'version'))}`,
      os: `${str(at(c, 'metadata', 'host', 'os', 'name'))} ${str(at(c, 'metadata', 'host', 'os', 'version'))}`,
      gpu: `${str(at(c, 'metadata', 'gpu', 'pciVendor'))}:${str(at(c, 'metadata', 'gpu', 'pciDevice'))} driver ${str(at(c, 'metadata', 'gpu', 'driverVersion'))}`,
      renderer: at(layers, 'A', 'webgl2', 'unmaskedRenderer') ?? at(layers, 'A', 'webgl1', 'unmaskedRenderer') ?? null,
      layers: isRecord(layers) ? Object.keys(layers).sort() : [],
      errors: isRecord(errors) ? Object.keys(errors).length : 0,
    },
  };
}

/**
 * A person approves or rejects a pending item. `id` is a submission id (sub-...) for the submissions queue or a
 * candidate record id (rec-cons-...) for the consensus queue.
 */
export function decide(
  store: SubmissionStore,
  queue: ReviewQueueName,
  id: string,
  action: 'approve' | 'reject',
  decision: HumanDecision,
): QueueEntry {
  const q = queue === 'submissions' ? store.queue : consensusQueue(store.dataDir);
  const recordId = queue === 'submissions' ? recordIdOf(id) : id;
  if (!q.get(recordId)) throw new Error(`${queue}: no item ${id}`);
  return action === 'approve' ? q.approve(recordId, decision) : q.reject(recordId, decision);
}
