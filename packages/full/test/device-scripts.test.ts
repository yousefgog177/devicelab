/**
 * The device API page scripts (devices/battery.ts, devices/gamepads.ts) run in a node:vm sandbox with stand-ins for
 * the browser's interfaces: platform getters that refuse objects they did not make ("Illegal invocation"), a
 * `getBattery()` that keeps one promise per document, and a four-slot `getGamepads()`.
 */
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { batteryScript, batteryValues } from '../src/devices/battery.js';
import { gamepadScript, gamepadValues } from '../src/devices/gamepads.js';

const BROWSER_STANDINS = `
  const illegal = () => { throw new TypeError('Illegal invocation'); };
  const brand = new WeakSet();
  class BatteryManager extends EventTarget {
    constructor(key) { if (key !== brand) illegal(); super(); brand.add(this); }
  }
  // Event handler attributes, as the browser has them.
  for (const t of ['chargingchange', 'chargingtimechange', 'dischargingtimechange', 'levelchange']) {
    const handlers = new WeakMap();
    Object.defineProperty(BatteryManager.prototype, 'on' + t, { configurable: true, enumerable: true,
      get() { return handlers.get(this) ?? null; },
      set(fn) { handlers.set(this, fn); this.addEventListener(t, (e) => { const h = handlers.get(this); if (h) h.call(this, e); }); } });
  }
  for (const [k, v] of [['level', 1], ['charging', true], ['chargingTime', 0], ['dischargingTime', Infinity]]) {
    Object.defineProperty(BatteryManager.prototype, k, { configurable: true, enumerable: true, get() { if (!brand.has(this)) illegal(); return v; } });
  }
  class Navigator {}
  let batteryPromise;
  Object.defineProperty(Navigator.prototype, 'getBattery', { configurable: true, enumerable: true, writable: true, value: function getBattery() {
    if (!batteryPromise) batteryPromise = Promise.resolve(new BatteryManager(brand));
    return batteryPromise;
  } });
  Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, enumerable: true, writable: true, value: function getGamepads() { return [null, null, null, null]; } });
  class Gamepad { constructor() { illegal(); } }
  for (const k of ['id', 'index', 'connected', 'timestamp', 'mapping', 'axes', 'buttons', 'vibrationActuator']) {
    Object.defineProperty(Gamepad.prototype, k, { configurable: true, enumerable: true, get: illegal });
  }
  class GamepadButton { constructor() { illegal(); } }
  for (const k of ['pressed', 'touched', 'value']) Object.defineProperty(GamepadButton.prototype, k, { configurable: true, enumerable: true, get: illegal });
  class GamepadHapticActuator { constructor() { illegal(); } }
  for (const k of ['effects', 'type']) Object.defineProperty(GamepadHapticActuator.prototype, k, { configurable: true, enumerable: true, get: illegal });
  Object.defineProperty(GamepadHapticActuator.prototype, 'playEffect', { configurable: true, enumerable: true, writable: true, value: function playEffect() { illegal(); } });
  Object.defineProperty(GamepadHapticActuator.prototype, 'reset', { configurable: true, enumerable: true, writable: true, value: function reset() { illegal(); } });
  class GamepadEvent extends Event {}
  Object.defineProperty(GamepadEvent.prototype, 'gamepad', { configurable: true, enumerable: true, get: illegal });
  const windowTarget = new EventTarget();
  globalThis.addEventListener = windowTarget.addEventListener.bind(windowTarget);
  globalThis.removeEventListener = windowTarget.removeEventListener.bind(windowTarget);
  globalThis.dispatchEvent = windowTarget.dispatchEvent.bind(windowTarget);
  const navigator = new Navigator();
  globalThis.navigator = navigator;
  Object.assign(globalThis, { BatteryManager, Navigator, Gamepad, GamepadButton, GamepadHapticActuator, GamepadEvent });
`;

