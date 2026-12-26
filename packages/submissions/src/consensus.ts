/**
 * Consensus and promotion (phase0-plan.md sections 5.4 and 5.5).
 *
 * Groups: card x browser family and major x backend x driver branch (group.ts). Within a group:
 *
 *   replay       a submission whose measured payload hash equals an earlier one is a replay (flagged, not counted)
 *   eligible     not a replay, not from a key that hit its rate limit (burst-key)
 *   unit         one independent source: a contributor key, or for anonymous uploads one received date
 *                (anonymous uploads on the same date cannot be told apart, so they count once)
 *   categorical  each unit votes its most frequent value; values form clusters, never averaged. A cluster is
 *                corroborated with >= 3 units AND (>= 2 driver versions OR >= 2 dates) among its submissions.
 *                Minority clusters (< 10 % of units once >= 10 units) are flagged.
 *   perf         each unit contributes the median of its values; robust z-score on the MAD; |z| > 3.5 is an outlier,
 *                excluded from the distribution and listed for review. Distribution: n, median, p25, p75, min, max.
 *   anchors      the majority cluster is compared with measured owner or rental records for the same card and
 *                backend (anchors.ts); a contradiction holds the candidate for review (review state flagged,
 *                cross-check conflict). Keys whose submissions disagree with anchors far more often than the run's
 *                normal rate are flagged.
 *
 * Corroborated values become candidate records (`rec-cons-*`) in the consensus review queue as pending, with
 * provenance measured and the agreement in the cross-check note. They reach recordClass `community-accepted` only
 * when a named person approves them in the review queue ({@link promoteCandidate} or the data-pipeline review CLI);
 * the queue refuses automated reviewer names.
 */
import { join } from 'node:path';
import { type HumanDecision, type QueueEntry, ReviewQueue } from '@devicelab/data-pipeline';
import type { Confidence, SourceRecord } from '@devicelab/schema';
import { type Anchor, anchorFor } from './anchors.js';
import { baseKey, extractFields } from './fields.js';
import { type GroupKey, groupKeyString, groupSlug } from './group.js';
import { type Distribution, distribution, median, OUTLIER_Z, robustZ } from './stats.js';
import type { RawSubmission, SubmissionStore } from './store.js';
import { hashJson, isRecord } from './util.js';

export const CONSENSUS_ACTOR = 'submissions-consensus';

export interface ConsensusThresholds {
  minUnits: number;
  minDriversOrDates: number;
  minorityShare: number;
  minorityMinUnits: number;
  outlierZ: number;
  /** Key anchor-disagreement flag: at least this many compared values. */
  keyMinCompared: number;
}

export const DEFAULT_THRESHOLDS: ConsensusThresholds = {
  minUnits: 3,
  minDriversOrDates: 2,
  minorityShare: 0.1,
  minorityMinUnits: 10,
  outlierZ: OUTLIER_Z,
  keyMinCompared: 10,
};

export interface ClusterSummary {
  hash: string;
  units: number;
  submissions: string[];
  drivers: number;
  dates: number;
  corroborated: boolean;
}

export interface CategoricalResult {
  field: string;
  units: number;
  clusters: ClusterSummary[];
  /** The majority cluster's value, kept only when it is corroborated. */
  value?: unknown;
  corroborated: boolean;
  anchor?: { recordId: string; strength: string; agrees: boolean };
}

export interface PerfResult {
  field: string;
  units: number;
  distribution: Distribution | null;
  outliers: { submissionId: string; value: number; z: number }[];
  corroborated: boolean;
  anchor?: { recordId: string; value: number; z: number; outside: boolean };
}

export interface GroupReport {
  key: string;
  group: GroupKey;
  submissions: number;
  eligible: number;
  units: number;
  driverVersions: string[];
  dates: string[];
  replays: { submissionId: string; duplicateOf: string; sameContributor: boolean }[];
  burst: string[];
  corroboratedFields: number;
  uncorroboratedFields: number;
  disputed: { field: string; clusters: { hash: string; units: number }[] }[];
  minorityFlags: { field: string; hash: string; units: number; share: number; submissions: string[] }[];
  anchorConflicts: { field: string; recordId: string; strength: string; units: number }[];
  anchorAgreements: number;
  perf: PerfResult[];
  candidates: string[];
  /** Full per-field results (not serialised in the report by default). */
  categorical: CategoricalResult[];
}

