// browser identity: UA-CH brands, UA reduction, channel, engine component versions and OS distribution
// (plans/03 §1.2, §1.3 and §6).

import { defineRule, type RuleContext } from '../engine.js';
import type { RulesBrand, RulesProfile } from '../types.js';
import { chromiumMajor } from '../util.js';

const UA_CH = 'research/browsers/ua-ch.json';
const CHROME_NOTES = 'research/browsers/chrome.md';

/** The GREASE brand a Chromium milestone reports (research/browsers/ua-ch.json brand-list algorithm). */
export function greaseBrand(
  major: number,
  constants: { readonly greaseyChars: readonly string[]; readonly greasedVersions: readonly string[] },
): RulesBrand {
  const chars = constants.greaseyChars;
  const c1 = chars[major % chars.length] ?? '';
  const c2 = chars[(major + 1) % chars.length] ?? '';
  return {
    brand: `Not${c1}A${c2}Brand`,
    version: constants.greasedVersions[major % constants.greasedVersions.length] ?? '',
  };
}

const GREASE_SHAPE = /^Not.A.Brand$/;

export const chBrandsMatch = defineRule({
  id: 'identity.ch-brands-match',
  category: 'browser',
  severity: 'error',
  title:
    "UA-CH brand versions match the browser's Chromium milestone, and the GREASE brand is the one that milestone generates",
  cites: [UA_CH, `${CHROME_NOTES}#user-agent-and-client-hints`, 'https://wicg.github.io/ua-client-hints/#interface'],
  appliesTo: (p) =>
    chromiumMajor(p) !== undefined &&
    (p.browser.userAgent?.clientHints?.brands !== undefined ||
      p.browser.userAgent?.clientHints?.fullVersionList !== undefined),
  check(p, report, ctx) {
    const major = chromiumMajor(p) as number;
    const grease = greaseBrand(major, ctx.data.platform.uaCh);
    const ch = p.browser.userAgent?.clientHints;
    const lists: [string, readonly RulesBrand[] | undefined, boolean][] = [
      ['browser.userAgent.clientHints.brands', ch?.brands, false],
      ['browser.userAgent.clientHints.fullVersionList', ch?.fullVersionList, true],
    ];
    for (const [path, list, full] of lists) {
      if (list === undefined) continue;
      if (!list.some((b) => GREASE_SHAPE.test(b.brand))) {
        report.fail(path, `the list has no GREASE brand; Chromium ${major} reports "${grease.brand}"`);
      }
      list.forEach((b, i) => {
        if (GREASE_SHAPE.test(b.brand)) {
          const version = full ? `${grease.version}.0.0.0` : grease.version;
          if (b.brand !== grease.brand || b.version !== version) {
            report.fail(
              `${path}.${i}`,
              `Chromium ${major} reports the GREASE brand "${grease.brand}" v="${version}", not "${b.brand}" v="${b.version}"`,
            );
          }
          return;
        }
        const ok = full ? b.version.startsWith(`${major}.`) : b.version === String(major);
        if (!ok) {
          report.fail(
            `${path}.${i}`,
            `"${b.brand}" has version "${b.version}", but the browser is on Chromium ${major} (${full ? `${major}.x.y.z` : `"${major}"`})`,
          );
        }
      });
    }
  },
});

/** Frozen platform tokens of the reduced Chromium UA string (chrome.md "User agent and client hints"). */
export const FROZEN_PLATFORM_TOKENS: Readonly<Partial<Record<string, string>>> = {
  windows: 'Windows NT 10.0; Win64; x64',
  macos: 'Macintosh; Intel Mac OS X 10_15_7',
};

/** Browsers whose UA string research shows reduced: Chrome and Chromium (chrome.md), Edge (edge.md). */
const REDUCED_UA_BROWSERS: ReadonlySet<string> = new Set(['chrome', 'chromium', 'edge']);

