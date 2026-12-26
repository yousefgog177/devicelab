/**
 * Step 5 (review): a file-based review queue (plans/03 section 5 "Review CLI").
 *
 *   <dir>/pending/<record-id>.json
 *   <dir>/approved/<record-id>.json
 *   <dir>/rejected/<record-id>.json
 *
 * Every record enters as pending, whatever review state it carries: nothing is approved automatically. Only
 * {@link ReviewQueue.approve}, {@link ReviewQueue.correct} and {@link ReviewQueue.reject} move a record out of
 * pending, and each needs a named human reviewer (research/conventions.md: only a human reviewer sets approved or
 * rejected). A record whose content changes after a decision, or that a new cross-check contradicts, goes back to
 * pending.
 *
 * {@link ReviewQueue.remove} takes a record out of the queue altogether (a withdrawn submission, a retention purge).
 * Pending records can be removed freely; a decided (approved or rejected) record only with a stated reason, so a
 * human decision is never discarded by accident.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SourceRecord } from '@devicelab/schema';
import { compareStrings, jsonEqual, stableStringify } from './json.js';
import type { Origin } from './records.js';

export const QUEUE_STATES = ['pending', 'approved', 'rejected'] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

export type QueueAction = 'enqueued' | 'requeued' | 'approved' | 'corrected' | 'rejected';

export interface QueueEvent {
  action: QueueAction;
  by: string;
  at: string;
  note?: string;
  /** For `corrected`: the value before the correction. */
  previousValue?: unknown;
}

export interface QueueEntry {
  id: string;
  state: QueueState;
  record: SourceRecord;
  origin?: Origin;
  history: QueueEvent[];
}

/** A decision by a person. */
export interface HumanDecision {
  /** The reviewer's name or handle. */
  by: string;
  /** YYYY-MM-DD. */
  at: string;
  note?: string;
}

/** Who enqueued a record (a collector, agent or script) and when. */
export interface EnqueueActor {
  by: string;
  at: string;
  origin?: Origin;
}

/**
 * Reviewer names that belong to automation. The queue refuses them for decisions, so a script that passes its own
 * name cannot approve. This is a guard, not authentication: the CLI also refuses decisions without a terminal.
 */
const AUTOMATED_ACTOR =
  /(^|[^a-z])(agent|bot|pipeline|collector|crosscheck|cross-check|verifier|ci|automation|auto|script|generator|assistant)([^a-z]|$)/i;

export class ReviewError extends Error {
  override readonly name = 'ReviewError';
}

