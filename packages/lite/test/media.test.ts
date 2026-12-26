import { describe, expect, it } from 'vitest';
import { evaluateMediaQuery, type MediaEnvironment, normalizeMediaQuery } from '../src/index.js';

const env: MediaEnvironment = {
  family: 'chromium',
  viewport: { width: 2048, height: 1104 },
  screen: { width: 2048, height: 1152 },
  devicePixelRatio: 1.25,
  colorDepth: 24,
  gamut: 'srgb',
  hdr: false,
  fontSize: 16,
  colorScheme: 'light',
  reducedMotion: false,
  reducedTransparency: false,
  contrast: 'no-preference',
  forcedColors: 'none',
  invertedColors: false,
  pointer: 'fine',
  hover: true,
  touchPoints: 0,
};
const mq = (q: string, e: Partial<MediaEnvironment> = {}) => evaluateMediaQuery(q, { ...env, ...e });

describe('evaluateMediaQuery: dimensions', () => {
  it('compares width and height in px, em and other units', () => {
    expect(mq('(min-width: 2048px)')).toBe(true);
    expect(mq('(min-width: 2049px)')).toBe(false);
    expect(mq('(max-width: 128em)')).toBe(true); // 128em = 2048px
    expect(mq('(max-width: 127em)')).toBe(false);
    expect(mq('(width: 2048px)')).toBe(true);
    expect(mq('(height: 1104px)')).toBe(true);
    expect(mq('(min-height: 11.5in)')).toBe(true); // 1104px
    expect(mq('(max-width: 50vw)')).toBe(false);
    expect(mq('(min-width: 0)')).toBe(true);
    expect(mq('(min-width: 10)')).toBe(false); // unitless non-zero length is invalid
  });

  it('supports the level 4 range syntax', () => {
    expect(mq('(width >= 2000px)')).toBe(true);
    expect(mq('(width < 2048px)')).toBe(false);
    expect(mq('(2000px <= width)')).toBe(true);
    expect(mq('(1000px < width <= 2048px)')).toBe(true);
    expect(mq('(1000px < width < 2048px)')).toBe(false);
    expect(mq('(2048px >= width > 1000px)')).toBe(true);
    expect(mq('(1000px < width > 10px)')).toBe(false); // mixed directions are invalid
  });

  it('uses the screen for device-* and the viewport for orientation and aspect-ratio', () => {
    expect(mq('(device-width: 2048px) and (device-height: 1152px)')).toBe(true);
    expect(mq('(orientation: landscape)')).toBe(true);
    expect(mq('(orientation: portrait)')).toBe(false);
    expect(mq('(orientation: portrait)', { viewport: { width: 400, height: 800 } })).toBe(true);
    expect(mq('(min-aspect-ratio: 16/9)')).toBe(true); // 2048/1104 = 1.855 > 1.777
    expect(mq('(device-aspect-ratio: 16 / 9)')).toBe(true);
    expect(mq('(aspect-ratio > 2)')).toBe(false);
  });

  it('evaluates resolution and the -webkit device pixel ratio', () => {
    expect(mq('(resolution: 1.25dppx)')).toBe(true);
    expect(mq('(min-resolution: 120dpi)')).toBe(true);
    expect(mq('(min-resolution: 2x)')).toBe(false);
    expect(mq('(max-resolution: 1dppx)')).toBe(false);
    expect(mq('(-webkit-min-device-pixel-ratio: 1.25)')).toBe(true);
    expect(mq('(-webkit-max-device-pixel-ratio: 1)')).toBe(false);
    expect(mq('(-webkit-device-pixel-ratio: 1.25)')).toBe(true);
  });
});

