/**
 * `launch(profile, options)` (plans/09 "The API", plans/02 "`launch()` and the session").
 *
 *   1. resolve the configuration layers (config.ts);
 *   2. pick the engine: `full`, or `auto` (today always full: no profile meets the lite parity bar, because the lite
 *      engine is not part of this release); `lite` throws `EB_ENGINE_UNAVAILABLE`;
 *   3. resolve the profile with @devicelab/profiles (schema and rules; rule errors throw `EB_RULE_VIOLATION`);
 *   4. plan the launch with @devicelab/full (`planLaunch`, GPU section from @devicelab/graphics) and performance shaping
 *      with @devicelab/perf (perf.ts: resource container, GPU clock commands, predicted GPU metrics; planned only,
 *      no command is ever executed by launch());
 *   5. `dryRun: true` stops here and returns an environment whose `report()` is the planned report;
 *      otherwise find the pinned browser (cache, then a matching local install; never downloads) and start it through
 *      @devicelab/full's session lifecycle (`startSession`), whose report carries the read-back results.
 */

import path from 'node:path';
import {
  BrowserCache,
  type BrowserLauncher,
  cachePlatform,
  detectInstalledBrowsers,
  type FullSession,
  type HostGpu,
  type HostInfo,
  hostPlatform,
  type InstalledBrowser,
  type LaunchPlan,
  type PlanOptions,
  type PolicyWriter,
  planLaunch,
  type SessionOptions,
  startSession,
} from '@devicelab/full';
import type { Repository, Resolution } from '@devicelab/profiles';
import type { ProfileLayer } from '@devicelab/schema';
import {
  type ClockMode,
  type DeviceLabConfig,
  type EngineChoice,
  type FullEngineConfig,
  type ResolvedConfig,
  resolveConfig,
} from './config.js';
import { devicelabError } from './errors.js';
import { type PerfHostOptions, type PerformancePlan, perfReportEntries, planPerformance } from './perf.js';
import { type ProfileInput, profileRepository, resolveProfileInput } from './profile-ref.js';
import { buildReportDocument, type EngineSelection, Report, reportBasis } from './report.js';

/** Services @devicelab/full's session uses, injectable for tests and embedders. */
export interface FullEngineHooks {
  /** Spawns the browser; default @devicelab/full's `nodeLauncher`. Tests pass a fake process. */
  launcher?: BrowserLauncher;
  connect?: SessionOptions['connect'];
  policyWriter?: PolicyWriter;
  /** Read values back after applying (default true). */
  probe?: boolean;
  keepSessionRoot?: boolean;
  /** Local browser detection; default @devicelab/full's `detectInstalledBrowsers` for this OS (reads files only). */
  detect?: () => Promise<InstalledBrowser[]>;
}

export interface LaunchOptions {
  /** `'auto'` (default), `'full'`, or `'lite'` (not available in this release: throws `EB_ENGINE_UNAVAILABLE`). */
  engine?: EngineChoice;
  /** Per-session changes to profile fields, validated by the schema and the rules engine. */
  overrides?: ProfileLayer;
  /** Plan only: resolve, check and plan, without finding or starting a browser. */
  dryRun?: boolean;
  /** Headed or headless browser window (full). Default from the configuration (true). */
  headless?: boolean;
  /** A local browser executable to use (full); its source is reported as `local-install`. */
  executablePath?: string;
  /** Default timeout in ms (session start and CDP commands). */
  timeout?: number;
  /** Only `'real'` is available in this release. */
  clock?: ClockMode;
  /**
   * The host the session runs on, for planning: this machine by default (without a GPU, so the GPU plan uses the
   * identity tier). `gpu` takes a `HostGpu` or `vendor:device[:driver]` (`0x10de:0x2c05:32.0.16.2147`).
   * `memoryGB` (default `os.totalmem()`) and `admin` (whether the agent that would run the GPU clock commands is
   * elevated; default unknown) feed the performance plan only.
   */
  host?: Partial<Omit<HostInfo, 'gpu'>> & { gpu?: HostGpu | string } & PerfHostOptions;
  /** Cancels the launch, and closes the session if it already started. */
  signal?: AbortSignal;
  /** The configuration file layer: a path, an object, or `false` for none (default: `devicelab.config.*` in cwd). */
  config?: string | DeviceLabConfig | false;
  /** Base directory for relative paths and the configuration file search; default `process.cwd()`. */
  cwd?: string;
  /** Environment variables to read `DEVICELAB_*` from; default `process.env`. */
  env?: Record<string, string | undefined>;
  /** A profile repository to use instead of opening `profilesDir`. */
  repository?: Repository;
  /** Full engine settings for this launch (same keys as the configuration's `full`). */
  full?: FullEngineConfig;
  /** Injected services for @devicelab/full's session (tests use a fake browser process). */
  hooks?: FullEngineHooks;
  /** @internal Command-line flags layer, set by @devicelab/cli. */
  cliConfig?: DeviceLabConfig;
  // plans/09 options whose packages are not part of this release; setting them throws EB_COMPONENT_MISSING.
  netlab?: boolean | Record<string, unknown>;
  snapshot?: string;
  record?: boolean | { path: string };
  grid?: boolean | Record<string, unknown>;
  seed?: number;
  realm?: string;
  gpu?: string;
  transport?: string;
  devices?: Record<string, unknown>;
  tracing?: 'off' | 'on' | 'retain-on-failure';
  har?: boolean | { path: string };
}

