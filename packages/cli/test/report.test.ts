/**
 * `devicelab report parity|accuracy|matrix|dashboard`. The parity runs use the fake browser process (fake-browser.ts) for full mode;
 * two opt-in modes regenerate the committed reports or run full mode on the installed Microsoft Edge:
 *
 *   DEVICELAB_WRITE_REPORTS=1 pnpm --filter @devicelab/cli exec vitest run test/report.test.ts   (fake browser -> reports/)
 *   DEVICELAB_E2E=1 pnpm --filter @devicelab/cli exec vitest run test/report.test.ts             (one profile on Edge)
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AccuracyProfileReport,
  CapabilityMatrix,
  EngineParityReport,
  ProfileMatrixDocument,
} from '@devicelab/validate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { redact } from '../src/commands/report.js';
import { FakeLauncher } from './fake-browser.js';
import { PROFILE, repoRoot, run, tempDir } from './helpers.js';

const EDGE = process.env.DEVICELAB_E2E_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const E2E = process.env.DEVICELAB_E2E === '1';
const WRITE = process.env.DEVICELAB_WRITE_REPORTS === '1';

let dir = '';
let cleanup: () => Promise<void> = async () => {};
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(async () => cleanup());

const readJson = async <T>(file: string) => JSON.parse(await readFile(file, 'utf8')) as T;

/** Every file under `root` is free of this machine's directories, user name and host name, and of absolute paths. */
async function expectNoMachineStrings(root: string): Promise<void> {
  const banned = [os.homedir(), os.tmpdir(), repoRoot, os.hostname()];
  const user = os.userInfo().username;
  if (user.length >= 3) banned.push(user);
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((d) => d.isFile());
  expect(files.length).toBeGreaterThan(0);
  for (const f of files) {
    const text = (await readFile(path.join(f.parentPath, f.name), 'utf8')).toLowerCase();
    for (const b of banned) {
      for (const form of [b, b.replaceAll('\\', '/'), b.replaceAll('\\', '\\\\')])
        expect(text.includes(form.toLowerCase()), `${f.name} contains a machine string`).toBe(false);
    }
    expect(text, f.name).not.toMatch(/[a-z]:\\\\(users|program files)/);
    expect(text, f.name).not.toContain('\r\n');
  }
}

const fakeDeps = (launcher: FakeLauncher) => ({
  launcher,
  detect: async () => [],
  executableVersion: async () => '159.0.4402.78',
});

describe('redact', () => {
  it('replaces this machine’s directories, user and host names, and absolute paths', () => {
    const cwd = path.join(os.tmpdir(), 'work');
    const out = redact(
      {
        a: path.join(os.homedir(), 'x'),
        b: [`at ${os.hostname()} in ${cwd}`],
        c: ['C:\\Program Files\\Browser\\app.exe', 'see /home/someone/file'],
        d: 'edge 159.0.4402.78',
      },
      cwd,
    );
    expect(out.a).toBe(`<redacted>${path.sep}x`);
    expect(out.b[0]).toBe('at <redacted> in <redacted>');
    expect(out.c).toEqual(['<path>', 'see <path>']);
    expect(out.d).toBe('edge 159.0.4402.78');
  });
});

