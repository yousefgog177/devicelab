/**
 * The device API, permission, network and privacy-setting values a lite session presents, derived from a resolved
 * profile, and their plan entries (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md). Pure: no DOM; the
 * APIs themselves are devices.ts.
 *
 * The values both engines present come from @devicelab/surface, the package full mode reads them from too: battery
 * values and the spec's defaults, gamepad ids, sensor rounding, the link a network preset describes with the
 * `navigator.connection` values for it, and the keyboard layout tables with Chromium's `getLayoutMap()` rules.
 *
 * Statuses: what lite supplies through its own implementation of an API is `reported` (the page reads the profile
 * value; no device, sensor, network or OS layout behind it). Two are `exact` when the read-back confirms them: the
 * Do Not Track and Global Privacy Control settings, which lite presents both to scripts and in the `DNT` and
 * `Sec-GPC` headers of every request it makes, and the geolocation permission, whose state lite's own geolocation
 * enforces. An API the browser version lacks (compatibility data) stays absent and its entry is `unsupported`.
 */
import type { Reason, ResolvedProfile, ResolvedProfileValue } from '@devicelab/schema';
import {
  type BatteryValues,
  batteryValues,
  chromiumLayoutMap,
  findKeyboardLayout,
  type GamepadValues,
  gamepadValues,
  type NetworkInformationValues,
  networkInformationValues,
  pageSensorReading,
  SENSOR_CLASSES,
  SENSOR_ROUNDING,
  sensorReading,
  shapingLink,
} from '@devicelab/surface';
import { available, type CompatTarget, compatTable } from './compat.js';
import type { EngineFamily, LitePlanEntry } from './platform.js';

export type PermissionState = 'granted' | 'denied' | 'prompt';
export type PromptAnswer = 'accept' | 'deny' | 'dismiss' | 'manual';

/** One media device `enumerateDevices()` lists. */
export interface MediaDeviceValues {
  kind: 'videoinput' | 'audioinput' | 'audiooutput';
  /** The part reference (`camera/integrated-hd`). */
  ref: string;
  label: string;
}

/** A position `getCurrentPosition()` reports. */
export interface GeolocationValues {
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude?: number;
  altitudeAccuracy?: number;
  heading?: number;
  speed?: number;
}

/** What a sensor of one type reports: whether the device has it and, with readings, what a page reads. */
export interface SensorValues {
  available: boolean;
  /** `x`, `y`, `z` for motion sensors (after Chromium's rounding), `x`, `y`, `z`, `w` for orientation sensors. */
  reading?: Record<string, number>;
}

/**
 * The values lite's device, permission, network and privacy APIs answer with (devices.ts). Changed in place by a
 * runtime update, so installed windows read the new values; `decisions` is session state (prompt answers).
 */
export interface LiteApis {
  /** Permission states the profile sets (`permissions.<name>`). */
  permissions: Record<string, PermissionState>;
  /** How lite answers a permission prompt (`permissions.prompts`; default `manual`: no one answers). */
  prompts: PromptAnswer;
  /** Permission states set by answered prompts during the session (kept across runtime updates). */
  decisions: Record<string, PermissionState>;
  geolocation?: GeolocationValues;
  sensors: Record<string, SensorValues>;
  battery: BatteryValues;
  gamepads: GamepadValues[];
  media: MediaDeviceValues[];
  /** The `getLayoutMap()` entries, in Chromium's key order, and the layout they come from. */
  keyboard: { layout: string; entries: [string, string][] };
  network: NetworkInformationValues;
  doNotTrack: boolean;
  globalPrivacyControl: boolean;
}

const why = (code: Reason['code'], detail?: string): Reason => (detail ? { code, detail } : { code });