export interface ConsensusReport {
  generated: string;
  thresholds: ConsensusThresholds;
  totals: { submissions: number; groups: number; replays: number; burst: number; candidates: number };
  groups: Omit<GroupReport, 'categorical'>[];
  keyFlags: { contributor: string; compared: number; disagreements: number; rate: number; normalRate: number }[];
}

interface Sub {
  raw: RawSubmission;
  unit: string;
  driver: string;
  fields: ReturnType<typeof extractFields>;
}

const driverOf = (r: RawSubmission): string => {
  const md = isRecord(r.capture.metadata) ? r.capture.metadata : {};
  const gpu = isRecord(md.gpu) ? md.gpu : {};
  return typeof gpu.driverVersion === 'string' ? gpu.driverVersion : 'unknown';
};

function mode<T>(xs: readonly T[]): T {
  const counts = new Map<T, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best = xs[0] as T;
  let n = 0;
  for (const [x, c] of counts) if (c > n) [best, n] = [x, c];
  return best;
}

function confidence(score: number, basis: string): Confidence {
  const s = Number(score.toFixed(2));
  if (s >= 0.8) return { band: 'high', score: s, basis };
  if (s >= 0.5) return { band: 'medium', score: s, basis };
  return { band: 'low', score: s, basis };
}

/** Analyses the submissions of one group. */
export function analyseGroup(
  subsIn: readonly RawSubmission[],
  anchors: readonly Anchor[],
  t: ConsensusThresholds = DEFAULT_THRESHOLDS,
) {
  const sorted = [...subsIn].sort(
    (a, b) => a.meta.receivedDate.localeCompare(b.meta.receivedDate) || a.meta.id.localeCompare(b.meta.id),
  );
  const group = (sorted[0] as RawSubmission).meta.group;
  const seen = new Map<string, RawSubmission>();
  const replays: GroupReport['replays'] = [];
  const burst: string[] = [];
  const eligible: Sub[] = [];
  for (const r of sorted) {
    const first = seen.get(r.meta.payloadSha256);
    if (first) {
      replays.push({
        submissionId: r.meta.id,
        duplicateOf: first.meta.id,
        sameContributor: first.meta.contributor !== null && first.meta.contributor === r.meta.contributor,
      });
      continue;
    }
    seen.set(r.meta.payloadSha256, r);
    if (r.meta.flags.includes('burst-key')) {
      burst.push(r.meta.id);
      continue;
    }
    eligible.push({
      raw: r,
      unit: r.meta.contributor ?? `anon:${r.meta.receivedDate}`,
      driver: driverOf(r),
      fields: extractFields(r.capture),
    });
  }

  const keys = new Set<string>();
  for (const s of eligible) for (const k of s.fields.keys()) keys.add(k);
  const categorical: CategoricalResult[] = [];
  const perf: PerfResult[] = [];
  // per-submission anchor comparisons (for key flags)
  const anchorTally = new Map<string, { compared: number; disagree: number; contributor: string | null }>();

  for (const field of [...keys].sort()) {
    const having = eligible.filter((s) => s.fields.has(field));
    const byUnit = new Map<string, Sub[]>();
    for (const s of having) byUnit.set(s.unit, [...(byUnit.get(s.unit) ?? []), s]);
    const kind = (having[0] as Sub).fields.get(field)?.kind;

    if (kind === 'categorical') {
      const clusters = new Map<string, { value: unknown; units: Set<string>; subs: Sub[] }>();
      for (const [unit, ss] of byUnit) {
        const hashes = ss.map((s) => {
          const f = s.fields.get(field);
          return f?.kind === 'categorical' ? f.hash : '';
        });
        const h = mode(hashes);
        const voting = ss.filter((_, i) => hashes[i] === h);
        const f = voting[0]?.fields.get(field);
        const c = clusters.get(h) ?? {
          value: f?.kind === 'categorical' ? f.value : undefined,
          units: new Set(),
          subs: [],
        };
        c.units.add(unit);
        c.subs.push(...voting);
        clusters.set(h, c);
      }
      const summaries: ClusterSummary[] = [...clusters.entries()]
        .map(([hash, c]) => {
          const drivers = new Set(c.subs.map((s) => s.driver)).size;
          const dates = new Set(c.subs.map((s) => s.raw.meta.receivedDate)).size;
          return {
            hash,
            units: c.units.size,
            submissions: c.subs.map((s) => s.raw.meta.id).sort(),
            drivers,
            dates,
            corroborated:
              c.units.size >= t.minUnits && (drivers >= t.minDriversOrDates || dates >= t.minDriversOrDates),
          };
        })
        .sort((a, b) => b.units - a.units || a.hash.localeCompare(b.hash));
      const top = summaries[0] as ClusterSummary;
      const res: CategoricalResult = { field, units: byUnit.size, clusters: summaries, corroborated: top.corroborated };
      if (top.corroborated) res.value = clusters.get(top.hash)?.value;
      const a = anchorFor(anchors, group, field);
      if (a) {
        const ah = hashJson(a.value);
        res.anchor = { recordId: a.recordId, strength: a.strength, agrees: ah === top.hash };
        for (const s of having) {
          const f = s.fields.get(field);
          const tally = anchorTally.get(s.raw.meta.id) ?? {
            compared: 0,
            disagree: 0,
            contributor: s.raw.meta.contributor,
          };
          tally.compared++;
          if (f?.kind === 'categorical' && f.hash !== ah) tally.disagree++;
          anchorTally.set(s.raw.meta.id, tally);
        }
      }
      categorical.push(res);
    } else if (kind === 'perf') {
      const unitVals: { unit: string; value: number; subs: Sub[] }[] = [];
      for (const [unit, ss] of byUnit) {
        const vs = ss.map((s) => s.fields.get(field)).flatMap((f) => (f?.kind === 'perf' ? [f.value] : []));
        unitVals.push({ unit, value: median(vs), subs: ss });
      }
      const values = unitVals.map((u) => u.value);
      const z = values.length >= 3 ? robustZ(values) : values.map(() => 0);
      const outliers: PerfResult['outliers'] = [];
      const kept: { value: number; subs: Sub[] }[] = [];
      unitVals.forEach((u, i) => {
        const zi = z[i] as number;
        if (Math.abs(zi) > t.outlierZ)
          for (const s of u.subs)
            outliers.push({ submissionId: s.raw.meta.id, value: u.value, z: Number(zi.toFixed(2)) });
        else kept.push(u);
      });
      const keptSubs = kept.flatMap((k) => k.subs);
      const drivers = new Set(keptSubs.map((s) => s.driver)).size;
      const dates = new Set(keptSubs.map((s) => s.raw.meta.receivedDate)).size;
      const res: PerfResult = {
        field,
        units: byUnit.size,
        distribution: kept.length ? distribution(kept.map((k) => k.value)) : null,
        outliers,
        corroborated: kept.length >= t.minUnits && (drivers >= t.minDriversOrDates || dates >= t.minDriversOrDates),
      };
      const a = anchorFor(anchors, group, baseKey(field));
      if (a && a.strength === 'same-browser' && typeof a.value === 'number' && kept.length >= 3) {
        const az = robustZ([...kept.map((k) => k.value), a.value]).at(-1) as number;
        res.anchor = {
          recordId: a.recordId,
          value: a.value,
          z: Number(az.toFixed(2)),
          outside: Math.abs(az) > t.outlierZ,
        };
      }
      perf.push(res);
    }
  }

  const units = new Set(eligible.map((s) => s.unit)).size;
  const report: GroupReport = {
    key: groupKeyString(group),
    group,
    submissions: sorted.length,
    eligible: eligible.length,
    units,
    driverVersions: [...new Set(eligible.map((s) => s.driver))].sort(),
    dates: [...new Set(eligible.map((s) => s.raw.meta.receivedDate))].sort(),
    replays,
    burst,
    corroboratedFields: categorical.filter((c) => c.corroborated).length + perf.filter((p) => p.corroborated).length,
    uncorroboratedFields:
      categorical.filter((c) => !c.corroborated).length + perf.filter((p) => !p.corroborated).length,
    disputed: categorical
      .filter((c) => c.clusters.length > 1)
      .map((c) => ({
        field: c.field,
        clusters: c.clusters.map((x) => ({ hash: x.hash.slice(0, 16), units: x.units })),
      })),
    minorityFlags: categorical.flatMap((c) =>
      c.units >= t.minorityMinUnits
        ? c.clusters
            .filter((x) => x.units / c.units < t.minorityShare)
            .map((x) => ({
              field: c.field,
              hash: x.hash.slice(0, 16),
              units: x.units,
              share: Number((x.units / c.units).toFixed(3)),
              submissions: x.submissions,
            }))
        : [],
    ),
    anchorConflicts: categorical
      .filter((c) => c.anchor && !c.anchor.agrees)
      .map((c) => ({
        field: c.field,
        recordId: c.anchor?.recordId ?? '',
        strength: c.anchor?.strength ?? '',
        units: c.clusters[0]?.units ?? 0,
      })),
    anchorAgreements: categorical.filter((c) => c.anchor?.agrees).length,
    perf,
    candidates: [],
    categorical,
  };
  return { report, anchorTally };
}

