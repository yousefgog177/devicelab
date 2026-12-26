/**
 * Browser contexts (plans/13 §5): the per-context / per-process split of a context profile's plan, and contexts of a
 * session on the fake browser (creation, per-context init, browser-wide differences, refusals, isolation, teardown).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planLaunch } from '../src/plan/index.js';
import { splitContextPlan } from '../src/session/contexts.js';
import { type FullSession, startSession } from '../src/session/lifecycle.js';
import type { FullProfile } from '../src/types.js';
import { type FakeBrowser, FakeLauncher } from './fake-browser.js';
import { win11EdgeProfile, windowsHostOther } from './fixtures.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-context-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const planFor = (overrides: Partial<FullProfile> = {}) =>
  planLaunch(win11EdgeProfile(overrides), { host: windowsHostOther });

/** A second profile that differs only in per-context fields: locale, time zone, screen, colour scheme. */
const berlin = (extra: Partial<FullProfile> = {}): Partial<FullProfile> => ({
  id: 'context-berlin-1080p',
  locale: 'de-DE',
  timezone: 'Europe/Berlin',
  display: {
    width: 1920,
    height: 1080,
    scaleFactor: 1,
    availWidth: 1920,
    availHeight: 1032,
    colorDepth: 24,
    gamut: 'srgb',
    viewport: { width: 1920, height: 940 },
  },
  theme: { colorScheme: 'light', reducedMotion: false },
  ...extra,
});

async function withSession<T>(
  fn: (session: FullSession, browser: FakeBrowser) => Promise<T>,
  launcher = new FakeLauncher(),
): Promise<T> {
  const session = await startSession(planFor(), {
    executablePath: 'C:\\fake\\msedge.exe',
    launcher,
    sessionsDir: dir,
    timeoutMs: 2000,
  });
  const browser = launcher.launched[0];
  if (!browser) throw new Error('not launched');
  try {
    return await fn(session, browser);
  } finally {
    await session.close();
  }
}

const tagged = (browser: FakeBrowser) =>
  browser.received.map((m) => (m.sessionId ? `${m.sessionId}:${m.method}` : m.method));

