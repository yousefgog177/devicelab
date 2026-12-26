import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  CPU_SUITE_SOURCE,
  CPU_SUITE_VERSION,
  CPU_SUITE_WORKLOADS,
  geometricMean,
  passScores,
  throughput,
  type WorkloadSample,
  workloadById,
} from '../src/cpu-suite.js';
import { syntheticPasses } from './calibration-fixtures.js';

interface SuiteApi {
  version: number;
  ids: string[];
  run(opts: { scale: number; only?: string[] }): WorkloadSample[];
}

function loadSuite(): SuiteApi {
  const ctx = vm.createContext({ performance });
  const v = vm.runInContext(CPU_SUITE_SOURCE, ctx);
  expect(v).toBe(CPU_SUITE_VERSION);
  return (ctx as { __devicelabCpuSuite: SuiteApi }).__devicelabCpuSuite;
}

describe('CPU suite source', () => {
  it('defines every workload in CPU_SUITE_WORKLOADS order, one per category list', () => {
    const suite = loadSuite();
    expect(suite.ids).toEqual(CPU_SUITE_WORKLOADS.map((w) => w.id));
    for (const c of ['dom', 'js', 'graphics'] as const) {
      expect(CPU_SUITE_WORKLOADS.filter((w) => w.category === c).length).toBeGreaterThanOrEqual(4);
    }
    expect(workloadById('js.json')?.category).toBe('js');
  });

  it('runs the DOM-free js workloads deterministically in Node (same checksums every pass)', () => {
    const suite = loadSuite();
    const only = CPU_SUITE_WORKLOADS.filter((w) => !w.needsDom).map((w) => w.id);
    expect(only.length).toBe(6);
    const a = suite.run({ scale: 0.02, only });
    const b = suite.run({ scale: 0.02, only });
    expect(a.map((s) => s.id)).toEqual(only);
    expect(a.map((s) => s.checksum)).toEqual(b.map((s) => s.checksum));
    for (const s of a) {
      expect(s.ms).toBeGreaterThanOrEqual(0);
      expect(s.units).toBe(Math.max(1, Math.round(0.02 * (workloadById(s.id)?.unitsPerScale ?? 0))));
      expect(Number.isInteger(s.checksum) && s.checksum >= 0).toBe(true);
    }
    // A different amount of work gives a different checksum (the work is not optimised away).
    const c = suite.run({ scale: 0.03, only: ['js.integer'] });
    expect(c[0]?.checksum).not.toBe(a.find((s) => s.id === 'js.integer')?.checksum);
  });

  it('marks only the js workloads as DOM-free', () => {
    for (const w of CPU_SUITE_WORKLOADS) expect(w.needsDom).toBe(w.category !== 'js');
  });
});

describe('scoring', () => {
  it('throughput is units per millisecond', () => {
    expect(throughput({ units: 500, ms: 25 })).toBe(20);
    expect(() => throughput({ units: 1, ms: 0 })).toThrow(RangeError);
  });

  it('geometric mean', () => {
    expect(geometricMean([2, 8])).toBeCloseTo(4, 12);
    expect(geometricMean([5])).toBe(5);
    expect(() => geometricMean([])).toThrow(RangeError);
    expect(() => geometricMean([1, -1])).toThrow(RangeError);
  });

  it('a pass score is the geometric mean of the category workloads, and halves when every workload takes twice as long', () => {
    const [pass] = syntheticPasses(1, { noise: 0 });
    const s = passScores(pass as WorkloadSample[]);
    const js = (pass as WorkloadSample[]).filter((x) => workloadById(x.id)?.category === 'js').map(throughput);
    expect(s.js).toBeCloseTo(geometricMean(js), 10);
    const slow = (pass as WorkloadSample[]).map((x) => ({ ...x, ms: x.ms * 2 }));
    const s2 = passScores(slow);
    for (const c of ['dom', 'js', 'graphics'] as const) expect(s2[c]).toBeCloseTo(s[c] / 2, 10);
  });

  it('rejects partial, duplicated or unknown passes', () => {
    const [pass] = syntheticPasses(1);
    const p = pass as WorkloadSample[];
    expect(() => passScores(p.slice(1))).toThrow(/missing workload/);
    expect(() => passScores([...p, p[0] as WorkloadSample])).toThrow(/twice/);
    expect(() => passScores([...p, { id: 'js.nope', ms: 1, units: 1, checksum: 0 }])).toThrow(/unknown workload/);
  });
});
