/**
 * Retention job (owner decision 8.1): raw submissions received more than `retentionMonths` (12) calendar months
 * before today are folded into their group's aggregate, then deleted. The order makes the job safe to interrupt:
 *
 *   1 finish any earlier run: ids still listed as retiring are deleted (they are already in the aggregate)
 *   2 fold the expired submissions into the retired part and list them as retiring (one atomic file write)
 *   3 delete the raw files
 *   4 clear the retiring list; refresh the combined aggregates
 *
 * The clock is injectable for tests.
 */
import { AggregateStore } from './aggregates.js';
import { groupSlug } from './group.js';
import { type RawSubmission, RETENTION_PURGE, type SubmissionStore } from './store.js';
import { type Clock, isoDate, minusMonths, systemClock } from './util.js';

export interface RetentionOptions {
  store: SubmissionStore;
  aggregates?: AggregateStore;
  clock?: Clock;
  retentionMonths?: number;
}

export interface RetentionResult {
  today: string;
  /** Submissions received before this date are expired. */
  cutoff: string;
  deleted: string[];
  kept: number;
}

export function runRetention(opts: RetentionOptions): RetentionResult {
  const today = isoDate((opts.clock ?? systemClock)());
  const cutoff = minusMonths(today, opts.retentionMonths ?? 12);
  const aggregates = opts.aggregates ?? new AggregateStore(opts.store.dataDir);
  const deleted: string[] = [];
  // expired submissions go whatever their review state; the reason lets ReviewQueue.remove take decided ones
  const purge = { decidedReason: RETENTION_PURGE };

  // 1 an interrupted run
  for (const a of aggregates.all()) {
    if (!a.retiring.length) continue;
    for (const id of a.retiring) if (opts.store.remove(id, purge)) deleted.push(id);
    aggregates.clearRetiring(a.group, a.retiring);
  }

  // 2-4
  const expired = opts.store.list().filter((s) => s.meta.receivedDate < cutoff);
  const byGroup = new Map<string, RawSubmission[]>();
  for (const s of expired) byGroup.set(groupSlug(s.meta.group), [...(byGroup.get(groupSlug(s.meta.group)) ?? []), s]);
  for (const subs of byGroup.values()) {
    const g = (subs[0] as RawSubmission).meta.group;
    aggregates.retire(g, subs, today);
    const ids = subs.map((s) => s.meta.id);
    for (const id of ids) if (opts.store.remove(id, purge)) deleted.push(id);
    aggregates.clearRetiring(g, ids);
  }
  aggregates.refresh(opts.store, today);
  return { today, cutoff, deleted: deleted.sort(), kept: opts.store.list().length };
}
