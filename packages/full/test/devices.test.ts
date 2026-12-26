/**
 * Browser settings and simulated devices in full mode (plans/12 §8 and §9, plans/04 §4): geolocation, permissions,
 * sensors and media devices are planned as the browser's own protocol commands or switches, and read back on
 * devicelab's probe origin, so the report marks them `exact` only with matching evidence (ADR 0010).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planLaunch } from '../src/plan/index.js';
import { startSession } from '../src/session/lifecycle.js';
import { compareDeviceProbe, deviceProbeSpec, devicesExpression, PROBE_ORIGIN } from '../src/session/probe.js';
import type { FullProfile } from '../src/types.js';
import { type FakeBrowserOptions, FakeLauncher } from './fake-browser.js';
import { win11EdgeProfile, windowsHostOther } from './fixtures.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-devices-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A phone-like set of devices on the Windows Edge fixture: a position, two permissions, sensors present and absent. */
function devicesProfile(devices: FullProfile['devices'] = {}, extra: Partial<FullProfile> = {}): FullProfile {
  return win11EdgeProfile({
    permissions: { geolocation: 'granted', notifications: 'denied', camera: 'prompt' },
    devices: {
      geolocation: { latitude: 52.52, longitude: 13.405, accuracy: 25, altitude: 34 },
      sensors: {
        accelerometer: { available: true, readings: { x: 0.5, y: 9.81, z: -0.25 } },
        gyroscope: { available: false },
        'absolute-orientation': { available: true, readings: { x: 0, y: 0, z: 0.5, w: 0.8660254 } },
        'relative-orientation': { available: true },
      },
      ...devices,
    },
    ...extra,
  });
}

const entry = (plan: ReturnType<typeof planLaunch>, field: string) => plan.entries.find((e) => e.field === field);
const cdp = (plan: ReturnType<typeof planLaunch>, method: string) => plan.cdp.filter((c) => c.method === method);