const recordIdSafe = (s: string): string => s.replace(/[^A-Za-z0-9._@+-]/g, '_');

export const candidateId = (g: GroupKey, field: string): string => `rec-cons-${groupSlug(g)}-${recordIdSafe(field)}`;

/** Candidate records for a group's corroborated values. */
export function candidateRecords(r: GroupReport, date: string): SourceRecord[] {
  const g = r.group;
  const [angle, webgpu] = g.backend.split('+');
  const out: SourceRecord[] = [];
  // the newest submission date, not the run date: an unchanged group yields unchanged candidates, so decisions stay
  const latest = r.dates.at(-1) ?? date;
  const base = (
    field: string,
    value: unknown,
    score: number,
    note: string,
    conflict: boolean,
    anchored: boolean,
  ): SourceRecord => ({
    id: candidateId(g, field),
    subject: { kind: 'gpu', id: `pci-${g.pciVendor.replace(/^0x/, '')}-${g.pciDevice.replace(/^0x/, '')}` },
    path: field,
    value,
    provenance: 'measured',
    confidence: confidence(score, `community consensus: ${note}`),
    sources: [
      {
        kind: 'probe',
        run: `community-consensus/${groupSlug(g)}`,
        browser: g.browser,
        driver: g.driverBranch,
        backend: g.backend,
        date: latest,
      },
    ],
    validFor: {
      browsers: [g.browser],
      backend: [angle ?? 'unknown', webgpu ?? 'unknown'],
      driverBranch: g.driverBranch,
    },
    crossCheck: {
      verdict: conflict ? 'conflict' : anchored ? 'agree' : 'single-source',
      by: CONSENSUS_ACTOR,
      at: date,
      note,
    },
    review: {
      state: conflict ? 'flagged' : 'cross-checked',
      note: `recordClass community-accepted on approval by a named reviewer${conflict ? '; CONTRADICTS an owner/rental anchor' : ''}`,
    },
  });
  for (const c of r.categorical) {
    if (!c.corroborated) continue;
    const top = c.clusters[0] as ClusterSummary;
    const others = c.clusters
      .slice(1)
      .map((x) => `${x.units}`)
      .join('+');
    const note = `${top.units} of ${c.units} independent submissions agree (${top.submissions.length} uploads, ${top.drivers} driver version(s), ${top.dates} date(s))${others ? `; alternative clusters with ${others} unit(s) kept apart` : ''}${c.anchor ? `; anchor ${c.anchor.recordId} (${c.anchor.strength}) ${c.anchor.agrees ? 'agrees' : 'disagrees'}` : ''}`;
    const score = Math.min(0.9, 0.3 + 0.1 * (top.units - 1) + (c.anchor?.agrees ? 0.1 : 0));
    out.push(
      base(c.field, c.value, score, note, c.anchor !== undefined && !c.anchor.agrees, c.anchor?.agrees === true),
    );
  }
  for (const p of r.perf) {
    if (!p.corroborated || !p.distribution) continue;
    const note = `distribution of ${p.distribution.n} independent submissions (median per contributor), ${p.outliers.length} outlier upload(s) excluded at |z| > ${OUTLIER_Z}${p.anchor ? `; anchor ${p.anchor.recordId} z=${p.anchor.z}${p.anchor.outside ? ' (outside)' : ''}` : ''}`;
    const score = Math.min(0.55, 0.3 + 0.05 * (p.distribution.n - 1));
    out.push(
      base(
        p.field,
        p.distribution,
        score,
        note,
        p.anchor?.outside === true,
        p.anchor !== undefined && !p.anchor.outside,
      ),
    );
  }
  return out;
}

