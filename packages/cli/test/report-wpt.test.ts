/**
 * `devicelab report wpt`, lite mode only, on @devicelab/wpt's fixture tree (a fake testharness.js and test files
 * written for the tests, not from WPT). Full mode on Edge is covered by @devicelab/wpt's opt-in test.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { WptReportDocument } from '@devicelab/wpt';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { repoRoot, run, tempDir } from './helpers.js';

const FIXTURE = path.join(repoRoot, 'packages', 'wpt', 'test', 'fixtures', 'wpt');

let dir = '';
let cleanup: () => Promise<void> = async () => {};
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(async () => cleanup());

describe('devicelab report wpt', () => {
  it('runs the tests in lite mode and writes the report, the disagreements and the README', async () => {
    const r = await run([
      'report',
      'wpt',
      '--wpt-dir',
      FIXTURE,
      '--include',
      'suite',
      '--lite-only',
      '--timeout-multiplier',
      '0.1',
      '--out',
      dir,
      '--json',
      '-q',
    ]);
    expect(r.code, r.stderr).toBe(0);
    const summary = r.json() as { tests: { discovered: number; skipped: number; liteNotRun: number }; agreement: null };
    expect(summary.tests).toMatchObject({ discovered: 10, skipped: 4 });
    expect(summary.agreement).toBeNull();
    expect((await readdir(path.join(dir, 'wpt'))).sort()).toEqual([
      'README.md',
      'disagreements.json',
      'wpt-report.json',
    ]);
    const doc = JSON.parse(await readFile(path.join(dir, 'wpt', 'wpt-report.json'), 'utf8')) as WptReportDocument;
    expect(doc.kind).toBe('devicelab-wpt-report');
    expect(doc.engines.map((e) => e.engine)).toEqual(['lite']);
    expect(doc.tests.find((t) => t.id === '/suite/pass-fail.html')?.lite).toMatchObject({
      harness: 'OK',
      pass: 1,
      subtests: 2,
    });
    // lite's scoped fetch() covers same-origin test resources, so nothing in the fixture is left unrun.
    expect(doc.notRun.lite).toEqual([]);
    expect(doc.tests.find((t) => t.id === '/suite/uses-fetch.window.html?a')?.lite).toMatchObject({ harness: 'OK' });
    const text = await readFile(path.join(dir, 'wpt', 'README.md'), 'utf8');
    expect(text).toContain('# web-platform-tests: lite mode against full mode');
    expect(text).not.toContain(repoRoot);
  }, 60_000);

  it('refuses a directory without a WPT checkout', async () => {
    const r = await run(['report', 'wpt', '--wpt-dir', dir, '--lite-only', '--out', dir]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/no WPT checkout/);
  });
});
