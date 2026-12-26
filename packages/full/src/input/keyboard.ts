/**
 * Keyboard layouts in full mode (plans/12 §5 "Keyboard layouts"), from the harvested layout tables
 * (research/os/keyboard-layouts.json, generated into @devicelab/surface: src/keyboard/layouts.generated.ts).
 *
 * Two things use a layout:
 * - `navigator.keyboard.getLayoutMap()`: {@link chromiumLayoutMap} computes what Chromium returns for a layout
 *   (ui/events/keycodes/dom: the writing-system keys of `kWritingSystemKeyDomCodes` at the base level; a dead key
 *   reports its combining character, of which grave, acute, circumflex, tilde and diaeresis become their printable
 *   form and the others are left out; the first ASCII-capable installed layout answers). {@link layoutMapScript} is
 *   the page script that answers with it (the session installs it, see plan/chromium.ts).
 * - Input the test dispatches: {@link planTyping} turns text into the key strokes a keyboard of that layout produces
 *   (`key`, `code`, `keyCode`, Shift and AltGr, dead-key sequences for composed characters), and
 *   {@link keyEventCommands} into `Input.dispatchKeyEvent` commands. Characters the layout cannot type are inserted
 *   with `Input.insertText`, as an input method would commit them, without key events.
 *
 * Limits, stated in the report entry: the tables are the XKB ones (Linux); Windows and macOS tables are `needs-probe`
 * in the research data. AltGr follows the XKB model (an `AltGraph` key, no Ctrl or Alt flags); CDP has no AltGraph
 * modifier flag, so `getModifierState('AltGraph')` stays false on the keys typed with it. `keyCode` is the letter
 * or digit the key produces, else the US-layout code of the physical key. OS-level keyboard input (a real keyboard,
 * the OS virtual keyboard of plans/12) keeps the session OS user's layout.
 */

import {
  type ChromiumLayoutMap,
  chromiumLayoutMap,
  DEAD_KEY_COMBINING as DEAD_COMBINING,
  findKeyboardLayout,
  isAsciiCapable,
  KEYBOARD_LAYOUTS,
  type KeyboardLayoutRecord,
  type KeyLevelValue,
  keyLevelValue,
  LAYOUT_MAP_SOURCES,
  layoutMapEntries,
  WRITING_SYSTEM_CODES,
} from '@devicelab/surface';
import { DeviceLabError } from '../errors.js';

// The layout tables and Chromium's layout-map rules are shared with lite mode through @devicelab/surface.
export type { KeyboardLayoutData, KeyboardLayoutRecord, KeyLevels, KeyLevelValue } from '@devicelab/surface';
export {
  type ChromiumLayoutMap,
  chromiumLayoutMap,
  findKeyboardLayout,
  isAsciiCapable,
  KEYBOARD_LAYOUTS,
  LAYOUT_MAP_SOURCES,
  layoutMapEntries,
  WRITING_SYSTEM_CODES,
};

/** The US-layout Windows virtual-key code of each physical key that is neither a letter nor a digit key. */
const US_KEY_CODES: Record<string, number> = {
  Backquote: 0xc0,
  Minus: 0xbd,
  Equal: 0xbb,
  BracketLeft: 0xdb,
  BracketRight: 0xdd,
  Backslash: 0xdc,
  Semicolon: 0xba,
  Quote: 0xde,
  Comma: 0xbc,
  Period: 0xbe,
  Slash: 0xbf,
  IntlBackslash: 0xe2,
  IntlRo: 0xc1,
  IntlYen: 0xff,
  Space: 0x20,
};

/** Level index: 0 none, 1 Shift, 2 AltGr, 3 Shift+AltGr. */
export type KeyLevel = 0 | 1 | 2 | 3;

function levelValue(layout: KeyboardLayoutRecord, code: string, level: KeyLevel): KeyLevelValue {
  return keyLevelValue(layout, code, level);
}

/**
 * The page script that answers `navigator.keyboard.getLayoutMap()` with `entries`. It wraps `Keyboard.getLayoutMap`
 * (the browser's own call still runs, so its errors and permission checks are kept) and answers the reads of the
 * maps that call returned (`get`, `has`, `size`, `keys`, `values`, `entries`, `forEach`, iteration) from the profile's
 * map. Other maps are left to the browser. The wrappers are ordinary functions and the source names itself.
 */
