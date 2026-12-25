import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain ESM generator script without type declarations
import { buildPinnedData } from '../scripts/generate-pinned-data.mjs';
import { chromiumPolicyAvailability, hasChromiumSwitch, PINNED } from '../src/data/index.js';
import { readResearch, repoRoot } from './fixtures.js';

describe('pinned data generated from research/', () => {
  it('is in sync with the research files (regenerate with scripts/generate-pinned-data.mjs)', () => {
    expect(PINNED).toEqual(buildPinnedData(repoRoot));
  });

  it('carries the research pins and endpoints', () => {
    const pins = readResearch<{ browsers: Record<string, { stable: string; endpoint: string }> }>('pins.json');
    expect(PINNED.browsers.chrome.stable).toBe(pins.browsers.chrome?.stable);
    expect(PINNED.browsers.chrome.endpoint).toBe(pins.browsers.chrome?.endpoint);
    expect(PINNED.browsers.edge.stable).toBe(pins.browsers.edge?.stable);
    expect(PINNED.chromiumRevision).toBe('159.0.8154.112');
  });

  it('records that the GPU testing switches are gone at the pinned tag (D-011)', () => {
    expect(PINNED.removedGpuTestingSwitches).toContain('gpu-testing-vendor-id');
    for (const s of PINNED.removedGpuTestingSwitches) expect(hasChromiumSwitch(s)).toBe(false);
    expect(hasChromiumSwitch('use-angle')).toBe(true);
  });

  it('evaluates policy support windows (D-007)', () => {
    const at159 = chromiumPolicyAvailability('SSLVersionMin', { browser: 'chrome', os: 'windows', major: 159 });
    expect(at159.available).toBe(false);
    if (!at159.available) expect(at159.reason).toMatch(/66–97/);
    expect(chromiumPolicyAvailability('SSLVersionMin', { browser: 'chrome', os: 'windows', major: 90 }).available).toBe(
      true,
    );
    expect(chromiumPolicyAvailability('QuicAllowed', { browser: 'edge', os: 'linux', major: 159 }).available).toBe(
      true,
    );
    expect(
      chromiumPolicyAvailability('TrackingPrevention', { browser: 'edge', os: 'windows', major: 159 }).available,
    ).toBe(true);
    expect(
      chromiumPolicyAvailability('TrackingPrevention', { browser: 'chrome', os: 'windows', major: 159 }).available,
    ).toBe(false);
    expect(chromiumPolicyAvailability('NoSuchPolicy', { browser: 'chrome', os: 'windows', major: 159 }).available).toBe(
      false,
    );
  });
});