describe('devicelab report accuracy', () => {
  it('scores the RTX 5070 Ti profiles from the GPU captures and lists the rest as no evidence', async () => {
    const ids = ['win11-26200-edge-rtx5070ti-1440p', 'win11-26200-edge-rtx5080-1440p', 'win11-26200-chromium-base'];
    const r = await run(['report', 'accuracy', ...ids, '--out', dir, '--json', '-q']);
    expect(r.code, r.stderr).toBe(0);
    const summary = r.json() as { id: string; status: string; evaluations: { id: string; failed: number }[] }[];
    expect(summary.map((s) => s.status)).toEqual(['scored', 'no-evidence', 'no-evidence']);
    expect(summary[0]?.evaluations.map((e) => e.id)).toEqual(['profile-vs-device', 'devicelab-chromium-session']);
    const files = (await readdir(path.join(dir, 'accuracy'))).sort();
    expect(files).toEqual(['README.md', ...ids.map((i) => `${i}.json`)].sort());
    const doc = await readJson<AccuracyProfileReport>(path.join(dir, 'accuracy', `${ids[0]}.json`));
    expect(doc.kind).toBe('devicelab-accuracy-report');
    expect(doc.evaluations[0]?.areas.find((a) => a.area === 'layout')).toMatchObject({ measured: false, score: null });
    const md = await readFile(path.join(dir, 'accuracy', 'README.md'), 'utf8');
    expect(md).toContain('## No evidence');
    await expectNoMachineStrings(dir);
  }, 60_000);

  it('human output: a table with one row per evaluation', async () => {
    const r = await run(['report', 'accuracy', 'win11-26200-brave-rtx5070ti-1440p', '--out', dir]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/win11-26200-brave-rtx5070ti-1440p\s+profile-vs-device/);
    expect(r.stdout).toMatch(/win11-26200-brave-rtx5070ti-1440p\s+devicelab-chromium-session/);
  }, 60_000);
});