describe('planLaunch: devices and permissions', () => {
  it('geolocation passes every given coordinate; a missing accuracy is applied as 50 m', () => {
    const p = planLaunch(devicesProfile(), { host: windowsHostOther });
    expect(cdp(p, 'Emulation.setGeolocationOverride')[0]?.params).toEqual({
      latitude: 52.52,
      longitude: 13.405,
      accuracy: 25,
      altitude: 34,
    });
    expect(entry(p, 'devices.geolocation')).toMatchObject({ expected: 'exact', mechanism: 'cdp' });
    expect(entry(p, 'devices.geolocation')?.applied).toBeUndefined();

    const q = planLaunch(devicesProfile({ geolocation: { latitude: 1, longitude: 2 } }), { host: windowsHostOther });
    expect(entry(q, 'devices.geolocation')?.applied).toEqual({ latitude: 1, longitude: 2, accuracy: 50 });
  });

  it('a geolocation route is delegated to the run-time replayer, not sent as a fixed position', () => {
    const p = planLaunch(devicesProfile({ geolocation: { route: 'fixtures/walk.gpx' } }), { host: windowsHostOther });
    expect(cdp(p, 'Emulation.setGeolocationOverride')).toHaveLength(0);
    expect(entry(p, 'devices.geolocation')).toMatchObject({
      mechanism: 'host',
      delegatedTo: '@devicelab/vdev',
      via: 'host:geolocation-route',
    });
  });

  it('permissions are set for every origin with Browser.setPermission and say how they are read back', () => {
    const p = planLaunch(devicesProfile(), { host: windowsHostOther });
    expect(cdp(p, 'Browser.setPermission').map((c) => c.params)).toEqual([
      { permission: { name: 'geolocation' }, setting: 'granted' },
      { permission: { name: 'notifications' }, setting: 'denied' },
      { permission: { name: 'camera' }, setting: 'prompt' },
    ]);
    expect(entry(p, 'permissions.camera')).toMatchObject({ expected: 'exact', note: expect.stringMatching(/probe/) });
  });

  it('sensors: one entry per type; readings shaped by type; absent sensors are overridden as unavailable', () => {
    const p = planLaunch(
      devicesProfile({
        sensors: {
          accelerometer: { available: true, readings: { x: 0.5, y: 9.81, z: -0.25 } },
          gyroscope: { available: false },
          'absolute-orientation': { available: true, readings: { x: 0, y: 0, z: 0.5, w: 0.8660254 } },
          'ambient-light': { available: true, readings: { illuminance: 300 } },
          magnetometer: { available: false },
          'uncalibrated-magnetometer': { available: true },
        },
      }),
      { host: windowsHostOther },
    );
    expect(cdp(p, 'Emulation.setSensorOverrideEnabled').map((c) => c.params)).toEqual([
      { enabled: true, type: 'accelerometer' },
      { enabled: true, type: 'gyroscope', metadata: { available: false } },
      { enabled: true, type: 'absolute-orientation' },
      { enabled: true, type: 'magnetometer', metadata: { available: false } },
    ]);
    expect(cdp(p, 'Emulation.setSensorOverrideReadings').map((c) => c.params)).toEqual([
      { type: 'accelerometer', reading: { xyz: { x: 0.5, y: 9.81, z: -0.25 } } },
      { type: 'absolute-orientation', reading: { quaternion: { x: 0, y: 0, z: 0.5, w: 0.8660254 } } },
    ]);
    // What a page reads: Chromium rounds motion readings to 0.1 m/s^2, half away from zero.
    expect(entry(p, 'devices.sensors.accelerometer')).toMatchObject({
      expected: 'exact',
      requested: { available: true, readings: { x: 0.5, y: 9.81, z: -0.25 } },
      applied: { available: true, reading: { x: 0.5, y: 9.8, z: -0.3 } },
    });
    expect(entry(p, 'devices.sensors.gyroscope')).toMatchObject({ expected: 'exact', requested: { available: false } });
    // No page API on stock Chromium (GenericSensorExtraClasses), and no CDP type: unsupported with the reason.
    expect(entry(p, 'devices.sensors.ambient-light')).toMatchObject({
      expected: 'unsupported',
      reason: { code: 'no-mechanism', detail: expect.stringMatching(/GenericSensorExtraClasses/) },
    });
    expect(entry(p, 'devices.sensors.uncalibrated-magnetometer')).toMatchObject({ expected: 'unsupported' });
    // An absent magnetometer is still planned: the page sees no such sensor either way.
    expect(entry(p, 'devices.sensors.magnetometer')).toMatchObject({ expected: 'exact' });
    expect(p.warnings.filter((w) => w.includes('Sensor'))).toEqual([]);
  });

  it('media devices: delegated to OS-level virtual devices by default; Chromium fake devices only when opted in', () => {
    const devices = { cameras: ['camera/integrated-hd'], microphones: ['mic/array'], speakers: ['speaker/internal'] };
    const virtual = planLaunch(devicesProfile(devices), { host: windowsHostOther });
    expect(virtual.args.some((a) => a.startsWith('--use-fake-device-for-media-stream'))).toBe(false);
    expect(entry(virtual, 'devices.cameras')).toMatchObject({ delegatedTo: '@devicelab/vdev', expected: 'exact' });

    const fake = planLaunch(devicesProfile(devices), { host: windowsHostOther, mediaDevices: 'fake' });
    expect(fake.args).toContain('--use-fake-device-for-media-stream=device-count=1');
    expect(fake.args).not.toContain('--use-fake-ui-for-media-stream');
    for (const k of ['cameras', 'microphones', 'speakers']) {
      expect(entry(fake, `devices.${k}`), k).toMatchObject({
        expected: 'simulated',
        mechanism: 'switch',
        via: 'switch:--use-fake-device-for-media-stream',
        simulatedBy: 'full.mediaDevices: fake',
      });
    }
    expect(entry(fake, 'devices.microphones')?.applied).toEqual({ count: 2 });
  });

  it('the device read-back spec follows the plan; nothing to read means no probe-origin visit', () => {
    const p = planLaunch(devicesProfile(), { host: windowsHostOther });
    const spec = deviceProbeSpec(p);
    expect(spec).toMatchObject({
      permissions: ['geolocation', 'notifications', 'camera'],
      geolocation: true,
      media: false,
      settings: ['doNotTrack', 'defaultFontSize'],
    });
    expect(spec?.sensors.map((s) => [s.type, s.className, s.reading])).toEqual([
      ['accelerometer', 'Accelerometer', true],
      ['gyroscope', 'Gyroscope', false],
      ['absolute-orientation', 'AbsoluteOrientationSensor', true],
      ['relative-orientation', 'RelativeOrientationSensor', false],
    ]);
    expect(devicesExpression(spec as NonNullable<typeof spec>)).toMatch(/^\/\*devicelab:devices /);
    const bare = win11EdgeProfile({ permissions: {}, devices: {} });
    bare.browser = { name: 'edge', version: 'stable' };
    expect(deviceProbeSpec(planLaunch(bare, { host: windowsHostOther }))).toBeUndefined();
  });

  it('compares sensors within Chromium rounding: orientation sign and 0.1 degree, motion exactly after rounding', () => {
    const p = planLaunch(devicesProfile(), { host: windowsHostOther });
    const checks = compareDeviceProbe(p, {
      origin: PROBE_ORIGIN,
      sensors: {
        accelerometer: { state: 'reading', reading: { x: 0.5, y: 9.8, z: -0.30000000000000004 } },
        gyroscope: { state: 'no-api' },
        // -q is the same rotation; Chromium's Euler rounding normalises the quaternion to unit length.
        'absolute-orientation': { state: 'reading', reading: { quaternion: [0, -4e-17, -0.50000001, -0.8660254] } },
        'relative-orientation': { state: 'timeout' },
      },
    });
    expect(Object.fromEntries(checks.map((c) => [c.field, c.match]))).toEqual({
      'devices.sensors.accelerometer': true,
      'devices.sensors.gyroscope': true,
      'devices.sensors.absolute-orientation': true,
      'devices.sensors.relative-orientation': false,
    });
    const off = compareDeviceProbe(p, {
      origin: PROBE_ORIGIN,
      sensors: { accelerometer: { state: 'reading', reading: { x: 0.5, y: 9.9, z: -0.3 } } },
    });
    expect(off[0]).toMatchObject({ field: 'devices.sensors.accelerometer', match: false });
  });
});

