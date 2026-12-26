/**
 * `launch(profile, options)` (plans/09 "The API", plans/02 "`launch()` and the session").
 *
 *   1. resolve the configuration layers (config.ts);
 *   2. pick the engine (`selectEngine`): `full`; `auto` (today always full: no profile meets the lite parity bar); or
 *      `lite`, from any layer (launch option, `DEVICELAB_ENGINE`, `--engine`, the configuration file);
 *   3. resolve the profile with @devicelab/profiles (schema and rules; rule errors throw `EB_RULE_VIOLATION`);
 *   4. full: plan the launch with @devicelab/full (`planLaunch`, GPU section from @devicelab/graphics) and performance
 *      shaping with @devicelab/perf (perf.ts: resource container, GPU clock commands, predicted GPU metrics; planned
 *      only by default: the opt-in `perf: { apply: true }` applies the Windows job object to the browser, nothing else
 *      is executed);
 *   5. full: `dryRun: true` stops here and returns an environment whose `report()` is the planned report;
 *      otherwise find the pinned browser (cache, then a matching local install; never downloads) and start it through
 *      @devicelab/full's session lifecycle (`startSession`), whose report carries the read-back results.
 *
 * Lite (`engine: 'lite'`, lite.ts): steps 1-3 are the same; then @devicelab/lite (phase L1 on jsdom) derives the
 * platform values and opens its in-process session. The environment has the same members (`id`, `engine`, `dryRun`,
 * `profile`, `plan`, `config`, `session`, `newPage`, `report`, `close`) and the report the same document format.
 */

import path from 'node:path';
import {
  BrowserCache,
  type BrowserLauncher,
  type ChromiumBrowserName,
  cachePlatform,
  detectInstalledBrowsers,
  executableVersion,
  type FullContext,
  type FullSession,
  type HostGpu,
  type HostInfo,
  hostPlatform,
  type InstalledBrowser,
  type LaunchPlan,
  type NetworkCheckOptions,
  type NetworkCheckResult,
  type NetworkCheckTarget,
  type PlanOptions,
  type PolicyWriter,
  planLaunch,
  type SessionKeyboard,
  type SessionOptions,
  selectInstalledBrowser,
  splitBraveVersion,
  startSession,
} from '@devicelab/full';
import type { LiteClock, LitePage, LitePlatform, LiteSession } from '@devicelab/lite';
import type { WindowsJobOptions } from '@devicelab/perf';
import { type Repository, Resolution } from '@devicelab/profiles';
import type { ProfileLayer } from '@devicelab/schema';
import {
  applyCaptureEvidence,
  type CaptureDocument,
  type CaptureOptions,
  captureSessionGpu,
  compareSessionCapture,
  type SessionCaptureResult,
} from './capture.js';
import {
  type ClockMode,
  type DeviceLabConfig,
  type EngineChoice,
  type EvidenceConfig,
  type FullEngineConfig,
  type LiteEngineConfig,
  type ResolvedConfig,
  resolveConfig,
} from './config.js';
import { devicelabError } from './errors.js';
import { evidenceSettings, fullEvidenceKey, SessionEvidence } from './evidence.js';
import { checkLiteOptions, type LiteLaunchSettings, launchLite } from './lite.js';
import {
  type PerfApplied,
  type PerfHostOptions,
  type PerformancePlan,
  perfAppliedSummary,
  perfContainer,
  perfEvidence,
  perfReportEntries,
  planPerformance,
} from './perf.js';
import { type ProfileInput, profileHash, profileRepository, resolveProfileInput } from './profile-ref.js';
import { buildReportDocument, type EngineSelection, Report, reportBasis } from './report.js';
import { type RuntimeUpdateRecord, resolveRuntimeUpdate, runtimeUpdateRecord, serialised } from './runtime.js';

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
  /**
   * Reads a configured executable's version; default @devicelab/full's `executableVersion` for this OS (reads files
   * only, never starts the browser). Undefined when it cannot be read.
   */
  executableVersion?: (executablePath: string) => Promise<string | undefined>;
  /** Options for @devicelab/perf's Windows job executor when `perf.apply` is set (tests inject a fake helper). */
  windowsJob?: WindowsJobOptions;
}

/** Performance-shaping execution (opt-in). */
export interface PerfLaunchOptions {
  /**
   * Apply the resource plan's Windows job object (CPU affinity, job memory limit, hard CPU rate cap) to the browser's
   * main process right after it starts, read it back, and report per limit (default false: plan only). Children the
   * browser starts afterwards inherit the job. Only on a Windows host with a Windows plan; elsewhere the entries say
   * not applied. No elevation is needed for the user's own browser; the limits last until the browser tree exits.
   */
  apply?: boolean;
}

