import { describe, expect, it } from 'vitest';
import {
  type CrossCheckOptions,
  conflicts,
  crossCheck,
  crossCheckAll,
  type NormalisedValue,
  publicValue,
  type SecondSource,
  valuesAgree,
} from '../src/index.js';

const subject = { kind: 'cpu' as const, id: 'test-cpu' };
const origin = { file: 'research/hardware/cpu.json', key: 'test-cpu', field: 'cores' };
const vendorDoc = { kind: 'vendor-doc' as const, url: 'https://www.intel.com/x', retrieved: '2026-12-20' };
const opts: CrossCheckOptions = { by: 'test-crosscheck', at: '2026-12-20' };

function value(path: string, v: unknown): NormalisedValue {
  return publicValue({ subject, path, value: v, sources: [vendorDoc], origin, sourceIds: ['S10'], basis: 'test' });
}

function second(path: string, v: unknown, extra: Partial<SecondSource> = {}): SecondSource {
  return {
    subject,
    path,
    value: v,
    sources: [{ kind: 'dataset', name: 'other dataset', retrieved: '2026-12-20' }],
    label: 'other dataset',
    ...extra,
  };
}

describe('cross-check', () => {
  it('detects a conflict and flags the record for review', () => {
    const { value: out, result } = crossCheck(value('cores', 16), second('cores', 14), opts);
    expect(result.verdict).toBe('conflict');
    expect(result.note).toMatch(/16 vs 14/);
    expect(out.record.crossCheck?.verdict).toBe('conflict');
    expect(out.record.review?.state).toBe('flagged');
  });

  it('marks agreement cross-checked, never approved', () => {
    const { value: out, result } = crossCheck(value('cores', 16), second('cores', 16), opts);
    expect(result.verdict).toBe('agree');
    expect(out.record.review?.state).toBe('cross-checked');
    expect(out.record.review?.by).toBeUndefined();
  });

  it('records single-source when no second source exists', () => {
    const { result } = crossCheck(value('cores', 16), undefined, opts);
    expect(result.verdict).toBe('single-source');
  });

  it('compares nested values, arrays in order, and numbers with an optional tolerance', () => {
    expect(valuesAgree({ a: [1, 2], b: { c: 'x' } }, { b: { c: 'x' }, a: [1, 2] })).toBe(true);
    expect(valuesAgree([1, 2], [2, 1])).toBe(false);
    expect(valuesAgree(4.8, 4.75)).toBe(false);
    expect(valuesAgree(4.8, 4.75, { abs: 0.05 })).toBe(true);
    expect(valuesAgree(1000, 1010, { rel: 0.01 })).toBe(true);
    expect(valuesAgree({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });

  it('compares only the stated keys for a partial second source', () => {
    const v = value('hybrid', { performance: 6, efficiency: 10 });
    expect(crossCheck(v, second('hybrid', { performance: 6 }, { subset: true }), opts).result.verdict).toBe('agree');
    expect(crossCheck(v, second('hybrid', { performance: 4 }, { subset: true }), opts).result.verdict).toBe('conflict');
    expect(crossCheck(v, second('hybrid', { performance: 6 }), opts).result.verdict).toBe('conflict');
  });

  it('refuses to compare different subjects or paths', () => {
    expect(() => crossCheck(value('cores', 16), second('threads', 16), opts)).toThrow(/different subject or path/);
  });

  it('checks many values and lists the conflicts', () => {
    const out = crossCheckAll(
      [value('cores', 16), value('threads', 22), value('model', 'X')],
      [second('cores', 16), second('threads', 20)],
      opts,
    );
    expect(out.results.map((r) => `${r.path}:${r.verdict}`)).toEqual([
      'cores:agree',
      'threads:conflict',
      'model:single-source',
    ]);
    expect(conflicts(out.results).map((r) => r.path)).toEqual(['threads']);
  });

  it('does not change a decision a person already made', () => {
    const approved = value('cores', 16);
    const rec = {
      ...approved,
      record: { ...approved.record, review: { state: 'approved' as const, by: 'ana', at: '2026-12-21' } },
    };
    const { value: out } = crossCheck(rec as NormalisedValue, second('cores', 12), opts);
    expect(out.record.crossCheck?.verdict).toBe('conflict');
    expect(out.record.review?.state).toBe('approved');
  });
});