/** A sandbox with the stand-ins; `run` evaluates a script in it, `frames` is the global's child frames. */
function sandbox(options: { withBattery?: boolean; withGamepads?: boolean; readyState?: string } = {}) {
  const context = vm.createContext(
    Object.assign(Object.create(null) as Record<string, unknown>, {
      EventTarget,
      Event,
      DOMException,
      Promise,
      setTimeout,
      clearTimeout,
      performance: { now: () => 1234.5 },
      document: { readyState: options.readyState ?? 'complete' },
      frames: { length: 0 },
    }),
  );
  context.globalThis = context;
  vm.runInContext(BROWSER_STANDINS, context);
  if (options.withBattery === false) vm.runInContext('delete Navigator.prototype.getBattery;', context);
  if (options.withGamepads === false) vm.runInContext('delete Navigator.prototype.getGamepads;', context);
  const run = (source: string) => vm.runInContext(source, context) as unknown;
  const evaluate = <T>(expr: string) => vm.runInContext(expr, context) as T;
  return { context, run, evaluate };
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe('devicelab-battery.js in a sandbox', () => {
  it('answers getBattery() with the profile values on the browser manager, with one promise per document', async () => {
    const { run, evaluate } = sandbox();
    run(batteryScript(batteryValues({ level: 0.42, charging: false, dischargingTime: 5400 })));
    const read = await evaluate<Promise<Record<string, unknown>>>(`(async () => {
      const p = navigator.getBattery();
      const m = await p;
      return { same: p === navigator.getBattery(), level: m.level, charging: m.charging, chargingTime: m.chargingTime,
        dischargingTime: m.dischargingTime, isManager: m instanceof BatteryManager,
        getter: Object.getOwnPropertyDescriptor(BatteryManager.prototype, 'level').get.name,
        own: Object.getOwnPropertyNames(m).length };
    })()`);
    expect(read).toEqual({
      same: true,
      level: 0.42,
      charging: false,
      chargingTime: Number.POSITIVE_INFINITY,
      dischargingTime: 5400,
      isManager: true,
      getter: 'get level',
      own: 0,
    });
  });

  it('a second copy (a runtime update) fires the change events in Chromium order, only for what changed', async () => {
    const { run, evaluate } = sandbox();
    run(batteryScript(batteryValues({ level: 0.8, charging: true, chargingTime: 600 })));
    await evaluate(`(async () => {
      globalThis.events = [];
      const m = await navigator.getBattery();
      for (const t of ['chargingchange', 'chargingtimechange', 'dischargingtimechange', 'levelchange'])
        m.addEventListener(t, (e) => events.push([t, e.target.level, e.target.charging, e.isTrusted === true]));
      m.onlevelchange = () => events.push(['onlevelchange', m.level]);
    })()`);
    run(batteryScript(batteryValues({ level: 0.15, charging: false, dischargingTime: 1800 })));
    expect(evaluate('events')).toEqual([
      ['chargingchange', 0.15, false, false],
      ['chargingtimechange', 0.15, false, false],
      ['dischargingtimechange', 0.15, false, false],
      ['levelchange', 0.15, false, false],
      ['onlevelchange', 0.15],
    ]);
    // The same values again change nothing.
    run(batteryScript(batteryValues({ level: 0.15, charging: false, dischargingTime: 1800 })));
    expect((evaluate('events') as unknown[]).length).toBe(5);
    // null gives the manager back to the browser's own values.
    run(batteryScript(null));
    const after = await evaluate<Promise<unknown>>(
      '(async () => { const m = await navigator.getBattery(); return [m.level, m.charging, m.dischargingTime]; })()',
    );
    expect(after).toEqual([1, true, Number.POSITIVE_INFINITY]);
  });

  it('other BatteryManager objects keep the browser getters, and a browser without getBattery keeps it absent', async () => {
    const { run, evaluate } = sandbox();
    run(batteryScript(batteryValues({ level: 0.5 })));
    expect(() => evaluate("Object.getOwnPropertyDescriptor(BatteryManager.prototype, 'level').get.call({})")).toThrow(
      /Illegal invocation/,
    );
    const none = sandbox({ withBattery: false });
    none.run(batteryScript(batteryValues({ level: 0.5 })));
    expect(
      none.evaluate("typeof navigator.getBattery + ' ' + typeof globalThis[Symbol.for('devicelab.battery')]"),
    ).toBe('undefined undefined');
  });

  it('applies the spec defaults to values the profile leaves out', () => {
    expect(batteryValues({})).toEqual({ level: 1, charging: true, chargingTime: 0, dischargingTime: 'Infinity' });
    expect(batteryValues({ level: 0.3 })).toEqual({
      level: 0.3,
      charging: true,
      chargingTime: 'Infinity',
      dischargingTime: 'Infinity',
    });
    expect(batteryValues({ charging: false, dischargingTime: 'Infinity' })).toMatchObject({
      chargingTime: 'Infinity',
      dischargingTime: 'Infinity',
    });
    expect(batteryScript(batteryValues({}))).toMatch(/\/\/# sourceURL=devicelab-battery\.js\n$/);
  });
});

describe('devicelab-gamepads.js in a sandbox', () => {
  const parts = {
    'gamepad/xbox-series': { label: 'Xbox Wireless Controller', vendorId: '0x045e', productId: '0x0b13' },
    'gamepad/arcade-stick': { label: 'Arcade Stick', mapping: '', buttons: 8, axes: 2, vibration: false },
  };

  it('lists the pads in the four slots with the browser prototypes, and fires gamepadconnected after load', async () => {
    const { pads } = gamepadValues(['gamepad/xbox-series', 'gamepad/arcade-stick'], parts);
    const { run, evaluate } = sandbox();
    run(
      'globalThis.connected = []; addEventListener("gamepadconnected", (e) => connected.push([e.gamepad.index, e.gamepad.id, e instanceof GamepadEvent]));',
    );
    run(gamepadScript(pads));
    const list = evaluate<Record<string, unknown>[]>(`navigator.getGamepads().map((p) => p && ({
      index: p.index, id: p.id, mapping: p.mapping, connected: p.connected, timestamp: p.timestamp,
      buttons: p.buttons.length, pressed: p.buttons.map((b) => b.pressed).filter(Boolean).length,
      axes: Array.from(p.axes), frozen: Object.isFrozen(p.axes) && Object.isFrozen(p.buttons),
      isPad: p instanceof Gamepad, button: p.buttons[0] instanceof GamepadButton,
      effects: p.vibrationActuator ? Array.from(p.vibrationActuator.effects) : null }))`);
    expect(list).toHaveLength(4);
    expect(list[0]).toEqual({
      index: 0,
      id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
      mapping: 'standard',
      connected: true,
      timestamp: 1234.5,
      buttons: 17,
      pressed: 0,
      axes: [0, 0, 0, 0],
      frozen: true,
      isPad: true,
      button: true,
      effects: ['dual-rumble'],
    });
    expect(list[1]).toMatchObject({
      index: 1,
      id: 'Arcade Stick (Vendor: 0000 Product: 0000)',
      mapping: '',
      buttons: 8,
    });
    expect(list[1]?.effects).toBeNull();
    expect(list.slice(2)).toEqual([null, null]);
    await tick();
    expect(evaluate('connected')).toEqual([
      [0, 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', true],
      [1, 'Arcade Stick (Vendor: 0000 Product: 0000)', true],
    ]);
  });

  it('playEffect resolves complete after the effect, a new effect or reset preempts it, unknown types reject', async () => {
    const { pads } = gamepadValues(['gamepad/xbox-series'], parts);
    const { run, evaluate } = sandbox();
    run(gamepadScript(pads));
    const results = await evaluate<Promise<unknown>>(`(async () => {
      const a = navigator.getGamepads()[0].vibrationActuator;
      const first = a.playEffect('dual-rumble', { duration: 200, strongMagnitude: 1, weakMagnitude: 0.5 });
      const second = a.playEffect('dual-rumble', { duration: 1, strongMagnitude: 0.2, weakMagnitude: 0 });
      const out = [await first, await second];
      const third = a.playEffect('dual-rumble', { duration: 200 });
      out.push(await a.reset(), await third);
      try { await a.playEffect('trigger-rumble', { duration: 1 }); } catch (e) { out.push(e.name); }
      out.push(globalThis[Symbol.for('devicelab.gamepads')].effects(navigator.getGamepads()[0]).length);
      return out;
    })()`);
    expect(results).toEqual(['preempted', 'complete', 'complete', 'preempted', 'NotSupportedError', 3]);
  });

  it('a new pad list disconnects removed pads and connects added ones', async () => {
    const { run, evaluate } = sandbox();
    run(gamepadScript(gamepadValues(['gamepad/xbox-series', 'gamepad/arcade-stick'], parts).pads));
    await tick();
    run(
      'globalThis.seen = []; for (const t of ["gamepadconnected", "gamepaddisconnected"]) addEventListener(t, (e) => seen.push([t, e.gamepad.index, e.gamepad.connected]));',
    );
    const kept = evaluate('navigator.getGamepads()[0]');
    run(gamepadScript(gamepadValues(['gamepad/xbox-series'], parts).pads));
    expect(evaluate('seen')).toEqual([['gamepaddisconnected', 1, false]]);
    expect(evaluate('navigator.getGamepads()[0]')).toBe(kept);
    expect(evaluate('navigator.getGamepads()[1]')).toBeNull();
    run(gamepadScript([]));
    expect(evaluate('navigator.getGamepads()')).toEqual([null, null, null, null]);
  });

  it('waits for load before announcing pads, and a browser without the Gamepad API keeps it absent', async () => {
    const { run, evaluate } = sandbox({ readyState: 'loading' });
    run('globalThis.connected = 0; addEventListener("gamepadconnected", () => connected++);');
    run(gamepadScript(gamepadValues(['gamepad/xbox-series'], parts).pads));
    await tick();
    expect(evaluate('connected')).toBe(0);
    run("dispatchEvent(new Event('load'))");
    await tick();
    expect(evaluate('connected')).toBe(1);
    const none = sandbox({ withGamepads: false });
    none.run(gamepadScript(gamepadValues(['gamepad/xbox-series'], parts).pads));
    expect(none.evaluate('typeof navigator.getGamepads')).toBe('undefined');
  });

  it('keeps the browser slot count: a pad past the last slot is left out', () => {
    const { run, evaluate } = sandbox();
    const five = ['gamepad/a', 'gamepad/b', 'gamepad/c', 'gamepad/d', 'gamepad/e'];
    run(gamepadScript(gamepadValues(five).pads));
    expect(evaluate<unknown[]>('navigator.getGamepads().map((p) => p && p.index)')).toEqual([0, 1, 2, 3]);
  });

  it('builds ids from the part and says which parts were missing', () => {
    const { pads, missing } = gamepadValues(
      ['gamepad/xbox-series', 'gamepad/unknown-pad', 'gamepad/a', 'gamepad/b', 'gamepad/c'],
      { ...parts, 'gamepad/a': { label: 'Pad A', gamepadId: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)' } },
    );
    expect(pads.map((p) => p.id)).toEqual([
      'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
      'unknown-pad (STANDARD GAMEPAD)',
      'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
      'b (STANDARD GAMEPAD)',
      'c (STANDARD GAMEPAD)',
    ]);
    expect(missing).toEqual(['gamepad/unknown-pad', 'gamepad/b', 'gamepad/c']);
    expect(gamepadScript(pads)).toMatch(/\/\/# sourceURL=devicelab-gamepads\.js\n$/);
  });
});