describe('evaluateMediaQuery: preferences and devices', () => {
  it('answers user preferences from the profile', () => {
    expect(mq('(prefers-color-scheme: light)')).toBe(true);
    expect(mq('(prefers-color-scheme: dark)')).toBe(false);
    expect(mq('(prefers-color-scheme: dark)', { colorScheme: 'dark' })).toBe(true);
    expect(mq('(prefers-reduced-motion: no-preference)')).toBe(true);
    expect(mq('(prefers-reduced-motion)')).toBe(false);
    expect(mq('(prefers-reduced-motion: reduce)', { reducedMotion: true })).toBe(true);
    expect(mq('(prefers-contrast: more)', { contrast: 'more' })).toBe(true);
    expect(mq('(prefers-contrast)')).toBe(false);
    expect(mq('(forced-colors: none)')).toBe(true);
    expect(mq('(prefers-reduced-transparency: no-preference)')).toBe(true);
  });

  it('answers pointer and hover, with any-* including a touch screen', () => {
    expect(mq('(pointer: fine)')).toBe(true);
    expect(mq('(hover: hover)')).toBe(true);
    expect(mq('(any-pointer: coarse)')).toBe(false);
    const touchLaptop = { touchPoints: 10 };
    expect(mq('(pointer: fine)', touchLaptop)).toBe(true);
    expect(mq('(any-pointer: coarse)', touchLaptop)).toBe(true);
    expect(mq('(any-hover: none)', touchLaptop)).toBe(true);
    const phone = { pointer: 'coarse' as const, hover: false, touchPoints: 5 };
    expect(mq('(pointer: coarse) and (hover: none)', phone)).toBe(true);
    expect(mq('(any-hover: hover)', phone)).toBe(false);
  });

  it('answers colour features', () => {
    expect(mq('(color)')).toBe(true);
    expect(mq('(min-color: 8)')).toBe(true);
    expect(mq('(color: 10)')).toBe(false);
    expect(mq('(color: 10)', { colorDepth: 30 })).toBe(true);
    expect(mq('(monochrome)')).toBe(false);
    expect(mq('(color-index: 0)')).toBe(true);
    expect(mq('(color-gamut: srgb)')).toBe(true);
    expect(mq('(color-gamut: p3)')).toBe(false);
    expect(mq('(color-gamut: srgb) and (color-gamut: p3)', { gamut: 'p3' })).toBe(true);
    expect(mq('(dynamic-range: standard)')).toBe(true);
    expect(mq('(dynamic-range: high)', { hdr: true })).toBe(true);
  });

  it('follows the engine family for features only some engines expose', () => {
    expect(mq('(inverted-colors: none)')).toBe(false); // Chromium: unknown feature
    expect(mq('not (inverted-colors: none)')).toBe(false); // unknown stays unknown under not
    expect(mq('(inverted-colors: none)', { family: 'gecko' })).toBe(true);
    expect(mq('(prefers-reduced-transparency: no-preference)', { family: 'gecko' })).toBe(false);
  });

  it('answers static features of a desktop screen', () => {
    expect(mq('(grid)')).toBe(false);
    expect(mq('(grid: 0)')).toBe(true);
    expect(mq('(update: fast)')).toBe(true);
    expect(mq('(overflow-block: scroll)')).toBe(true);
    expect(mq('(display-mode: browser)')).toBe(true);
    expect(mq('(scan: progressive)')).toBe(false);
  });
});

describe('evaluateMediaQuery: syntax', () => {
  it('handles media types, not, only, and, or and lists', () => {
    expect(mq('')).toBe(true);
    expect(mq('all')).toBe(true);
    expect(mq('screen')).toBe(true);
    expect(mq('print')).toBe(false);
    expect(mq('not print')).toBe(true);
    expect(mq('only screen and (min-width: 1px)')).toBe(true);
    expect(mq('screen and (max-width: 10px)')).toBe(false);
    expect(mq('print, (min-width: 1px)')).toBe(true);
    expect(mq('(max-width: 10px) or (prefers-color-scheme: light)')).toBe(true);
    expect(mq('not ((max-width: 10px) or (prefers-color-scheme: dark))')).toBe(true);
    expect(mq('(min-width: 1px) and ((hover: none) or (pointer: fine))')).toBe(true);
    expect(mq('NOT PRINT')).toBe(true);
  });

  it('treats malformed queries as not all and unknown features as false', () => {
    expect(mq('(width >)')).toBe(false);
    expect(mq('screen and')).toBe(false);
    expect(mq('(min-width: 1px) and (hover: hover) or (pointer: fine)')).toBe(false); // and/or mixed
    expect(mq('screen and (min-width: 1px) or (hover: hover)')).toBe(false); // or after a media type
    expect(mq('screen and, (min-width: 1px)')).toBe(true); // the second query still counts
    expect(mq('(foo: bar)')).toBe(false);
    expect(mq('not (foo: bar)')).toBe(false);
    expect(mq('(min-foo: 1px)')).toBe(false);
    expect(mq('(prefers-color-scheme: purple)')).toBe(false);
    expect(mq('tv')).toBe(false);
  });

  it('normalises the query text for MediaQueryList.media', () => {
    expect(normalizeMediaQuery('  (min-width:600px)  AND  (Hover:hover) ')).toBe(
      '(min-width: 600px) and (Hover: hover)',
    );
    expect(normalizeMediaQuery('screen,print')).toBe('screen, print');
  });
});
