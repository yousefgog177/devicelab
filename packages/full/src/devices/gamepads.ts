/**
 * `devices.gamepads` in full mode (plans/12 §9.9): `navigator.getGamepads()` lists the profile's pads with their
 * `id`, `mapping`, buttons and axes, `gamepadconnected` fires for each, and `vibrationActuator.playEffect()` resolves.
 *
 * plans/12 presents gamepads at the OS level (virtual HID devices with the controller's vendor and product IDs and
 * report descriptor: uhid on Linux, the Virtual HID Framework on Windows, DriverKit on macOS); that needs a driver
 * on the host and is not part of a session. CDP has no gamepad domain. Until the OS-level devices exist, a page
 * script supplies the pads ({@link gamepadScript}), installed through the session init path in every page and
 * iframe: the pads are objects of the browser's own `Gamepad`, `GamepadButton` and `GamepadHapticActuator`
 * prototypes whose getters the script answers; the browser's own `getGamepads()` still runs and any slot it fills is
 * kept, and so is its number of slots (Edge 159 has eight): a pad whose index is past the last slot is left out, which
 * the read-back reports. A browser version without the Gamepad API keeps it absent.
 *
 * A pad comes from its part (`profiles/parts/devices/gamepad/<id>.json`): `label`, `vendorId` and `productId`, and
 * optionally `gamepadId` (the exact `Gamepad.id`), `mapping` (`standard` or `''`), `buttons` and `axes` counts,
 * `vibration` (default true) and `triggerRumble`. Without `gamepadId` the id is Chromium's form for a HID pad,
 * `<label> (STANDARD GAMEPAD Vendor: <vid> Product: <pid>)` (device/gamepad: gamepad_id_list and the platform data
 * fetchers), or `<label> (Vendor: <vid> Product: <pid>)` without the standard mapping.
 *
 * Differences from OS-level pads, stated in the report entry: the pads are visible from the start of each document
 * (Chromium shows a real pad only after one of its buttons is pressed while the page is visible); `gamepadconnected`
 * fires once per pad after the document's `load` event, so listeners added later get none (as with a pad that was
 * already connected); the events are untrusted (`isTrusted` false); buttons and axes stay at rest.
 */

export const GAMEPAD_SCRIPT_URL = 'devicelab-gamepads.js';
/** The symbol the script registers its updater under (on the global object, not enumerable). */
export const GAMEPAD_HOOK = 'devicelab.gamepads';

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

/** The pads a page reads for the profile's `devices.gamepads`, from each part's data (see the module comment). */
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

/**
 * The page script for `pads`. The first copy in a document wraps `Navigator.prototype.getGamepads` and the getters of
 * `Gamepad.prototype`, `GamepadButton.prototype`, `GamepadHapticActuator.prototype` and `GamepadEvent.prototype`
 * for the objects it made (others stay the browser's), puts each pad in its slot of the browser's own list, and fires
 * `gamepadconnected` for each pad after `load`.
 * Later copies give it a new pad list: removed pads become disconnected (`gamepaddisconnected`), added pads connect.
 */
