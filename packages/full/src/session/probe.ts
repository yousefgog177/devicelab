/**
 * Read-back self-check (the window-realm subset of plans/04 §14): after the overrides are applied, read the values
 * back in an isolated world of the first page and compare them with the plan.
 *
 * The full probe (probe origins on the network lab, iframes, workers and worklets, more than 300 values) belongs to
 * the probe package; this covers the fields the launch plan sets directly.
 */
import type { CdpProbeWorld } from '@devicelab/instrumentation';
import type { CdpClient } from '../cdp/connection.js';
import { DeviceLabError } from '../errors.js';
import type { LaunchPlan } from '../types.js';

export const PROBE_EXPRESSION = `(async () => {
  const mm = (q) => matchMedia(q).matches;
  const o = Intl.DateTimeFormat().resolvedOptions();
  const pick = (feature, values, otherwise) => values.find((v) => mm('(' + feature + ': ' + v + ')')) ?? otherwise;
  let webgl = null;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      webgl = {
        vendor: gl.getParameter(gl.VENDOR),
        renderer: gl.getParameter(gl.RENDERER),
        unmaskedVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null,
        unmaskedRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
      };
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    }
  } catch {}
  let canvasModified = null;
  try {
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 16;
    const x = c.getContext('2d');
    x.fillStyle = 'rgb(128, 64, 32)';
    x.fillRect(0, 0, 16, 16);
    const d = x.getImageData(0, 0, 16, 16).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] !== 128 || d[i + 1] !== 64 || d[i + 2] !== 32 || d[i + 3] !== 255) n++;
    canvasModified = n;
  } catch {}
  let clientHints = null;
  const uad = navigator.userAgentData;
  if (uad) {
    try {
      clientHints = await uad.getHighEntropyValues([
        'architecture', 'bitness', 'formFactors', 'fullVersionList', 'model', 'platformVersion', 'wow64',
      ]);
    } catch {
      clientHints = { brands: uad.brands, mobile: uad.mobile, platform: uad.platform };
    }
  }
  return {
    userAgent: navigator.userAgent,
    clientHints,
    platform: navigator.platform,
    hardwareConcurrency: navigator.hardwareConcurrency,
    languages: Array.from(navigator.languages),
    locale: o.locale,
    timeZone: o.timeZone,
    maxTouchPoints: navigator.maxTouchPoints,
    screen: { width: screen.width, height: screen.height },
    viewport: { width: innerWidth, height: innerHeight },
    orientation: screen.orientation ? screen.orientation.type : null,
    devicePixelRatio: devicePixelRatio,
    colorScheme: mm('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    reducedMotion: mm('(prefers-reduced-motion: reduce)'),
    contrast: pick('prefers-contrast', ['more', 'less', 'custom'], 'no-preference'),
    reducedTransparency: mm('(prefers-reduced-transparency: reduce)'),
    forcedColors: mm('(forced-colors: active)') ? 'active' : 'none',
    pointer: pick('pointer', ['fine', 'coarse'], 'none'),
    hover: mm('(hover: hover)'),
    onLine: navigator.onLine,
    webgl,
    canvasModified,
  };
})()`;

/** `navigator.userAgentData` low- and high-entropy values, as `getHighEntropyValues()` returns them. */
export interface ProbeClientHints {
  brands?: { brand: string; version: string }[];
  fullVersionList?: { brand: string; version: string }[];
  mobile?: boolean;
  platform?: string;
  platformVersion?: string;
  architecture?: string;
  bitness?: string;
  model?: string;
  wow64?: boolean;
  formFactors?: string[];
}

