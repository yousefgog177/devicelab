import { describe, expect, it } from 'vitest';
import type * as z from 'zod';
import {
  FontDefaultGeneric,
  FontFallback,
  FontGenerics,
  FontPerScript,
  FontsSection,
  Profile,
  ThemeColorSchemes,
  ThemeContrastThemes,
  ThemeControls,
  ThemeFocusAndSelection,
  ThemeScrollbar,
  ThemeSection,
} from '../src/index.js';

const FIELD_SCHEMAS = [
  ['generics', FontsSection, FontGenerics],
  ['defaultGeneric', FontsSection, FontDefaultGeneric],
  ['perScript', FontsSection, FontPerScript],
  ['fallback', FontsSection, FontFallback],
  ['colorSchemes', ThemeSection, ThemeColorSchemes],
  ['contrastThemes', ThemeSection, ThemeContrastThemes],
  ['focusAndSelection', ThemeSection, ThemeFocusAndSelection],
  ['controls', ThemeSection, ThemeControls],
  ['scrollbar', ThemeSection, ThemeScrollbar],
] as const;

// Both sets come from fontsThemeSchemas() in src/fonts-theme.ts, so they cannot drift apart; what is left to check is
// that the part schemas carry their registry ids and the section fields do not (profile.schema.json inlines them).
describe('fonts and theme sections carry the part fields', () => {
  it.each(FIELD_SCHEMAS)('%s: the part schema has a registry id, the section field has none', (key, section, part) => {
    const field = ((section.shape as Record<string, z.ZodType>)[key] as z.ZodOptional<z.ZodType>).unwrap();
    expect(part.meta()?.id).toBeTypeOf('string');
    expect(field.meta()?.id).toBeUndefined();
  });

  it('a profile may set the new fonts and theme fields', () => {
    const profile = {
      id: 'fonts-theme-fields',
      fonts: {
        ref: 'fonts/windows-11-26300',
        generics: { chromium: { 'sans-serif': ['Arial'] } },
        defaultGeneric: { gecko: 'serif' },
        perScript: { chromium: { japanese: { 'sans-serif': ['Meiryo'] } } },
        fallback: { chromium: { Zsye: ['Segoe UI Emoji'] } },
      },
      theme: {
        ref: 'theme/windows-11-26200-chromium',
        colorSchemes: { light: { Canvas: 'rgb(255, 255, 255)' } },
        contrastThemes: { 'night-sky': { Canvas: 'rgb(0, 0, 0)' } },
        focusAndSelection: { focusRing: { color: 'rgb(16, 16, 16)', width: 2 } },
        controls: { button: { default: { height: 21, padding: [1, 6] } } },
        scrollbar: { style: 'classic', thickness: 15, contentWidth: { auto: 15, thin: 11 } },
      },
    };
    expect(Profile.safeParse(profile).error).toBeUndefined();
  });

  it('stays strict: unknown keys and invalid values are rejected', () => {
    expect(FontsSection.safeParse({ generics: { trident: { serif: ['Arial'] } } }).success).toBe(false);
    expect(FontsSection.safeParse({ fallback: { chromium: { Latn: [] } } }).success).toBe(false);
    expect(FontsSection.safeParse({ unknownField: 1 }).success).toBe(false);
    expect(ThemeSection.safeParse({ scrollbar: { style: 'fancy' } }).success).toBe(false);
    expect(ThemeSection.safeParse({ contrastThemes: { 'high-contrast-black': {} } }).success).toBe(false);
    expect(ThemeSection.safeParse({ unknownField: 1 }).success).toBe(false);
  });
});