export interface LaunchOptions {
  /**
   * `'auto'` (default: full mode today), `'full'`, or `'lite'` (@devicelab/lite, phase L1 on jsdom: an in-process
   * browser environment; `launch()` then returns a `LiteEnvironment`). This option is the highest layer; without it
   * the engine comes from `DEVICELAB_ENGINE`, `--engine` or the configuration file (`selectEngine`).
   */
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
  /**
   * The session clock (default `'real'`). What each engine supports in this release:
   * - full: `'real'` only; `'virtual'` and `'throttled'` throw `EB_COMPONENT_MISSING` (they need
   *   @devicelab/instrumentation);
   * - lite: `'real'` and `'virtual'` (virtual time from the start: `env.clock.advance()`); `'throttled'` throws
   *   `EB_COMPONENT_MISSING`.
   * The type is the configuration key's (`clock`, `DEVICELAB_CLOCK`), which does not know the engine; the engine checks
   * the value when it is selected.
   */
  clock?: ClockMode;
  /**
   * The host the session runs on, for planning: this machine by default (without a GPU, so the GPU plan uses the
   * identity tier). `gpu` takes a `HostGpu` or `vendor:device[:driver]` (`0x10de:0x2c05:32.0.16.2147`).
   * `gpuCount` is the number of GPU adapters (unknown by default): only with more than one does a high-performance
   * profile get `--force-high-performance-gpu`.
   * `memoryGB` (default `os.totalmem()`) and `admin` (whether the agent that would run the GPU clock commands is
   * elevated; default unknown) feed the performance plan only.
   */
  host?: Partial<Omit<HostInfo, 'gpu'>> & { gpu?: HostGpu | string } & PerfHostOptions;
  /** Performance shaping: `{ apply: true }` executes the Windows job part of the plan (default: plan only). */
  perf?: PerfLaunchOptions;
  /**
   * The evidence store (default off; same keys as the configuration's `evidence`): `{ store: true | <dir>, reuse }`.
   * With a store, every session report persists the session's read-back and capture evidence and cites the stored
   * ids; with `reuse` (default true) entries the session could not verify reuse current stored evidence, and entries
   * whose only stored evidence is stale are `approximate` / `stale-evidence`. The report's `storedEvidence` lists
   * them (evidence.ts). Ignored in a dry run.
   */
  evidence?: EvidenceConfig;
  /** Cancels the launch, and closes the session if it already started. */
  signal?: AbortSignal;
  /**
   * What `env.newContext()` opens (plans/13 §5.3, full engine): `'context'` (default) a browser context in this
   * browser (own cookies, storage, cache and permissions; DNS cache, GPU process, shader cache and network service
   * shared); `'browser'` a browser of its own for every context (cold DNS, shader cache and network service, every
   * profile value applied as at launch). The report's `automation.contexts` records the level.
   */
  isolation?: 'context' | 'browser';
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
  /**
   * Lite engine settings for this launch: the configuration's `lite` keys (`realm`, `gpu`, `transport`; phase L1 has
   * realm `node-v8` and transport `node` only) and the session's page settings.
   */
  lite?: LiteEngineConfig & LiteLaunchSettings;
  /** Injected services for @devicelab/full's session (tests use a fake browser process). */
  hooks?: FullEngineHooks;
  /** @internal Command-line flags layer, set by @devicelab/cli. */
  cliConfig?: DeviceLabConfig;
  // plans/09 options whose packages are not part of this release; setting them throws EB_COMPONENT_MISSING (`realm`
  // and `transport` accept lite phase L1's `node-v8` and `node` with engine 'lite').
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

/**
 * Options typed for a full-engine launch: `engine` is `'full'`, `'auto'` or unset. `launch()` is typed `Environment`.
 *
 * With `engine: 'full'` that is always what runs: the launch option beats every other layer. With `'auto'` or no
 * engine, the type assumes that no lower layer selects lite: `DEVICELAB_ENGINE=lite`, `--engine lite` or
 * `engine: 'lite'` in the configuration file make the result a `LiteEnvironment` at run time. Code that runs under
 * such a configuration types its options as `LaunchOptions` (the `AnyEnvironment` overload) and narrows on
 * `env.engine`, or passes `engine: 'full'` to pin full mode.
 */
export type FullLaunchOptions = LaunchOptions & { engine?: 'full' | 'auto' | undefined };

/** Options of a lite-engine launch: `engine: 'lite'`. `launch()` returns a `LiteEnvironment`. */
export type LiteLaunchOptions = LaunchOptions & { engine: 'lite' };

/** The launch plan with the performance-shaping plan (@devicelab/perf) attached. */
export type DeviceLabLaunchPlan = LaunchPlan & { performance: PerformancePlan };

/**
 * A page opened in the session. Full engine: the CDP target and session ids (the Playwright-style `Page` is a later
 * package). Lite engine: `LitePageHandle`, the same ids plus the lite page itself.
 */
export interface PageHandle {
  targetId: string;
  sessionId: string;
}

/**
 * A page of a full-engine environment: the CDP ids and `keyboard`, which types into the page as a keyboard of the
 * profile's layout does (@devicelab/full `SessionKeyboard`: `Input.dispatchKeyEvent` with the layout's `key`, `code`
 * and `keyCode`, dead-key sequences for composed characters). Using `keyboard` throws `EB_COMPONENT_MISSING` when the
 * research data has no tables for the profile's `input.keyboardLayout`.
 */
export interface FullPageHandle extends PageHandle {
  readonly keyboard: SessionKeyboard;
}

/**
 * A page of a lite environment: `targetId` is the page's id in the session, `sessionId` the lite session's id, and
 * `page` the @devicelab/lite page (`goto`, `evaluate`, `window`, `document`, `console`, `close`).
 */
export interface LitePageHandle extends PageHandle {
  readonly engine: 'lite';
  readonly page: LitePage;
}

/** The environment of a full-engine launch (`engine: 'full'`, or `'auto'` today). */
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
  newPage(url?: string): Promise<FullPageHandle>;
  /**
   * GPU capture of the session (capture.ts): runs the capture kit (research/gpu-dataset/capture-kit) in a new page of
   * the session, served on loopback with the cross-origin isolation headers, returns the capture in the kit's format,
   * compares it with the profile through @devicelab/validate, and adds the comparison to the report: evidence records
   * (kind `probe`) for the entries the compared fields belong to, and a summary in `report().toJSON().captures`. An
   * entry becomes `exact` only when every profile field it covers matched. Throws in a dry run.
   */
  capture(options?: CaptureOptions): Promise<SessionCaptureResult>;
  /**
   * Network read-back (@devicelab/full `FullSession.verifyNetwork`): navigates new pages of the session to servers
   * whose TLS and ALPN configuration the caller knows (network lab servers on 127.0.0.1), compares the negotiated TLS
   * version and protocol, the remote address, `navigator.connection` and resource timing with what the profile's
   * `network` section predicts, and records the discriminating checks as `netlab` evidence: an entry becomes `exact`
   * only when every check for it matched. Throws in a dry run.
   */
  verifyNetwork(targets: readonly NetworkCheckTarget[], options?: NetworkCheckOptions): Promise<NetworkCheckResult>;
  /**
   * Opens an isolated session in this browser (plans/13 §5): a browser context with its own cookies, storage, cache
   * and permissions, and its own profile where the browser allows it per context. `profileOrOverrides` is a profile
   * (an id, a file path, or a resolved profile) or an overrides layer on the launch profile (merged over the launch
   * overrides); without it the context has the launch profile. Per-context values (device metrics, locale, time zone,
   * media features, touch, geolocation, permissions, user agent and client hints, network conditions, the GPU values
   * and keyboard scripts, a proxy server) are the context's; per-process values (switches, policies, preferences,
   * resource limits, the browser's defaults) stay the browser's, and the context's report marks every one its
   * profile changes `approximate` (`mechanism-limited`, naming the browser-wide value). A profile for another browser,
   * version, channel or build is refused (`EB_ENGINE_UNAVAILABLE`), as is any browser-wide difference with
   * `browserWide: 'refuse'`. With `isolation: 'browser'` at launch, each context is a browser of its own instead.
   * Throws in a dry run.
   */
  newContext(profileOrOverrides?: ContextProfile, options?: NewContextOptions): Promise<EnvironmentContext>;
  /**
   * Changes profile fields while pages are open (plans/09 "Runtime changes during a test"). `patch` is an overrides
   * layer of runtime fields only (@devicelab/profiles `RUNTIME_FIELDS`: media features, viewport and orientation,
   * zoom, screens, network conditions including offline, languages, time zone, permissions, cameras and microphones,
   * geolocation, sensors, battery, touch); any other field is refused with `EB_PROFILE_INVALID` (reason
   * `RUNTIME_FIELD`) naming it, and nothing changes. The profile is resolved again with the patch as its `runtime`
   * layer (`env.profile` is the new resolution); the plan's CDP commands for the changed fields go to the browser and
   * to every page, iframe and worker already open, and to those opened later; every open context (`newContext()`)
   * gets the patch on its own profile, and contexts opened later start with it. The changed entries are read back in
   * a fresh page; the report's entries show the new values, and `runtimeUpdates` keeps the history. Updates run one
   * after another. Throws in a dry run.
   */
  update(patch: ProfileLayer): Promise<RuntimeUpdateRecord>;
  /** The applied report. */
  report(): Report;
  /** Closes the browser (and every open context) and removes the session root; returns the final report. Idempotent. */
  close(): Promise<Report>;
}

