/**
 * Result collection: testharness.js statuses, the raw results the report script stores (report-script.ts), and the
 * per-engine outcome of one test file.
 */
import type { WptTest } from './discover.js';

/** testharness.js subtest statuses (`Test.statuses`). */
export const SUBTEST_STATUS = ['PASS', 'FAIL', 'TIMEOUT', 'NOTRUN', 'PRECONDITION_FAILED'] as const;
export type SubtestStatus = (typeof SUBTEST_STATUS)[number];

/** testharness.js harness statuses (`TestsStatus.statuses`). */
export const HARNESS_STATUS = ['OK', 'ERROR', 'TIMEOUT', 'PRECONDITION_FAILED'] as const;
/** `EXTERNAL-TIMEOUT`: the runner's own timeout fired before testharness.js completed (wptrunner's name). */
export type HarnessStatus = (typeof HARNESS_STATUS)[number] | 'EXTERNAL-TIMEOUT';

export interface SubtestResult {
  name: string;
  status: SubtestStatus;
  message: string | null;
}

/** The outcome of one test file in one engine. */
export type TestOutcome =
  | { kind: 'ran'; harness: HarnessStatus; harnessMessage: string | null; subtests: SubtestResult[]; ms: number }
  /** The engine could not run the test (a missing feature, or the page could not load): not a failure. */
  | { kind: 'not-run'; reason: string }
  /** The runner does not run this test in any engine (discovery's skip reason). */
  | { kind: 'skipped'; reason: string };

/** What the report script stores (report-script.ts), as JSON. */
interface RawResults {
  href: string;
  harness: { status: number; message: string | null };
  tests: { name: string; status: number; message: string | null }[];
}

/**
 * Parses the report script's JSON into an outcome. Throws on anything else, so a page that wrote its own
 * `__devicelabWpt` cannot pass for a result.
 */
export function parseRawResults(json: string, ms: number): Extract<TestOutcome, { kind: 'ran' }> {
  const raw = JSON.parse(json) as RawResults;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tests) || typeof raw.harness?.status !== 'number')
    throw new Error('not a devicelab testharness result');
  const harness = HARNESS_STATUS[raw.harness.status];
  if (harness === undefined) throw new Error(`unknown harness status ${raw.harness.status}`);
  const subtests = raw.tests.map((t) => {
    const status = SUBTEST_STATUS[t.status];
    if (status === undefined) throw new Error(`unknown subtest status ${t.status}`);
    return { name: String(t.name), status, message: t.message === null ? null : String(t.message) };
  });
  return { kind: 'ran', harness, harnessMessage: raw.harness.message, subtests, ms };
}

/** An outcome for a test whose harness did not complete in time. */
export function externalTimeout(ms: number): Extract<TestOutcome, { kind: 'ran' }> {
  return { kind: 'ran', harness: 'EXTERNAL-TIMEOUT', harnessMessage: null, subtests: [], ms };
}

/** One engine's results: the outcome of every discovered test, by test id. */
export interface EngineResults {
  engine: 'lite' | 'full';
  /** Browser or runtime name and version, e.g. `edge 159.0.4402.78` or `lite L1 (jsdom 31.3.0, node 24.x)`. */
  label: string;
  outcomes: Record<string, TestOutcome>;
}

/** The outcome for a test that the engine cannot run because it lacks features the test needs; null if it has them. */
export function missingFeatures(test: WptTest, features: ReadonlySet<string>): TestOutcome | null {
  const missing = test.needs.filter((f) => !features.has(f));
  return missing.length ? { kind: 'not-run', reason: `engine lacks ${missing.join(', ')}` } : null;
}
