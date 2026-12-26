/**
 * `env.update(patch)` (plans/09 "Runtime changes during a test") through `launch()`: full mode on a fake browser
 * process (existing and new targets, contexts, refusal of relaunch-only fields, the report history) and lite mode
 * (pages and frames updated in place with the browser's events). No browser is started.
 */
import path from 'node:path';
import { AppliedReport, type ProfileLayer } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DeviceLabError, type FullLaunchOptions, type LaunchOptions, launch } from '../src/index.js';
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

const rejection = async (p: Promise<unknown>): Promise<DeviceLabError> => {
  const e = (await p.then(
    () => undefined,
    (x: unknown) => x,
  )) as DeviceLabError | undefined;
  if (!e) throw new Error('expected a rejection');
  return e;
};

const PARIS: ProfileLayer = {
  theme: { colorScheme: 'dark' },
  devices: { geolocation: { latitude: 48.8566, longitude: 2.3522, accuracy: 10 } },
  network: { shaping: { preset: 'offline' } },
} as ProfileLayer;

describe('env.update() in full mode (fake browser)', () => {
  it('changes values on open pages and workers and pages opened later, reads them back, keeps the history', async () => {
    const launcher = new FakeLauncher();
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      const browser = launcher.launched[0];
      if (!browser) throw new Error('not launched');
      const page = await env.newPage();
      const n = page.sessionId.slice(1);
      const mark = browser.received.length;

      const record = await env.update(PARIS);
      const sent = browser.received.slice(mark);
      const to = (sessionId: string, method: string) =>
        sent.filter((m) => m.sessionId === sessionId && m.method === method).map((m) => m.params);
      expect(to(page.sessionId, 'Emulation.setEmulatedMedia')).toEqual([
        { features: expect.arrayContaining([{ name: 'prefers-color-scheme', value: 'dark' }]) },
      ]);
      expect(to(page.sessionId, 'Emulation.setGeolocationOverride')).toEqual([
        { latitude: 48.8566, longitude: 2.3522, accuracy: 10 },
      ]);
      expect(to(`W${n}`, 'Network.emulateNetworkConditions')).toEqual([
        { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
      ]);

      // The profile: the patch is its runtime layer, and the provenance names it.
      expect(env.profile.value.theme?.colorScheme).toBe('dark');
      expect(env.profile.resolved.layers.at(-1)).toMatchObject({ layer: 'runtime', source: 'runtime:1' });
      expect(env.plan.cdp.some((c) => c.method === 'Emulation.setGeolocationOverride')).toBe(true);
      expect(env.plan.performance).toBeDefined();

      // The history record.
      expect(record).toMatchObject({ seq: 1, source: 'runtime:1', label: 'runtime update 1', patch: PARIS });
      expect(record.changes).toEqual(
        expect.arrayContaining([
          { field: 'theme.colorScheme', from: 'light', to: 'dark' },
          { field: 'network.shaping', from: undefined, to: { preset: 'offline' } },
        ]),
      );
      expect(record.entries).toEqual(
        expect.arrayContaining(['theme.colorScheme', 'devices.geolocation', 'network.shaping']),
      );
      expect(record.targets).toBeGreaterThanOrEqual(2);

      // The report: new values with the update's read-back evidence, and the history.
      const report = env.report();
      const doc = report.toJSON();
      expect(() => AppliedReport.parse(doc)).not.toThrow();
      expect(report.entry('theme.colorScheme')).toMatchObject({
        status: 'exact',
        observed: 'dark',
        source: 'runtime update 1',
      });
      expect(report.entry('devices.geolocation')).toMatchObject({
        status: 'exact',
        observed: { latitude: 48.8566, longitude: 2.3522, accuracy: 10 },
      });
      expect(report.entry('network.shaping')).toMatchObject({ status: 'exact', observed: { online: false } });
      const ids = new Set(doc.evidence.map((r) => r.id));
      for (const id of record.evidence ?? []) expect(ids.has(id)).toBe(true);
      expect(report.entry('theme.colorScheme')?.evidence?.every((id) => record.evidence?.includes(id))).toBe(true);
      expect(doc.profile.layers.at(-1)).toBe('runtime:runtime:1');
      expect(report.runtimeUpdates()).toEqual([record]);

      // A page opened later starts with the new values.
      const later = await env.newPage();
      expect(
        browser.received.find((m) => m.sessionId === later.sessionId && m.method === 'Emulation.setEmulatedMedia')
          ?.params,
      ).toEqual({ features: expect.arrayContaining([{ name: 'prefers-color-scheme', value: 'dark' }]) });

      // A second update: the next runtime layer; an update that changes nothing is still recorded.
      const second = await env.update({ theme: { colorScheme: 'light' } } as ProfileLayer);
      expect(second).toMatchObject({ seq: 2, source: 'runtime:2' });
      expect(env.report().entry('theme.colorScheme')).toMatchObject({ status: 'exact', observed: 'light' });
      const third = await env.update({ theme: { colorScheme: 'light' } } as ProfileLayer);
      expect(third).toMatchObject({ seq: 3, changes: [], entries: [], mechanisms: [] });
      expect(
        env
          .report()
          .runtimeUpdates()
          .map((u) => u.seq),
      ).toEqual([1, 2, 3]);
    } finally {
      await env.close();
    }
    // The final report keeps the history.
    expect((await env.close()).runtimeUpdates()).toHaveLength(3);
  });

  it('refuses fields that need a relaunch, naming them, and changes nothing', async () => {
    const launcher = new FakeLauncher();
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      const browser = launcher.launched[0];
      if (!browser) throw new Error('not launched');
      const mark = browser.received.length;
      const e = await rejection(
        env.update({
          locale: 'de-DE',
          cpu: { hardwareConcurrency: 4 },
          theme: { colorScheme: 'dark' },
        } as ProfileLayer),
      );
      expect(e.code).toBe('EB_PROFILE_INVALID');
      expect(e.reason).toBe('RUNTIME_FIELD');
      expect(e.message).toContain('locale');
      expect(e.message).toContain('cpu.hardwareConcurrency');
      expect(e.message).not.toContain('theme.colorScheme,');
      expect((e.details as { refused: string[] }).refused.sort()).toEqual(['cpu.hardwareConcurrency', 'locale']);
      expect((e.details as { fix: string }).fix).toMatch(/launch\(\) overrides/);
      expect(browser.received.length).toBe(mark);
      expect(env.profile.value.theme?.colorScheme).toBe('light');
      expect(env.report().runtimeUpdates()).toEqual([]);
      expect(env.report().toJSON().runtimeUpdates).toBeUndefined();
    } finally {
      await env.close();
    }
    await expect(env.update(PARIS)).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });

  it('reaches open contexts, and contexts opened later start with the update', async () => {
    const launcher = new FakeLauncher();
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      const browser = launcher.launched[0];
      if (!browser) throw new Error('not launched');
      const berlin = await env.newContext({ timezone: 'Europe/Berlin' } as ProfileLayer);
      const berlinPage = await berlin.newPage();
      await env.update({ timezone: 'Asia/Tokyo' } as ProfileLayer);
      expect(
        browser.received
          .filter((m) => m.sessionId === berlinPage.sessionId && m.method === 'Emulation.setTimezoneOverride')
          .map((m) => m.params),
      ).toEqual([{ timezoneId: 'Europe/Berlin' }, { timezoneId: 'Asia/Tokyo' }]);
      expect(berlin.report().entry('timezone')).toMatchObject({ status: 'exact', observed: 'Asia/Tokyo' });
      expect(berlin.report().runtimeUpdates()).toHaveLength(1);
      expect(berlin.profile.resolved.layers.at(-1)).toMatchObject({ layer: 'runtime' });
      expect(env.report().entry('timezone')).toMatchObject({ status: 'exact', observed: 'Asia/Tokyo' });

      // A context's own update stays in the context.
      const envPage = await env.newPage();
      const mark = browser.received.length;
      await berlin.update({ theme: { colorScheme: 'dark' } } as ProfileLayer);
      expect(browser.received.slice(mark).some((m) => m.sessionId === envPage.sessionId)).toBe(false);
      expect(berlin.report().entry('theme.colorScheme')).toMatchObject({ status: 'exact', observed: 'dark' });
      expect(env.report().entry('theme.colorScheme')).toMatchObject({ observed: 'light' });
      expect(env.report().runtimeUpdates()).toHaveLength(1);

      const later = await env.newContext({ timezone: 'Europe/Paris' } as ProfileLayer);
      expect(later.profile.value.timezone).toBe('Asia/Tokyo');
      expect(later.report().entry('timezone')).toMatchObject({ status: 'exact', observed: 'Asia/Tokyo' });
    } finally {
      await env.close();
    }
  });

  it('is refused in a dry run', async () => {
    const env = await launch(PROFILE, { cwd: repoRoot, env: cleanEnv(), config: false, dryRun: true });
    await expect(env.update(PARIS)).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });
});

