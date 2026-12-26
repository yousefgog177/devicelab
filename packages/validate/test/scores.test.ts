import { describe, expect, it } from 'vitest';
import {
  ACCURACY_WEIGHTS,
  type AccuracyArea,
  accuracyChecksFromGpuCompare,
  accuracyScore,
  binomialTwoSidedHalf,
  type Check,
  compareCaptures,
  effectiveN,
  gpuSupportLevel,
  mcnemar,
  PARITY_WEIGHTS,
  type ParityArea,
  parityBar,
  parityScore,
  performanceRatioPasses,
  releaseSignificance,
  stratifiedBootstrap,
  weightedPassRate,
  wilsonInterval,
  Z_90,
} from '../src/index.js';
import {
  gpuProfileFor,
  pilotCaptures,
  pilotRecords,
  profileForRecord,
  RTX_5070_TI_PILOT_RECORD,
  RTX_5080_RECORD,
  recordsWith,
  referenceEdgeCaptures,
  referenceRecords,
} from './fixtures.js';

const checks = <A extends string>(area: A, pass: number, fail: number, weight?: number): Check<A>[] => [
  ...Array.from({ length: pass }, (_, i) => ({ id: `${area}-p${i}`, area, pass: true, ...(weight ? { weight } : {}) })),
  ...Array.from({ length: fail }, (_, i) => ({
    id: `${area}-f${i}`,
    area,
    pass: false,
    ...(weight ? { weight } : {}),
  })),
];

describe('statistics', () => {
  it('Wilson interval', () => {
    const w = wilsonInterval(0.8, 10);
    expect(w.lower).toBeCloseTo(0.4902, 4);
    expect(w.upper).toBeCloseTo(0.9433, 4);
    // p = 1, n = 1: lower = 1 / (1 + z²)
    expect(wilsonInterval(1, 1, Z_90).lower).toBeCloseTo(1 / (1 + Z_90 * Z_90), 10);
    expect(wilsonInterval(0.5, 0)).toEqual({ lower: 0, upper: 1 });
  });

  it('effective n and the exact McNemar test', () => {
    expect(effectiveN([1, 1, 1, 1])).toBe(4);
    expect(effectiveN([2, 1, 1])).toBeCloseTo(16 / 6, 10);
    expect(binomialTwoSidedHalf(0, 10)).toBeCloseTo(2 / 1024, 12);
    expect(binomialTwoSidedHalf(1, 4)).toBeCloseTo(0.625, 12);
    const before = new Map<string, boolean>(Array.from({ length: 30 }, (_, i) => [`c${i}`, true]));
    const after = new Map(before);
    for (let i = 0; i < 10; i++) after.set(`c${i}`, false);
    expect(mcnemar(before, after)).toMatchObject({
      regressions: 10,
      fixes: 0,
      significant: true,
      label: 'significant',
    });
    after.set('c0', true);
    after.set('c1', true);
    after.set('c2', true);
    after.set('c3', true);
    after.set('c4', true);
    after.set('c5', true);
    expect(mcnemar(before, after)).toMatchObject({ regressions: 4, significant: false, label: 'within noise' });
  });

  it('stratified bootstrap is deterministic and brackets the point estimate', () => {
    const strata = [
      { weight: 0.6, items: checks('a', 90, 10).map((c) => ({ weight: 1, pass: c.pass })) },
      { weight: 0.4, items: checks('b', 50, 50).map((c) => ({ weight: 1, pass: c.pass })) },
    ];
    const a = stratifiedBootstrap(strata, { seed: 7 });
    expect(stratifiedBootstrap(strata, { seed: 7 })).toEqual(a);
    const point = 100 * (0.6 * 0.9 + 0.4 * 0.5);
    expect(a.lower).toBeLessThan(point);
    expect(a.upper).toBeGreaterThan(point);
  });
});

