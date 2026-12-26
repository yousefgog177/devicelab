/**
 * `devicelab report parity|accuracy`. The parity runs use the fake browser process (fake-browser.ts) for full mode;
 * two opt-in modes regenerate the committed reports or run full mode on the installed Microsoft Edge:
 *
 *   DEVICELAB_WRITE_REPORTS=1 pnpm --filter @devicelab/cli exec vitest run test/report.test.ts   (fake browser -> reports/)
 *   DEVICELAB_E2E=1 pnpm --filter @devicelab/cli exec vitest run test/report.test.ts             (one profile on Edge)
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AccuracyProfileReport, EngineParityReport } from '@devicelab/validate';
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
    expect(doc.bar.conditions.every((c) => c.met === null)).toBe(true);

    const md = await readFile(path.join(dir, 'parity', 'README.md'), 'utf8');
    expect(md).toContain('## fake-browser');
    expect(md).toContain('Full mode on the fake browser process.');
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
          "Full mode on the test suite's fake browser process (packages/cli/test/fake-browser.ts), which answers the session's CDP commands and computes the read-back probe from the overrides it received: it shows that both engines plan and read back the same values, not what a real browser does. Every Chromium-family composed profile.",
          '--executable-path',
          'C:\\fake\\msedge.exe',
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
