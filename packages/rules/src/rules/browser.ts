// browser and settings: browser identity and Brave Shields rules (plans/03 §1.2 and §6).

import { defineRule } from '../engine.js';
import type { BrowserName, RulesBrand, RulesProfile } from '../types.js';
import { engineFamily, isChromiumFamily } from '../util.js';

/**
 * The product brand each Chromium browser reports in UA-CH (research/browsers/ua-ch.json brand-list records:
 * ua-ch-chrome-stable, ua-ch-edge-stable, ua-ch-brave-stable). Unbranded Chromium and browsers research has no
 * brand-list record for are not checked.
 */
export const PRODUCT_BRANDS: Readonly<Partial<Record<BrowserName, string>>> = {
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
  brave: 'Brave',
};

/** Shields levels and fingerprinting levels Brave 1.101 offers (research/browsers/brave.md "Shields defaults"). */
export const BRAVE_SHIELDS_LEVELS: readonly string[] = ['up', 'down'];
export const BRAVE_FINGERPRINTING_LEVELS: readonly string[] = ['off', 'standard', 'strict'];

const BRAVE_NOTES = 'research/browsers/brave.md';
const BRAVE_DIFF = 'research/browsers/brave-diff.json';
const FIREFOX_NOTES = 'research/browsers/firefox.md';
const BCD_RANGES = 'research/browsers/bcd-ranges.json';

export const brandInClientHints = defineRule({
  id: 'browser.brand-in-client-hints',
  category: 'browser',
  severity: 'error',
  title: "A profile-given UA-CH brand list carries the browser's own product brand",
  cites: ['https://wicg.github.io/ua-client-hints/#interface', 'research/browsers/ua-ch.json', BRAVE_NOTES],
  appliesTo: (p) =>
    PRODUCT_BRANDS[p.browser.name] !== undefined &&
    (p.browser.userAgent?.clientHints?.brands !== undefined ||
      p.browser.userAgent?.clientHints?.fullVersionList !== undefined),
  check(p, report) {
    const brand = PRODUCT_BRANDS[p.browser.name] as string;
    const ch = p.browser.userAgent?.clientHints;
    const lists: [string, readonly RulesBrand[] | undefined][] = [
      ['browser.userAgent.clientHints.brands', ch?.brands],
      ['browser.userAgent.clientHints.fullVersionList', ch?.fullVersionList],
    ];
    for (const [path, list] of lists) {
      if (list === undefined || list.some((b) => b.brand === brand)) continue;
      const extra =
        p.browser.name === 'brave'
          ? ' (Brave hard-codes "Brave"; it reports "Google Chrome" only on sites listed in brave-checks.txt, which is per-site behaviour, not the profile value)'
          : '';
      report.fail(path, `${p.browser.name} reports the brand "${brand}" in UA-CH, and this list has none${extra}`);
    }
  },
});

export const braveChromiumMilestone = defineRule({
  id: 'browser.brave-chromium-milestone',
  category: 'browser',
  severity: 'warning',
  title: 'A Brave profile names the Chromium version it is built on (`browser.engine.chromium`)',
  cites: [BRAVE_DIFF, 'research/browsers/ua-ch.json'],
  appliesTo: (p) => p.browser.name === 'brave',
  check(p, report) {
    if (p.browser.engine?.chromium !== undefined) return;
    report.fail(
      'browser.engine.chromium',
      `Brave ${p.browser.version} is not a Chromium milestone, so rules that depend on the milestone (deviceMemory values, policies, TLS knobs) are skipped; set browser.engine.chromium (Brave 1.101.67 is built on Chromium 159)`,
    );
  },
});

export const shieldsBraveOnly = defineRule({
  id: 'settings.shields-brave-only',
  category: 'settings',
  severity: 'error',
  title: 'Shields settings appear only in Brave profiles',
  cites: [BRAVE_NOTES],
  appliesTo: (p) => p.browser.settings?.shields !== undefined,
  check(p, report) {
    if (p.browser.name !== 'brave') {
      report.fail('browser.settings.shields', `Shields exist only in Brave; ${p.browser.name} has no such setting`);
    }
  },
});

export const shieldsLevelKnown = defineRule({
  id: 'settings.shields-level-known',
  category: 'settings',
  severity: 'error',
  title: 'Shields levels are ones the Brave version offers',
  cites: [`${BRAVE_DIFF}`, BRAVE_NOTES],
  appliesTo: (p) => p.browser.name === 'brave' && p.browser.settings?.shields !== undefined,
  check(p, report) {
    const s = p.browser.settings?.shields;
    if (s?.level !== undefined && !BRAVE_SHIELDS_LEVELS.includes(s.level)) {
      report.fail(
        'browser.settings.shields.level',
        `Brave Shields are "up" or "down", not "${s.level}" (BRAVE_SHIELDS content setting)`,
        { fix: { 'browser.settings.shields.level': 'up' } },
      );
    }
    if (s?.fingerprinting !== undefined && !BRAVE_FINGERPRINTING_LEVELS.includes(s.fingerprinting)) {
      report.fail(
        'browser.settings.shields.fingerprinting',
        `Brave's fingerprinting protection is off, standard or strict (ALLOW, DEFAULT, BLOCK), not "${s.fingerprinting}"`,
        { fix: { 'browser.settings.shields.fingerprinting': 'standard' } },
      );
    }
  },
});

/** Brave 1.101 hides strict mode: a stored BLOCK behaves as standard while kBraveShowStrictFingerprintingMode is off. */
function strictHidden(p: RulesProfile): boolean {
  return p.browser.name === 'brave' && /^1\.101\./.test(p.browser.version);
}

