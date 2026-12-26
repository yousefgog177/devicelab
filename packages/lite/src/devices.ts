/**
 * Lite's device, permission, network and privacy APIs on a window (installed per realm, before feature gating, for
 * the browser versions that have each API; device-plan.ts derives the values):
 *
 * - `navigator.permissions.query()` (`Permissions`, `PermissionStatus` with `change`);
 * - `navigator.geolocation` (`getCurrentPosition`, `watchPosition`, `clearWatch`), following the geolocation
 *   permission and `permissions.prompts`;
 * - the Generic Sensor classes (`Accelerometer`, `LinearAccelerationSensor`, `GravitySensor`, `Gyroscope`,
 *   `AbsoluteOrientationSensor`, `RelativeOrientationSensor`, with `Sensor`, `OrientationSensor` and
 *   `SensorErrorEvent`): a sensor the profile does not make available fails to start with `NotReadableError`;
 * - `navigator.getBattery()` (`BatteryManager` and its change events);
 * - `navigator.getGamepads()` (`Gamepad`, `GamepadButton`, `GamepadHapticActuator`, `GamepadEvent`) with
 *   `gamepadconnected` and `gamepaddisconnected`;
 * - `navigator.mediaDevices.enumerateDevices()` (`MediaDevices`, `MediaDeviceInfo`, `InputDeviceInfo`, `devicechange`);
 * - `navigator.keyboard.getLayoutMap()` (`Keyboard`, `KeyboardLayoutMap`);
 * - `navigator.onLine` with `online` / `offline`, and `navigator.connection` (`NetworkInformation`, `change`);
 * - `navigator.doNotTrack` and `navigator.globalPrivacyControl`.
 *
 * Values are read from the session's platform at each call, so a runtime update (session.update) applies to open
 * windows; {@link DeviceLive.fire} then fires the events a browser fires for what changed. Feature gating runs after
 * this install, so secure-context-only members are removed from insecure windows as for any other member.
 *
 * This is parity for testing. It does not try to hide that the page runs in lite mode (jsdom, Node.js).
 */
import { createHash } from 'node:crypto';
import type { GamepadValues } from '@devicelab/surface';
import {
  CHROMIUM_GAMEPAD_SLOTS,
  GRANTED_BY_DEFAULT,
  type LiteApis,
  MEDIA_PERMISSION,
  type MediaDeviceValues,
  PERMISSION_NAMES,
  type PermissionState,
  SECURE_ONLY_PERMISSIONS,
} from './device-plan.js';
import type { LitePlatform } from './platform.js';

type Win = Window & typeof globalThis;
type AnyFn = (...args: unknown[]) => unknown;

const ILLEGAL = 'Illegal constructor';

function defineGetter(target: object, name: string, get: () => unknown): void {
  Object.defineProperty(target, name, { get, enumerable: true, configurable: true });
}

function defineMethod(target: object, name: PropertyKey, value: AnyFn): void {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    enumerable: typeof name === 'string',
    configurable: true,
  });
}

function defineInterface(win: Win, name: string, value: unknown): void {
  Object.defineProperty(win, name, { value, writable: true, configurable: true });
}

/** An `on<event>` handler attribute on `proto`: assigning a function listens for the event, anything else stops. */
function eventHandler(proto: object, event: string): void {
  const handlers = new WeakMap<object, { fn: AnyFn; listener: EventListener }>();
  Object.defineProperty(proto, `on${event}`, {
    get(this: object) {
      return handlers.get(this)?.fn ?? null;
    },
    set(this: EventTarget, v: unknown) {
      const old = handlers.get(this);
      if (old) {
        this.removeEventListener(event, old.listener);
        handlers.delete(this);
      }
      if (typeof v !== 'function') return;
      const fn = v as AnyFn;
      const listener = function (this: EventTarget, e: Event) {
        if (fn.call(this, e) === false) e.preventDefault();
      };
      handlers.set(this, { fn, listener });
      this.addEventListener(event, listener);
    },
    enumerable: true,
    configurable: true,
  });
}

/** Live objects of a window that a runtime update fires events on (collectable when the page drops them). */
class LiveSet<T extends object> {
  #refs = new Set<WeakRef<T>>();
  add(x: T): void {
    this.#refs.add(new WeakRef(x));
  }
  *[Symbol.iterator](): Generator<T> {
    for (const ref of this.#refs) {
      const x = ref.deref();
      if (x) yield x;
      else this.#refs.delete(ref);
    }
  }
}

/** What a page could observe of the device values before a runtime update. */
export type DeviceSnapshot = {
  permissions: Map<object, string>;
  battery: string;
  gamepads: string;
  media: string;
  onLine: boolean;
  connection: string;
  geolocation: string;
  sensors: string;
};

/** The window's device APIs, for runtime updates. */
export interface DeviceLive {
  snapshot(): DeviceSnapshot;
  /** Fires the events for what changed since `before`; returns one item per event (`online`, `battery levelchange`). */
  fire(before: DeviceSnapshot): string[];
  /** Which APIs were installed (before feature gating). */
  installed: string[];
}

/** Whether a permission is in effect for this window: the session's prompt answers, the profile, the defaults. */
export function permissionState(p: LitePlatform, name: string, secure: boolean): PermissionState {
  if (!secure && SECURE_ONLY_PERMISSIONS.has(name)) return 'denied';
  return (
    p.apis.decisions[name] ??
    p.apis.permissions[name] ??
    (GRANTED_BY_DEFAULT[p.family].includes(name) ? 'granted' : 'prompt')
  );
}

