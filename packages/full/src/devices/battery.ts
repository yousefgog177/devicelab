/**
 * `devices.battery` in full mode (plans/12 §9.14): `navigator.getBattery()` answers with the profile's level, charging
 * state and times, and changes made with `env.update()` fire `chargingchange`, `chargingtimechange`,
 * `dischargingtimechange` and `levelchange` on the page's `BatteryManager`.
 *
 * Stock browsers have no protocol command for the Battery Status API (CDP has no battery domain; plans/12 names the
 * devicelab Chromium build's battery source for native delivery), so a page script supplies the values
 * ({@link batteryScript}), installed through the session init path in every page and iframe. The browser's own
 * `getBattery()` still runs (its secure-context and permissions-policy checks are kept) and the manager it resolves
 * with is the one the page gets; the script answers that manager's four attributes. A browser version without the
 * API keeps it absent: the script installs nothing where `navigator.getBattery` does not exist.
 *
 * Values the profile leaves out follow the spec's rules (research/specs/battery.md): level 1, charging true,
 * `chargingTime` 0 when charging at level 1 and +Infinity otherwise, `dischargingTime` +Infinity unless given.
 */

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

export const BATTERY_SCRIPT_URL = 'devicelab-battery.js';
/** The symbol the script registers its updater under (on the global object, not enumerable). */
export const BATTERY_HOOK = 'devicelab.battery';

const time = (v: unknown): BatteryTime | undefined =>
  v === 'Infinity' || v === Number.POSITIVE_INFINITY ? 'Infinity' : typeof v === 'number' && v >= 0 ? v : undefined;

/** The four values a page reads for a profile's `devices.battery` (see the module comment for the defaults). */
export function batteryValues(spec: BatterySpec | Record<string, unknown>): BatteryValues {
  const s = spec as Record<string, unknown>;
  const level = typeof s.level === 'number' && s.level >= 0 && s.level <= 1 ? s.level : 1;
  const charging = typeof s.charging === 'boolean' ? s.charging : true;
  const chargingTime = time(s.chargingTime) ?? (charging && level === 1 ? 0 : 'Infinity');
  const dischargingTime = time(s.dischargingTime) ?? 'Infinity';
  return { level, charging, chargingTime, dischargingTime };
}

/**
 * The page script for `values`. The first copy in a document wraps `Navigator.prototype.getBattery` (the browser's
 * call still runs and its promise is kept per document, as the browser keeps one) and the `level`, `charging`,
 * `chargingTime` and `dischargingTime` getters of `BatteryManager.prototype` for the managers that call resolved with.
 * Later copies (a runtime update, sent with `runImmediately` to open documents and registered for new ones) give the
 * first copy their values: every attribute that changed fires its event on each manager, in Chromium's order
 * (battery_manager.cc: charging, chargingTime, dischargingTime, level), and same-origin child frames get the values
 * too. `values: null` gives the managers back to the browser's own values.
 */
export function batteryScript(values: BatteryValues | null): string {
  return `(() => {
  const VALUES = ${JSON.stringify(values)};
  const KEY = Symbol.for(${JSON.stringify(BATTERY_HOOK)});
  const installed = globalThis[KEY];
  if (installed) { installed.set(VALUES); return; }
  if (VALUES === null) return;
  const nav = typeof navigator === 'object' && navigator ? navigator : undefined;
  if (!nav || typeof nav.getBattery !== 'function' || typeof BatteryManager !== 'function') return;
  const navProto = Object.getPrototypeOf(nav);
  const proto = BatteryManager.prototype;
  const nativeGetBattery = navProto.getBattery;
  if (typeof nativeGetBattery !== 'function') return;
  const decode = (v) => v === null ? null : {
    level: v.level,
    charging: v.charging,
    chargingTime: v.chargingTime === 'Infinity' ? Infinity : v.chargingTime,
    dischargingTime: v.dischargingTime === 'Infinity' ? Infinity : v.dischargingTime,
  };
  let state = decode(VALUES);
  const managers = new Set();
  const promises = new WeakMap();
  const define = (target, key, value) => {
    const d = Object.getOwnPropertyDescriptor(target, key);
    if (d) Object.defineProperty(target, key, { ...d, value });
  };
  define(navProto, 'getBattery', {
    getBattery() {
      const p = nativeGetBattery.call(this);
      if (!p || typeof p.then !== 'function') return p;
      let wrapped = promises.get(p);
      if (!wrapped) {
        wrapped = p.then((manager) => { managers.add(manager); return manager; });
        promises.set(p, wrapped);
      }
      return wrapped;
    },
  }.getBattery);
  const ATTRIBUTES = ['charging', 'chargingTime', 'dischargingTime', 'level'];
  const native = {};
  for (const key of ATTRIBUTES) {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (!d || !d.get) continue;
    native[key] = d.get;
    const getter = {
      charging() { return state !== null && managers.has(this) ? state.charging : native.charging.call(this); },
      chargingTime() { return state !== null && managers.has(this) ? state.chargingTime : native.chargingTime.call(this); },
      dischargingTime() { return state !== null && managers.has(this) ? state.dischargingTime : native.dischargingTime.call(this); },
      level() { return state !== null && managers.has(this) ? state.level : native.level.call(this); },
    }[key];
    Object.defineProperty(proto, key, {
      ...d,
      get: Object.getOwnPropertyDescriptor({ get [key]() { return getter.call(this); } }, key).get,
    });
  }
  const read = (manager) => {
    const out = {};
    for (const key of ATTRIBUTES) out[key] = native[key] ? Reflect.apply(Object.getOwnPropertyDescriptor(proto, key).get, manager, []) : undefined;
    return out;
  };
  const hook = {
    set(next) {
      const before = [...managers].map((m) => [m, read(m)]);
      state = decode(next);
      for (const [manager, old] of before) {
        const now = read(manager);
        for (const key of ATTRIBUTES) {
          if (!Object.is(old[key], now[key])) manager.dispatchEvent(new Event(key.toLowerCase() + 'change'));
        }
      }
      const frames = globalThis.frames;
      const count = frames && typeof frames.length === 'number' ? frames.length : 0;
      for (let i = 0; i < count; i++) {
        try {
          const child = frames[i][KEY];
          if (child && child !== hook) child.set(next);
        } catch {}
      }
    },
  };
  Object.defineProperty(globalThis, KEY, { value: hook, configurable: true, enumerable: false, writable: false });
})();
//# sourceURL=${BATTERY_SCRIPT_URL}
`;
}
