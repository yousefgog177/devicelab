/**
 * Types of @devicelab/full.
 *
 * Profile value types come from @devicelab/schema and the GPU plan types from @devicelab/graphics. `FullProfile` is the
 * planner's view of a resolved profile: the schema's sections, with `display` in CSS px (`screen.*` values) and the
 * GPU part inlined as `gpu.part`. `fullProfileFromResolved()` (profile.ts) builds it from a schema `ResolvedProfile`;
 * `planLaunch` accepts either.
 *
 * `browser.userAgent` and client hints are passed through when the profile gives them; otherwise @devicelab/surface's
 * generator produces them from the browser version, OS and architecture when the host differs (plan/user-agent.ts).
 */
import type {
  GpuMechanismPlan,
  GpuPlanInput,
  GpuTier,
  HostGpu as GraphicsHostGpu,
  PlanEntry as GraphicsPlanEntry,
  ScriptOverlayValue,
  SupersetResult,
  SwitchSpec,
} from '@devicelab/graphics';
import type {
  CpuSection,
  GpuBackend,
  GpuPowerPreference,
  InputSection,
  NetworkSection,
  PerformanceSection,
  PermissionState,
  RegionalSection,
  ReportStatus,
  Arch as SchemaArch,
  BrowserName as SchemaBrowserName,
  BrowserSettings as SchemaBrowserSettings,
  Channel as SchemaChannel,
  GpuPart as SchemaGpuPart,
  GpuPartData as SchemaGpuPartData,
  OsName as SchemaOsName,
  ThemeSection,
} from '@devicelab/schema';

export type {
  DataStatus,
  GpuMechanismPlan,
  GpuPlanInput,
  GpuTier,
  MechanismKind,
  ScriptOverlayValue,
  SupersetResult,
  SwitchSpec,
} from '@devicelab/graphics';
export type { Basis, Reason, ReasonCode, ReportStatus } from '@devicelab/schema';

// ---------------------------------------------------------------------------------------------------------------
// Profile (the planner's view of a schema ResolvedProfile)
// ---------------------------------------------------------------------------------------------------------------

/** Browsers @devicelab/full acquires and plans (a subset of schema `BrowserName`). */
export type ChromiumBrowserName = Extract<SchemaBrowserName, 'chrome' | 'chromium' | 'edge' | 'brave'>;
export type BrowserName = ChromiumBrowserName | Extract<SchemaBrowserName, 'firefox'>;
/** Release channels: schema `Channel` without Safari's `tp`, plus Firefox `nightly`. */
export type Channel = Exclude<SchemaChannel, 'tp'> | 'nightly';
export type OsName = SchemaOsName;
export type Arch = SchemaArch;
export type GpuBackendName = GpuBackend;
export type PermissionSetting = PermissionState;

/** User-agent types are @devicelab/surface's (the generator lives there, shared with @devicelab/lite). */
import type { UaBrand, UaClientHints } from '@devicelab/surface';
import type { BatteryValues } from './devices/battery.js';
import type { GamepadValues } from './devices/gamepads.js';

export type { UaBrand, UaClientHints };

/** Schema `BrowserSettings`. */
export type BrowserSettings = SchemaBrowserSettings;

/** GPU part data (schema `GpuPartData`). */
export type GpuPartData = SchemaGpuPartData;

/** A GPU part (schema `GpuPart`). */
export type GpuPart = SchemaGpuPart;

export interface DisplaySpec {
  ref?: string;
  /** Screen size in CSS px. */
  width?: number;
  height?: number;
  scaleFactor?: number;
  availWidth?: number;
  availHeight?: number;
  availLeft?: number;
  availTop?: number;
  colorDepth?: number;
  gamut?: 'srgb' | 'p3' | 'rec2020';
  /** Chromium `--force-color-profile` value, when the display part names one. */
  colorProfile?: string;
  screens?: number;
  viewport?: { width: number; height: number };
  orientation?: 'landscape-primary' | 'portrait-primary' | 'landscape-secondary' | 'portrait-secondary';
  mobile?: boolean;
}