export function gamepadScript(pads: readonly GamepadValues[]): string {
  const spec = pads.map(({ index, id, mapping, buttons, axes, effects }) => ({
    index,
    id,
    mapping,
    buttons,
    axes,
    effects,
  }));
  return `(() => {
  const PADS = ${JSON.stringify(spec)};
  const KEY = Symbol.for(${JSON.stringify(GAMEPAD_HOOK)});
  const installed = globalThis[KEY];
  if (installed) { installed.set(PADS); return; }
  const nav = typeof navigator === 'object' && navigator ? navigator : undefined;
  if (!nav || typeof nav.getGamepads !== 'function' || typeof Gamepad !== 'function') return;
  const navProto = Object.getPrototypeOf(nav);
  const nativeGetGamepads = navProto.getGamepads;
  if (typeof nativeGetGamepads !== 'function') return;
  const padState = new WeakMap();
  const buttonState = new WeakMap();
  const actuatorState = new WeakMap();
  const eventPad = new WeakMap();
  const now = () => (typeof performance === 'object' && performance ? performance.now() : 0);
  const define = (target, key, value) => {
    const d = Object.getOwnPropertyDescriptor(target, key);
    if (d) Object.defineProperty(target, key, { ...d, value });
  };
  const answerGetters = (proto, state, keys) => {
    if (!proto) return;
    for (const key of keys) {
      const d = Object.getOwnPropertyDescriptor(proto, key);
      if (!d || !d.get) continue;
      const nativeGet = d.get;
      Object.defineProperty(proto, key, {
        ...d,
        get: Object.getOwnPropertyDescriptor({
          get [key]() { const s = state.get(this); return s ? s[key] : nativeGet.call(this); },
        }, key).get,
      });
    }
  };
  answerGetters(Gamepad.prototype, padState, ['id', 'index', 'connected', 'timestamp', 'mapping', 'axes', 'buttons', 'vibrationActuator']);
  if (typeof GamepadButton === 'function') answerGetters(GamepadButton.prototype, buttonState, ['pressed', 'touched', 'value']);
  const haptic = typeof GamepadHapticActuator === 'function' ? GamepadHapticActuator.prototype : undefined;
  if (haptic) {
    answerGetters(haptic, actuatorState, ['type', 'effects']);
    const nativePlay = haptic.playEffect;
    const nativeReset = haptic.reset;
    const finish = (s, result) => {
      if (s.pending) { clearTimeout(s.pending.timer); s.pending.resolve(result); s.pending = undefined; }
    };
    if (typeof nativePlay === 'function') {
      define(haptic, 'playEffect', {
        playEffect(type, params) {
          const s = actuatorState.get(this);
          if (!s) return nativePlay.apply(this, arguments);
          if (!s.effects.includes(type)) return Promise.reject(new DOMException('The effect type is not supported by this actuator.', 'NotSupportedError'));
          const p = params || {};
          const delay = Math.max(0, Number(p.startDelay) || 0) + Math.max(0, Number(p.duration) || 0);
          finish(s, 'preempted');
          return new Promise((resolve) => {
            const pending = { resolve, timer: setTimeout(() => { if (s.pending === pending) s.pending = undefined; resolve('complete'); }, delay) };
            s.pending = pending;
            s.log.push({ type, params: { ...p } });
          });
        },
      }.playEffect);
    }
    if (typeof nativeReset === 'function') {
      define(haptic, 'reset', {
        reset() {
          const s = actuatorState.get(this);
          if (!s) return nativeReset.apply(this, arguments);
          finish(s, 'preempted');
          return Promise.resolve('complete');
        },
      }.reset);
    }
  }
  const gamepadEvent = typeof GamepadEvent === 'function' ? GamepadEvent.prototype : undefined;
  answerGetters(gamepadEvent, { get: (e) => (eventPad.has(e) ? { gamepad: eventPad.get(e) } : undefined) }, ['gamepad']);
  const makePad = (spec) => {
    const pad = Object.create(Gamepad.prototype);
    const buttons = [];
    for (let i = 0; i < spec.buttons; i++) {
      const b = typeof GamepadButton === 'function' ? Object.create(GamepadButton.prototype) : {};
      buttonState.set(b, { pressed: false, touched: false, value: 0 });
      buttons.push(b);
    }
    let actuator = null;
    if (haptic && spec.effects.length > 0) {
      actuator = Object.create(haptic);
      actuatorState.set(actuator, { type: spec.effects[0], effects: Object.freeze([...spec.effects]), log: [], pending: undefined });
    }
    padState.set(pad, {
      id: spec.id,
      index: spec.index,
      connected: true,
      timestamp: now(),
      mapping: spec.mapping,
      axes: Object.freeze(new Array(spec.axes).fill(0)),
      buttons: Object.freeze(buttons),
      vibrationActuator: actuator,
    });
    return pad;
  };
  let pads = PADS.map(makePad);
  let announced = false;
  const fire = (type, pad) => {
    const e = new Event(type);
    if (gamepadEvent) Object.setPrototypeOf(e, gamepadEvent);
    eventPad.set(e, pad);
    globalThis.dispatchEvent(e);
  };
  const announce = () => {
    if (announced) return;
    announced = true;
    for (const pad of pads) fire('gamepadconnected', pad);
  };
  if (typeof document === 'object' && document && typeof globalThis.addEventListener === 'function') {
    if (document.readyState === 'complete') setTimeout(announce, 0);
    else globalThis.addEventListener('load', () => setTimeout(announce, 0), { once: true });
  }
  define(navProto, 'getGamepads', {
    getGamepads() {
      const list = Array.from(nativeGetGamepads.apply(this, arguments));
      for (const pad of pads) {
        const index = padState.get(pad).index;
        if (index < list.length) list[index] = pad;
      }
      return list;
    },
  }.getGamepads);
  const same = (pad, spec) => {
    const s = padState.get(pad);
    return s.index === spec.index && s.id === spec.id && s.mapping === spec.mapping && s.buttons.length === spec.buttons && s.axes.length === spec.axes;
  };
  const hook = {
    set(next) {
      const kept = [];
      for (const pad of pads) {
        if (next.some((spec) => same(pad, spec))) { kept.push(pad); continue; }
        const s = padState.get(pad);
        s.connected = false;
        s.timestamp = now();
        if (announced) fire('gamepaddisconnected', pad);
      }
      const added = next.filter((spec) => !kept.some((pad) => same(pad, spec))).map(makePad);
      pads = [...kept, ...added].sort((a, b) => padState.get(a).index - padState.get(b).index);
      if (announced) for (const pad of added) fire('gamepadconnected', pad);
    },
    effects(pad) {
      const s = padState.get(pad);
      const a = s && s.vibrationActuator ? actuatorState.get(s.vibrationActuator) : undefined;
      return a ? a.log.map((x) => ({ type: x.type, params: { ...x.params } })) : [];
    },
  };
  Object.defineProperty(globalThis, KEY, { value: hook, configurable: true, enumerable: false, writable: false });
})();
//# sourceURL=${GAMEPAD_SCRIPT_URL}
`;
}
