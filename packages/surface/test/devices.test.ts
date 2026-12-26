/**
 * The device API values, network conditions and keyboard layout tables both engines present (devices.ts, network.ts,
 * keyboard/): defaults, Chromium's rounding and caps, and the layout data in sync with research/.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain ESM generator script without type declarations
import { buildKeyboardLayouts } from '../scripts/generate-keyboard-layouts.mjs';
import {
  batteryValues,
  chromiumLayoutMap,
  effectiveTypeFor,
  findKeyboardLayout,
  gamepadValues,
  KEYBOARD_LAYOUTS,
  networkInformationValues,
  pageSensorReading,
  roundSensorValue,
  sensorReading,
  shapingLink,
} from '../src/index.js';
import { repoRoot } from './fixtures.js';

describe('device API values', () => {
  it('fills battery values with the spec defaults', () => {
    expect(batteryValues({})).toEqual({ level: 1, charging: true, chargingTime: 0, dischargingTime: 'Infinity' });
    expect(batteryValues({ level: 0.5, charging: false })).toEqual({
      level: 0.5,
      charging: false,
      chargingTime: 'Infinity',
      dischargingTime: 'Infinity',
    });
  });

  it('builds Chromium HID gamepad ids from the part data', () => {
    const { pads, missing } = gamepadValues(['gamepad/xbox', 'gamepad/none'], {
      'gamepad/xbox': { label: 'Xbox Wireless Controller', vendorId: '0x045E', productId: '0x0b13' },
    });
    expect(pads[0]).toMatchObject({
      index: 0,
      id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
      buttons: 17,
      axes: 4,
      effects: ['dual-rumble'],
    });
    expect(pads[1]?.id).toBe('none (STANDARD GAMEPAD)');
    expect(missing).toEqual(['gamepad/none']);
  });

  it('rounds motion readings as Chromium does and keeps orientation quaternions', () => {
    expect(roundSensorValue('accelerometer', 9.81)).toBe(9.8);
    expect(roundSensorValue('accelerometer', -0.05)).toBe(-0.1);
    expect(pageSensorReading('gyroscope', sensorReading('gyroscope', { x: 1 }))).toEqual({
      x: roundSensorValue('gyroscope', 1),
      y: 0,
      z: 0,
    });
    expect(pageSensorReading('relative-orientation', sensorReading('relative-orientation', { z: 1, w: 0 }))).toEqual({
      x: 0,
      y: 0,
      z: 1,
      w: 0,
    });
  });
});

describe('network conditions', () => {
  it('reports a preset link with Chromium rounding and caps', () => {
    expect(networkInformationValues(shapingLink({ preset: '3g' }))).toEqual({
      onLine: true,
      effectiveType: '3g',
      rtt: 300,
      downlink: 1.6,
      saveData: false,
    });
    expect(networkInformationValues(shapingLink({ preset: 'fiber' }))).toMatchObject({
      rtt: 0,
      downlink: 10,
      effectiveType: '4g',
    });
    expect(networkInformationValues(shapingLink({ custom: { rttMs: 4000, downKbps: 30 } }))).toMatchObject({
      rtt: 3000,
      downlink: 0.05,
      effectiveType: 'slow-2g',
    });
    expect(networkInformationValues(shapingLink({ preset: 'offline' }))).toMatchObject({
      onLine: false,
      rtt: 0,
      downlink: 0,
    });
    expect(networkInformationValues(undefined)).toMatchObject({ onLine: true, effectiveType: '4g', downlink: 10 });
    expect(effectiveTypeFor(1500, undefined)).toBe('2g');
  });
});

describe('keyboard layouts', () => {
  it('is in sync with research/os/keyboard-layouts.json (regenerate with scripts/generate-keyboard-layouts.mjs)', () => {
    expect(KEYBOARD_LAYOUTS).toEqual(buildKeyboardLayouts(repoRoot));
  });

  it("answers getLayoutMap() by Chromium's rules, with en-US for layouts that are not ASCII-capable", () => {
    const de = chromiumLayoutMap(findKeyboardLayout('de-DE') as never);
    expect(Object.fromEntries(de.entries)).toMatchObject({ KeyY: 'z', KeyZ: 'y', Backquote: '^' });
    const ru = findKeyboardLayout('ru-RU');
    if (ru) expect(chromiumLayoutMap(ru).layout).toBe('en-US');
  });
});
