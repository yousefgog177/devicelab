/**
 * The dashboard generator on a small reports tree written by the tests: parity reports and a capability matrix from
 * the real generators (on made-up applied reports), two accuracy reports and a WPT report written by hand in the
 * shape the generators produce.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccuracyProfileReport,
  appendHistory,
  capabilityMatrix,
  DASHBOARD_PUBLISHABLE_NOTE,
  type DashboardWptInput,
  dashboardPages,
  engineParityReport,
  generateDashboard,
  type HistoryEntry,
  historyEntry,
  historyJson,
  type MatrixReportEntry,
  type MatrixReportInput,
  matrixIndex,
  type ParityReportInput,
  parseHistory,
  profileMatrixDocument,
  readDashboardInput,
  sparkline,
} from '../src/index.js';

// ---------------------------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------------------------

const entry = (requested: unknown, observed?: unknown, extra: Record<string, unknown> = {}) => ({
  requested,
  ...(observed === undefined ? {} : { observed, verifiedBy: ['probe'] }),
  status: 'exact',
  basis: 'measured',
  ...extra,
});
const applied = (id: string, kind: 'full' | 'lite', entries: ParityReportInput['entries']): ParityReportInput => ({
  phase: 'session',
  profile: { id, hash: `h-${id}` },
  engine: { kind, browser: { name: 'edge', version: '159', ...(kind === 'full' ? { build: 'stock' } : {}) } },
  entries,
});

const WPT: DashboardWptInput = {
  generated: '2026-12-20',
  wpt: { revision: 'c154e12b', checkout: ['dom', 'webidl'] },
  subset: { include: ['dom', 'webidl'], exclude: ['slow-test'], excludeReason: 'too slow in lite' },
  profile: 'p-one',
  engines: [
    { engine: 'lite', label: 'lite L1 presenting edge 159' },
    { engine: 'full', label: 'edge (Edg/159) presenting edge 159', browser: { name: 'edge', version: '159' } },
  ],
  protocol: { runsPerEngine: 1, retries: 0, fullModeStabilityRuns: 1 },
  summary: {
    tests: { discovered: 12, skipped: 2, compared: 10, liteNotRun: 0, fullNotRun: 0 },
    rows: { compared: 200, agree: 180 },
    agreement: 0.9,
    directories: [
      { directory: 'dom', compared: 50, agree: 40 },
      { directory: 'dom/nodes', compared: 100, agree: 95 },
      { directory: 'webidl', compared: 50, agree: 45 },
    ],
  },
};

const PARITY_ONE = engineParityReport(
  applied('p-one', 'lite', {
    locale: entry('en-US', 'en-US'),
    timezone: entry('UTC', 'UTC'),
    'cpu.hardwareConcurrency': entry(8, 8),
    'area.css': entry('lite', undefined, { basis: 'authored' }),
  }),
  applied('p-one', 'full', {
    locale: entry('en-US', 'en-US'),
    timezone: entry('UTC', 'UTC'),
    'cpu.hardwareConcurrency': entry(8, 6),
  }),
  { bootstrap: { resamples: 50 }, wpt: WPT },
);
const PARITY_TWO = engineParityReport(
  applied('p-two', 'lite', { locale: entry('de-DE', 'de-DE') }),
  applied('p-two', 'full', { locale: entry('de-DE', 'de-DE'), 'os.version': entry('11') }),
  { bootstrap: { resamples: 50 } },
);

const me = (status: string, extra: Partial<MatrixReportEntry> = {}): MatrixReportEntry => ({
  status,
  expected: status,
  mechanism: 'native-hook',
  basis: 'authored',
  ...extra,
});
const matrixReport = (
  id: string,
  kind: 'full' | 'lite',
  phase: 'planned' | 'session',
  entries: Record<string, MatrixReportEntry>,
): MatrixReportInput => ({
  phase,
  profile: { id, hash: `h-${id}` },
  engine: { kind, browser: { name: 'edge', version: '159.0.1', ...(kind === 'full' ? { build: 'stock' } : {}) } },
  entries,
});
const MATRIX = capabilityMatrix(
  [
    matrixReport('p-one', 'full', 'planned', {
      locale: me('approximate', { expected: 'exact', reason: { code: 'no-evidence' } }),
      'display.colorDepth': me('unsupported', { reason: { code: 'no-mechanism' }, mechanism: 'none' }),
    }),
    matrixReport('p-one', 'lite', 'session', {
      locale: me('exact'),
      'display.colorDepth': me('approximate', { reason: { code: 'mechanism-limited' } }),
      'area.css': me('unsupported', { reason: { code: 'no-mechanism' } }),
    }),
    matrixReport('p-two', 'lite', 'session', { locale: me('exact') }),
  ],
  { generated: '2026-12-21' },
);

const accuracyScored: AccuracyProfileReport = {
  kind: 'devicelab-accuracy-report',
  schemaVersion: '1',
  weightsVersion: 'plans/08@draft',
  profile: {
    id: 'p-one',
    browser: 'edge',
    gpu: { ref: 'gpu/x', record: 'rec-x', recordClass: 'measured', name: 'GPU X' },
  },
  status: 'scored',
  evaluations: [
    {
      id: 'profile-vs-device',
      description: "the profile's browser on the card",
      captures: [{ captureId: 'cap-1', set: 'reference', browser: 'edge', browserVersion: '159', kit: '0.2.2' }],
      score: null,
      partialScore: 95.5,
      publishable: false,
      status: 'incomplete',
      incompleteAreas: ['layout'],
      areas: [
        {
          area: 'apis',
          weight: 0.2,
          measured: true,
          checks: 20,
          passed: 19,
          score: 0.95,
          interval: { lower: 0.76, upper: 0.99 },
          gpuFieldCoverage: 1,
          basis: 'GPU layers A, C and E',
        },
        {
          area: 'layout',
          weight: 0.2,
          measured: false,
          checks: 0,
          passed: 0,
          score: null,
          interval: null,
          gpuFieldCoverage: null,
          basis: 'not measured: no layout pages captured on real devices',
        },
      ],
      leftOut: { inferred: 0, informational: 0, notComparable: 0 },
      layers: [],
      totals: { checks: 20, passed: 19, failed: 1 },
      failures: [
        { id: 'cap-1#webgl.params.MAX_X', area: 'apis', layer: 'A', status: 'lower', reason: 'below <expected>' },
      ],
    },
  ],
  notUsed: [{ captureId: 'cap-0', set: 'pilot', reason: 'kit 0.1.0 predates the workloads' }],
};
const accuracyNone: AccuracyProfileReport = {
  kind: 'devicelab-accuracy-report',
  schemaVersion: '1',
  weightsVersion: 'plans/08@draft',
  profile: { id: 'p-two', browser: 'edge', gpu: null },
  status: 'no-evidence',
  reason: 'no GPU part',
  evaluations: [],
  notUsed: [],
};

async function writeJson(root: string, rel: string, value: unknown) {
  const file = path.join(root, ...rel.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function writeReports(root: string) {
  await writeJson(root, 'parity/run-a/run.json', {
    label: 'run-a',
    description: 'Full mode on a test browser.',
    generated: '2026-12-22',
    failed: [],
  });
  await writeJson(root, 'parity/run-a/p-one.json', PARITY_ONE);
  await writeJson(root, 'parity/run-a/p-two.json', PARITY_TWO);
  await writeJson(root, 'accuracy/p-one.json', accuracyScored);
  await writeJson(root, 'accuracy/p-two.json', accuracyNone);
  await writeJson(root, 'capability-matrix/capability-matrix.json', matrixIndex(MATRIX));
  for (const id of ['p-one', 'p-two'])
    await writeJson(root, `capability-matrix/profiles/${id}.json`, profileMatrixDocument(MATRIX, id));
  await writeJson(root, 'wpt/wpt-report.json', { kind: 'devicelab-wpt-report', version: '1', ...WPT });
}

let root = '';
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'devicelab-dashboard-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Every `class="n"` link of the page points to a file under the reports directory. */
function numberLinks(html: string): string[] {
  return [...html.matchAll(/<a class="n" href="\.\.\/([^"]+)"/g)].map((m) => m[1] as string);
}

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

