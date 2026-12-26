/**
 * Keyboard layouts from the harvested layout tables (research/os/keyboard-layouts.json, generated into
 * layouts.generated.ts), and what Chromium's `navigator.keyboard.getLayoutMap()` returns for one: both engines answer
 * `getLayoutMap()` with {@link chromiumLayoutMap} (full mode through a page script, lite mode with its own Keyboard
 * API), so one profile gives the same map in either engine.
 *
 * Chromium's rules (ui/events/keycodes/dom): the writing-system keys of `kWritingSystemKeyDomCodes` at the base level;
 * a dead key reports its combining character, of which grave, acute, circumflex, tilde and diaeresis become their
 * printable form and the others are left out; the first ASCII-capable installed layout answers.
 */
import { KEYBOARD_LAYOUTS } from './layouts.generated.js';
import type { KeyboardLayoutRecord, KeyLevelValue } from './types.js';

export { KEYBOARD_LAYOUTS };

/** Chromium sources for the layout-map rules, at the pinned tag. */
export const LAYOUT_MAP_SOURCES = [
  'chromium/src@159.0.8154.112:ui/events/keycodes/dom/dom_code.h (kWritingSystemKeyDomCodes)',
  'chromium/src@159.0.8154.112:ui/events/keycodes/dom/dom_keyboard_layout_map_base.cc',
  'chromium/src@159.0.8154.112:ui/events/keycodes/dom/dom_keyboard_layout.cc',
];

/** `kWritingSystemKeyDomCodes`: the keys `getLayoutMap()` reports, in Chromium's order. */
export const WRITING_SYSTEM_CODES = [
  'Backquote',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'Digit8',
  'Digit9',
  'Digit0',
  'Minus',
  'Equal',
  'IntlYen',
  'KeyQ',
  'KeyW',
  'KeyE',
  'KeyR',
  'KeyT',
  'KeyY',
  'KeyU',
  'KeyI',
  'KeyO',
  'KeyP',
  'BracketLeft',
  'BracketRight',
  'Backslash',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyF',
  'KeyG',
  'KeyH',
  'KeyJ',
  'KeyK',
  'KeyL',
  'Semicolon',
  'Quote',
  'IntlBackslash',
  'KeyZ',
  'KeyX',
  'KeyC',
  'KeyV',
  'KeyB',
  'KeyN',
  'KeyM',
  'Comma',
  'Period',
  'Slash',
  'IntlRo',
] as const;

/** XKB dead-key names -> combining characters (what the dead key composes with a base character). */
export const DEAD_KEY_COMBINING: Readonly<Record<string, string>> = {
  grave: '\u0300',
  acute: '\u0301',
  circumflex: '\u0302',
  tilde: '\u0303',
  macron: '\u0304',
  breve: '\u0306',
  abovedot: '\u0307',
  diaeresis: '\u0308',
  hook: '\u0309',
  abovering: '\u030a',
  doubleacute: '\u030b',
  caron: '\u030c',
  horn: '\u031b',
  belowdot: '\u0323',
  cedilla: '\u0327',
  ogonek: '\u0328',
  belowmacron: '\u0331',
};

/** dom_keyboard_layout.cc `kCombiningKeyMapping`: combining accents the layout map reports as printable characters. */
const LAYOUT_MAP_PRINTABLE: Record<string, string> = {
  '\u0300': '`',
  '\u0301': "'",
  '\u0302': '^',
  '\u0303': '~',
  '\u0308': '\u00a8',
};

/** Finds a layout by id (`de-DE`, `ja-JP-jis`) or, failing that, by the locale its record names (`es-MX`). */
export function findKeyboardLayout(id: string): KeyboardLayoutRecord | undefined {
  const all = Object.values(KEYBOARD_LAYOUTS.layouts);
  const lower = id.toLowerCase();
  return all.find((l) => l.id.toLowerCase() === lower) ?? all.find((l) => l.locale.toLowerCase() === lower);
}

/** What one key produces at one level (0 none, 1 Shift, 2 AltGr, 3 Shift+AltGr). */
export function keyLevelValue(layout: KeyboardLayoutRecord, code: string, level: 0 | 1 | 2 | 3): KeyLevelValue {
  return layout.keys[code]?.[level] ?? null;
}

/** Whether a layout is ASCII-capable in Chromium's sense: `KeyA` produces a to z at the base level. */
export function isAsciiCapable(layout: KeyboardLayoutRecord): boolean {
  const a = keyLevelValue(layout, 'KeyA', 0);
  return typeof a === 'string' && a >= 'a' && a <= 'z';
}

/** What Chromium's `getLayoutMap()` reports for this one layout (`code` -> `key`), in Chromium's key order. */
export function layoutMapEntries(layout: KeyboardLayoutRecord): [string, string][] {
  const out: [string, string][] = [];
  for (const code of WRITING_SYSTEM_CODES) {
    const v = keyLevelValue(layout, code, 0);
    let ch: string | undefined;
    if (typeof v === 'string') {
      const cp = v.codePointAt(0) ?? 0;
      if (cp >= 0x20) ch = String.fromCodePoint(cp);
    } else if (v && typeof v === 'object') {
      const combining = DEAD_KEY_COMBINING[v.dead];
      ch = combining === undefined ? undefined : LAYOUT_MAP_PRINTABLE[combining];
    } else if (code === 'Backquote' && layout.id.startsWith('ja-JP')) {
      // Chromium's placeholder for the Japanese hankaku/zenkaku key (an IME key, not in the XKB character data).
      ch = '\u534a\u89d2/\u5168\u89d2';
    }
    if (ch !== undefined) out.push([code, ch]);
  }
  return out;
}

export interface ChromiumLayoutMap {
  /** The layout whose map Chromium returns. */
  layout: string;
  /** Why it is not the requested layout, when it is not. */
  substitute?: string;
  entries: [string, string][];
}

/**
 * The map `getLayoutMap()` returns on a system whose active layout is `layout`. Chromium returns the first
 * ASCII-capable installed layout; for a layout that is not ASCII-capable (Russian, Ukrainian) that is the US English
 * layout, assuming the system has it installed next to the profile's (devicelab's assumption: Windows adds it with
 * those layouts, and no other layout data is in the research set).
 */
export function chromiumLayoutMap(layout: KeyboardLayoutRecord): ChromiumLayoutMap {
  if (isAsciiCapable(layout)) return { layout: layout.id, entries: layoutMapEntries(layout) };
  const us = findKeyboardLayout('en-US');
  if (!us) return { layout: layout.id, entries: layoutMapEntries(layout) };
  return {
    layout: us.id,
    substitute: `${layout.id} is not ASCII-capable (KeyA is not a to z), so Chromium reports the first ASCII-capable installed layout: en-US, assumed installed next to it`,
    entries: layoutMapEntries(us),
  };
}
