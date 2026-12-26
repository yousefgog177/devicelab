// permissions and devices: permission names and the device APIs a browser version exposes (plans/03 §1.12, §1.13, §6).

import { PERMISSION_NAMES } from '@devicelab/schema';
import { defineRule, type RuleContext } from '../engine.js';
import type { RulesProfile } from '../types.js';
import { bcdCovers, bcdTarget } from '../util.js';

const BCD_RANGES = 'research/browsers/bcd-ranges.json';
const PERMISSION_PREFIX = 'api.Permissions.permission_';

/** The permission names a profile sets (every `permissions` key but `prompts`). */
function permissionNames(p: RulesProfile): string[] {
  return Object.keys(p.permissions ?? {})
    .filter((k) => k !== 'prompts' && (p.permissions as Record<string, unknown>)[k] !== undefined)
    .sort();
}

/** Whether a desktop browser version exposes a BCD feature; undefined when BCD has no answer for the profile. */
export function exposes(p: RulesProfile, ctx: RuleContext, feature: string): boolean | undefined {
  const t = bcdTarget(p);
  const ranges = ctx.data.platform.bcd.features[feature];
  if (t === undefined || ranges === undefined) return undefined;
  const r = ranges[t.browser];
  return r === undefined ? undefined : bcdCovers(r, t.version);
}

export const permNameKnown = defineRule({
  id: 'perm.name-known',
  category: 'permissions',
  severity: 'error',
  title: 'Every permission name is a Permissions Registry name or one a browser recognises',
  cites: ['https://w3c.github.io/permissions-registry/', 'https://w3c.github.io/permissions/#permissions', BCD_RANGES],
  appliesTo: (p) => permissionNames(p).length > 0,
  check(p, report, ctx) {
    const registry: readonly string[] = PERMISSION_NAMES;
    for (const name of permissionNames(p)) {
      if (registry.includes(name) || ctx.data.platform.bcd.features[`${PERMISSION_PREFIX}${name}`] !== undefined)
        continue;
      report.fail(
        `permissions.${name}`,
        `"${name}" is neither a Permissions Registry name (${registry.join(', ')}) nor a permission name BCD records for any browser`,
      );
    }
  },
});

export const permApiExists = defineRule({
  id: 'perm.api-exists',
  category: 'permissions',
  severity: 'error',
  title: "A permission is set only when the browser version's Permissions API knows its name",
  cites: [`${BCD_RANGES}#api.Permissions`, 'https://w3c.github.io/permissions/#dom-permissions-query'],
  appliesTo: (p) => permissionNames(p).length > 0 && bcdTarget(p) !== undefined,
  check(p, report, ctx) {
    const t = bcdTarget(p);
    for (const name of permissionNames(p)) {
      const feature = `${PERMISSION_PREFIX}${name}`;
      if (exposes(p, ctx, feature) !== false) continue;
      const r = ctx.data.platform.bcd.features[feature]?.[t?.browser ?? ''] ?? [];
      report.fail(
        `permissions.${name}`,
        `${p.browser.name} ${p.browser.version} does not recognise the permission "${name}" (BCD ${feature} ${t?.browser}: ${r.join(', ')})`,
        { fix: { [`permissions.${name}`]: null } },
      );
    }
  },
});

/** Device kinds (schema `devices.*` lists) and the BCD feature that exposes each to pages. */
export const DEVICE_APIS: Readonly<Record<string, string>> = {
  cameras: 'api.MediaDevices.getUserMedia',
  microphones: 'api.MediaDevices.getUserMedia',
  speakers: 'api.HTMLMediaElement.setSinkId',
  authenticators: 'api.PublicKeyCredential',
  gamepads: 'api.Navigator.getGamepads',
  bluetooth: 'api.Navigator.bluetooth',
  usb: 'api.Navigator.usb',
  serial: 'api.Navigator.serial',
  hid: 'api.Navigator.hid',
  nfc: 'api.NDEFReader',
  xr: 'api.Navigator.xr',
};

/** Generic Sensor types (schema `devices.sensors` keys) and their BCD interfaces. */
export const SENSOR_APIS: Readonly<Record<string, string>> = {
  accelerometer: 'api.Accelerometer',
  gyroscope: 'api.Gyroscope',
  magnetometer: 'api.Magnetometer',
  'ambient-light': 'api.AmbientLightSensor',
  'absolute-orientation': 'api.AbsoluteOrientationSensor',
  'relative-orientation': 'api.RelativeOrientationSensor',
  gravity: 'api.GravitySensor',
  'linear-acceleration': 'api.LinearAccelerationSensor',
};