/** The launch plan with the performance-shaping plan (@devicelab/perf) attached. */
export type DeviceLabLaunchPlan = LaunchPlan & { performance: PerformancePlan };

/** A page opened in the session: CDP target and session ids (the Playwright-style `Page` is a later package). */
export interface PageHandle {
  targetId: string;
  sessionId: string;
}

export interface Environment extends AsyncDisposable {
  /** Session id; null in a dry run. */
  readonly id: string | null;
  readonly engine: 'full';
  readonly dryRun: boolean;
  /** The resolved profile, with provenance and rule findings. */
  readonly profile: Resolution;
  /**
   * The launch plan (switches, policies, preferences, CDP commands, per-field entries) with `performance`: the
   * resource-shaping plan and GPU clock commands (planned, never executed) and predicted GPU metrics.
   */
  readonly plan: DeviceLabLaunchPlan;
  readonly config: ResolvedConfig;
  /** @devicelab/full's session (CDP connection, probe results), when a browser was started. */
  readonly session: FullSession | undefined;
  /** Opens a page with the profile applied before it runs. Throws in a dry run. */
  newPage(url?: string): Promise<PageHandle>;
  /** The applied report. */
  report(): Report;
  /** Closes the browser and removes the session root; returns the final report. Idempotent. */
  close(): Promise<Report>;
}

// ---------------------------------------------------------------------------------------------------------------

const NOT_AVAILABLE: Record<string, string> = {
  netlab: '@devicelab/netlab (network lab)',
  snapshot: '@devicelab/snapshots (environment snapshots)',
  record: '@devicelab/snapshots (record and replay)',
  grid: '@devicelab/grid (remote hosts and devices)',
  seed: '@devicelab/instrumentation (deterministic randomness)',
  realm: '@devicelab/lite (realm hosts)',
  gpu: '@devicelab/lite (GPU backends)',
  transport: '@devicelab/lite (network transports)',
  devices: '@devicelab/devices (simulated devices)',
  tracing: '@devicelab/instrumentation (tracing)',
  har: '@devicelab/instrumentation (HAR capture)',
};

function rejectUnavailableOptions(options: LaunchOptions): void {
  const raw = options as Record<string, unknown>;
  for (const [key, pkg] of Object.entries(NOT_AVAILABLE)) {
    const v = raw[key];
    if (v === undefined || v === false || (key === 'tracing' && v === 'off')) continue;
    throw devicelabError(
      'EB_COMPONENT_MISSING',
      `launch option "${key}" needs ${pkg}, which is not part of this release`,
      {
        details: { option: key },
        fix: `remove the "${key}" option`,
      },
    );
  }
  if (raw.automation !== undefined) {
    throw devicelabError(
      'EB_COMPONENT_MISSING',
      'launch option "automation" (per-session automation overrides) is not supported in this release',
      { details: { option: 'automation' }, fix: 'remove the "automation" option' },
    );
  }
}

const hexId = (s: string) => {
  const v = s.trim().toLowerCase();
  return v.startsWith('0x') ? v : `0x${v}`;
};

/** Parses `vendor:device[:driver]` (`0x10de:0x2c05:32.0.16.2147`, `10de:2c05`) into a host GPU. */
export function parseHostGpu(spec: string): HostGpu {
  const [vendor, device, ...rest] = spec.split(':');
  const driver = rest.join(':');
  if (!vendor || !device || !/^(0x)?[0-9a-f]{1,4}$/i.test(vendor) || !/^(0x)?[0-9a-f]{1,4}$/i.test(device)) {
    throw devicelabError('EB_CONFIG_INVALID', `host GPU "${spec}" is not vendor:device[:driver]`, {
      fix: 'write it as 0x10de:0x2c05 or 0x10de:0x2c05:32.0.16.2147',
    });
  }
  return { vendorId: hexId(vendor), deviceId: hexId(device), ...(driver ? { driverVersion: driver } : {}) };
}