export function layoutMapScript(entries: [string, string][]): string {
  return `(() => {
  const PROFILE_MAP = new Map(${JSON.stringify(entries)});
  const kb = typeof navigator === 'object' && navigator ? navigator.keyboard : undefined;
  if (!kb || typeof KeyboardLayoutMap !== 'function') return;
  const keyboardProto = Object.getPrototypeOf(kb);
  const mapProto = KeyboardLayoutMap.prototype;
  const nativeGetLayoutMap = keyboardProto.getLayoutMap;
  if (typeof nativeGetLayoutMap !== 'function') return;
  const answered = new WeakSet();
  const define = (target, key, value) => {
    const d = Object.getOwnPropertyDescriptor(target, key);
    if (d) Object.defineProperty(target, key, { ...d, value });
  };
  define(keyboardProto, 'getLayoutMap', {
    getLayoutMap() {
      return nativeGetLayoutMap.call(this).then((map) => {
        answered.add(map);
        return map;
      });
    },
  }.getLayoutMap);
  const native = {};
  for (const key of ['get', 'has', 'keys', 'values', 'entries', 'forEach', Symbol.iterator]) native[key] = mapProto[key];
  const wrappers = {
    get(key) { return answered.has(this) ? PROFILE_MAP.get(key) : native.get.call(this, key); },
    has(key) { return answered.has(this) ? PROFILE_MAP.has(key) : native.has.call(this, key); },
    keys() { return answered.has(this) ? PROFILE_MAP.keys() : native.keys.call(this); },
    values() { return answered.has(this) ? PROFILE_MAP.values() : native.values.call(this); },
    entries() { return answered.has(this) ? PROFILE_MAP.entries() : native.entries.call(this); },
    forEach(callback, thisArg) {
      if (!answered.has(this)) return native.forEach.call(this, callback, thisArg);
      PROFILE_MAP.forEach((value, key) => callback.call(thisArg, value, key, this));
    },
  };
  for (const key of ['get', 'has', 'keys', 'values', 'entries', 'forEach']) define(mapProto, key, wrappers[key]);
  define(mapProto, Symbol.iterator, wrappers.entries);
  const size = Object.getOwnPropertyDescriptor(mapProto, 'size');
  if (size && size.get) {
    const nativeSize = size.get;
    Object.defineProperty(mapProto, 'size', {
      ...size,
      get: Object.getOwnPropertyDescriptor({ get size() { return answered.has(this) ? PROFILE_MAP.size : nativeSize.call(this); } }, 'size').get,
    });
  }
})();
//# sourceURL=devicelab-keyboard-layout.js
`;
}

// ---------------------------------------------------------------------------------------------------------------
// Typing
// ---------------------------------------------------------------------------------------------------------------

/** One key press as a keyboard of the layout produces it. */
export interface KeyStroke {
  code: string;
  /** `KeyboardEvent.key`: the character, `Dead`, or a named key (`Enter`, `Tab`). */
  key: string;
  /** `KeyboardEvent.keyCode` (`windowsVirtualKeyCode`). */
  keyCode: number;
  level: KeyLevel;
  /** The text the press inserts, when it inserts any. */
  text?: string;
}

export type TypingStep =
  /** A key press, with the dead key before it when the character is composed (`é` = dead acute, then `e`). */
  | { kind: 'key'; char: string; strokes: KeyStroke[] }
  /** A character the layout cannot type: inserted with `Input.insertText`, without key events. */
  | { kind: 'insert'; char: string };

const NAMED: Record<string, KeyStroke> = {
  '\n': { code: 'Enter', key: 'Enter', keyCode: 13, level: 0, text: '\r' },
  '\r': { code: 'Enter', key: 'Enter', keyCode: 13, level: 0, text: '\r' },
  '\t': { code: 'Tab', key: 'Tab', keyCode: 9, level: 0 },
};

