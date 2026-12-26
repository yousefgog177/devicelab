/**
 * Lite-against-full agreement (plans/08 "web-platform-tests", comparison 2; ADR 6 bar condition 2): the share of
 * subtests whose normalised status is the same in both engines.
 *
 * - **Compared tests:** test files that ran in both engines. A file skipped by the runner, or not run by either engine
 *   (a missing feature, a page that could not load), is not compared; it is counted and listed instead.
 * - **Rows:** each subtest name in the union of both engines' subtests of a compared file. A subtest one engine did not
 *   report (for example after a harness error) has the status `MISSING`. A compared file with no subtest in either
 *   engine gives one row for the file, from the harness status (`OK` passes).
 * - **Normalised status:** `pass` for PASS, `precondition-failed` for PRECONDITION_FAILED (the feature is optional
 *   and absent), `fail` for everything else (FAIL, TIMEOUT, NOTRUN, MISSING). A row agrees when both engines'
 *   normalised statuses are equal: the same subtests pass and fail in both.
 * - **Per file:** files that agree on every row, and the mean per-file agreement, so one large file cannot hide
 *   the rest.
 * - **Pass rates:** per engine, PASS over every subtest that engine reported in the files it ran, and PASS over the
 *   compared rows.
 * - Single run, no retries and no flake filter yet (plans/08 asks for 2 retries and a 10-run full-mode stability
 *   baseline); the report says so.
 */
import type { EngineResults, HarnessStatus, SubtestStatus, TestOutcome } from './results.js';

export type NormalisedStatus = 'pass' | 'fail' | 'precondition-failed';
export type RowStatus = SubtestStatus | 'MISSING' | `HARNESS:${HarnessStatus}`;

export function normalise(status: RowStatus): NormalisedStatus {
  if (status === 'PASS' || status === 'HARNESS:OK') return 'pass';
  if (status === 'PRECONDITION_FAILED' || status === 'HARNESS:PRECONDITION_FAILED') return 'precondition-failed';
  return 'fail';
}

export interface Disagreement {
  test: string;
  /** The subtest name; null for a file-level row (no subtests in either engine). */
  subtest: string | null;
  lite: RowStatus;
  full: RowStatus;
  liteMessage: string | null;
  fullMessage: string | null;
}

export interface Rates {
  passed: number;
  total: number;
  /** passed / total; null when total is 0. */
  rate: number | null;
}

export interface DirectorySummary {
  directory: string;
  compared: number;
  agree: number;
  agreement: number | null;
  litePass: number;
  fullPass: number;
  liteOnlyPass: number;
  fullOnlyPass: number;
}

export interface AgreementSummary {
  tests: {
    discovered: number;
    skipped: number;
    /** Ran in both engines. */
    compared: number;
    liteNotRun: number;
    fullNotRun: number;
  };
  rows: { compared: number; agree: number; liteOnlyPass: number; fullOnlyPass: number; otherDiffer: number };
  /** agree / compared rows; null when nothing was compared. */
  agreement: number | null;
  /** Share of compared files whose harness status is the same in both engines. */
  harnessAgreement: number | null;
  /**
   * Per compared file: how many agree on every row, and the mean of the files' own agreement. Large files (one file
   * can hold over a thousand subtests) dominate the row agreement; these two numbers weigh every file the same.
   */
  files: { allAgree: number; meanAgreement: number | null };
  passRates: {
    lite: { own: Rates; compared: Rates };
    full: { own: Rates; compared: Rates };
  };
  directories: DirectorySummary[];
  disagreements: Disagreement[];
}

const rate = (passed: number, total: number): Rates => ({ passed, total, rate: total ? passed / total : null });

