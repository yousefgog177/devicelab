import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain ESM generator script without type declarations
import { buildKeyboardLayouts } from '../../surface/scripts/generate-keyboard-layouts.mjs';
import {
  chromiumLayoutMap,
  findKeyboardLayout,
  isAsciiCapable,
  KEYBOARD_LAYOUTS,
  type KeyboardLayoutRecord,
  keyEventCommands,
  layoutMapEntries,
  layoutMapScript,
  planTyping,
  strokeForCode,
  WRITING_SYSTEM_CODES,
} from '../src/input/keyboard.js';
import { readResearch, repoRoot } from './fixtures.js';

const layout = (id: string): KeyboardLayoutRecord => {
  const l = findKeyboardLayout(id);
  if (!l) throw new Error(`no layout ${id}`);
  return l;
};
const map = (id: string) => Object.fromEntries(layoutMapEntries(layout(id)));
/** `char -> code@level` for the single-stroke steps, `char -> [dead code, code]` for composed ones. */
const typed = (text: string, id: string) =>
  planTyping(text, layout(id)).map((s) =>
    s.kind === 'insert'
      ? `${s.char}:insert`
      : `${s.char}:${s.strokes.map((k) => `${k.key}/${k.code}@${k.level}#${k.keyCode}`).join('+')}`,
  );

describe('keyboard layout data generated from research/', () => {
  it('is in sync with research/os/keyboard-layouts.json (regenerate with packages/surface/scripts/generate-keyboard-layouts.mjs)', () => {
    expect(KEYBOARD_LAYOUTS).toEqual(buildKeyboardLayouts(repoRoot));
  });

  it('keeps every harvested (XKB) layout and lists the Windows and macOS ones as needs-probe', () => {
    const research = readResearch<{ records: { layout: string; os: string; map: unknown }[] }>(
      'os/keyboard-layouts.json',
    );
    const harvested = research.records.filter((r) => r.map).map((r) => r.layout);
    expect(Object.keys(KEYBOARD_LAYOUTS.layouts).sort()).toEqual([...harvested].sort());
    expect(harvested).toHaveLength(20);
    for (const l of Object.values(KEYBOARD_LAYOUTS.layouts)) expect(l.os).toBe('linux');
    expect(KEYBOARD_LAYOUTS.needsProbe.windows).toContain('de-DE');
    expect(KEYBOARD_LAYOUTS.needsProbe.macos).toContain('fr-FR');
  });

  it('finds a layout by id or by the locale its record names', () => {
    expect(findKeyboardLayout('de-DE')?.xkb).toBe('de(basic)');
    expect(findKeyboardLayout('DE-de')?.id).toBe('de-DE');
    expect(findKeyboardLayout('es-MX')?.id).toBe('es-419');
    expect(findKeyboardLayout('ja-JP')?.id).toBe('ja-JP-jis');
    expect(findKeyboardLayout('hi-IN')).toBeUndefined();
  });
});