describe('devicelab report parity (full mode on the fake browser)', () => {
  it('launches each profile twice in full mode and once in lite mode, and writes the JSON and the README', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78' });
    const ids = [PROFILE, 'win11-26200-chrome-rtx5070ti-4k'];
    const r = await run(
      [
        'report',
        'parity',
        ...ids,
        '--out',
        dir,
        '--label',
        'fake-browser',
        '--description',
        'Full mode on the fake browser process.',
        '--executable-path',
        'C:\\fake\\msedge.exe',
        '--json',
        '-q',
      ],
      { env: { DEVICELAB_TIMEOUT: '2000' }, deps: fakeDeps(launcher) },
    );
    expect(r.code, r.stderr).toBe(0);
    // two full-mode launches per profile, every one closed and its user-data-dir removed
    expect(launcher.launched).toHaveLength(4);
    for (const b of launcher.launched) {
      expect(b.received.some((m) => m.method === 'Browser.close')).toBe(true);
      const udd = b.spec.args.find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
      expect(udd && existsSync(udd)).toBeFalsy();
    }
    const summary = r.json() as { label: string; profiles: { id: string }[]; failed: unknown[] };
    expect(summary.label).toBe('fake-browser');
    expect(summary.profiles.map((p) => p.id)).toEqual(ids);
    expect(summary.failed).toEqual([]);

    const runDir = path.join(dir, 'parity', 'fake-browser');
    expect((await readdir(runDir)).sort()).toEqual(['run.json', ...ids.map((i) => `${i}.json`)].sort());
    const doc = await readJson<EngineParityReport>(path.join(runDir, `${PROFILE}.json`));
    expect(doc.kind).toBe('devicelab-parity-report');
    expect(doc.fullModeStabilityFilter).toBe(true);
    expect(doc.engines.full.browser).toMatchObject({ name: 'edge' });
    const measured = doc.areas.filter((a) => a.measured).map((a) => a.area);
    expect(measured).toEqual(['profile-values', 'developer-experience']);
    for (const a of doc.areas.filter((x) => !x.measured)) expect(a.score).toBeNull();
    expect(doc.score).toBeNull();
    // the fake browser computes the values the read-back probe covers from the overrides it received
    const pv = doc.areas.find((a) => a.area === 'profile-values');
    expect(pv?.checks).toBeGreaterThanOrEqual(8);
    expect(doc.fields.find((f) => f.id === 'timezone@window')?.pass).toBe(true);
    // ten ADR 6 conditions: coverage is unmet (areas with no checks), 3 runs are "1 of 3", no WPT report in this run
    expect(doc.bar.total).toBe(10);
    expect(doc.bar.meetsBar).toBe(false);
    expect(doc.bar.conditions.find((c) => c.id === 'coverage')?.status).toBe('unmet');
    expect(doc.bar.conditions.find((c) => c.id === 'stability')?.value).toBe('1 of 3 runs');
    expect(doc.bar.conditions.find((c) => c.id === 'wpt')?.note).toMatch(/^not measured: no WPT report at /);
    expect(doc.wpt).toBeNull();

    const md = await readFile(path.join(dir, 'parity', 'README.md'), 'utf8');
    expect(md).toContain('## fake-browser');
    expect(md).toContain('Full mode on the fake browser process.');
    await expectNoMachineStrings(dir);
  }, 120_000);

  it('adds the WPT report to the profile and full-mode browser it ran on (ADR 6 condition 2)', async () => {
    // A WPT report of PROFILE on edge 159.0.4402.78: counts only, written for this test (no WPT file).
    const wpt = {
      kind: 'devicelab-wpt-report',
      version: 1,
      generated: '2026-12-26',
      wpt: { repository: 'https://github.com/web-platform-tests/wpt', revision: 'abc', checkout: ['dom/nodes'] },
      subset: { include: ['dom'] },
      profile: PROFILE,
      engines: [
        { engine: 'lite', label: 'lite L1', features: [] },
        {
          engine: 'full',
          label: 'edge (Edg/159.0.4402.78) presenting edge 159.0.4402.72',
          features: [],
          browser: { name: 'edge', version: '159.0.4402.78' },
        },
      ],
      protocol: { runsPerEngine: 1, retries: 0, fullModeStabilityRuns: 1 },
      summary: {
        tests: { discovered: 3, skipped: 0, compared: 3, liteNotRun: 0, fullNotRun: 0 },
        rows: { compared: 200, agree: 190 },
        agreement: 0.95,
        directories: [
          { directory: 'dom', compared: 100, agree: 90 },
          { directory: 'dom/nodes', compared: 100, agree: 100 },
        ],
      },
    };
    await mkdir(path.join(dir, 'wpt'), { recursive: true });
    await writeFile(path.join(dir, 'wpt', 'wpt-report.json'), JSON.stringify(wpt));
    const other = 'win11-26200-chrome-rtx5070ti-4k';
    const parity = (extra: string[]) =>
      run(
        [
          'report',
          'parity',
          ...extra,
          '--out',
          dir,
          '--label',
          'fake-browser',
          '--executable-path',
          'C:\\fake\\msedge.exe',
          '--json',
          '-q',
        ],
        {
          env: { DEVICELAB_TIMEOUT: '2000' },
          deps: fakeDeps(new FakeLauncher({ product: 'Edg/159.0.4402.78' })),
        },
      );
    const r = await parity([PROFILE, other]);
    expect(r.code, r.stderr).toBe(0);
    const summary = r.json() as { profiles: { id: string; wpt: boolean; bar: Record<string, string> }[] };
    expect(summary.profiles.map((p) => [p.id, p.wpt, p.bar.wpt])).toEqual([
      [PROFILE, true, 'not-measurable'],
      [other, false, 'not-measured'],
    ]);
    const runDir = path.join(dir, 'parity', 'fake-browser');
    const doc = await readJson<EngineParityReport>(path.join(runDir, `${PROFILE}.json`));
    expect(doc.wpt).toMatchObject({ source: '<out>/wpt/wpt-report.json', agreement: 0.95, include: ['dom'] });
    expect(doc.areas.find((a) => a.area === 'platform-surface')).toMatchObject({
      measured: true,
      checks: 200,
      score: 0.95,
    });
    expect(doc.bar.conditions.find((c) => c.id === 'stability')?.value).toBe('1 of 3 runs');
    const otherDoc = await readJson<EngineParityReport>(path.join(runDir, `${other}.json`));
    expect(otherDoc.wpt).toBeNull();
    expect(otherDoc.bar.conditions.find((c) => c.id === 'wpt')?.note).toBe(
      `not measured: the WPT report (<out>/wpt/wpt-report.json) ran profile ${PROFILE} only`,
    );
    const md = await readFile(path.join(dir, 'parity', 'README.md'), 'utf8');
    expect(md).toContain('## Web-platform-tests input');
    expect(md).toContain(`Used for: \`fake-browser/${PROFILE}\``);

    // --without-wpt leaves it out; a --wpt-report that cannot be read is a usage error
    const without = await parity([PROFILE, '--without-wpt']);
    expect(without.code, without.stderr).toBe(0);
    expect((without.json() as { profiles: { wpt: boolean }[] }).profiles[0]?.wpt).toBe(false);
    const missing = await parity([PROFILE, '--wpt-report', path.join(dir, 'none.json')]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toMatch(/cannot read the WPT report/);
    await expectNoMachineStrings(dir);
  }, 120_000);

  it('rejects an unknown report and an unsafe label', async () => {
    expect((await run(['report', 'speed'])).code).toBe(2);
    const r = await run(['report', 'parity', PROFILE, '--label', '../x', '--out', dir], {
      env: { DEVICELAB_TIMEOUT: '2000' },
      deps: fakeDeps(new FakeLauncher()),
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/not a valid file name/);
  });

  it.runIf(WRITE)(
    'regenerates reports/parity/fake-browser and reports/accuracy (DEVICELAB_WRITE_REPORTS=1)',
    async () => {
      const out = path.join(repoRoot, 'reports');
      const p = await run(
        [
          'report',
          'parity',
          '--out',
          out,
          '--label',
          'fake-browser',
          '--description',
          "Full mode on the test suite's fake browser process (packages/cli/test/fake-browser.ts), which answers the session's CDP commands and computes the read-back probe from the overrides it received: it shows that both engines plan and read back the same values, not what a real browser does. Every Chromium-family composed profile. The WPT report is not used for this run (its full mode ran on a real browser).",
          '--executable-path',
          'C:\\fake\\msedge.exe',
          '--without-wpt',
          '-q',
        ],
        { env: { DEVICELAB_TIMEOUT: '2000' }, deps: fakeDeps(new FakeLauncher({ product: 'Edg/159.0.4402.78' })) },
      );
      expect(p.code, p.stderr).toBe(0);
      const a = await run(['report', 'accuracy', '--out', out, '-q']);
      expect(a.code, a.stderr).toBe(0);
      await expectNoMachineStrings(out);
    },
    600_000,
  );
});

describe('devicelab report matrix', () => {
  const EDGE_PROFILE = 'win11-26200-edge-rtx5070ti-1440p';
  const FIREFOX_PROFILE = 'ubuntu-24-04-firefox-1080p';

  it('plans each profile in full mode, opens it in lite mode, and writes the JSON and the README', async () => {
    const ids = [EDGE_PROFILE, FIREFOX_PROFILE];
    const r = await run(['report', 'matrix', ...ids, '--out', dir, '--json', '-q']);
    expect(r.code, r.stderr).toBe(0);
    const summary = r.json() as { profiles: number; engines: { id: string; verified: boolean; profiles: number }[] };
    expect(summary.profiles).toBe(2);
    expect(summary.engines.map((e) => [e.id, e.verified, e.profiles])).toEqual([
      ['full-planned', false, 2],
      ['lite-session', true, 2],
    ]);
    const mdir = path.join(dir, 'capability-matrix');
    expect((await readdir(mdir)).sort()).toEqual(['README.md', 'capability-matrix.json', 'profiles']);
    expect((await readdir(path.join(mdir, 'profiles'))).sort()).toEqual(ids.map((i) => `${i}.json`).sort());
    const index = await readJson<CapabilityMatrix>(path.join(mdir, 'capability-matrix.json'));
    expect(index.kind).toBe('devicelab-capability-matrix');
    expect(index.profiles.map((p) => [p.id, p.browser])).toEqual([
      [FIREFOX_PROFILE, 'firefox'],
      [EDGE_PROFILE, 'edge'],
    ]);
    expect(index.areas.find((a) => a.id === 'locale-time')?.summary['lite-session']?.counts.exact).toBe(4);
    const doc = await readJson<ProfileMatrixDocument>(path.join(mdir, 'profiles', `${EDGE_PROFILE}.json`));
    // planned: the expected status, with the report's own status (approximate / no-evidence) next to it
    expect(doc.engines['full-planned']?.cells.locale).toMatchObject({
      status: 'exact',
      reportStatus: 'approximate',
      reason: 'no-evidence',
    });
    expect(doc.engines['lite-session']?.cells.locale?.status).toBe('exact');
    // planned for a host of the profile's OS: a Linux profile is not host-limited on a Windows machine
    const ff = await readJson<ProfileMatrixDocument>(path.join(mdir, 'profiles', `${FIREFOX_PROFILE}.json`));
    expect(ff.engines['full-planned']?.cells['os.name']?.status).toBe('exact');
    const md = await readFile(path.join(mdir, 'README.md'), 'utf8');
    expect(md).toContain('**full (planned): planned, not verified.**');
    expect(md).toContain('**full (session)**: not included.');
    await expectNoMachineStrings(dir);
  }, 60_000);

  it('without arguments covers every composed profile except the base profiles; human output is a table', async () => {
    const r = await run(['report', 'matrix', '--out', dir]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/full \(planned\) \(not verified\)\s+\d+/);
    const index = await readJson<CapabilityMatrix>(path.join(dir, 'capability-matrix', 'capability-matrix.json'));
    const files = await readdir(path.join(repoRoot, 'profiles', 'composed'));
    expect(index.profiles.length).toBeGreaterThan(20);
    expect(index.profiles.length).toBeLessThan(files.length);
    expect(index.profiles.some((p) => p.id.endsWith('-base'))).toBe(false);
  }, 120_000);

  it('adds full-mode sessions on --executable-path for the profiles of --browser', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78' });
    const r = await run(
      [
        'report',
        'matrix',
        EDGE_PROFILE,
        FIREFOX_PROFILE,
        '--out',
        dir,
        '--executable-path',
        'C:\\fake\\msedge.exe',
        '--browser',
        'edge',
        '--json',
        '-q',
      ],
      { env: { DEVICELAB_TIMEOUT: '2000' }, deps: fakeDeps(launcher) },
    );
    expect(r.code, r.stderr).toBe(0);
    expect(launcher.launched).toHaveLength(1);
    const index = await readJson<CapabilityMatrix>(path.join(dir, 'capability-matrix', 'capability-matrix.json'));
    const session = index.engines.find((e) => e.id === 'full-session');
    expect(session).toMatchObject({ verified: true, profiles: 1, shows: 'status' });
    expect(session?.note).toContain('headless, a fresh temporary user-data-dir per session');
    const doc = await readJson<ProfileMatrixDocument>(
      path.join(dir, 'capability-matrix', 'profiles', `${EDGE_PROFILE}.json`),
    );
    expect(Object.keys(doc.engines)).toEqual(['full-planned', 'full-session', 'lite-session']);
    await expectNoMachineStrings(dir);
  }, 60_000);

  it('keeps the planned and session columns on full mode when DEVICELAB_ENGINE=lite', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78' });
    const r = await run(
      ['report', 'matrix', EDGE_PROFILE, '--out', dir, '--executable-path', 'C:\\fake\\msedge.exe', '--json', '-q'],
      { env: { DEVICELAB_TIMEOUT: '2000', DEVICELAB_ENGINE: 'lite' }, deps: fakeDeps(launcher) },
    );
    expect(r.code, r.stderr).toBe(0);
    // the full-mode session still ran on the (fake) browser, not as a lite session
    expect(launcher.launched).toHaveLength(1);
    const doc = await readJson<ProfileMatrixDocument>(
      path.join(dir, 'capability-matrix', 'profiles', `${EDGE_PROFILE}.json`),
    );
    expect(Object.keys(doc.engines)).toEqual(['full-planned', 'full-session', 'lite-session']);
  }, 60_000);

  it('reads saved session reports with --reports and skips other files', async () => {
    const saved = path.join(dir, 'saved');
    await mkdir(saved, { recursive: true });
    const sessionDoc = {
      kind: 'devicelab-applied-report',
      phase: 'session',
      profile: { id: EDGE_PROFILE, hash: 'sha256:x' },
      engine: { kind: 'full', browser: { name: 'edge', version: '159.0.4402.78', build: 'stock' } },
      entries: { locale: { status: 'exact', expected: 'exact', mechanism: 'native-hook', basis: 'authored' } },
    };
    await writeFile(path.join(saved, 'a.json'), JSON.stringify({ report: sessionDoc }));
    await writeFile(path.join(saved, 'b.json'), JSON.stringify({ ...sessionDoc, phase: 'planned' }));
    await writeFile(path.join(saved, 'c.json'), JSON.stringify({ ...sessionDoc, profile: { id: 'other', hash: 'y' } }));
    await writeFile(path.join(saved, 'd.json'), 'not json');
    const r = await run(['report', 'matrix', EDGE_PROFILE, '--out', dir, '--reports', saved]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain('skipped b.json: not the applied report of a full-mode session');
    expect(r.stderr).toContain('skipped the session report of other');
    expect(r.stderr).toContain('skipped d.json: not JSON');
    const doc = await readJson<ProfileMatrixDocument>(
      path.join(dir, 'capability-matrix', 'profiles', `${EDGE_PROFILE}.json`),
    );
    expect(doc.engines['full-session']?.cells).toEqual({
      locale: { area: 'locale-time', status: 'exact', mechanism: 'native-hook', basis: 'authored' },
    });
    const index = await readJson<CapabilityMatrix>(path.join(dir, 'capability-matrix', 'capability-matrix.json'));
    expect(index.engines.find((e) => e.id === 'full-session')?.note).toContain('1 from saved applied reports');
  }, 60_000);

  it('rejects --browser without --executable-path and a missing reports directory', async () => {
    const a = await run(['report', 'matrix', EDGE_PROFILE, '--browser', 'edge', '--out', dir]);
    expect(a.code).toBe(2);
    expect(a.stderr).toMatch(/give both/);
    const b = await run(['report', 'matrix', EDGE_PROFILE, '--reports', path.join(dir, 'none'), '--out', dir]);
    expect(b.code).toBe(2);
    expect(b.stderr).toMatch(/cannot read the reports directory/);
  }, 60_000);
});

