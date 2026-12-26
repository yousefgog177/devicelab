/** Shape of the keyboard layout data generated from research/ by scripts/generate-keyboard-layouts.mjs. */

/** What one key produces at one level: a character, a dead key, or nothing the data resolves to a character. */
export type KeyLevelValue = string | { dead: string } | null;

/** The four levels of a key, in this order: none, Shift, AltGr, Shift+AltGr. */
export type KeyLevels = [KeyLevelValue, KeyLevelValue, KeyLevelValue, KeyLevelValue];

export interface KeyboardLayoutRecord {
  /** Layout id (`de-DE`, `ja-JP-jis`). */
  id: string;
  locale: string;
  name: string;
  /** The OS whose tables the map comes from (`linux`: xkeyboard-config). */
  os: 'linux' | 'windows' | 'macos';
  engine: string;
  /** XKB layout and variant (`de(basic)`). */
  xkb?: string;
  review?: string;
  /** DOM `code` -> levels. */
  keys: Record<string, KeyLevels>;
}

export interface KeyboardLayoutData {
  source: string;
  generated: string;
  revision: Record<string, string>;
  layouts: Record<string, KeyboardLayoutRecord>;
  /** Layout ids per OS whose maps are not harvested yet (`needs-probe` in the research data). */
  needsProbe: Record<string, string[]>;
}