export interface FullProfile {
  id: string;
  browser: {
    name: BrowserName;
    /** Exact version, a major, or a channel alias (`stable`, `beta`, ...). */
    version: string;
    channel?: Channel;
    settings?: BrowserSettings;
    userAgent?: { string: string; clientHints?: UaClientHints };
  };
  os: {
    name: OsName;
    version: string;
    build?: string | undefined;
    arch?: Arch | undefined;
    /** UA-CH `platformVersion` for this build when the OS part records it (schema `os.uaPlatformVersion`). */
    uaPlatformVersion?: string | undefined;
  };
  cpu?: Pick<CpuSection, 'ref' | 'hardwareConcurrency' | 'enforceCores'>;
  gpu?: {
    ref?: string;
    backend?: GpuBackendName;
    powerPreference?: GpuPowerPreference;
    secondary?: string;
    /** The resolved part, with the profile's own GPU values merged into its data (the resolver inlines it). */
    part?: GpuPart;
    /** The profile GPU's driver, when known; graphics otherwise reads it from the part's capture context. */
    driver?: { vendor?: string; version?: string };
  };
  display?: DisplaySpec;
  memory?: { deviceMemoryGB?: number; enforceGB?: number; diskGB?: number };
  locale?: string;
  timezone?: string;
  regional?: RegionalSection;
  input?: InputSection;
  fonts?: { ref?: string | undefined; addOns?: string[] | undefined; extra?: string[] | undefined };
  theme?: ThemeSection;
  network?: NetworkSection;
  /** Permission name -> setting, plus the optional `prompts` key. */
  permissions?: Record<string, string>;
  devices?: {
    /** A fixed position (`Emulation.setGeolocationOverride`), or a route file replayed at run time. */
    geolocation?: GeolocationPosition | { route: string };
    authenticators?: Record<string, unknown>[];
    sensors?: Record<string, { available?: boolean; readings?: Record<string, number> | undefined }>;
    battery?: Record<string, unknown>;
    cameras?: string[];
    microphones?: string[];
    speakers?: string[];
    gamepads?: unknown[];
    /** The data of each gamepad part named in `gamepads` (the resolver loads them; see profile.ts). */
    gamepadParts?: Record<string, Record<string, unknown>>;
    bluetooth?: unknown[];
    usb?: unknown[];
    serial?: unknown[];
    hid?: unknown[];
    nfc?: unknown[];
    xr?: unknown[];
  };
  performance?: PerformanceSection;
}