describe.skipIf(!E2E || !existsSync(EDGE))('devicelab report parity on the installed Microsoft Edge', () => {
  it(`compares lite mode with full mode on Edge for ${PROFILE}`, async () => {
    const parityDirs = async () => (await readdir(os.tmpdir())).filter((f) => f.startsWith('devicelab-parity-'));
    const before = new Set(await parityDirs());
    const r = await run(['report', 'parity', PROFILE, '--out', dir, '--executable-path', EDGE, '--json', '-q']);
    expect(r.code, r.stderr).toBe(0);
    const doc = await readJson<EngineParityReport>(path.join(dir, 'parity', 'edge', `${PROFILE}.json`));
    expect(doc.engines.full.browser.name).toBe('edge');
    expect(doc.areas.find((a) => a.area === 'profile-values')?.checks).toBeGreaterThan(5);
    await expectNoMachineStrings(dir);
    // every full-mode launch's temporary sessions directory (with its user-data-dir) is removed
    expect((await parityDirs()).filter((f) => !before.has(f))).toEqual([]);
  }, 300_000);
});

describe('devicelab report dashboard', () => {
  /** A reports tree from the committed reports (one parity run, two accuracy reports, the matrix of one profile). */
  async function copyReports(out: string): Promise<void> {
    const files = [
      'parity/edge/run.json',
      `parity/edge/${PROFILE}.json`,
      `accuracy/${PROFILE}.json`,
      'accuracy/example-win11-chromium-base.json',
      'capability-matrix/capability-matrix.json',
      `capability-matrix/profiles/${PROFILE}.json`,
    ];
    for (const f of files) {
      const to = path.join(out, ...f.split('/'));
      await mkdir(path.dirname(to), { recursive: true });
      await writeFile(to, await readFile(path.join(repoRoot, 'reports', ...f.split('/')), 'utf8'), 'utf8');
    }
    // A machine path in a report: the dashboard must not carry it.
    const run = path.join(out, 'parity', 'edge', 'run.json');
    const info = await readJson<{ description: string }>(run);
    info.description = `${info.description} Browser at ${path.join(os.homedir(), 'browser', 'app.exe')}.`;
    await writeFile(run, JSON.stringify(info), 'utf8');
  }

  it('regenerates the dashboard from the JSON reports and appends the headline numbers to history.json', async () => {
    await copyReports(dir);
    const r = await run(['report', 'dashboard', '--out', dir, '--commit', 'abc1234', '--json', '-q']);
    expect(r.code, r.stderr).toBe(0);
    const out = r.json() as {
      files: string[];
      profiles: number;
      historyEntries: number;
      entry: { commit: string; parity: Record<string, { profiles: number }>; wpt: null; accuracy: { scored: number } };
    };
    expect(out.files).toEqual(
      expect.arrayContaining([
        'dashboard/index.html',
        `dashboard/profile-${PROFILE}.html`,
        'dashboard/profile-example-win11-chromium-base.html',
        'history.json',
      ]),
    );
    expect(out.profiles).toBe(2);
    expect(out.entry.commit).toBe('abc1234');
    expect(out.entry.parity.edge?.profiles).toBe(1);
    expect(out.entry.accuracy.scored).toBe(1);
    expect(out.entry.wpt).toBeNull();
    expect(out.historyEntries).toBe(1);

    const index = await readFile(path.join(dir, 'dashboard', 'index.html'), 'utf8');
    expect(index).toContain(`href="profile-${PROFILE}.html"`);
    expect(index).toContain('href="../parity/edge/');
    expect(index).toContain('No WPT report in <code>reports/wpt/</code>.');
    expect(index).toContain('Browser at &lt;redacted&gt;');
    // The planted path stays in the copied run.json only: the pages and the history are free of it.
    await expectNoMachineStrings(path.join(dir, 'dashboard'));
    expect((await readFile(path.join(dir, 'history.json'), 'utf8')).toLowerCase()).not.toContain(
      os.homedir().replaceAll('\\', '\\\\').toLowerCase(),
    );

    // A second commit adds a line; --without-history leaves the file alone.
    expect((await run(['report', 'dashboard', '--out', dir, '--commit', 'def5678', '-q'])).code).toBe(0);
    const history = await readFile(path.join(dir, 'history.json'), 'utf8');
    expect(history.split('\n').filter((l) => l.startsWith('    {"date"'))).toHaveLength(2);
    expect((await run(['report', 'dashboard', '--out', dir, '--without-history', '-q'])).code).toBe(0);
    expect(await readFile(path.join(dir, 'history.json'), 'utf8')).toBe(history);
  }, 60_000);

  it('records the checked-out commit without --commit; human output is a table', async () => {
    await copyReports(dir);
    const r = await run(['report', 'dashboard', '--out', dir]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/parity edge\s+1 profiles, partial P mean/);
    expect(r.stdout).toMatch(/accuracy\s+1 of 2 profiles scored/);
    expect(r.stderr).toMatch(/wrote .*dashboard \(3 pages\) and .*history\.json \(1 entries\)/);
    const history = await readJson<{ entries: { commit: string | null }[] }>(path.join(dir, 'history.json'));
    expect(history.entries[0]?.commit ?? 'none').toMatch(/^([0-9a-f]{4,40}|none)$/);
  }, 60_000);

  it('rejects a --commit that is not a hash and arguments', async () => {
    const a = await run(['report', 'dashboard', '--out', dir, '--commit', 'main; rm']);
    expect(a.code).toBe(2);
    expect(a.stderr).toMatch(/--commit takes a git commit hash/);
    expect((await run(['report', 'dashboard', 'extra', '--out', dir])).code).toBe(2);
  });

  it('writes an overview that says what is missing when there are no reports', async () => {
    const r = await run(['report', 'dashboard', '--out', dir, '--commit', 'abc1234', '-q']);
    expect(r.code, r.stderr).toBe(0);
    expect(await readdir(path.join(dir, 'dashboard'))).toEqual(['index.html']);
    const index = await readFile(path.join(dir, 'dashboard', 'index.html'), 'utf8');
    expect(index).toContain('No parity report');
    expect(index).toContain('No capability matrix');
  });
});
