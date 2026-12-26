/**
 * `devicelab launch --evidence-store <dir>`, `devicelab evidence show <id>` and `devicelab evidence list`: a session
 * on the fake browser process writes the store, the commands read it back.
 */
import path from 'node:path';
import type { AppliedReportDocument } from 'devicelab';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLauncher } from './fake-browser.js';
import { BASE_PROFILE, PROFILE, RTX_HOST_GPU, run, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

const FIELD = 'cpu.hardwareConcurrency';

/** A session on the fake browser with the store at `store`; returns the final report (`--json`). */
async function session(store: string, extra: string[] = []) {
  const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
  const r = await run(
    [
      'launch',
      PROFILE,
      '--executable-path',
      'C:\\fake\\msedge.exe',
      '--host-gpu',
      RTX_HOST_GPU,
      '--evidence-store',
      store,
      ...extra,
    ],
    {
      env: { DEVICELAB_SESSIONS_DIR: path.join(dir, 'sessions'), DEVICELAB_TIMEOUT: '2000' },
      deps: { launcher, detect: async () => [], waitForStop: async () => undefined },
    },
  );
  expect(launcher.launched[0]?.received.some((m) => m.method === 'Browser.close')).toBe(true);
  return r;
}

describe('devicelab launch --evidence-store', { timeout: 30_000 }, () => {
  it('stores the session evidence and prints what the store did', async () => {
    const store = path.join(dir, 'evidence');
    const r = await session(store);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`evidence store ${store.replace(/\\/g, '\\\\')}: \\d+ session records stored`));
    expect(r.stdout).toContain('exact from stored evidence: none');

    const j = (await session(store, ['--json'])).json() as AppliedReportDocument;
    expect(j.storedEvidence?.dir).toBe(store);
    expect(j.config.sources['evidence.store']).toBe('cli');
    expect(j.entries[FIELD]?.evidence?.[0]).toMatch(/^ev_[0-9a-f]{64}$/);
  });

  it('is off without the flag, and DEVICELAB_EVIDENCE_STORE names the store too', async () => {
    const launcher = new FakeLauncher();
    const off = await run(
      ['launch', PROFILE, '--executable-path', 'C:\\fake\\msedge.exe', '--host-gpu', RTX_HOST_GPU, '--json'],
      {
        env: { DEVICELAB_SESSIONS_DIR: path.join(dir, 'sessions'), DEVICELAB_TIMEOUT: '2000' },
        deps: { launcher, detect: async () => [], waitForStop: async () => undefined },
      },
    );
    expect((off.json() as AppliedReportDocument).storedEvidence).toBeUndefined();

    const store = path.join(dir, 'from-env');
    const on = await run(
      ['launch', PROFILE, '--executable-path', 'C:\\fake\\msedge.exe', '--host-gpu', RTX_HOST_GPU, '--json'],
      {
        env: {
          DEVICELAB_SESSIONS_DIR: path.join(dir, 'sessions'),
          DEVICELAB_TIMEOUT: '2000',
          DEVICELAB_EVIDENCE_STORE: store,
        },
        deps: { launcher: new FakeLauncher(), detect: async () => [], waitForStop: async () => undefined },
      },
    );
    const doc = on.json() as AppliedReportDocument;
    expect(doc.storedEvidence?.dir).toBe(store);
    expect(doc.config.sources['evidence.store']).toBe('env');
  });
});

describe('devicelab evidence show / list', { timeout: 30_000 }, () => {
  it('lists and shows the records a session stored', async () => {
    const store = path.join(dir, 'evidence');
    const report = (await session(store, ['--json'])).json() as AppliedReportDocument;
    const id = report.entries[FIELD]?.evidence?.[0] as string;

    const shown = await run(['evidence', 'show', id, '--evidence-store', store]);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain(`evidence record (store ${store})`);
    expect(shown.stdout).toMatch(new RegExp(`subject\\s+${FIELD.replace('.', '\\.')}`));
    expect(shown.stdout).toMatch(/profile\s+example-win11-edge-rtx5070ti-1440p/);
    expect(shown.stdout).toMatch(/engine browser\s+edge/);
    const json = (await run(['evidence', 'show', id, '--evidence-store', store, '--json'])).json() as {
      id: string;
      subject: string;
      profileHash: string;
    };
    expect(json).toMatchObject({ id, subject: FIELD, profileHash: report.profile.hash });

    const listed = await run(['evidence', 'list', '--evidence-store', store]);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toMatch(new RegExp(`evidence store .*: ${report.evidence.length} records`));
    expect(listed.stdout).toContain(id);
    const byProfile = (
      await run(['evidence', 'list', '--profile', PROFILE, '--evidence-store', store, '--json'])
    ).json() as {
      store: string;
      records: { id: string; profile: string }[];
    };
    expect(byProfile.store).toBe(store);
    expect(byProfile.records.length).toBe(report.evidence.length);
    expect(byProfile.records.every((r) => r.profile === PROFILE)).toBe(true);
    const other = await run(['evidence', 'list', '--profile', BASE_PROFILE, '--evidence-store', store]);
    expect(other.stdout).toContain('0 records (profile example-win11-chromium-base)');
    const bySubject = (
      await run(['evidence', 'list', '--subject', FIELD, '--evidence-store', store, '--json'])
    ).json() as { records: { id: string }[] };
    expect(bySubject.records.map((r) => r.id)).toEqual([id]);

    // The configuration's store is used without the flag.
    const fromEnv = await run(['evidence', 'show', id], { env: { DEVICELAB_EVIDENCE_STORE: store } });
    expect(fromEnv.code).toBe(0);
  });

  it('exits 2 for unknown ids, session ids and bad flags; an empty store lists nothing', async () => {
    const store = path.join(dir, 'empty');
    const missing = await run(['evidence', 'show', `ev_${'0'.repeat(64)}`, '--evidence-store', store]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain(`no evidence record ev_${'0'.repeat(64)} in ${store}`);
    const sessionId = await run(['evidence', 'show', 'ev_session_3', '--evidence-store', store]);
    expect(sessionId.code).toBe(2);
    expect(sessionId.stderr).toContain('is a session record');
    const malformed = await run(['evidence', 'show', 'nope', '--evidence-store', store]);
    expect(malformed.stderr).toContain('stored ids are ev_ and 64 hex digits');
    expect((await run(['evidence', 'show', '--evidence-store', store])).code).toBe(2);
    expect((await run(['evidence', 'list', '--kind', 'guess', '--evidence-store', store])).code).toBe(2);
    const empty = await run(['evidence', 'list', '--evidence-store', store]);
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain('0 records');
    // The default store is under DEVICELAB_CACHE.
    const cached = (
      await run(['evidence', 'list', '--json'], { env: { DEVICELAB_CACHE: path.join(dir, 'cache') } })
    ).json() as { store: string };
    expect(cached.store).toBe(path.join(dir, 'cache', 'evidence'));
  });

  it('is listed in the help', async () => {
    const help = await run(['--help']);
    expect(help.stdout).toContain('evidence show');
    expect(help.stdout).toContain('evidence list');
  });
});