export interface ProbeValues {
  userAgent: string;
  /** Null when the page has no `navigator.userAgentData` (an insecure context, Firefox). */
  clientHints?: ProbeClientHints | null;
  platform: string;
  hardwareConcurrency: number;
  languages: string[];
  locale: string;
  timeZone: string;
  maxTouchPoints: number;
  screen: { width: number; height: number };
  viewport: { width: number; height: number };
  orientation?: string | null;
  devicePixelRatio: number;
  colorScheme: 'light' | 'dark';
  reducedMotion: boolean;
  contrast?: 'more' | 'less' | 'custom' | 'no-preference';
  reducedTransparency?: boolean;
  forcedColors?: 'active' | 'none';
  pointer?: 'fine' | 'coarse' | 'none';
  hover?: boolean;
  /** `navigator.onLine` (false while the network is emulated offline). */
  onLine?: boolean;
  /** WebGL 1 identity strings; null when no WebGL context could be created. */
  webgl?: { vendor: string; renderer: string; unmaskedVendor: string | null; unmaskedRenderer: string | null } | null;
  /**
   * Pixels of a solid 16x16 canvas fill whose readback differs from the fill colour: 0 in an unmodified browser, more
   * when the browser farbles canvas readback (Brave on http(s) origins). Null when no 2D context could be created.
   */
  canvasModified?: number | null;
}

export interface ProbeCheck {
  field: string;
  expected: unknown;
  observed: unknown;
  match: boolean;
  /**
   * Realm the value was read in: `window` is the first page's window realm on about:blank; `window@site` is the same
   * page on devicelab's https probe origin, read for browsers that change values for sites (Brave's farbling).
   */
  realm: 'window' | 'window@site';
}

/**
 * Reads the probe values in devicelab's isolated world (`__devicelab`) of a frame; a page target's main frame id is its
 * target id. This is what `startSession` uses.
 */
export async function readBackInWorld(world: CdpProbeWorld, frameId: string): Promise<ProbeValues> {
  const r = await world.evaluate(frameId, PROBE_EXPRESSION);
  if (!r.ok) throw new DeviceLabError('EB_PROTOCOL', `read-back probe threw: ${r.error}`);
  return r.value as ProbeValues;
}

