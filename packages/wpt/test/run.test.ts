/**
 * Runs the fixture tree (test/fixtures/wpt: a tiny fake testharness.js and test files written for these tests) in a
 * real lite session, and, opt-in, in full mode on the installed Microsoft Edge:
 *
 *   DEVICELAB_E2E=1 pnpm --filter @devicelab/wpt exec vitest run test/run.test.ts
 *
 * The Edge suite also runs a slice of the real WPT checkout in both engines when `.cache/sources/wpt` exists (see the
 * package README). `DEVICELAB_E2E_EDGE` overrides the Edge path. Every full-mode launch uses a fresh temporary
 * user-data-dir; the test checks it is removed after close.
 */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agreement,
  type EngineDriver,
  openFullDriver,
  openLiteDriver,
  runEngine,
  runWpt,
  selectTests,
  startWptServer,
  type TestOutcome,
  type WptServer,
} from '../src/index.js';
import { checkoutRoot, fixtureRoot, PROFILE, repoRoot } from './helpers.js';

const E2E = process.env.DEVICELAB_E2E === '1';
const EDGE = process.env.DEVICELAB_E2E_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const summary = (o: TestOutcome | undefined) =>
  o?.kind === 'ran' ? { harness: o.harness, subtests: o.subtests.map((s) => [s.name, s.status]) } : o;

describe('lite session on the fixture tree', () => {
  let server: WptServer;
  let lite: EngineDriver;
  beforeAll(async () => {
    server = await startWptServer(fixtureRoot);
    lite = await openLiteDriver({ profile: PROFILE, cwd: repoRoot });
  }, 60_000);
  afterAll(async () => {
    await lite?.close();
    await server?.close();
  });

  it('probes the features lite has', () => {
    expect(lite.engine).toBe('lite');
    expect(lite.label).toMatch(/^lite L1 \(jsdom /);
    expect(lite.features.has('iframe')).toBe(true);
    expect(lite.features.has('fetch')).toBe(true);
  });

  it('collects every subtest from the completion callback', async () => {
    const tests = selectTests({ root: fixtureRoot, include: ['suite'] });
    const r = await runEngine(lite, tests, server.origin, { timeoutMultiplier: 0.1 });
    expect(summary(r.outcomes['/suite/pass-fail.html'])).toEqual({
      harness: 'OK',
      subtests: [
        ['helper value', 'PASS'],
        ['title mismatch', 'FAIL'],
      ],
    });
    expect(summary(r.outcomes['/suite/timers.any.html'])).toEqual({
      harness: 'OK',
      subtests: [
        ['GLOBAL in the window scope', 'PASS'],
        ['setTimeout fires', 'PASS'],
      ],
    });
    expect(summary(r.outcomes['/suite/doc.xhtml'])).toEqual({
      harness: 'OK',
      subtests: [['XHTML content type', 'PASS']],
    });
    const failed = r.outcomes['/suite/pass-fail.html'];
    expect(failed?.kind === 'ran' && failed.subtests[1]?.message).toMatch(/^assert_equals: expected something else/);
    // lite's fetch() covers same-origin test resources
    expect(summary(r.outcomes['/suite/uses-fetch.window.html?a'])).toEqual({
      harness: 'OK',
      subtests: [['fetch a support file ?a', 'PASS']],
    });
    expect(r.outcomes['/suite/needs-sub.sub.html']?.kind).toBe('skipped');
  }, 120_000);

  it('records EXTERNAL-TIMEOUT when the harness never completes, and not-run for a missing page', async () => {
    const t = await lite.run(`${server.origin}/suite/never-completes.html`, 600);
    expect(t).toMatchObject({ kind: 'ran', harness: 'EXTERNAL-TIMEOUT', subtests: [] });
    expect(await lite.run(`${server.origin}/suite/missing.html`, 600)).toEqual({ kind: 'not-run', reason: 'HTTP 404' });
    // the next test still reads its own results, not the previous document's
    const again = await lite.run(`${server.origin}/suite/pass-fail.html`, 5_000);
    expect(again.kind === 'ran' && again.subtests.length).toBe(2);
  }, 30_000);

  it('keeps running when a page rejection escapes to the process, and notes it on the test', async () => {
    const t = await lite.run(`${server.origin}/escape/unhandled-rejection.html`, 5_000);
    expect(summary(t)).toEqual({ harness: 'OK', subtests: [['runs after the rejection', 'PASS']] });
    // the rejection is reported to the process asynchronously; give it a turn before the next test reads it
    await new Promise((r) => setTimeout(r, 50));
    const next = await lite.run(`${server.origin}/escape/unhandled-rejection.html`, 5_000);
    const notes = [t, next].map((o) => (o.kind === 'ran' ? o.harnessMessage : null));
    expect(notes.some((m) => m?.includes('lite: 1 error escaped the page (fixture rejection)'))).toBe(true);
  }, 30_000);
});

describe.skipIf(!E2E || !existsSync(EDGE))('full mode on the installed Microsoft Edge (DEVICELAB_E2E=1)', () => {
  const tempDirs = async () => (await readdir(os.tmpdir())).filter((f) => f.startsWith('devicelab-wpt-'));

  it('runs the fixture tree in both engines and compares them', async () => {
    const before = new Set(await tempDirs());
    const { tests, results } = await runWpt({ root: fixtureRoot, include: ['suite'], timeoutMultiplier: 0.2 }, [
      () => openLiteDriver({ profile: PROFILE, cwd: repoRoot }),
      () => openFullDriver({ profile: PROFILE, cwd: repoRoot, executablePath: EDGE }),
    ]);
    const [lite, full] = results;
    if (!lite || !full) throw new Error('two engines expected');
    expect(full.label).toMatch(/^edge /);
    expect(summary(full.outcomes['/suite/pass-fail.html'])).toEqual(summary(lite.outcomes['/suite/pass-fail.html']));
    // Edge has fetch(): the variants run and pass there
    for (const v of ['a', 'b']) {
      expect(summary(full.outcomes[`/suite/uses-fetch.window.html?${v}`])).toEqual({
        harness: 'OK',
        subtests: [[`fetch a support file ?${v}`, 'PASS']],
      });
    }
    expect(full.outcomes['/suite/never-completes.html']).toMatchObject({ harness: 'EXTERNAL-TIMEOUT' });
    const a = agreement(
      tests.map((t) => t.id),
      lite,
      full,
    );
    expect(a.tests.liteNotRun).toBe(2);
    expect(a.agreement).toBe(1);
    expect((await tempDirs()).filter((d) => !before.has(d))).toEqual([]);
  }, 180_000);

  it.skipIf(!existsSync(`${checkoutRoot}/resources/testharness.js`))(
    'runs a slice of the WPT checkout in both engines',
    async () => {
      const { tests, results } = await runWpt(
        { root: checkoutRoot, include: ['dom', 'webidl'], filter: ['/dom/nodes/Node-', '/webidl/ecmascript-binding/'] },
        [
          () => openLiteDriver({ profile: PROFILE, cwd: repoRoot }),
          () => openFullDriver({ profile: PROFILE, cwd: repoRoot, executablePath: EDGE }),
        ],
      );
      const [lite, full] = results;
      if (!lite || !full) throw new Error('two engines expected');
      const a = agreement(
        tests.map((t) => t.id),
        lite,
        full,
      );
      expect(a.tests.compared).toBeGreaterThan(20);
      expect(a.rows.compared).toBeGreaterThan(500);
      expect(a.passRates.full.own.rate).toBeGreaterThan(0.9);
      expect(a.agreement).toBeGreaterThan(0.5);
    },
    600_000,
  );
});
