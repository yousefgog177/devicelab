/**
 * Runtime updates (plans/03 section 3 "Runtime overrides"): `FullSession.update` and `FullContext.update` on the fake
 * browser. The new plan's commands for the changed fields reach the browser target and every page, iframe and worker
 * already attached, targets attached later get them through the init path, and the changed entries are read back.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planLaunch } from '../src/plan/index.js';
import { type FullSession, startSession } from '../src/session/lifecycle.js';
import { changedFieldMatcher, LIVE_METHODS, runtimeCommandDiff } from '../src/session/runtime.js';
import type { CdpCommandSpec, FullProfile } from '../src/types.js';
import { type FakeBrowser, FakeLauncher } from './fake-browser.js';
import { win11EdgeProfile, windowsHostOther } from './fixtures.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-runtime-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const planFor = (overrides: Partial<FullProfile> = {}) =>
  planLaunch(win11EdgeProfile(overrides), { host: windowsHostOther });

async function withSession<T>(fn: (session: FullSession, browser: FakeBrowser) => Promise<T>): Promise<T> {
  const launcher = new FakeLauncher();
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

const cmd = (method: string, params: Record<string, unknown>, fields: string[]): CdpCommandSpec => ({
  method,
  params,
  target: 'page',
  fields,
  phase: 'launch',
});

describe('runtimeCommandDiff', () => {
  it('sends the changed live commands, undoes removed ones, and keeps init scripts for new targets', () => {
    const before = [
      cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, [
        'theme.colorScheme',
      ]),
      cmd('Emulation.setGeolocationOverride', { latitude: 1, longitude: 2, accuracy: 50 }, ['devices.geolocation']),
      cmd('Emulation.setTimezoneOverride', { timezoneId: 'Europe/London' }, ['timezone']),
    ];
    const after = [
      cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, [
        'theme.colorScheme',
      ]),
      cmd('Emulation.setTimezoneOverride', { timezoneId: 'Europe/London' }, ['timezone']),
      cmd('Page.addScriptToEvaluateOnNewDocument', { source: '/* battery */' }, ['devices.battery']),
    ];
    const diff = runtimeCommandDiff(before, after, [
      'theme.colorScheme',
      'devices.geolocation',
      'devices.battery.level',
    ]);
    expect(diff.send.map((c) => [c.method, c.params])).toEqual([
      ['Emulation.clearGeolocationOverride', {}],
      ['Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }],
    ]);
    // The time zone did not change: its command is not repeated.
    expect(diff.notLive.map((c) => c.method)).toEqual(['Page.addScriptToEvaluateOnNewDocument']);
    expect(LIVE_METHODS.has('Network.emulateNetworkConditions')).toBe(true);
  });

  it('matches changed leaf paths to entry fields both ways', () => {
    const affected = changedFieldMatcher(['devices.geolocation.latitude', 'permissions']);
    expect(affected('devices.geolocation')).toBe(true);
    expect(affected('permissions.notifications')).toBe(true);
    expect(affected('devices.battery')).toBe(false);
    expect(affected('devices.geolocationX')).toBe(false);
  });

  it('turns a sensor override off before enabling it with other metadata', () => {
    const before = [
      cmd('Emulation.setSensorOverrideEnabled', { enabled: true, type: 'gyroscope' }, ['devices.sensors.gyroscope']),
    ];
    const after = [
      cmd('Emulation.setSensorOverrideEnabled', { enabled: true, type: 'gyroscope', metadata: { available: false } }, [
        'devices.sensors.gyroscope',
      ]),
    ];
    const diff = runtimeCommandDiff(before, after, ['devices.sensors.gyroscope.available']);
    expect(diff.send.map((c) => c.params)).toEqual([
      { enabled: false, type: 'gyroscope' },
      { enabled: true, type: 'gyroscope', metadata: { available: false } },
    ]);
  });
});

