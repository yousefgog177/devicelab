/**
 * Per-group aggregates: what remains of raw submissions after retention (owner decision 8.1: raw captures kept 12
 * months, then reduced to aggregates; individual captures never published).
 *
 *   <dataDir>/aggregates/<group slug>.json
 *     retired    contribution of deleted raw submissions: per field, value-cluster counts (categorical) or a log-scale
 *                histogram (perf). No submission ids, contributor keys, dates finer than the group, or captures.
 *     combined   retired + live submissions, in published form: clusters with their counts, the value itself only
 *                for clusters of at least `minPublishCount` submissions (hash only below that), perf histograms with
 *                an approximate distribution.
 *     retiring   transient: ids folded into `retired` whose raw file is not yet deleted (crash safety); emptied in
 *                the same run.
 *
 * Replays, uploads from a key over its rate limit and submissions of operator-revoked contributor keys (keys.ts) are
 * not counted, as in consensus.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stableStringify } from '@devicelab/data-pipeline';
import { extractFields } from './fields.js';
import { type GroupKey, groupSlug } from './group.js';
import { binOf, type Distribution, histogramDistribution } from './stats.js';
import type { RawSubmission, SubmissionStore } from './store.js';

export type FieldAggregate =
  | { kind: 'categorical'; clusters: Record<string, { count: number; value?: unknown }> }
  | { kind: 'perf'; histogram: Record<string, number> };

export interface AggregatePart {
  submissions: number;
  fields: Record<string, FieldAggregate>;
}

export type PublishedField =
  | { kind: 'categorical'; total: number; clusters: { hash: string; count: number; value?: unknown }[] }
  | { kind: 'perf'; n: number; histogram: Record<string, number>; distribution: Distribution | null };

export interface AggregateFile {
  group: GroupKey;
  updated: string;
  retired: AggregatePart;
  combined: { submissions: number; fields: Record<string, PublishedField> };
  retiring: string[];
}

export const DEFAULT_MIN_PUBLISH_COUNT = 3;

const emptyPart = (): AggregatePart => ({ submissions: 0, fields: {} });

export const counted = (s: RawSubmission, exclude?: ReadonlySet<string>): boolean =>
  !s.meta.flags.includes('replay') &&
  !s.meta.flags.includes('burst-key') &&
  !(s.meta.contributor !== null && exclude?.has(s.meta.contributor));

/** Adds one submission's values to an aggregate part (values of every cluster kept; publication filters later). */
export function fold(part: AggregatePart, s: RawSubmission): void {
  part.submissions++;
  for (const [k, f] of extractFields(s.capture)) {
    if (f.kind === 'categorical') {
      part.fields[k] ??= { kind: 'categorical', clusters: {} };
      const a = part.fields[k];
      if (a.kind !== 'categorical') continue;
      const c = a.clusters[f.hash] ?? { count: 0, value: f.value };
      c.count++;
      a.clusters[f.hash] = c;
    } else {
      part.fields[k] ??= { kind: 'perf', histogram: {} };
      const a = part.fields[k];
      if (a.kind !== 'perf') continue;
      const b = String(binOf(f.value));
      a.histogram[b] = (a.histogram[b] ?? 0) + 1;
    }
  }
}

function merge(a: AggregatePart, b: AggregatePart): AggregatePart {
  const out: AggregatePart = structuredClone(a);
  out.submissions += b.submissions;
  for (const [k, f] of Object.entries(b.fields)) {
    const o = out.fields[k];
    if (!o) {
      out.fields[k] = structuredClone(f);
      continue;
    }
    if (o.kind === 'categorical' && f.kind === 'categorical') {
      for (const [h, c] of Object.entries(f.clusters)) {
        o.clusters[h] ??= { count: 0 };
        const t = o.clusters[h];
        t.count += c.count;
        if (t.value === undefined && c.value !== undefined) t.value = c.value;
      }
    } else if (o.kind === 'perf' && f.kind === 'perf') {
      for (const [bin, n] of Object.entries(f.histogram)) o.histogram[bin] = (o.histogram[bin] ?? 0) + n;
    }
  }
  return out;
}

/** Drops cluster values below the publication threshold, so a retired part keeps no rare individual value. */
function trimValues(part: AggregatePart, minCount: number): void {
  for (const f of Object.values(part.fields)) {
    if (f.kind !== 'categorical') continue;
    for (const c of Object.values(f.clusters)) if (c.count < minCount) delete c.value;
  }
}

