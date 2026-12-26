import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AggregateStore, minusMonths, type RetentionResult, runRetention, scheduleRetention } from '../src/index.js';
import { communityCapture, contributor, ingestRig, vary } from './helpers.js';

const FIELD = 'webgl2.params.MAX_TEXTURE_SIZE';
const FILL = 'perf.webgl.blendFillGpixs@kit0.1';

describe('retention', () => {
  it('computes the 12-month cutoff by calendar months', () => {
    expect(minusMonths('2026-12-25', 12)).toBe('2025-12-25');
    expect(minusMonths('2026-03-31', 1)).toBe('2026-02-28');
  });

  it('deletes raw submissions older than 12 months after recording their aggregates', async () => {
    const rig = ingestRig();
    const old = [
      await rig.submit(vary(communityCapture(), { salt: 1, fill: 240 }), '2025-11-30', contributor()),
      await rig.submit(vary(communityCapture(), { salt: 2, fill: 250 }), '2025-12-24', contributor()),
      await rig.submit(vary(communityCapture(), { salt: 3, fill: 245, maxSamples: 16 }), '2025-12-01', contributor()),
    ];
    const recent = [
      await rig.submit(vary(communityCapture(), { salt: 4, fill: 247 }), '2025-12-25', contributor()),
      await rig.submit(vary(communityCapture(), { salt: 5, fill: 248 }), '2026-06-01', contributor()),
    ];
    const aggregates = new AggregateStore(rig.dataDir);
    const r = runRetention({ store: rig.store, aggregates, clock: () => new Date('2026-12-25T08:00:00Z') });
    expect(r.cutoff).toBe('2025-12-25');
    expect(r.deleted).toEqual(old.map((s) => s.submissionId).sort());
    expect(
      rig.store
        .list()
        .map((s) => s.meta.id)
        .sort(),
    ).toEqual(recent.map((s) => s.submissionId).sort());

    const [agg] = aggregates.all();
    expect(agg?.retiring).toEqual([]);
    expect(agg?.retired.submissions).toBe(3);
    expect(agg?.combined.submissions).toBe(5);
    const max = agg?.combined.fields[FIELD];
    expect(max).toMatchObject({ kind: 'categorical', total: 5, clusters: [{ count: 5, value: 16384 }] });
    // the single MAX_SAMPLES=16 upload keeps only a hash and a count, never its value
    const samples = agg?.combined.fields['webgl2.params.MAX_SAMPLES'];
    expect(samples?.kind === 'categorical' && samples.clusters.find((c) => c.count === 1)).toEqual({
      hash: expect.any(String),
      count: 1,
    });
    const fill = agg?.combined.fields[FILL];
    expect(fill?.kind === 'perf' && fill.n).toBe(5);
    expect(fill?.kind === 'perf' && fill.distribution?.median).toBeCloseTo(247, -1);

    // aggregates never contain individual captures or submission ids
    const text = readdirSync(aggregates.dir)
      .map((f) => readFileSync(path.join(aggregates.dir, f), 'utf8'))
      .join('\n');
    for (const s of [...old, ...recent]) expect(text).not.toContain(s.submissionId.slice(4));
    for (const s of ['captureId', 'community-', 'ck-', 'browserCapture', '2025-11-30']) expect(text).not.toContain(s);
  });

  it('finishes an interrupted run without counting twice', async () => {
    const rig = ingestRig();
    const s = await rig.submit(vary(communityCapture(), { salt: 1 }), '2025-01-10', contributor());
    const aggregates = new AggregateStore(rig.dataDir);
    const raw = rig.store.get(s.submissionId);
    if (!raw) throw new Error('not stored');
    aggregates.retire(raw.meta.group, [raw], '2026-12-25'); // crash after the fold, before deletion
    expect(rig.store.get(s.submissionId)).toBeDefined();
    const r = runRetention({ store: rig.store, aggregates, clock: () => new Date('2026-12-25T00:00:00Z') });
    expect(r.deleted).toEqual([s.submissionId]);
    expect(aggregates.all()[0]?.retired.submissions).toBe(1);
    expect(aggregates.all()[0]?.combined.submissions).toBe(1);
  });

  it('runs on a schedule in the serving process: at once, then each interval, with revoked keys refreshed', async () => {
    const rig = ingestRig();
    const s1 = await rig.submit(vary(communityCapture(), { salt: 1 }), '2025-01-10', contributor());
    await rig.submit(vary(communityCapture(), { salt: 2 }), '2026-12-01', contributor());
    const runs: RetentionResult[] = [];
    let refreshed = 0;
    const stop = scheduleRetention({
      store: rig.store,
      clock: () => new Date('2026-12-25T00:00:00Z'),
      intervalMs: 20,
      refresh: () => {
        refreshed++;
        return { excludeContributors: new Set<string>() };
      },
      onRun: (r) => runs.push(r),
    });
    expect(runs[0]?.deleted).toEqual([s1.submissionId]);
    await new Promise((r) => setTimeout(r, 70));
    stop();
    const n = runs.length;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(refreshed).toBe(n);
    expect(runs.at(-1)?.kept).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(runs.length).toBe(n);
  });
});
