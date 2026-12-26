import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain ESM generator script without type declarations
import { buildPins } from '../scripts/generate-pins.mjs';
import { PINNED_BROWSERS, pinnedVersion } from '../src/index.js';
import { readResearch, repoRoot } from './fixtures.js';

describe('browser pins generated from research/pins.json', () => {
  it('are in sync with the research file (regenerate with scripts/generate-pins.mjs)', () => {
    expect(PINNED_BROWSERS).toEqual(buildPins(repoRoot));
  });

  it('resolve channel aliases', () => {
    const pins = readResearch<{ browsers: Record<string, Record<string, string>> }>('pins.json');
    expect(pinnedVersion('edge', 'stable')).toBe(pins.browsers.edge?.stable);
    expect(pinnedVersion('chromium', 'beta')).toBe(pins.browsers.chrome?.beta);
    expect(pinnedVersion('firefox', 'esr')).toBe(pins.browsers.firefox?.esr);
    expect(pinnedVersion('brave', 'beta')).toBeUndefined();
    expect(pinnedVersion('chrome', 'canary')).toBeUndefined();
    expect(pinnedVersion('chrome', 'endpoint')).toBeUndefined();
    expect(pinnedVersion('safari', 'stable')).toBeUndefined();
  });
});