describe('getLayoutMap() as Chromium computes it (dom_keyboard_layout*.cc, kWritingSystemKeyDomCodes)', () => {
  it('en-US: the US layout, in Chromium key order', () => {
    const m = map('en-US');
    expect(Object.keys(m)).toEqual(WRITING_SYSTEM_CODES.filter((c) => c in m));
    expect(m).toMatchObject({
      KeyA: 'a',
      KeyY: 'y',
      KeyZ: 'z',
      Backquote: '`',
      Quote: "'",
      Semicolon: ';',
      Minus: '-',
    });
    expect(Object.keys(m)).toHaveLength(47);
    expect(m.IntlBackslash).toBeUndefined();
  });

  it('de-DE: QWERTZ, umlauts, and the dead keys as their printable accents', () => {
    expect(map('de-DE')).toMatchObject({
      KeyY: 'z',
      KeyZ: 'y',
      Minus: 'ß',
      BracketLeft: 'ü',
      BracketRight: '+',
      Semicolon: 'ö',
      Quote: 'ä',
      Backslash: '#',
      IntlBackslash: '<',
      Slash: '-',
      // dead_circumflex -> U+0302 -> '^'; dead_acute -> U+0301 -> "'" (kCombiningKeyMapping)
      Backquote: '^',
      Equal: "'",
    });
  });

  it('fr-FR: AZERTY with the digits on Shift; dead keys outside the five printable accents are left out', () => {
    expect(map('fr-FR')).toMatchObject({
      KeyQ: 'a',
      KeyA: 'q',
      KeyW: 'z',
      KeyZ: 'w',
      Semicolon: 'm',
      KeyM: ',',
      Digit1: '&',
      Digit2: 'é',
      Digit0: 'à',
      BracketLeft: '^',
      Quote: 'ù',
    });
    // de-CH BracketRight is dead_diaeresis -> '¨'.
    expect(map('de-CH').BracketRight).toBe('\u00a8');
  });

  it('answers with the US map for a layout that is not ASCII-capable, and says so', () => {
    const ru = layout('ru-RU');
    expect(isAsciiCapable(ru)).toBe(false);
    expect(map('ru-RU').KeyA).toBe('ф');
    const m = chromiumLayoutMap(ru);
    expect(m.layout).toBe('en-US');
    expect(m.substitute).toMatch(/not ASCII-capable/);
    expect(Object.fromEntries(m.entries).KeyA).toBe('a');
    expect(chromiumLayoutMap(layout('de-DE'))).toEqual({ layout: 'de-DE', entries: layoutMapEntries(layout('de-DE')) });
  });
});

describe('typing: key events a keyboard of the layout produces', () => {
  it('en-US: Shift for capitals and shifted symbols, keyCode from the letter or the US key', () => {
    expect(typed('aA"1!', 'en-US')).toEqual([
      'a:a/KeyA@0#65',
      'A:A/KeyA@1#65',
      '":"/Quote@1#222',
      '1:1/Digit1@0#49',
      '!:!/Digit1@1#49',
    ]);
  });

  it('de-DE: z and y swapped, AltGr, umlauts, dead-key compositions, and text the layout cannot type', () => {
    expect(typed('zyÄ@€ß?éê ñ\n', 'de-DE')).toEqual([
      'z:z/KeyY@0#90',
      'y:y/KeyZ@0#89',
      'Ä:Ä/Quote@1#222',
      '@:@/KeyQ@2#81',
      '€:€/KeyE@2#69',
      'ß:ß/Minus@0#189',
      '?:?/Minus@1#189',
      'é:Dead/Equal@0#187+é/KeyE@0#69',
      'ê:Dead/Backquote@0#192+ê/KeyE@0#69',
      ' : /Space@0#32',
      'ñ:insert',
      '\n:Enter/Enter@0#13',
    ]);
  });

  it('fr-FR: digits need Shift, a is on KeyQ, ê is dead circumflex then e', () => {
    expect(typed('1aêm', 'fr-FR')).toEqual([
      '1:1/Digit1@1#49',
      'a:a/KeyQ@0#65',
      'ê:Dead/BracketLeft@0#219+ê/KeyE@0#69',
      'm:m/Semicolon@0#77',
    ]);
  });

  it('turns strokes into Input.dispatchKeyEvent commands with Shift and AltGr around them', () => {
    const de = layout('de-DE');
    const cmds = keyEventCommands(planTyping('Ä@é😀', de));
    const brief = cmds.map((c) =>
      c.method === 'Input.insertText'
        ? `insert ${c.params.text}`
        : `${c.params.type} ${c.params.key} ${c.params.code} m${c.params.modifiers}${c.params.text ? ` "${c.params.text}"` : ''}`,
    );
    expect(brief).toEqual([
      'rawKeyDown Shift ShiftLeft m8',
      'keyDown Ä Quote m8 "Ä"',
      'keyUp Ä Quote m8',
      'keyUp Shift ShiftLeft m0',
      'rawKeyDown AltGraph AltRight m0',
      'keyDown @ KeyQ m0 "@"',
      'keyUp @ KeyQ m0',
      'keyUp AltGraph AltRight m0',
      'rawKeyDown Dead Equal m0',
      'keyUp Dead Equal m0',
      'keyDown é KeyE m0 "é"',
      'keyUp é KeyE m0',
      'insert 😀',
    ]);
    const down = cmds.find((c) => c.params.key === 'Ä');
    expect(down?.params).toMatchObject({ windowsVirtualKeyCode: 222, unmodifiedText: 'Ä' });
  });

  it('presses a physical key at the level its modifiers select', () => {
    const de = layout('de-DE');
    expect(strokeForCode(de, 'KeyY')).toMatchObject({ key: 'z', code: 'KeyY', keyCode: 90, text: 'z' });
    expect(strokeForCode(de, 'Quote', { shift: true })).toMatchObject({ key: 'Ä', level: 1 });
    expect(strokeForCode(de, 'Equal')).toMatchObject({ key: 'Dead', code: 'Equal' });
    expect(strokeForCode(de, 'Enter')).toMatchObject({ key: 'Enter', text: '\r' });
    expect(strokeForCode(layout('en-US'), 'KeyA', { altGraph: true })).toBeUndefined();
  });
});