export function assertHumanReviewer(decision: HumanDecision): void {
  if (typeof decision.by !== 'string' || decision.by.trim() === '') {
    throw new ReviewError('a review decision needs the reviewer (by)');
  }
  if (AUTOMATED_ACTOR.test(decision.by)) {
    throw new ReviewError(`"${decision.by}" names an automated actor; only a person approves, corrects or rejects`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(decision.at))
    throw new ReviewError(`decision date "${decision.at}" is not YYYY-MM-DD`);
}

/** The parts of a record a reviewer judges: a change to any of them needs a new decision. */
function content(r: SourceRecord): unknown {
  const { review: _review, crossCheck: _crossCheck, ...rest } = r as SourceRecord & Record<string, unknown>;
  return rest;
}

/** Options for {@link ReviewQueue.remove}. */
export interface RemoveOptions {
  /**
   * Why a decided (approved or rejected) record may be removed, for example `retention purge` or `withdrawn by the
   * submitter`. Without it only pending records are removed.
   */
  decidedReason?: string;
}

function safeFileName(id: string): string {
  if (!/^rec-[A-Za-z0-9._@+-]+$/.test(id) || id.includes('..')) throw new ReviewError(`unsafe record id "${id}"`);
  return `${id}.json`;
}

export class ReviewQueue {
  constructor(readonly dir: string) {}

  private file(state: QueueState, id: string): string {
    return join(this.dir, state, safeFileName(id));
  }

  private write(entry: QueueEntry): void {
    const dir = join(this.dir, entry.state);
    mkdirSync(dir, { recursive: true });
    const target = this.file(entry.state, entry.id);
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, `${stableStringify(entry)}\n`);
    renameSync(tmp, target);
    for (const s of QUEUE_STATES) {
      if (s !== entry.state && existsSync(this.file(s, entry.id))) rmSync(this.file(s, entry.id));
    }
  }

  /** The entry for a record id, or undefined. */
  get(id: string): QueueEntry | undefined {
    for (const s of QUEUE_STATES) {
      const f = this.file(s, id);
      if (existsSync(f)) {
        const entry = JSON.parse(readFileSync(f, 'utf8')) as QueueEntry;
        return { ...entry, state: s, record: SourceRecord.parse(entry.record) };
      }
    }
    return undefined;
  }

  /** Entries in one state (or all), sorted by id. */
  list(state?: QueueState): QueueEntry[] {
    const out: QueueEntry[] = [];
    for (const s of state === undefined ? QUEUE_STATES : [state]) {
      const dir = join(this.dir, s);
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)
        .filter((n) => n.endsWith('.json'))
        .sort(compareStrings)) {
        const e = this.get(f.slice(0, -'.json'.length));
        if (e) out.push(e);
      }
    }
    return out.sort((a, b) => compareStrings(a.id, b.id));
  }

  /**
   * Removes a record from the queue and returns the entry it had, or undefined when there is none. A pending record is
   * removed as asked; an approved or rejected one only with {@link RemoveOptions.decidedReason}, otherwise this throws
   * a ReviewError and changes nothing.
   *
   * Removal never leaves a half-written record: every copy of the record (an interrupted {@link write} can leave one
   * in two state folders) is first renamed out of the `*.json` namespace, which is atomic within a folder, so the
   * record vanishes from {@link get} and {@link list} in one step per file; only then are the renamed files deleted.
   * Leftover `*.tmp` and `*.removing` files of the record are deleted too.
   */
  remove(id: string, options: RemoveOptions = {}): QueueEntry | undefined {
    const reason = options.decidedReason;
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim() === '')) {
      throw new ReviewError('decidedReason must say why a decided record is removed');
    }
    const entry = this.get(id);
    const present = QUEUE_STATES.filter((s) => existsSync(this.file(s, id)));
    const decided = present.filter((s) => s !== 'pending');
    if (decided.length > 0 && reason === undefined) {
      throw new ReviewError(
        `record ${id} is ${decided.join(' and ')}; removing a decided record needs a reason (decidedReason)`,
      );
    }
    const staged: string[] = [];
    for (const s of present) {
      const target = this.file(s, id);
      const removing = `${target}.removing`;
      renameSync(target, removing);
      staged.push(removing);
    }
    for (const f of staged) rmSync(f, { force: true });
    for (const s of QUEUE_STATES) {
      // leftovers of an interrupted write or removal
      rmSync(`${this.file(s, id)}.tmp`, { force: true });
      rmSync(`${this.file(s, id)}.removing`, { force: true });
    }
    return entry;
  }

  /**
   * Adds a record as pending. Its incoming review state is replaced (a record cannot arrive approved). An existing
   * entry with the same content keeps its state; changed content or a new cross-check conflict goes back to pending.
   */
  enqueue(record: SourceRecord, actor: EnqueueActor): QueueEntry {
    const parsed = SourceRecord.parse(record);
    const incomingState = parsed.review?.state;
    const kept = incomingState === 'flagged' || incomingState === 'cross-checked' ? incomingState : 'draft';
    const review: NonNullable<SourceRecord['review']> =
      parsed.review?.note === undefined ? { state: kept } : { state: kept, note: parsed.review.note };
    const clean = SourceRecord.parse({ ...parsed, review });
    const existing = this.get(parsed.id);
    const newConflict =
      existing !== undefined &&
      existing.state !== 'pending' &&
      clean.crossCheck?.verdict === 'conflict' &&
      !jsonEqual(existing.record.crossCheck, clean.crossCheck);
    if (existing && !newConflict && jsonEqual(content(existing.record), content(clean))) {
      // Same content: keep the decision; refresh the cross-check if the record carries a new one.
      if (existing.state === 'pending' && !jsonEqual(existing.record, clean)) {
        const updated: QueueEntry = { ...existing, record: clean };
        this.write(updated);
        return updated;
      }
      return existing;
    }
    const event: QueueEvent = existing
      ? {
          action: 'requeued',
          by: actor.by,
          at: actor.at,
          note: newConflict
            ? `new cross-check conflict while ${existing.state}; needs a new decision`
            : `content changed while ${existing.state}; needs a new decision`,
        }
      : { action: 'enqueued', by: actor.by, at: actor.at };
    if (incomingState === 'approved' || incomingState === 'corrected' || incomingState === 'rejected') {
      event.note = `${event.note === undefined ? '' : `${event.note}; `}incoming review state "${incomingState}" ignored`;
    }
    const entry: QueueEntry = {
      id: parsed.id,
      state: 'pending',
      record: clean,
      history: [...(existing?.history ?? []), event],
    };
    const origin = actor.origin ?? existing?.origin;
    if (origin !== undefined) entry.origin = origin;
    this.write(entry);
    return entry;
  }

  private decide(id: string, decision: HumanDecision): QueueEntry {
    assertHumanReviewer(decision);
    const entry = this.get(id);
    if (!entry) throw new ReviewError(`no record ${id} in the queue`);
    if (entry.state !== 'pending') throw new ReviewError(`record ${id} is ${entry.state}, not pending`);
    return entry;
  }

  private review(state: 'approved' | 'corrected' | 'rejected', d: HumanDecision): NonNullable<SourceRecord['review']> {
    return d.note === undefined ? { state, by: d.by, at: d.at } : { state, by: d.by, at: d.at, note: d.note };
  }

  private event(action: QueueAction, d: HumanDecision): QueueEvent {
    return d.note === undefined ? { action, by: d.by, at: d.at } : { action, by: d.by, at: d.at, note: d.note };
  }

  /** A person approves a pending record as it stands. */
  approve(id: string, decision: HumanDecision): QueueEntry {
    const entry = this.decide(id, decision);
    const record = SourceRecord.parse({ ...entry.record, review: this.review('approved', decision) });
    const out: QueueEntry = {
      ...entry,
      state: 'approved',
      record,
      history: [...entry.history, this.event('approved', decision)],
    };
    this.write(out);
    return out;
  }

  /**
   * A person corrects a pending record's value. The record is approved with review state `corrected`, keeps its label
   * and gains a `user` source naming the reviewer.
   */
  correct(id: string, value: unknown, decision: HumanDecision): QueueEntry {
    const entry = this.decide(id, decision);
    if (value === undefined) throw new ReviewError('a correction needs a value');
    const record = SourceRecord.parse({
      ...entry.record,
      value,
      sources: [...entry.record.sources, { kind: 'user', note: `corrected by ${decision.by} on ${decision.at}` }],
      review: this.review('corrected', decision),
    });
    const out: QueueEntry = {
      ...entry,
      state: 'approved',
      record,
      history: [...entry.history, { ...this.event('corrected', decision), previousValue: entry.record.value }],
    };
    this.write(out);
    return out;
  }

  /** A person rejects a pending record. Rejected records are never merged. */
  reject(id: string, decision: HumanDecision): QueueEntry {
    const entry = this.decide(id, decision);
    const record = SourceRecord.parse({ ...entry.record, review: this.review('rejected', decision) });
    const out: QueueEntry = {
      ...entry,
      state: 'rejected',
      record,
      history: [...entry.history, this.event('rejected', decision)],
    };
    this.write(out);
    return out;
  }
}