export const uaMatchesReduction = defineRule({
  id: 'identity.ua-matches-reduction',
  category: 'browser',
  severity: 'error',
  title:
    'A Chromium UA string follows UA reduction: the frozen platform token and `Chrome/<major>.0.0.0` (Edge also `Edg/<major>.0.0.0`)',
  cites: [`${CHROME_NOTES}#user-agent-and-client-hints`, 'research/browsers/edge.md#user-agent-and-client-hints'],
  appliesTo: (p) =>
    REDUCED_UA_BROWSERS.has(p.browser.name) &&
    p.browser.userAgent?.string !== undefined &&
    chromiumMajor(p) !== undefined,
  check(p, report) {
    const ua = p.browser.userAgent?.string as string;
    const major = chromiumMajor(p) as number;
    const path = 'browser.userAgent.string';
    const reduced = `${major}.0.0.0`;
    const chrome = /\bChrome\/([\d.]+)/.exec(ua)?.[1];
    if (chrome !== reduced) {
      report.fail(
        path,
        `the UA string carries Chrome/${chrome ?? '(none)'}; reduced Chromium ${major} sends Chrome/${reduced}`,
      );
    }
    if (p.browser.name === 'edge') {
      const edg = /\bEdg\/([\d.]+)/.exec(ua)?.[1];
      if (edg !== reduced)
        report.fail(path, `the UA string carries Edg/${edg ?? '(none)'}; Edge ${major} sends Edg/${reduced}`);
    }
    const token = FROZEN_PLATFORM_TOKENS[p.os.name];
    const platform = /^Mozilla\/5\.0 \(([^)]*)\)/.exec(ua)?.[1];
    if (token !== undefined && platform !== token) {
      report.fail(
        path,
        `the platform token is "${platform ?? '(none)'}"; reduced Chromium on ${p.os.name} sends the frozen "${token}"`,
      );
    }
  },
});

/** The channel a version alias names (schema `VersionAlias`). */
const ALIAS_CHANNEL: Readonly<Record<string, string>> = {
  stable: 'stable',
  'stable-1': 'stable',
  beta: 'beta',
  dev: 'dev',
  canary: 'canary',
  esr: 'esr',
};

function pinnedChannel(p: RulesProfile, releases: Readonly<Record<string, Readonly<Record<string, string>>>>) {
  const pins = releases[p.browser.name] ?? {};
  return Object.entries(pins).find(([, v]) => v === p.browser.version)?.[0];
}

export const channelMatchesVersion = defineRule({
  id: 'browser.channel-matches-version',
  category: 'browser',
  severity: 'error',
  title: 'The channel is the one the version names: its alias, or the channel research pins that exact version on',
  cites: ['research/pins.json', 'research/release-watch.json'],
  appliesTo: (p) => p.browser.channel !== undefined,
  check(p, report, ctx) {
    const expected = ALIAS_CHANNEL[p.browser.version] ?? pinnedChannel(p, ctx.data.platform.releases);
    if (expected === undefined || expected === p.browser.channel) return;
    const basis = ALIAS_CHANNEL[p.browser.version] !== undefined ? 'the version alias' : 'research/pins.json';
    report.fail(
      ['browser.channel', 'browser.version'],
      `${p.browser.name} ${p.browser.version} is on the ${expected} channel (${basis}), not ${p.browser.channel}`,
      { fix: { 'browser.channel': expected } },
    );
  },
});

/**
 * plans/03 §1.2: the resolver resolves channel aliases to the research pins at resolve time (`@devicelab/profiles`
 * aliases.ts), so a resolved profile holds an exact version or a major. An alias remains only where research/pins.json
 * pins no version for that browser and channel (`stable-1`, `dev`, `canary`) or pins one a profile cannot hold
 * (Firefox `163.0b6`, `153.9.0esr`); full and lite mode then resolve it themselves. A warning, since such a profile
 * still launches, but every rule keyed on the version (milestone, compatibility data, ICU) skips it.
 */