describe('the accuracy score (plans/08)', () => {
  it('weights sum to 1 and S_k counts representative checks twice', () => {
    const sum = (o: Record<string, number>) => Object.values(o).reduce((s, x) => s + x, 0);
    expect(sum(ACCURACY_WEIGHTS)).toBeCloseTo(1, 12);
    expect(sum(PARITY_WEIGHTS)).toBeCloseTo(1, 12);
    expect(weightedPassRate([{ pass: true, weight: 2 }, { pass: false }])).toBeCloseTo(2 / 3, 12);
    expect(weightedPassRate([])).toBeNull();
  });

  it('A = 100 Σ w_k S_k when every area has checks; publishable only with coverage ≥ 0.9', () => {
    const areas = Object.keys(ACCURACY_WEIGHTS) as AccuracyArea[];
    const all = areas.flatMap((a) => checks(a, 9, 1));
    const defined = Object.fromEntries(areas.map((a) => [a, 10])) as Record<AccuracyArea, number>;
    const r = accuracyScore(all, { defined });
    expect(r.score).toBeCloseTo(90, 10);
    expect(r.publishable).toBe(true);
    expect(r.status).toBe('complete');
    expect(r.interval?.lower).toBeLessThanOrEqual(90);
    expect(r.interval?.upper).toBeGreaterThanOrEqual(90);
    expect(r.areas.find((a) => a.area === 'layout')).toMatchObject({ checks: 10, passed: 9, score: 0.9, coverage: 1 });

    const low = accuracyScore(all, { defined: { ...defined, text: 20 } });
    expect(low.publishable).toBe(false);
    expect(low.incompleteAreas).toEqual(['text']);
    expect(low.score).toBeCloseTo(90, 10);
  });

  it('marks the score incomplete while areas have no checks, with a partial indicator', () => {
    const r = accuracyScore([...checks('apis', 3, 1), ...checks('graphics', 1, 0)]);
    expect(r.score).toBeNull();
    expect(r.interval).toBeNull();
    expect(r.status).toBe('incomplete');
    expect(r.partialScore).toBeCloseTo((100 * (0.2 * 0.75 + 0.15 * 1)) / 0.35, 10);
    expect(() => accuracyScore([{ id: 'x', area: 'nope' as AccuracyArea, pass: true }])).toThrow(/unknown area/);
  });

  it('turns a GPU compare report into apis, graphics and performance checks', async () => {
    // The RTX 5080 profile is inferred, so by default its predicted fields are not accuracy evidence (ADR 0005 A1).
    // Its part's 171 fields only (profile only): the full 5080 record also carries reference fields the comparator
    // cannot read from kit 0.2.2 captures yet (see gpu-compare.test.ts).
    const rep = compareCaptures({
      captures: referenceEdgeCaptures(),
      profile: await gpuProfileFor('gpu/nvidia-rtx-5080'),
      records: recordsWith(RTX_5080_RECORD),
      options: { profileOnly: true },
    });
    const cs = accuracyChecksFromGpuCompare(rep);
    const inferredGating = rep.captures.flatMap((c) =>
      c.fields.filter((f) => f.gating && f.status !== 'not-comparable' && f.provenance === 'inferred'),
    );
    expect(inferredGating.length).toBeGreaterThan(0);
    for (const c of cs) expect(inferredGating.some((f) => c.id.endsWith(`#${f.path}`))).toBe(false);

    // Delivery view: include inferred fields (the old behaviour).
    const delivery = accuracyChecksFromGpuCompare(rep, { includeInferred: true });
    const byArea = (a: AccuracyArea) => delivery.filter((c) => c.area === a);
    // per capture (3 reference captures): A + C 5 + E 5 gating checks, the 3 identity fields failing; the part
    // carries no B, render or D fields
    expect(rep.captures).toHaveLength(3);
    expect(byArea('apis').length).toBe(3 * (rep.captures[0]?.scores.A?.compared ?? 0) + 3 * 5 + 3 * 5);
    expect(byArea('apis').filter((c) => !c.pass)).toHaveLength(9);
    expect(byArea('graphics')).toHaveLength(0);
    expect(byArea('performance')).toHaveLength(0);
    expect(cs.length).toBeLessThan(delivery.length);
  });

  it('measured profile fields stay accuracy evidence (pilot captures vs the pilot record)', async () => {
    const profile = profileForRecord(await gpuProfileFor('gpu/nvidia-rtx-5070-ti'), RTX_5070_TI_PILOT_RECORD);
    const rep = compareCaptures({ captures: pilotCaptures(), profile, records: pilotRecords() });
    const cs = accuracyChecksFromGpuCompare(rep);
    expect(cs.length).toBeGreaterThan(0);
    expect(cs.every((c) => c.pass)).toBe(true);
    expect(accuracyScore(cs).areas.find((a) => a.area === 'graphics')?.score).toBe(1);
    // the pilot perf medians are informational: performance checks only on request, from the 5 captures x 5 fields
    const withInfo = accuracyChecksFromGpuCompare(rep, { includeInformational: true });
    expect(withInfo.filter((c) => c.area === 'performance').length).toBe(25);
  });

  it('measured profile fields stay accuracy evidence (reference Edge captures vs the reference record)', async () => {
    const rep = compareCaptures({
      captures: referenceEdgeCaptures(),
      profile: await gpuProfileFor('gpu/nvidia-rtx-5070-ti'),
      records: referenceRecords(),
      options: { profileOnly: true },
    });
    const cs = accuracyChecksFromGpuCompare(rep);
    expect(cs.length).toBe(3 * 153); // A 143 + C 5 + E 5 per capture
    expect(cs.every((c) => c.pass)).toBe(true);
    expect(accuracyScore(cs).areas.find((a) => a.area === 'apis')?.score).toBe(1);
  });

  it('performance ratio passes within ±15%', () => {
    expect(performanceRatioPasses(115, 100)).toBe(true);
    expect(performanceRatioPasses(116, 100)).toBe(false);
    expect(performanceRatioPasses(85, 100)).toBe(true);
  });
});