/** Permission names each engine family's `navigator.permissions.query()` accepts (others reject with a TypeError). */
export const PERMISSION_NAMES: Record<EngineFamily, readonly string[]> = {
  chromium: [
    'accelerometer',
    'ambient-light-sensor',
    'background-fetch',
    'background-sync',
    'camera',
    'captured-surface-control',
    'clipboard-read',
    'clipboard-write',
    'display-capture',
    'geolocation',
    'gyroscope',
    'idle-detection',
    'keyboard-lock',
    'local-fonts',
    'magnetometer',
    'microphone',
    'midi',
    'notifications',
    'payment-handler',
    'periodic-background-sync',
    'persistent-storage',
    'pointer-lock',
    'push',
    'screen-wake-lock',
    'storage-access',
    'top-level-storage-access',
    'window-management',
  ],
  gecko: [
    'camera',
    'geolocation',
    'microphone',
    'midi',
    'notifications',
    'persistent-storage',
    'push',
    'screen-wake-lock',
    'storage-access',
  ],
  webkit: ['camera', 'geolocation', 'microphone', 'notifications', 'push', 'screen-wake-lock'],
};

/**
 * The state of a permission the profile does not set: Chromium grants these without a prompt (its permission
 * defaults); everything else asks (`prompt`).
 */
export const GRANTED_BY_DEFAULT: Record<EngineFamily, readonly string[]> = {
  chromium: [
    'accelerometer',
    'ambient-light-sensor',
    'background-fetch',
    'background-sync',
    'clipboard-write',
    'gyroscope',
    'magnetometer',
    'midi',
    'payment-handler',
    'screen-wake-lock',
  ],
  gecko: [],
  webkit: [],
};

/** Permissions that are `denied` in insecure contexts whatever the setting (powerful features). */
export const SECURE_ONLY_PERMISSIONS = new Set(['geolocation', 'notifications', 'camera', 'microphone']);

/** The number of slots `getGamepads()` returns in Chromium (eight on Edge 159 and Brave 159). */
export const CHROMIUM_GAMEPAD_SLOTS = 8;

const MEDIA_KINDS = {
  cameras: 'videoinput',
  microphones: 'audioinput',
  speakers: 'audiooutput',
} as const;

/** The permission whose grant exposes a media kind's devices. */
export const MEDIA_PERMISSION: Record<MediaDeviceValues['kind'], string> = {
  videoinput: 'camera',
  audioinput: 'microphone',
  audiooutput: 'microphone',
};

const BCD = 'research/browsers/bcd-ranges.json';
const OTHER_DEVICES: Record<string, string> = {
  authenticators: 'virtual WebAuthn authenticators are not implemented in lite (navigator.credentials is not modelled)',
  bluetooth: 'Web Bluetooth is not implemented in lite',
  hid: 'WebHID is not implemented in lite',
  usb: 'WebUSB is not implemented in lite',
  serial: 'Web Serial is not implemented in lite',
  nfc: 'Web NFC is not implemented in lite',
  xr: 'WebXR is not implemented in lite',
};

export interface DeriveApisInput {
  resolved: ResolvedProfile;
  family: EngineFamily;
  browser: string;
  compat?: CompatTarget;
  entry: (e: LitePlanEntry) => void;
}

