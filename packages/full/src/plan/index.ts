/**
 * `planLaunch(profile)`: the complete launch plan for a profile, the equivalent of
 * `devicelab launch <profile> --dry-run` (plans/04 §4 usage). Pure: no filesystem, network or process access.
 *
 * The profile is a schema `ResolvedProfile` (from @devicelab/profiles, parts inlined) or the planner's `FullProfile`
 * view of one; the GPU section is planned by @devicelab/graphics.
 */
import { emptyStatusCounts, type ResolvedProfile } from '@devicelab/schema';
import { hostPlatform } from '../acquisition/platform.js';
import { PINNED } from '../data/index.js';
import { DeviceLabError } from '../errors.js';
import { fullProfileFromResolved, isResolvedProfile } from '../profile.js';
import type {
  BrowserBuild,
  ChromiumBrowserName,
  FullProfile,
  GraphicsPlanner,
  HostInfo,
  LaunchPlan,
  SwitchSpec,
} from '../types.js';
import { PlanBuilder } from './builder.js';
import { planChromiumFields } from './chromium.js';
import { planFirefoxLaunch } from './firefox.js';
import { defaultGraphics, planGpu } from './gpu.js';
import { policyDelivery } from './policy-delivery.js';
import { resolveBrowser } from './resolve-browser.js';
import { planUserAgent } from './user-agent.js';

export interface PlanOptions {
  /** Host the session runs on. Defaults to this machine's OS and architecture (no GPU, so the identity tier). */
  host?: HostInfo;
  /** GPU planner; defaults to @devicelab/graphics' `planGpuMechanisms`. */
  graphics?: GraphicsPlanner;
  /** A local executable to use instead of a cached build. */
  executablePath?: string;
  /** `--user-data-dir`; defaults to a placeholder the session replaces with its root. */
  userDataDir?: string;
  /** CDP transport: `pipe` (`--remote-debugging-pipe`, default) or `websocket` (`--remote-debugging-port=0`). */
  transport?: 'pipe' | 'websocket';
  headless?: boolean;
  /**
   * Adds `--enable-automation` (default true): the browser's standard automation mode, which keeps its own
   * automation indicators (infobar, `navigator.webdriver`) as the browser sets them.
   */
  enableAutomationSwitch?: boolean;
  /**
   * The browser binary that actually runs, when it is not the profile's resolved build (for example a local install
   * given by `executablePath` at another version). When it is another browser or major, the profile's user agent and
   * client hints are generated and sent with `Emulation.setUserAgentOverride`; another build of the same major keeps
   * the browser's own values (an override would replace the real platformVersion with a placeholder) and the entry is
   * `approximate` / `version-mismatch`.
   */
  hostBrowser?: {
    name: ChromiumBrowserName;
    version: string;
    /** The Chromium major of the running build, when its version does not carry it (Brave: `159.1.101.68` -> 159). */
    chromiumMajor?: number;
  };
  /**
   * The build of the executable (default `stock`). `devicelab-chromium` (docs/adr/0015) plans the GPU in the `native`
   * tier: the build reads the profile GPU from `--envbuild-gpu-profile` (@devicelab/graphics
   * `CHROMIUM_GPU_PROFILE_SWITCH`). The build is Chromium-branded, so unless `hostBrowser` says otherwise it runs as
   * `chromium` at the profile's version, and a profile of another Chromium browser gets a generated user agent.
   */
  build?: BrowserBuild;
  /**
   * How the profile's cameras, microphones and speakers are presented (default `virtual`: OS-level virtual devices from
   * @devicelab/vdev). `fake` opts in to Chromium's fake capture devices, reported `simulated` (ADR 0010).
   */
  mediaDevices?: 'virtual' | 'fake';
}

export const USER_DATA_DIR_PLACEHOLDER = '<session-root>/user-data';

function renderArgs(switches: SwitchSpec[]): string[] {
  return switches.map((s) => (s.value === undefined ? `--${s.name}` : `--${s.name}=${s.value}`));
}

