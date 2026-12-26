/**
 * `browser.userAgent` in the launch plan (plans/04 §4.1).
 *
 * - The profile gives `browser.userAgent`: it is applied as given with `Emulation.setUserAgentOverride`.
 * - The browser that runs and the host OS match the profile: nothing is sent; the browser's own values are the
 *   profile's.
 * - Otherwise (another OS, CPU architecture, browser or version on the host): the generator (src/ua) produces the
 *   values the profile's browser reports on the profile's OS, and the override carries them with `userAgentMetadata`.
 *   The entry is `exact` when every value is sourced, `reported` when some are modelled, and `approximate` when some
 *   have no research value (the override then sends a stated placeholder; the entry lists it).
 *
 * In headless mode the generated UA keeps the `HeadlessChrome` product token the browser itself reports in that mode.
 */
import type { BrowserResolution, ChromiumBrowserName, FullProfile, HostInfo, PlanEntry } from '../types.js';
import { generateUserAgent } from '../ua/generate.js';
import { toUserAgentOverride } from '../ua/override.js';
import { majorOf } from '../version.js';
import type { PlanBuilder } from './builder.js';
import { navigatorPlatform } from './chromium.js';
import { chromiumOsVersion } from './gpu.js';

export interface UserAgentPlanContext {
  browser: BrowserResolution;
  headless?: boolean;
  /** The browser binary that actually runs, when it is not the profile's resolved build (a local install). */
  hostBrowser?: {
    name: ChromiumBrowserName;
    version: string;
    /** The Chromium major of the running build, when its version does not carry it (Brave: `159.1.101.68` -> 159). */
    chromiumMajor?: number;
  };
}

const PLAN_REF = 'plans/04-full-engine.md#41-protocol-commands-per-profile-field';

function versionsMatch(running: string, profile: string): boolean {
  if (/^\d+$/.test(profile) || /^\d+$/.test(running)) return majorOf(running) === majorOf(profile);
  return running === profile;
}

/** Why the browser's own UA would not be the profile's; empty when it is. */
export function userAgentDifferences(
  profile: FullProfile,
  host: HostInfo,
  ctx: UserAgentPlanContext,
): {
  reasons: string[];
  windowsBuild?: { host: string; profile: string };
  /** Same browser and major, another build: only the full-version client hints differ (`fullVersionList`). */
  fullVersion?: { running: string; profile: string };
} {
  const reasons: string[] = [];
  if (host.os !== profile.os.name) reasons.push(`host OS ${host.os} differs from ${profile.os.name}`);
  const arch = profile.os.arch ?? host.arch;
  if (arch !== host.arch) reasons.push(`host architecture ${host.arch} differs from ${arch}`);
  const running = ctx.hostBrowser ?? { name: ctx.browser.name, version: ctx.browser.version };
  let fullVersion: { running: string; profile: string } | undefined;
  if (running.name === 'brave' && ctx.browser.name === 'brave') {
    // Brave's UA string is reduced and every UA-CH brand carries `<major>` or `<major>.0.0.0` (brave-diff.json
    // brave-user-agent-brand): another Brave build on the same Chromium major sends the same values.
    const runningMajor = ctx.hostBrowser?.chromiumMajor ?? ctx.browser.chromiumMajor;
    if (runningMajor !== ctx.browser.chromiumMajor) {
      reasons.push(
        `the running Brave ${running.version} is built on Chromium ${runningMajor}, the profile's Brave ${ctx.browser.version} on ${ctx.browser.chromiumMajor}`,
      );
    }
  } else if (running.name !== ctx.browser.name || majorOf(running.version) !== majorOf(ctx.browser.version)) {
    reasons.push(
      `the running browser ${running.name} ${running.version} differs from ${ctx.browser.name} ${ctx.browser.version}`,
    );
  } else if (!versionsMatch(running.version, ctx.browser.version)) {
    // The reduced UA string and the brands carry the major only, so they are the profile's already.
    fullVersion = { running: running.version, profile: ctx.browser.version };
  }
  const extra = fullVersion ? { fullVersion } : {};
  const profileOsVersion = chromiumOsVersion(profile.os);
  if (
    reasons.length === 0 &&
    profile.os.name === 'windows' &&
    profileOsVersion !== undefined &&
    host.osVersion !== undefined &&
    profileOsVersion !== host.osVersion
  ) {
    return { reasons, windowsBuild: { host: host.osVersion, profile: profileOsVersion }, ...extra };
  }
  return { reasons, ...extra };
}