/** The directory a test is grouped under: its first two path segments (`dom/nodes`, `webidl/ecmascript-binding`). */
export function testDirectory(id: string): string {
  const parts = id.replace(/^\//, '').split(/[?#]/)[0]?.split('/') ?? [];
  return parts.length <= 2 ? (parts[0] ?? '') : parts.slice(0, 2).join('/');
}

type Ran = Extract<TestOutcome, { kind: 'ran' }>;

/** The compared rows of one file: subtest name (or null) with each engine's status and message. */
export function fileRows(
  lite: Ran,
  full: Ran,
): {
  subtest: string | null;
  lite: RowStatus;
  full: RowStatus;
  liteMessage: string | null;
  fullMessage: string | null;
}[] {
  if (lite.subtests.length === 0 && full.subtests.length === 0) {
    return [
      {
        subtest: null,
        lite: `HARNESS:${lite.harness}`,
        full: `HARNESS:${full.harness}`,
        liteMessage: lite.harnessMessage,
        fullMessage: full.harnessMessage,
      },
    ];
  }
  // Duplicate names (allowed by testharness.js, rare) are paired in order.
  const key = (name: string, n: number) => `${n}\u0000${name}`;
  const index = (subtests: Ran['subtests']) => {
    const m = new Map<string, Ran['subtests'][number]>();
    const seen = new Map<string, number>();
    for (const s of subtests) {
      const n = seen.get(s.name) ?? 0;
      seen.set(s.name, n + 1);
      m.set(key(s.name, n), s);
    }
    return m;
  };
  const l = index(lite.subtests);
  const f = index(full.subtests);
  const keys = [...new Set([...f.keys(), ...l.keys()])];
  return keys.map((k) => {
    const a = l.get(k);
    const b = f.get(k);
    return {
      subtest: k.slice(k.indexOf('\u0000') + 1),
      lite: a?.status ?? 'MISSING',
      full: b?.status ?? 'MISSING',
      liteMessage: a ? a.message : lite.harnessMessage,
      fullMessage: b ? b.message : full.harnessMessage,
    };
  });
}

/** Agreement, pass rates and disagreements of a lite run against a full run over the same discovered tests. */
export function agreement(testIds: readonly string[], lite: EngineResults, full: EngineResults): AgreementSummary {
  const tests = { discovered: testIds.length, skipped: 0, compared: 0, liteNotRun: 0, fullNotRun: 0 };
  const rows = { compared: 0, agree: 0, liteOnlyPass: 0, fullOnlyPass: 0, otherDiffer: 0 };
  let harnessSame = 0;
  let filesAllAgree = 0;
  let fileShares = 0;
  const own = { lite: { passed: 0, total: 0 }, full: { passed: 0, total: 0 } };
  const cmp = { lite: 0, full: 0 };
  const dirs = new Map<string, DirectorySummary>();
  const disagreements: Disagreement[] = [];
  for (const id of testIds) {
    const a = lite.outcomes[id];
    const b = full.outcomes[id];
    if (a?.kind === 'skipped' || b?.kind === 'skipped') {
      tests.skipped++;
      continue;
    }
    for (const [engine, o] of [
      ['lite', a],
      ['full', b],
    ] as const) {
      if (o?.kind === 'ran') {
        own[engine].total += o.subtests.length;
        own[engine].passed += o.subtests.filter((s) => s.status === 'PASS').length;
      }
    }
    if (a?.kind !== 'ran') tests.liteNotRun++;
    if (b?.kind !== 'ran') tests.fullNotRun++;
    if (a?.kind !== 'ran' || b?.kind !== 'ran') continue;
    tests.compared++;
    if (a.harness === b.harness) harnessSame++;
    const dirName = testDirectory(id);
    let dir = dirs.get(dirName);
    if (!dir) {
      dir = {
        directory: dirName,
        compared: 0,
        agree: 0,
        agreement: null,
        litePass: 0,
        fullPass: 0,
        liteOnlyPass: 0,
        fullOnlyPass: 0,
      };
      dirs.set(dirName, dir);
    }
    const fr = fileRows(a, b);
    let fileAgree = 0;
    for (const r of fr) {
      const nl = normalise(r.lite);
      const nf = normalise(r.full);
      rows.compared++;
      dir.compared++;
      if (nl === 'pass') {
        cmp.lite++;
        dir.litePass++;
      }
      if (nf === 'pass') {
        cmp.full++;
        dir.fullPass++;
      }
      if (nl === nf) {
        rows.agree++;
        dir.agree++;
        fileAgree++;
        continue;
      }
      if (nl === 'pass') {
        rows.liteOnlyPass++;
        dir.liteOnlyPass++;
      } else if (nf === 'pass') {
        rows.fullOnlyPass++;
        dir.fullOnlyPass++;
      } else rows.otherDiffer++;
      disagreements.push({ test: id, ...r });
    }
    if (fileAgree === fr.length) filesAllAgree++;
    fileShares += fileAgree / fr.length;
  }
  const directories = [...dirs.values()]
    .map((d) => ({ ...d, agreement: d.compared ? d.agree / d.compared : null }))
    .sort((x, y) => (x.directory < y.directory ? -1 : 1));
  return {
    tests,
    rows,
    agreement: rows.compared ? rows.agree / rows.compared : null,
    harnessAgreement: tests.compared ? harnessSame / tests.compared : null,
    files: { allAgree: filesAllAgree, meanAgreement: tests.compared ? fileShares / tests.compared : null },
    passRates: {
      lite: { own: rate(own.lite.passed, own.lite.total), compared: rate(cmp.lite, rows.compared) },
      full: { own: rate(own.full.passed, own.full.total), compared: rate(cmp.full, rows.compared) },
    },
    directories,
    disagreements,
  };
}

/**
 * Groups disagreements by a cause key taken from the failing engine's message: the first line, with numbers, quoted
 * strings and URLs replaced, so "x is not a function" variants fall together. Largest groups first.
 */
export function disagreementCauses(
  disagreements: readonly Disagreement[],
  limit = 25,
): { cause: string; engine: 'lite' | 'full' | 'both'; count: number; tests: number; example: string }[] {
  const groups = new Map<
    string,
    { engine: 'lite' | 'full' | 'both'; count: number; tests: Map<string, { rows: number; first: string }> }
  >();
  for (const d of disagreements) {
    const liteFails = normalise(d.lite) !== 'pass';
    const fullFails = normalise(d.full) !== 'pass';
    const engine = liteFails && fullFails ? 'both' : liteFails ? 'lite' : 'full';
    const status = engine === 'full' ? d.full : d.lite;
    const message = (engine === 'full' ? d.fullMessage : d.liteMessage) ?? '';
    const key = `${status}: ${causeKey(message)}`;
    const g = groups.get(key) ?? { engine, count: 0, tests: new Map() };
    g.count++;
    const t = g.tests.get(d.test) ?? { rows: 0, first: d.subtest ?? '(file)' };
    t.rows++;
    g.tests.set(d.test, t);
    groups.set(key, g);
  }
  // The example is the first row of the file with the most rows in the group.
  const example = (tests: Map<string, { rows: number; first: string }>) => {
    let best: [string, { rows: number; first: string }] | undefined;
    for (const e of tests) if (!best || e[1].rows > best[1].rows) best = e;
    return best ? `${best[0]} | ${best[1].first}` : '';
  };
  return [...groups.entries()]
    .map(([cause, g]) => ({ cause, engine: g.engine, count: g.count, tests: g.tests.size, example: example(g.tests) }))
    .sort((a, b) => b.count - a.count || (a.cause < b.cause ? -1 : 1))
    .slice(0, limit);
}

export function causeKey(message: string): string {
  const first = message.split('\n')[0] ?? '';
  return (
    first
      .replace(/https?:\/\/[^\s"')]+/g, '<url>')
      .replace(/"(?:[^"\\]|\\.)*"/g, '"…"')
      .replace(/'(?:[^'\\]|\\.)*'/g, "'…'")
      .replace(/\b\d+(?:\.\d+)?\b/g, 'N')
      .slice(0, 160) || '(no message)'
  );
}