describe('FullSession.update (fake browser)', () => {
  it('applies the changed fields to every existing page, iframe and worker, and to targets opened later', async () => {
    await withSession(async (session, browser) => {
      const page = await session.newPage();
      const n = page.sessionId.slice(1);
      const mark = browser.received.length;
      const next = planFor({
        theme: { colorScheme: 'light', reducedMotion: false },
        devices: { geolocation: { latitude: 48.8566, longitude: 2.3522, accuracy: 10 }, battery: { level: 0.5 } },
        network: {
          protocols: { http2: true, http3: 'off' },
          tls: { minVersion: '1.0', maxVersion: '1.3', postQuantumKeyAgreement: 'off', encryptedClientHello: 'on' },
          dns: { map: { 'app.test': '127.0.0.1' }, dnsOverHttps: 'off' },
          shaping: { preset: 'offline' },
        },
      });
      const result = await session.update(next, [
        'theme.colorScheme',
        'devices.geolocation.latitude',
        'devices.geolocation.longitude',
        'devices.geolocation.accuracy',
        'network.shaping',
      ]);
      const sent = browser.received.slice(mark);
      const to = (sessionId: string, method: string) =>
        sent.filter((m) => m.sessionId === sessionId && m.method === method).map((m) => m.params);
      // The open page, its out-of-process iframe and its worker.
      const light = { features: expect.arrayContaining([{ name: 'prefers-color-scheme', value: 'light' }]) };
      expect(to(`S${n}`, 'Emulation.setEmulatedMedia')).toEqual([light]);
      expect(to(`I${n}`, 'Emulation.setEmulatedMedia')).toEqual([light]);
      expect(to(`S${n}`, 'Emulation.setGeolocationOverride')).toEqual([
        { latitude: 48.8566, longitude: 2.3522, accuracy: 10 },
      ]);
      const offline = { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
      for (const s of [`S${n}`, `I${n}`, `W${n}`]) expect(to(s, 'Network.emulateNetworkConditions')).toEqual([offline]);
      // Unchanged fields are not sent again.
      expect(to(`S${n}`, 'Emulation.setTimezoneOverride')).toEqual([]);
      // Workers have no Emulation domain: recorded, not sent as a failure of the page.
      expect(result.sent.some((r) => r.targetType === 'worker' && r.status === 'unsupported')).toBe(true);
      expect(result.targets).toBeGreaterThanOrEqual(3);
      expect(result.mechanisms).toEqual(
        expect.arrayContaining([
          'cdp:Emulation.setEmulatedMedia',
          'cdp:Emulation.setGeolocationOverride',
          'cdp:Network.emulateNetworkConditions',
        ]),
      );
      expect(session.plan).toBe(next);

      // The read-back in a fresh page: new values, with evidence.
      const report = session.report();
      expect(() => AppliedReport.parse(report)).not.toThrow();
      expect(report.entries['theme.colorScheme']).toMatchObject({ status: 'exact', observed: 'light' });
      expect(report.entries['devices.geolocation']).toMatchObject({ status: 'exact' });
      expect(report.entries['network.shaping']).toMatchObject({ status: 'exact', observed: { online: false } });
      for (const f of ['theme.colorScheme', 'devices.geolocation', 'network.shaping']) {
        const ids = report.entries[f]?.evidence ?? [];
        expect(ids.length, f).toBeGreaterThan(0);
        expect(
          ids.every((id) => result.evidence.includes(id)),
          f,
        ).toBe(true);
      }
      // Entries of unchanged fields keep their launch read-back.
      expect(report.entries.timezone).toMatchObject({ status: 'exact', observed: 'Europe/London' });
      expect(new Set(report.evidence.map((r) => r.id)).size).toBe(report.evidence.length);

      // A page opened after the update gets the new values while paused, through the init path.
      const later = await session.newPage();
      const applied = browser.received.filter((m) => m.sessionId === later.sessionId);
      expect(applied.find((m) => m.method === 'Emulation.setEmulatedMedia')?.params).toEqual(light);
      expect(applied.find((m) => m.method === 'Network.emulateNetworkConditions')?.params).toEqual(offline);
    });
  });

  it('undoes a value the profile no longer sets', async () => {
    await withSession(async (session, browser) => {
      await session.newPage();
      const mark = browser.received.length;
      const { devices: _gone, ...rest } = win11EdgeProfile();
      const next = planLaunch({ ...rest, devices: { battery: { level: 0.5 } } }, { host: windowsHostOther });
      await session.update(next, ['devices.geolocation']);
      const methods = browser.received.slice(mark).map((m) => m.method);
      expect(methods).toContain('Emulation.clearGeolocationOverride');
      expect(session.report().entries['devices.geolocation']).toBeUndefined();
    });
  });

  it('updates a browser context: its targets only, permissions with its browserContextId', async () => {
    await withSession(async (session, browser) => {
      const context = await session.newContext(planFor({ id: 'ctx', timezone: 'Europe/Berlin' }));
      const own = await context.newPage();
      const outside = await session.newPage();
      const mark = browser.received.length;
      const next = planFor({
        id: 'ctx',
        timezone: 'Asia/Tokyo',
        permissions: { geolocation: 'denied', notifications: 'denied' },
      });
      const result = await context.update(next, ['timezone', 'permissions.geolocation']);
      const sent = browser.received.slice(mark);
      expect(
        sent.filter((m) => m.method === 'Emulation.setTimezoneOverride' && m.sessionId === own.sessionId),
      ).toHaveLength(1);
      expect(sent.some((m) => m.sessionId === outside.sessionId)).toBe(false);
      expect(
        sent.find((m) => m.method === 'Browser.setPermission' && !m.params.origin && !m.sessionId)?.params,
      ).toEqual({ permission: { name: 'geolocation' }, setting: 'denied', browserContextId: context.browserContextId });
      expect(result.entries).toEqual(expect.arrayContaining(['timezone', 'permissions.geolocation']));
      const report = context.report();
      expect(report.entries.timezone).toMatchObject({ status: 'exact', observed: 'Asia/Tokyo' });
      // The probe origin's earlier geolocation grant is reset to the planned state before reading permissions.
      expect(report.entries['permissions.geolocation']).toMatchObject({ status: 'exact', observed: 'denied' });
      expect(context.plan).toBe(next);
      // The default context keeps its own values.
      expect(session.report().entries.timezone).toMatchObject({ observed: 'Europe/London' });
    });
  });
});
