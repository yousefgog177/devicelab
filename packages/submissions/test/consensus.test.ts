import { ReviewError } from '@devicelab/data-pipeline';
import { describe, expect, it } from 'vitest';
import {
  type Anchor,
  analyseGroup,
  anchorFor,
  candidateId,
  communityAccepted,
  consensusQueue,
  driverBranch,
  loadAnchors,
  promoteCandidate,
  runConsensus,
} from '../src/index.js';
import { communityCapture, contributor, ingestRig, RECORDS_DIR, vary } from './helpers.js';

const FIELD = 'webgl2.params.MAX_TEXTURE_SIZE';
const FILL = 'perf.webgl.blendFillGpixs@kit0.1';
const D1 = '32.0.16.2147';
const D2 = '32.0.16.2160';

const fieldOf = (rig: ReturnType<typeof ingestRig>, field: string) => {
  const subs = rig.store.list();
  return analyseGroup(subs, []).report.categorical.find((c) => c.field === field);
};

describe('driver branch', () => {
  it('maps NVIDIA Windows versions to release branches and others to three components', () => {
    expect(driverBranch('0x10de', '32.0.16.2147')).toBe('r620');
    expect(driverBranch('0x10de', '32.0.15.6094')).toBe('r560');
    expect(driverBranch('0x8086', '31.0.101.5590')).toBe('31.0.101');
  });
});

describe('corroboration', () => {
  it('needs 3 independent units', async () => {
    const rig = ingestRig();
    const [a, b] = [contributor(), contributor()];
    await rig.submit(vary(communityCapture(), { driver: D1, salt: 1 }), '2026-12-01', a);
    await rig.submit(vary(communityCapture(), { driver: D2, salt: 2 }), '2026-12-02', b);
    expect(fieldOf(rig, FIELD)?.corroborated).toBe(false);
  });

  it('counts one contributor key once however often it submits', async () => {
    const rig = ingestRig();
    const a = contributor();
    for (let i = 0; i < 4; i++)
      await rig.submit(vary(communityCapture(), { driver: i % 2 ? D1 : D2, salt: i }), `2026-12-0${i + 1}`, a);
    const f = fieldOf(rig, FIELD);
    expect(f?.units).toBe(1);
    expect(f?.corroborated).toBe(false);
  });

  it('needs 2 driver versions or 2 dates besides 3 keys', async () => {
    const rig = ingestRig();
    const keys = [contributor(), contributor(), contributor()];
    for (const [i, k] of keys.entries())
      await rig.submit(vary(communityCapture(), { driver: D1, salt: i }), '2026-12-01', k);
    expect(fieldOf(rig, FIELD)?.corroborated).toBe(false); // 3 keys, one driver, one date

    const rig2 = ingestRig();
    for (const [i, k] of keys.entries())
      await rig2.submit(vary(communityCapture(), { driver: i ? D2 : D1, salt: i }), '2026-12-01', k);
    const f = fieldOf(rig2, FIELD);
    expect(f?.corroborated).toBe(true);
    expect(f?.clusters[0]).toMatchObject({ units: 3, drivers: 2, dates: 1 });
    expect(f?.value).toBe(16384);
  });

  it('counts anonymous uploads once per date', async () => {
    const rig = ingestRig();
    for (let i = 0; i < 3; i++) await rig.submit(vary(communityCapture(), { salt: i }), '2026-12-01');
    expect(fieldOf(rig, FIELD)?.units).toBe(1);
    await rig.submit(vary(communityCapture(), { salt: 10 }), '2026-12-05');
    await rig.submit(vary(communityCapture(), { salt: 11 }), '2026-12-09');
    const f = fieldOf(rig, FIELD);
    expect(f?.units).toBe(3);
    expect(f?.corroborated).toBe(true);
  });
});

