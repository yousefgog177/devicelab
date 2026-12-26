/**
 * @devicelab/lite: the lite-mode runtime (plans/05-lite-engine.md), phase L1 on jsdom. A browser environment inside
 * Node.js driven by the same resolved profile as full mode: navigator, screen and window metrics, matchMedia, Intl
 * defaults, WebGL values, a minimal Page API and an applied report in the ADR 0010 vocabulary; Date local time in
 * the profile time zone, a virtual clock, feature gating per browser version from compatibility data, stylesheet
 * `@media` evaluation, Sec-CH-UA* request headers, and device, permission, network and privacy APIs from the profile
 * (device-plan.ts, devices.ts).
 */
// Must load before jsdom: stylesheet media queries are evaluated by lite (media-hook.ts).
import './media-hook.js';

export const packageName = '@devicelab/lite';

export {
  ClientHintStore,
  clientHintValues,
  LOW_ENTROPY_HINTS,
  parseAcceptCh,
} from './client-hints.js';
export { type ClockInstallOptions, type LiteClock, VirtualClock } from './clock.js';
export {
  type BcdBrowser,
  type CompatTable,
  type CompatTarget,
  compareVersions,
  compatData,
  compatTable,
  compatTargetFor,
  type Support,
  supportAt,
} from './compat.js';
export {
  type GeolocationValues,
  type LiteApis,
  type MediaDeviceValues,
  PERMISSION_NAMES,
  type PermissionState,
  type PromptAnswer,
  type SensorValues,
} from './device-plan.js';
export { type DeviceLive, installDeviceApis, permissionState, privacyHeaders } from './devices.js';
export { type DomFixes, installDomFixes, parsePseudoAttributes } from './dom.js';
export { type FetchContext, installFetch, isLoopbackHost } from './fetch.js';
export { type FrameHost, type FrameInit, framesHookActive, setFrameHost } from './frames.js';
export { enableHtmlProcessingInstructions, htmlProcessingInstructionsActive } from './html-pi.js';
export {
  type InstallOptions,
  type InstallResult,
  installPlatform,
  type LiveWindow,
  type WindowState,
} from './install.js';
export { installIntlData, installIntlDefaults } from './intl.js';
export { bestAvailableLocale, intlDataFor, type LiteIntlData } from './intl-data.js';
export { evaluateMediaQuery, type MediaEnvironment, normalizeMediaQuery } from './media.js';
export { mediaHookActive } from './media-hook.js';
export type { ConsoleMessage, GotoOptions, LitePage, LiteResponse, OpenRequest } from './page.js';
export {
  acceptLanguageHeader,
  type DeriveOptions,
  derivePlatform,
  type EngineFamily,
  type LitePlanEntry,
  type LitePlatform,
  type UserAgentDataValues,
  type WebGLIdentity,
  type WebGLValues,
} from './platform.js';
export {
  type DeviceProbeSpec,
  liteDevicePermissionsProbe,
  liteDeviceProbe,
  liteProbe,
  type ProbeSpec,
} from './probe.js';
export {
  type BuildReportInput,
  buildReport,
  type FrameProbeObservation,
  type LiteAppliedReport,
  type LiteEngineInfo,
  type ProbeObservation,
  plannedEntries,
  sameValue,
} from './report.js';
export { isPotentiallyTrustworthy } from './secure-context.js';
export {
  createLiteSession,
  engineInfo,
  type LiteProfileInput,
  type LiteRuntimeUpdate,
  type LiteSession,
  type LiteSessionOptions,
} from './session.js';
export {
  auditSurface,
  cssDeclarationSupport,
  cssSelectorSupport,
  type GateResult,
  gateSurface,
  installCssSupports,
  type SurfaceKindCounts,
  type SurfaceReport,
} from './surface.js';
export { installZonedDate, localToUtc, type ZonedDateOptions, zoneOffset } from './time.js';
export { GL, installWebGL, type WebGLInstallOptions } from './webgl.js';
export {
  createWindowHandle,
  type HandleHolder,
  type HandleTarget,
  installWindowOps,
  type OpenFeatures,
  parseOpenFeatures,
  type WindowOps,
  type WindowOpsResult,
} from './windows.js';
