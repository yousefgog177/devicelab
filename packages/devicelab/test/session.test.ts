/**
 * Real-launch path of `launch()` through @devicelab/full's session lifecycle, with a fake browser process speaking CDP.
 * No browser is started and nothing is downloaded.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { InstalledBrowser } from '@devicelab/full';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DeviceLabError, type LaunchOptions, launch } from '../src/index.js';
import { FakeLauncher } from './fake-browser.js';
import { cleanEnv, PROFILE, repoRoot, rtxHost, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** Options for a session on the fake browser, with an empty browser cache and session roots under the temp dir. */
function sessionOptions(launcher: FakeLauncher, extra: LaunchOptions = {}): LaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    host: rtxHost,
    timeout: 2000,
    full: { sessionsDir: path.join(dir, 'sessions'), browsersPath: path.join(dir, 'cache') },
    hooks: { launcher, detect: async () => [] },
    ...extra,
  };
}

describe('launch() with a browser (fake process and CDP)', () => {
  it('starts the session through @devicelab/full, applies the profile, reads back and reports', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    const env = await launch(PROFILE, sessionOptions(launcher, { executablePath: 'C:\\fake\\msedge.exe' }));
    const browser = launcher.launched[0];
    if (!browser) throw new Error('not launched');

    expect(env.dryRun).toBe(false);
    expect(env.id).toBeTypeOf('string');
    expect(env.session?.sessionRoot.startsWith(path.join(dir, 'sessions'))).toBe(true);
    expect(browser.spec.executable).toBe('C:\\fake\\msedge.exe');
    expect(browser.spec.args).toContain('--use-angle=d3d11');
    expect(browser.spec.args).toContain('--headless'); // full.headless defaults to true
    // A configured executable is a local install in the plan
    expect(env.plan.browser.source).toBe('local-install');

    const page = await env.newPage();
    expect(page.sessionId).toMatch(/^S\d+$/);
    expect(env.session?.pageSessions.has(page.sessionId)).toBe(true);

    const report = env.report();
    expect(report.phase).toBe('session');
    const doc = report.toJSON();
    expect(doc.session.id).toBe(env.id);
    expect(doc.engine.browser).toMatchObject({ product: 'Edg/159.0.4402.72', executablePath: 'C:\\fake\\msedge.exe' });
    expect(doc.warnings.some((w) => w.includes('configured executable'))).toBe(true);
    expect(report.entry('browser.version')).toMatchObject({ verifiedBy: ['probe'], observed: 'Edg/159.0.4402.72' });
    expect(report.entry('timezone')).toMatchObject({
      verifiedBy: ['probe'],
      status: 'exact',
      basis: 'authored',
      fidelity: 'exact',
      evidence: [expect.stringMatching(/^ev_session_\d+$/)],
    });
    expect(doc.evidence.map((x) => x.id)).toContain(report.entry('timezone')?.evidence?.[0]);
    const parsed = AppliedReport.safeParse(doc);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);

    const root = env.session?.sessionRoot as string;
    expect(await exists(root)).toBe(true);
    const final = await env.close();
    expect(final.toJSON().session.endedAt).toBeTypeOf('string');
    expect(await env.close()).toBe(final);
    expect(await exists(root)).toBe(false);
    expect(browser.received.some((m) => m.method === 'Browser.close')).toBe(true);
  });

  it('records a read-back mismatch as approximate', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72', probeOverride: { timeZone: 'UTC' } });
    const env = await launch(PROFILE, sessionOptions(launcher, { executablePath: 'C:\\fake\\msedge.exe' }));
    try {
      expect(env.report().entry('timezone')).toMatchObject({
        status: 'approximate',
        observed: 'UTC',
        reason: { code: 'readback-mismatch' },
      });
    } finally {
      await env.close();
    }
  });

  it('uses a local install of exactly the pinned version when the cache does not have it', async () => {
    const launcher = new FakeLauncher();
    const planned = await launch(PROFILE, { ...sessionOptions(launcher), dryRun: true });
    const local: InstalledBrowser = {
      name: 'edge',
      channel: 'stable',
      executablePath: 'C:\\fake\\Edge\\msedge.exe',
      version: planned.plan.browser.version,
      engineVersion: planned.plan.browser.version,
      versionSource: 'pe-version-resource',
    };
    const env = await launch(PROFILE, sessionOptions(launcher, { hooks: { launcher, detect: async () => [local] } }));
    try {
      expect(launcher.launched[0]?.spec.executable).toBe(local.executablePath);
      expect(
        env
          .report()
          .toJSON()
          .warnings.some((w) => w.includes('local-install executable')),
      ).toBe(true);
    } finally {
      await env.close();
    }
  });

  it('throws EB_COMPONENT_MISSING (no download) when the pinned browser is neither cached nor installed', async () => {
    const launcher = new FakeLauncher();
    const other: InstalledBrowser = {
      name: 'edge',
      channel: 'stable',
      executablePath: 'C:\\fake\\Edge\\msedge.exe',
      version: '1.0.0.0',
      versionSource: 'pe-version-resource',
    };
    const e = (await launch(
      PROFILE,
      sessionOptions(launcher, { hooks: { launcher, detect: async () => [other] } }),
    ).catch((x: unknown) => x)) as DeviceLabError;
    expect(e.code).toBe('EB_COMPONENT_MISSING');
    expect(e.details.localInstalls).toEqual(['edge 1.0.0.0 (stable) at C:\\fake\\Edge\\msedge.exe']);
    expect(e.details.fix).toMatch(/executablePath/);
    expect(launcher.launched).toHaveLength(0);
    expect(await readdir(dir)).not.toContain('sessions');
  });

  it('closes the session when the signal aborts', async () => {
    const launcher = new FakeLauncher();
    const c = new AbortController();
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, { executablePath: 'C:\\fake\\msedge.exe', signal: c.signal }),
    );
    const root = env.session?.sessionRoot as string;
    c.abort();
    await env.close();
    expect(await exists(root)).toBe(false);
  });

  it('await using closes the environment', async () => {
    const launcher = new FakeLauncher();
    let root = '';
    {
      await using env = await launch(PROFILE, sessionOptions(launcher, { executablePath: 'C:\\fake\\msedge.exe' }));
      root = env.session?.sessionRoot as string;
      expect(await exists(root)).toBe(true);
    }
    expect(await exists(root)).toBe(false);
  });
});
