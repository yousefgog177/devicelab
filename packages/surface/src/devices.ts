/**
 * Device API values both engines present for a profile's `devices` section (plans/12 §9): what
 * `navigator.getBattery()`, `navigator.getGamepads()` and the Generic Sensor classes report. Full mode supplies them
 * through page scripts and CDP, lite mode with its own implementations of the APIs; both read the values from here,
 * so one profile gives the same values in either engine.
 */

// ---------------------------------------------------------------------------------------------------------------
// Battery (devices.battery)
// ---------------------------------------------------------------------------------------------------------------

/** Seconds, or `'Infinity'` (JSON has no Infinity; the profile writes it this way too). */
export type BatteryTime = number | 'Infinity';

/** What `BatteryManager` reports: every attribute, after the spec's defaults. */
export interface BatteryValues {
  level: number;
  charging: boolean;
  chargingTime: BatteryTime;
  dischargingTime: BatteryTime;
}

/** `devices.battery` as the profile writes it. */
export interface BatterySpec {
  level?: number;
  charging?: boolean;
  chargingTime?: BatteryTime;
  dischargingTime?: BatteryTime;
}

const time = (v: unknown): BatteryTime | undefined =>
  v === 'Infinity' || v === Number.POSITIVE_INFINITY ? 'Infinity' : typeof v === 'number' && v >= 0 ? v : undefined;

/**
 * The four values a page reads for a profile's `devices.battery`. Values the profile leaves out follow the spec's
 * rules (research/specs/battery.md): level 1, charging true, `chargingTime` 0 when charging at level 1 and +Infinity
 * otherwise, `dischargingTime` +Infinity unless given.
 */
export function batteryValues(spec: BatterySpec | Record<string, unknown>): BatteryValues {
  const s = spec as Record<string, unknown>;
  const level = typeof s.level === 'number' && s.level >= 0 && s.level <= 1 ? s.level : 1;
  const charging = typeof s.charging === 'boolean' ? s.charging : true;
  const chargingTime = time(s.chargingTime) ?? (charging && level === 1 ? 0 : 'Infinity');
  const dischargingTime = time(s.dischargingTime) ?? 'Infinity';
  return { level, charging, chargingTime, dischargingTime };
}

// ---------------------------------------------------------------------------------------------------------------
// Gamepads (devices.gamepads)
// ---------------------------------------------------------------------------------------------------------------

/** The standard mapping's 17 buttons and 4 axes (w3c gamepad "Remapping"). */
export const STANDARD_BUTTONS = 17;
export const STANDARD_AXES = 4;

/** One pad as `getGamepads()` reports it. */
export interface GamepadValues {
  /** The part reference the pad comes from (`gamepad/xbox-series`). */
  ref: string;
  index: number;
  id: string;
  mapping: 'standard' | '';
  buttons: number;
  axes: number;
  /** `vibrationActuator.effects` (empty: `vibrationActuator` is null). */
  effects: string[];
}

const hex4 = (v: unknown): string | undefined =>
  typeof v === 'string' && /^0x[0-9a-f]{4}$/i.test(v) ? v.slice(2).toLowerCase() : undefined;
const count = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 64 ? v : fallback;

/**
 * The pads a page reads for the profile's `devices.gamepads`, from each part's data
 * (`profiles/parts/devices/gamepad/<id>.json`): `label`, `vendorId` and `productId`, and optionally `gamepadId` (the
 * exact `Gamepad.id`), `mapping` (`standard` or `''`), `buttons` and `axes` counts, `vibration` (default true) and
 * `triggerRumble`. Without `gamepadId` the id is Chromium's form for a HID pad,
 * `<label> (STANDARD GAMEPAD Vendor: <vid> Product: <pid>)` (device/gamepad: gamepad_id_list and the platform data
 * fetchers), or `<label> (Vendor: <vid> Product: <pid>)` without the standard mapping.
 */