/** A context's profile: a profile id or file path, a resolved profile, or an overrides layer on the launch profile. */
export type ContextProfile = string | Resolution | ProfileLayer;

export interface NewContextOptions {
  /** Overrides on the profile given as `profileOrOverrides` (an id, path or profile object). */
  overrides?: ProfileLayer;
  /** A profile object (not an overrides layer) for the context. */
  profile?: ProfileInput;
  /**
   * When the context's profile asks for per-process values other than the browser's: `'approximate'` (default)
   * opens the context and marks them; `'refuse'` throws `EB_ENGINE_UNAVAILABLE`. Ignored with `isolation: 'browser'`.
   */
  browserWide?: 'approximate' | 'refuse';
}

/**
 * An isolated session of a full-mode environment (`env.newContext()`): its own pages, cookies, storage and
 * permissions, its own profile where the browser allows it, and its own applied report and read-back.
 */
export interface EnvironmentContext extends AsyncDisposable {
  /** Context id (`<session id>-c<n>`; with `isolation: 'browser'`, the session id of its own browser). */
  readonly id: string;
  /** `'context'`: a browser context of the environment's browser; `'browser'`: a browser of its own. */
  readonly isolation: 'context' | 'browser';
  /** The CDP browser context id; undefined with `isolation: 'browser'`. */
  readonly browserContextId: string | undefined;
  readonly profile: Resolution;
  readonly plan: LaunchPlan;
  /** @devicelab/full's context (`isolation: 'context'`). */
  readonly context: FullContext | undefined;
  /** @devicelab/full's session of the context's own browser (`isolation: 'browser'`). */
  readonly session: FullSession | undefined;
  /** Opens a page in the context with its profile applied before the page runs. */
  newPage(url?: string): Promise<FullPageHandle>;
  /**
   * Changes runtime fields of this context only (see `Environment.update`): its targets get the new values, its
   * entries are read back in a fresh page of the context, its report keeps the history.
   */
  update(patch: ProfileLayer): Promise<RuntimeUpdateRecord>;
  /**
   * The context's applied report: its own entries, read-back evidence and init results; `context` names the browser's
   * launch profile, the browser-wide differences and the inherited browser-wide settings.
   */
  report(): Report;
  /** Disposes the context (its pages, cookies and storage go); returns its final report. Idempotent. */
  close(): Promise<Report>;
}

/** The full-engine environment (an alias of `Environment`, which keeps its name for existing callers). */
export type FullEnvironment = Environment;

/**
 * The environment of a lite-engine launch (`engine: 'lite'`): the same members as the full environment, with the
 * lite plan, session and pages. Operations lite phase L1 does not have throw `EB_COMPONENT_MISSING` at `launch()`
 * (see lite.ts); nothing is silently ignored.
 */
export interface LiteEnvironment extends AsyncDisposable {
  /** Lite session id (`lite_<uuid>`); null in a dry run. */
  readonly id: string | null;
  readonly engine: 'lite';
  readonly dryRun: boolean;
  /** The resolved profile, with provenance and rule findings. */
  readonly profile: Resolution;
  /** The lite plan: the values every page presents and the per-field plan (@devicelab/lite `LitePlatform`). */
  readonly plan: LitePlatform;
  readonly config: ResolvedConfig;
  /** @devicelab/lite's session; undefined in a dry run. */
  readonly session: LiteSession | undefined;
  /** The session clock: real time, or virtual time from the start with `clock: 'virtual'`. Undefined in a dry run. */
  readonly clock: LiteClock | undefined;
  /**
   * Opens a page with the profile installed before its document is parsed; with `url`, navigates it (a URL, or HTML
   * content starting with `<`). The first call returns the session's first page. Throws in a dry run.
   */
  newPage(url?: string): Promise<LitePageHandle>;
  /**
   * Changes profile fields while pages are open (see `Environment.update`; the same fields are accepted and refused).
   * The lite session derives its platform values again and updates every open page and frame window in place, with
   * the events a browser fires (`matchMedia` `change`, `resize`, `languagechange`, `screen.orientation` `change`); the
   * time zone applies to `Date` and `Intl` from the next call. Fields lite has no mechanism for stay `unsupported`
   * with their new requested value. The report's next read-back shows the new values; `runtimeUpdates` keeps the
   * history. Throws in a dry run.
   */
  update(patch: ProfileLayer): Promise<RuntimeUpdateRecord>;
  /**
   * The applied report, in the same format as full mode's. In a session it runs the read-back probe in the first
   * page now, so entries expected `exact` are `exact` only when the page observes the profile value.
   */
  report(): Report;
  /** Closes every page and returns the final report. Idempotent. */
  close(): Promise<Report>;
}