describe('splitContextPlan (plans/13 §5.2)', () => {
  it('keeps per-target values per context and notes the browser-wide side of a per-context field', () => {
    const split = splitContextPlan(planFor(), planFor(berlin()));
    expect(split.incompatible).toEqual([]);
    const approximate = split.browserWide.filter((d) => d.effect === 'approximate').map((d) => d.field);
    for (const field of ['locale', 'timezone', 'display.screen', 'display.scaleFactor', 'theme.colorScheme']) {
      expect(approximate, field).not.toContain(field);
    }
    // Emulation.setLocaleOverride is per target; --lang (browser UI language) is the browser's.
    expect(split.browserWide.find((d) => d.field === 'locale')).toMatchObject({
      effect: 'note',
      via: 'switch:--lang',
      context: 'de-DE',
      browser: 'en-GB',
    });
    // The context sends its own per-target commands and its permissions (with its context id at run time).
    const methods = split.cdp.map((c) => c.method);
    expect(methods).toContain('Emulation.setLocaleOverride');
    expect(methods).toContain('Emulation.setTimezoneOverride');
    expect(methods).toContain('Browser.setPermission');
    expect(split.cdp.find((c) => c.method === 'Emulation.setTimezoneOverride')?.params).toEqual({
      timezoneId: 'Europe/Berlin',
    });
  });

  it('marks per-process values that differ, naming the browser-wide value', () => {
    const split = splitContextPlan(
      planFor(),
      planFor(
        berlin({
          browser: {
            ...win11EdgeProfile().browser,
            settings: { ...win11EdgeProfile().browser.settings, languages: ['de-DE'] },
          },
          network: { ...win11EdgeProfile().network, tls: { minVersion: '1.2', maxVersion: '1.2' } },
          display: { ...berlin().display, gamut: 'p3' },
        }),
      ),
    );
    const byField = new Map(split.browserWide.map((d) => [d.field, d]));
    expect(byField.get('browser.settings.languages')).toMatchObject({
      effect: 'approximate',
      via: 'preference:intl.accept_languages',
      browser: 'en-GB,en',
    });
    expect(byField.get('browser.settings.languages')?.detail).toMatch(/browser-wide .*"en-GB,en"/);
    expect(byField.get('display.gamut')).toMatchObject({ effect: 'approximate', via: 'switch:--force-color-profile' });
    const tls = split.browserWide.filter((d) => d.field.startsWith('network.tls.'));
    expect(tls.length).toBeGreaterThan(0);
    expect(tls.every((d) => d.effect === 'approximate')).toBe(true);
    expect(tls.map((d) => d.via).join(' ')).toMatch(/--ssl-version-m(in|ax)/);
  });

  it('refuses another browser, version, channel or build: one process cannot be another browser', () => {
    const chrome = planLaunch(win11EdgeProfile({ browser: { ...win11EdgeProfile().browser, name: 'chrome' } }), {
      host: windowsHostOther,
    });
    const split = splitContextPlan(planFor(), chrome);
    expect(split.incompatible.map((i) => i.field)).toContain('browser.name');
    expect(split.incompatible.find((i) => i.field === 'browser.name')).toMatchObject({
      context: 'chrome',
      browser: 'edge',
    });
  });

  it('gives a proxy server and bypass list to the context; a PAC script stays browser-wide', () => {
    const proxied = splitContextPlan(
      planFor(),
      planFor({
        network: {
          ...win11EdgeProfile().network,
          proxy: { server: 'http://proxy.lab.test:3128', bypass: ['localhost'] },
        },
      }),
    );
    expect(proxied.proxy).toEqual({ server: 'http://proxy.lab.test:3128', bypassList: 'localhost' });
    expect(proxied.browserWide.find((d) => d.field === 'network.proxy')).toBeUndefined();
    const pac = splitContextPlan(
      planFor(),
      planFor({ network: { ...win11EdgeProfile().network, proxy: { pac: 'http://pac.lab.test/proxy.pac' } } }),
    );
    expect(pac.proxy).toBeUndefined();
    expect(pac.browserWide.find((d) => d.field === 'network.proxy')).toMatchObject({
      effect: 'approximate',
      browser: null,
    });
  });

  it('lists the launch profile’s browser-wide settings a context profile does not set as inherited', () => {
    const { network: _network, ...withoutNetwork } = win11EdgeProfile();
    const bare = planLaunch(withoutNetwork, { host: windowsHostOther });
    const split = splitContextPlan(planFor(), bare);
    expect(split.inherited.some((x) => x.field.startsWith('network.'))).toBe(true);
    expect(split.browserWide.filter((d) => d.field.startsWith('network.'))).toEqual([]);
  });
});