export function gamepadValues(
  refs: readonly unknown[],
  parts: Readonly<Record<string, Record<string, unknown> | undefined>> = {},
): { pads: GamepadValues[]; missing: string[] } {
  const pads: GamepadValues[] = [];
  const missing: string[] = [];
  for (const ref of refs) {
    const r = String(ref);
    const data = parts[r];
    if (!data) missing.push(r);
    const d = data ?? {};
    const label = typeof d.label === 'string' && d.label ? d.label : r.replace(/^gamepad\//, '');
    const mapping = d.mapping === '' ? '' : 'standard';
    const vid = hex4(d.vendorId);
    const pid = hex4(d.productId);
    const ids = vid && pid ? ` Vendor: ${vid} Product: ${pid}` : '';
    const id =
      typeof d.gamepadId === 'string' && d.gamepadId
        ? d.gamepadId
        : mapping === 'standard'
          ? `${label} (STANDARD GAMEPAD${ids})`
          : `${label} (${ids.trim() || 'Vendor: 0000 Product: 0000'})`;
    const vibration = d.vibration !== false;
    pads.push({
      ref: r,
      index: pads.length,
      id,
      mapping,
      buttons: count(d.buttons, mapping === 'standard' ? STANDARD_BUTTONS : 0),
      axes: count(d.axes, mapping === 'standard' ? STANDARD_AXES : 0),
      effects: vibration ? ['dual-rumble', ...(d.triggerRumble === true ? ['trigger-rumble'] : [])] : [],
    });
  }
  return { pads, missing };
}

// ---------------------------------------------------------------------------------------------------------------
// Sensors (devices.sensors)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Chromium's privacy rounding of sensor readings (services/device generic_sensor `RoundAccelerometerReading`,
 * `RoundGyroscopeReading`): what a page reads for a requested value. Half away from zero, as `std::round`.
 */
export const SENSOR_ROUNDING: Readonly<Record<string, number>> = {
  accelerometer: 0.1,
  'linear-acceleration': 0.1,
  gravity: 0.1,
  gyroscope: Math.PI / 1800,
};

export function roundSensorValue(type: string, v: number): number {
  const m = SENSOR_ROUNDING[type];
  if (m === undefined) return v;
  const r = Math.sign(v) * Math.round(Math.abs(v) / m) * m;
  return Number(r.toFixed(12)) + 0;
}

/** The CDP reading for a sensor type: xyz for motion sensors, a quaternion for orientation, a single value for light. */
export function sensorReading(type: string, r: Record<string, number>): Record<string, Record<string, number>> {
  if (type.endsWith('-orientation')) {
    return { quaternion: { x: r.x ?? 0, y: r.y ?? 0, z: r.z ?? 0, w: r.w ?? 1 } };
  }
  if (type === 'ambient-light') return { single: { value: r.illuminance ?? r.value ?? Object.values(r)[0] ?? 0 } };
  return { xyz: { x: r.x ?? 0, y: r.y ?? 0, z: r.z ?? 0 } };
}

/** The reading a page reads for a requested one: rounded motion values; orientation and light as requested. */
export function pageSensorReading(
  type: string,
  reading: Record<string, Record<string, number>>,
): Record<string, number> {
  const xyz = reading.xyz;
  if (xyz) {
    return {
      x: roundSensorValue(type, xyz.x ?? 0),
      y: roundSensorValue(type, xyz.y ?? 0),
      z: roundSensorValue(type, xyz.z ?? 0),
    };
  }
  return Object.values(reading)[0] ?? {};
}

/** The page API class of each sensor type. */
export const SENSOR_CLASSES: Readonly<Record<string, string>> = {
  accelerometer: 'Accelerometer',
  'linear-acceleration': 'LinearAccelerationSensor',
  gravity: 'GravitySensor',
  gyroscope: 'Gyroscope',
  magnetometer: 'Magnetometer',
  'absolute-orientation': 'AbsoluteOrientationSensor',
  'relative-orientation': 'RelativeOrientationSensor',
  'ambient-light': 'AmbientLightSensor',
};
