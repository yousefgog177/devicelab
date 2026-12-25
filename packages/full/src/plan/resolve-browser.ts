/**
 * Offline version resolution for planning: channel aliases resolve to the research pins (research/pins.json).
 * Live resolution against the vendors' endpoints is the acquisition layer's job (acquisition/cft.ts, vendors.ts).
 */
import { CHROMIUM_DATA_MAJOR, PINNED } from '../data/index.js';
import { DeviceLabError } from '../errors.js';
import type { BrowserResolution, Channel, FullProfile } from '../types.js';
import { majorOf } from '../version.js';

const CHANNELS: Channel[] = ['stable', 'beta', 'dev', 'canary', 'esr', 'nightly'];

export function resolveBrowser(
  browser: FullProfile['browser'],
  opts: { executablePath?: string; warnings: string[] },
): BrowserResolution {
  const requested = browser.version;
  const alias = CHANNELS.includes(requested as Channel) ? (requested as Channel) : undefined;
  const channel: Channel = browser.channel ?? alias ?? 'stable';
  let version = requested;
  const pin = (v: string | undefined, what: string) => {
    if (!v) throw new DeviceLabError('EB_PROFILE_INVALID', `no pinned ${what} version in research/pins.json`);
    return v;
  };

  let source: BrowserResolution['source'];
  let chromiumMajor: number;
  switch (browser.name) {
    case 'chrome':
    case 'chromium': {
      const p = PINNED.browsers.chrome;
      if (alias)
        version = pin(alias === 'stable' ? p.stable : alias === 'beta' ? p.beta : undefined, `chrome ${alias}`);
      source = 'chrome-for-testing';
      chromiumMajor = majorOf(version);
      if (browser.name === 'chromium') {
        opts.warnings.push('chromium snapshot builds are resolved like Chrome for Testing in this version');
      }
      break;
    }
    case 'edge': {
      const p = PINNED.browsers.edge;
      if (alias) version = pin(alias === 'stable' ? p.stable : alias === 'beta' ? p.beta : undefined, `edge ${alias}`);
      source = 'edge-update-api';
      chromiumMajor = majorOf(version);
      break;
    }
    case 'brave': {
      const p = PINNED.browsers.brave;
      if (alias) version = pin(alias === 'stable' ? p.stable : undefined, `brave ${alias}`);
      source = 'brave-github-releases';
      // Brave 1.x carries no Chromium major in its version; the research pin maps the pinned release only.
      chromiumMajor = PINNED.braveChromiumMajor;
      if (version !== p.stable) {
        opts.warnings.push(
          `Brave ${version}: Chromium major unknown offline, assumed ${PINNED.braveChromiumMajor} (pinned Brave ${p.stable})`,
        );
      }
      break;
    }
    case 'firefox': {
      const p = PINNED.browsers.firefox;
      if (alias) {
        version = pin(
          alias === 'stable' ? p.stable : alias === 'beta' ? p.beta : alias === 'esr' ? p.esr : undefined,
          `firefox ${alias}`,
        );
      }
      source = 'mozilla-archive';
      chromiumMajor = 0;
      break;
    }
  }
  if (opts.executablePath) source = 'local-install';
  if (/^\d+$/.test(version)) {
    opts.warnings.push(`browser.version "${version}" is a major only; acquisition resolves the exact build online`);
  }
  const family = browser.name === 'firefox' ? 'gecko' : 'chromium';
  const matches =
    family === 'chromium' ? chromiumMajor === CHROMIUM_DATA_MAJOR : version === PINNED.browsers.firefox.stable;
  if (!matches) {
    opts.warnings.push(
      family === 'chromium'
        ? `mechanism data is for Chromium ${CHROMIUM_DATA_MAJOR} (${PINNED.chromiumRevision}); ${browser.name} ${version} (Chromium ${chromiumMajor}) is unverified`
        : `mechanism data is for Firefox ${PINNED.browsers.firefox.stable}; ${version} is unverified`,
    );
  }
  const out: BrowserResolution = {
    name: browser.name,
    family,
    requestedVersion: requested,
    version,
    channel,
    chromiumMajor,
    source,
    mechanismDataMatchesVersion: matches,
  };
  if (opts.executablePath) out.executablePath = opts.executablePath;
  return out;
}