async function session(profile: FullProfile, opts: FakeBrowserOptions = {}, planOpts = {}) {
  const launcher = new FakeLauncher(opts);
  const s = await startSession(planLaunch(profile, { host: windowsHostOther, ...planOpts }), {
    executablePath: 'msedge',
    launcher,
    sessionsDir: dir,
    timeoutMs: 2000,
  });
  const browser = launcher.launched[0];
  if (!browser) throw new Error('not launched');
  return { s, browser, r: s.report() };
}

describe('session: device read-back on the probe origin (fake browser)', () => {
  it('reads permissions, position and sensors back on the probe origin and marks them exact with evidence', async () => {
    const { s, browser, r } = await session(devicesProfile());
    try {
      // The probe page went to the probe origin through Fetch interception and came back to about:blank.
      const page = browser.received.filter((m) => m.sessionId === 'S1').map((m) => m.method);
      const fetchOn = page.indexOf('Fetch.enable');
      expect(fetchOn).toBeGreaterThan(page.indexOf('Runtime.runIfWaitingForDebugger'));
      expect(page.slice(fetchOn, fetchOn + 4)).toEqual([
        'Fetch.enable',
        'Page.navigate',
        'Fetch.fulfillRequest',
        'Fetch.disable',
      ]);
      const navs = browser.received.filter((m) => m.method === 'Page.navigate').map((m) => m.params.url);
      // Twice: the device read-back, then the GPU read-back (the identity tier's GPU values script).
      expect(navs).toEqual([`${PROBE_ORIGIN}/`, 'about:blank', `${PROBE_ORIGIN}/`, 'about:blank']);
      // Probe-only grant on the probe origin, after the permission states were read; nothing else per origin.
      const perOrigin = browser.received.filter((m) => m.method === 'Browser.setPermission' && m.params.origin);
      expect(perOrigin.map((m) => [m.params.origin, (m.params.permission as { name: string }).name])).toEqual([
        [PROBE_ORIGIN, 'geolocation'],
      ]);

      for (const field of [
        'permissions.geolocation',
        'permissions.notifications',
        'permissions.camera',
        'devices.geolocation',
        'devices.sensors.accelerometer',
        'devices.sensors.gyroscope',
        'devices.sensors.absolute-orientation',
        'devices.sensors.relative-orientation',
        'browser.settings.doNotTrack',
        'browser.settings.defaultFontSize',
      ]) {
        expect(r.entries[field], field).toMatchObject({ status: 'exact', verifiedBy: ['probe'], realms: ['window'] });
      }
      expect(r.entries['permissions.camera']?.observed).toBe('prompt');
      expect(r.entries['devices.geolocation']?.observed).toEqual({
        latitude: 52.52,
        longitude: 13.405,
        accuracy: 25,
        altitude: 34,
      });
      expect(r.entries['devices.sensors.gyroscope']?.observed).toEqual({ available: false });
      expect(r.entries['devices.sensors.accelerometer']?.observed).toEqual({
        available: true,
        reading: { x: 0.5, y: 9.8, z: -0.3 },
      });
      const ev = r.evidence.find((x) => x.id === r.entries['devices.geolocation']?.evidence?.[0]);
      expect(ev).toMatchObject({ kind: 'probe', subject: 'devices.geolocation', match: true });
      const parsed = AppliedReport.safeParse(r);
      expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    } finally {
      await s.close();
    }
  });

  it('a read-back that differs is approximate / readback-mismatch with the observation and a deviation', async () => {
    const { s, r } = await session(devicesProfile(), {
      deviceProbeOverride: {
        geolocation: { latitude: 0, longitude: 0, accuracy: 25, altitude: null },
        sensors: {
          accelerometer: { state: 'absent', error: 'NotReadableError' },
          gyroscope: { state: 'available' },
          'absolute-orientation': { state: 'reading', reading: { quaternion: [0, 0, 0, 1] } },
          'relative-orientation': { state: 'available' },
        },
      },
    });
    await s.close();
    expect(r.entries['devices.geolocation']).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      deviation: expect.stringMatching(/read back/),
    });
    // A desktop host sensor where the profile says none: not exact.
    expect(r.entries['devices.sensors.gyroscope']).toMatchObject({
      status: 'approximate',
      observed: { available: true },
    });
    expect(r.entries['devices.sensors.accelerometer']?.status).toBe('approximate');
    expect(r.entries['devices.sensors.absolute-orientation']?.status).toBe('approximate');
    expect(r.entries['devices.sensors.relative-orientation']?.status).toBe('exact');
  });

  it('a permission the browser cannot query reads back as an error and is not exact', async () => {
    // Chromium 159 accepts Browser.setPermission for speaker-selection, but permissions.query throws TypeError.
    const { s, r } = await session(devicesProfile({}, { permissions: { 'speaker-selection': 'granted' } }), {
      permissionErrors: ['speaker-selection'],
    });
    await s.close();
    expect(r.entries['permissions.speaker-selection']).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      observed: 'error: TypeError',
    });
  });

  it('fake media devices stay simulated with evidence; a count Chromium cannot match becomes approximate', async () => {
    const devices = {
      cameras: ['camera/integrated-hd', 'camera/usb'],
      microphones: ['mic/array'],
      speakers: ['speaker/a', 'speaker/b'],
    };
    const { s, browser, r } = await session(devicesProfile(devices), {}, { mediaDevices: 'fake' });
    await s.close();
    expect(browser.spec.args).toContain('--use-fake-device-for-media-stream=device-count=2');
    // Camera and microphone are granted on the probe origin only, so the device list is complete.
    const perOrigin = browser.received.filter((m) => m.method === 'Browser.setPermission' && m.params.origin);
    expect(perOrigin.map((m) => (m.params.permission as { name: string }).name)).toEqual([
      'geolocation',
      'camera',
      'microphone',
    ]);
    expect(r.entries['devices.cameras']).toMatchObject({
      status: 'simulated',
      simulatedBy: 'full.mediaDevices: fake',
      observed: { count: 2 },
      verifiedBy: ['probe'],
      fidelity: 'none',
    });
    expect(r.entries['devices.speakers']).toMatchObject({ status: 'simulated', observed: { count: 2 } });
    // Chromium always lists two fake microphones.
    expect(r.entries['devices.microphones']).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      observed: { count: 2 },
    });
    expect(AppliedReport.safeParse(r).success).toBe(true);
  });

  it('a failed device read-back leaves the entries unverified and says why in the warnings', async () => {
    const { s, r } = await session(devicesProfile(), { failMethods: ['Fetch.enable'] });
    await s.close();
    expect(r.entries['devices.geolocation']).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
    expect(r.entries['permissions.geolocation']?.status).toBe('approximate');
    expect(r.warnings.some((w) => /device read-back on the probe origin failed/.test(w))).toBe(true);
    // The window-realm read-back still counts.
    expect(r.entries.timezone?.status).toBe('exact');
  });
});