const lite = (extra: LaunchOptions = {}): LaunchOptions & { engine: 'lite' } => ({
  cwd: repoRoot,
  env: cleanEnv(),
  config: false,
  ...extra,
  engine: 'lite',
});

describe('env.update() in lite mode', () => {
  it('updates every page and frame window with the browser events and reads the values back', async () => {
    const env = await launch(PROFILE, lite());
    try {
      const { page } = await env.newPage(`<iframe width="400" height="200"></iframe><script>
        window.events = [];
        const mq = matchMedia('(prefers-color-scheme: dark)');
        mq.addEventListener('change', (e) => events.push('page:' + e.matches));
        frames[0].matchMedia('(prefers-color-scheme: dark)').onchange = (e) => events.push('frame:' + e.matches);
        addEventListener('languagechange', () => events.push('languagechange'));
      </script>`);
      const record = await env.update({
        theme: { colorScheme: 'dark' },
        timezone: 'Asia/Tokyo',
        browser: { settings: { languages: ['de-DE', 'en-US'] } },
      } as ProfileLayer);
      const seen = await page.evaluate(() => {
        const w = window as unknown as { events: string[] };
        const frame = document.querySelector('iframe')?.contentWindow as Window;
        return {
          events: w.events,
          dark: matchMedia('(prefers-color-scheme: dark)').matches,
          frameDark: frame.matchMedia('(prefers-color-scheme: dark)').matches,
          frameWidth: frame.innerWidth,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          frameTimeZone: new (frame as unknown as typeof globalThis).Intl.DateTimeFormat().resolvedOptions().timeZone,
          offset: new Date(0).getTimezoneOffset(),
          languages: [...navigator.languages],
        };
      });
      expect(seen).toEqual({
        // Window by window (the page, then its frame), each in the order resize, media queries, languagechange.
        events: ['page:true', 'languagechange', 'frame:true'],
        dark: true,
        frameDark: true,
        frameWidth: 400,
        timeZone: 'Asia/Tokyo',
        frameTimeZone: 'Asia/Tokyo',
        offset: -540,
        languages: ['de-DE', 'en-US'],
      });
      expect(record).toMatchObject({ seq: 1, source: 'runtime:1', targets: 2 });
      expect(record.entries).toEqual(['browser.settings.languages', 'theme.colorScheme', 'timezone']);
      expect(record.mechanisms.every((m) => m.startsWith('lite:'))).toBe(true);
      const report = env.report();
      expect(() => AppliedReport.parse(report.toJSON())).not.toThrow();
      expect(report.entry('timezone')).toMatchObject({
        status: 'exact',
        observed: 'Asia/Tokyo',
        source: 'runtime update 1',
      });
      expect(report.entry('browser.settings.languages')).toMatchObject({
        status: 'exact',
        observed: ['de-DE', 'en-US'],
      });
      expect(report.entry('theme.colorScheme')).toMatchObject({ observed: 'dark' });
      expect(report.runtimeUpdates()).toEqual([record]);

      // A page opened afterwards starts with the new values.
      const second = await env.newPage();
      expect(await second.page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
    } finally {
      await env.close();
    }
  });

  it('records fields lite has no mechanism for, and refuses relaunch-only fields', async () => {
    const env = await launch(PROFILE, lite());
    try {
      const record = await env.update({ network: { shaping: { preset: 'offline' } } } as ProfileLayer);
      expect(record.entries).toEqual(['network.shaping.preset']);
      expect(record.warnings?.[0]).toMatch(/network\.shaping\.preset has no lite mechanism/);
      expect(env.report().entry('network.shaping.preset')).toMatchObject({
        status: 'unsupported',
        requested: 'offline',
      });
      const e = await rejection(env.update({ locale: 'fr-FR' } as ProfileLayer));
      expect(e).toMatchObject({ code: 'EB_PROFILE_INVALID', reason: 'RUNTIME_FIELD' });
      expect(e.message).toContain('locale');
      expect(env.report().runtimeUpdates()).toHaveLength(1);
    } finally {
      await env.close();
    }
  });
});
