/**
 * `env.newContext()` (plans/13 §5) through `launch()` with a fake browser process: contexts with their own profile
 * in one browser, their reports, browser-wide differences, refusals, isolation, and `isolation: 'browser'`.
 */
import path from 'node:path';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FullLaunchOptions, launch } from '../src/index.js';
import { FakeLauncher } from './fake-browser.js';
import { cleanEnv, PROFILE, repoRoot, rtxHost, tempDir } from './helpers.js';

const FAKE_EDGE = path.resolve('/fake/msedge.exe');

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

function sessionOptions(launcher: FakeLauncher, extra: FullLaunchOptions = {}): FullLaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    host: rtxHost,
    timeout: 2000,
    executablePath: FAKE_EDGE,
    full: { sessionsDir: path.join(dir, 'sessions'), browsersPath: path.join(dir, 'cache') },
    hooks: { launcher, detect: async () => [], executableVersion: async () => undefined },
    ...extra,
  };
}

const BERLIN = { locale: 'de-DE', timezone: 'Europe/Berlin', display: { ref: 'display/1080p-100pct' } } as const;

describe('env.newContext() (fake browser)', () => {
  it('opens contexts with their own profile in the one browser, each with its own report', async () => {
    const launcher = new FakeLauncher();
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      const berlin = await env.newContext(BERLIN);
      const tokyo = await env.newContext({ locale: 'ja-JP', timezone: 'Asia/Tokyo' });
      expect(launcher.launched).toHaveLength(1);
      const browser = launcher.launched[0];
      expect([...(browser?.contexts.keys() ?? [])]).toEqual(['CTX1', 'CTX2']);
      expect(berlin).toMatchObject({ isolation: 'context', browserContextId: 'CTX1', id: `${env.id}-c1` });

      const doc = berlin.report().toJSON();
      expect(() => AppliedReport.parse(doc)).not.toThrow();
      expect(doc.phase).toBe('session');
      expect(doc.profile.id).toBe(PROFILE);
      expect(doc.profile.layers.some((l) => l.startsWith('override:'))).toBe(true);
      expect(doc.entries.locale).toMatchObject({ status: 'exact', observed: 'de-DE' });
      expect(doc.entries.timezone).toMatchObject({ status: 'exact', observed: 'Europe/Berlin' });
      expect(doc.entries['display.screen']).toMatchObject({ status: 'exact', observed: { width: 1920, height: 1080 } });
      expect(doc.context).toMatchObject({ browserContextId: 'CTX1', isolation: 'context', browserProfile: PROFILE });
      expect(doc.automation.contexts).toEqual({ isolation: 'context', count: 1 });
      expect(tokyo.report().entry('timezone')).toMatchObject({ status: 'exact', observed: 'Asia/Tokyo' });
      // The launch profile's own report is unchanged and records the contexts opened.
      expect(env.report().entry('timezone')).toMatchObject({ status: 'exact', observed: 'America/New_York' });
      expect(env.report().toJSON().automation.contexts).toEqual({ isolation: 'context', count: 2 });

      // Pages of a context get its profile; cookies stay in their context.
      const pa = await berlin.newPage();
      const pb = await tokyo.newPage();
      const cdp = env.session?.cdp;
      if (!cdp) throw new Error('no session');
      await cdp.send('Network.setCookie', { name: 'sid', value: 'berlin', url: 'https://app.test/' }, pa.sessionId);
      const jar = async (sessionId: string) =>
        (await cdp.send<{ cookies: { name: string }[] }>('Network.getCookies', {}, sessionId)).cookies.map(
          (c) => c.name,
        );
      expect(await jar(pa.sessionId)).toEqual(['sid']);
      expect(await jar(pb.sessionId)).toEqual([]);
      expect(
        browser?.received.find((m) => m.sessionId === pb.sessionId && m.method === 'Emulation.setLocaleOverride')
          ?.params,
      ).toEqual({ locale: 'ja-JP' });

      const closed = await berlin.close();
      expect(closed.toJSON().session.endedAt).toBeTypeOf('string');
      expect(browser?.disposed).toEqual(['CTX1']);
    } finally {
      await env.close();
    }
    expect(launcher.launched[0]?.disposed).toEqual(['CTX1', 'CTX2']);
  });

  it('marks the context profile’s per-process values approximate, naming the browser-wide value', async () => {
    const launcher = new FakeLauncher();
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      const context = await env.newContext({ ...BERLIN, browser: { settings: { languages: ['de-DE'] } } });
      const languages = context.report().entry('browser.settings.languages');
      expect(languages).toMatchObject({ status: 'approximate', reason: { code: 'mechanism-limited' } });
      expect(languages?.reason?.detail).toMatch(/browser-wide \(preference:intl\.accept_languages\)/);
      expect(languages?.reason?.detail).toContain(`profile ${PROFILE}`);
      expect(
        context
          .report()
          .toJSON()
          .context?.browserWide.map((d) => d.field),
      ).toContain('browser.settings.languages');
      // `--lang` is the browser's; the page-visible locale is the context's.
      expect(context.report().entry('locale')).toMatchObject({ status: 'exact' });
      expect(context.report().entry('locale')?.note).toMatch(/--lang/);
      await expect(
        env.newContext({ browser: { settings: { languages: ['fr-FR'] } } }, { browserWide: 'refuse' }),
      ).rejects.toMatchObject({ code: 'EB_ENGINE_UNAVAILABLE' });
    } finally {
      await env.close();
    }
  });

  it('opens another profile of the same browser, and refuses one of another browser', async () => {
    const launcher = new FakeLauncher();
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      const other = await env.newContext('win11-26100-edge-rtx5080-1080p');
      expect(other.profile.id).toBe('win11-26100-edge-rtx5080-1080p');
      expect(other.report().toJSON().profile.id).toBe('win11-26100-edge-rtx5080-1080p');
      expect(other.report().entry('display.screen')).toMatchObject({ status: 'exact' });
      await expect(env.newContext('win11-26100-chrome-rtx5070-1080p')).rejects.toMatchObject({
        code: 'EB_ENGINE_UNAVAILABLE',
        message: expect.stringMatching(/browser\.name/),
      });
      expect(launcher.launched[0]?.contexts.size).toBe(1);
    } finally {
      await env.close();
    }
  });

  it("with isolation: 'browser', every context is a browser of its own, closed with the environment", async () => {
    const launcher = new FakeLauncher();
    const env = await launch(PROFILE, sessionOptions(launcher, { isolation: 'browser' }));
    let ownRoot: string | undefined;
    try {
      const context = await env.newContext(BERLIN);
      expect(launcher.launched).toHaveLength(2);
      expect(context).toMatchObject({ isolation: 'browser', browserContextId: undefined });
      ownRoot = context.session?.sessionRoot;
      const doc = context.report().toJSON();
      expect(doc.automation.contexts).toEqual({ isolation: 'browser', count: 1 });
      expect(doc.entries.timezone).toMatchObject({ status: 'exact', observed: 'Europe/Berlin' });
      expect(launcher.launched[1]?.spec.args).toContain('--lang=de-DE');
      expect(launcher.launched[0]?.contexts.size).toBe(0);
    } finally {
      await env.close();
    }
    expect(ownRoot).toBeTypeOf('string');
    for (const b of launcher.launched) {
      expect(b.received.at(-1)?.method).toBe('Browser.close');
    }
  });

  it('throws in a dry run and after close', async () => {
    const dry = await launch(PROFILE, { ...sessionOptions(new FakeLauncher()), dryRun: true });
    await expect(dry.newContext(BERLIN)).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
    const env = await launch(PROFILE, sessionOptions(new FakeLauncher()));
    await env.close();
    await expect(env.newContext(BERLIN)).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });
});