describe('session: GPU values read-back (identity tier, fake browser)', () => {
  const renderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  const hostRenderer = 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  it('keeps matching script values reported, marks clamped ones host-limited and differences readback-mismatch', async () => {
    const { s, r } = await session(win11EdgeProfile(), {
      gpu: {
        page: {
          webgl: { unmaskedRenderer: renderer, params: { MAX_TEXTURE_SIZE: 8192, MAX_CUBE_MAP_TEXTURE_SIZE: 1234 } },
        },
        host: {
          webgl: {
            unmaskedRenderer: hostRenderer,
            params: { MAX_TEXTURE_SIZE: 8192, MAX_CUBE_MAP_TEXTURE_SIZE: 16384 },
          },
        },
      },
    });
    try {
      const doc = AppliedReport.parse(r);
      expect(doc.entries['gpu.webgl.unmaskedRenderer']).toMatchObject({
        status: 'reported',
        mechanism: 'script-override',
        observed: renderer,
        verifiedBy: ['probe'],
      });
      expect(doc.entries['gpu.webgl.unmaskedRenderer']?.delegatedTo).toBeUndefined();
      const ev = (field: string) => doc.evidence.find((e) => e.subject === field);
      expect(ev('gpu.webgl.unmaskedRenderer')).toMatchObject({ match: true, realms: ['window'] });
      // The host GPU reports less than the profile: the page reads the host value, never more (ADR 0008).
      expect(doc.entries['gpu.webgl.params.MAX_TEXTURE_SIZE']).toMatchObject({
        status: 'approximate',
        reason: { code: 'host-limited' },
        requested: 16384,
        applied: 8192,
        observed: 8192,
      });
      expect(ev('gpu.webgl.params.MAX_TEXTURE_SIZE')?.match).toBe(false);
      expect(doc.entries['gpu.webgl.params.MAX_CUBE_MAP_TEXTURE_SIZE']).toMatchObject({
        status: 'approximate',
        reason: { code: 'readback-mismatch' },
        observed: 1234,
      });
      // Not in the read-back: the planned status stays, without evidence.
      expect(doc.entries['gpu.webgpu.limits']).toMatchObject({ status: 'reported' });
      expect(doc.entries['gpu.webgpu.limits']?.evidence).toBeUndefined();
      // The script went to the page through the init path, before the page was resumed.
      const add = s.initResults.filter(
        (x) => x.method === 'Page.addScriptToEvaluateOnNewDocument' && x.targetType === 'page',
      );
      expect(add.length).toBeGreaterThan(0);
      expect(add.every((x) => x.status === 'ok')).toBe(true);
    } finally {
      await s.close();
    }
  });
});