/** A fixed geolocation position (`devices.geolocation`); the optional keys are passed to the override when set. */
export interface GeolocationPosition {
  latitude: number;
  longitude: number;
  accuracy?: number | undefined;
  altitude?: number | undefined;
  altitudeAccuracy?: number | undefined;
  heading?: number | undefined;
  speed?: number | undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------------------------------

/** The host GPU (graphics `HostGpu`): PCI ids, driver, and its part when the grid knows it. */
export type HostGpu = GraphicsHostGpu;

export interface HostInfo {
  os: OsName;
  /** Full OS version as Chromium reads it (Windows `10.0.26100`), for the GPU list evaluation. */
  osVersion?: string;
  arch: Arch;
  gpu?: HostGpu;
  /**
   * Number of GPU adapters on the host (a hybrid laptop has 2). Unknown when omitted; the planner then leaves the
   * browser's adapter choice alone (`gpu.powerPreference`).
   */
  gpuCount?: number;
  logicalCpus?: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Plan entries (the applied report's per-field record before launch)
// ---------------------------------------------------------------------------------------------------------------

// `MechanismKind`, `DataStatus`, `SwitchSpec` and `ScriptOverlayValue` are @devicelab/graphics' types (re-exported
// above): the GPU plan's entries and switches go into the launch plan unchanged.

/** @devicelab/graphics' plan entry, plus what only @devicelab/full plans. */
export interface PlanEntry extends GraphicsPlanEntry {
  /** For `expected: simulated` (ADR 0010): the launch option that turned the test double on. */
  simulatedBy?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Graphics interface
// ---------------------------------------------------------------------------------------------------------------

/** What @devicelab/full needs from @devicelab/graphics; the default is graphics' own `planGpuMechanisms`. */
export interface GraphicsPlanner {
  planGpuMechanisms(input: GpuPlanInput): GpuMechanismPlan;
}

// ---------------------------------------------------------------------------------------------------------------
// Launch plan
// ---------------------------------------------------------------------------------------------------------------

export interface PolicySpec {
  name: string;
  value: unknown;
  fields: string[];
  /** Browser-wide or per-profile, from chromium-policies.json `features.per_profile`. */
  scope: 'browser' | 'profile' | 'unknown';
}

export interface CdpCommandSpec {
  method: string;
  params: Record<string, unknown>;
  /** `browser`: the browser target; `page`: every page target (and, for overrides, every auto-attached target). */
  target: 'browser' | 'page';
  fields: string[];
  /** `launch`: sent before the first navigation; `runtime`: issued by the test (input dispatch, prompts). */
  phase: 'launch' | 'runtime';
  /** For `page` commands: the realm kinds (instrumentation `RealmKind`) it goes to, when not every attached target. */
  realms?: ('page' | 'iframe' | 'worker')[];
  /**
   * A page script that updates the running document itself when it runs again (the device API scripts): a runtime
   * update that changes its fields sends it to the documents already open (`runImmediately`) as well as registering
   * it for new ones. `liveReset` holds the parameters of the same command that undo it when the field goes away.
   */
  live?: boolean;
  liveReset?: Record<string, unknown>;
}

export interface PolicyDelivery {
  os: OsName;
  /** Registry key, policy directory, or managed-preferences domain. */
  location: string;
  /** How the session isolates its policies from the host's other browser users (plans/04 §4.3). */
  sessionScope: string;
  /** Windows: registry values; Linux: the JSON file; macOS: the managed-preferences payload. */
  windowsRegistry?: { key: string; name: string; type: 'REG_DWORD' | 'REG_SZ'; data: string | number }[];
  linuxJson?: Record<string, unknown>;
  macosPayload?: Record<string, unknown>;
}

export interface BrowserResolution {
  name: BrowserName;
  family: 'chromium' | 'gecko';
  requestedVersion: string;
  version: string;
  channel: Channel;
  chromiumMajor: number;
  /** Where the build comes from. */
  source: 'chrome-for-testing' | 'edge-update-api' | 'brave-github-releases' | 'mozilla-archive' | 'local-install';
  executablePath?: string;
  /**
   * The version of the executable that runs, when it was read and differs from `version` (planLaunch
   * `hostBrowser` of the same browser). Brave's `Browser.getVersion` reports only its Chromium build, so the session
   * compares Brave's own version with this.
   */
  runningVersion?: string;
  /**
   * The browser build that runs: absent for a stock build; `devicelab-chromium` for devicelab's own Chromium build with
   * the GPU profile hooks (docs/adr/0015), which plans the GPU in the `native` tier.
   */
  build?: BrowserBuild;
  /** True when the research data's revision equals this browser's engine major. */
  mechanismDataMatchesVersion: boolean;
}

/** `stock`: a vendor build; `devicelab-chromium`: devicelab's Chromium build with the profile hooks (ADR 0015). */
export type BrowserBuild = 'stock' | 'devicelab-chromium';

export interface LaunchPlan {
  schemaVersion: '1';
  kind: 'devicelab-launch-plan';
  profileId: string;
  browser: BrowserResolution;
  host: HostInfo;
  /** `gecko`: the Firefox source tag the Gecko mechanism data was extracted at (Firefox plans only). */
  dataRevision: { chromium: string; devtoolsProtocol: string; checked: string; gecko?: string };
  gpu: {
    tier: GpuTier;
    notes: string[];
    /** Whether the host GPU can back every capability the profile GPU reports (identity tier). */
    hostSuperset?: SupersetResult;
    /**
     * Identity tier on a Chromium browser: the @devicelab/graphics GPU values script the session installs in every
     * realm before its scripts run (`fields` it delivers; the script itself is in `cdp`), and the fields the session
     * reads back in the page and in its isolated world.
     */
    overlay?: {
      fields: string[];
      readback: string[];
      sampleFormats: Record<string, string[]>;
      /** Part keys of each video API the read-back asks (`decodingInfo` -> `h264-high@1080p30`, ...). */
      mediaKeys?: Record<string, string[]>;
    };
  };
  /** Ordered switches; `args` is the rendered command line without the executable. */
  switches: SwitchSpec[];
  args: string[];
  policies: PolicySpec[];
  policyDelivery: PolicyDelivery | undefined;
  /** `<user-data-dir>/Default/Preferences` content. */
  preferences: Record<string, unknown>;
  /** `<user-data-dir>/Local State` content. */
  localState: Record<string, unknown>;
  cdp: CdpCommandSpec[];
  scriptOverlay: ScriptOverlayValue[];
  /** One entry per requested profile field. */
  entries: PlanEntry[];
  /** Counts of `expected` per status (plan time; the session's report counts `status`). */
  summary: Record<ReportStatus, number>;
  warnings: string[];
  /** Firefox only (plans/04 §6): user.js, policies.json and WebDriver BiDi commands. */
  firefox?: FirefoxLaunchConfig;
  /**
   * The profile's keyboard layout when the research data has its tables (input/keyboard.ts): the layout the session
   * keyboard types with, the OS those tables come from, and what `navigator.keyboard.getLayoutMap()` answers in pages
   * (`layoutMapFrom` is the layout the map is taken from, which differs for a layout that is not ASCII-capable).
   */
  keyboard?: KeyboardPlan;
  /** The values the device API page scripts supply (devices/battery.ts, devices/gamepads.ts), for the read-back. */
  deviceApis?: DeviceApisPlan;
}

export interface DeviceApisPlan {
  battery?: BatteryValues;
  gamepads?: GamepadValues[];
}

export interface KeyboardPlan {
  layout: string;
  dataOs: 'linux' | 'windows' | 'macos';
  layoutMapFrom: string;
  layoutMap: Record<string, string>;
}

/** A WebDriver BiDi command the session sends to Firefox's Remote Agent (plans/04 §6.1). */
export interface BidiCommandSpec {
  method: string;
  params: Record<string, unknown>;
  fields: string[];
  /** Firefox's support at the pinned tag (research/emulation/bidi-support.json). */
  support: 'supported' | 'partial';
  /** `launch`: before the first navigation, for every top-level context; `runtime`: needs a page input (origin). */
  phase: 'launch' | 'runtime';
}

/** The Firefox side of a launch plan. Everything is written under the session root; nothing goes to the install. */
export interface FirefoxLaunchConfig {
  /** Preferences for `<profile>/user.js` (plans/04 §6.2). */
  userJs: Record<string, string | number | boolean>;
  /** Rendered `user.js`. */
  userJsText: string;
  /** `policies.json` content (`{ policies }`), or undefined when no policy is planned. */
  policiesJson: { policies: Record<string, unknown> } | undefined;
  /** Where the session writes policies.json: the `distribution/` folder of its own clone of the install (§6.3). */
  policiesPath: string | undefined;
  bidi: BidiCommandSpec[];
  /** Environment of the Firefox process (`TZ`). */
  env: Record<string, string>;
}
