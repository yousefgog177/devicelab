import { describe, expect, it } from 'vitest';
import { FontsPart, FontsPartData, PartFile, ThemePart } from '../src/index.js';

const fonts = (data: Record<string, unknown>) => ({ kind: 'fonts', id: 'windows-11-26100', version: 1, data });
const theme = (data: Record<string, unknown>) => ({ kind: 'theme', id: 'windows-11-26100-chromium', version: 1, data });

describe('fonts part data', () => {
  it('accepts generics, defaultGeneric, perScript and fallback per engine family, without families', () => {
    const part = fonts({
      os: 'windows-11-26100',
      generics: {
        chromium: { standard: ['Times New Roman'], 'sans-serif': ['Arial'], monospace: ['Consolas'] },
        gecko: { emoji: ['Segoe UI Emoji', 'Twemoji Mozilla'] },
      },
      defaultGeneric: { gecko: 'serif' },
      perScript: { chromium: { japanese: { 'sans-serif': ['Noto Sans JP', 'Meiryo'] } } },
      fallback: { chromium: { 'Hani-ja': ['Yu Gothic UI', 'Meiryo'], Zsye: ['Segoe UI Emoji'] } },
    });
    expect(FontsPart.safeParse(part).success).toBe(true);
    expect(PartFile.safeParse(part).success).toBe(true);
  });

  it('still accepts the inventory fields', () => {
    const part = fonts({ families: ['Arial'], files: [{ family: 'Arial', file: 'arial.ttf' }] });
    expect(FontsPart.safeParse(part).success).toBe(true);
  });

  it('rejects unknown engine families, empty candidate lists and unknown fields', () => {
    expect(FontsPart.safeParse(fonts({ generics: { trident: { serif: ['Arial'] } } })).success).toBe(false);
    expect(FontsPart.safeParse(fonts({ generics: { chromium: { serif: [] } } })).success).toBe(false);
    expect(FontsPart.safeParse(fonts({ generics: { chromium: { serif: 'Arial' } } })).success).toBe(false);
    expect(FontsPart.safeParse(fonts({ fallback: { chromium: { 'not a script': ['Arial'] } } })).success).toBe(false);
    expect(FontsPart.safeParse(fonts({ emojiFont: 'Segoe UI Emoji' })).success).toBe(false);
  });

  it('keeps the FontsPartData export unchanged (families required)', () => {
    expect(FontsPartData.safeParse({ os: 'windows-11-26100' }).success).toBe(false);
    expect(FontsPartData.safeParse({ families: ['Arial'] }).success).toBe(true);
  });
});

describe('theme part data', () => {
  it('accepts colour schemes, contrast themes, focus and selection, controls and scrollbar', () => {
    const part = theme({
      os: 'windows-11-26100',
      family: 'chromium',
      colorSchemes: { light: { Canvas: 'rgb(255, 255, 255)' }, dark: { Canvas: 'rgb(18, 18, 18)' } },
      contrastThemes: { 'night-sky': { Canvas: 'rgb(0, 0, 0)', CanvasText: 'rgb(255, 255, 255)' } },
      focusAndSelection: {
        focusRing: { color: 'rgb(16, 16, 16)', width: 2, style: 'solid', offset: 0 },
        selection: { background: 'rgb(0, 120, 215)', color: 'rgb(255, 255, 255)' },
        caret: { width: 1 },
      },
      controls: {
        'input[type=checkbox]': { default: { width: 13, height: 13, margin: [3, 3, 3, 4], baseline: 13 } },
        select: { default: { height: 21, paddingInline: [4, 4], arrowWidth: 20 } },
      },
      scrollbar: {
        style: 'classic',
        thickness: 15,
        arrows: true,
        takesContentWidth: true,
        contentWidth: { auto: 15, thin: 11, none: 0, gutterStable: 15 },
      },
    });
    expect(ThemePart.safeParse(part).success).toBe(true);
    expect(PartFile.safeParse(part).success).toBe(true);
  });

  it('rejects unknown schemes, contrast themes, scrollbar styles and non-numeric metrics', () => {
    expect(ThemePart.safeParse(theme({ colorSchemes: { sepia: {} } })).success).toBe(false);
    expect(ThemePart.safeParse(theme({ contrastThemes: { midnight: {} } })).success).toBe(false);
    expect(ThemePart.safeParse(theme({ scrollbar: { style: 'fluent' } })).success).toBe(false);
    expect(ThemePart.safeParse(theme({ controls: { button: { default: { width: '13px' } } } })).success).toBe(false);
    expect(ThemePart.safeParse(theme({ controls: { button: { default: { margin: [1, 2, 3, 4, 5] } } } })).success).toBe(
      false,
    );
  });
});