describe('readDashboardInput', () => {
  it('reads every report kind and leaves out what is missing', async () => {
    await writeReports(root);
    await writeJson(root, 'accuracy/not-a-report.json', { kind: 'something-else' });
    const input = await readDashboardInput(root);
    expect(input.parity.map((r) => [r.label, r.reports.map((x) => x.file)])).toEqual([
      ['run-a', ['parity/run-a/p-one.json', 'parity/run-a/p-two.json']],
    ]);
    expect(input.accuracy.map((a) => a.file)).toEqual(['accuracy/p-one.json', 'accuracy/p-two.json']);
    expect(input.matrix?.file).toBe('capability-matrix/capability-matrix.json');
    expect(input.matrixProfiles).toHaveLength(2);
    expect(input.wpt?.doc.profile).toBe('p-one');

    const empty = await readDashboardInput(path.join(root, 'nothing-here'));
    expect(empty).toEqual({ parity: [], accuracy: [], matrix: null, matrixProfiles: [], wpt: null });
  });

  it('names the file that is not valid JSON', async () => {
    await mkdir(path.join(root, 'wpt'), { recursive: true });
    await writeFile(path.join(root, 'wpt', 'wpt-report.json'), '{"kind": ', 'utf8');
    await expect(readDashboardInput(root)).rejects.toThrow('wpt/wpt-report.json is not valid JSON');
  });
});