describe('the parity score (plans/08)', () => {
  it('is a typed skeleton over the eight areas until checks exist', () => {
    const r = parityScore([]);
    expect(r.areas.map((a) => a.area)).toEqual(Object.keys(PARITY_WEIGHTS));
    expect(r.score).toBeNull();
    expect(r.bar).toMatchObject({ met: 0, total: 10, meetsBar: false });
    // condition 8 comes from the score: areas with no checks have coverage 0
    expect(r.bar.conditions.find((c) => c.id === 'coverage')).toMatchObject({ status: 'unmet', value: '0 of 8 areas' });
    expect(r.bar.conditions.filter((c) => c.id !== 'coverage').every((c) => c.status === 'not-measured')).toBe(true);
  });

  it('computes P and the bar side by side', () => {
    const areas = Object.keys(PARITY_WEIGHTS) as ParityArea[];
    const all = areas.flatMap((a): Check<ParityArea>[] => (a === 'rendering' ? checks(a, 1, 1) : checks(a, 2, 0)));
    const r = parityScore(all, {
      probeMatchRate: 1,
      wptAgreement: 0.962,
      geometryWithin1pxRate: 0.989,
      screenshotPassRate: 0.91,
      eventLogsIdentical: true,
      netlabIdentical: true,
      openHighSeverityParityBugs: 0,
    });
    expect(r.score).toBeCloseTo(100 * (1 - 0.15 * 0.5), 10);
    expect(r.bar.met).toBe(4);
    // no defined counts: coverage unknown, so condition 8 is not measurable
    expect(r.bar.conditions.find((c) => c.id === 'coverage')?.status).toBe('not-measurable');
    expect(r.bar.conditions.filter((c) => c.met === false).map((c) => c.id)).toEqual([
      'wpt',
      'geometry',
      'screenshots',
    ]);
    expect(parityBar({ probeMatchRate: 0.999 }).conditions[0]?.met).toBe(false);
  });

  it('labels release changes with the paired test', () => {
    const prev = checks('apis', 100, 0);
    const next = prev.map((c, i) => ({ ...c, pass: i >= 2 }));
    expect(releaseSignificance(prev, next).label).toBe('within noise');
  });
});

describe('GPU support levels (identity study §19)', () => {
  it('needs matching hardware for exact or close', () => {
    expect(gpuSupportLevel({ layer: 'A', value: 1 }, { kind: 'same-model' }).level).toBe('exact');
    expect(gpuSupportLevel({ layer: 'A', value: 0.99 }, { kind: 'same-model' }).level).toBe('close');
    expect(
      gpuSupportLevel(
        { layer: 'B', value: 1 },
        { kind: 'held-out-same-architecture', transferRule: 'R-ARCH-INHERIT-NUMERIC' },
      ).level,
    ).toBe('exact');
    expect(gpuSupportLevel({ layer: 'A', value: 1 }, { kind: 'none' }).level).toBe('predicted');
    expect(gpuSupportLevel({ layer: 'D', value: null, worstRelativeError: 0.1 }, { kind: 'same-model' }).level).toBe(
      'exact',
    );
    expect(gpuSupportLevel({ layer: 'D', value: null, worstRelativeError: 0.6 }, { kind: 'same-model' }).level).toBe(
      'close',
    );
  });
});