function planningHost(host: LaunchOptions['host']): HostInfo {
  const detected = hostPlatform();
  const out: HostInfo = { os: host?.os ?? detected.os, arch: host?.arch ?? detected.arch };
  if (host?.osVersion !== undefined) out.osVersion = host.osVersion;
  if (host?.logicalCpus !== undefined) out.logicalCpus = host.logicalCpus;
  if (host?.gpu !== undefined) out.gpu = typeof host.gpu === 'string' ? parseHostGpu(host.gpu) : host.gpu;
  return out;
}

function optionsLayer(options: LaunchOptions): DeviceLabConfig {
  const full: FullEngineConfig = { ...(options.full ?? {}) };
  if (options.headless !== undefined) full.headless = options.headless;
  if (options.executablePath !== undefined) full.executablePath = options.executablePath;
  return {
    ...(options.engine === undefined ? {} : { engine: options.engine }),
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(Object.keys(full).length === 0 ? {} : { full }),
  };
}

/** Chooses the engine from the resolved configuration (plans/09 `engine`). */
export function selectEngine(config: ResolvedConfig): EngineSelection {
  const requested = config.values.engine;
  const selectedBy = config.sources.engine ?? 'default';
  if (requested === 'lite') {
    throw devicelabError(
      'EB_ENGINE_UNAVAILABLE',
      `the lite engine is not available in this release (engine "lite" set by ${selectedBy}); only the full engine is`,
      {
        details: { requested, selectedBy },
        fix: "use engine: 'full' or 'auto' (DEVICELAB_ENGINE=full, --engine full)",
      },
    );
  }
  return {
    kind: 'full',
    requested,
    selectedBy,
    reason:
      requested === 'auto'
        ? 'auto: no profile meets the lite parity bar (the lite engine is not part of this release), so full mode'
        : `full requested (${selectedBy})`,
  };
}

function checkClock(config: ResolvedConfig): void {
  if (config.values.clock !== 'real') {
    throw devicelabError(
      'EB_COMPONENT_MISSING',
      `clock "${config.values.clock}" needs @devicelab/instrumentation, which is not part of this release`,
      { fix: "use clock: 'real'" },
    );
  }
}

function aborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw devicelabError('EB_BROWSER_LAUNCH', 'launch was aborted', { cause: signal.reason });
  }
}

interface FoundBrowser {
  executablePath: string;
  source: 'configured' | 'cache' | 'local-install';
}

/** Finds the pinned browser: configured path, then the cache, then a local install of the same version. */
async function findBrowser(plan: LaunchPlan, config: ResolvedConfig, hooks: FullEngineHooks): Promise<FoundBrowser> {
  const configured = config.values.full.executablePath;
  if (configured !== undefined) return { executablePath: configured, source: 'configured' };
  const { name, version } = plan.browser;
  const cache = new BrowserCache({ root: config.values.full.browsersPath });
  const hit = await cache.lookup({ browser: name, version, platform: cachePlatform(hostPlatform()) });
  if (hit) return { executablePath: hit.executablePath, source: 'cache' };
  const detect = hooks.detect ?? (() => detectInstalledBrowsers({ os: hostPlatform().os, browsers: [name] }));
  const local = (await detect()).filter((b) => b.name === name);
  const match = local.find((b) => b.engineVersion === version || b.version === version);
  if (match) return { executablePath: match.executablePath, source: 'local-install' };
  const others = local.map((b) => `${b.name} ${b.version ?? '?'} (${b.channel}) at ${b.executablePath}`);
  throw devicelabError(
    'EB_COMPONENT_MISSING',
    `${name} ${version} is not available: not in the browser cache (${cache.root}) and no local install of that version`,
    {
      details: { browser: name, version, cacheRoot: cache.root, localInstalls: others },
      fix: `install ${name}@${version} into the browser cache, or pass executablePath (--executable-path) to use a local install${others.length ? ` such as ${local[0]?.executablePath}` : ''}`,
    },
  );
}

/**
 * Resolves a profile and plans its launch; with `dryRun` returns without starting a browser, otherwise starts the
 * session through @devicelab/full.
 *
 * ```ts
 * const env = await launch('example-win11-edge-rtx5070ti-1440p', { dryRun: true });
 * env.plan.args;                       // the browser command line
 * env.report().summary();              // { exact: 12, close: 0, reported: 2, approximate: 50, ... }
 * ```
 */
