import { describe, expect, it } from 'vitest';
import {
  agreement,
  buildWptReport,
  causeKey,
  disagreementCauses,
  type EngineResults,
  externalTimeout,
  missingFeatures,
  normalise,
  parseRawResults,
  type SubtestResult,
  type TestOutcome,
  testDirectory,
  type WptTest,
  wptMarkdown,
} from '../src/index.js';

const s = (name: string, status: SubtestResult['status'], message: string | null = null): SubtestResult => ({
  name,
  status,
  message,
});
const ran = (subtests: SubtestResult[], harness: 'OK' | 'ERROR' = 'OK', harnessMessage: string | null = null) =>
  ({ kind: 'ran', harness, harnessMessage, subtests, ms: 5 }) as const satisfies TestOutcome;

describe('result collection', () => {
  it('parses the report script’s JSON with testharness.js status numbers', () => {
    const json = JSON.stringify({
      href: 'http://127.0.0.1:1/a.html',
      harness: { status: 1, message: 'Error: boom' },
      tests: [
        { name: 'a', status: 0, message: null },
        { name: 'b', status: 1, message: 'assert_equals: expected 1 but got 2' },
        { name: 'c', status: 2, message: null },
        { name: 'd', status: 3, message: null },
        { name: 'e', status: 4, message: 'optional' },
      ],
    });
    expect(parseRawResults(json, 12)).toEqual({
      kind: 'ran',
      harness: 'ERROR',
      harnessMessage: 'Error: boom',
      ms: 12,
      subtests: [
        s('a', 'PASS'),
        s('b', 'FAIL', 'assert_equals: expected 1 but got 2'),
        s('c', 'TIMEOUT'),
        s('d', 'NOTRUN'),
        s('e', 'PRECONDITION_FAILED', 'optional'),
      ],
    });
  });

  it('refuses anything that is not a result', () => {
    expect(() => parseRawResults('{"tests":[]}', 1)).toThrow(/not a devicelab testharness result/);
    expect(() => parseRawResults('{"harness":{"status":9},"tests":[]}', 1)).toThrow(/harness status 9/);
    expect(() => parseRawResults('{"harness":{"status":0},"tests":[{"name":"x","status":7}]}', 1)).toThrow(
      /subtest status 7/,
    );
    expect(externalTimeout(3)).toEqual({
      kind: 'ran',
      harness: 'EXTERNAL-TIMEOUT',
      harnessMessage: null,
      subtests: [],
      ms: 3,
    });
  });

  it('marks a test not run when the engine lacks a feature it needs', () => {
    const t: WptTest = {
      id: '/a.html',
      source: 'a.html',
      kind: 'testharness',
      timeout: 'normal',
      needs: ['fetch', 'iframe'],
    };
    expect(missingFeatures(t, new Set(['fetch', 'iframe']))).toBeNull();
    expect(missingFeatures(t, new Set(['iframe']))).toEqual({ kind: 'not-run', reason: 'engine lacks fetch' });
  });
});

