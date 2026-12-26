/**
 * Lite's device, permission, network and privacy APIs (device-plan.ts, devices.ts): values from the profile in every
 * window and frame, gated per browser version, runtime updates with the events browsers fire, the offline preset in
 * lite's fetch, and the statuses and read-back evidence of the applied report.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { applyRuntimeUpdate } from '@devicelab/profiles';
import type { ProfileLayer } from '@devicelab/schema';
import {
  batteryValues,
  chromiumLayoutMap,
  findKeyboardLayout,
  networkInformationValues,
  shapingLink,
} from '@devicelab/surface';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, derivePlatform } from '../src/index.js';
import { resolveWithDevices as resolveWith, targetProfile } from './fixtures.js';

// biome-ignore lint/suspicious/noExplicitAny: page globals the DOM typings do not declare (sensors, getBattery, ...)
type PageApi = any;

const DEVICES = {
  devices: {
    geolocation: { latitude: 52.52, longitude: 13.405 },
    battery: { level: 0.42, charging: false, dischargingTime: 5400 },
    gamepads: ['gamepad/xbox-series'],
    sensors: {
      accelerometer: { available: true, readings: { x: 0.123, y: 9.81, z: -0.06 } },
      gyroscope: { available: false },
      'relative-orientation': { available: true, readings: { x: 0, y: 0, z: 0.6, w: 0.8 } },
    },
    cameras: ['camera/integrated-hd'],
    microphones: ['mic/integrated-array'],
  },
  permissions: { geolocation: 'granted', notifications: 'denied', camera: 'prompt' },
  network: { shaping: { preset: '3g' } },
  browser: { settings: { doNotTrack: true, globalPrivacyControl: true } },
  input: { keyboardLayout: 'de-DE' },
} as unknown as ProfileLayer;

let server: Server;
let base: string;
let lastHeaders: IncomingHttpHeaders = {};
beforeAll(async () => {
  server = createServer((req, res) => {
    lastHeaders = req.headers;
    res.setHeader('content-type', req.url === '/page' ? 'text/html' : 'text/plain');
    res.end(req.url === '/page' ? '<!doctype html><title>page</title>' : 'ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

describe('device API values from the profile', () => {
  it('derives the values from @devicelab/surface and plans them with honest statuses', async () => {
    const r = await resolveWith(DEVICES);
    const p = derivePlatform(r.resolved);
    expect(p.apis.battery).toEqual(batteryValues({ level: 0.42, charging: false, dischargingTime: 5400 }));
    expect(p.apis.network).toEqual(networkInformationValues(shapingLink({ preset: '3g' })));
    expect(p.apis.network).toMatchObject({ effectiveType: '3g', rtt: 300, downlink: 1.6, onLine: true });
    expect(p.apis.keyboard.entries).toEqual(chromiumLayoutMap(findKeyboardLayout('de-DE') as never).entries);
    expect(p.apis.sensors.accelerometer?.reading).toEqual({ x: 0.1, y: 9.8, z: -0.1 });
    const status = (f: string) => p.plan.find((e) => e.field === f)?.expected;
    expect(status('permissions.geolocation')).toBe('exact');
    expect(status('permissions.notifications')).toBe('reported');
    expect(status('devices.geolocation')).toBe('reported');
    expect(status('devices.battery')).toBe('reported');
    expect(status('devices.gamepads')).toBe('reported');
    expect(status('devices.sensors.accelerometer')).toBe('reported');
    expect(status('devices.cameras')).toBe('reported');
    expect(status('network.shaping')).toBe('reported');
    expect(status('browser.settings.doNotTrack')).toBe('exact');
    expect(status('browser.settings.globalPrivacyControl')).toBe('exact');
    // The Windows tables of de-DE are needs-probe: the map comes from the XKB tables.
    expect(status('input.keyboardLayout')).toBe('approximate');
    expect(p.plan.some((e) => e.field === 'devices' || e.field.startsWith('network.shaping.'))).toBe(false);
  });

  it('keeps the APIs a browser version lacks absent and their entries unsupported', async () => {
    const r = await resolveWith({
      ...DEVICES,
      browser: {
        name: 'firefox',
        family: 'gecko',
        version: '162.0.1',
        settings: { doNotTrack: true, globalPrivacyControl: true },
      },
    } as unknown as ProfileLayer);
    const p = derivePlatform(r.resolved);
    const status = (f: string) => p.plan.find((e) => e.field === f)?.expected;
    expect(status('devices.battery')).toBe('unsupported');
    expect(status('devices.sensors.accelerometer')).toBe('unsupported');
    expect(status('input.keyboardLayout')).toBe('unsupported');
    expect(status('network.shaping')).toBe('reported');
    expect(status('browser.settings.globalPrivacyControl')).toBe('exact');
    const session = await createLiteSession(r);
    try {
      const seen = session.page.evaluate(() => ({
        battery: 'getBattery' in navigator,
        keyboard: 'keyboard' in navigator,
        connection: 'connection' in navigator,
        accelerometer: typeof (globalThis as Record<string, unknown>).Accelerometer,
        doNotTrack: navigator.doNotTrack,
        gamepads: navigator.getGamepads().length,
      }));
      expect(await seen).toEqual({
        battery: false,
        keyboard: false,
        connection: false,
        accelerometer: 'undefined',
        doNotTrack: '1',
        gamepads: 1,
      });
    } finally {
      await session.close();
    }
  });
});

describe('device APIs in lite pages', () => {
  it('answers from the profile in the page and in its frames', async () => {
    const r = await resolveWith(DEVICES);
    const session = await createLiteSession(r);
    try {
      await session.page.goto('<iframe></iframe>');
      const read = async (frame: boolean) =>
        session.page.evaluate(async (inFrame: boolean) => {
          const w = (inFrame ? (document.querySelector('iframe')?.contentWindow as Window) : window) as Window &
            typeof globalThis;
          const n = w.navigator as Navigator & Record<string, PageApi>;
          const battery = await n.getBattery();
          const perm = await n.permissions.query({ name: 'notifications' });
          const position = await new Promise<GeolocationPosition>((res, rej) =>
            n.geolocation.getCurrentPosition(res, rej),
          );
          const map = await n.keyboard.getLayoutMap();
          const devices = await n.mediaDevices.enumerateDevices();
          const accel = await new Promise<number[]>((res) => {
            const s = new (w as PageApi).Accelerometer();
            s.onreading = () => res([s.x, s.y, s.z]);
            s.start();
          });
          const gyro = await new Promise<string>((res) => {
            const s = new (w as PageApi).Gyroscope();
            s.onerror = (e: PageApi) => res(e.error.name);
            s.start();
          });
          const orientation = await new Promise<number[]>((res) => {
            const s = new (w as PageApi).RelativeOrientationSensor();
            s.onreading = () => res(Array.from(s.quaternion));
            s.start();
          });
          return {
            battery: [battery.level, battery.charging, battery.chargingTime, battery.dischargingTime],
            sameBattery: (await n.getBattery()) === battery,
            permission: perm.state,
            position: [position.coords.latitude, position.coords.longitude, position.coords.accuracy],
            keyY: map.get('KeyY'),
            keyZ: map.get('KeyZ'),
            devices: devices.map((d) => `${d.kind}:${d.label}:${d.deviceId === '' ? 'anonymous' : 'id'}`),
            accel,
            gyro,
            orientation,
            gamepads: n
              .getGamepads()
              .map((g: Gamepad | null) => g && [g.id, g.mapping, g.buttons.length, g.axes.length]),
            onLine: n.onLine,
            connection: [n.connection.effectiveType, n.connection.rtt, n.connection.downlink, n.connection.saveData],
            doNotTrack: n.doNotTrack,
            gpc: n.globalPrivacyControl,
          };
        }, frame);
      for (const frame of [false, true]) {
        const seen = await read(frame);
        expect(seen).toMatchObject({
          battery: [0.42, false, Number.POSITIVE_INFINITY, 5400],
          sameBattery: true,
          permission: 'denied',
          position: [52.52, 13.405, 50],
          keyY: 'z',
          keyZ: 'y',
          accel: [0.1, 9.8, -0.1],
          gyro: 'NotReadableError',
          orientation: [0, 0, 0.6, 0.8],
          onLine: true,
          connection: ['3g', 300, 1.6, false],
          doNotTrack: '1',
          gpc: true,
        });
        // Camera at prompt: one anonymous videoinput; the microphone is not granted either.
        expect(seen.devices).toEqual(['audioinput::anonymous', 'videoinput::anonymous']);
        expect(seen.gamepads).toHaveLength(8);
        expect(seen.gamepads[0]?.[0]).toMatch(/STANDARD GAMEPAD/);
        expect(seen.gamepads.slice(1).every((g: unknown) => g === null)).toBe(true);
      }
    } finally {
      await session.close();
    }
  });

  it('reads the values back for the applied report, with exact only where lite enforces the value', async () => {
    const r = await resolveWith(DEVICES);
    const session = await createLiteSession(r);
    try {
      const report = session.report();
      const e = (f: string) => report.entries[f];
      expect(e('permissions.geolocation')).toMatchObject({ status: 'exact', observed: 'granted' });
      expect(e('permissions.notifications')).toMatchObject({ status: 'reported', observed: 'denied' });
      expect(e('devices.geolocation')).toMatchObject({
        status: 'reported',
        observed: { latitude: 52.52, longitude: 13.405, accuracy: 50 },
      });
      expect(e('devices.battery')).toMatchObject({
        status: 'reported',
        observed: { battery: { level: 0.42, charging: false, chargingTime: 'Infinity', dischargingTime: 5400 } },
      });
      expect(e('devices.gamepads')?.status).toBe('reported');
      expect((e('devices.gamepads')?.observed as { gamepads: { slots: number } } | undefined)?.gamepads.slots).toBe(8);
      expect(e('devices.sensors.accelerometer')).toMatchObject({
        status: 'reported',
        observed: { available: true, reading: { x: 0.1, y: 9.8, z: -0.1 } },
      });
      expect(e('devices.sensors.gyroscope')).toMatchObject({ status: 'reported', observed: { available: false } });
      expect(e('devices.cameras')).toMatchObject({ status: 'reported', observed: { count: 1 } });
      expect(e('input.keyboardLayout')?.status).toBe('approximate');
      expect(e('input.keyboardLayout')?.reason?.code).toBe('mechanism-limited');
      expect(e('network.shaping')).toMatchObject({
        status: 'reported',
        observed: { online: true, effectiveType: '3g', rtt: 300, downlink: 1.6, saveData: false },
      });
      expect(e('browser.settings.doNotTrack')).toMatchObject({ status: 'exact', observed: true });
      expect(e('browser.settings.globalPrivacyControl')).toMatchObject({ status: 'exact', observed: true });
      for (const f of Object.keys(report.entries).filter(
        (k) => k.startsWith('devices.') || k.startsWith('permissions.'),
      )) {
        expect(report.entries[f]?.reason?.code, f).not.toBe('readback-mismatch');
      }
    } finally {
      await session.close();
    }
  });

  it('sends DNT and Sec-GPC, and rejects fetch and page loads while offline', async () => {
    const r = await resolveWith(DEVICES);
    const session = await createLiteSession(r);
    try {
      await session.page.goto(`${base}/page`);
      expect(lastHeaders).toMatchObject({ dnt: '1', 'sec-gpc': '1' });
      lastHeaders = {};
      expect(await session.page.evaluate(async () => (await fetch('/x')).text())).toBe('ok');
      expect(lastHeaders).toMatchObject({ dnt: '1', 'sec-gpc': '1' });
      const { resolution } = await applyRuntimeUpdate(r, {
        network: { shaping: { preset: 'offline' } },
      } as ProfileLayer);
      await session.page.evaluate(() => {
        (window as unknown as { log: string[] }).log = [];
        addEventListener('offline', () => (window as unknown as { log: string[] }).log.push('offline'));
        (navigator as unknown as { connection: EventTarget }).connection.addEventListener('change', () =>
          (window as unknown as { log: string[] }).log.push('change'),
        );
      });
      const result = session.update(resolution);
      expect(result.events).toEqual(expect.arrayContaining(['offline', 'connection change']));
      const offline = await session.page.evaluate(async () => {
        let error = '';
        try {
          await fetch('/x');
        } catch (e) {
          error = `${(e as Error).name}: ${(e as Error).message}`;
        }
        const data = await (await fetch('data:text/plain,still')).text();
        return { onLine: navigator.onLine, error, data, log: (window as unknown as { log: string[] }).log };
      });
      expect(offline).toEqual({
        onLine: false,
        error: 'TypeError: Failed to fetch',
        data: 'still',
        log: ['offline', 'change'],
      });
      await expect(session.page.goto(`${base}/page`)).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
      await session.settle();
      expect(session.report().entries['network.shaping']).toMatchObject({
        status: 'reported',
        observed: { online: false },
      });
    } finally {
      await session.close();
    }
  });

  it('fires battery, permission and media events on runtime updates', async () => {
    const r = await resolveWith(DEVICES);
    const session = await createLiteSession(r);
    try {
      await session.page.goto('<p>');
      await session.page.evaluate(async () => {
        const w = window as unknown as { log: string[] };
        w.log = [];
        const n = navigator as Navigator & Record<string, PageApi>;
        const b = await n.getBattery();
        for (const t of ['chargingchange', 'levelchange', 'dischargingtimechange', 'chargingtimechange'])
          b.addEventListener(t, () => w.log.push(t));
        const st = await n.permissions.query({ name: 'notifications' });
        st.onchange = () => w.log.push(`notifications ${st.state}`);
        n.mediaDevices.ondevicechange = () => w.log.push('devicechange');
      });
      const { resolution } = await applyRuntimeUpdate(r, {
        devices: { battery: { level: 0.9, charging: true }, cameras: [] },
        permissions: { notifications: 'granted' },
      } as unknown as ProfileLayer);
      session.update(resolution);
      const log = await session.page.evaluate(() => (window as unknown as { log: string[] }).log);
      expect(log).toEqual([
        'notifications granted',
        // dischargingTime (5400) stays from the profile and chargingTime stays Infinity (not full): no events for them.
        'chargingchange',
        'levelchange',
        'devicechange',
      ]);
      await session.settle();
      expect(session.report().entries['devices.battery']?.observed).toMatchObject({
        battery: { level: 0.9, charging: true },
      });
    } finally {
      await session.close();
    }
  });

  it('answers geolocation prompts by permissions.prompts and leaves them pending when manual', async () => {
    const accept = await resolveWith({
      ...DEVICES,
      permissions: { geolocation: 'prompt', prompts: 'accept' },
    } as unknown as ProfileLayer);
    const session = await createLiteSession(accept);
    try {
      const seen = await session.page.evaluate(async () => {
        const st = await navigator.permissions.query({ name: 'geolocation' });
        const before = st.state;
        const pos = await new Promise<GeolocationPosition>((res, rej) =>
          navigator.geolocation.getCurrentPosition(res, rej),
        );
        return [before, st.state, pos.coords.latitude];
      });
      expect(seen).toEqual(['prompt', 'granted', 52.52]);
      expect(session.report().entries['permissions.prompts']?.status).toBe('approximate');
    } finally {
      await session.close();
    }
    const manual = await createLiteSession(
      await resolveWith({
        ...DEVICES,
        permissions: { geolocation: 'prompt', prompts: 'manual' },
      } as unknown as ProfileLayer),
    );
    try {
      const outcome = await manual.page.evaluate(
        () =>
          new Promise<string>((res) => {
            navigator.geolocation.getCurrentPosition(
              () => res('position'),
              () => res('error'),
            );
            setTimeout(() => res('pending'), 50);
          }),
      );
      expect(outcome).toBe('pending');
      // The read-back grants geolocation in its own scratch window only.
      expect(manual.report().entries['devices.geolocation']?.observed).toMatchObject({ latitude: 52.52 });
      expect(manual.report().entries['permissions.geolocation']).toMatchObject({ status: 'exact', observed: 'prompt' });
    } finally {
      await manual.close();
    }
  });

  it('presents the default profile values: en-US layout map, online, no DNT', async () => {
    const session = await createLiteSession(await targetProfile());
    try {
      const report = session.report();
      expect(report.entries['input.keyboardLayout']?.status).toBe('approximate');
      expect(report.entries['browser.settings.doNotTrack']).toMatchObject({ status: 'exact', observed: false });
      expect(report.entries['permissions.geolocation']).toMatchObject({ status: 'exact', observed: 'prompt' });
      expect(await session.page.evaluate(() => [navigator.onLine, navigator.doNotTrack])).toEqual([true, null]);
    } finally {
      await session.close();
    }
  });
});