describe('the layout-map page script', () => {
  /** A minimal Keyboard API with native-like brand checks, and the script run over it. */
  function run(source: string) {
    const brand = new WeakMap<object, Map<string, string>>();
    class KeyboardLayoutMap {
      get size() {
        const m = brand.get(this);
        if (!m) throw new TypeError('Illegal invocation');
        return m.size;
      }
      get(k: string) {
        const m = brand.get(this);
        if (!m) throw new TypeError('Illegal invocation');
        return m.get(k);
      }
      has(k: string) {
        return brand.get(this)?.has(k) ?? false;
      }
      keys() {
        return (brand.get(this) as Map<string, string>).keys();
      }
      values() {
        return (brand.get(this) as Map<string, string>).values();
      }
      entries() {
        return (brand.get(this) as Map<string, string>).entries();
      }
      forEach(cb: (v: string, k: string, m: unknown) => void) {
        (brand.get(this) as Map<string, string>).forEach((v, k) => {
          cb(v, k, this);
        });
      }
      [Symbol.iterator]() {
        return this.entries();
      }
    }
    const make = (entries: [string, string][]) => {
      const m = Object.create(KeyboardLayoutMap.prototype) as KeyboardLayoutMap;
      brand.set(m, new Map(entries));
      return m;
    };
    class Keyboard {
      getLayoutMap() {
        return Promise.resolve(
          make([
            ['KeyA', 'a'],
            ['KeyY', 'y'],
          ]),
        );
      }
    }
    const navigator = { keyboard: new Keyboard() };
    const context = vm.createContext({ navigator, KeyboardLayoutMap, Promise, Map, WeakSet, Object, Symbol });
    vm.runInContext(source, context);
    return { navigator, make };
  }

  it('answers getLayoutMap() reads from the profile map and leaves other maps to the browser', async () => {
    const entries = layoutMapEntries(layout('de-DE'));
    const { navigator, make } = run(layoutMapScript(entries));
    const m = await navigator.keyboard.getLayoutMap();
    expect(m.get('KeyY')).toBe('z');
    expect(m.has('Quote')).toBe(true);
    expect(m.size).toBe(entries.length);
    expect(Object.fromEntries(m)).toEqual(Object.fromEntries(entries));
    const seen: string[] = [];
    m.forEach((v, k) => {
      seen.push(`${k}=${v}`);
    });
    expect(seen[0]).toBe(`${entries[0]?.[0]}=${entries[0]?.[1]}`);
    // A map getLayoutMap() did not return keeps the browser's values.
    const other = make([['KeyY', 'y']]);
    expect(other.get('KeyY')).toBe('y');
    expect(other.size).toBe(1);
    // Ordinary, named functions; the source names itself.
    expect(navigator.keyboard.getLayoutMap.name).toBe('getLayoutMap');
    expect(layoutMapScript(entries)).toMatch(/sourceURL=devicelab-keyboard-layout\.js/);
  });

  it('does nothing where the Keyboard API is missing', () => {
    expect(() =>
      vm.runInContext(layoutMapScript([]), vm.createContext({ navigator: {}, Object, Map, WeakSet, Symbol })),
    ).not.toThrow();
  });
});
