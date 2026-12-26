/**
 * The WPT report under `reports/wpt/`: `wpt-report.json` (summary, per-directory agreement, per-test outcomes,
 * skipped and not-run tests with reasons), `disagreements.json` (every disagreeing row with both messages) and a
 * README with the WPT revision, the subset, the numbers and what was not run and why.
 */
import { type AgreementSummary, agreement, type Disagreement, disagreementCauses } from './agreement.js';
import type { Feature, WptTest } from './discover.js';
import type { EngineResults, TestOutcome } from './results.js';

export const WPT_REPOSITORY = 'https://github.com/web-platform-tests/wpt';

/**
 * The directories `devicelab report wpt` runs by default (those present in the checkout): the lite L1 scope of
 * plans/05 ("Acceptance numbers per phase": `dom/`, `html/syntax/`, `webidl/`, idlharness) with the L1-relevant
 * `domparsing/`, `html/dom/` and `encoding/`.
 */
export const WPT_DEFAULT_INCLUDE: readonly string[] = [
  'dom',
  'domparsing',
  'encoding',
  'html/dom',
  'html/syntax',
  'webidl',
];

/** How the run was made, for the ADR 6 condition 2 rules (2 retries, a full-mode stability baseline). */
export interface WptRunProtocol {
  /** Runs per engine over the same tests. */
  runsPerEngine: number;
  /** Retries of a test whose result differs between the engines (ADR 6: 2). */
  retries: number;
  /** Full-mode runs used to find unstable subtests (plans/08: 10 per new test); 1 means no stability baseline. */
  fullModeStabilityRuns: number;
}

export const WPT_RUN_PROTOCOL: WptRunProtocol = { runsPerEngine: 1, retries: 0, fullModeStabilityRuns: 1 };
const ALL_FEATURES: readonly Feature[] = ['fetch', 'iframe', 'window-open', 'worker'];

export interface EngineInfo {
  engine: 'lite' | 'full';
  label: string;
  features: Feature[];
  /** The browser that ran the tests (full mode): name and product version, e.g. `edge` `159.0.4402.78`. */
  browser?: { name: string; version: string };
}

export interface WptReportInput {
  generated: string;
  revision: string | null;
  /** The paths of the sparse checkout, e.g. `['resources', 'dom/nodes', ...]`. */
  checkout: readonly string[];
  include: readonly string[];
  filter?: readonly string[];
  /** Tests left out by id, with the reason (`--exclude`). */
  exclude?: readonly string[];
  excludeReason?: string;
  profile: string;
  tests: readonly WptTest[];
  lite: EngineResults;
  full: EngineResults | null;
  engines: EngineInfo[];
  /** Default `WPT_RUN_PROTOCOL` (one run, no retries, no stability baseline). */
  protocol?: WptRunProtocol;
}

type TestCell =
  { harness: string; pass: number; subtests: number; ms: number } | { notRun: string } | { skipped: string };

export interface WptReportDocument {
  kind: 'devicelab-wpt-report';
  version: 1;
  generated: string;
  wpt: { repository: string; revision: string | null; checkout: string[] };
  subset: { include: string[]; filter?: string[]; exclude?: string[]; excludeReason?: string };
  profile: string;
  engines: EngineInfo[];
  protocol: WptRunProtocol;
  method: string[];
  summary: Omit<AgreementSummary, 'disagreements'> & { disagreements: number };
  causes: ReturnType<typeof disagreementCauses>;
  skipped: { reason: string; tests: number }[];
  notRun: { lite: { test: string; reason: string }[]; full: { test: string; reason: string }[] };
  tests: { id: string; lite: TestCell; full: TestCell | null }[];
}

export const METHOD: readonly string[] = [
  'Tests are found without the WPT manifest (packages/wpt/src/discover.ts): testharness.js tests only; .any.js and .window.js tests in the window scope.',
  'The checkout is served by a static server on 127.0.0.1 (packages/wpt/src/server.ts) with no wpt serve features: no HTTPS, HTTP/2, WPT host names, .sub. substitution or Python handlers. Tests that need one are skipped in both engines.',
  'testharnessreport.js is replaced by devicelab’s, which stores every subtest result from the completion callback; testharness.js keeps its own 10 s / 60 s timeouts and the runner adds 5 s (EXTERNAL-TIMEOUT).',
  'A test that needs a feature an engine lacks (fetch, workers, iframes, window.open; found by a text scan of the test and its scripts) is "not run" in that engine, never a failure, and is left out of the agreement.',
  'Agreement (plans/08, ADR 6): over tests that ran in both engines, the share of subtests whose normalised status (pass, fail, precondition-failed) is the same. A subtest only one engine reported counts as MISSING (fail). A file with no subtests in either engine is one row from its harness status.',
  'One run per engine: no retries and no flake baseline yet (plans/08 asks for 2 retries and 10 full-mode runs per new test).',
];