/** `KeyboardEvent.keyCode` of a physical key on this layout (see the module comment). */
export function keyCodeFor(layout: KeyboardLayoutRecord, code: string): number {
  for (const level of [0, 1] as const) {
    const v = levelValue(layout, code, level);
    if (typeof v === 'string' && /^[a-zA-Z]$/.test(v)) return v.toUpperCase().charCodeAt(0);
  }
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return 0x30 + Number(digit[1]);
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return (letter[1] as string).charCodeAt(0);
  return US_KEY_CODES[code] ?? 0;
}

interface Position {
  code: string;
  level: KeyLevel;
}

/** Character -> the key and level that type it (the lowest level, then the first key in Chromium's order). */
function characterIndex(layout: KeyboardLayoutRecord): {
  chars: Map<string, Position>;
  dead: Map<string, Position>;
} {
  const chars = new Map<string, Position>();
  const dead = new Map<string, Position>();
  const codes = [
    ...WRITING_SYSTEM_CODES.filter((c) => c in layout.keys),
    ...Object.keys(layout.keys).filter((c) => !(WRITING_SYSTEM_CODES as readonly string[]).includes(c)),
  ];
  for (const level of [0, 1, 2, 3] as const) {
    for (const code of codes) {
      const v = levelValue(layout, code, level);
      if (typeof v === 'string') {
        if (!chars.has(v)) chars.set(v, { code, level });
      } else if (v) {
        const combining = DEAD_COMBINING[v.dead];
        if (combining && !dead.has(combining)) dead.set(combining, { code, level });
      }
    }
  }
  if (!chars.has(' ')) chars.set(' ', { code: 'Space', level: 0 });
  return { chars, dead };
}

function stroke(layout: KeyboardLayoutRecord, p: Position, key: string, text?: string): KeyStroke {
  return { code: p.code, key, keyCode: keyCodeFor(layout, p.code), level: p.level, ...(text ? { text } : {}) };
}

/** The key strokes that type `text` on `layout`. */
export function planTyping(text: string, layout: KeyboardLayoutRecord): TypingStep[] {
  const { chars, dead } = characterIndex(layout);
  const steps: TypingStep[] = [];
  for (const char of text) {
    const named = NAMED[char];
    if (named) {
      steps.push({ kind: 'key', char, strokes: [named] });
      continue;
    }
    const direct = chars.get(char);
    if (direct) {
      steps.push({ kind: 'key', char, strokes: [stroke(layout, direct, char, char)] });
      continue;
    }
    // A composed character: base character plus one combining mark that a dead key of the layout produces.
    const nfd = char.normalize('NFD');
    const base = nfd.slice(0, -1);
    const mark = nfd.slice(-1);
    const deadKey = nfd.length === 2 ? dead.get(mark) : undefined;
    const baseKey = deadKey ? chars.get(base) : undefined;
    if (deadKey && baseKey) {
      steps.push({
        kind: 'key',
        char,
        strokes: [stroke(layout, deadKey, 'Dead'), stroke(layout, baseKey, char, char)],
      });
      continue;
    }
    steps.push({ kind: 'insert', char });
  }
  return steps;
}

/** A press of a physical key on the layout: what it produces at the level its modifiers select. */
export function strokeForCode(
  layout: KeyboardLayoutRecord,
  code: string,
  modifiers: { shift?: boolean; altGraph?: boolean } = {},
): KeyStroke | undefined {
  const level = ((modifiers.shift ? 1 : 0) + (modifiers.altGraph ? 2 : 0)) as KeyLevel;
  const named = Object.values(NAMED).find((n) => n.code === code);
  if (named) return { ...named, level };
  const v = code === 'Space' && !(code in layout.keys) ? ' ' : levelValue(layout, code, level);
  if (v === null) return undefined;
  if (typeof v === 'string') return stroke(layout, { code, level }, v, v);
  return stroke(layout, { code, level }, 'Dead');
}

/** CDP `Input` command parameters (the session sends them to the page's target). */
export interface InputCommand {
  method: 'Input.dispatchKeyEvent' | 'Input.insertText';
  params: Record<string, unknown>;
}

