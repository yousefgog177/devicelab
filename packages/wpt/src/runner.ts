/**
 * The WPT run: discover the tests of the included paths, serve the checkout on loopback, run every runnable test in
 * each engine driver in turn, and collect the per-engine results (results.ts) for the agreement (agreement.ts).
 */
import { type DiscoverOptions, discoverTests, type WptTest } from './discover.js';
import type { EngineDriver } from './engines.js';
import { type EngineResults, missingFeatures, type TestOutcome } from './results.js';
import { startWptServer } from './server.js';

/**
 * The runner's timeout for a test: testharness.js's own (10 s, or 60 s for `long`) plus a 5 s margin, both times
 * `multiplier` (wptrunner's `--timeout-multiplier`).
 */
export function testTimeoutMs(test: Pick<WptTest, 'timeout'>, multiplier = 1): number {
  return Math.round(((test.timeout === 'long' ? 60_000 : 10_000) + 5_000) * multiplier);
}

export interface RunOptions extends DiscoverOptions {
  /** The WPT checkout root. */
  root: string;
  /** Only tests whose id contains one of these strings (default: all). */
  filter?: readonly string[];
  /** Leaves out tests whose id contains one of these strings (after `filter`). */
  exclude?: readonly string[];
  /** Scales the runner's timeouts (default 1; see `testTimeoutMs`). */
  timeoutMultiplier?: number;
  /** Called after each test, for progress output. */
  onTest?: (engine: string, test: WptTest, outcome: TestOutcome, index: number, total: number) => void;
}

/** Runs the discovered tests in one engine against a server already started at `origin`. */
export async function runEngine(
  driver: EngineDriver,
  tests: readonly WptTest[],
  origin: string,
  options: Pick<RunOptions, 'onTest' | 'timeoutMultiplier'> = {},
): Promise<EngineResults> {
  const outcomes: Record<string, TestOutcome> = {};
  let i = 0;
  for (const test of tests) {
    i++;
    let outcome: TestOutcome;
    if (test.skip) outcome = { kind: 'skipped', reason: test.skip };
    else
      outcome =
        missingFeatures(test, driver.features) ??
        (await driver.run(origin + test.id, testTimeoutMs(test, options.timeoutMultiplier)));
    outcomes[test.id] = outcome;
    options.onTest?.(driver.engine, test, outcome, i, tests.length);
  }
  return { engine: driver.engine, label: driver.label, outcomes };
}

/** Discovers the tests, applies `filter`, then `exclude`. */
export function selectTests(options: RunOptions): WptTest[] {
  const all = discoverTests(options.root, options);
  const f = options.filter;
  const x = options.exclude;
  const kept = f?.length ? all.filter((t) => f.some((s) => t.id.includes(s))) : all;
  return x?.length ? kept.filter((t) => !x.some((s) => t.id.includes(s))) : kept;
}

/**
 * Runs the tests in each driver, one engine after the other, on one server. The drivers are opened by the caller
 * (`openDriver`, called just before that engine runs) and always closed here.
 */
export async function runWpt(
  options: RunOptions,
  openDrivers: readonly (() => Promise<EngineDriver>)[],
): Promise<{ tests: WptTest[]; results: EngineResults[] }> {
  const tests = selectTests(options);
  const server = await startWptServer(options.root);
  const results: EngineResults[] = [];
  try {
    for (const open of openDrivers) {
      const driver = await open();
      try {
        results.push(await runEngine(driver, tests, server.origin, options));
      } finally {
        await driver.close();
      }
    }
  } finally {
    await server.close();
  }
  return { tests, results };
}