export const shieldsStrictHidden = defineRule({
  id: 'settings.shields-strict-hidden',
  category: 'settings',
  severity: 'warning',
  title: 'Strict fingerprinting protection takes effect in the Brave version',
  cites: [`${BRAVE_DIFF}`, BRAVE_NOTES],
  appliesTo: (p) => p.browser.settings?.shields?.fingerprinting === 'strict' && strictHidden(p),
  check(p, report) {
    report.fail(
      'browser.settings.shields.fingerprinting',
      `Brave ${p.browser.version} counts a stored strict (BLOCK) setting as strict only while kBraveShowStrictFingerprintingMode is enabled, which it is not by default (brave-farbling-strict-mode-hidden): the browser behaves as standard`,
      { fix: { 'browser.settings.shields.fingerprinting': 'standard' } },
    );
  },
});

export const familyMatchesName = defineRule({
  id: 'browser.family-matches-name',
  category: 'browser',
  severity: 'error',
  title: "The engine family a browser part declares (`browser.family`) is the browser's own",
  cites: [`${BCD_RANGES}#currentStable`, FIREFOX_NOTES, BRAVE_NOTES],
  appliesTo: (p) => p.browser.family !== undefined,
  check(p, report) {
    const engine = engineFamily(p.browser.name);
    if (p.browser.family === engine) return;
    report.fail(
      ['browser.family', 'browser.name'],
      `${p.browser.name} is a ${engine} browser, not ${p.browser.family}`,
      { fix: { 'browser.family': engine } },
    );
  },
});

/**
 * Browsers that expose no User-Agent Client Hints: @mdn/browser-compat-data 8.1.14 (research/browsers/bcd-ranges.json)
 * gives `api.Navigator.userAgentData` and `http.headers.Accept-CH.Sec-CH-UA` as "no" for Firefox 162 and Safari 27.3,
 * and research/browsers/ua-ch.json has brand-list records for Chromium browsers only. Every non-Chromium browser.
 */
export const noClientHints = defineRule({
  id: 'browser.no-client-hints',
  category: 'browser',
  severity: 'error',
  title: 'A browser without User-Agent Client Hints (Firefox, Safari) has no `browser.userAgent.clientHints`',
  cites: [
    `${BCD_RANGES}#api.Navigator.userAgentData`,
    `${BCD_RANGES}#http.headers.Accept-CH.Sec-CH-UA`,
    `${FIREFOX_NOTES}#user-agent`,
    'research/browsers/ua-ch.json',
  ],
  appliesTo: (p) => !isChromiumFamily(p) && p.browser.userAgent?.clientHints !== undefined,
  check(p, report) {
    const ch = (p.browser.userAgent?.clientHints ?? {}) as Readonly<Record<string, unknown>>;
    const keys = Object.keys(ch)
      .filter((k) => ch[k] !== undefined)
      .sort();
    if (keys.length === 0) return;
    report.fail(
      keys.map((k) => `browser.userAgent.clientHints.${k}`),
      `${p.browser.name} has no navigator.userAgentData and sends no Sec-CH-UA headers (BCD: "no"), so a profile cannot give it client hints (${keys.join(', ')})`,
    );
  },
});

/** `Firefox/<major>`: the compat token Firefox's UA string ends with (firefox.md "User agent", nsHttpHandler.cpp:464). */
const FIREFOX_TOKEN = /\bFirefox\/(\d+)/;
/** `Chrome/<major>`: the product token every Chromium UA string carries (packages/surface UA template). */
const CHROME_TOKEN = /\bChrome\/\d+/;

export const uaStringProduct = defineRule({
  id: 'browser.ua-string-product',
  category: 'browser',
  severity: 'error',
  title:
    "A profile-given UA string carries the product token of the browser's engine family (Firefox: `Firefox/<major>`; Chromium browsers: no `Firefox/` token)",
  cites: [`${FIREFOX_NOTES}#user-agent`, 'https://www.rfc-editor.org/rfc/rfc9110#field.user-agent'],
  appliesTo: (p) => p.browser.userAgent?.string !== undefined && engineFamily(p.browser.name) !== 'webkit',
  check(p, report) {
    const ua = p.browser.userAgent?.string as string;
    const path = 'browser.userAgent.string';
    if (p.browser.name !== 'firefox') {
      if (FIREFOX_TOKEN.test(ua)) {
        report.fail(path, `the UA string carries a Firefox/ token, but the browser is ${p.browser.name}`);
      }
      return;
    }
    const m = FIREFOX_TOKEN.exec(ua);
    if (!m) {
      report.fail(path, 'a Firefox UA string ends with the compat token Firefox/<version>, and this one has none');
      return;
    }
    if (CHROME_TOKEN.test(ua)) {
      report.fail(path, 'the UA string carries a Chrome/ token, which Firefox never sends');
    }
    const major = /^(\d+)(?:\.|$)/.exec(p.browser.version)?.[1];
    if (major !== undefined && m[1] !== major) {
      report.fail(
        [path, 'browser.version'],
        `the UA string says Firefox/${m[1]}, but the profile is Firefox ${p.browser.version}`,
      );
    }
  },
});

export const browserRules = [
  brandInClientHints,
  braveChromiumMilestone,
  familyMatchesName,
  noClientHints,
  uaStringProduct,
  shieldsBraveOnly,
  shieldsLevelKnown,
  shieldsStrictHidden,
];