const EXACT_VERSION = /^\d+(\.\d+){0,3}$/;

export const aliasResolved = defineRule({
  id: 'browser.alias-resolved',
  category: 'browser',
  severity: 'warning',
  title: 'No channel alias remains in `browser.version` after resolution: it is the version research pins',
  cites: ['research/pins.json'],
  appliesTo: (p) => ALIAS_CHANNEL[p.browser.version] !== undefined,
  check(p, report, ctx) {
    const alias = p.browser.version;
    const key = p.browser.name === 'chromium' ? 'chrome' : p.browser.name;
    const pinned = ctx.data.platform.releases[key]?.[alias];
    const why =
      pinned === undefined
        ? `research/pins.json pins no ${p.browser.name} ${alias} version`
        : !EXACT_VERSION.test(pinned)
          ? `research/pins.json pins ${p.browser.name} ${alias} as ${pinned}, which is not an exact version a profile holds`
          : `research/pins.json pins ${p.browser.name} ${alias} as ${pinned}, but the resolver's pinned data (@devicelab/surface) covers only Chrome, Chromium, Edge, Brave and Firefox`;
    report.fail(
      'browser.version',
      `browser.version is still the channel alias "${alias}": ${why}. The session resolves it at launch, and rules keyed on the version skip the profile; give an exact version to pin it`,
    );
  },
});

function icuRelease(p: RulesProfile, ctx: RuleContext) {
  const v = p.browser.version;
  return ctx.data.platform.icu.find((r) =>
    r.browsers.some((b) => {
      const [name, ver] = [b.slice(0, b.indexOf('-')), b.slice(b.indexOf('-') + 1)];
      if (b.indexOf('-') < 0 || name !== p.browser.name) return false;
      return v === ver || v.startsWith(`${ver}.`);
    }),
  );
}

const ENGINE_KEYS = ['icu', 'cldr', 'tzdata'] as const;

export const engineVersionsConsistent = defineRule({
  id: 'browser.engine-versions-consistent',
  category: 'browser',
  severity: 'error',
  title: '`browser.engine` ICU, CLDR and tzdata versions are the ones that browser release ships',
  cites: ['research/os/icu-versions.json', 'research/components/icu.json'],
  appliesTo: (p, ctx) =>
    ENGINE_KEYS.some((k) => p.browser.engine?.[k] !== undefined) && icuRelease(p, ctx) !== undefined,
  check(p, report, ctx) {
    const r = icuRelease(p, ctx);
    if (!r) return;
    for (const k of ENGINE_KEYS) {
      const given = p.browser.engine?.[k];
      const shipped = r[k];
      if (given === undefined || shipped === null || given === shipped) continue;
      report.fail(
        `browser.engine.${k}`,
        `${p.browser.name} ${p.browser.version} ships ${k} ${shipped} (${r.browsers.join(', ')}), not ${given}`,
        { fix: { [`browser.engine.${k}`]: shipped } },
      );
    }
  },
});

export const distributionLinuxOnly = defineRule({
  id: 'os.distribution-linux-only',
  category: 'browser',
  severity: 'error',
  title: '`os.distribution` (Ubuntu, Fedora, Debian) is given only for Linux',
  cites: ['research/pins.json#assumedM1ProfileSet', 'https://wicg.github.io/ua-client-hints/#user-agent-model'],
  appliesTo: (p) => p.os.distribution !== undefined,
  check(p, report) {
    if (p.os.name !== 'linux') {
      report.fail(
        ['os.distribution', 'os.name'],
        `"${p.os.distribution}" is a Linux distribution, but the OS is ${p.os.name}`,
        { fix: { 'os.distribution': null } },
      );
    }
  },
});

export const identityRules = [
  chBrandsMatch,
  uaMatchesReduction,
  channelMatchesVersion,
  aliasResolved,
  engineVersionsConsistent,
  distributionLinuxOnly,
];