describe('FullSession.newContext (fake browser)', () => {
  it('creates a browser context whose pages get the context profile before they run, and reads it back', async () => {
    await withSession(async (session, browser) => {
      const context = await session.newContext(planFor(berlin()));
      expect(browser.received.find((m) => m.method === 'Target.createBrowserContext')?.params).toEqual({
        disposeOnDetach: true,
      });
      const id = context.browserContextId;
      expect(id).toBe('CTX1');
      // The probe page was created in the context, got the context's overrides before resuming, and was closed.
      const create = browser.received.filter((m) => m.method === 'Target.createTarget');
      expect(create.at(-1)?.params).toEqual({ url: 'about:blank', browserContextId: id });
      const methods = tagged(browser);
      const resume = methods.indexOf('S2:Runtime.runIfWaitingForDebugger');
      expect(resume).toBeGreaterThan(0);
      const tz = browser.received.find(
        (m) => m.sessionId === 'S2' && m.method === 'Emulation.setTimezoneOverride',
      )?.params;
      expect(tz).toEqual({ timezoneId: 'Europe/Berlin' });
      expect(methods.indexOf('S2:Emulation.setTimezoneOverride')).toBeLessThan(resume);
      expect(methods).toContain('Target.closeTarget');
      // Its worker and iframe got the context's commands too; permissions were set for the context only.
      expect(context.initResults.some((r) => r.targetType === 'iframe' && r.status === 'ok')).toBe(true);
      expect(context.initResults.some((r) => r.targetType === 'worker')).toBe(true);
      expect(browser.permissions.get(`${id}|*|geolocation`)).toBe('granted');
      expect(browser.permissions.get('DEFAULT|*|geolocation')).toBe('granted');

      const report = context.report();
      expect(() => AppliedReport.parse(report)).not.toThrow();
      expect(report.profile.id).toBe('context-berlin-1080p');
      expect(report.session.id).toBe(`${session.id}-c1`);
      for (const [field, observed] of [
        ['locale', 'de-DE'],
        ['timezone', 'Europe/Berlin'],
        ['theme.colorScheme', 'light'],
      ] as const) {
        expect(report.entries[field], field).toMatchObject({ status: 'exact', observed, verifiedBy: ['probe'] });
      }
      expect(report.entries['display.screen']).toMatchObject({
        status: 'exact',
        observed: { width: 1920, height: 1080 },
      });
      expect(report.entries.locale?.note).toMatch(/--lang.*"en-GB"/);
      expect(report.context).toMatchObject({
        browserContextId: id,
        isolation: 'context',
        browserProfile: 'win11-edge-stable-rtx5070ti-1440p',
      });
      expect(report.automation.contexts).toEqual({ isolation: 'context', count: 1 });
      expect(report.init?.every((r) => r.targetId === 'browser' || r.targetId !== 'T1')).toBe(true);

      // The session's own report and pages are unchanged; a default page still gets the launch profile.
      expect(session.report().entries.timezone).toMatchObject({ status: 'exact', observed: 'Europe/London' });
      expect(session.report().automation.contexts).toEqual({ isolation: 'context', count: 1 });
      const page = await session.newPage();
      expect(
        browser.received.find((m) => m.sessionId === page.sessionId && m.method === 'Emulation.setTimezoneOverride')
          ?.params,
      ).toEqual({ timezoneId: 'Europe/London' });
      expect(session.pageSessions.has(page.sessionId)).toBe(true);
      const cpage = await context.newPage();
      expect(context.pageSessions.has(cpage.sessionId)).toBe(true);
      expect(session.pageSessions.has(cpage.sessionId)).toBe(false);
      expect(
        browser.received.find((m) => m.sessionId === cpage.sessionId && m.method === 'Emulation.setLocaleOverride')
          ?.params,
      ).toEqual({ locale: 'de-DE' });

      const closed = await context.close();
      expect(browser.disposed).toEqual([id]);
      expect(closed.session.endedAt).toBeTypeOf('string');
      expect(session.contexts).toEqual([]);
      expect(await context.close()).toBe(closed);
    });
  });

  it('reports browser-wide differences as approximate / mechanism-limited, even when a read-back matched', async () => {
    await withSession(async (session) => {
      const profile = berlin({
        browser: {
          ...win11EdgeProfile().browser,
          settings: { ...win11EdgeProfile().browser.settings, languages: ['de-DE'] },
        },
        display: { ...berlin().display, gamut: 'p3' },
      });
      const context = await session.newContext(planFor(profile));
      const report = context.report();
      expect(report.entries['browser.settings.languages']).toMatchObject({
        status: 'approximate',
        reason: { code: 'mechanism-limited' },
      });
      expect(report.entries['browser.settings.languages']?.reason?.detail).toMatch(
        /browser-wide \(preference:intl\.accept_languages\).*"en-GB,en"/,
      );
      expect(report.entries['display.gamut']).toMatchObject({
        status: 'approximate',
        reason: { code: 'mechanism-limited' },
      });
      expect(report.context?.browserWide.map((d) => d.field)).toEqual(
        expect.arrayContaining(['browser.settings.languages', 'display.gamut']),
      );
      // Per-context values are still verified by the context's read-back.
      expect(report.entries.timezone?.status).toBe('exact');
    });
  });

  it('refuses a context it cannot host, without creating one', async () => {
    await withSession(async (session, browser) => {
      const chrome = planLaunch(win11EdgeProfile({ browser: { ...win11EdgeProfile().browser, name: 'chrome' } }), {
        host: windowsHostOther,
      });
      await expect(session.newContext(chrome)).rejects.toMatchObject({
        code: 'EB_ENGINE_UNAVAILABLE',
        message: expect.stringMatching(/browser\.name: .*launch that profile in its own browser/),
      });
      const languages = planFor(
        berlin({
          browser: {
            ...win11EdgeProfile().browser,
            settings: { ...win11EdgeProfile().browser.settings, languages: ['de-DE'] },
          },
        }),
      );
      await expect(session.newContext(languages, { browserWide: 'refuse' })).rejects.toMatchObject({
        code: 'EB_ENGINE_UNAVAILABLE',
        message: expect.stringMatching(/browser\.settings\.languages/),
      });
      // Only per-context differences: `refuse` opens it.
      const ok = await session.newContext(planFor(berlin()), { browserWide: 'refuse' });
      expect(browser.received.filter((m) => m.method === 'Target.createBrowserContext')).toHaveLength(1);
      await ok.close();
    });
  });

  it('isolates cookies and permissions between contexts, and disposes open contexts on session close', async () => {
    const launcher = new FakeLauncher();
    let browser: FakeBrowser | undefined;
    await withSession(async (session, b) => {
      browser = b;
      const a = await session.newContext(planFor(berlin()));
      const other = await session.newContext(
        planFor(berlin({ id: 'context-tokyo', timezone: 'Asia/Tokyo', permissions: { geolocation: 'denied' } })),
      );
      expect(a.browserContextId).not.toBe(other.browserContextId);
      const pa = await a.newPage();
      const pb = await other.newPage();
      await session.cdp.send('Network.setCookie', { name: 'sid', value: 'a', url: 'https://app.test/' }, pa.sessionId);
      const inA = await session.cdp.send<{ cookies: { name: string }[] }>('Network.getCookies', {}, pa.sessionId);
      const inB = await session.cdp.send<{ cookies: { name: string }[] }>('Network.getCookies', {}, pb.sessionId);
      expect(inA.cookies.map((c) => c.name)).toEqual(['sid']);
      expect(inB.cookies).toEqual([]);
      // Each context's permissions read back its own values.
      expect(b.permissions.get(`${a.browserContextId}|*|geolocation`)).toBe('granted');
      expect(b.permissions.get(`${other.browserContextId}|*|geolocation`)).toBe('denied');
      expect(other.report().entries.timezone).toMatchObject({ status: 'exact', observed: 'Asia/Tokyo' });
      expect(a.report().entries.timezone).toMatchObject({ status: 'exact', observed: 'Europe/Berlin' });
      expect(session.contexts).toHaveLength(2);
      expect(session.report().automation.contexts).toEqual({ isolation: 'context', count: 2 });
    }, launcher);
    expect(browser?.disposed.sort()).toEqual(['CTX1', 'CTX2']);
    expect(tagged(browser as FakeBrowser).at(-1)).toBe('Browser.close');
  });

  it('creates the context with its proxy server', async () => {
    await withSession(async (session, browser) => {
      const context = await session.newContext(
        planFor(
          berlin({ network: { ...win11EdgeProfile().network, proxy: { server: 'http://proxy.lab.test:3128' } } }),
        ),
      );
      expect(browser.received.find((m) => m.method === 'Target.createBrowserContext')?.params).toEqual({
        disposeOnDetach: true,
        proxyServer: 'http://proxy.lab.test:3128',
      });
      expect(context.report().context?.proxy).toEqual({ server: 'http://proxy.lab.test:3128' });
      expect(context.report().entries['network.proxy']?.mechanismDetail).toBe(
        'cdp:Target.createBrowserContext(proxyServer, proxyBypassList)',
      );
    });
  });

  it('disposes the context when its setup fails, and throws after the session closed', async () => {
    const launcher = new FakeLauncher({ failMethods: ['Browser.setPermission'] });
    const session = await startSession(planFor(), {
      executablePath: 'C:\\fake\\msedge.exe',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    // A failing context-scoped browser command is recorded, not thrown (as at launch).
    const context = await session.newContext(planFor(berlin()));
    expect(
      context.initResults.filter((r) => r.method === 'Browser.setPermission').every((r) => r.status === 'error'),
    ).toBe(true);
    expect(context.report().entries['permissions.geolocation']).toMatchObject({
      status: 'approximate',
      reason: { code: 'not-applied' },
    });
    await session.close();
    expect(launcher.launched[0]?.disposed).toEqual(['CTX1']);
    await expect(session.newContext(planFor(berlin()))).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });
});