describe('flags', () => {
  it('flags perf outliers by MAD robust z and keeps them out of the distribution', async () => {
    const rig = ingestRig();
    const fills = [246.8, 244.1, 249.3, 247.7, 245.0, 248.2, 900];
    for (const [i, fill] of fills.entries())
      await rig.submit(
        vary(communityCapture(), { fill, driver: i % 2 ? D1 : D2, salt: i }),
        '2026-12-01',
        contributor(),
      );
    const p = analyseGroup(rig.store.list(), []).report.perf.find((x) => x.field === FILL);
    expect(p?.outliers).toHaveLength(1);
    expect(p?.outliers[0]?.value).toBe(900);
    expect(Math.abs(p?.outliers[0]?.z ?? 0)).toBeGreaterThan(3.5);
    expect(p?.distribution).toMatchObject({ n: 6, max: 249.3 });
    expect(p?.corroborated).toBe(true);
  });

  it('flags replays (identical payloads) and does not count them', async () => {
    const rig = ingestRig();
    const cap = vary(communityCapture(), { salt: 7 });
    const first = await rig.submit(cap, '2026-12-01', contributor());
    const again = await rig.submit(cap, '2026-12-02', contributor());
    expect(again.flags).toContain('replay');
    const { report } = analyseGroup(rig.store.list(), []);
    expect(report.replays).toEqual([
      { submissionId: again.submissionId, duplicateOf: first.submissionId, sameContributor: false },
    ]);
    expect(report.eligible).toBe(1);
  });

  it('flags minority clusters below 10 % after 10 units', async () => {
    const rig = ingestRig();
    for (let i = 0; i < 11; i++)
      await rig.submit(
        vary(communityCapture(), { salt: i, driver: i % 2 ? D1 : D2, maxSamples: i === 5 ? 16 : 8 }),
        '2026-12-01',
        contributor(),
      );
    const { report } = analyseGroup(rig.store.list(), []);
    const flag = report.minorityFlags.find((m) => m.field === 'webgl2.params.MAX_SAMPLES');
    expect(flag).toMatchObject({ units: 1, share: 0.091 });
    expect(report.disputed.map((d) => d.field)).toContain('webgl2.params.MAX_SAMPLES');
    expect(report.categorical.find((c) => c.field === 'webgl2.params.MAX_SAMPLES')?.value).toBe(8);
  });

  it('excludes uploads from a key over its rate limit', async () => {
    const rig = ingestRig();
    await rig.submit(vary(communityCapture(), { salt: 1 }), '2026-12-01', contributor());
    const subs = rig.store.list().map((s) => ({ ...s, meta: { ...s.meta, flags: ['burst-key'] } }));
    const { report } = analyseGroup(subs, []);
    expect(report.burst).toHaveLength(1);
    expect(report.eligible).toBe(0);
  });
});

const REFERENCE = 'gpurec-nvidia-rtx-5070-ti-reference-win11';
const PILOT_RECORD = 'gpurec-nvidia-rtx-5070-ti-pilot-dev-win11';

describe('anchor selection', () => {
  const group = { pciVendor: '0x10de', pciDevice: '0x2c05', backend: 'd3d11+d3d12', browser: 'edge-159' } as never;
  const anchor = (recordId: string, recordClass: string, value: unknown, browsers: string[]): Anchor => ({
    recordId,
    recordClass,
    pciVendor: '0x10de',
    pciDevice: '0x2c05',
    fields: new Map([[FIELD, { value, backends: ['d3d11'], browsers }]]),
  });

  it('loads measured records of every records file, reference before pilot, and no inferred record', () => {
    const anchors = loadAnchors(RECORDS_DIR);
    expect(anchors.map((a) => a.recordId)).toEqual([REFERENCE, PILOT_RECORD]);
    expect(anchors.map((a) => a.recordClass)).toEqual(['measured-reference', 'measured-pilot']);
  });

  it('prefers the reference record over the pilot one at equal strength, in any input order', () => {
    const pilot = anchor(PILOT_RECORD, 'measured-pilot', 1, ['edge-159.0.4402.72']);
    const ref = anchor(REFERENCE, 'measured-reference', 2, ['edge-159.0.4402.78']);
    for (const list of [
      [pilot, ref],
      [ref, pilot],
    ])
      expect(anchorFor(list, group, FIELD)).toMatchObject({ recordId: REFERENCE, strength: 'same-browser', value: 2 });
    const loosePilot = anchor(PILOT_RECORD, 'measured-pilot', 1, ['chrome-158']);
    const looseRef = anchor(REFERENCE, 'measured-reference', 2, ['chrome-158']);
    expect(anchorFor([loosePilot, looseRef], group, FIELD)).toMatchObject({
      recordId: REFERENCE,
      recordClass: 'measured-reference',
      strength: 'same-card',
    });
  });

  it('keeps a same-browser pilot match ahead of a same-card reference match', () => {
    const pilot = anchor(PILOT_RECORD, 'measured-pilot', 1, ['edge-159.0.4402.72']);
    const ref = anchor(REFERENCE, 'measured-reference', 2, ['chrome-158']);
    expect(anchorFor([ref, pilot], group, FIELD)).toMatchObject({ recordId: PILOT_RECORD, strength: 'same-browser' });
  });

  it('falls back to the pilot record for a field the reference record does not measure', () => {
    const pilot = anchor(PILOT_RECORD, 'measured-pilot', 1, ['edge-159']);
    const ref: Anchor = { ...anchor(REFERENCE, 'measured-reference', 2, ['edge-159']), fields: new Map() };
    expect(anchorFor([ref, pilot], group, FIELD)?.recordId).toBe(PILOT_RECORD);
  });
});