const normaliseOrigin = (s: string | null) => (s === null ? null : s.replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<port>'));

function cell(o: TestOutcome | undefined): TestCell {
  if (!o) return { notRun: 'no result' };
  if (o.kind === 'skipped') return { skipped: o.reason };
  if (o.kind === 'not-run') return { notRun: o.reason };
  return {
    harness: o.harness,
    pass: o.subtests.filter((s) => s.status === 'PASS').length,
    subtests: o.subtests.length,
    ms: o.ms,
  };
}

const MESSAGE_LIMIT = 300;
const trim = (s: string | null) => {
  const n = normaliseOrigin(s);
  return n !== null && n.length > MESSAGE_LIMIT ? `${n.slice(0, MESSAGE_LIMIT)}…` : n;
};

/** The report document and the disagreement list. */
export function buildWptReport(input: WptReportInput): {
  document: WptReportDocument;
  disagreements: Disagreement[];
} {
  const ids = input.tests.map((t) => t.id);
  const full: EngineResults = input.full ?? { engine: 'full', label: 'not run', outcomes: {} };
  const summary = agreement(ids, input.lite, full);
  const disagreements = summary.disagreements.map((d) => ({
    ...d,
    liteMessage: trim(d.liteMessage),
    fullMessage: trim(d.fullMessage),
  }));
  const skipped = new Map<string, number>();
  for (const t of input.tests) if (t.skip) skipped.set(t.skip, (skipped.get(t.skip) ?? 0) + 1);
  const notRun = (r: EngineResults | null) =>
    r
      ? ids.flatMap((id) => {
          const o = r.outcomes[id];
          return o?.kind === 'not-run' ? [{ test: id, reason: normaliseOrigin(o.reason) ?? '' }] : [];
        })
      : [];
  const { disagreements: _omit, ...rest } = summary;
  const document: WptReportDocument = {
    kind: 'devicelab-wpt-report',
    version: 1,
    generated: input.generated,
    wpt: { repository: WPT_REPOSITORY, revision: input.revision, checkout: [...input.checkout] },
    subset: {
      include: [...input.include],
      ...(input.filter?.length ? { filter: [...input.filter] } : {}),
      ...(input.exclude?.length
        ? { exclude: [...input.exclude], ...(input.excludeReason ? { excludeReason: input.excludeReason } : {}) }
        : {}),
    },
    profile: input.profile,
    engines: input.engines,
    protocol: { ...(input.protocol ?? WPT_RUN_PROTOCOL) },
    method: [...METHOD],
    summary: { ...rest, disagreements: disagreements.length },
    causes: disagreementCauses(disagreements),
    skipped: [...skipped.entries()]
      .map(([reason, tests]) => ({ reason, tests }))
      .sort((a, b) => b.tests - a.tests || (a.reason < b.reason ? -1 : 1)),
    notRun: { lite: notRun(input.lite), full: notRun(input.full) },
    tests: input.tests.map((t) => ({
      id: t.id,
      lite: cell(input.lite.outcomes[t.id]),
      full: input.full ? cell(input.full.outcomes[t.id]) : null,
    })),
  };
  return { document, disagreements };
}

const pct = (x: number | null | undefined) => (x === null || x === undefined ? '-' : `${(100 * x).toFixed(1)}%`);
const esc = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ');
const row = (cells: readonly (string | number)[]) => `| ${cells.map((c) => esc(String(c))).join(' | ')} |`;

function table(head: readonly string[], rows: readonly (readonly (string | number)[])[]): string[] {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}

/** The README of `reports/wpt/`. */
export function wptMarkdown(doc: WptReportDocument): string {
  const s = doc.summary;
  const lite = doc.engines.find((e) => e.engine === 'lite');
  const full = doc.engines.find((e) => e.engine === 'full');
  const out: string[] = [
    '# web-platform-tests: lite mode against full mode',
    '',
    `Generated ${doc.generated} by \`devicelab report wpt\` (packages/wpt). The first WPT runner of PLAN.md M3 ("spec test runners in both engines"), on a small subset: a step towards the plans/05 L1 acceptance number (WPT \`dom/\`, \`html/syntax/\`, \`webidl/\`, idlharness agreement ≥ 95%) and ADR 6 bar condition 2 (≥ 99%). It is not that measurement yet: see "Not measured".`,
    '',
    '## Source',
    '',
    `- WPT: ${doc.wpt.repository} at \`${doc.wpt.revision ?? 'unknown'}\` (the \`epochs/weekly\` commit research/prior-art.md pins).`,
    `- Checkout: blobless, shallow, sparse; only ${doc.wpt.checkout.map((p) => `\`${p}/\``).join(', ')} (and the root files git's cone mode adds), under \`.cache/sources/wpt/\`. No WPT file is in this repository.`,
    `- Tests run: ${doc.subset.include.map((p) => `\`${p}/\``).join(', ')}${doc.subset.filter ? `, filtered to ids containing ${doc.subset.filter.map((f) => `\`${f}\``).join(', ')}` : ''}${doc.subset.exclude ? `; tests whose id contains ${doc.subset.exclude.map((f) => `\`${f}\``).join(', ')} are left out${doc.subset.excludeReason ? ` (${doc.subset.excludeReason})` : ''}` : ''}.`,
    `- Profile: \`${doc.profile}\` in both engines.`,
    `- Lite: ${lite?.label ?? '-'}. Full: ${full?.label ?? 'not run'}.`,
    '',
    '## Summary',
    '',
    ...table(
      ['measure', 'value'],
      [
        ['test files discovered', s.tests.discovered],
        ['skipped by the runner (both engines)', s.tests.skipped],
        ['not run in lite', s.tests.liteNotRun],
        ['not run in full', s.tests.fullNotRun],
        ['compared (ran in both)', s.tests.compared],
        ['compared subtest rows', s.rows.compared],
        ['agreement', `${pct(s.agreement)} (${s.rows.agree} of ${s.rows.compared})`],
        [
          'lite-only pass / full-only pass / other',
          `${s.rows.liteOnlyPass} / ${s.rows.fullOnlyPass} / ${s.rows.otherDiffer}`,
        ],
        ['files agreeing on every subtest', `${s.files.allAgree} of ${s.tests.compared}`],
        ['mean per-file agreement', pct(s.files.meanAgreement)],
        ['harness status agreement (per file)', pct(s.harnessAgreement)],
        [
          'lite pass rate (all its subtests)',
          `${pct(s.passRates.lite.own.rate)} (${s.passRates.lite.own.passed} of ${s.passRates.lite.own.total})`,
        ],
        [
          'full pass rate (all its subtests)',
          `${pct(s.passRates.full.own.rate)} (${s.passRates.full.own.passed} of ${s.passRates.full.own.total})`,
        ],
        ['lite pass rate (compared rows)', pct(s.passRates.lite.compared.rate)],
        ['full pass rate (compared rows)', pct(s.passRates.full.compared.rate)],
      ],
    ),
    '',
    '## Per directory',
    '',
    ...table(
      ['directory', 'rows', 'agree', 'agreement', 'lite pass', 'full pass', 'lite-only pass', 'full-only pass'],
      s.directories.map((d) => [
        d.directory,
        d.compared,
        d.agree,
        pct(d.agreement),
        d.litePass,
        d.fullPass,
        d.liteOnlyPass,
        d.fullOnlyPass,
      ]),
    ),
    '',
    '## Largest disagreement causes',
    '',
    'Grouped by the failing engine’s status and first message line (numbers and quoted strings folded), over every disagreeing row. `disagreements.json` keeps up to 20 rows per test file.',
    '',
    ...table(
      ['fails in', 'cause', 'rows', 'files', 'example'],
      doc.causes.slice(0, 15).map((c) => [c.engine, c.cause, c.count, c.tests, c.example]),
    ),
    '',
    '## Not run, and why',
    '',
    `Features found missing in lite: ${
      ALL_FEATURES.filter((f) => lite && !lite.features.includes(f))
        .map((f) => `\`${f}\``)
        .join(', ') || 'none'
    }. Tests that need one are "not run" in lite (not failures) and are left out of the agreement.`,
    '',
    ...table(
      ['engine', 'reason', 'tests'],
      [
        ...countReasons(doc.notRun.lite).map(([r, n]) => ['lite', r, n] as const),
        ...countReasons(doc.notRun.full).map(([r, n]) => ['full', r, n] as const),
      ],
    ),
    '',
    'Skipped by the runner in both engines (the parts of wpt serve and wptrunner this runner does not have):',
    '',
    ...table(
      ['reason', 'tests'],
      doc.skipped.map((x) => [x.reason, x.tests]),
    ),
    '',
    '## Not measured',
    '',
    ...doc.method.map((m) => `- ${m}`),
    `- The subset is small: the checkout holds ${doc.wpt.checkout.map((p) => `\`${p}/\``).join(', ')} only. Tests that load a file outside it are skipped (listed above); the CSS, canvas, fetch and other directories of the ADR 6 scope are not checked out.`,
    '- Lite failures here are lite phase L1 (jsdom) behaviour; the report does not judge whether a full-mode result is right, only whether the engines agree.',
    '',
    '## Files',
    '',
    '- `wpt-report.json`: this summary, per-test outcomes per engine, the skipped and not-run lists.',
    '- `disagreements.json`: the disagreement count per test file and up to 20 disagreeing rows per file, with both engines’ statuses and messages (cut at 300 characters).',
    '',
    'Regenerate (downloads nothing; needs the checkout under `.cache/sources/wpt/`, see packages/wpt/README.md):',
    '',
    '```sh',
    'pnpm turbo run build --filter=@devicelab/cli',
    'node packages/cli/dist/bin.js report wpt --executable-path "<path to msedge.exe>"',
    '```',
    '',
  ];
  return out.join('\n');
}

function countReasons(list: readonly { reason: string }[]): [string, number][] {
  const m = new Map<string, number>();
  for (const x of list) m.set(x.reason, (m.get(x.reason) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}