const SHIFT = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, location: 1 };
/** XKB's AltGr (ISO_Level3_Shift): `key` AltGraph on the right Alt key; Chromium's VKEY_ALTGR. */
const ALT_GRAPH = { key: 'AltGraph', code: 'AltRight', windowsVirtualKeyCode: 0xe1, location: 2 };
const MOD_SHIFT = 8;

/** `Input.dispatchKeyEvent` commands for one stroke, with its Shift and AltGr presses around it. */
export function strokeCommands(s: KeyStroke): InputCommand[] {
  const shift = s.level === 1 || s.level === 3;
  const altGraph = s.level === 2 || s.level === 3;
  const modifiers = shift ? MOD_SHIFT : 0;
  const key = (params: Record<string, unknown>): InputCommand => ({ method: 'Input.dispatchKeyEvent', params });
  const before: InputCommand[] = [];
  const after: InputCommand[] = [];
  if (shift) {
    before.push(key({ type: 'rawKeyDown', ...SHIFT, nativeVirtualKeyCode: 16, modifiers: MOD_SHIFT }));
    after.unshift(key({ type: 'keyUp', ...SHIFT, nativeVirtualKeyCode: 16, modifiers: 0 }));
  }
  if (altGraph) {
    before.push(key({ type: 'rawKeyDown', ...ALT_GRAPH, nativeVirtualKeyCode: 0xe1, modifiers }));
    after.unshift(key({ type: 'keyUp', ...ALT_GRAPH, nativeVirtualKeyCode: 0xe1, modifiers }));
  }
  const common = {
    key: s.key,
    code: s.code,
    windowsVirtualKeyCode: s.keyCode,
    nativeVirtualKeyCode: s.keyCode,
    modifiers,
  };
  const down = s.text
    ? key({ type: 'keyDown', ...common, text: s.text, unmodifiedText: s.text })
    : key({ type: 'rawKeyDown', ...common });
  return [...before, down, key({ type: 'keyUp', ...common }), ...after];
}

/** The `Input` commands that type the planned steps. */
export function keyEventCommands(steps: readonly TypingStep[]): InputCommand[] {
  const out: InputCommand[] = [];
  for (const step of steps) {
    if (step.kind === 'insert') out.push({ method: 'Input.insertText', params: { text: step.char } });
    else for (const s of step.strokes) out.push(...strokeCommands(s));
  }
  return out;
}

/** What `type()` did: each character and whether key events typed it or it was inserted as text. */
export interface TypingResult {
  layout: string;
  steps: TypingStep[];
  /** Characters the layout cannot type, inserted with `Input.insertText`. */
  inserted: string[];
}

/** Keyboard input to one page, as a keyboard of the session's layout produces it. */
export interface SessionKeyboard {
  /** The layout the key events follow. */
  readonly layout: string;
  /** Types text: key events per character (see {@link planTyping}). */
  type(text: string): Promise<TypingResult>;
  /** Presses one physical key (`KeyY`, `Quote`, `Enter`) with optional Shift and AltGr. */
  press(code: string, modifiers?: { shift?: boolean; altGraph?: boolean }): Promise<KeyStroke>;
}

/** A {@link SessionKeyboard} that sends its commands with `send` (a CDP client bound to the page's session). */
export function createKeyboard(
  layout: KeyboardLayoutRecord,
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
): SessionKeyboard {
  const run = async (commands: InputCommand[]) => {
    for (const c of commands) await send(c.method, c.params);
  };
  return {
    layout: layout.id,
    async type(text) {
      const steps = planTyping(text, layout);
      await run(keyEventCommands(steps));
      return {
        layout: layout.id,
        steps,
        inserted: steps.filter((s) => s.kind === 'insert').map((s) => s.char),
      };
    },
    async press(code, modifiers = {}) {
      const s = strokeForCode(layout, code, modifiers);
      if (!s) {
        throw new DeviceLabError(
          'EB_PROTOCOL',
          `${code}${modifiers.shift ? '+Shift' : ''}${modifiers.altGraph ? '+AltGr' : ''} produces no character on ${layout.id}`,
        );
      }
      await run(strokeCommands(s));
      return s;
    },
  };
}