function uniq(list: string[]): string[] {
  return [...new Set(list)];
}

export function planUserAgent(b: PlanBuilder, profile: FullProfile, host: HostInfo, ctx: UserAgentPlanContext): void {
  const d = b.data('browser.userAgent');
  const given = profile.browser.userAgent;
  if (given) {
    const params: Record<string, unknown> = { userAgent: given.string, platform: navigatorPlatform(profile.os) };
    if (given.clientHints) params.userAgentMetadata = given.clientHints;
    b.addCdp({
      method: 'Emulation.setUserAgentOverride',
      params,
      target: 'page',
      fields: ['browser.userAgent'],
      phase: 'launch',
    });
    b.entry({
      field: 'browser.userAgent',
      requested: given,
      mechanism: 'cdp',
      via: 'cdp:Emulation.setUserAgentOverride',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: [...d.sources, PLAN_REF],
      note: 'profile-given value, applied as given; research names the devicelab Chromium build for this field; stock browsers use the CDP override, applied to every auto-attached target (realm reach needs-probe)',
    });
    return;
  }

  const headlessNote =
    (ctx.headless ? '; headless: the browser reports the HeadlessChrome product token, as it does in that mode' : '') +
    (ctx.browser.name === 'brave'
      ? '; Brave sends the Chromium UA string with no Brave token and the brand "Brave" in UA-CH (every brand version <major> or <major>.0.0.0, model ""); on sites listed in the component-delivered brave-checks.txt it reports "Google Chrome" instead (research/browsers/brave.md "User agent and client hints")'
      : '');
  const diff = userAgentDifferences(profile, host, ctx);
  const platformVersionKnown = profile.os.uaPlatformVersion !== undefined;

  if (diff.reasons.length === 0 && (!diff.windowsBuild || !platformVersionKnown)) {
    if (diff.fullVersion) {
      // Same browser and major on the profile's OS: an override would also replace the host's real platformVersion
      // with a placeholder when research has no value, so the browser's own values stay and the entry says why.
      const build = diff.windowsBuild
        ? `; platformVersion is the host build's (${diff.windowsBuild.host}, profile ${diff.windowsBuild.profile})`
        : '';
      b.entry({
        field: 'browser.userAgent',
        requested: 'generated',
        mechanism: 'browser-default',
        via: 'browser-default',
        expected: 'approximate',
        reason: {
          code: 'version-mismatch',
          detail: `UA string and brands are the profile's (major ${majorOf(diff.fullVersion.profile)}); the full-version client hints (fullVersionList) report the running build ${diff.fullVersion.running}, profile ${diff.fullVersion.profile}${build}; no override is sent`,
        },
        note: `run the profile's exact build to match the full version${headlessNote}`,
      });
      return;
    }
    if (diff.windowsBuild) {
      // Same OS, browser and architecture: the UA string and brands equal the host's. Only platformVersion may
      // differ, and research has no value for the profile build, so an override would replace the host's real
      // value with a placeholder.
      b.entry({
        field: 'browser.userAgent',
        requested: 'generated',
        mechanism: 'browser-default',
        via: 'browser-default',
        expected: 'approximate',
        reason: {
          code: 'unknown-input',
          detail: `UA string and brands are the profile's; platformVersion is the host build's (${diff.windowsBuild.host}, profile ${diff.windowsBuild.profile}): research records no value for the profile build (needs-probe), so no override is sent`,
        },
        dataStatus: 'needs-probe',
        sources: ['research/specs/value-rules.curated.json#records.UADataValues.platformVersion'],
        note: `navigator.userAgentData.getHighEntropyValues(['platformVersion']) on a reference host of build ${diff.windowsBuild.profile} supplies the value (os.uaPlatformVersion)${headlessNote}`,
      });
      return;
    }
    b.entry({
      field: 'browser.userAgent',
      requested: 'generated',
      mechanism: 'browser-default',
      via: 'browser-default',
      expected: 'exact',
      note: `the profile's browser runs on a host of the profile's OS and architecture and reports its own user agent; no override is sent${headlessNote}`,
    });
    return;
  }

  const gen = generateUserAgent({
    browser: {
      name: ctx.browser.name as ChromiumBrowserName,
      version: ctx.browser.version,
      chromiumMajor: ctx.browser.chromiumMajor,
    },
    os: {
      name: profile.os.name,
      version: profile.os.version,
      ...(profile.os.build === undefined ? {} : { build: profile.os.build }),
      ...(platformVersionKnown && profile.os.uaPlatformVersion !== undefined
        ? { platformVersion: profile.os.uaPlatformVersion, platformVersionSource: 'profile os.uaPlatformVersion' }
        : {}),
    },
    arch: profile.os.arch ?? host.arch,
    ...(ctx.headless ? { headless: true } : {}),
  });
  const override = toUserAgentOverride(gen);
  const why = diff.reasons.length ? diff.reasons.join('; ') : `Windows build differs (host ${diff.windowsBuild?.host})`;
  if (!override) {
    b.entry({
      field: 'browser.userAgent',
      requested: 'generated',
      mechanism: 'none',
      via: 'none',
      expected: 'unsupported',
      delegatedTo: '@devicelab/grid',
      reason: {
        code: 'no-mechanism',
        detail: `${why}; ${gen.userAgent.reason ?? 'no generated user agent'}: the session needs a ${profile.os.name} host, or the profile must carry browser.userAgent`,
      },
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
    return;
  }

  b.addCdp({
    method: 'Emulation.setUserAgentOverride',
    params: {
      userAgent: override.userAgent,
      platform: navigatorPlatform({ ...profile.os, arch: profile.os.arch ?? host.arch }),
      userAgentMetadata: override.userAgentMetadata,
    },
    target: 'page',
    fields: ['browser.userAgent'],
    phase: 'launch',
  });

  let status: PlanEntry['expected'] = 'exact';
  let reason: string | undefined;
  if (gen.missing.length || override.placeholders.length) {
    status = 'approximate';
    const missing = gen.missing.map((m) => `${m.path} (${m.status})`).join(', ');
    const sent = override.placeholders
      .map((p) => `${p.path} ${p.sent === 'omitted' ? 'omitted' : `sent as ${JSON.stringify(p.sent)}`}`)
      .join(', ');
    reason = `no research value for ${missing}; the override ${sent || 'leaves them out'}`;
    if (gen.modelled.length) reason += `; modelled: ${gen.modelled.join(', ')}`;
  } else if (gen.modelled.length) {
    status = 'reported';
    reason = `modelled values (unconfirmed until probed): ${gen.modelled.join(', ')}`;
  }
  const notes = [`generated (src/ua); override needed: ${why}`];
  if (gen.userAgent.reason) notes.push(gen.userAgent.reason);
  if (ctx.browser.name === 'brave') {
    notes.push(
      'Brave replaces "Brave" with "Google Chrome" for sites on brave-checks.txt (research/browsers/brave.md)',
    );
  }
  notes.push('applied to every auto-attached target (realm reach needs-probe)');
  const allSources = [gen.userAgent, ...Object.values(gen.lowEntropy), ...Object.values(gen.highEntropy)].flatMap(
    (v) => v.sources,
  );

  b.entry({
    field: 'browser.userAgent',
    // The generated value in the profile's `browser.userAgent` shape, so read-back compares it like a given one.
    requested: { string: override.userAgent, clientHints: override.userAgentMetadata },
    mechanism: 'cdp',
    via: 'cdp:Emulation.setUserAgentOverride',
    expected: status,
    ...(reason && status === 'approximate' ? { reason: { code: 'unknown-input' as const, detail: reason } } : {}),
    dataStatus: gen.missing.length ? 'needs-probe' : d.dataStatus,
    sources: uniq([...d.sources, PLAN_REF, ...allSources]),
    note: [...(reason && status !== 'approximate' ? [reason] : []), ...notes].join('; '),
  });
}
