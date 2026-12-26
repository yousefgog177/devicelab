/**
 * devicelab: the package users install (plans/02 "Packages", plans/09 "The API").
 *
 * ```ts
 * import { defineConfig, launch } from 'devicelab';
 * const env = await launch('example-win11-edge-rtx5070ti-1440p', { dryRun: true });
 * console.log(env.plan.args, env.report().summary());
 * const lite = await launch('example-win11-edge-rtx5070ti-1440p', { engine: 'lite' });   // same members and report
 * ```
 */
export const packageName = 'devicelab';

export {
  defaultEvidenceDir,
  type EvidenceKey,
  type EvidenceQuery,
  EvidenceStore,
  EvidenceStoreError,
  type StoredEvidence,
} from '@devicelab/evidence';
/** Network read-back types (`Environment.verifyNetwork`), from @devicelab/full. */
export type {
  /** Keyboard input of a full-engine page (`FullPageHandle.keyboard`). */
  KeyStroke,
  NetworkCheckOptions,
  NetworkCheckResult,
  NetworkCheckTarget,
  NetworkFieldCheck,
  NetworkObservation,
  SessionKeyboard,
  TypingResult,
  TypingStep,
} from '@devicelab/full';
export {
  applyCaptureEvidence,
  type CaptureDocument,
  type CaptureEntryEffect,
  type CaptureOptions,
  type CaptureSummary,
  captureBrowserName,
  captureSessionGpu,
  compareSessionCapture,
  DEFAULT_KIT_DIR,
  reportFieldsFor,
  type SessionCaptureResult,
} from './capture.js';
export {
  type CdpTransport,
  type ClockMode,
  CONFIG_ENV,
  CONFIG_FILE_NAMES,
  CONFIG_KEYS,
  type ConfigLayer,
  type DeviceLabConfig,
  defineConfig,
  type EngineChoice,
  type EvidenceConfig,
  type FullEngineConfig,
  findConfigFile,
  type LiteEngineConfig,
  type LogLevel,
  loadConfigFile,
  type MediaDevicesMode,
  type ResolveConfigInput,
  type ResolvedConfig,
  type ResolvedConfigValues,
  resolveConfig,
} from './config.js';
export {
  type DeviceLabCode,
  DeviceLabError,
  type DocumentedCode,
  describeError,
  devicelabError,
  ERROR_CODES,
  ERROR_REFERENCE,
  ERRORS_DOCS_URL,
  type ErrorCode,
  type ErrorInfo,
  type ErrorReference,
  errorCode,
  errorDocsUrl,
  githubAnchor,
  isDeviceLabError,
  REASON_REFERENCE,
  type ReasonReference,
} from './errors.js';
export {
  type EvidenceSettings,
  evidenceSettings,
  fullEvidenceKey,
  liteEvidenceKey,
  SessionEvidence,
  type StoredEvidenceSummary,
} from './evidence.js';
export {
  type AnyEnvironment,
  type ContextProfile,
  type DeviceLabLaunchPlan,
  type Environment,
  type EnvironmentContext,
  type FullEngineHooks,
  type FullEnvironment,
  type FullLaunchOptions,
  type FullPageHandle,
  type LaunchOptions,
  type LiteEnvironment,
  type LiteLaunchOptions,
  type LitePageHandle,
  launch,
  type NewContextOptions,
  type PageHandle,
  type PerfLaunchOptions,
  parseHostGpu,
  selectEngine,
} from './launch.js';
export type { LiteLaunchSettings } from './lite.js';
export {
  type GpuPerfPrediction,
  type PerfApplied,
  type PerfAppliedSummary,
  type PerfHostFacts,
  type PerfHostOptions,
  type PerformancePlan,
  perfAppliedSummary,
  perfContainer,
  perfEvidence,
  perfHostFacts,
  perfReportEntries,
  planPerformance,
  profileResources,
} from './perf.js';
export {
  canonicalJson,
  closestIds,
  editDistance,
  type ProfileInput,
  type ProfileRefOptions,
  profileHash,
  profileNotFound,
  profileRepository,
  resolveProfileInput,
} from './profile-ref.js';
export {
  type AppliedReportDocument,
  type AppliedReportEntry,
  buildLiteReportDocument,
  buildReportDocument,
  type EngineSelection,
  type EntryBasis,
  type LiteReportInput,
  Report,
  type ReportDiff,
  type ReportInput,
  type ReportPhase,
  type ReportSummary,
  reasonText,
  reportBasis,
} from './report.js';
export { type RuntimeUpdateRecord, resolveRuntimeUpdate, UPDATABLE_FIELDS } from './runtime.js';
export { DEVICELAB_VERSION } from './version.js';