describe('history', () => {
  it('records the headline numbers of each report', async () => {
    await writeReports(root);
    const e = historyEntry(await readDashboardInput(root), { date: '2026-12-26', commit: 'abc1234' });
    expect(e.date).toBe('2026-12-26');
    expect(e.commit).toBe('abc1234');
    expect(e.parity['run-a']).toMatchObject({ profiles: 2, barTotal: 10, barMetMax: 0 });
    expect(e.parity['run-a']?.partialMin).toBe(Math.min(PARITY_ONE.partialScore ?? 0, PARITY_TWO.partialScore ?? 0));
    expect(e.accuracy).toEqual({
      profiles: 2,
      scored: 1,
      noEvidence: 1,
      evaluations: { 'profile-vs-device': { profiles: 1, partialMean: 95.5, partialMin: 95.5, checks: 20, failed: 1 } },
    });
    expect(e.wpt).toMatchObject({ subtests: 200, agree: 180, agreement: 0.9, revision: 'c154e12b', profile: 'p-one' });
    expect(e.matrix?.profiles).toBe(2);
    expect(e.matrix?.engines['lite-session']).toMatchObject({ profiles: 2, cells: 4, exact: 2, unsupported: 1 });
  });

  it('appends one line per regeneration and replaces the last entry of the same date and commit', () => {
    const base: HistoryEntry = {
      date: '2026-12-20',
      commit: 'aaaa111',
      parity: {},
      accuracy: null,
      wpt: null,
      matrix: null,
    };
    let h = appendHistory(null, base);
    h = appendHistory(h, { ...base, date: '2026-12-27', commit: 'bbbb222' });
    h = appendHistory(h, { ...base, date: '2026-12-27', commit: 'bbbb222', wpt: null, parity: { x: {} as never } });
    expect(h.entries.map((e) => e.date)).toEqual(['2026-12-20', '2026-12-27']);
    expect(Object.keys(h.entries[1]?.parity ?? {})).toEqual(['x']);
    h = appendHistory(h, { ...base, date: '2026-12-27', commit: null });
    expect(h.entries).toHaveLength(3);

    const text = historyJson(h);
    expect(text.split('\n').filter((l) => l.startsWith('    {'))).toHaveLength(3);
    expect(text.endsWith('}\n')).toBe(true);
    expect(parseHistory(text)).toEqual(h);
    expect(historyJson({ ...h, entries: [] })).toContain('"entries": []');
    expect(() => parseHistory('{"kind":"other","entries":[]}')).toThrow('not a devicelab-report-history');
  });
});

