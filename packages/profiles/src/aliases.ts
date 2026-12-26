/**
 * Version alias resolution (plans/03 section 1.2 `browser.version`, section 3 step 6 "normalise").
 *
 * A channel alias (`stable`, `beta`, `esr`) becomes the version research/pins.json pins for that browser and channel,
 * read through `@devicelab/surface` `pinnedVersion()` (generated from pins.json; Chromium follows Chrome's pins). The
 * channel stays visible in `browser.channel`, which step 5 derived from the alias before this step replaced it, and
 * the provenance chain of `browser.version` starts with a step into the pins:
 *
 *   browser.version <- research/pins.json (browsers.edge.stable) <- devicelab defaults (browser.version)
 *
 * The step's source (`pins`) carries a provenance-map entry per resolved pin with the alias it came from. Explicit
 * versions (`159.0.4402.72`, `159`) are left as they are. An alias stays an alias, with a warning, when the pins name
 * no version for the channel (`stable-1`, `dev`, `canary`, Safari, Samsung Internet) or the pinned version is not
 * an exact version the profile schema accepts (Firefox beta `163.0b6`, ESR `153.9.0esr`); full and lite mode then
 * resolve the alias themselves as before, and the `browser.alias-resolved` rule reports it.
 */
import { type ProvenanceSource, type ResolvedProfile, VERSION_ALIASES } from '@devicelab/schema';
import { PINNED_BROWSERS, pinnedVersion } from '@devicelab/surface';
import type { ProvenanceRecorder } from './merge.js';
import { getAt, isPlainObject } from './paths.js';
import { PINS_FILE, PINS_SOURCE, pinsSource } from './sources.js';

/** The exact-version form of the schema's `BrowserVersion` (aliases aside). */
const EXACT_VERSION = /^\d+(\.\d+){0,3}$/;
const ALIASES: ReadonlySet<string> = new Set(VERSION_ALIASES);

/** True for a channel alias (`stable`, `stable-1`, `beta`, `dev`, `canary`, `esr`). */
export function isVersionAlias(version: unknown): version is string {
  return typeof version === 'string' && ALIASES.has(version);
}

/** The key research/pins.json files a browser's pins under (Chromium uses Chrome's). */
export function pinsKey(browser: string): string {
  return browser === 'chromium' ? 'chrome' : browser;
}

/** What resolving a profile's version alias did. */
export interface AliasResolution {
  /** The alias the profile named. */
  alias: string;
  /** The pinned version it became; absent when it stays an alias. */
  version?: string;
  /** Path inside research/pins.json (`browsers.edge.stable`). */
  pin?: string;
  /** Why the alias stays, when it does. */
  warning?: string;
}

/**
 * The pinned version behind `alias` for `browser`, or the reason there is none. Pure: does not touch a profile.
 *
 * ```ts
 * resolveAlias('edge', 'stable');   // { alias: 'stable', version: '159.0.4402.72', pin: 'browsers.edge.stable' }
 * resolveAlias('chrome', 'dev');    // { alias: 'dev', warning: 'research/pins.json pins no chrome dev version; ...' }
 * ```
 */
export function resolveAlias(browser: string, alias: string): AliasResolution {
  const pinned = pinnedVersion(browser, alias);
  const pin = `browsers.${pinsKey(browser)}.${alias}`;
  if (pinned === undefined) {
    return {
      alias,
      warning: `${PINS_FILE} pins no ${browser} ${alias} version; browser.version stays the alias "${alias}"`,
    };
  }
  if (!EXACT_VERSION.test(pinned)) {
    return {
      alias,
      pin,
      warning: `${PINS_FILE} pins ${browser} ${alias} as ${pinned}, which is not an exact version a profile can hold; browser.version stays the alias "${alias}"`,
    };
  }
  return { alias, version: pinned, pin };
}

/**
 * Replaces a channel alias in `value.browser.version` with its pinned version, recording provenance and the pins
 * source in `sources`. Returns what it did (undefined when there is no alias), so the caller can surface warnings.
 */
export function resolveVersionAlias(
  value: Record<string, unknown>,
  rec: ProvenanceRecorder,
  sources: Record<string, ProvenanceSource>,
): AliasResolution | undefined {
  const browser = value.browser;
  if (!isPlainObject(browser)) return undefined;
  const version = getAt(value, ['browser', 'version']);
  const name = browser.name;
  if (!isVersionAlias(version) || typeof name !== 'string') return undefined;
  const r = resolveAlias(name, version);
  if (r.version === undefined || r.pin === undefined) return r;
  browser.version = r.version;
  const existing = sources[PINS_SOURCE];
  sources[PINS_SOURCE] = pinsSource(PINNED_BROWSERS.checked, {
    ...existing?.provenance,
    [r.pin]: {
      record: `${PINS_FILE}#${r.pin}`,
      note: `channel alias "${r.alias}" resolved to ${r.version}`,
    },
  });
  rec.record(
    ['browser', 'version'],
    { layer: 'derived', source: PINS_SOURCE, segs: r.pin.split('.'), op: 'derive', from: ['browser.version'] },
    true,
  );
  return r;
}

/**
 * The `browser.version` the profile asked for: the channel alias when the resolver replaced one with its pin (read from
 * the provenance step into the pins, `browsers.edge.stable` -> `stable`), else the version itself.
 *
 * ```ts
 * resolved.value.browser.version;     // '159.0.4402.72' for an Edge profile that named no version
 * requestedBrowserVersion(resolved);  // 'stable'
 * ```
 */
export function requestedBrowserVersion(resolved: Pick<ResolvedProfile, 'value' | 'provenance'>): string {
  const step = resolved.provenance?.['browser.version']?.[0];
  if (step?.source === PINS_SOURCE) {
    const alias = step.path.slice(step.path.lastIndexOf('.') + 1);
    if (isVersionAlias(alias)) return alias;
  }
  return resolved.value.browser.version;
}
