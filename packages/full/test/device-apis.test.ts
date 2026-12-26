/**
 * Device APIs in full mode (plans/12 §9): the battery and gamepad page scripts (planner, read-back, runtime update)
 * and the devices that stay with OS-level delegates or have no stock-browser mechanism.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planLaunch } from '../src/plan/index.js';
import { fullProfileFromResolved } from '../src/profile.js';
import { startSession } from '../src/session/lifecycle.js';
import { runtimeCommandDiff } from '../src/session/runtime.js';
import type { FullProfile, LaunchPlan } from '../src/types.js';
import { FakeLauncher } from './fake-browser.js';
import { win11EdgeProfile, windowsHostOther } from './fixtures.js';

const XBOX = { label: 'Xbox Wireless Controller', vendorId: '0x045e', productId: '0x0b13' };
const XBOX_ID = 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)';

const withDevices = (devices: NonNullable<FullProfile['devices']>, extra: Partial<FullProfile> = {}): FullProfile =>
  win11EdgeProfile({ devices, ...extra });
const entry = (plan: LaunchPlan, field: string) => plan.entries.find((e) => e.field === field);
const scriptFor = (plan: LaunchPlan, field: string) =>
  plan.cdp.find((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument' && c.fields.includes(field));

describe('planLaunch: devices.battery', () => {
  it('a page script answers getBattery() with the profile values: reported, live for runtime updates', () => {
    const plan = planLaunch(withDevices({ battery: { level: 0.15, charging: false, dischargingTime: 1800 } }), {
      host: windowsHostOther,
    });
    const values = { level: 0.15, charging: false, chargingTime: 'Infinity', dischargingTime: 1800 };
    expect(entry(plan, 'devices.battery')).toMatchObject({
      requested: { level: 0.15, charging: false, dischargingTime: 1800 },
      applied: values,
      mechanism: 'script-override',
      via: 'script-override:navigator.getBattery',
      expected: 'reported',
    });
    const e = entry(plan, 'devices.battery');
    expect(e?.reason).toBeUndefined();
    expect(e?.note).toMatch(/devicelab-battery\.js/);
    expect(e?.note).toMatch(/levelchange/);
    expect(e?.sources).toContain('research/browsers/bcd-ranges.json#api.Navigator.getBattery');
    expect(plan.deviceApis?.battery).toEqual(values);
    const script = scriptFor(plan, 'devices.battery');
    expect(script).toMatchObject({ target: 'page', phase: 'launch', realms: ['page', 'iframe'], live: true });
    expect(script?.params.runImmediately).toBe(true);
    expect(script?.params.source).toContain(JSON.stringify(values));
    expect(script?.liveReset?.source).toMatch(/const VALUES = null;/);
    expect(plan.cdp.find((c) => c.method === 'Page.enable' && c.fields.includes('devices.battery'))).toMatchObject({
      live: true,
      realms: ['page', 'iframe'],
    });
    expect(plan.warnings.filter((w) => /CDP/.test(w))).toEqual([]);
  });

  it('a profile value that equals the full set of values has no applied', () => {
    const battery = { level: 1, charging: true, chargingTime: 0, dischargingTime: 'Infinity' as const };
    const plan = planLaunch(withDevices({ battery }), { host: windowsHostOther });
    expect(entry(plan, 'devices.battery')?.applied).toBeUndefined();
  });

  it('a browser version without the API keeps it absent: unsupported, nothing installed', () => {
    const plan = planLaunch(
      withDevices({ battery: { level: 0.5 } }, { browser: { name: 'chrome', version: '37.0.2062.120' } }),
      { host: windowsHostOther },
    );
    expect(entry(plan, 'devices.battery')).toMatchObject({
      expected: 'unsupported',
      mechanism: 'none',
      reason: { code: 'no-mechanism', detail: expect.stringMatching(/Chromium 37 has no navigator\.getBattery\(\)/) },
    });
    expect(scriptFor(plan, 'devices.battery')).toBeUndefined();
    expect(plan.deviceApis?.battery).toBeUndefined();
  });

  it('Brave keeps the Battery Status API: the same script', () => {
    const plan = planLaunch(
      withDevices({ battery: { level: 0.5 } }, { browser: { name: 'brave', version: 'stable' } }),
      {
        host: windowsHostOther,
      },
    );
    expect(entry(plan, 'devices.battery')).toMatchObject({ expected: 'reported', mechanism: 'script-override' });
    expect(scriptFor(plan, 'devices.battery')).toBeDefined();
  });
});

describe('planLaunch: devices.gamepads', () => {
  it('lists the profile pads from their parts: reported, with the pads as applied', () => {
    const plan = planLaunch(
      withDevices({ gamepads: ['gamepad/xbox-series'], gamepadParts: { 'gamepad/xbox-series': XBOX } }),
      { host: windowsHostOther },
    );
    const pad = {
      ref: 'gamepad/xbox-series',
      index: 0,
      id: XBOX_ID,
      mapping: 'standard',
      buttons: 17,
      axes: 4,
      effects: ['dual-rumble'],
    };
    expect(entry(plan, 'devices.gamepads')).toMatchObject({
      requested: ['gamepad/xbox-series'],
      applied: [pad],
      mechanism: 'script-override',
      via: 'script-override:navigator.getGamepads',
      expected: 'reported',
    });
    const e = entry(plan, 'devices.gamepads');
    expect(e?.delegatedTo).toBeUndefined();
    expect(e?.note).toMatch(/OS-level virtual HID gamepads/);
    expect(plan.deviceApis?.gamepads).toEqual([pad]);
    expect(scriptFor(plan, 'devices.gamepads')?.params.source).toContain(XBOX_ID);
  });

  it('a pad without part data gets an id from its reference, and the note says so', () => {
    const refs = ['gamepad/p-one', 'gamepad/p-two'];
    const plan = planLaunch(withDevices({ gamepads: refs }), { host: windowsHostOther });
    const e = entry(plan, 'devices.gamepads');
    expect(e).toMatchObject({ expected: 'reported' });
    expect(e?.note).toMatch(/no part data for gamepad\/p-one, gamepad\/p-two/);
    expect(plan.deviceApis?.gamepads?.map((p) => [p.index, p.id])).toEqual([
      [0, 'p-one (STANDARD GAMEPAD)'],
      [1, 'p-two (STANDARD GAMEPAD)'],
    ]);
  });

  it('the resolved profile inlines the gamepad parts', () => {
    const resolved = {
      value: {
        id: 'p',
        schemaVersion: '1',
        browser: { name: 'edge', version: 'stable' },
        os: { name: 'windows', version: '11' },
        locale: 'en-GB',
        timezone: 'Europe/London',
        devices: { gamepads: ['gamepad/xbox-series'] },
      },
      provenance: {},
      sources: {},
      partFiles: { 'gamepad/xbox-series': { kind: 'gamepad', id: 'xbox-series', version: 1, data: XBOX } },
    } as unknown as Parameters<typeof fullProfileFromResolved>[0];
    expect(fullProfileFromResolved(resolved).devices).toEqual({
      gamepads: ['gamepad/xbox-series'],
      gamepadParts: { 'gamepad/xbox-series': XBOX },
    });
  });
});

describe('planLaunch: devices that need the host or another build', () => {
  it('USB, serial and HID stay with OS-level virtual devices, XR and NFC are unsupported, each with its reason', () => {
    const plan = planLaunch(
      withDevices({
        usb: [{ vendorId: 0x2341 }],
        serial: [{ vendorId: 0x0403 }],
        hid: [{ reportDescriptor: 'fixtures/keypad.desc' }],
        xr: ['xr/quest-3'],
        nfc: [{}],
        bluetooth: ['bluetooth/hr-strap'],
      }),
      { host: windowsHostOther },
    );
    for (const [field, pattern] of [
      ['devices.usb', /USB\/IP.*kernel driver/],
      ['devices.serial', /CDC-ACM.*kernel driver/],
      ['devices.hid', /uhid on Linux, the Virtual HID Framework on Windows/],
    ] as const) {
      expect(entry(plan, field), field).toMatchObject({
        mechanism: 'host',
        delegatedTo: '@devicelab/vdev',
        note: expect.stringMatching(pattern),
      });
    }
    expect(entry(plan, 'devices.xr')).toMatchObject({
      expected: 'unsupported',
      reason: { code: 'no-mechanism', detail: expect.stringMatching(/WebXR Test API/) },
    });
    expect(entry(plan, 'devices.nfc')).toMatchObject({ expected: 'unsupported' });
    expect(entry(plan, 'devices.bluetooth')).toMatchObject({
      delegatedTo: '@devicelab/instrumentation',
      note: expect.stringMatching(/BiDi Bluetooth simulation/),
    });
  });
});

describe('runtimeCommandDiff: live device scripts', () => {
  const plan = (battery?: Record<string, unknown>) =>
    planLaunch(withDevices(battery ? { battery } : {}), { host: windowsHostOther });

  it('a changed battery sends the new script to open documents', () => {
    const before = plan({ level: 0.8 });
    const after = plan({ level: 0.15, charging: false });
    const diff = runtimeCommandDiff(before.cdp, after.cdp, ['devices.battery.level', 'devices.battery.charging']);
    expect(diff.notLive).toEqual([]);
    expect(diff.send.map((c) => c.method)).toEqual(['Page.addScriptToEvaluateOnNewDocument']);
    expect(diff.send[0]?.params.source).toContain('"level":0.15');
  });

  it('a battery that goes away sends the reset script; one that appears sends Page.enable and the script', () => {
    const removed = runtimeCommandDiff(plan({ level: 0.8 }).cdp, plan().cdp, ['devices.battery']);
    expect(removed.send.map((c) => [c.method, c.params.source])).toEqual([
      ['Page.addScriptToEvaluateOnNewDocument', expect.stringMatching(/const VALUES = null;/)],
    ]);
    const added = runtimeCommandDiff(plan().cdp, plan({ level: 0.3 }).cdp, ['devices.battery']);
    expect(added.notLive).toEqual([]);
    expect(added.send.map((c) => c.method)).toEqual(['Page.enable', 'Page.addScriptToEvaluateOnNewDocument']);
  });
});

describe('session: device API read-back and runtime updates (fake browser)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-device-apis-test-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const start = (plan: LaunchPlan, launcher = new FakeLauncher()) =>
    startSession(plan, { executablePath: 'C:\\fake\\msedge.exe', launcher, sessionsDir: dir, timeoutMs: 2000 });
  const devices: NonNullable<FullProfile['devices']> = {
    battery: { level: 0.42, charging: false, dischargingTime: 5400 },
    gamepads: ['gamepad/xbox-series'],
    gamepadParts: { 'gamepad/xbox-series': XBOX },
  };

  it('reads battery and gamepads back in the page and in the isolated world: reported, with evidence', async () => {
    const launcher = new FakeLauncher();
    const session = await start(planLaunch(withDevices(devices), { host: windowsHostOther }), launcher);
    const report = await session.close();
    const battery = report.entries['devices.battery'];
    const values = { level: 0.42, charging: false, chargingTime: 'Infinity', dischargingTime: 5400 };
    expect(battery).toMatchObject({ status: 'reported', mechanism: 'script-override', verifiedBy: ['probe'] });
    expect(battery?.observed).toEqual({
      battery: values,
      browserBattery: { level: 1, charging: true, chargingTime: 0, dischargingTime: 'Infinity' },
    });
    expect(report.evidence.find((r) => r.id === battery?.evidence?.[0])).toMatchObject({
      subject: 'devices.battery',
      match: true,
      expected: values,
    });
    const pads = report.entries['devices.gamepads'];
    expect(pads).toMatchObject({ status: 'reported', verifiedBy: ['probe'], realms: ['window'] });
    expect(pads?.observed).toMatchObject({
      gamepads: { slots: 4, pads: [{ index: 0, id: XBOX_ID, connected: true, playEffect: 'complete' }] },
      browserGamepads: { slots: 4, pads: [] },
    });
    const reads = launcher.launched[0]?.received.filter(
      (m) => m.method === 'Runtime.evaluate' && String(m.params.expression).startsWith('/*devicelab:device-apis'),
    );
    expect(reads?.map((m) => (m.params.contextId === undefined ? 'page' : 'isolated'))).toEqual(['page', 'isolated']);
    expect(report.warnings.filter((w) => w.includes('device API'))).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it('a page that reads other values is approximate / readback-mismatch with what differs', async () => {
    const launcher = new FakeLauncher({
      deviceApis: {
        page: {
          battery: { level: 1, charging: false, chargingTime: 'Infinity', dischargingTime: 5400 },
          gamepads: { slots: 4, pads: [] },
        },
      },
    });
    const session = await start(planLaunch(withDevices(devices), { host: windowsHostOther }), launcher);
    const report = await session.close();
    expect(report.entries['devices.battery']).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      deviation: expect.stringMatching(/level: 1 \(expected 0\.42\)/),
    });
    expect(report.entries['devices.gamepads']).toMatchObject({
      status: 'approximate',
      deviation: expect.stringMatching(/slot 0: no pad/),
    });
  });

  it('env.update(): the new battery script reaches the open page and the entry is read back again', async () => {
    const launcher = new FakeLauncher();
    const session = await start(planLaunch(withDevices(devices), { host: windowsHostOther }), launcher);
    try {
      const page = await session.newPage();
      const browser = launcher.launched[0];
      if (!browser) throw new Error('not launched');
      const mark = browser.received.length;
      const next = planLaunch(withDevices({ ...devices, battery: { level: 0.15, charging: false } }), {
        host: windowsHostOther,
      });
      const result = await session.update(next, ['devices.battery.level', 'devices.battery.dischargingTime']);
      const sent = browser.received
        .slice(mark)
        .filter((m) => m.sessionId === page.sessionId && m.method === 'Page.addScriptToEvaluateOnNewDocument');
      expect(sent).toHaveLength(1);
      expect(sent[0]?.params).toMatchObject({ runImmediately: true, source: expect.stringContaining('"level":0.15') });
      expect(result.entries).toEqual(['devices.battery']);
      expect(result.mechanisms).toEqual(['cdp:Page.addScriptToEvaluateOnNewDocument']);
      expect(result.warnings).toEqual([]);
      expect(session.report().entries['devices.battery']).toMatchObject({
        status: 'reported',
        observed: { battery: { level: 0.15, charging: false, chargingTime: 'Infinity', dischargingTime: 'Infinity' } },
      });
      // The gamepads were not part of the update: their entry is the launch one.
      expect(session.report().entries['devices.gamepads']).toMatchObject({ status: 'reported' });
    } finally {
      await session.close();
    }
  });
});