export async function launch(profile: ProfileInput | undefined, options: LaunchOptions = {}): Promise<Environment> {
  aborted(options.signal);
  rejectUnavailableOptions(options);
  const cwd = options.cwd ?? process.cwd();
  const config = await resolveConfig({
    cwd,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.cliConfig === undefined ? {} : { cli: options.cliConfig }),
    options: optionsLayer(options),
  });
  const engine = selectEngine(config);
  checkClock(config);

  const input = profile ?? config.values.defaultProfile;
  if (input === undefined) {
    throw devicelabError('EB_PROFILE_INVALID', 'no profile given and no defaultProfile configured', {
      reason: 'PROFILE_NOT_FOUND',
      details: { argument: true },
      fix: 'pass a profile id, set defaultProfile in devicelab.config.ts, or set DEVICELAB_PROFILE',
    });
  }
  const repository = options.repository ?? (await profileRepository(config.values.profilesDir));
  const resolution = await resolveProfileInput(input, {
    repository,
    cwd,
    ...(options.overrides === undefined ? {} : { overrides: options.overrides }),
  });
  aborted(options.signal);

  const host = planningHost(options.host);
  const planOptions: PlanOptions = {
    host,
    headless: config.values.full.headless,
    transport: config.values.full.cdpTransport,
  };
  let plan = planLaunch(resolution.resolved, planOptions);
  const hostExtra: PerfHostOptions = {
    ...(options.host?.memoryGB === undefined ? {} : { memoryGB: options.host.memoryGB }),
    ...(options.host?.admin === undefined ? {} : { admin: options.host.admin }),
  };
  const performance = await planPerformance({
    resolution,
    host,
    hostExtra,
    roots: [path.dirname(path.resolve(cwd, config.values.profilesDir)), cwd],
  });

  if (options.dryRun) return dryRunEnvironment(resolution, { ...plan, performance }, engine, config);

  const hooks = options.hooks ?? {};
  const found = await findBrowser(plan, config, hooks);
  if (found.source !== 'cache')
    plan = planLaunch(resolution.resolved, { ...planOptions, executablePath: found.executablePath });
  aborted(options.signal);
  const session = await startSession(plan, {
    executablePath: found.executablePath,
    timeoutMs: config.values.timeout,
    ...(config.values.full.sessionsDir === undefined ? {} : { sessionsDir: config.values.full.sessionsDir }),
    ...(hooks.launcher === undefined ? {} : { launcher: hooks.launcher }),
    ...(hooks.connect === undefined ? {} : { connect: hooks.connect }),
    ...(hooks.policyWriter === undefined ? {} : { policyWriter: hooks.policyWriter }),
    ...(hooks.probe === undefined ? {} : { probe: hooks.probe }),
    ...(hooks.keepSessionRoot === undefined ? {} : { keepSessionRoot: hooks.keepSessionRoot }),
    basisOf: (field) => reportBasis(resolution, field).basis,
  });
  return sessionEnvironment(resolution, { ...plan, performance }, engine, config, session, found, options.signal);
}

function dryRunEnvironment(
  profile: Resolution,
  plan: DeviceLabLaunchPlan,
  engine: EngineSelection,
  config: ResolvedConfig,
): Environment {
  const performance = { plan: plan.performance, entries: perfReportEntries(plan.performance, profile, 'planned') };
  const report = new Report(buildReportDocument({ resolution: profile, plan, engine, config, performance }));
  return {
    id: null,
    engine: 'full',
    dryRun: true,
    profile,
    plan,
    config,
    session: undefined,
    newPage: async () => {
      throw devicelabError('EB_BROWSER_LAUNCH', 'a dry-run environment has no browser', {
        fix: 'launch without dryRun to start the browser',
      });
    },
    report: () => report,
    close: async () => report,
    [Symbol.asyncDispose]: async () => undefined,
  };
}

function sessionEnvironment(
  profile: Resolution,
  plan: DeviceLabLaunchPlan,
  engine: EngineSelection,
  config: ResolvedConfig,
  session: FullSession,
  found: FoundBrowser,
  signal: AbortSignal | undefined,
): Environment {
  const warnings =
    found.source === 'local-install' || found.source === 'configured'
      ? [`browser: ${found.source} executable ${found.executablePath} (not a verified cache build)`]
      : [];
  const performance = { plan: plan.performance, entries: perfReportEntries(plan.performance, profile, 'session') };
  const build = () =>
    new Report(
      buildReportDocument({
        resolution: profile,
        plan,
        engine,
        config,
        session: session.report(),
        executablePath: found.executablePath,
        warnings,
        performance,
      }),
    );
  let closing: Promise<Report> | undefined;
  const close = () => {
    closing ??= session.close().then(build);
    return closing;
  };
  signal?.addEventListener('abort', () => void close().catch(() => undefined), { once: true });
  return {
    id: session.id,
    engine: 'full',
    dryRun: false,
    profile,
    plan,
    config,
    session,
    newPage: (url) => session.newPage(url),
    report: build,
    close,
    [Symbol.asyncDispose]: async () => {
      await close();
    },
  };
}