describe('sparkline', () => {
  it('draws a line through the points and marks the last one; gaps are skipped', () => {
    const svg = sparkline([0.5, null, 0.7, 0.9], 'WPT agreement');
    expect(svg).toMatch(/^<svg class="spark"/);
    expect(svg).toContain('<polyline points="');
    expect((svg.match(/<polyline points="([^"]+)"/)?.[1] ?? '').split(' ')).toHaveLength(3);
    expect(svg).toContain('<title>WPT agreement</title>');
    expect(sparkline([0.5], 'one')).not.toContain('<polyline');
    expect(sparkline([null], 'none')).toContain('no data');
  });
});

describe('generateDashboard', () => {
  it('writes a self-contained overview and one page per profile, every number linking to its JSON', async () => {
    await writeReports(root);
    const r = await generateDashboard(root, { generated: '2026-12-26', commit: 'abc1234' });
    expect(r.files.sort()).toEqual(
      ['dashboard/index.html', 'dashboard/profile-p-one.html', 'dashboard/profile-p-two.html', 'history.json'].sort(),
    );
    expect(r.profiles).toBe(2);
    const dir = path.join(root, 'dashboard');
    expect((await readdir(dir)).sort()).toEqual(['index.html', 'profile-p-one.html', 'profile-p-two.html']);

    for (const name of await readdir(dir)) {
      const html = await readFile(path.join(dir, name), 'utf8');
      expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
      // Self-contained: no external assets or links.
      expect(html).not.toMatch(/https?:\/\//);
      expect(html).not.toMatch(/<link\b|<script[^>]+src=|<img\b|@import/);
      expect(html).not.toContain('\r\n');
      expect(html).toContain(DASHBOARD_PUBLISHABLE_NOTE);
      expect(html).toContain('commit <code>abc1234</code>');
      const links = numberLinks(html);
      expect(links.length).toBeGreaterThan(5);
      for (const l of links) expect(existsSync(path.join(root, ...l.split('/'))), `${name} links ${l}`).toBe(true);
    }

    const index = await readFile(path.join(dir, 'index.html'), 'utf8');
    // The partial and not-measured wording of the report READMEs.
    expect(index).toContain('P(p) therefore stays null for every profile');
    expect(index).toContain('is an indicator only, never the published score');
    expect(index).toContain('A(p, e) therefore stays null (incomplete) for every profile');
    expect(index).toContain('<strong>full (planned): planned, not verified.</strong>');
    expect(index).toContain('One run per engine: no retries and no flake baseline yet');
    // Parity: profiles, partial score and bar counts link to the profile reports.
    expect(index).toContain('href="profile-p-one.html"');
    expect(index).toContain(
      `<a class="n" href="../parity/run-a/p-one.json" title="partialScore">${PARITY_ONE.partialScore?.toFixed(2)}</a>`,
    );
    expect(index).toContain(`title="bar.met">0/10 met</a>`);
    // Areas with no input in every profile of the run are named; platform surface is measured for p-one (WPT).
    expect(index).toMatch(/Areas with no input in every profile of this run[^<]*CSS and layout/);
    expect(index).not.toMatch(/Areas with no input in every profile of this run[^<]*Platform surface/);
    // Accuracy: scored rows and the no-evidence list.
    expect(index).toContain('Scored profiles (1 of 2)');
    expect(index).toContain('No evidence: 1 profiles are not scored');
    // WPT: included directories add up their subdirectories (dom + dom/nodes = 150 rows, 135 agree = 90.0%).
    expect(index).toMatch(/<code>dom\/<\/code><\/td><td data-v="150">.*?>150<\/a>.*?>135<\/a>.*?>90\.0%<\/a>/);
    expect(index).toContain('title="summary.agreement">90.0%</a>');
    // Matrix: status counts per engine and top reason codes.
    expect(index).toContain('title="summary.lite-session.counts.exact">2</a>');
    expect(index).toContain('<code>no-mechanism</code> (1)');
    // Trend: one regeneration so far.
    expect(index).toContain('title="entries">1</a> regenerations');
    expect(index).toContain('<svg class="spark"');
    // Sortable tables with a small inline script.
    expect(index).toContain('<table class="sortable">');
    expect(index).toContain("document.querySelectorAll('table.sortable')");

    const one = await readFile(path.join(dir, 'profile-p-one.html'), 'utf8');
    expect(one).toContain('Area sub-scores');
    expect(one).toContain('Platform surface');
    expect(one).toContain('<code>cpu.hardwareConcurrency@window</code>');
    expect(one).toMatch(/Top reasons: [^<]*reported by lite mode only/);
    expect(one).toContain('every parity area has coverage');
    expect(one).toContain('id="wpt"');
    expect(one).toContain('Captures not used:');
    // Strings from the reports are escaped.
    expect(one).toContain('below &lt;expected&gt;');
    expect(one).toMatch(/Top reason codes \(approximate, unsupported\)/);
    expect(one).toContain('<code>mechanism-limited</code> (1)');

    const two = await readFile(path.join(dir, 'profile-p-two.html'), 'utf8');
    expect(two).toContain('Not scored: no evidence (no GPU part)');
    expect(two).not.toContain('id="wpt"');

    const history = parseHistory(await readFile(path.join(root, 'history.json'), 'utf8'));
    expect(history.entries).toHaveLength(1);
  });

  it('adds a history entry per new commit, replaces one of the same date and commit, and can leave the file alone', async () => {
    await writeReports(root);
    await generateDashboard(root, { generated: '2026-12-26', commit: 'aaaa111' });
    await generateDashboard(root, { generated: '2026-12-26', commit: 'aaaa111' });
    await generateDashboard(root, { generated: '2026-12-27', commit: 'bbbb222' });
    const file = path.join(root, 'history.json');
    expect(parseHistory(await readFile(file, 'utf8')).entries.map((e) => e.commit)).toEqual(['aaaa111', 'bbbb222']);
    const before = await readFile(file, 'utf8');
    const r = await generateDashboard(root, { generated: '2026-12-28', commit: 'cccc333', history: false });
    expect(r.files).not.toContain('history.json');
    expect(await readFile(file, 'utf8')).toBe(before);
    const index = await readFile(path.join(root, 'dashboard', 'index.html'), 'utf8');
    expect(index).toContain('title="entries">2</a> regenerations, 2026-12-26 to 2026-12-27');
    expect(index).toContain('<polyline');
  });

  it('removes pages of profiles that are gone and says which reports are missing', async () => {
    await writeReports(root);
    await generateDashboard(root, { generated: '2026-12-26', commit: null });
    await rm(path.join(root, 'parity'), { recursive: true });
    await rm(path.join(root, 'accuracy'), { recursive: true });
    await rm(path.join(root, 'capability-matrix'), { recursive: true });
    await rm(path.join(root, 'wpt'), { recursive: true });
    await generateDashboard(root, { generated: '2026-12-27', commit: null });
    expect(await readdir(path.join(root, 'dashboard'))).toEqual(['index.html']);
    const index = await readFile(path.join(root, 'dashboard', 'index.html'), 'utf8');
    expect(index).toContain('No parity report in <code>reports/parity/</code>.');
    expect(index).toContain('No accuracy report');
    expect(index).toContain('No WPT report');
    expect(index).toContain('No capability matrix');
    expect(index).not.toContain('commit <code>');
  });

  it('applies the transform to the input before anything is derived from it', async () => {
    await writeReports(root);
    const input = await readDashboardInput(root);
    const pages = dashboardPages({ ...input, parity: [] }, { generated: '2026-12-26', commit: null, history: null });
    expect(pages['index.html']).toContain('No parity report');
    await generateDashboard(root, {
      generated: '2026-12-26',
      transform: (x) => ({ ...x, accuracy: [] }),
    });
    const history = parseHistory(await readFile(path.join(root, 'history.json'), 'utf8'));
    expect(history.entries[0]?.accuracy).toBeNull();
  });
});