describe('agreement', () => {
  const ids = [
    '/dom/nodes/a.html',
    '/dom/nodes/b.html',
    '/dom/nodes/c.html',
    '/dom/d.html',
    '/webidl/x/e.any.html',
    '/webidl/x/f.any.html',
    '/webidl/x/g.any.worker.html',
  ];
  const lite: EngineResults = {
    engine: 'lite',
    label: 'lite',
    outcomes: {
      // 4 rows: 3 agree (PASS/PASS, FAIL/TIMEOUT both fail, PRECONDITION_FAILED both), 1 full-only pass
      '/dom/nodes/a.html': ran([
        s('p', 'PASS'),
        s('f', 'FAIL', 'x'),
        s('pf', 'PRECONDITION_FAILED'),
        s('d', 'FAIL', 'lite bug'),
      ]),
      // harness error in lite: its subtests are MISSING (fail) against full's PASS
      '/dom/nodes/b.html': ran([], 'ERROR', 'ReferenceError: foo is not defined'),
      // no subtests in either engine: one row from the harness status (OK vs OK agrees)
      '/dom/nodes/c.html': ran([]),
      // lite-only pass, and a subtest only lite reported (full MISSING)
      '/dom/d.html': ran([s('q', 'PASS'), s('extra', 'PASS')]),
      // not run in lite: excluded
      '/webidl/x/e.any.html': { kind: 'not-run', reason: 'engine lacks fetch' },
      '/webidl/x/f.any.html': ran([s('dup', 'PASS'), s('dup', 'FAIL', 'second')]),
      '/webidl/x/g.any.worker.html': { kind: 'skipped', reason: 'worker scope' },
    },
  };
  const full: EngineResults = {
    engine: 'full',
    label: 'full',
    outcomes: {
      '/dom/nodes/a.html': ran([s('p', 'PASS'), s('f', 'TIMEOUT'), s('pf', 'PRECONDITION_FAILED'), s('d', 'PASS')]),
      '/dom/nodes/b.html': ran([s('b1', 'PASS'), s('b2', 'PASS')]),
      '/dom/nodes/c.html': ran([]),
      '/dom/d.html': ran([s('q', 'FAIL', 'full says no')]),
      '/webidl/x/e.any.html': ran([s('e1', 'PASS')]),
      '/webidl/x/f.any.html': ran([s('dup', 'PASS'), s('dup', 'FAIL', 'second')]),
      '/webidl/x/g.any.worker.html': { kind: 'skipped', reason: 'worker scope' },
    },
  };
  const a = agreement(ids, lite, full);

  it('counts tests: skipped, not run per engine, compared', () => {
    expect(a.tests).toEqual({ discovered: 7, skipped: 1, compared: 5, liteNotRun: 1, fullNotRun: 0 });
  });

  it('compares normalised subtest statuses over the union of subtests', () => {
    // a: 4 rows, b: 2, c: 1 (harness), d: 2, f: 2 (duplicates paired in order) = 11
    expect(a.rows).toEqual({ compared: 11, agree: 6, liteOnlyPass: 2, fullOnlyPass: 3, otherDiffer: 0 });
    expect(a.agreement).toBeCloseTo(6 / 11);
    expect(a.harnessAgreement).toBeCloseTo(4 / 5);
    // per file: c and f agree on every row; mean of 3/4, 0, 1, 0, 1
    expect(a.files.allAgree).toBe(2);
    expect(a.files.meanAgreement).toBeCloseTo(0.55);
  });

  it('gives pass rates over each engine’s own subtests and over the compared rows', () => {
    // lite own: a 1 + d 2 + f 1 = 4 PASS of 4 + 0 + 0 + 2 + 2 = 8 subtests (e not run, c none)
    expect(a.passRates.lite.own).toEqual({ passed: 4, total: 8, rate: 0.5 });
    // full own: a 2 + b 2 + d 0 + e 1 + f 1 = 6 PASS of 4 + 2 + 1 + 1 + 2 = 10
    expect(a.passRates.full.own).toEqual({ passed: 6, total: 10, rate: 0.6 });
    // compared rows: lite passes p, c(harness), q, extra, dup#1 = 5; full passes p, d, b1, b2, c, dup#1 = 6
    expect(a.passRates.lite.compared).toEqual({ passed: 5, total: 11, rate: 5 / 11 });
    expect(a.passRates.full.compared).toEqual({ passed: 6, total: 11, rate: 6 / 11 });
  });

  it('lists every disagreement with both statuses and messages, and groups by directory', () => {
    expect(a.disagreements).toEqual([
      {
        test: '/dom/nodes/a.html',
        subtest: 'd',
        lite: 'FAIL',
        full: 'PASS',
        liteMessage: 'lite bug',
        fullMessage: null,
      },
      {
        test: '/dom/nodes/b.html',
        subtest: 'b1',
        lite: 'MISSING',
        full: 'PASS',
        liteMessage: 'ReferenceError: foo is not defined',
        fullMessage: null,
      },
      {
        test: '/dom/nodes/b.html',
        subtest: 'b2',
        lite: 'MISSING',
        full: 'PASS',
        liteMessage: 'ReferenceError: foo is not defined',
        fullMessage: null,
      },
      { test: '/dom/d.html', subtest: 'q', lite: 'PASS', full: 'FAIL', liteMessage: null, fullMessage: 'full says no' },
      { test: '/dom/d.html', subtest: 'extra', lite: 'PASS', full: 'MISSING', liteMessage: null, fullMessage: null },
    ]);
    expect(a.directories.map((d) => [d.directory, d.compared, d.agree])).toEqual([
      ['dom', 2, 0],
      ['dom/nodes', 7, 4],
      ['webidl/x', 2, 2],
    ]);
    expect(testDirectory('/dom/nodes/moveBefore/x.html?a')).toBe('dom/nodes');
    expect(testDirectory('/dom/x.html')).toBe('dom');
  });

  it('normalises statuses to pass, fail and precondition-failed', () => {
    expect(
      ['PASS', 'FAIL', 'TIMEOUT', 'NOTRUN', 'MISSING', 'PRECONDITION_FAILED'].map((x) => normalise(x as never)),
    ).toEqual(['pass', 'fail', 'fail', 'fail', 'fail', 'precondition-failed']);
    expect(normalise('HARNESS:OK')).toBe('pass');
    expect(normalise('HARNESS:EXTERNAL-TIMEOUT')).toBe('fail');
  });

  it('is 1 for identical runs and null with nothing to compare', () => {
    expect(agreement(ids, full, { ...full, engine: 'lite' }).agreement).toBe(1);
    expect(agreement([], lite, full).agreement).toBeNull();
  });

  it('groups disagreements by cause', () => {
    const causes = disagreementCauses(a.disagreements);
    expect(causes[0]).toEqual({
      cause: 'MISSING: ReferenceError: foo is not defined',
      engine: 'lite',
      count: 2,
      tests: 1,
      example: '/dom/nodes/b.html | b1',
    });
    expect(causes.find((c) => c.engine === 'full')?.cause).toBe('FAIL: full says no');
    expect(causeKey('assert_equals: expected "a" but got "b" at http://127.0.0.1:5/x 12\nstack')).toBe(
      'assert_equals: expected "…" but got "…" at <url> N',
    );
  });
});