/** Either engine's environment; `env.engine` tells them apart. */
export type AnyEnvironment = Environment | LiteEnvironment;

// ---------------------------------------------------------------------------------------------------------------

const NOT_AVAILABLE: Record<string, string> = {
  netlab: '@devicelab/netlab (network lab)',
  snapshot: '@devicelab/snapshots (environment snapshots)',
  record: '@devicelab/snapshots (record and replay)',
  grid: '@devicelab/grid (remote hosts and devices)',
  seed: '@devicelab/instrumentation (deterministic randomness)',
  realm: "@devicelab/lite's realm hosts (lite engine only)",
  gpu: "@devicelab/lite's GPU backends (lite engine only)",
  transport: "@devicelab/lite's network transports (lite engine only)",
  devices: '@devicelab/devices (simulated devices)',
  tracing: '@devicelab/instrumentation (tracing)',
  har: '@devicelab/instrumentation (HAR capture)',
  devtools: 'the lite-mode DevTools endpoint (docs/adr/0011, not built yet)',
};

/**
 * Lite engine keys: they go to the configuration's `lite` section, which lite.ts checks. The engine may come from a
 * layer below the launch option, so they are refused for full mode only once the engine is selected.
 */
const LITE_KEYS = new Set(['realm', 'gpu', 'transport']);