function deviceUses(p: RulesProfile): { readonly path: string; readonly feature: string }[] {
  const d = (p.devices ?? {}) as Readonly<Record<string, unknown>>;
  const out: { path: string; feature: string }[] = [];
  for (const [kind, feature] of Object.entries(DEVICE_APIS)) {
    const v = d[kind];
    if (Array.isArray(v) && v.length > 0) out.push({ path: `devices.${kind}`, feature });
  }
  const sensors = (p.devices?.sensors ?? {}) as Readonly<Record<string, { available?: boolean } | undefined>>;
  for (const [type, spec] of Object.entries(sensors)) {
    const feature = SENSOR_APIS[type];
    if (feature !== undefined && spec?.available === true) out.push({ path: `devices.sensors.${type}`, feature });
  }
  return out;
}

export const devApiExists = defineRule({
  id: 'dev.api-exists',
  category: 'devices',
  severity: 'error',
  title: 'A device is attached only when the browser version exposes the API pages reach it through',
  cites: [
    `${BCD_RANGES}#api.MediaDevices.getUserMedia`,
    `${BCD_RANGES}#api.Navigator.getGamepads`,
    `${BCD_RANGES}#api.Navigator.usb`,
    `${BCD_RANGES}#api.Navigator.hid`,
    'research/specs/device-access.json',
    'research/specs/sensors.json',
  ],
  appliesTo: (p) => deviceUses(p).length > 0 && bcdTarget(p) !== undefined,
  check(p, report, ctx) {
    const t = bcdTarget(p);
    for (const { path, feature } of deviceUses(p)) {
      if (exposes(p, ctx, feature) !== false) continue;
      const r = ctx.data.platform.bcd.features[feature]?.[t?.browser ?? ''] ?? [];
      report.fail(
        path,
        `${p.browser.name} ${p.browser.version} does not expose ${feature.replace(/^api\./, '')} (BCD ${t?.browser}: ${r.join(', ')}), so pages cannot reach ${path}`,
      );
    }
  },
});

const BATTERY = 'research/specs/battery.json';

export const batteryApi = defineRule({
  id: 'dev.battery-api',
  category: 'devices',
  severity: 'error',
  title:
    'A battery is given only to a browser version with `navigator.getBattery()`, and its charging times follow the Battery Status spec',
  cites: [
    `${BCD_RANGES}#api.Navigator.getBattery`,
    'https://w3c.github.io/battery/#internal-slots',
    'research/specs/value-rules.curated.json#BatteryManager.chargingTime',
    BATTERY,
  ],
  appliesTo: (p) => p.devices?.battery !== undefined,
  check(p, report, ctx) {
    const b = p.devices?.battery ?? {};
    if (exposes(p, ctx, 'api.Navigator.getBattery') === false) {
      const t = bcdTarget(p);
      const r = ctx.data.platform.bcd.features['api.Navigator.getBattery']?.[t?.browser ?? ''] ?? [];
      report.fail(
        'devices.battery',
        `${p.browser.name} ${p.browser.version} has no navigator.getBattery() (BCD ${t?.browser}: ${r.join(', ')}), so a battery cannot be exposed`,
      );
    }
    // chargingTime is +Infinity while discharging; dischargingTime is +Infinity while charging.
    if (b.charging === false && b.chargingTime !== undefined && b.chargingTime !== 'Infinity') {
      report.fail(
        ['devices.battery.chargingTime', 'devices.battery.charging'],
        `the battery is discharging, so chargingTime is Infinity, not ${b.chargingTime}`,
        { fix: { 'devices.battery.chargingTime': 'Infinity' } },
      );
    }
    if (b.charging === true && b.dischargingTime !== undefined && b.dischargingTime !== 'Infinity') {
      report.fail(
        ['devices.battery.dischargingTime', 'devices.battery.charging'],
        `the battery is charging, so dischargingTime is Infinity, not ${b.dischargingTime}`,
        { fix: { 'devices.battery.dischargingTime': 'Infinity' } },
      );
    }
  },
});

export const permissionsRules = [permNameKnown, permApiExists];
export const devicesRules = [devApiExists, batteryApi];