describe('report', () => {
  it('writes the summary, per-test cells, reasons and a README with the revision and subset', () => {
    const tests: WptTest[] = [
      { id: '/dom/a.html', source: 'dom/a.html', kind: 'testharness', timeout: 'normal', needs: [] },
      { id: '/dom/b.html', source: 'dom/b.html', kind: 'testharness', timeout: 'normal', needs: ['fetch'] },
      {
        id: '/dom/c.sub.html',
        source: 'dom/c.sub.html',
        kind: 'testharness',
        timeout: 'normal',
        skip: 'needs wpt serve substitution (.sub.)',
        needs: [],
      },
    ];
    const lite: EngineResults = {
      engine: 'lite',
      label: 'lite L1',
      outcomes: {
        '/dom/a.html': ran([s('x', 'FAIL', 'at http://127.0.0.1:4567/dom/a.html')]),
        '/dom/b.html': { kind: 'not-run', reason: 'engine lacks fetch' },
        '/dom/c.sub.html': { kind: 'skipped', reason: 'needs wpt serve substitution (.sub.)' },
      },
    };
    const full: EngineResults = {
      engine: 'full',
      label: 'edge 159',
      outcomes: {
        '/dom/a.html': ran([s('x', 'PASS')]),
        '/dom/b.html': ran([s('y', 'PASS')]),
        '/dom/c.sub.html': { kind: 'skipped', reason: 'needs wpt serve substitution (.sub.)' },
      },
    };
    const { document, disagreements } = buildWptReport({
      generated: '2026-12-26',
      revision: 'c154e12b61df783fb65da501f1b414c4a35db3bb',
      checkout: ['resources', 'dom/nodes'],
      include: ['dom'],
      exclude: ['/dom/slow-'],
      excludeReason: 'too slow here',
      profile: 'p',
      tests,
      lite,
      full,
      engines: [
        { engine: 'lite', label: 'lite L1', features: ['iframe'] },
        { engine: 'full', label: 'edge 159', features: ['fetch', 'iframe', 'window-open', 'worker'] },
      ],
    });
    expect(document.summary.agreement).toBe(0);
    expect(document.summary.disagreements).toBe(1);
    // one run, no retries, no stability baseline unless the caller says otherwise (ADR 6 condition 2 reads this)
    expect(document.protocol).toEqual({ runsPerEngine: 1, retries: 0, fullModeStabilityRuns: 1 });
    expect(document.subset).toEqual({ include: ['dom'], exclude: ['/dom/slow-'], excludeReason: 'too slow here' });
    expect(disagreements[0]?.liteMessage).toBe('at http://127.0.0.1:<port>/dom/a.html');
    expect(document.notRun).toEqual({ lite: [{ test: '/dom/b.html', reason: 'engine lacks fetch' }], full: [] });
    expect(document.skipped).toEqual([{ reason: 'needs wpt serve substitution (.sub.)', tests: 1 }]);
    expect(document.tests[0]).toEqual({
      id: '/dom/a.html',
      lite: { harness: 'OK', pass: 0, subtests: 1, ms: 5 },
      full: { harness: 'OK', pass: 1, subtests: 1, ms: 5 },
    });
    const md = wptMarkdown(document);
    expect(md).toContain('`c154e12b61df783fb65da501f1b414c4a35db3bb`');
    expect(md).toContain('| agreement | 0.0% (0 of 1) |');
    expect(md).toContain('Features found missing in lite: `fetch`, `window-open`, `worker`.');
    expect(md).toContain('| lite | engine lacks fetch | 1 |');
    expect(md).not.toContain('\r');
    expect(md).toContain('the checkout holds `resources/`, `dom/nodes/` only');
    expect(md).toContain('tests whose id contains `/dom/slow-` are left out (too slow here).');
  });
});