function rejectUnavailableOptions(options: LaunchOptions, engine?: EngineSelection['kind']): void {
  const raw = options as Record<string, unknown>;
  for (const [key, pkg] of Object.entries(NOT_AVAILABLE)) {
    const v = raw[key];
    if (v === undefined || v === false || (key === 'tracing' && v === 'off')) continue;
    // Before the engine is known (engine unset), lite keys wait for the check after `selectEngine`.
    if (LITE_KEYS.has(key) && (engine === 'lite' || (engine === undefined && !isFullEngine(options.engine)))) {
      continue;
    }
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

/** True when the launch option itself rules lite out (`'full'`, or `'auto'`, which is full until the parity bar). */
const isFullEngine = (engine: EngineChoice | undefined) => engine === 'full' || engine === 'auto';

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
  if (host?.gpuCount !== undefined) out.gpuCount = host.gpuCount;
  if (host?.gpu !== undefined) out.gpu = typeof host.gpu === 'string' ? parseHostGpu(host.gpu) : host.gpu;
  return out;
}

function optionsLayer(options: LaunchOptions): DeviceLabConfig {
  const full: FullEngineConfig = { ...(options.full ?? {}) };
  if (options.headless !== undefined) full.headless = options.headless;
  if (options.executablePath !== undefined) full.executablePath = options.executablePath;
  // Top-level `realm`, `gpu` and `transport` (plans/09) are the lite section's keys; the configuration validates them.
  const top = isFullEngine(options.engine) ? {} : options;
  const lite = {
    ...(top.realm === undefined ? {} : { realm: top.realm }),
    ...(top.gpu === undefined ? {} : { gpu: top.gpu }),
    ...(top.transport === undefined ? {} : { transport: top.transport }),
    ...(options.lite?.realm === undefined ? {} : { realm: options.lite.realm }),
    ...(options.lite?.gpu === undefined ? {} : { gpu: options.lite.gpu }),
    ...(options.lite?.transport === undefined ? {} : { transport: options.lite.transport }),
  } as LiteEngineConfig;
  return {
    ...(options.engine === undefined ? {} : { engine: options.engine }),
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(Object.keys(full).length === 0 ? {} : { full }),
    ...(Object.keys(lite).length === 0 ? {} : { lite }),
    ...(options.evidence === undefined ? {} : { evidence: options.evidence }),
  };
}

/**
 * Chooses the engine from the resolved configuration (plans/09 `engine`; precedence, lowest first: default `auto`,
 * configuration file, CLI flag, `DEVICELAB_ENGINE`, launch option). `config.sources.engine` names the winning layer,
 * and the report's `engine.selectedBy` carries it.
 *
 * - `lite` from any layer selects the lite engine (@devicelab/lite, lite.ts).
 * - `full` selects full mode.
 * - `auto` selects full mode for every profile today. ADR 0006 makes lite the default only for a profile that meets the
 *   parity bar, and no profile has a parity result that meets it yet; until `auto` reads those results, it stays full.
 *
 * A higher layer always wins over a lower one: `engine: 'full'` over `DEVICELAB_ENGINE=lite`, and the reverse.
 * Typing: `launch(p)` without an explicit engine is typed `Environment` (see the overloads of `launch`); when a lower
 * layer can select lite, type the options as `LaunchOptions` to get `AnyEnvironment` and narrow on `env.engine`.
 */
export function selectEngine(config: ResolvedConfig): EngineSelection {
  const requested = config.values.engine;
  const selectedBy = config.sources.engine ?? 'default';
  if (requested === 'lite') {
    return { kind: 'lite', requested, selectedBy, reason: `lite requested (${selectedBy})` };
  }
  return {
    kind: 'full',
    requested,
    selectedBy,
    reason:
      requested === 'auto'
        ? 'auto: no profile meets the lite parity bar yet (ADR 0006), so full mode'
        : `full requested (${selectedBy})`,
  };
}

/** Full mode runs on real time only; `'virtual'` is the lite engine's (lite.ts), `'throttled'` no engine's yet. */
function checkClock(config: ResolvedConfig): void {
  const clock = config.values.clock;
  if (clock !== 'real') {
    throw devicelabError(
      'EB_COMPONENT_MISSING',
      `clock "${clock}" in full mode needs @devicelab/instrumentation, which is not part of this release`,
      {
        details: { option: 'clock', value: clock, engine: 'full' },
        fix: clock === 'virtual' ? "use clock: 'real', or engine: 'lite' for virtual time" : "use clock: 'real'",
      },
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
  /** A detected local install that is not the pinned version (same release line, ADR 0003): what it is. */
  installed?: InstalledBrowser;
}

/**
 * Finds the pinned browser: configured path, then the cache, then a local install of the same version, then a local
 * install of the same browser and release line (`selectInstalledBrowser`: the same major for Chrome and Edge, the same
 * major.minor for Brave), which runs as not the pinned build (`browser.version` `approximate` / `version-mismatch`).
 */
async function findBrowser(plan: LaunchPlan, config: ResolvedConfig, hooks: FullEngineHooks): Promise<FoundBrowser> {
  const configured = config.values.full.executablePath;
  if (configured !== undefined) return { executablePath: configured, source: 'configured' };
  const { name, version } = plan.browser;
  const cache = new BrowserCache({ root: config.values.full.browsersPath });
  const hit = await cache.lookup({ browser: name, version, platform: cachePlatform(hostPlatform()) });
  if (hit) return { executablePath: hit.executablePath, source: 'cache' };
  const detect = hooks.detect ?? (() => detectInstalledBrowsers({ os: hostPlatform().os, browsers: [name] }));
  const local = (await detect()).filter((b) => b.name === name);
  const choice = selectInstalledBrowser(local, { name, version, channel: plan.browser.channel });
  if (choice?.match === 'exact') return { executablePath: choice.browser.executablePath, source: 'local-install' };
  if (choice) {
    return { executablePath: choice.browser.executablePath, source: 'local-install', installed: choice.browser };
  }
  const others = local.map((b) => `${b.name} ${b.version ?? '?'} (${b.channel}) at ${b.executablePath}`);
  if (config.values.full.build === 'devicelab-chromium') {
    throw devicelabError(
      'EB_COMPONENT_MISSING',
      `the devicelab Chromium build ${version} is not in the browser cache (${cache.root}) and no executablePath is set`,
      {
        details: { browser: name, version, build: 'devicelab-chromium', cacheRoot: cache.root },
        fix: 'pass executablePath (--executable-path, DEVICELAB_EXECUTABLE_PATH) pointing at the devicelab Chromium build',
      },
    );
  }
  const installedVersions = local.map((b) => `${b.version ?? 'unknown version'} (${b.channel})`).join(', ');
  throw devicelabError(
    'EB_COMPONENT_MISSING',
    `${name} ${version} is not available: not in the browser cache (${cache.root}) and no local install of that version${installedVersions ? ` or release line (installed: ${name} ${installedVersions})` : ''}`,
    {
      details: { browser: name, version, cacheRoot: cache.root, localInstalls: others },
      fix: `install ${name}@${version} into the browser cache, or pass executablePath (--executable-path, DEVICELAB_EXECUTABLE_PATH) to use a local install${others.length ? ` such as ${local[0]?.executablePath}` : ''}`,
    },
  );
}

/**
 * The browser a configured executable actually is, so the plan can tell when it is not the profile's build (another
 * browser or major: the profile's user agent and client hints are generated and sent, plans/04 §4.1; another build of
 * the same major: the entry says the full-version client hints are the running build's). A detected local install of
 * the pinned version needs nothing; one of the same release line (`found.installed`) is described from its detected
 * version. Undefined when the version cannot be read (the plan then assumes the profile's version, and the session's
 * `Browser.getVersion` check reports a mismatch).
 */
async function runningBrowser(
  plan: LaunchPlan,
  found: FoundBrowser,
  config: ResolvedConfig,
  hooks: FullEngineHooks,
): Promise<{ name: ChromiumBrowserName; version: string; chromiumMajor?: number } | undefined> {
  if (plan.browser.family !== 'chromium') return undefined;
  if (found.installed?.version !== undefined) {
    const name = plan.browser.name as ChromiumBrowserName;
    const { version, chromiumMajor } = found.installed;
    return name === 'brave' && chromiumMajor !== undefined ? { name, version, chromiumMajor } : { name, version };
  }
  if (found.source !== 'configured') return undefined;
  const read =
    hooks.executableVersion ?? (async (p: string) => (await executableVersion(p, { os: hostPlatform().os }))?.version);
  const raw = await read(found.executablePath).catch(() => undefined);
  if (raw === undefined) return undefined;
  // Brave's executable carries its Chromium major in front of Brave's own version (159.1.101.68 -> 1.101.68).
  const brave = plan.browser.name === 'brave' ? splitBraveVersion(raw) : undefined;
  const version = brave ? brave.braveVersion : raw;
  // devicelab's build is Chromium-branded (ADR 0015 section 4); a stock executable is taken to be the profile's browser.
  const name =
    config.values.full.build === 'devicelab-chromium' ? 'chromium' : (plan.browser.name as ChromiumBrowserName);
  return brave?.chromiumMajor === undefined ? { name, version } : { name, version, chromiumMajor: brave.chromiumMajor };
}

/**
 * Resolves a profile and plans its launch; with `dryRun` returns without starting a browser, otherwise starts the
 * session through @devicelab/full. With `engine: 'lite'`, opens a @devicelab/lite session instead and returns a
 * `LiteEnvironment` with the same members and report format.
 *
 * ```ts
 * const env = await launch('example-win11-edge-rtx5070ti-1440p', { dryRun: true });
 * env.plan.args;                       // the browser command line
 * env.report().summary();              // { exact: 12, close: 0, reported: 2, approximate: 50, ... }
 *
 * await using lite = await launch('example-win11-edge-rtx5070ti-1440p', { engine: 'lite' });
 * const { page } = await lite.newPage('<p>hi</p>');
 * await page.evaluate(() => navigator.hardwareConcurrency);
 * lite.report().entry('cpu.hardwareConcurrency')?.status;   // 'exact'
 * ```
 */
export function launch(profile: ProfileInput | undefined, options: LiteLaunchOptions): Promise<LiteEnvironment>;
/**
 * Typed `Environment`. Without `engine: 'full'`, a lower layer (`DEVICELAB_ENGINE`, `--engine`, the configuration
 * file) can still select lite at run time: see `FullLaunchOptions`.
 */
export function launch(profile: ProfileInput | undefined, options?: FullLaunchOptions): Promise<Environment>;
/**
 * With options typed `LaunchOptions` (an engine known only at run time, or left to the configuration layers): narrow
 * the result on `env.engine`.
 */
export function launch(profile: ProfileInput | undefined, options?: LaunchOptions): Promise<AnyEnvironment>;
export async function launch(profile: ProfileInput | undefined, options: LaunchOptions = {}): Promise<AnyEnvironment> {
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
  if (engine.kind === 'full' && options.engine === undefined) rejectUnavailableOptions(options, 'full');
  const liteWarnings = engine.kind === 'lite' ? checkLiteOptions(options, config) : [];
  if (engine.kind === 'full') checkClock(config);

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

  if (engine.kind === 'lite') return launchLite(resolution, engine, config, options, liteWarnings);

  const host = planningHost(options.host);
  const planOptions: PlanOptions = {
    host,
    headless: config.values.full.headless,
    transport: config.values.full.cdpTransport,
    ...(config.values.full.build === undefined ? {} : { build: config.values.full.build }),
    ...(config.values.full.mediaDevices === undefined ? {} : { mediaDevices: config.values.full.mediaDevices }),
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
  // Contexts (env.newContext) are planned with the same options as the browser they run in.
  const runningPlanOptions: PlanOptions = { ...planOptions };
  if (found.source !== 'cache') {
    const running = await runningBrowser(plan, found, config, hooks);
    runningPlanOptions.executablePath = found.executablePath;
    if (running) runningPlanOptions.hostBrowser = running;
    plan = planLaunch(resolution.resolved, runningPlanOptions);
  }
  aborted(options.signal);
  // Opt-in: the job helper starts (and compiles) before the browser; it starts the browser inside the job.
  const executor = options.perf?.apply ? perfContainer(performance, hooks.windowsJob) : undefined;
  await executor?.ready;
  const start = startSession(plan, {
    executablePath: found.executablePath,
    timeoutMs: config.values.timeout,
    ...(config.values.full.sessionsDir === undefined ? {} : { sessionsDir: config.values.full.sessionsDir }),
    ...(hooks.launcher === undefined ? {} : { launcher: hooks.launcher }),
    ...(hooks.connect === undefined ? {} : { connect: hooks.connect }),
    ...(hooks.policyWriter === undefined ? {} : { policyWriter: hooks.policyWriter }),
    ...(hooks.probe === undefined ? {} : { probe: hooks.probe }),
    ...(hooks.keepSessionRoot === undefined ? {} : { keepSessionRoot: hooks.keepSessionRoot }),
    ...(executor ? { container: executor.container } : {}),
    basisOf: (field) => reportBasis(resolution, field).basis,
  });
  // startSession disposes the container on its own failures; this covers a rejection before it is reached.
  const session = await start.catch(async (e: unknown) => {
    await executor?.container.dispose().catch(() => undefined);
    throw e;
  });
  const { overrides: _launchOverrides, ...ownOptions } = options;
  const contextSupport: ContextSupport = {
    isolation: options.isolation ?? 'context',
    resolve: (profileOrOverrides, contextOptions) =>
      resolveContextProfile(input, options, repository, cwd, profileOrOverrides, contextOptions),
    plan: (contextResolution) => planLaunch(contextResolution.resolved, runningPlanOptions),
    launchOwn: (contextResolution) =>
      launch(contextResolution, { ...ownOptions, engine: 'full', isolation: 'browser', dryRun: false }),
  };
  return sessionEnvironment(
    resolution,
    { ...plan, performance },
    engine,
    config,
    session,
    found,
    options.signal,
    executor,
    contextSupport,
  );
}

/** What `env.newContext()` needs from `launch()`: the profile resolution and planning of the launch. */
interface ContextSupport {
  isolation: 'context' | 'browser';
  resolve(profileOrOverrides: ContextProfile | undefined, options: NewContextOptions): Promise<Resolution>;
  plan(resolution: Resolution): LaunchPlan;
  /** `isolation: 'browser'`: a browser of the context's own. */
  launchOwn(resolution: Resolution): Promise<Environment>;
}

/** Shallow-recursive merge of two overrides layers: objects merge key by key, anything else is replaced. */
function mergeLayers(base: ProfileLayer | undefined, top: ProfileLayer): ProfileLayer {
  if (base === undefined) return top;
  const merge = (a: unknown, b: unknown): unknown => {
    if (typeof a !== 'object' || a === null || Array.isArray(a)) return b;
    if (typeof b !== 'object' || b === null || Array.isArray(b)) return b;
    const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
    for (const [k, v] of Object.entries(b as Record<string, unknown>)) out[k] = merge(out[k], v);
    return out;
  };
  return merge(base, top) as ProfileLayer;
}

/**
 * The context's resolved profile: a profile (id, path, resolved, or `options.profile`) with `options.overrides`, or
 * the launch profile with the launch overrides and the given overrides layer on top. Rules run as at launch.
 */
async function resolveContextProfile(
  launchInput: ProfileInput,
  launchOptions: LaunchOptions,
  repository: Repository,
  cwd: string,
  profileOrOverrides: ContextProfile | undefined,
  options: NewContextOptions,
): Promise<Resolution> {
  const given =
    options.profile ??
    (typeof profileOrOverrides === 'string' || profileOrOverrides instanceof Resolution
      ? profileOrOverrides
      : undefined);
  if (given !== undefined) {
    return resolveProfileInput(given, {
      repository,
      cwd,
      ...(options.overrides === undefined ? {} : { overrides: options.overrides }),
    });
  }
  const layer = mergeLayers(
    mergeLayers(launchOptions.overrides, (profileOrOverrides as ProfileLayer | undefined) ?? {}),
    options.overrides ?? {},
  );
  if (launchInput instanceof Resolution) {
    if (Object.keys(layer).length === 0) return launchInput;
    throw devicelabError(
      'EB_CONFIG_INVALID',
      `the environment was launched with the resolved profile ${launchInput.id}; overrides cannot be applied to it`,
      { fix: 'pass the context a profile id or a resolved profile instead of an overrides layer' },
    );
  }
  return resolveProfileInput(launchInput, {
    repository,
    cwd,
    ...(Object.keys(layer).length === 0 ? {} : { overrides: layer }),
  });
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
    capture: async () => {
      throw devicelabError('EB_BROWSER_LAUNCH', 'a dry-run environment has no browser to capture', {
        fix: 'launch without dryRun to start the browser',
      });
    },
    verifyNetwork: async () => {
      throw devicelabError('EB_BROWSER_LAUNCH', 'a dry-run environment has no browser to verify', {
        fix: 'launch without dryRun to start the browser',
      });
    },
    newContext: async () => {
      throw devicelabError('EB_BROWSER_LAUNCH', 'a dry-run environment has no browser to open a context in', {
        fix: 'launch without dryRun to start the browser',
      });
    },
    update: async () => {
      throw devicelabError('EB_BROWSER_LAUNCH', 'a dry-run environment has no running session to update', {
        fix: 'launch without dryRun, or pass the values as launch() overrides',
      });
    },
    report: () => report,
    close: async () => report,
    [Symbol.asyncDispose]: async () => undefined,
  };
}

function sessionEnvironment(
  launchProfile: Resolution,
  launchPlan: DeviceLabLaunchPlan,
  engine: EngineSelection,
  config: ResolvedConfig,
  session: FullSession,
  found: FoundBrowser,
  signal: AbortSignal | undefined,
  executor: { applied: () => PerfApplied; verify: () => Promise<void> } | undefined,
  contextSupport: ContextSupport,
): Environment {
  // The current profile and plan: runtime updates (env.update) replace them.
  let profile = launchProfile;
  let plan = launchPlan;
  /** Runtime update history (report `runtimeUpdates`) and the patches, which contexts opened later start with. */
  const history: RuntimeUpdateRecord[] = [];
  const patches: ProfileLayer[] = [];
  /** Open contexts' updaters (env.update reaches every one). */
  const contextUpdaters = new Set<(patch: ProfileLayer) => Promise<unknown>>();
  const applied = executor?.applied();
  const warnings =
    found.source === 'local-install' || found.source === 'configured'
      ? [
          `browser: ${found.source} executable ${found.executablePath} (not a verified cache build)${
            found.installed
              ? `; no install of the pinned ${plan.browser.name} ${plan.browser.version}, so the installed ${found.installed.version} of the same release line runs`
              : ''
          }`,
        ]
      : [];
  // Rebuilt for every report: the executor's results change when the job membership is checked before close.
  const performance = () => ({
    plan: plan.performance,
    entries: perfReportEntries(plan.performance, profile, 'session', applied),
    ...(applied ? { evidence: perfEvidence(applied, profileHash(profile)), applied: perfAppliedSummary(applied) } : {}),
  });
  // GPU captures (env.capture()); their evidence is added to every report built afterwards, in capture order.
  // The evidence store (opt-in): applied to and fed by every report built below.
  const settings = evidenceSettings(config);
  const store = settings ? new SessionEvidence(settings) : undefined;
  const captures: {
    capture: CaptureDocument;
    compare: SessionCaptureResult['compare'];
    file?: string;
    compareError?: string;
  }[] = [];
  const buildDocument = () => {
    const doc = buildReportDocument({
      resolution: profile,
      plan,
      engine,
      config,
      session: session.report(),
      executablePath: found.executablePath,
      warnings,
      performance: performance(),
    });
    if (history.length > 0) doc.runtimeUpdates = structuredClone(history);
    let next = 1;
    const summaries = captures.map((c) => {
      const s = applyCaptureEvidence(doc, c, next);
      next += s.evidence.length;
      return s;
    });
    store?.apply(doc, fullEvidenceKey(profile, doc, found.executablePath));
    return { doc, summaries };
  };
  const build = () => new Report(buildDocument().doc);
  // With a store, the read-back's evidence is persisted as soon as the session has started.
  if (store) buildDocument();
  let closing: Promise<Report> | undefined;
  // Contexts with a browser of their own (`isolation: 'browser'`) close with the environment.
  const ownBrowsers = new Set<EnvironmentContext>();
  let ownCount = 0;
  const close = () => {
    // perf.apply: every process of the browser's tree is checked against the job while the browser still runs.
    closing ??= Promise.all([...ownBrowsers].map((c) => c.close().catch(() => undefined)))
      .then(() => (executor ? executor.verify() : Promise.resolve()))
      .then(() => session.close())
      .then(build);
    return closing;
  };
  const fullPage = (
    page: { targetId: string; sessionId: string },
    keyboardOf: (sessionId: string) => SessionKeyboard,
  ) => {
    let keyboard: SessionKeyboard | undefined;
    return {
      ...page,
      // Created on first use, so a page of a profile without layout tables opens normally.
      get keyboard() {
        keyboard ??= keyboardOf(page.sessionId);
        return keyboard;
      },
    };
  };
  const newContext = async (
    profileOrOverrides?: ContextProfile,
    options: NewContextOptions = {},
  ): Promise<EnvironmentContext> => {
    if (closing) {
      throw devicelabError('EB_BROWSER_LAUNCH', 'the session is closed', { fix: 'open contexts before close()' });
    }
    let contextProfile = await contextSupport.resolve(profileOrOverrides, options);
    // Runtime updates made so far apply to contexts opened afterwards too, as runtime layers of their profile.
    for (const patch of patches) contextProfile = (await resolveRuntimeUpdate(contextProfile, patch)).resolution;
    if (contextSupport.isolation === 'browser') {
      const own = await contextSupport.launchOwn(contextProfile);
      ownCount += 1;
      const ownReport = () => {
        const doc = own.report().toJSON();
        doc.automation.contexts = { isolation: 'browser', count: 1 };
        return new Report(doc);
      };
      let ownClosing: Promise<Report> | undefined;
      const handle: EnvironmentContext = {
        id: own.id ?? `${session.id}-b${ownCount}`,
        isolation: 'browser',
        browserContextId: undefined,
        profile: contextProfile,
        plan: own.plan,
        context: undefined,
        session: own.session,
        newPage: (url) => own.newPage(url),
        update: (patch) => own.update(patch),
        report: ownReport,
        close: () => {
          ownClosing ??= (async () => {
            ownBrowsers.delete(handle);
            contextUpdaters.delete(handle.update);
            await own.close();
            return ownReport();
          })();
          return ownClosing;
        },
        [Symbol.asyncDispose]: async () => {
          await handle.close();
        },
      };
      ownBrowsers.add(handle);
      contextUpdaters.add(handle.update);
      return handle;
    }
    let contextPlan = contextSupport.plan(contextProfile);
    const fullContext = await session.newContext(contextPlan, {
      ...(options.browserWide === undefined ? {} : { browserWide: options.browserWide }),
      basisOf: (field) => reportBasis(contextProfile, field).basis,
    });
    const contextHistory: RuntimeUpdateRecord[] = [];
    const buildContext = () => {
      const doc = buildReportDocument({
        resolution: contextProfile,
        plan: contextPlan,
        engine,
        config,
        session: fullContext.report(),
        executablePath: found.executablePath,
        warnings,
      });
      if (contextHistory.length > 0) doc.runtimeUpdates = structuredClone(contextHistory);
      return new Report(doc);
    };
    let contextClosing: Promise<Report> | undefined;
    const updateContext = serialised(async (patch: ProfileLayer) => {
      if (contextClosing || closing) {
        throw devicelabError('EB_BROWSER_LAUNCH', 'the context is closed', {
          fix: 'update the context before close()',
        });
      }
      const r = await resolveRuntimeUpdate(contextProfile, patch);
      const at = new Date();
      const result =
        r.changes.length === 0
          ? undefined
          : await fullContext.update(
              contextSupport.plan(r.resolution),
              r.changes.map((c) => c.field),
              { basisOf: (field) => reportBasis(r.resolution, field).basis },
            );
      contextProfile = r.resolution;
      contextPlan = fullContext.plan;
      const record = runtimeUpdateRecord({
        seq: contextHistory.length + 1,
        at,
        ...r,
        patch,
        entries: result?.entries ?? [],
        mechanisms: result?.mechanisms ?? [],
        targets: result?.targets ?? 0,
        ...(result ? { evidence: result.evidence, warnings: result.warnings } : {}),
      });
      contextHistory.push(record);
      return structuredClone(record);
    });
    const handle: EnvironmentContext = {
      id: fullContext.id,
      isolation: 'context',
      browserContextId: fullContext.browserContextId,
      get profile() {
        return contextProfile;
      },
      get plan() {
        return contextPlan;
      },
      context: fullContext,
      session: undefined,
      newPage: async (url) => fullPage(await fullContext.newPage(url), (sid) => fullContext.keyboard(sid)),
      update: updateContext,
      report: buildContext,
      close: () => {
        contextUpdaters.delete(updateContext);
        contextClosing ??= fullContext.close().then(buildContext);
        return contextClosing;
      },
      [Symbol.asyncDispose]: async () => {
        await handle.close();
      },
    };
    contextUpdaters.add(updateContext);
    return handle;
  };
  const update = serialised(async (patch: ProfileLayer): Promise<RuntimeUpdateRecord> => {
    if (closing) {
      throw devicelabError('EB_BROWSER_LAUNCH', 'the session is closed', { fix: 'call update() before close()' });
    }
    const r = await resolveRuntimeUpdate(profile, patch);
    const at = new Date();
    let result: Awaited<ReturnType<FullSession['update']>> | undefined;
    if (r.changes.length > 0) {
      const nextPlan = contextSupport.plan(r.resolution);
      result = await session.update(
        nextPlan,
        r.changes.map((c) => c.field),
        { basisOf: (field) => reportBasis(r.resolution, field).basis },
      );
      plan = { ...nextPlan, performance: plan.performance };
    }
    profile = r.resolution;
    patches.push(structuredClone(patch));
    for (const updateContext of [...contextUpdaters]) await updateContext(patch);
    const record = runtimeUpdateRecord({
      seq: history.length + 1,
      at,
      ...r,
      patch,
      entries: result?.entries ?? [],
      mechanisms: result?.mechanisms ?? [],
      targets: result?.targets ?? 0,
      ...(result ? { evidence: result.evidence, warnings: result.warnings } : {}),
    });
    history.push(record);
    // With an evidence store, the update's read-back evidence is persisted now (as after a capture).
    if (store) buildDocument();
    return structuredClone(record);
  });
  signal?.addEventListener('abort', () => void close().catch(() => undefined), { once: true });
  return {
    id: session.id,
    engine: 'full',
    dryRun: false,
    get profile() {
      return profile;
    },
    get plan() {
      return plan;
    },
    config,
    session,
    update,
    newPage: async (url) => fullPage(await session.newPage(url), (sid) => session.keyboard(sid)),
    newContext,
    capture: async (options = {}) => {
      if (closing) {
        throw devicelabError('EB_BROWSER_LAUNCH', 'the session is closed', { fix: 'capture before close()' });
      }
      const { capture, file } = await captureSessionGpu(session, plan, { ...options, profileId: profile.id });
      let compare: SessionCaptureResult['compare'];
      let compareError: string | undefined;
      try {
        compare = compareSessionCapture(capture, profile, plan, file);
      } catch (e) {
        compareError = (e as Error).message;
      }
      captures.push({
        capture,
        compare,
        ...(file === undefined ? {} : { file }),
        ...(compareError === undefined ? {} : { compareError }),
      });
      const summary = buildDocument().summaries.at(-1) as SessionCaptureResult['summary'];
      return { capture, compare, ...(file === undefined ? {} : { file }), summary };
    },
    verifyNetwork: async (targets, options) => {
      if (closing) {
        throw devicelabError('EB_BROWSER_LAUNCH', 'the session is closed', {
          fix: 'verify the network before close()',
        });
      }
      const result = await session.verifyNetwork(targets, options);
      // With an evidence store, the new evidence is persisted now (as after a capture).
      if (store) buildDocument();
      return result;
    },
    report: build,
    close,
    [Symbol.asyncDispose]: async () => {
      await close();
    },
  };
}