describe('session: video capability answers read back (identity tier, fake browser)', () => {
  const requested = (api: string) => {
    const e = planLaunch(win11EdgeProfile(), { host: windowsHostOther }).entries.find(
      (x) => x.field === `gpu.video.${api}`,
    );
    return structuredClone(e?.requested) as Record<string, unknown>;
  };

  it('keeps matching answers reported, marks answers the browser does not back host-limited, others mismatched', async () => {
    const decodingInfo = requested('decodingInfo');
    const encodingInfo = requested('encodingInfo');
    const videoEncoderConfig = requested('videoEncoderConfig');
    // The browser: AV1 WebRTC encode is not smooth; HEVC hardware encode is supported (the profile says not).
    const hostEncoding = {
      ...encodingInfo,
      'webrtc:av1@1080p30': { supported: true, smooth: false, powerEfficient: false },
    };
    const hostEncoder = { ...videoEncoderConfig, 'hevc:prefer-hardware': true };
    const { s, r } = await session(win11EdgeProfile(), {
      gpu: {
        // What the page reads: the profile's decode answers; encode answers lowered to the browser's; the
        // WebCodecs encoder answers not lowered (as if the script were missing).
        page: { video: { decodingInfo, encodingInfo: hostEncoding, videoEncoderConfig: hostEncoder } },
        host: { video: { decodingInfo, encodingInfo: hostEncoding, videoEncoderConfig: hostEncoder } },
      },
    });
    try {
      const doc = AppliedReport.parse(r);
      const ev = (field: string) => doc.evidence.find((e) => e.subject === field);
      expect(doc.entries['gpu.video.decodingInfo']).toMatchObject({
        status: 'reported',
        mechanism: 'script-override',
        verifiedBy: ['probe'],
      });
      expect(ev('gpu.video.decodingInfo')).toMatchObject({ match: true, realms: ['window'] });
      expect(doc.entries['gpu.video.encodingInfo']).toMatchObject({
        status: 'approximate',
        reason: { code: 'host-limited', detail: expect.stringContaining('webrtc:av1@1080p30 (smooth)') },
        applied: hostEncoding,
      });
      expect(doc.entries['gpu.video.encodingInfo']?.deviation).toMatch(/the browser reports/);
      expect(ev('gpu.video.encodingInfo')?.match).toBe(false);
      expect(doc.entries['gpu.video.videoEncoderConfig']).toMatchObject({
        status: 'approximate',
        reason: { code: 'readback-mismatch' },
        observed: hostEncoder,
      });
      // Not read back: the planned status stays, without evidence.
      expect(doc.entries['gpu.video.videoDecoderConfig']).toMatchObject({ status: 'reported' });
      expect(doc.entries['gpu.video.videoDecoderConfig']?.evidence).toBeUndefined();
      for (const e of Object.entries(doc.entries).filter(([f]) => f.startsWith('gpu.video.')))
        expect(e[1].reason?.code, e[0]).not.toBe('delegate-missing');
    } finally {
      await s.close();
    }
  });

  it('devicelab build (native tier): the page reads the part answers lowered from the build answers', async () => {
    const native = { build: 'devicelab-chromium' as const };
    const planned = planLaunch(win11EdgeProfile(), { host: windowsHostOther, ...native });
    const requestedNative = (api: string) =>
      structuredClone(planned.entries.find((x) => x.field === `gpu.video.${api}`)?.requested) as Record<
        string,
        unknown
      >;
    const decodingInfo = requestedNative('decodingInfo');
    const encodingInfo = requestedNative('encodingInfo');
    const videoDecoderConfig = requestedNative('videoDecoderConfig');
    const videoEncoderConfig = requestedNative('videoEncoderConfig');
    // The build answers HEVC hardware encode itself; the part says not, and the script lowers the page's answer.
    const buildEncoder = { ...videoEncoderConfig, 'hevc:prefer-hardware': true };
    const { s, browser, r } = await session(
      win11EdgeProfile(),
      {
        product: 'Chrome/159.0.8154.112',
        gpu: {
          page: { video: { decodingInfo, encodingInfo, videoDecoderConfig, videoEncoderConfig } },
          host: { video: { decodingInfo, encodingInfo, videoDecoderConfig, videoEncoderConfig: buildEncoder } },
        },
      },
      native,
    );
    try {
      expect(browser.spec.args).toContain('--disable-features=TreesInViz');
      const doc = AppliedReport.parse(r);
      expect(doc.engine.gpu?.tier).toBe('native');
      for (const api of ['decodingInfo', 'encodingInfo', 'videoDecoderConfig', 'videoEncoderConfig']) {
        expect(doc.entries[`gpu.video.${api}`], api).toMatchObject({
          status: 'reported',
          mechanism: 'script-override',
          verifiedBy: ['probe'],
        });
        expect(doc.evidence.find((e) => e.subject === `gpu.video.${api}`)?.match, api).toBe(true);
      }
      const enc = doc.entries['gpu.video.videoEncoderConfig']?.observed as Record<string, unknown> | undefined;
      expect(enc?.['hevc:prefer-hardware']).toBe(false);
      // Planned exact on the feature switch; nothing in the session reads chrome://gpu, so no evidence yet.
      expect(doc.entries['gpu.decisions.featureStatus.trees_in_viz']).toMatchObject({
        expected: 'exact',
        mechanism: 'native-hook',
        status: 'approximate',
        reason: { code: 'no-evidence' },
      });
    } finally {
      await s.close();
    }
  });
});