export interface ConsensusOptions {
  store: SubmissionStore;
  anchors: readonly Anchor[];
  date: string;
  thresholds?: ConsensusThresholds;
  /** Enqueue candidates in the consensus queue (default true). */
  enqueue?: boolean;
  /** Contributor ids whose submissions are left out (operator revocations, keys.ts). */
  excludeContributors?: ReadonlySet<string>;
}

export const consensusQueue = (dataDir: string): ReviewQueue => new ReviewQueue(join(dataDir, 'queue', 'consensus'));

/** Groups the stored raw submissions (pending or approved; rejected ones are ignored). */
export function groupSubmissions(subs: readonly RawSubmission[]): Map<string, RawSubmission[]> {
  const groups = new Map<string, RawSubmission[]>();
  for (const s of subs) {
    if (s.state === 'rejected') continue;
    const k = groupKeyString(s.meta.group);
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  return groups;
}

/** Runs consensus over the store, enqueues candidates, returns the review report (no captures in it). */
export function runConsensus(opts: ConsensusOptions): {
  report: ConsensusReport;
  groups: GroupReport[];
  enqueued: QueueEntry[];
} {
  const t = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const ex = opts.excludeContributors;
  const all = opts.store.list().filter((s) => !(s.meta.contributor !== null && ex?.has(s.meta.contributor)));
  const groups: GroupReport[] = [];
  const tally = new Map<string, { compared: number; disagree: number; contributor: string | null }>();
  for (const subs of [...groupSubmissions(all).values()]) {
    const { report, anchorTally } = analyseGroup(subs, opts.anchors, t);
    for (const [k, v] of anchorTally) tally.set(k, v);
    groups.push(report);
  }
  groups.sort((a, b) => a.key.localeCompare(b.key));

  const enqueued: QueueEntry[] = [];
  const queue = consensusQueue(opts.store.dataDir);
  for (const g of groups) {
    const recs = candidateRecords(g, opts.date);
    g.candidates = recs.map((r) => r.id);
    if (opts.enqueue !== false)
      for (const r of recs) enqueued.push(queue.enqueue(r, { by: CONSENSUS_ACTOR, at: opts.date }));
  }

  // keys disagreeing with anchors more than the run's normal rate
  let compared = 0;
  let disagree = 0;
  const byKey = new Map<string, { compared: number; disagree: number }>();
  for (const v of tally.values()) {
    compared += v.compared;
    disagree += v.disagree;
    if (v.contributor) {
      const k = byKey.get(v.contributor) ?? { compared: 0, disagree: 0 };
      k.compared += v.compared;
      k.disagree += v.disagree;
      byKey.set(v.contributor, k);
    }
  }
  const normal = compared ? disagree / compared : 0;
  const keyFlags = [...byKey.entries()]
    .filter(([, v]) => v.compared >= t.keyMinCompared && v.disagree / v.compared > Math.max(2 * normal, normal + 0.05))
    .map(([contributor, v]) => ({
      contributor,
      compared: v.compared,
      disagreements: v.disagree,
      rate: Number((v.disagree / v.compared).toFixed(3)),
      normalRate: Number(normal.toFixed(3)),
    }))
    .sort((a, b) => b.rate - a.rate);

  const report: ConsensusReport = {
    generated: opts.date,
    thresholds: t,
    totals: {
      submissions: all.length,
      groups: groups.length,
      replays: groups.reduce((s, g) => s + g.replays.length, 0),
      burst: groups.reduce((s, g) => s + g.burst.length, 0),
      candidates: groups.reduce((s, g) => s + g.candidates.length, 0),
    },
    groups: groups.map(({ categorical: _c, ...rest }) => rest),
    keyFlags,
  };
  return { report, groups, enqueued };
}

/**
 * Promotion: a named person approves a pending candidate. ReviewQueue.approve refuses empty and automated reviewer
 * names, and only pending candidates can be approved.
 */
export function promoteCandidate(queue: ReviewQueue, candidate: string, decision: HumanDecision): QueueEntry {
  return queue.approve(candidate, decision);
}

export interface CommunityAcceptedValue {
  recordClass: 'community-accepted';
  id: string;
  subject: SourceRecord['subject'];
  path: string;
  value: unknown;
  validFor: SourceRecord['validFor'];
  agreement: string | undefined;
  reviewedBy: string | undefined;
  reviewedAt: string | undefined;
}

/** Approved candidates, as community-accepted values (consensus values only, never individual captures). */
export function communityAccepted(queue: ReviewQueue): CommunityAcceptedValue[] {
  return queue.list('approved').map((e) => ({
    recordClass: 'community-accepted',
    id: e.id,
    subject: e.record.subject,
    path: e.record.path,
    value: e.record.value,
    validFor: e.record.validFor,
    agreement: e.record.crossCheck?.note,
    reviewedBy: e.record.review?.by,
    reviewedAt: e.record.review?.at,
  }));
}