describe('anchors and promotion', () => {
  it('agrees with the owner records and holds a contradicting cluster for review', async () => {
    const anchors = loadAnchors(RECORDS_DIR);
    const rig = ingestRig();
    for (let i = 0; i < 3; i++)
      await rig.submit(
        vary(communityCapture(), { salt: i, driver: i ? D2 : D1, maxSamples: 4 }),
        '2026-12-01',
        contributor(),
      );
    const { report, groups } = runConsensus({ store: rig.store, anchors, date: '2026-12-20' });
    const g = groups[0];
    if (!g) throw new Error('no group');
    expect(g?.anchorConflicts.map((c) => c.field)).toEqual(['webgl2.params.MAX_SAMPLES']);
    // the edge-159 group is anchored on the reference record, which outranks the pilot record for the same card
    expect(g?.anchorConflicts[0]).toMatchObject({ recordId: REFERENCE, strength: 'same-browser' });
    expect(g?.anchorAgreements).toBeGreaterThan(50);
    expect(report.totals.candidates).toBeGreaterThan(0);
    // the report holds no capture content
    expect(JSON.stringify(report)).not.toContain('ANGLE (NVIDIA');

    const queue = consensusQueue(rig.dataDir);
    const conflictId = candidateId(g.group, 'webgl2.params.MAX_SAMPLES');
    expect(queue.get(conflictId)?.record).toMatchObject({
      crossCheck: { verdict: 'conflict' },
      review: { state: 'flagged' },
    });
    const agreeId = candidateId(g.group, FIELD);
    const entry = queue.get(agreeId);
    expect(entry?.state).toBe('pending');
    expect(entry?.record).toMatchObject({ provenance: 'measured', value: 16384, crossCheck: { verdict: 'agree' } });
    expect(entry?.record.crossCheck?.note).toMatch(/^3 of 3 independent submissions agree/);
  });

  it('promotes to community-accepted only through a named human reviewer', async () => {
    const rig = ingestRig();
    for (let i = 0; i < 3; i++)
      await rig.submit(vary(communityCapture(), { salt: i, driver: i ? D2 : D1 }), '2026-12-01', contributor());
    const { groups } = runConsensus({ store: rig.store, anchors: [], date: '2026-12-20' });
    const queue = consensusQueue(rig.dataDir);
    const g = groups[0];
    if (!g) throw new Error('no group');
    const id = candidateId(g.group, FIELD);
    expect(communityAccepted(queue)).toHaveLength(0);
    expect(() => promoteCandidate(queue, id, { by: 'submissions-consensus bot', at: '2026-12-21' })).toThrow(
      ReviewError,
    );
    expect(() => promoteCandidate(queue, id, { by: '', at: '2026-12-21' })).toThrow(ReviewError);
    promoteCandidate(queue, id, { by: 'Jane Reviewer', at: '2026-12-21' });
    const accepted = communityAccepted(queue);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({
      recordClass: 'community-accepted',
      path: FIELD,
      value: 16384,
      reviewedBy: 'Jane Reviewer',
    });
    // a re-run with unchanged data keeps the decision
    runConsensus({ store: rig.store, anchors: [], date: '2026-12-22' });
    expect(queue.get(id)?.state).toBe('approved');
    // new agreeing data changes the agreement, so the value needs a new decision
    await rig.submit(vary(communityCapture(), { salt: 9, driver: D2 }), '2026-12-23', contributor());
    runConsensus({ store: rig.store, anchors: [], date: '2026-12-24' });
    expect(queue.get(id)?.state).toBe('pending');
  });
});