/** The device and privacy values for a profile, with their plan entries. */
export function deriveApis({ resolved, family, browser, compat, entry }: DeriveApisInput): LiteApis {
  const v: ResolvedProfileValue = resolved.value;
  const table = compat ? compatTable(compat) : undefined;
  const has = (id: string) => !!table && available(table.support.get(id) ?? 'no');
  const target = compat ? `${compat.browser} ${compat.version}` : browser;
  const lacks = (api: string, id: string) => `${target} has no ${api} (${BCD}#${id}), so the page keeps it absent`;
  const unsupported = (field: string, requested: unknown, detail: string) =>
    entry({ field, requested, expected: 'unsupported', mechanismDetail: 'none', reason: why('no-mechanism', detail) });

  // --- permissions -----------------------------------------------------------------------------------------------
  const permissions: Record<string, PermissionState> = {};
  let prompts: PromptAnswer = 'manual';
  const queryApi = has('api.Navigator.permissions') && has('api.Permissions.query');
  for (const [name, setting] of Object.entries(v.permissions ?? {})) {
    if (setting === undefined) continue;
    if (name === 'prompts') {
      prompts = setting as PromptAnswer;
      entry(
        setting === 'manual'
          ? {
              field: 'permissions.prompts',
              requested: setting,
              expected: 'reported',
              mechanismDetail: 'lite:permission prompts are left unanswered',
              note: 'no one answers a prompt: a request that needs one (getCurrentPosition with the permission at prompt) stays pending, as with no user at the browser',
            }
          : {
              field: 'permissions.prompts',
              requested: setting,
              expected: 'approximate',
              mechanismDetail: 'lite:geolocation permission prompts answered by the setting',
              reason: why(
                'mechanism-limited',
                'lite answers the prompts of the permission requests it implements (geolocation); it implements no other request that prompts (getUserMedia, Notification.requestPermission)',
              ),
              note: 'accept grants for the session and deny denies for the session (the permission state changes and PermissionStatus fires change); dismiss fails the request and leaves the state at prompt',
            },
      );
      continue;
    }
    const field = `permissions.${name}`;
    if (setting !== 'granted' && setting !== 'denied' && setting !== 'prompt') {
      unsupported(field, setting, `"${String(setting)}" is not a permission state`);
      continue;
    }
    if (!queryApi) {
      unsupported(field, setting, lacks('navigator.permissions.query()', 'api.Permissions.query'));
      continue;
    }
    if (!PERMISSION_NAMES[family].includes(name)) {
      unsupported(field, setting, `${browser} has no "${name}" permission: navigator.permissions.query() rejects it`);
      continue;
    }
    permissions[name] = setting;
    const enforced = name === 'geolocation' && has('api.Navigator.geolocation');
    entry({
      field,
      requested: setting,
      expected: enforced ? 'exact' : 'reported',
      mechanismDetail: enforced
        ? "lite:navigator.permissions.query+lite's geolocation"
        : 'lite:navigator.permissions.query',
      note: enforced
        ? "for every origin (the profile names none); lite's getCurrentPosition and watchPosition follow the state; insecure contexts read denied, as in browsers"
        : `for every origin (the profile names none); insecure contexts read ${SECURE_ONLY_PERMISSIONS.has(name) ? 'denied' : 'the setting'}; lite implements no API this permission gates, so nothing else follows the state`,
      probe: true,
    });
  }

  // --- devices ---------------------------------------------------------------------------------------------------
  const dv = v.devices ?? {};
  let geolocation: GeolocationValues | undefined;
  const g = dv.geolocation;
  if (g && 'route' in g) {
    unsupported(
      'devices.geolocation',
      g,
      'a geolocation route is replayed by @devicelab/vdev; lite has no route player',
    );
  } else if (g) {
    if (!has('api.Navigator.geolocation'))
      unsupported('devices.geolocation', g, lacks('navigator.geolocation', 'api.Navigator.geolocation'));
    else {
      geolocation = { latitude: g.latitude, longitude: g.longitude, accuracy: g.accuracy ?? 50 };
      for (const k of ['altitude', 'altitudeAccuracy', 'heading', 'speed'] as const) {
        const x = g[k];
        if (x !== undefined) geolocation[k] = x;
      }
      entry({
        field: 'devices.geolocation',
        requested: g,
        ...(g.accuracy === undefined ? { applied: geolocation } : {}),
        expected: 'reported',
        mechanismDetail: 'lite:navigator.geolocation (getCurrentPosition, watchPosition)',
        note: `the position lite's Geolocation API answers with after the geolocation permission (granted, or a prompt answered by permissions.prompts)${g.accuracy === undefined ? '; accuracy 50 m when the profile gives none, as full mode sends it' : ''}; watchers get the new position on env.update()`,
        probe: true,
      });
    }
  }

  const sensors: Record<string, SensorValues> = {};
  for (const [type, s] of Object.entries(dv.sensors ?? {})) {
    if (!s) continue;
    const field = `devices.sensors.${type}`;
    const isAvailable = s.available !== false;
    const requested = s.readings ? { available: isAvailable, readings: s.readings } : { available: isAvailable };
    const cls = SENSOR_CLASSES[type];
    if (!cls) {
      unsupported(field, requested, `no Generic Sensor class reads "${type}"`);
      continue;
    }
    if (!has(`api.${cls}`)) {
      unsupported(
        field,
        requested,
        `${target} has no ${cls} by default (${BCD}#api.${cls}), so no page reads this sensor`,
      );
      continue;
    }
    const values: SensorValues = { available: isAvailable };
    if (isAvailable && s.readings) values.reading = pageSensorReading(type, sensorReading(type, s.readings));
    sensors[type] = values;
    const applied = values.reading ? { available: true, reading: values.reading } : { available: isAvailable };
    entry({
      field,
      requested,
      ...(JSON.stringify(applied) !== JSON.stringify(requested) ? { applied } : {}),
      expected: 'reported',
      mechanismDetail: `lite:${cls}`,
      note: [
        isAvailable
          ? `start() activates the sensor${values.reading ? ' and fires reading with the profile reading (again when env.update() changes it)' : ' (no readings in the profile: hasReading stays false)'}`
          : 'start() fails with a NotReadableError SensorErrorEvent, as on a device without the sensor',
        SENSOR_ROUNDING[type] !== undefined && s.readings
          ? "applied is the reading after Chromium's sensor rounding, which is what a page reads"
          : undefined,
      ]
        .filter(Boolean)
        .join('; '),
      probe: true,
    });
  }

  const battery = batteryValues(dv.battery ?? {});
  if (dv.battery !== undefined) {
    if (!has('api.Navigator.getBattery')) {
      unsupported('devices.battery', dv.battery, lacks('navigator.getBattery()', 'api.Navigator.getBattery'));
    } else {
      entry({
        field: 'devices.battery',
        requested: dv.battery,
        ...(JSON.stringify(battery) !== JSON.stringify(dv.battery) ? { applied: battery } : {}),
        expected: 'reported',
        mechanismDetail: 'lite:navigator.getBattery (BatteryManager)',
        note: 'values the profile leaves out follow the spec defaults (level 1, charging, chargingTime 0 when full, dischargingTime Infinity); env.update() fires chargingchange, chargingtimechange, dischargingtimechange and levelchange in that order (untrusted events)',
        probeExpect: { battery },
        probe: true,
      });
    }
  }

  let gamepads: GamepadValues[] = [];
  if (dv.gamepads?.length) {
    const parts: Record<string, Record<string, unknown>> = {};
    for (const ref of dv.gamepads) {
      const data = resolved.partFiles?.[ref]?.data;
      if (data && typeof data === 'object') parts[ref] = data as Record<string, unknown>;
    }
    if (!has('api.Navigator.getGamepads')) {
      unsupported('devices.gamepads', dv.gamepads, lacks('navigator.getGamepads()', 'api.Navigator.getGamepads'));
    } else {
      const result = gamepadValues(dv.gamepads, parts);
      gamepads = result.pads;
      const slots = family === 'chromium' ? CHROMIUM_GAMEPAD_SLOTS : gamepads.length;
      const read = gamepads
        .filter((pad) => pad.index < slots)
        .map(({ ref: _ref, ...pad }) => ({
          ...pad,
          connected: true,
          ...(pad.effects.length > 0 ? { playEffect: 'complete' } : {}),
        }));
      entry({
        field: 'devices.gamepads',
        requested: dv.gamepads,
        applied: gamepads,
        expected: 'reported',
        mechanismDetail: 'lite:navigator.getGamepads (Gamepad, GamepadButton, GamepadHapticActuator)',
        note: [
          `getGamepads() lists the profile's pads (buttons and axes at rest) in ${family === 'chromium' ? `${CHROMIUM_GAMEPAD_SLOTS} slots, as Chromium 159 has` : 'a list as long as the highest pad index'}; gamepadconnected fires once per pad after the load event; vibrationActuator.playEffect() resolves "complete" after the effect duration; env.update() disconnects removed pads and connects added ones`,
          result.missing.length > 0
            ? `no part data for ${result.missing.join(', ')}: the id is built from the reference`
            : 'ids are Chromium HID gamepad ids from each part label, vendorId and productId unless the part gives gamepadId',
        ].join('; '),
        probeExpect: { gamepads: { slots, pads: read } },
        probe: true,
      });
    }
  }

  const media: MediaDeviceValues[] = [];
  const enumerate = has('api.Navigator.mediaDevices') && has('api.MediaDevices.enumerateDevices');
  for (const [key, kind] of Object.entries(MEDIA_KINDS) as [keyof typeof MEDIA_KINDS, MediaDeviceValues['kind']][]) {
    const refs = dv[key];
    if (!refs?.length) continue;
    const field = `devices.${key}`;
    if (!enumerate) {
      unsupported(field, refs, lacks('navigator.mediaDevices.enumerateDevices()', 'api.MediaDevices.enumerateDevices'));
      continue;
    }
    const devices = refs.map((ref) => {
      const data = resolved.partFiles?.[ref]?.data as { label?: unknown } | undefined;
      const label = typeof data?.label === 'string' && data.label ? data.label : ref.replace(/^[a-z]+\//, '');
      return { kind, ref, label };
    });
    media.push(...devices);
    entry({
      field,
      requested: refs,
      applied: { count: devices.length, labels: devices.map((d) => d.label) },
      expected: 'reported',
      mechanismDetail: 'lite:navigator.mediaDevices.enumerateDevices',
      note: `enumerateDevices() lists the profile's ${kind} devices with their part labels once the ${MEDIA_PERMISSION[kind]} permission is granted, else one ${kind} entry with an empty deviceId and label, as the spec's exposure rules give; no default or communications entries; getUserMedia() is not implemented (no media is captured)`,
      probeExpect: { count: devices.length },
      probe: true,
    });
  }
  for (const [key, detail] of Object.entries(OTHER_DEVICES)) {
    const val = (dv as Record<string, unknown>)[key];
    if (Array.isArray(val) && val.length) unsupported(`devices.${key}`, val, detail);
  }

  // --- keyboard layout -------------------------------------------------------------------------------------------
  const requestedLayout = v.input?.keyboardLayout;
  const record = requestedLayout ? findKeyboardLayout(requestedLayout) : undefined;
  const fallback = findKeyboardLayout('en-US');
  const map = record
    ? chromiumLayoutMap(record)
    : fallback
      ? chromiumLayoutMap(fallback)
      : { layout: 'none', entries: [] };
  const keyboard = { layout: map.layout, entries: map.entries };
  if (requestedLayout !== undefined) {
    const keyboardApi = has('api.Navigator.keyboard') && has('api.Keyboard.getLayoutMap');
    if (!record) {
      unsupported(
        'input.keyboardLayout',
        requestedLayout,
        `no tables for ${requestedLayout} in research/os/keyboard-layouts.json`,
      );
    } else if (!keyboardApi) {
      unsupported(
        'input.keyboardLayout',
        requestedLayout,
        `${lacks('navigator.keyboard.getLayoutMap()', 'api.Keyboard.getLayoutMap')}; lite dispatches no key events from a layout`,
      );
    } else {
      const sameOs = record.os === v.os.name;
      entry({
        field: 'input.keyboardLayout',
        requested: requestedLayout,
        ...(record.id !== requestedLayout ? { applied: record.id } : {}),
        expected: sameOs ? 'reported' : 'approximate',
        mechanismDetail: 'lite:navigator.keyboard.getLayoutMap',
        ...(sameOs
          ? {}
          : {
              reason: why(
                'mechanism-limited',
                `the ${v.os.name} tables of ${record.id} are needs-probe in research/os/keyboard-layouts.json; the map comes from the ${record.os} tables of the same layout, so dead-key characters can differ from ${v.os.name}`,
              ),
            }),
        note: [
          `getLayoutMap() answers with the ${map.layout} map from the ${record.os === 'linux' ? 'XKB' : record.os} tables (${record.xkb ?? record.id}) by Chromium's rules, as full mode's page script does`,
          map.substitute,
          'lite dispatches no key events of its own: events a test dispatches carry what the test gives them',
        ]
          .filter(Boolean)
          .join('; '),
        probeExpect: { layoutMap: Object.fromEntries(map.entries) },
        probe: true,
      });
    }
  }

  // --- network conditions ----------------------------------------------------------------------------------------
  const shaping = v.network?.shaping;
  const link = shaping ? shapingLink(shaping) : undefined;
  const network = networkInformationValues(link);
  if (shaping !== undefined) {
    const connection = has('api.Navigator.connection') && has('api.NetworkInformation');
    if (!link) {
      unsupported('network.shaping', shaping, 'network.shaping has neither a preset nor custom values to apply');
    } else if (link.offline) {
      entry({
        field: 'network.shaping',
        requested: shaping,
        applied: { onLine: false },
        expected: 'reported',
        mechanismDetail: "lite:navigator.onLine+offline lite fetch, page loads and jsdom's requests",
        note: "navigator.onLine is false; lite's fetch rejects with a TypeError (Failed to fetch), page.goto() fails with net::ERR_INTERNET_DISCONNECTED, and the requests jsdom makes for subresources and XMLHttpRequest fail; env.update() fires offline and online on every window",
        probeExpect: { online: false },
        probe: true,
      });
    } else {
      const lost = (
        ['jitterMs', 'jitterDistribution', 'loss', 'reorder', 'duplicate', 'queue', 'upKbps'] as const
      ).filter((k) => link[k] !== undefined && link[k] !== 0);
      entry({
        field: 'network.shaping',
        requested: shaping,
        applied: network,
        expected: 'reported',
        mechanismDetail: connection ? 'lite:navigator.connection+navigator.onLine' : 'lite:navigator.onLine',
        deviation: `lite has no network stack to shape: requests over the node transport get no added latency or rate limit${lost.length ? `, and ${lost.join(', ')} have nothing to apply to` : ''}`,
        note: connection
          ? "navigator.connection reports the link's effectiveType, rtt and downlink with Chromium's rounding and caps (rtt in 50 ms steps up to 3 s, downlink in 50 kbit/s steps up to 10 Mbit/s) but without its per-host noise; env.update() fires change on it"
          : `${target} has no navigator.connection; navigator.onLine is true`,
        probeExpect: connection
          ? {
              online: true,
              effectiveType: network.effectiveType,
              rtt: network.rtt,
              downlink: network.downlink,
              saveData: network.saveData,
            }
          : { online: true },
        probe: true,
      });
    }
    if (shaping.schedule?.length) {
      unsupported(
        'network.shaping.schedule',
        shaping.schedule,
        'a time-varying link needs a scheduler; lite has none (apply changes with env.update())',
      );
    }
  }

  // --- privacy settings ------------------------------------------------------------------------------------------
  const s = v.browser.settings ?? {};
  // The header goes with the script value: a version without navigator.doNotTrack sends no DNT either.
  const doNotTrack = s.doNotTrack === true && has('api.Navigator.doNotTrack');
  if (s.doNotTrack !== undefined) {
    if (!has('api.Navigator.doNotTrack')) {
      unsupported(
        'browser.settings.doNotTrack',
        s.doNotTrack,
        lacks('navigator.doNotTrack', 'api.Navigator.doNotTrack'),
      );
    } else {
      entry({
        field: 'browser.settings.doNotTrack',
        requested: s.doNotTrack,
        expected: 'exact',
        mechanismDetail: 'lite:navigator.doNotTrack+DNT header',
        note: `navigator.doNotTrack is ${doNotTrack ? '"1"' : family === 'gecko' ? '"unspecified"' : 'null'}${doNotTrack ? ', and lite sends DNT: 1 with its fetch, page loads and the requests jsdom makes (subresources, XMLHttpRequest)' : ', and lite sends no DNT header'}`,
        probe: true,
      });
    }
  }
  const globalPrivacyControl = s.globalPrivacyControl === true && has('api.Navigator.globalPrivacyControl');
  if (s.globalPrivacyControl !== undefined) {
    if (!has('api.Navigator.globalPrivacyControl')) {
      unsupported(
        'browser.settings.globalPrivacyControl',
        s.globalPrivacyControl,
        lacks('navigator.globalPrivacyControl', 'api.Navigator.globalPrivacyControl'),
      );
    } else {
      entry({
        field: 'browser.settings.globalPrivacyControl',
        requested: s.globalPrivacyControl,
        expected: 'exact',
        mechanismDetail: 'lite:navigator.globalPrivacyControl+Sec-GPC header',
        note: globalPrivacyControl
          ? 'navigator.globalPrivacyControl is true, and lite sends Sec-GPC: 1 with its fetch, page loads and the requests jsdom makes'
          : 'navigator.globalPrivacyControl is false, and lite sends no Sec-GPC header',
        probe: true,
      });
    }
  }

  return {
    permissions,
    prompts,
    decisions: {},
    ...(geolocation ? { geolocation } : {}),
    sensors,
    battery,
    gamepads,
    media,
    keyboard,
    network,
    doNotTrack,
    globalPrivacyControl,
  };
}