/** Read-back over a plain `CdpClient` (an isolated world named `devicelab-probe` on the page's main frame). */
export async function readBack(cdp: CdpClient, sessionId: string): Promise<ProbeValues> {
  const tree = await cdp.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, sessionId);
  const world = await cdp.send<{ executionContextId: number }>(
    'Page.createIsolatedWorld',
    { frameId: tree.frameTree.frame.id, worldName: 'devicelab-probe' },
    sessionId,
  );
  const r = await cdp.send<{ result: { value: ProbeValues } }>(
    'Runtime.evaluate',
    { expression: PROBE_EXPRESSION, contextId: world.executionContextId, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  return r.result.value;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Client hint keys the probe compares, in `Emulation.UserAgentMetadata` names. */
const CLIENT_HINT_KEYS = [
  'brands',
  'fullVersionList',
  'platform',
  'platformVersion',
  'architecture',
  'model',
  'mobile',
  'bitness',
  'wow64',
  'formFactors',
] as const;

/**
 * The user agent part of the read-back: the string, plus the client hints the requested metadata names (the page
 * reports `getHighEntropyValues()`; only keys the override set are compared).
 */
function userAgentCheck(requested: unknown, v: ProbeValues): { expected: unknown; observed: unknown } | undefined {
  const r = requested as { string?: unknown; clientHints?: Record<string, unknown> } | undefined;
  if (typeof r?.string !== 'string') return undefined;
  // No `navigator.userAgentData` in the probe page (null) or an older probe (undefined): the string alone.
  if (!r.clientHints || v.clientHints == null) return { expected: r.string, observed: v.userAgent };
  const expected: Record<string, unknown> = { string: r.string };
  const observed: Record<string, unknown> = { string: v.userAgent };
  const ch = v.clientHints as Record<string, unknown>;
  for (const k of CLIENT_HINT_KEYS) {
    if (r.clientHints[k] === undefined) continue;
    expected[k] = r.clientHints[k];
    observed[k] = ch[k];
  }
  return { expected, observed };
}

/** Compares read-back values with the plan's requested values for the fields the probe covers. */
export function compareProbe(plan: LaunchPlan, v: ProbeValues): ProbeCheck[] {
  const checks: ProbeCheck[] = [];
  const requested = (field: string) => plan.entries.find((e) => e.field === field && e.mechanism !== 'none');
  const check = (field: string, expected: unknown, observed: unknown) => {
    checks.push({ field, expected, observed, match: same(expected, observed), realm: 'window' });
  };
  const ua = requested('browser.userAgent');
  if (ua && ua.mechanism === 'cdp') {
    const c = userAgentCheck(ua.requested, v);
    if (c) check('browser.userAgent', c.expected, c.observed);
  }
  const hc = requested('cpu.hardwareConcurrency');
  if (hc) check('cpu.hardwareConcurrency', hc.requested, v.hardwareConcurrency);
  const loc = requested('locale');
  if (loc) check('locale', loc.requested, v.locale);
  const tz = requested('timezone');
  if (tz) check('timezone', tz.requested, v.timeZone);
  const langs = requested('browser.settings.languages');
  if (langs) check('browser.settings.languages', langs.requested, v.languages);
  const cs = requested('theme.colorScheme');
  if (cs) check('theme.colorScheme', cs.requested, v.colorScheme);
  const rm = requested('theme.reducedMotion');
  if (rm) check('theme.reducedMotion', rm.requested, v.reducedMotion);
  // Values older probe results do not carry (undefined) are not compared.
  const optional = (field: string, observed: unknown) => {
    const e = requested(field);
    if (e && observed !== undefined) check(field, e.requested, observed);
  };
  optional('theme.contrast', v.contrast);
  optional('theme.reducedTransparency', v.reducedTransparency);
  optional('theme.forcedColors', v.forcedColors);
  optional('input.pointer', v.pointer);
  optional('input.hover', v.hover);
  optional('display.orientation', v.orientation);
  const scr = requested('display.screen');
  if (scr) check('display.screen', scr.requested, v.screen);
  const vp = requested('display.viewport');
  if (vp) check('display.viewport', vp.requested, v.viewport);
  const dpr = requested('display.scaleFactor');
  if (dpr) check('display.scaleFactor', dpr.requested, v.devicePixelRatio);
  const touch = requested('input.touch');
  if (touch) check('input.touch', touch.applied ?? touch.requested, v.maxTouchPoints);
  // Network conditions: what a page can read of them is whether it is online (`network.shaping` offline; other
  // links are approximate by mechanism, and `navigator.onLine` says nothing about their rates).
  const shaping = requested('network.shaping');
  const link = shaping?.applied as { offline?: unknown } | undefined;
  if (shaping?.mechanism === 'cdp' && link?.offline === true && v.onLine !== undefined) {
    check('network.shaping', { online: !link.offline }, { online: v.onLine });
  }
  // WebGL identity: only where a browser mechanism sets it (the devicelab build's hooks, or the host's own value). A
  // script-override entry is delivered by the overlay package, which this read-back does not cover.
  if (v.webgl !== undefined) {
    for (const k of ['unmaskedVendor', 'unmaskedRenderer', 'vendor', 'renderer'] as const) {
      const e = requested(`gpu.webgl.${k}`);
      if (!e || e.mechanism === 'script-override') continue;
      check(`gpu.webgl.${k}`, e.requested, v.webgl ? v.webgl[k] : null);
    }
  }
  return checks;
}

/**
 * The same comparison on values read on devicelab's https probe origin (what sites see), plus the Brave Shields check:
 * a requested default Shields setting is observed as canvas readback farbling (on when any pixel of a solid fill reads
 * back changed). Used for browsers that change values for http(s) pages (plan/brave.ts `readsBackOnSiteOrigin`).
 */
export function compareSiteProbe(plan: LaunchPlan, v: ProbeValues): ProbeCheck[] {
  const checks: ProbeCheck[] = compareProbe(plan, v).map((c) => ({ ...c, realm: 'window@site' as const }));
  const shields = plan.entries.find((e) => e.field === 'browser.settings.shields' && e.mechanism === 'browser-default');
  if (shields && v.canvasModified !== undefined) {
    const expected = { canvasReadbackFarbled: true };
    const observed = {
      canvasReadbackFarbled: typeof v.canvasModified === 'number' && v.canvasModified > 0,
      modifiedPixels: v.canvasModified,
    };
    checks.push({
      field: 'browser.settings.shields',
      expected,
      observed,
      match: observed.canvasReadbackFarbled,
      realm: 'window@site',
    });
  }
  return checks;
}

// ---------------------------------------------------------------------------------------------------------------
// Device and settings read-back on devicelab's probe origin
// ---------------------------------------------------------------------------------------------------------------

/**
 * devicelab's own probe origin. The probe page is navigated there and the request is answered by `Fetch`
 * interception, so no network or server is involved; https makes it a secure context, which permissions, geolocation,
 * sensors and media devices need (about:blank has an opaque origin, where none of them answer). The name is in the
 * reserved `.invalid` TLD, so no page a test opens shares the origin, and the probe-only grants made there (geolocation,
 * camera and microphone, to read the position and the device list) touch no other origin.
 */
export const PROBE_ORIGIN = 'https://probe.devicelab.invalid';
export const PROBE_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>devicelab probe</title></head></html>';

/** Page API class of each sensor type. */
const SENSOR_CLASSES: Record<string, string> = {
  accelerometer: 'Accelerometer',
  'linear-acceleration': 'LinearAccelerationSensor',
  gravity: 'GravitySensor',
  gyroscope: 'Gyroscope',
  magnetometer: 'Magnetometer',
  'absolute-orientation': 'AbsoluteOrientationSensor',
  'relative-orientation': 'RelativeOrientationSensor',
  'ambient-light': 'AmbientLightSensor',
};
const MEDIA_KINDS = { cameras: 'videoinput', microphones: 'audioinput', speakers: 'audiooutput' } as const;
const SETTINGS_READ = ['doNotTrack', 'globalPrivacyControl', 'defaultFontSize'] as const;

/** What the device read-back reads, derived from the plan. */
export interface DeviceProbeSpec {
  permissions: string[];
  geolocation: boolean;
  sensors: { type: string; className: string; reading: boolean }[];
  media: boolean;
  settings: (typeof SETTINGS_READ)[number][];
}

type Entry = LaunchPlan['entries'][number];
const active = (e: Entry) => e.mechanism !== 'none' && e.expected !== 'unsupported';

const sensorExpectation = (e: Entry): { available: boolean; reading?: Record<string, number> } => {
  const target = (e.applied ?? e.requested) as { available?: boolean; reading?: Record<string, number> };
  return target.reading ? { available: true, reading: target.reading } : { available: target.available !== false };
};

/** The device read-back the plan needs, or undefined when it planned nothing the probe origin can verify. */
export function deviceProbeSpec(plan: LaunchPlan): DeviceProbeSpec | undefined {
  const entries = plan.entries.filter(active);
  const spec: DeviceProbeSpec = {
    permissions: entries
      .filter((e) => e.field.startsWith('permissions.') && e.field !== 'permissions.prompts' && e.mechanism === 'cdp')
      .map((e) => e.field.slice('permissions.'.length)),
    geolocation: entries.some((e) => e.field === 'devices.geolocation' && e.mechanism === 'cdp'),
    sensors: entries
      .filter((e) => e.field.startsWith('devices.sensors.') && e.mechanism === 'cdp')
      .flatMap((e) => {
        const type = e.field.slice('devices.sensors.'.length);
        const className = SENSOR_CLASSES[type];
        return className ? [{ type, className, reading: sensorExpectation(e).reading !== undefined }] : [];
      }),
    media: entries.some((e) => e.field in MEDIA_FIELDS && e.mechanism === 'switch'),
    settings: SETTINGS_READ.filter((k) => entries.some((e) => e.field === `browser.settings.${k}`)),
  };
  const empty =
    !spec.permissions.length && !spec.geolocation && !spec.sensors.length && !spec.media && !spec.settings.length;
  return empty ? undefined : spec;
}

const MEDIA_FIELDS: Record<string, keyof typeof MEDIA_KINDS> = {
  'devices.cameras': 'cameras',
  'devices.microphones': 'microphones',
  'devices.speakers': 'speakers',
};

/** Step 1: the permission states, before devicelab grants anything on the probe origin. */
export function permissionsExpression(spec: DeviceProbeSpec): string {
  return `/*devicelab:permissions ${JSON.stringify(spec.permissions)}*/ (async () => {
  const states = {};
  for (const name of ${JSON.stringify(spec.permissions)}) {
    try { states[name] = (await navigator.permissions.query({ name })).state; }
    catch (e) { states[name] = 'error: ' + e.name; }
  }
  return { origin: location.origin, permissions: states };
})()`;
}

/** Step 2: position, sensors, media device counts and settings (after the probe-only grants). */
export function devicesExpression(spec: DeviceProbeSpec): string {
  return `/*devicelab:devices ${JSON.stringify(spec)}*/ (async () => {
  const spec = ${JSON.stringify(spec)};
  const out = { origin: location.origin };
  if (spec.geolocation) {
    out.geolocation = await new Promise((res) => {
      navigator.geolocation.getCurrentPosition(
        (p) => { const c = p.coords; res({ latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy,
          altitude: c.altitude, altitudeAccuracy: c.altitudeAccuracy, heading: c.heading, speed: c.speed }); },
        (e) => res({ error: e.code, message: e.message }),
        { timeout: 3000, maximumAge: 0 });
    });
  }
  const sensor = (cls, want) => new Promise((res) => {
    const C = self[cls];
    if (typeof C !== 'function') return res({ state: 'no-api' });
    let s;
    try { s = new C({ frequency: 10 }); } catch (e) { return res({ state: 'absent', error: e.name }); }
    let t;
    let activated = false;
    const done = (v) => { clearTimeout(t); try { s.stop(); } catch {} res(v); };
    t = setTimeout(() => done({ state: activated ? 'no-reading' : 'timeout' }), 2000);
    s.onerror = (e) => done({ state: 'absent', error: e.error ? e.error.name : 'error' });
    s.onactivate = () => { activated = true; if (!want) done({ state: 'available' }); };
    s.onreading = () => {
      const r = 'quaternion' in s ? { quaternion: Array.from(s.quaternion || []) }
        : 'illuminance' in s ? { illuminance: s.illuminance } : { x: s.x, y: s.y, z: s.z };
      done({ state: 'reading', reading: r });
    };
    s.start();
  });
  if (spec.sensors.length) {
    out.sensors = {};
    const read = await Promise.all(spec.sensors.map((x) => sensor(x.className, x.reading)));
    spec.sensors.forEach((x, i) => { out.sensors[x.type] = read[i]; });
  }
  if (spec.media) {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const real = list.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
      const count = (kind) => real.filter((d) => d.kind === kind).length;
      out.media = { videoinput: count('videoinput'), audioinput: count('audioinput'), audiooutput: count('audiooutput'),
        labels: real.map((d) => d.kind + ': ' + d.label) };
    } catch (e) { out.media = { error: e.name }; }
  }
  if (spec.settings.length) {
    out.settings = {
      doNotTrack: navigator.doNotTrack === '1',
      globalPrivacyControl: typeof navigator.globalPrivacyControl === 'boolean' ? navigator.globalPrivacyControl : null,
      defaultFontSize: parseFloat(getComputedStyle(document.documentElement).fontSize),
    };
  }
  return out;
})()`;
}

export type SensorObservation =
  | {
      state: 'reading';
      reading: { x?: number | null; y?: number | null; z?: number | null; quaternion?: number[] } & Record<
        string,
        unknown
      >;
    }
  | { state: 'available' | 'no-api' | 'no-reading' | 'timeout' }
  | { state: 'absent'; error?: string };

export interface DeviceProbeValues {
  origin: string;
  permissions?: Record<string, string>;
  geolocation?: Record<string, number | null> | { error: number; message?: string };
  sensors?: Record<string, SensorObservation>;
  media?: { videoinput: number; audioinput: number; audiooutput: number; labels?: string[] } | { error: string };
  settings?: { doNotTrack: boolean; globalPrivacyControl: boolean | null; defaultFontSize: number };
}

/** What a page observes of a sensor, in the shape of the plan's expectation. */
function sensorObserved(type: string, o: SensorObservation | undefined): unknown {
  if (!o) return null;
  if (o.state === 'absent' || o.state === 'no-api') return { available: false };
  if (o.state === 'available') return { available: true };
  // Started but never activated nor failed: nothing a page could rely on either way.
  if (o.state === 'timeout') return { available: null };
  if (o.state !== 'reading') return { available: true, reading: null };
  const r = o.reading;
  if (type.endsWith('-orientation') && r.quaternion) {
    const [x = 0, y = 0, z = 0, w = 0] = r.quaternion;
    return { available: true, reading: { x, y, z, w } };
  }
  if ('illuminance' in r) return { available: true, reading: { value: r.illuminance } };
  return { available: true, reading: { x: r.x ?? null, y: r.y ?? null, z: r.z ?? null } };
}

/** Quaternions within Chromium's 0.1 degree orientation rounding (q and -q are the same rotation). */
const QUATERNION_TOLERANCE = 0.005;

function sensorMatch(type: string, expected: unknown, observed: unknown): boolean {
  const e = expected as { available: boolean; reading?: Record<string, number> };
  const o = observed as { available: boolean; reading?: Record<string, number | null> | null } | null;
  if (!o || o.available !== e.available) return false;
  if (!e.reading) return true;
  if (!o.reading) return false;
  const keys = Object.keys(e.reading);
  if (type.endsWith('-orientation')) {
    const er = e.reading as Record<string, number>;
    const norm = Math.hypot(...keys.map((k) => er[k] ?? 0)) || 1;
    const dot = keys.reduce((s, k) => s + ((er[k] ?? 0) / norm) * Number(o.reading?.[k] ?? Number.NaN), 0);
    const sign = dot < 0 ? -1 : 1;
    return keys.every(
      (k) => Math.abs((er[k] ?? 0) / norm - sign * Number(o.reading?.[k] ?? Number.NaN)) <= QUATERNION_TOLERANCE,
    );
  }
  return keys.every((k) => {
    const v = o.reading?.[k];
    return typeof v === 'number' && Math.abs(v - (e.reading?.[k] ?? 0)) <= 1e-9;
  });
}

/** Compares the device read-back with the plan's requested (or applied) values. */
export function compareDeviceProbe(plan: LaunchPlan, v: DeviceProbeValues): ProbeCheck[] {
  const checks: ProbeCheck[] = [];
  const check = (field: string, expected: unknown, observed: unknown, match = same(expected, observed)) => {
    checks.push({ field, expected, observed, match, realm: 'window' });
  };
  for (const e of plan.entries.filter(active)) {
    if (e.field.startsWith('permissions.') && e.mechanism === 'cdp' && v.permissions) {
      const name = e.field.slice('permissions.'.length);
      check(e.field, e.requested, v.permissions[name] ?? null);
    } else if (e.field === 'devices.geolocation' && e.mechanism === 'cdp' && v.geolocation) {
      const expected = (e.applied ?? e.requested) as Record<string, number>;
      const g = v.geolocation as Record<string, unknown>;
      const observed =
        'error' in g
          ? { error: g.error, message: g.message }
          : Object.fromEntries(Object.keys(expected).map((k) => [k, g[k] ?? null]));
      check(e.field, expected, observed);
    } else if (e.field.startsWith('devices.sensors.') && e.mechanism === 'cdp' && v.sensors) {
      const type = e.field.slice('devices.sensors.'.length);
      if (!(type in v.sensors)) continue;
      const expected = sensorExpectation(e);
      const observed = sensorObserved(type, v.sensors[type]);
      check(e.field, expected, observed, sensorMatch(type, expected, observed));
    } else if (e.field in MEDIA_FIELDS && e.mechanism === 'switch' && v.media) {
      const kind = MEDIA_KINDS[MEDIA_FIELDS[e.field] as keyof typeof MEDIA_KINDS];
      const expected = { count: Array.isArray(e.requested) ? e.requested.length : 0 };
      const observed = 'error' in v.media ? { error: v.media.error } : { count: v.media[kind] };
      check(e.field, expected, observed);
    } else if (e.field.startsWith('browser.settings.') && v.settings) {
      const k = e.field.slice('browser.settings.'.length);
      if ((SETTINGS_READ as readonly string[]).includes(k)) {
        check(e.field, e.requested, v.settings[k as (typeof SETTINGS_READ)[number]]);
      }
    }
  }
  return checks;
}
