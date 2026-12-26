import { describe, expect, it } from 'vitest';
import { median, REPETITION_POLICY } from '../src/calibration.js';
import {
  CALIBRATION_RECORD_JSON_SCHEMA,
  CALIBRATION_RECORD_SCHEMA,
  categoryVerdict,
  needsAnotherPass,
  parseCalibrationRecord,
  validateAgainstSchema,
  validateCalibrationRecord,
} from '../src/calibration-record.js';
import { passScores } from '../src/cpu-suite.js';
import { HOST, syntheticPasses, syntheticRecord } from './calibration-fixtures.js';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('buildCalibrationRecord', () => {
  it('discards the warm-up pass, takes medians and bootstrap intervals, and passes its own schema', () => {
    const passes = syntheticPasses(9, { noise: 0.01 });
    const r = syntheticRecord({ passes });
    expect(r.schema).toBe(CALIBRATION_RECORD_SCHEMA);
    expect(r.measuredPasses).toBe(8);
    const scores = passes.slice(1).map(passScores);
    for (const c of ['dom', 'js', 'graphics'] as const) {
      const cat = r.categories[c];
      expect(cat.runs).toHaveLength(8);
      expect(cat.warmUp).toHaveLength(1);
      expect(cat.median).toBeCloseTo(median(scores.map((s) => s[c])), 3);
      expect(cat.ci95[0]).toBeLessThanOrEqual(cat.median);
      expect(cat.ci95[1]).toBeGreaterThanOrEqual(cat.median);
      expect(cat.ci95RelWidth).toBeCloseTo((cat.ci95[1] - cat.ci95[0]) / cat.median, 3);
      expect(cat.verdict).toBe('accept');
    }
    expect(r.combined.score).toBeGreaterThan(0);
    expect(r.workloads['js.json']).toMatchObject({ category: 'js', deterministic: true, checksum: 1007 });
    expect(r.shaping).toEqual({ mechanism: 'none' });
    expect(validateCalibrationRecord(r)).toEqual({ ok: true, errors: [] });
    // JSON round trip keeps it valid.
    expect(parseCalibrationRecord(clone(r))).toEqual(r);
  });

  it('is deterministic for the same passes and seed', () => {
    expect(syntheticRecord()).toEqual(syntheticRecord());
  });

  it('marks a category noisy when its CV stays above 3% at the maximum run count', () => {
    const r = syntheticRecord({ passes: syntheticPasses(11, { noise: 0.25 }) });
    expect(r.measuredPasses).toBe(10);
    expect(r.categories.js.cv).toBeGreaterThan(0.03);
    expect(r.categories.js.verdict).toBe('noisy-host');
  });

  it('flags non-deterministic workloads', () => {
    const passes = syntheticPasses(7);
    const w = passes[3]?.find((s) => s.id === 'dom.events');
    if (w) w.checksum = 1;
    expect(syntheticRecord({ passes }).workloads['dom.events']?.deterministic).toBe(false);
  });

  it('records a CDP shaping rate', () => {
    const r = syntheticRecord({ shapingRate: 2.5 });
    expect(r.shaping).toEqual({ mechanism: 'cdp:Emulation.setCPUThrottlingRate', rate: 2.5 });
    expect(validateCalibrationRecord(r).ok).toBe(true);
  });

  it('needs at least two measured passes', () => {
    expect(() => syntheticRecord({ passes: syntheticPasses(2) })).toThrow(RangeError);
  });
});