const decodeTime = (v: number | 'Infinity') => (v === 'Infinity' ? Number.POSITIVE_INFINITY : v);

export function installDeviceApis(
  win: Win,
  p: LitePlatform,
  has: (id: string) => boolean,
  secure: boolean,
): DeviceLive {
  const nav = win.Navigator.prototype;
  const installed: string[] = [];
  const fireHooks: ((before: DeviceSnapshot, fired: string[]) => void)[] = [];
  const state = (name: string) => permissionState(p, name, secure);

  // --- permissions ---------------------------------------------------------------------------------------------
  const statuses = new LiveSet<EventTarget>();
  const statusName = new WeakMap<object, string>();
  /** Fires `change` on every PermissionStatus whose state differs from `before`. */
  const firePermissionChanges = (before: Map<object, string>, fired: string[]) => {
    for (const st of statuses) {
      const name = statusName.get(st) as string;
      if (before.has(st) && before.get(st) !== state(name)) {
        st.dispatchEvent(new win.Event('change'));
        fired.push(`PermissionStatus change (${name})`);
      }
    }
  };
  const snapshotPermissions = () => {
    const m = new Map<object, string>();
    for (const st of statuses) m.set(st, state(statusName.get(st) as string));
    return m;
  };
  /** Records a prompt answer for the session and fires `change` on the window's statuses. */
  const decide = (name: string, value: PermissionState) => {
    const before = snapshotPermissions();
    p.apis.decisions[name] = value;
    firePermissionChanges(before, []);
  };
  if (has('api.Navigator.permissions') && has('api.Permissions')) {
    let constructing = false;
    class PermissionStatus extends win.EventTarget {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
        super();
      }
      get state() {
        return state(statusName.get(this) as string);
      }
      get name() {
        return statusName.get(this) as string;
      }
    }
    eventHandler(PermissionStatus.prototype, 'change');
    Object.defineProperty(PermissionStatus.prototype, Symbol.toStringTag, {
      value: 'PermissionStatus',
      configurable: true,
    });
    const names = PERMISSION_NAMES[p.family];
    class Permissions {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
    }
    defineMethod(Permissions.prototype, 'query', function query(...args: unknown[]) {
      const desc = args[0] as { name?: unknown } | undefined;
      if (args.length === 0) {
        return win.Promise.reject(
          new win.TypeError("Failed to execute 'query' on 'Permissions': 1 argument required, but only 0 present."),
        );
      }
      if (!desc || typeof desc !== 'object' || desc.name === undefined) {
        return win.Promise.reject(
          new win.TypeError(
            "Failed to execute 'query' on 'Permissions': Failed to read the 'name' property from 'PermissionDescriptor': Required member is undefined.",
          ),
        );
      }
      const name = String(desc.name);
      if (!names.includes(name)) {
        return win.Promise.reject(
          new win.TypeError(
            `Failed to execute 'query' on 'Permissions': Failed to read the 'name' property from 'PermissionDescriptor': The provided value '${name}' is not a valid enum value of type PermissionName.`,
          ),
        );
      }
      constructing = true;
      let st: PermissionStatus;
      try {
        st = new PermissionStatus();
      } finally {
        constructing = false;
      }
      statusName.set(st, name);
      statuses.add(st);
      return win.Promise.resolve(st);
    });
    Object.defineProperty(Permissions.prototype, Symbol.toStringTag, { value: 'Permissions', configurable: true });
    defineInterface(win, 'PermissionStatus', PermissionStatus);
    defineInterface(win, 'Permissions', Permissions);
    constructing = true;
    const permissions = new Permissions();
    constructing = false;
    defineGetter(nav, 'permissions', () => permissions);
    installed.push('permissions');
    fireHooks.push((before, fired) => firePermissionChanges(before.permissions, fired));
  }

  // --- geolocation ---------------------------------------------------------------------------------------------
  if (has('api.Navigator.geolocation') && has('api.Geolocation')) {
    let constructing = false;
    const make = <T>(C: new () => T): T => {
      constructing = true;
      try {
        return new C();
      } finally {
        constructing = false;
      }
    };
    const coordsOf = new WeakMap<object, Record<string, number | null>>();
    class GeolocationCoordinates {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
      toJSON() {
        return win.Object.assign(new win.Object(), coordsOf.get(this));
      }
    }
    for (const k of ['latitude', 'longitude', 'accuracy', 'altitude', 'altitudeAccuracy', 'heading', 'speed']) {
      defineGetter(GeolocationCoordinates.prototype, k, function (this: object) {
        return coordsOf.get(this)?.[k] ?? null;
      });
    }
    const positionOf = new WeakMap<object, { coords: object; timestamp: number }>();
    class GeolocationPosition {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
      get coords() {
        return positionOf.get(this)?.coords;
      }
      get timestamp() {
        return positionOf.get(this)?.timestamp;
      }
      toJSON() {
        const pos = positionOf.get(this);
        const o = new win.Object() as Record<string, unknown>;
        o.timestamp = pos?.timestamp;
        o.coords = (pos?.coords as GeolocationCoordinates | undefined)?.toJSON();
        return o;
      }
    }
    const errorOf = new WeakMap<object, { code: number; message: string }>();
    class GeolocationPositionError {
      static readonly PERMISSION_DENIED = 1;
      static readonly POSITION_UNAVAILABLE = 2;
      static readonly TIMEOUT = 3;
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
      get code() {
        return errorOf.get(this)?.code;
      }
      get message() {
        return errorOf.get(this)?.message;
      }
    }
    for (const [k, n] of [
      ['PERMISSION_DENIED', 1],
      ['POSITION_UNAVAILABLE', 2],
      ['TIMEOUT', 3],
    ] as const) {
      Object.defineProperty(GeolocationPositionError.prototype, k, { value: n, enumerable: true });
    }
    const position = () => {
      const g = p.apis.geolocation;
      if (!g) return undefined;
      const coords = make(GeolocationCoordinates);
      coordsOf.set(coords, {
        latitude: g.latitude,
        longitude: g.longitude,
        accuracy: g.accuracy,
        altitude: g.altitude ?? null,
        altitudeAccuracy: g.altitudeAccuracy ?? null,
        heading: g.heading ?? null,
        speed: g.speed ?? null,
      });
      const pos = make(GeolocationPosition);
      positionOf.set(pos, { coords, timestamp: win.Date.now() });
      return pos;
    };
    const failure = (code: number, message: string) => {
      const e = make(GeolocationPositionError);
      errorOf.set(e, { code, message });
      return e;
    };
    const later = (fn: () => void) => win.setTimeout(fn, 0);
    /** Asks for the position: the permission first (a prompt is answered by `permissions.prompts`), then the value. */
    const request = (success: AnyFn, error: AnyFn | undefined, deliver: (ok: boolean) => void) => {
      const answer = () => {
        const pos = position();
        if (pos) success(pos);
        else error?.(failure(2, 'Position unavailable'));
        deliver(pos !== undefined);
      };
      const st = state('geolocation');
      if (st === 'granted') later(answer);
      else if (st === 'denied') later(() => error?.(failure(1, 'User denied Geolocation')));
      else {
        const prompt = p.apis.prompts;
        if (prompt === 'manual') return; // No one answers: the request stays pending, as with no user at the browser.
        later(() => {
          if (prompt === 'accept') {
            decide('geolocation', 'granted');
            answer();
          } else {
            if (prompt === 'deny') decide('geolocation', 'denied');
            error?.(failure(1, 'User denied Geolocation'));
          }
        });
      }
    };
    const watchers = new Map<number, { success: AnyFn; error?: AnyFn; active: boolean }>();
    let nextWatch = 1;
    const callbacks = (args: unknown[], method: string) => {
      const [success, error] = args;
      if (typeof success !== 'function') {
        throw new win.TypeError(
          `Failed to execute '${method}' on 'Geolocation': The callback provided as parameter 1 is not a function.`,
        );
      }
      return {
        success: success as AnyFn,
        ...(typeof error === 'function' ? { error: error as AnyFn } : {}),
      };
    };
    class Geolocation {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
    }
    defineMethod(Geolocation.prototype, 'getCurrentPosition', function getCurrentPosition(...args: unknown[]) {
      const cb = callbacks(args, 'getCurrentPosition');
      request(cb.success, cb.error, () => {});
    });
    defineMethod(Geolocation.prototype, 'watchPosition', function watchPosition(...args: unknown[]) {
      const cb = callbacks(args, 'watchPosition');
      const id = nextWatch++;
      const w = { ...cb, active: false };
      watchers.set(id, w);
      request(
        (pos) => watchers.get(id) && cb.success(pos),
        (e) => watchers.get(id) && cb.error?.(e),
        (ok) => {
          w.active = ok || state('geolocation') === 'granted';
        },
      );
      return id;
    });
    defineMethod(Geolocation.prototype, 'clearWatch', function clearWatch(id: unknown) {
      watchers.delete(Number(id));
    });
    defineInterface(win, 'Geolocation', Geolocation);
    defineInterface(win, 'GeolocationPosition', GeolocationPosition);
    defineInterface(win, 'GeolocationCoordinates', GeolocationCoordinates);
    defineInterface(win, 'GeolocationPositionError', GeolocationPositionError);
    const geolocation = make(Geolocation);
    defineGetter(nav, 'geolocation', () => geolocation);
    installed.push('geolocation');
    fireHooks.push((before, fired) => {
      if (before.geolocation === JSON.stringify(p.apis.geolocation ?? null)) return;
      for (const w of watchers.values()) {
        if (!w.active || state('geolocation') !== 'granted') continue;
        later(() => {
          const pos = position();
          if (pos) w.success(pos);
          else w.error?.(failure(2, 'Position unavailable'));
        });
        fired.push('geolocation watchPosition callback');
      }
    });
  }

  // --- sensors -------------------------------------------------------------------------------------------------
  const sensorTypes: [string, string, string | undefined][] = [
    ['Accelerometer', 'accelerometer', undefined],
    ['LinearAccelerationSensor', 'linear-acceleration', 'Accelerometer'],
    ['GravitySensor', 'gravity', 'Accelerometer'],
    ['Gyroscope', 'gyroscope', undefined],
    ['AbsoluteOrientationSensor', 'absolute-orientation', 'OrientationSensor'],
    ['RelativeOrientationSensor', 'relative-orientation', 'OrientationSensor'],
  ];
  const wanted = sensorTypes.filter(([cls]) => has(`api.${cls}`));
  const sensors = new LiveSet<object>();
  const sensorUpdate = new WeakMap<object, () => void>();
  if (wanted.length > 0 && has('api.Sensor')) {
    const SENSOR_PERMISSIONS: Record<string, string[]> = {
      accelerometer: ['accelerometer'],
      'linear-acceleration': ['accelerometer'],
      gravity: ['accelerometer'],
      gyroscope: ['gyroscope'],
      'absolute-orientation': ['accelerometer', 'gyroscope', 'magnetometer'],
      'relative-orientation': ['accelerometer', 'gyroscope'],
    };
    interface SensorState {
      type: string;
      started: boolean;
      activated: boolean;
      reading?: Record<string, number>;
      timestamp: number | null;
    }
    const sensorState = new WeakMap<object, SensorState>();
    const errorOf = new WeakMap<object, unknown>();
    class SensorErrorEvent extends win.Event {
      constructor(type: string, init?: { error?: unknown }) {
        if (!init || init.error === undefined) {
          throw new win.TypeError(
            "Failed to construct 'SensorErrorEvent': Failed to read the 'error' property from 'SensorErrorEventInit': Required member is undefined.",
          );
        }
        super(type, init as EventInit);
        errorOf.set(this, init.error);
      }
      get error() {
        return errorOf.get(this);
      }
    }
    const fail = (s: EventTarget, name: string, message: string) => {
      s.dispatchEvent(new SensorErrorEvent('error', { error: new win.DOMException(message, name) }));
    };
    let abstract = true;
    class Sensor extends win.EventTarget {
      constructor() {
        if (abstract) throw new win.TypeError(ILLEGAL);
        super();
      }
      get activated() {
        return sensorState.get(this)?.activated ?? false;
      }
      get hasReading() {
        return sensorState.get(this)?.reading !== undefined;
      }
      get timestamp() {
        return sensorState.get(this)?.timestamp ?? null;
      }
      start() {
        const s = sensorState.get(this) as SensorState;
        if (s.started) return;
        s.started = true;
        win.setTimeout(() => {
          if (!s.started) return;
          if ((SENSOR_PERMISSIONS[s.type] ?? []).some((n) => state(n) === 'denied')) {
            s.started = false;
            fail(this, 'NotAllowedError', 'Permissions to access sensor are not granted.');
            return;
          }
          const config = p.apis.sensors[s.type];
          if (!config?.available) {
            s.started = false;
            fail(this, 'NotReadableError', 'Could not connect to a sensor.');
            return;
          }
          s.activated = true;
          this.dispatchEvent(new win.Event('activate'));
          sensorUpdate.get(this)?.();
        }, 0);
      }
      stop() {
        const s = sensorState.get(this) as SensorState;
        s.started = false;
        s.activated = false;
        delete s.reading;
        s.timestamp = null;
      }
    }
    for (const e of ['reading', 'activate', 'error']) eventHandler(Sensor.prototype, e);
    const init = (sensor: object, type: string, options: unknown) => {
      if (options !== undefined && options !== null && typeof options === 'object') {
        const f = (options as { frequency?: unknown }).frequency;
        if (f !== undefined && !(Number(f) > 0)) {
          throw new win.TypeError('Frequency must be positive.');
        }
      }
      sensorState.set(sensor, { type, started: false, activated: false, timestamp: null });
      sensors.add(sensor);
      sensorUpdate.set(sensor, () => {
        const s = sensorState.get(sensor) as SensorState;
        const reading = p.apis.sensors[s.type]?.reading;
        if (!s.activated || !reading || JSON.stringify(reading) === JSON.stringify(s.reading)) return;
        s.reading = { ...reading };
        s.timestamp = win.performance.now();
        (sensor as EventTarget).dispatchEvent(new win.Event('reading'));
      });
    };
    const classes: Record<string, unknown> = { Sensor };
    const xyz = (C: { prototype: object }) => {
      for (const k of ['x', 'y', 'z']) {
        defineGetter(C.prototype, k, function (this: object) {
          return sensorState.get(this)?.reading?.[k] ?? null;
        });
      }
    };
    class OrientationSensor extends Sensor {
      get quaternion() {
        const r = sensorState.get(this)?.reading;
        return r ? win.Object.freeze(win.Array.of(r.x ?? 0, r.y ?? 0, r.z ?? 0, r.w ?? 1)) : null;
      }
      populateMatrix(target: unknown) {
        const m = target as { length?: number } & Record<number, number>;
        if (m?.length !== 16) {
          throw new win.TypeError(
            "Failed to execute 'populateMatrix' on 'OrientationSensor': Target buffer must have at least 16 elements.",
          );
        }
        const r = sensorState.get(this)?.reading;
        if (!r) throw new win.DOMException('Sensor data is not available.', 'NotReadableError');
        const [x, y, z, w] = [r.x ?? 0, r.y ?? 0, r.z ?? 0, r.w ?? 1];
        const values = [
          1 - 2 * (y * y + z * z),
          2 * (x * y - z * w),
          2 * (x * z + y * w),
          0,
          2 * (x * y + z * w),
          1 - 2 * (x * x + z * z),
          2 * (y * z - x * w),
          0,
          2 * (x * z - y * w),
          2 * (y * z + x * w),
          1 - 2 * (x * x + y * y),
          0,
          0,
          0,
          0,
          1,
        ];
        values.forEach((val, i) => {
          m[i] = val;
        });
      }
    }
    classes.OrientationSensor = OrientationSensor;
    class Accelerometer extends Sensor {
      constructor(options?: unknown) {
        abstract = false;
        try {
          super();
        } finally {
          abstract = true;
        }
        init(
          this,
          new.target === Accelerometer ? 'accelerometer' : (typeOf.get(new.target) ?? 'accelerometer'),
          options,
        );
      }
    }
    const typeOf = new Map<unknown, string>();
    xyz(Accelerometer);
    classes.Accelerometer = Accelerometer;
    class LinearAccelerationSensor extends Accelerometer {}
    class GravitySensor extends Accelerometer {}
    typeOf.set(LinearAccelerationSensor, 'linear-acceleration');
    typeOf.set(GravitySensor, 'gravity');
    classes.LinearAccelerationSensor = LinearAccelerationSensor;
    classes.GravitySensor = GravitySensor;
    class Gyroscope extends Sensor {
      constructor(options?: unknown) {
        abstract = false;
        try {
          super();
        } finally {
          abstract = true;
        }
        init(this, 'gyroscope', options);
      }
    }
    xyz(Gyroscope);
    classes.Gyroscope = Gyroscope;
    const orientation = (type: string) =>
      class extends OrientationSensor {
        constructor(options?: unknown) {
          abstract = false;
          try {
            super();
          } finally {
            abstract = true;
          }
          init(this, type, options);
        }
      };
    const AbsoluteOrientationSensor = orientation('absolute-orientation');
    const RelativeOrientationSensor = orientation('relative-orientation');
    Object.defineProperty(AbsoluteOrientationSensor, 'name', { value: 'AbsoluteOrientationSensor' });
    Object.defineProperty(RelativeOrientationSensor, 'name', { value: 'RelativeOrientationSensor' });
    classes.AbsoluteOrientationSensor = AbsoluteOrientationSensor;
    classes.RelativeOrientationSensor = RelativeOrientationSensor;
    defineInterface(win, 'Sensor', Sensor);
    if (has('api.SensorErrorEvent')) defineInterface(win, 'SensorErrorEvent', SensorErrorEvent);
    if (wanted.some(([, , parent]) => parent === 'OrientationSensor') && has('api.OrientationSensor'))
      defineInterface(win, 'OrientationSensor', OrientationSensor);
    for (const [cls] of wanted) defineInterface(win, cls, classes[cls]);
    installed.push('sensors');
    fireHooks.push((before, fired) => {
      if (before.sensors === JSON.stringify(p.apis.sensors)) return;
      for (const sensor of sensors) {
        const had = sensorState.get(sensor)?.timestamp;
        sensorUpdate.get(sensor)?.();
        if (sensorState.get(sensor)?.timestamp !== had) fired.push('sensor reading');
      }
    });
  }

  // --- battery -------------------------------------------------------------------------------------------------
  if (has('api.Navigator.getBattery') && has('api.BatteryManager')) {
    let constructing = false;
    class BatteryManager extends win.EventTarget {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
        super();
      }
      get charging() {
        return p.apis.battery.charging;
      }
      get chargingTime() {
        return decodeTime(p.apis.battery.chargingTime);
      }
      get dischargingTime() {
        return decodeTime(p.apis.battery.dischargingTime);
      }
      get level() {
        return p.apis.battery.level;
      }
    }
    for (const e of ['chargingchange', 'chargingtimechange', 'dischargingtimechange', 'levelchange'])
      eventHandler(BatteryManager.prototype, e);
    defineInterface(win, 'BatteryManager', BatteryManager);
    let manager: BatteryManager | undefined;
    let promise: Promise<unknown> | undefined;
    defineMethod(nav, 'getBattery', function getBattery() {
      if (!promise) {
        constructing = true;
        try {
          manager = new BatteryManager();
        } finally {
          constructing = false;
        }
        promise = win.Promise.resolve(manager);
      }
      return promise;
    });
    installed.push('battery');
    fireHooks.push((before, fired) => {
      if (!manager) return;
      const old = JSON.parse(before.battery) as LiteApis['battery'];
      const now = p.apis.battery;
      // Chromium's order (battery_manager.cc): charging, chargingTime, dischargingTime, level.
      for (const k of ['charging', 'chargingTime', 'dischargingTime', 'level'] as const) {
        if (old[k] === now[k]) continue;
        manager.dispatchEvent(new win.Event(`${k.toLowerCase()}change`));
        fired.push(`battery ${k.toLowerCase()}change`);
      }
    });
  }

  // --- gamepads ------------------------------------------------------------------------------------------------
  if (has('api.Navigator.getGamepads') && has('api.Gamepad')) {
    let constructing = false;
    const make = <T>(C: new () => T): T => {
      constructing = true;
      try {
        return new C();
      } finally {
        constructing = false;
      }
    };
    const padState = new WeakMap<object, Record<string, unknown>>();
    class Gamepad {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
    }
    for (const k of ['id', 'index', 'connected', 'timestamp', 'mapping', 'axes', 'buttons', 'vibrationActuator']) {
      if (k === 'vibrationActuator' && !has('api.Gamepad.vibrationActuator')) continue;
      defineGetter(Gamepad.prototype, k, function (this: object) {
        return padState.get(this)?.[k];
      });
    }
    class GamepadButton {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
      get pressed() {
        return false;
      }
      get touched() {
        return false;
      }
      get value() {
        return 0;
      }
    }
    const actuatorState = new WeakMap<
      object,
      { effects: string[]; pending?: { resolve: (r: string) => void; timer: number } }
    >();
    const haptic = has('api.GamepadHapticActuator');
    class GamepadHapticActuator {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
      get type() {
        return actuatorState.get(this)?.effects[0];
      }
    }
    if (has('api.GamepadHapticActuator.effects')) {
      defineGetter(GamepadHapticActuator.prototype, 'effects', function (this: object) {
        return win.Object.freeze(win.Array.from(actuatorState.get(this)?.effects ?? []));
      });
    }
    const finish = (s: { pending?: { resolve: (r: string) => void; timer: number } }, r: string) => {
      if (!s.pending) return;
      win.clearTimeout(s.pending.timer);
      s.pending.resolve(r);
      delete s.pending;
    };
    defineMethod(
      GamepadHapticActuator.prototype,
      'playEffect',
      function playEffect(this: object, type: unknown, params: unknown) {
        const s = actuatorState.get(this);
        if (!s) return win.Promise.reject(new win.TypeError('Illegal invocation'));
        if (!s.effects.includes(String(type))) {
          return win.Promise.reject(
            new win.DOMException('The effect type is not supported by this actuator.', 'NotSupportedError'),
          );
        }
        const o = (params ?? {}) as { startDelay?: unknown; duration?: unknown };
        const delay = Math.max(0, Number(o.startDelay) || 0) + Math.max(0, Number(o.duration) || 0);
        finish(s, 'preempted');
        return new win.Promise((resolve: (r: string) => void) => {
          const pending = {
            resolve,
            timer: win.setTimeout(() => {
              if (s.pending === pending) delete s.pending;
              resolve('complete');
            }, delay),
          };
          s.pending = pending;
        });
      },
    );
    defineMethod(GamepadHapticActuator.prototype, 'reset', function reset(this: object) {
      const s = actuatorState.get(this);
      if (s) finish(s, 'preempted');
      return win.Promise.resolve('complete');
    });
    const eventPad = new WeakMap<object, object>();
    class GamepadEvent extends win.Event {
      constructor(type: string, init?: { gamepad?: unknown }) {
        if (!init || !(init.gamepad instanceof Gamepad)) {
          throw new win.TypeError(
            "Failed to construct 'GamepadEvent': Failed to read the 'gamepad' property from 'GamepadEventInit': Required member is undefined.",
          );
        }
        super(type, init as EventInit);
        eventPad.set(this, init.gamepad);
      }
      get gamepad() {
        return eventPad.get(this) ?? null;
      }
    }
    const makePad = (v: GamepadValues) => {
      const pad = make(Gamepad);
      const buttons = Array.from({ length: v.buttons }, () => make(GamepadButton));
      let actuator: object | null = null;
      if (haptic && v.effects.length > 0) {
        actuator = make(GamepadHapticActuator);
        actuatorState.set(actuator, { effects: [...v.effects] });
      }
      padState.set(pad, {
        id: v.id,
        index: v.index,
        connected: true,
        timestamp: win.performance.now(),
        mapping: v.mapping,
        axes: win.Object.freeze(win.Array.from({ length: v.axes }, () => 0)),
        buttons: win.Object.freeze(win.Array.from(buttons)),
        vibrationActuator: actuator,
      });
      return pad;
    };
    const key = (v: GamepadValues) => JSON.stringify([v.index, v.id, v.mapping, v.buttons, v.axes, v.effects]);
    let pads = p.apis.gamepads.map((v) => ({ key: key(v), pad: makePad(v) }));
    let announced = false;
    const fire = (type: string, pad: object) => {
      const e = new GamepadEvent(type, { gamepad: pad });
      win.dispatchEvent(e);
    };
    const announce = () => {
      if (announced) return;
      announced = true;
      for (const { pad } of pads) fire('gamepadconnected', pad);
    };
    // Only a window with pads schedules the announcement, so pages without pads keep their timer queue to themselves.
    if (pads.length > 0) win.addEventListener('load', () => win.setTimeout(announce, 0), { once: true });
    defineMethod(nav, 'getGamepads', function getGamepads() {
      const highest = pads.reduce((m, { pad }) => Math.max(m, (padState.get(pad)?.index as number) + 1), 0);
      const slots = p.family === 'chromium' ? Math.max(CHROMIUM_GAMEPAD_SLOTS, 0) : highest;
      const list = win.Array.from({ length: slots }, () => null) as (object | null)[];
      for (const { pad } of pads) {
        const i = padState.get(pad)?.index as number;
        if (i < list.length) list[i] = pad;
      }
      return list;
    });
    defineInterface(win, 'Gamepad', Gamepad);
    if (has('api.GamepadButton')) defineInterface(win, 'GamepadButton', GamepadButton);
    if (haptic) defineInterface(win, 'GamepadHapticActuator', GamepadHapticActuator);
    if (has('api.GamepadEvent')) defineInterface(win, 'GamepadEvent', GamepadEvent);
    for (const e of ['gamepadconnected', 'gamepaddisconnected']) {
      if (!(`on${e}` in win)) eventHandler(win, e);
    }
    installed.push('gamepads');
    fireHooks.push((before, fired) => {
      if (before.gamepads === JSON.stringify(p.apis.gamepads)) return;
      if (win.document.readyState === 'complete') announced = true;
      const next = p.apis.gamepads.map(key);
      const kept = pads.filter((x) => next.includes(x.key));
      for (const x of pads) {
        if (kept.includes(x)) continue;
        const s = padState.get(x.pad) as Record<string, unknown>;
        s.connected = false;
        s.timestamp = win.performance.now();
        if (announced) {
          fire('gamepaddisconnected', x.pad);
          fired.push('gamepaddisconnected');
        }
      }
      const added = p.apis.gamepads
        .filter((v) => !kept.some((x) => x.key === key(v)))
        .map((v) => ({ key: key(v), pad: makePad(v) }));
      pads = [...kept, ...added].sort(
        (a, b) => (padState.get(a.pad)?.index as number) - (padState.get(b.pad)?.index as number),
      );
      if (announced) {
        for (const x of added) {
          fire('gamepadconnected', x.pad);
          fired.push('gamepadconnected');
        }
      }
    });
  }

  // --- media devices -------------------------------------------------------------------------------------------
  if (has('api.Navigator.mediaDevices') && has('api.MediaDevices.enumerateDevices')) {
    let constructing = false;
    const infoOf = new WeakMap<object, { deviceId: string; groupId: string; kind: string; label: string }>();
    class MediaDeviceInfo {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
      toJSON() {
        return win.Object.assign(new win.Object(), infoOf.get(this));
      }
    }
    for (const k of ['deviceId', 'groupId', 'kind', 'label']) {
      defineGetter(MediaDeviceInfo.prototype, k, function (this: object) {
        return infoOf.get(this)?.[k as 'kind'];
      });
    }
    class InputDeviceInfo extends MediaDeviceInfo {
      getCapabilities() {
        return new win.Object();
      }
    }
    class MediaDevices extends win.EventTarget {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
        super();
      }
    }
    eventHandler(MediaDevices.prototype, 'devicechange');
    const origin = (() => {
      try {
        return win.location.origin;
      } catch {
        return 'null';
      }
    })();
    const hash = (s: string) => createHash('sha256').update(`${p.profileId}|${origin}|${s}`).digest('hex');
    const exposed = (): MediaDeviceValues[] => {
      const out: MediaDeviceValues[] = [];
      for (const kind of ['audioinput', 'videoinput', 'audiooutput'] as const) {
        const ofKind = p.apis.media.filter((d) => d.kind === kind);
        if (ofKind.length === 0) continue;
        if (state(MEDIA_PERMISSION[kind]) === 'granted') out.push(...ofKind);
        else out.push({ kind, ref: '', label: '' });
      }
      return out;
    };
    defineMethod(MediaDevices.prototype, 'enumerateDevices', function enumerateDevices() {
      const list = exposed().map((d, i) => {
        constructing = true;
        let info: MediaDeviceInfo;
        try {
          info = d.kind === 'audiooutput' ? new MediaDeviceInfo() : new InputDeviceInfo();
        } finally {
          constructing = false;
        }
        const anonymous = d.ref === '';
        infoOf.set(info, {
          deviceId: anonymous ? '' : hash(`${d.kind}|${d.ref}|${i}`),
          groupId: anonymous ? '' : hash(`group|${d.ref}`),
          kind: d.kind,
          label: d.label,
        });
        return info;
      });
      return win.Promise.resolve(win.Array.from(list));
    });
    defineInterface(win, 'MediaDevices', MediaDevices);
    defineInterface(win, 'MediaDeviceInfo', MediaDeviceInfo);
    if (has('api.InputDeviceInfo')) defineInterface(win, 'InputDeviceInfo', InputDeviceInfo);
    constructing = true;
    const mediaDevices = new MediaDevices();
    constructing = false;
    defineGetter(nav, 'mediaDevices', () => mediaDevices);
    installed.push('mediaDevices');
    fireHooks.push((before, fired) => {
      if (before.media === JSON.stringify(exposed())) return;
      mediaDevices.dispatchEvent(new win.Event('devicechange'));
      fired.push('mediaDevices devicechange');
    });
  }

  // --- keyboard ------------------------------------------------------------------------------------------------
  if (has('api.Navigator.keyboard') && has('api.Keyboard')) {
    let constructing = false;
    const maps = new WeakMap<object, Map<string, string>>();
    class KeyboardLayoutMap {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
      }
      get size() {
        return maps.get(this)?.size ?? 0;
      }
    }
    const inner = (m: object) => maps.get(m) as Map<string, string>;
    defineMethod(KeyboardLayoutMap.prototype, 'get', function get(this: object, k: unknown) {
      return inner(this).get(String(k));
    });
    defineMethod(KeyboardLayoutMap.prototype, 'has', function has(this: object, k: unknown) {
      return inner(this).has(String(k));
    });
    defineMethod(KeyboardLayoutMap.prototype, 'keys', function keys(this: object) {
      return inner(this).keys();
    });
    defineMethod(KeyboardLayoutMap.prototype, 'values', function values(this: object) {
      return inner(this).values();
    });
    const entries = function entries(this: object) {
      return inner(this).entries();
    };
    defineMethod(KeyboardLayoutMap.prototype, 'entries', entries);
    defineMethod(KeyboardLayoutMap.prototype, Symbol.iterator, entries);
    defineMethod(KeyboardLayoutMap.prototype, 'forEach', function forEach(this: object, cb: unknown, thisArg: unknown) {
      if (typeof cb !== 'function') {
        throw new win.TypeError(
          "Failed to execute 'forEach' on 'KeyboardLayoutMap': The callback provided as parameter 1 is not a function.",
        );
      }
      inner(this).forEach((value, k) => {
        (cb as AnyFn).call(thisArg, value, k, this);
      });
    });
    class Keyboard extends win.EventTarget {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
        super();
      }
    }
    if (has('api.Keyboard.getLayoutMap') && has('api.KeyboardLayoutMap')) {
      defineMethod(Keyboard.prototype, 'getLayoutMap', function getLayoutMap() {
        constructing = true;
        let map: KeyboardLayoutMap;
        try {
          map = new KeyboardLayoutMap();
        } finally {
          constructing = false;
        }
        maps.set(map, new win.Map(p.apis.keyboard.entries));
        return win.Promise.resolve(map);
      });
      defineInterface(win, 'KeyboardLayoutMap', KeyboardLayoutMap);
    }
    if (has('api.Keyboard.lock')) {
      // Keyboard lock takes effect only in fullscreen, which lite does not have: the request is accepted.
      defineMethod(Keyboard.prototype, 'lock', function lock() {
        return win.Promise.resolve(undefined);
      });
    }
    if (has('api.Keyboard.unlock')) defineMethod(Keyboard.prototype, 'unlock', function unlock() {});
    defineInterface(win, 'Keyboard', Keyboard);
    constructing = true;
    const keyboard = new Keyboard();
    constructing = false;
    defineGetter(nav, 'keyboard', () => keyboard);
    installed.push('keyboard');
  }

  // --- network -------------------------------------------------------------------------------------------------
  defineGetter(nav, 'onLine', () => p.apis.network.onLine);
  let connection: EventTarget | undefined;
  if (has('api.Navigator.connection') && has('api.NetworkInformation')) {
    let constructing = false;
    class NetworkInformation extends win.EventTarget {
      constructor() {
        if (!constructing) throw new win.TypeError(ILLEGAL);
        super();
      }
    }
    for (const k of ['effectiveType', 'rtt', 'downlink', 'saveData'] as const) {
      if (!has(`api.NetworkInformation.${k}`)) continue;
      defineGetter(NetworkInformation.prototype, k, () => p.apis.network[k]);
    }
    eventHandler(NetworkInformation.prototype, 'change');
    defineInterface(win, 'NetworkInformation', NetworkInformation);
    constructing = true;
    connection = new NetworkInformation();
    constructing = false;
    const c = connection;
    defineGetter(nav, 'connection', () => c);
    installed.push('connection');
  }
  const connectionKey = () => {
    const n = p.apis.network;
    return JSON.stringify([n.effectiveType, n.rtt, n.downlink, n.saveData]);
  };
  fireHooks.push((before, fired) => {
    if (before.onLine !== p.apis.network.onLine) {
      const type = p.apis.network.onLine ? 'online' : 'offline';
      win.dispatchEvent(new win.Event(type));
      fired.push(type);
    }
    if (connection && before.connection !== connectionKey()) {
      connection.dispatchEvent(new win.Event('change'));
      fired.push('connection change');
    }
  });

  // --- privacy settings ----------------------------------------------------------------------------------------
  if (has('api.Navigator.doNotTrack')) {
    const off = p.family === 'gecko' ? 'unspecified' : null;
    defineGetter(nav, 'doNotTrack', () => (p.apis.doNotTrack ? '1' : off));
    installed.push('doNotTrack');
  }
  if (has('api.Navigator.globalPrivacyControl')) {
    defineGetter(nav, 'globalPrivacyControl', () => p.apis.globalPrivacyControl);
    installed.push('globalPrivacyControl');
  }

  return {
    installed,
    snapshot: () => ({
      permissions: snapshotPermissions(),
      battery: JSON.stringify(p.apis.battery),
      gamepads: JSON.stringify(p.apis.gamepads),
      media: JSON.stringify(installed.includes('mediaDevices') ? exposedKey(p, state) : null),
      onLine: p.apis.network.onLine,
      connection: connectionKey(),
      geolocation: JSON.stringify(p.apis.geolocation ?? null),
      sensors: JSON.stringify(p.apis.sensors),
    }),
    fire(before) {
      const fired: string[] = [];
      for (const hook of fireHooks) hook(before, fired);
      return fired;
    },
  };
}

/** The media devices a window exposes (for change detection; same rule as `enumerateDevices`). */
function exposedKey(p: LitePlatform, state: (name: string) => PermissionState): MediaDeviceValues[] {
  const out: MediaDeviceValues[] = [];
  for (const kind of ['audioinput', 'videoinput', 'audiooutput'] as const) {
    const ofKind = p.apis.media.filter((d) => d.kind === kind);
    if (ofKind.length === 0) continue;
    if (state(MEDIA_PERMISSION[kind]) === 'granted') out.push(...ofKind);
    else out.push({ kind, ref: '', label: '' });
  }
  return out;
}

/** Extra request headers for the profile's privacy settings (`DNT`, `Sec-GPC`), read at each request. */
export function privacyHeaders(p: LitePlatform): Record<string, string> {
  return {
    ...(p.apis.doNotTrack ? { dnt: '1' } : {}),
    ...(p.apis.globalPrivacyControl ? { 'sec-gpc': '1' } : {}),
  };
}
