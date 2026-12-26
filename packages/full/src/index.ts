export const packageName = '@devicelab/full';

// User agent and client hints (from @devicelab/surface, shared with @devicelab/lite; re-exported unchanged)
export {
  BRAND_LIST_RECORDS,
  type BrandListRecord,
  type BrandVersionType,
  type CdpUserAgentMetadata,
  type GeneratedUserAgent,
  GREASED_VERSIONS,
  GREASEY_CHARS,
  generateBrandVersionList,
  generateUserAgent,
  greasedBrandVersion,
  PLATFORM_TOKEN,
  serializeBrandList,
  toUserAgentOverride,
  type UaBasis,
  type UaBrowserName,
  type UaGeneratorInput,
  type UaHeader,
  type UaHeaderName,
  type UaMissing,
  type UaOverridePlaceholder,
  type UaValue,
  type UaValueStatus,
  type UserAgentOverride,
  uaChromiumMajor,
} from '@devicelab/surface';
// Acquisition
export {
  BrowserCache,
  type BrowserCacheOptions,
  type CacheKey,
  type CacheMeta,
  cftExecutable,
  type Downloader,
  defaultCacheRoot,
  type Extractor,
  fetchDownloader,
  fileDigest,
  type InstallSource,
  type LockEntry,
  type Lockfile,
  noSignatureCheck,
  type SignatureResult,
  type SignatureVerifier,
  systemExtractor,
  treeDigest,
} from './acquisition/cache.js';
export { type CftArtifact, type CftResolution, ChromeForTesting, cftEndpoints } from './acquisition/cft.js';
export {
  type DetectFs,
  type DetectOptions,
  detectInstalledBrowsers,
  type ExecutableVersionOptions,
  executableVersion,
  type InstalledBrowser,
  type InstalledBrowserChoice,
  nodeDetectFs,
  nodeVersionCommand,
  parseIni,
  plistString,
  releaseLineOf,
  selectInstalledBrowser,
  splitBraveVersion,
  type VersionCommandRunner,
  type VersionSource,
  type WantedBrowser,
} from './acquisition/detect.js';
export {
  type AcquisitionCheck,
  type CachedBrowser,
  checkDevicelabBuild,
  comparePins,
  DEFAULT_DEVICELAB_BUILD_WINDOWS,
  type DevicelabBuildCheck,
  type DevicelabBuildOptions,
  type DirectoryStatus,
  directoryCheck,
  directoryStatus,
  formatBytes,
  type PinComparison,
  usableChromium,
} from './acquisition/doctor.js';
export type { FetchLike } from './acquisition/http.js';
export { makeFixedFileInfo, readPeFileVersion } from './acquisition/pe-version.js';
export {
  type CachePlatform,
  type CftPlatform,
  cachePlatform,
  cftPlatform,
  type HostPlatform,
  hostPlatform,
} from './acquisition/platform.js';
export {
  braveReleaseApi,
  firefoxArchive,
  firefoxArchivePlatform,
  parseChecksums,
  resolveBrave,
  resolveEdge,
  type VendorDownload,
} from './acquisition/vendors.js';
// CDP
export {
  type CdpClient,
  CdpConnection,
  type CdpEventHandler,
  type CdpTransport,
  PipeTransport,
  parseDevToolsUrl,
  WebSocketTransport,
} from './cdp/connection.js';
export { runCli } from './cli.js';
// Data
export { chromiumPolicyAvailability, hasChromiumSwitch, PINNED } from './data/index.js';
// Device APIs supplied by page scripts (battery, gamepads)
export {
  BATTERY_HOOK,
  BATTERY_SCRIPT_URL,
  type BatterySpec,
  type BatteryTime,
  type BatteryValues,
  batteryScript,
  batteryValues,
} from './devices/battery.js';
export {
  GAMEPAD_HOOK,
  GAMEPAD_SCRIPT_URL,
  type GamepadValues,
  gamepadScript,
  gamepadValues,
  STANDARD_AXES,
  STANDARD_BUTTONS,
} from './devices/gamepads.js';
export { DeviceLabError, type DeviceLabErrorCode } from './errors.js';
export {
  type ChromiumLayoutMap,
  chromiumLayoutMap,
  createKeyboard,
  findKeyboardLayout,
  type InputCommand,
  isAsciiCapable,
  KEYBOARD_LAYOUTS,
  type KeyboardLayoutData,
  type KeyboardLayoutRecord,
  type KeyLevel,
  type KeyLevels,
  type KeyLevelValue,
  type KeyStroke,
  keyCodeFor,
  keyEventCommands,
  LAYOUT_MAP_SOURCES,
  layoutMapEntries,
  layoutMapScript,
  planTyping,
  type SessionKeyboard,
  strokeCommands,
  strokeForCode,
  type TypingResult,
  type TypingStep,
  WRITING_SYSTEM_CODES,
} from './input/keyboard.js';
export {
  chromiumDeviceMemory,
  emulateNetworkConditionsParams,
  navigatorPlatform,
  shapingLink,
} from './plan/chromium.js';
export {
  FIREFOX_INSTALL_CLONE_PLACEHOLDER,
  FIREFOX_PROFILE_DIR_PLACEHOLDER,
  planFirefoxLaunch,
  renderFirefoxArgs,
} from './plan/firefox.js';
export { chromiumOsVersion, defaultGraphics } from './plan/gpu.js';
// Planning
export { type PlanOptions, planLaunch, renderPlanJson, USER_DATA_DIR_PLACEHOLDER } from './plan/index.js';
export { policyDelivery, registryValues } from './plan/policy-delivery.js';
export { planUserAgent, type UserAgentPlanContext, userAgentDifferences } from './plan/user-agent.js';
export { cssPixels, effectiveGpuPart, fullProfileFromResolved, isResolvedProfile } from './profile.js';
export {
  type AppliedReport,
  type ContextReport,
  type EntriesOptions,
  entriesFromPlan,
  type ReportEntry,
  type ReportEntryOptions,
  reportMechanism,
  setStatus,
  summarise,
  toReportEntry,
} from './report.js';
export {
  type PolicyWriteResult,
  type PolicyWriter,
  sessionFilePolicyWriter,
  type WrittenConfig,
  writeLaunchConfig,
} from './session/config-writer.js';
// Session
export {
  applyContextSplit,
  type BrowserWideDifference,
  CONTEXT_SCOPED_BROWSER_COMMANDS,
  type ContextIncompatibility,
  type ContextPlanSplit,
  type InheritedSetting,
  splitContextPlan,
} from './session/contexts.js';
export {
  applyDeviceApiReadback,
  batteryDifferences,
  type DeviceApiReadback,
  type DeviceApiReadSpec,
  type DeviceApiValues,
  deviceApiReadbackExpression,
  deviceApiReadSpec,
  type GamepadReading,
  gamepadDifferences,
  readDeviceApis,
} from './session/device-api-readback.js';
export {
  applyKeyboardReadback,
  KEYBOARD_READBACK_EXPRESSION,
  type KeyboardReadback,
  type KeyboardReadbackValues,
  layoutMapDifferences,
  readKeyboardLayout,
} from './session/keyboard-readback.js';
export {
  applyInitResults,
  type ContextOptions,
  type FullContext,
  type FullSession,
  type RuntimeUpdateOptions,
  type RuntimeUpdateResult,
  type SessionInstrumentation,
  type SessionOptions,
  startSession,
} from './session/lifecycle.js';
export {
  type Alpn,
  applyNetworkChecks,
  type BrowserNetworkConfig,
  effectiveTypeFor,
  type NetworkCheckOptions,
  type NetworkCheckResult,
  type NetworkCheckTarget,
  type NetworkFieldCheck,
  type NetworkObservation,
  networkChecks,
  networkConfigFromPlan,
  observeNavigation,
  type PredictedOutcome,
  predictHandshake,
  type TlsBound,
} from './session/network-check.js';
export {
  compareProbe,
  PROBE_EXPRESSION,
  type ProbeCheck,
  type ProbeClientHints,
  type ProbeValues,
  readBack,
  readBackInWorld,
} from './session/probe.js';
export {
  type BrowserLauncher,
  type BrowserProcess,
  type LaunchSpec,
  nodeLauncher,
  type ResourceContainer,
} from './session/process.js';
export {
  changedFieldMatcher,
  LIVE_METHODS,
  type RuntimeCommandDiff,
  runtimeCommandDiff,
} from './session/runtime.js';
export type * from './types.js';