describe('repetition policy', () => {
  it('categoryVerdict follows plans/07 A2 step 3', () => {
    expect(categoryVerdict([1, 1, 1, 1])).toBe('repeat');
    expect(categoryVerdict([1, 1.01, 0.99, 1, 1])).toBe('accept');
    expect(categoryVerdict([1, 1.2, 0.8, 1, 1])).toBe('repeat');
    expect(categoryVerdict([1, 1.2, 0.8, 1, 1, 1.2, 0.8, 1, 1, 1.1])).toBe('noisy-host');
  });

  it('needsAnotherPass measures 5 passes after the warm-up, then stops when quiet or at 10', () => {
    const policy = { ...REPETITION_POLICY };
    expect(needsAnotherPass(syntheticPasses(5, { noise: 0.001 }), policy)).toBe(true);
    expect(needsAnotherPass(syntheticPasses(6, { noise: 0.001 }), policy)).toBe(false);
    expect(needsAnotherPass(syntheticPasses(6, { noise: 0.3 }), policy)).toBe(true);
    expect(needsAnotherPass(syntheticPasses(11, { noise: 0.3 }), policy)).toBe(false);
  });
});

describe('record schema', () => {
  const good = syntheticRecord();

  it('rejects machine-identifying host keys', () => {
    for (const key of ['hostname', 'user', 'serial', 'path', 'userDataDir']) {
      const r = clone(good) as unknown as { host: Record<string, unknown> };
      r.host[key] = 'x';
      const v = validateCalibrationRecord(r);
      expect(v.ok).toBe(false);
      expect(v.errors).toContain(`/host/${key}: not allowed`);
    }
    const top = clone(good) as unknown as Record<string, unknown>;
    top.executablePath = 'C:\\x';
    expect(validateCalibrationRecord(top).errors).toContain('/executablePath: not allowed');
  });

  it('keeps only the non-identifying host facts', () => {
    expect(Object.keys(good.host).sort()).toEqual(Object.keys(HOST).sort());
    const hostSchema = (CALIBRATION_RECORD_JSON_SCHEMA.properties as Record<string, { required: string[] }>).host;
    expect(hostSchema?.required.sort()).toEqual(['arch', 'cpu', 'logicalProcessors', 'memoryGB', 'os']);
  });

  it('reports wrong types, missing fields, bad enums and patterns', () => {
    const r = clone(good) as unknown as Record<string, Record<string, unknown>>;
    delete (r as Record<string, unknown>).createdAt;
    (r.categories?.dom as Record<string, unknown>).median = -1;
    (r.browser as Record<string, unknown>).name = 'netscape';
    (r.host as Record<string, unknown>).os = 'Windows 11 on DESKTOP-ABC';
    const v = validateCalibrationRecord(r);
    expect(v.errors).toEqual(
      expect.arrayContaining([
        '/createdAt: required',
        '/categories/dom/median: must be > 0',
        expect.stringMatching(/^\/browser\/name: must be one of/),
        expect.stringMatching(/^\/host\/os: does not match/),
      ]),
    );
  });

  it('checks what the schema cannot express', () => {
    const r = clone(good);
    r.categories.js.ci95 = [r.categories.js.ci95[1] + 1, r.categories.js.ci95[0]];
    r.categories.dom.runs = r.categories.dom.runs.slice(1);
    delete (r.workloads as Record<string, unknown>)['js.regex'];
    const v = validateCalibrationRecord(r);
    expect(v.errors).toEqual(
      expect.arrayContaining([
        '/categories/js/ci95: lower bound above upper bound',
        expect.stringMatching(/^\/categories\/dom\/runs: 7 runs/),
        '/workloads/js.regex: required',
      ]),
    );
    expect(() => parseCalibrationRecord(r)).toThrow(TypeError);
  });

  it('the validator handles the schema subset it documents', () => {
    const s = { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: 2 };
    expect(validateAgainstSchema(s, [1, 2])).toEqual([]);
    expect(validateAgainstSchema(s, [])).toEqual(['/: needs at least 1 items']);
    expect(validateAgainstSchema(s, [1, 2, 3])).toEqual(['/: allows at most 2 items']);
    expect(validateAgainstSchema(s, [0.5])).toEqual(['/0: must be integer']);
    expect(
      validateAgainstSchema({ type: 'object', additionalProperties: { type: 'boolean' } }, { a: true, b: 1 }),
    ).toEqual(['/b: must be boolean']);
  });
});
