/**
 * The browser versions behind channel aliases (`stable`, `beta`, `esr`), from research/pins.json: the versions full
 * mode acquires and lite mode presents for a profile that names a channel instead of a version.
 */
import { PINNED_BROWSERS } from './pins.generated.js';

export { PINNED_BROWSERS };

export interface PinnedBrowserVersions {
  stable: string;
  beta?: string;
  esr?: string;
  /** Release endpoint the pin was checked against. */
  endpoint: string;
}

export interface BrowserPins {
  /** Date research/pins.json was last checked. */
  checked: string;
  browsers: {
    chrome: PinnedBrowserVersions;
    edge: PinnedBrowserVersions;
    brave: PinnedBrowserVersions;
    firefox: PinnedBrowserVersions;
  };
}

const CHANNELS = new Set(['stable', 'beta', 'esr']);

/**
 * The pinned version of a browser channel, or undefined when nothing is pinned for it. Chromium uses Chrome's pins
 * (the same milestone schedule).
 */
export function pinnedVersion(browser: string, channel: string): string | undefined {
  if (!CHANNELS.has(channel)) return undefined;
  const key = browser === 'chromium' ? 'chrome' : browser;
  const pins = PINNED_BROWSERS.browsers as unknown as Record<string, Record<string, string | undefined> | undefined>;
  return pins[key]?.[channel];
}
