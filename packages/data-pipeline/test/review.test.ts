import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyReviewDecisions,
  crossCheck,
  mergePart,
  type NormalisedValue,
  publicValue,
  ReviewError,
  ReviewQueue,
} from '../src/index.js';

const subject = { kind: 'cpu' as const, id: 'test-cpu' };
const vendorDoc = { kind: 'vendor-doc' as const, url: 'https://www.intel.com/x', retrieved: '2026-12-20' };
const human = { by: 'ana.reviewer', at: '2026-12-21' };
const collector = { by: 'cpu-collector', at: '2026-12-20' };

function value(path: string, v: unknown, review?: 'approved' | 'draft'): NormalisedValue {
  const n = publicValue({
    subject,
    path,
    value: v,
    sources: [vendorDoc],
    origin: { file: 'research/hardware/cpu.json', key: 'test-cpu', field: path },
    sourceIds: ['S10'],
    basis: 'test',
  });
  return review === 'approved'
    ? { ...n, record: { ...n.record, review: { state: 'approved', by: 'someone', at: '2026-12-20' } } }
    : n;
}

let dir: string;
let queue: ReviewQueue;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devicelab-queue-'));
  queue = new ReviewQueue(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('review queue', () => {
  it('enqueues as pending, one file per record', () => {
    const v = value('cores', 16);
    const e = queue.enqueue(v.record, collector);
    expect(e.state).toBe('pending');
    expect(existsSync(join(dir, 'pending', `${v.record.id}.json`))).toBe(true);
    expect(queue.list('pending').map((x) => x.id)).toEqual([v.record.id]);
    expect(queue.list('approved')).toEqual([]);
  });

  it('never auto-approves: a record that arrives approved is still pending', () => {
    const v = value('cores', 16, 'approved');
    const e = queue.enqueue(v.record, collector);
    expect(e.state).toBe('pending');
    expect(e.record.review?.state).toBe('draft');
    expect(e.history.at(-1)?.note).toMatch(/incoming review state "approved" ignored/);
  });

  it('never auto-approves: cross-check agreement leaves the record pending', () => {
    const checked = crossCheck(
      value('cores', 16),
      { subject, path: 'cores', value: 16, sources: [vendorDoc], label: 'second' },
      { by: 'crosscheck-agent', at: '2026-12-20' },
    );
    const e = queue.enqueue(checked.value.record, collector);
    expect(e.state).toBe('pending');
    expect(e.record.review?.state).toBe('cross-checked');
  });

  it('pending -> approved only through a named human decision', () => {
    const v = value('cores', 16);
    queue.enqueue(v.record, collector);
    for (const by of ['', 'crosscheck-agent', 'data-pipeline', 'ci', 'Assistant', 'review-bot']) {
      expect(() => queue.approve(v.record.id, { by, at: '2026-12-21' })).toThrow(ReviewError);
    }
    expect(queue.get(v.record.id)?.state).toBe('pending');
    const e = queue.approve(v.record.id, { ...human, note: 'matches ARK' });
    expect(e.state).toBe('approved');
    expect(e.record.review).toEqual({ state: 'approved', by: 'ana.reviewer', at: '2026-12-21', note: 'matches ARK' });
    expect(existsSync(join(dir, 'pending', `${v.record.id}.json`))).toBe(false);
    expect(existsSync(join(dir, 'approved', `${v.record.id}.json`))).toBe(true);
    expect(queue.get(v.record.id)?.history.map((h) => h.action)).toEqual(['enqueued', 'approved']);
  });

  it('pending -> rejected; decisions only apply to pending records', () => {
    const v = value('cores', 16);
    queue.enqueue(v.record, collector);
    expect(queue.reject(v.record.id, human).state).toBe('rejected');
    expect(() => queue.approve(v.record.id, human)).toThrow(/rejected, not pending/);
    expect(() => queue.approve('rec-cpu-unknown', human)).toThrow(/no record/);
  });

  it('a correction approves the corrected value with the reviewer as a source', () => {
    const v = value('threads', 20);
    queue.enqueue(v.record, collector);
    const e = queue.correct(v.record.id, 22, human);
    expect(e.state).toBe('approved');
    expect(e.record.value).toBe(22);
    expect(e.record.review?.state).toBe('corrected');
    expect(e.record.sources.at(-1)).toEqual({ kind: 'user', note: 'corrected by ana.reviewer on 2026-12-21' });
    expect(e.history.at(-1)).toMatchObject({ action: 'corrected', previousValue: 20 });
  });

  it('same content keeps the decision; changed content or a new conflict goes back to pending', () => {
    const v = value('cores', 16);
    queue.enqueue(v.record, collector);
    queue.approve(v.record.id, human);
    expect(queue.enqueue(v.record, collector).state).toBe('approved');
    const changed = value('cores', 14);
    const e = queue.enqueue(changed.record, collector);
    expect(e.state).toBe('pending');
    expect(e.history.at(-1)?.note).toMatch(/content changed while approved/);

    queue.approve(changed.record.id, human);
    const conflicted = crossCheck(
      changed,
      { subject, path: 'cores', value: 16, sources: [vendorDoc], label: 'second' },
      { by: 'crosscheck-agent', at: '2026-12-22' },
    );
    const reopened = queue.enqueue(conflicted.value.record, collector);
    expect(reopened.state).toBe('pending');
    expect(reopened.record.review?.state).toBe('flagged');
  });

  it('remove takes a pending record out of the queue', () => {
    const v = value('cores', 16);
    queue.enqueue(v.record, collector);
    writeFileSync(join(dir, 'pending', `${v.record.id}.json.tmp`), '{"partial":');
    const removed = queue.remove(v.record.id);
    expect(removed?.state).toBe('pending');
    expect(removed?.record.value).toBe(16);
    expect(queue.get(v.record.id)).toBeUndefined();
    expect(readdirSync(join(dir, 'pending'))).toEqual([]);
    expect(queue.remove(v.record.id)).toBeUndefined();
    expect(() => queue.remove('../escape')).toThrow(/unsafe record id/);
  });

  it('remove refuses an approved or rejected record without a stated reason', () => {
    const a = value('cores', 16);
    const r = value('threads', 20);
    queue.enqueue(a.record, collector);
    queue.enqueue(r.record, collector);
    queue.approve(a.record.id, human);
    queue.reject(r.record.id, human);
    expect(() => queue.remove(a.record.id)).toThrow(/approved; removing a decided record needs a reason/);
    expect(() => queue.remove(r.record.id)).toThrow(/rejected; removing a decided record needs a reason/);
    expect(() => queue.remove(a.record.id, { decidedReason: '  ' })).toThrow(ReviewError);
    // nothing changed
    expect(queue.get(a.record.id)?.state).toBe('approved');
    expect(queue.get(r.record.id)?.state).toBe('rejected');
    expect(queue.remove(a.record.id, { decidedReason: 'retention purge' })?.state).toBe('approved');
    expect(queue.remove(r.record.id, { decidedReason: 'withdrawn by the submitter' })?.state).toBe('rejected');
    expect(queue.list()).toEqual([]);
  });

  it('remove clears every copy an interrupted write left behind, and checks all of them', () => {
    const v = value('cores', 16);
    queue.enqueue(v.record, collector);
    queue.approve(v.record.id, human);
    // simulate a write that renamed into approved/ but stopped before deleting the pending copy
    const approved = readFileSync(join(dir, 'approved', `${v.record.id}.json`), 'utf8');
    mkdirSync(join(dir, 'pending'), { recursive: true });
    writeFileSync(join(dir, 'pending', `${v.record.id}.json`), approved);
    expect(queue.get(v.record.id)?.state).toBe('pending');
    expect(() => queue.remove(v.record.id)).toThrow(/approved/);
    expect(existsSync(join(dir, 'approved', `${v.record.id}.json`))).toBe(true);
    queue.remove(v.record.id, { decidedReason: 'operator cleanup' });
    expect(readdirSync(join(dir, 'pending'))).toEqual([]);
    expect(readdirSync(join(dir, 'approved'))).toEqual([]);
  });

  it('merge takes only approved records by default and never rejected ones', () => {
    const cores = value('cores', 16);
    const threads20 = value('threads', 20);
    const vendor = value('vendor', 'Intel');
    const model = value('model', 'Test CPU');
    for (const v of [cores, threads20, vendor, model]) queue.enqueue(v.record, collector);
    queue.approve(cores.record.id, human);
    queue.approve(vendor.record.id, human);
    queue.reject(threads20.record.id, human);
    const decided = applyReviewDecisions([cores, threads20, vendor, model], queue);
    expect(decided.map((v) => v.record.review?.state)).toEqual(['approved', 'rejected', 'approved', 'draft']);

    const input = { kind: 'cpu' as const, id: 'test-cpu', missing: [], generator: 'test', generated: '2026-12-21' };
    // threads (rejected) and model (pending) are left out; the cpu schema requires both, so there is no part.
    expect(() => mergePart({ ...input, values: decided })).toThrow();

    // New evidence: a different threads value is pending until a person approves it.
    const threads22 = value('threads', 22);
    expect(queue.enqueue(threads22.record, collector).state).toBe('pending');
    queue.approve(threads22.record.id, human);
    queue.approve(model.record.id, human);
    const all = applyReviewDecisions([cores, threads22, vendor, model], queue);
    const { part, skipped } = mergePart({ ...input, values: all });
    expect(skipped).toEqual([]);
    expect(part.meta?.status).toBe('reviewed');
    expect(part.data).toMatchObject({ cores: 16, threads: 22, vendor: 'Intel', model: 'Test CPU' });

    // A preview merge includes unreviewed records but says so; rejected records stay out even then.
    const preview = mergePart({ ...input, values: [cores, threads22, vendor, model], requireApproved: false });
    expect(preview.part.meta?.status).toBe('preview');
    const clock = value('baseClockGHz', 1.4);
    queue.enqueue(clock.record, collector);
    queue.reject(clock.record.id, human);
    const withRejected = mergePart({
      ...input,
      values: applyReviewDecisions([...all, clock], queue),
      requireApproved: false,
    });
    expect(withRejected.skipped).toEqual([{ id: clock.record.id, reason: 'rejected' }]);
    expect((withRejected.part.data as Record<string, unknown>).baseClockGHz).toBeUndefined();
    expect(withRejected.part.meta?.status).toBe('reviewed');
  });
});