export function planLaunch(input: FullProfile | ResolvedProfile, options: PlanOptions = {}): LaunchPlan {
  const profile = isResolvedProfile(input) ? fullProfileFromResolved(input) : input;
  if (!profile?.id || !profile.browser?.name || !profile.os?.name) {
    throw new DeviceLabError('EB_PROFILE_INVALID', 'profile needs id, browser.name and os.name');
  }
  const host: HostInfo = options.host ?? hostPlatform();
  const warnings: string[] = [];
  const browser = resolveBrowser(profile.browser, {
    warnings,
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
  });
  const build = options.build ?? 'stock';
  if (build === 'devicelab-chromium') {
    if (browser.family !== 'chromium') {
      throw new DeviceLabError(
        'EB_PROFILE_INVALID',
        `the devicelab Chromium build cannot run a ${browser.name} profile; use a Chromium-family profile`,
      );
    }
    browser.build = build;
  }
  if (browser.family === 'gecko') {
    return planFirefoxLaunch(profile, browser, {
      host,
      graphics: options.graphics ?? defaultGraphics,
      warnings,
      ...(options.userDataDir ? { profileDir: options.userDataDir } : {}),
      ...(options.headless ? { headless: true } : {}),
    });
  }

  const b = new PlanBuilder({ browser: browser.name, os: profile.os.name, major: browser.chromiumMajor });
  b.warnings.push(...warnings);

  // Session switches: profile directory, protocol transport, first-run suppression.
  b.addSwitch({ name: 'user-data-dir', value: options.userDataDir ?? USER_DATA_DIR_PLACEHOLDER, fields: ['session'] });
  const transport = options.transport ?? 'pipe';
  if (transport === 'pipe') b.addSwitch({ name: 'remote-debugging-pipe', fields: ['automation.protocol'] });
  else b.addSwitch({ name: 'remote-debugging-port', value: '0', fields: ['automation.protocol'] });
  if (options.enableAutomationSwitch ?? true)
    b.addSwitch({ name: 'enable-automation', fields: ['automation.protocol'] });
  b.addSwitch({ name: 'no-first-run', fields: ['session'] });
  b.addSwitch({ name: 'no-default-browser-check', fields: ['session'] });
  if (options.headless) b.addSwitch({ name: 'headless', fields: ['session'] });

  b.entry({
    field: 'browser.name',
    requested: profile.browser.name,
    mechanism: 'acquisition',
    via: `acquisition:${browser.source}`,
    expected: 'exact',
  });
  b.entry({
    field: 'browser.version',
    requested: profile.browser.version,
    applied: browser.version,
    mechanism: 'acquisition',
    via: `acquisition:${browser.source}`,
    expected: /^\d+$/.test(browser.version) ? 'approximate' : 'exact',
    ...(/^\d+$/.test(browser.version)
      ? { reason: { code: 'unknown-input' as const, detail: 'major only; resolved to an exact build at acquisition' } }
      : {}),
    note: 'exact once the cache manager verifies the build digest and Browser.getVersion reads it back',
  });
  b.entry({
    field: 'automation.protocol',
    requested: 'cdp',
    mechanism: 'switch',
    via: transport === 'pipe' ? 'switch:--remote-debugging-pipe' : 'switch:--remote-debugging-port',
    expected: 'exact',
  });

  if (options.hostBrowser?.name === browser.name && options.hostBrowser.version !== browser.version) {
    browser.runningVersion = options.hostBrowser.version;
  }
  const hostBrowser =
    options.hostBrowser ??
    (build === 'devicelab-chromium' ? { name: 'chromium' as const, version: browser.version } : undefined);
  planUserAgent(b, profile, host, {
    browser,
    ...(options.headless ? { headless: true } : {}),
    ...(hostBrowser ? { hostBrowser } : {}),
  });
  planChromiumFields(b, profile, host, options.mediaDevices ? { mediaDevices: options.mediaDevices } : {});

  // GPU: from the graphics planner.
  const gpu = planGpu(b, profile, host, browser, options.graphics ?? defaultGraphics);

  const summary = emptyStatusCounts();
  for (const e of b.entries) summary[e.expected]++;

  return {
    schemaVersion: '1',
    kind: 'devicelab-launch-plan',
    profileId: profile.id,
    browser,
    host,
    dataRevision: {
      chromium: PINNED.chromiumRevision,
      devtoolsProtocol: PINNED.devtoolsProtocol,
      checked: PINNED.checked,
    },
    gpu,
    switches: b.switches,
    args: renderArgs(b.switches),
    policies: b.policies,
    policyDelivery: policyDelivery(browser, profile.os.name, b.policies),
    preferences: b.preferences,
    localState: b.localState,
    cdp: b.cdp,
    scriptOverlay: b.scriptOverlay,
    entries: b.entries,
    summary,
    warnings: b.warnings,
    ...(b.keyboard ? { keyboard: b.keyboard } : {}),
    ...(Object.keys(b.deviceApis).length > 0 ? { deviceApis: b.deviceApis } : {}),
  };
}

/** The dry-run output: the plan as formatted JSON. */
export function renderPlanJson(plan: LaunchPlan): string {
  return `${JSON.stringify(plan, null, 2)}\n`;
}