function publish(part: AggregatePart, minCount: number): AggregateFile['combined'] {
  const fields: Record<string, PublishedField> = {};
  for (const [k, f] of Object.entries(part.fields).sort(([a], [b]) => a.localeCompare(b))) {
    if (f.kind === 'categorical') {
      const clusters = Object.entries(f.clusters)
        .map(([hash, c]) => ({
          hash,
          count: c.count,
          ...(c.count >= minCount && c.value !== undefined ? { value: c.value } : {}),
        }))
        .sort((x, y) => y.count - x.count || x.hash.localeCompare(y.hash));
      fields[k] = { kind: 'categorical', total: clusters.reduce((s, c) => s + c.count, 0), clusters };
    } else {
      const n = Object.values(f.histogram).reduce((s, c) => s + c, 0);
      fields[k] = { kind: 'perf', n, histogram: f.histogram, distribution: histogramDistribution(f.histogram) };
    }
  }
  return { submissions: part.submissions, fields };
}

export class AggregateStore {
  readonly dir: string;

  constructor(
    dataDir: string,
    readonly minPublishCount = DEFAULT_MIN_PUBLISH_COUNT,
  ) {
    this.dir = join(dataDir, 'aggregates');
  }

  file(g: GroupKey): string {
    return join(this.dir, `${groupSlug(g)}.json`);
  }

  load(g: GroupKey): AggregateFile {
    const f = this.file(g);
    if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8')) as AggregateFile;
    return { group: g, updated: '', retired: emptyPart(), combined: { submissions: 0, fields: {} }, retiring: [] };
  }

  save(a: AggregateFile): void {
    mkdirSync(this.dir, { recursive: true });
    const f = this.file(a.group);
    writeFileSync(`${f}.tmp`, `${stableStringify(a)}\n`);
    renameSync(`${f}.tmp`, f);
  }

  all(): AggregateFile[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((n) => n.endsWith('.json'))
      .sort()
      .map((n) => JSON.parse(readFileSync(join(this.dir, n), 'utf8')) as AggregateFile);
  }

  /** Recomputes `combined` for every group from its retired part and the live raw submissions. */
  refresh(store: SubmissionStore, date: string, exclude?: ReadonlySet<string>): AggregateFile[] {
    const groups = new Map<string, { group: GroupKey; subs: RawSubmission[] }>();
    for (const a of this.all()) groups.set(groupSlug(a.group), { group: a.group, subs: [] });
    for (const s of store.list()) {
      if (s.state === 'rejected' || !counted(s, exclude)) continue;
      const slug = groupSlug(s.meta.group);
      const e = groups.get(slug) ?? { group: s.meta.group, subs: [] };
      e.subs.push(s);
      groups.set(slug, e);
    }
    const out: AggregateFile[] = [];
    for (const [, { group, subs }] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const existing = this.load(group);
      // a submission folded into retired but not yet deleted is not counted twice
      const retiring = new Set(existing.retiring);
      const livePart = emptyPart();
      for (const s of subs) if (!retiring.has(s.meta.id)) fold(livePart, s);
      const a: AggregateFile = {
        ...existing,
        updated: date,
        combined: publish(merge(existing.retired, livePart), this.minPublishCount),
      };
      this.save(a);
      out.push(a);
    }
    return out;
  }

  /** The published form of every group: combined values and distributions only. */
  published(): { group: GroupKey; updated: string; submissions: number; fields: Record<string, PublishedField> }[] {
    return this.all().map((a) => ({
      group: a.group,
      updated: a.updated,
      submissions: a.combined.submissions,
      fields: a.combined.fields,
    }));
  }

  /** Folds submissions into a group's retired part and lists them as retiring (one atomic write). */
  retire(g: GroupKey, subs: readonly RawSubmission[], date: string, exclude?: ReadonlySet<string>): AggregateFile {
    const a = this.load(g);
    const already = new Set(a.retiring);
    for (const s of subs) {
      if (already.has(s.meta.id)) continue;
      if (counted(s, exclude) && s.state !== 'rejected') fold(a.retired, s);
      a.retiring.push(s.meta.id);
    }
    trimValues(a.retired, this.minPublishCount);
    a.updated = date;
    this.save(a);
    return a;
  }

  /** Clears the retiring list once the raw files are gone. */
  clearRetiring(g: GroupKey, ids: readonly string[]): void {
    const a = this.load(g);
    const gone = new Set(ids);
    a.retiring = a.retiring.filter((id) => !gone.has(id));
    this.save(a);
  }
}
