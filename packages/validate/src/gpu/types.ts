/**
 * Types of the GPU capture-versus-profile comparison.
 *
 * - Inputs: the parts of a capture-kit capture (research/schemas/gpu-dataset-capture.schema.json), a dataset records
 *   file (gpu-dataset-record.schema.json) and a GPU profile in the field-path form compare.mjs reads, that the
 *   comparison uses. Inputs are not validated here; they are typed loosely and read defensively, as compare.mjs does.
 * - Output: {@link GpuCompareReport}, the TypeScript form of research/schemas/gpu-dataset-compare.schema.json
 *   (draft 2020-12). A report produced by this package validates against that schema unchanged.
 */

/** Dataset layers (gpu-dataset-record.schema.json `$defs/layer`). */
import type { Basis } from '@devicelab/schema';
export const GPU_LAYERS = ['A', 'B', 'render', 'C', 'D', 'E', 'meta'] as const;
export type GpuLayer = (typeof GPU_LAYERS)[number];

export const FIELD_STATUSES = ['match', 'mismatch', 'lower', 'missing', 'not-comparable'] as const;
export type FieldStatus = (typeof FIELD_STATUSES)[number];

export type Verdict = 'pass' | 'pass-host-limited' | 'fail';
export type Metric = 'exact' | 'set' | 'limit' | 'hash' | 'relative-error' | 'none';
export type LimitClass = 'max' | 'min' | 'alignment';
/** The dataset labels (ADR 10 basis, minus `authored` and `none`, which records never carry). */
export type ProvenanceLabel = Extract<Basis, 'measured' | 'public' | 'inferred'>;

// ---------------------------------------------------------------------------------------------------------------
// Capture (the fields the comparison reads)
// ---------------------------------------------------------------------------------------------------------------

export interface WebglContextCapture {
  available?: boolean;
  vendor?: unknown;
  renderer?: unknown;
  unmaskedVendor?: unknown;
  unmaskedRenderer?: unknown;
  version?: unknown;
  shadingLanguageVersion?: unknown;
  extensions?: unknown;
  params?: Record<string, unknown>;
  precision?: unknown;
  contextAttributes?: unknown;
  renderbufferSampleCounts?: unknown;
}

export interface WebgpuAdapterCapture {
  available?: boolean;
  info?: Record<string, unknown>;
  features?: unknown;
  limits?: Record<string, unknown>;
}

export interface NumericsCapture {
  functions?: {
    function?: string;
    outputSha256?: unknown;
    bitExactVsCorrectlyRounded?: unknown;
    inDomain?: unknown;
    /** Kit 0.2.x: NaN outputs inside the domain. */
    nanInDomain?: unknown;
    /** Kit 0.2.x per-range statistics (absent in kit 0.1.0 captures). */
    ranges?: unknown;
  }[];
  special?: unknown;
}

export interface SceneCapture {
  scene?: string;
  variant?: string;
  /** Kit 0.2.x: variant id; with `implementation` other than "kit-v0" it is part of the field key. */
  variantId?: string;
  implementation?: string;
  width?: unknown;
  height?: unknown;
  rgbaSha256?: unknown;
}

/**
 * One kit 0.3.0 DOM scene render (`renders.scenes[]` of a `run-cdp.mjs --scenes` capture). `key` is the dataset
 * field path `render.<scene>[.<variantId>]@<dpr>x[.<gpuPath>]` (no gpuPath suffix on the hardware path).
 */
export interface DomRenderCapture {
  key?: string;
  scene?: string;
  variantId?: string;
  implementation?: string;
  variant?: string;
  page?: string;
  pageSha256?: string;
  dpr?: number;
  zoom?: number;
  gpuPath?: string;
  width?: unknown;
  height?: unknown;
  rgbaSha256?: unknown;
  fonts?: { document?: { familyName?: string; postScriptName?: string }[] };
}

/** `renders` section of a kit 0.3.0 `run-cdp.mjs --scenes` capture (only what the comparison reads). */
export interface DomRendersCapture {
  kitVersion?: string;
  gpuPath?: string;
  selection?: string;
  scenes?: DomRenderCapture[];
  errors?: { key?: string; scene?: string; error?: string }[];
}

/** Kit-side result of one enforcement probe (COMPARE.md "Capture result format"). */
export interface ProbeCaptureResult {
  id: string;
  outcome?: ProbeOutcome;
  control?: ProbeOutcome;
}

/**
 * `metadata.host.gpu` of a kit 0.2.1 capture (gpu-dataset-capture.schema.json): the real host GPU from the native
 * registry/DXGI, the unprofiled session, or a preflight launch without the profile. Values are null when `source` is
 * `unavailable`.
 */
export interface CaptureHostGpu {
  source: 'native' | 'cdp-systeminfo-unprofiled' | 'cdp-systeminfo-preflight' | 'unavailable' | (string & {});
  sourceDetail?: string;
  pciVendor?: string | null;
  pciDevice?: string | null;
  subSysId?: string | null;
  revision?: number | null;
  driverVendor?: string | null;
  driverVersion?: string | null;
  name?: string | null;
  d3d11FeatureLevel?: string | null;
}

/** `metadata.profile` of a kit 0.2.1 capture: switch, record id and SHA-256 of the profile, never its path. */
export interface CaptureProfileInfo {
  /** `--envbuild-*` in captures made before the project was renamed to devicelab. */
  switch:
    | '--devicelab-profile'
    | '--devicelab-gpu-profile'
    | '--envbuild-profile'
    | '--envbuild-gpu-profile'
    | (string & {});
  recordId?: string | null;
  sha256?: string | null;
  sha256Of?: 'profile file bytes' | 'switch value' | (string & {});
  devicelabProfile?: number | null;
  /** The same, under its name before the project was renamed to devicelab. */
  envbuildProfile?: number | null;
  fieldCount?: number | null;
  backends?: { webgl?: string | null; webgpu?: string | null } | null;
  error?: string;
}

export interface CaptureDoc {
  captureId: string;
  kit?: { version?: string };
  metadata?: {
    capturedAt?: string;
    browser?: { name?: string; version?: string };
    launch?: { switches?: string[] };
    /** Kit 0.2.1: the capture host; `gpu` is the real host GPU from a source the profile cannot relabel. */
    host?: { gpu?: CaptureHostGpu };
    /** Kit 0.2.1: the devicelab profile the session was launched with (never its path). */
    profile?: CaptureProfileInfo;
    gpu?: {
      pciVendor?: string;
      pciDevice?: string;
      driverVersion?: string;
      subSysId?: unknown;
      revision?: unknown;
    };
    backend?: { angle?: string; webgpu?: string; skiaBackendType?: unknown; glImplementationParts?: unknown };
  };
  browserCapture?: {
    kitVersion?: string;
    layers?: {
      A?: {
        webgl1?: WebglContextCapture;
        webgl2?: WebglContextCapture;
        webgpu?: {
          default?: WebgpuAdapterCapture;
          lowPower?: WebgpuAdapterCapture;
          highPerformance?: WebgpuAdapterCapture;
          compatibility?: { available?: boolean; features?: unknown[] };
          wgslLanguageFeatures?: unknown;
          preferredCanvasFormat?: unknown;
        };
      };
      B?: { webgpu?: NumericsCapture; webgl?: NumericsCapture; webgpuFilterWeights?: unknown };
      pixels?: { scenes?: SceneCapture[] };
      D?: {
        webgpu?: {
          fmaThroughput?: { gflopsTimestamp?: number | null; gflopsWall?: number | null };
          copyBandwidth?: { gbps?: number };
        };
        webgl?: {
          blendFillRate?: { gpixps?: number };
          drawCallOverhead?: { usPerDraw?: number };
          shaderCompileLink?: { medianMs?: number };
        };
      };
      E?: Record<string, unknown>;
      enforcement?: { probes?: ProbeCaptureResult[] };
    };
  };
  /** Kit 0.3.0 DOM scene renders (`run-cdp.mjs --scenes`). */
  renders?: DomRendersCapture | null;
  systemInfo?: {
    devices?: { vendorId?: number; deviceId?: number; deviceString?: string }[];
    auxAttributes?: Record<string, unknown>;
    driverBugWorkarounds?: unknown;
    featureStatus?: unknown;
    videoDecoding?: unknown;
  };
  native?: {
    tools?: {
      vulkaninfo?: { devices?: { vendorID?: string; deviceID?: string; deviceName?: string }[] };
      nvidiaSmi?: { name?: string };
    };
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Dataset records (the fields the comparison and the hold-out read)
// ---------------------------------------------------------------------------------------------------------------

export interface DatasetConfidence {
  score?: number;
  band?: 'high' | 'medium' | 'low';
  basis?: string;
}

export interface DatasetRecordField {
  value: unknown;
  layer?: GpuLayer;
  provenance?: ProvenanceLabel;
  confidence?: DatasetConfidence;
  /** Inference rule id (inferred fields only). */
  method?: string;
  status?: string;
  basis?: string[];
  capture?: { reference?: boolean; captureIds?: string[]; [k: string]: unknown };
  validFor?: { backend?: string[]; browsers?: string[]; driverBranch?: string; os?: string[] };
  unit?: string;
}

export interface DatasetRecord {
  id: string;
  recordClass: string;
  anchor?: string;
  label: { text: string; reference?: boolean };
  subject: {
    name: string;
    pciVendor: string;
    pciDevice: string;
    pciDeviceAlternates?: string[];
    family: { id?: string; architecture: string; vendor?: string };
    [k: string]: unknown;
  };
  context: {
    browsers: string[];
    backends: { webgl?: string; webgpu?: string };
    driverBranch?: string;
    os?: string[];
  };
  fields: Record<string, DatasetRecordField>;
}

export interface DatasetRecordsFile {
  records: DatasetRecord[];
}

// ---------------------------------------------------------------------------------------------------------------
// GPU profile in field-path form (what compare.mjs calls the make-profile.mjs format)
// ---------------------------------------------------------------------------------------------------------------

/** Dataset label and confidence of one profile field, when the profile knows it (from its part's provenance map). */
export interface GpuFieldMeta {
  provenance?: ProvenanceLabel;
  confidence?: number;
  method?: string;
}

export interface GpuProfileFields {
  /** Dataset record id the profile was built from (`gpurec-...`). */
  record?: string | null;
  /** ANGLE and Dawn backends the profile's identity strings and limits apply to (`{webgl: 'd3d11', webgpu: 'd3d12'}`). */
  backends?: Record<string, string> | null;
  /** Dataset field path (`webgl2.params.MAX_SAMPLES`, `media.encodingInfo@edge`) to the value the session must report. */
  fields: Record<string, unknown>;
  /**
   * Extension over compare.mjs: label and confidence per field, used when no record field supplies them (profile-only
   * comparisons without a records file). compare.mjs ignores this key.
   */
  meta?: Record<string, GpuFieldMeta>;
}

export interface GpuCompareProfile {
  devicelabProfile?: unknown;
  gpu: GpuProfileFields;
}

// ---------------------------------------------------------------------------------------------------------------
// Report (research/schemas/gpu-dataset-compare.schema.json)
// ---------------------------------------------------------------------------------------------------------------

export type StatusCounts = Record<FieldStatus, number>;

export interface LayerScore {
  fields: number;
  gating: boolean;
  counts: StatusCounts;
  compared?: number;
  exactMatchRate?: number;
  matchOrLowerRate?: number;
  listFields?: number;
  jaccardMean?: number;
  jaccardMin?: number;
  hashFields?: number;
  hashEqualRate?: number;
  perfFields?: number;
  mape?: number;
  worstRelativeError?: number;
  worstField?: string;
}

export type LayerScores = Partial<Record<GpuLayer, LayerScore>>;

export interface GpuId {
  vendor: string | null;
  device: string | null;
  name: string | null;
  architecture: string | null;
  source: string;
}

export type PreconditionCheck =
  'webgl-backend' | 'webgpu-backend' | 'profile-switch' | 'browser-in-record-context' | 'host-gpu-known';

export interface Precondition {
  check: PreconditionCheck;
  ok: boolean;
  expected: string | null;
  actual: string | null;
  note?: string;
}

export interface FieldResult {
  path: string;
  layer: GpuLayer;
  scope: 'profile' | 'record';
  metric: Metric;
  limitClass?: LimitClass;
  status: FieldStatus;
  gating: boolean;
  informational?: string;
  provenance?: ProvenanceLabel;
  confidence?: number;
  profileDiffersFromRecord?: true;
  expected?: unknown;
  actual?: unknown;
  expectedHash?: string;
  actualHash?: string | null;
  jaccard?: number;
  missingItems?: unknown[];
  extraItems?: unknown[];
  orderDiffers?: true;
  differingKeys?: string[];
  relativeError?: number;
  hostLimit?: { confirmed: boolean; hostValue?: unknown };
  hostKept?: true;
  details?: { hostDependentDiffs?: string[] };
  reason?: string;
}

export type ProbeOutcomeKind =
  | 'gl-error'
  | 'compile-or-link-fails'
  | 'links'
  | 'value'
  | 'value-at-most'
  | 'exposed'
  | 'none-exposed'
  | 'reject'
  | 'resolve'
  | 'validation-error'
  | 'no-error'
  | 'hardware-refused'
  | 'hardware-refused-software-works';

export interface ProbeOutcome {
  kind: ProbeOutcomeKind;
  value?: unknown;
  reject?: string;
}

export interface EnforcementProbe {
  id: string;
  layer: 'A' | 'E';
  patch: string;
  api: 'webgl' | 'webgl2' | 'webgpu' | 'webcodecs';
  call: string;
  params: Record<string, unknown>;
  expect: ProbeOutcome;
  control?: { params: Record<string, unknown>; expect: ProbeOutcome };
  derivedFrom: string[];
  applicable?: false;
  reason?: string;
}

export interface ProbeResult {
  id: string;
  status: 'pass' | 'fail' | 'not-captured' | 'not-applicable';
  observed?: Record<string, unknown>;
}

export interface CaptureEnforcement {
  captured: boolean;
  planned: number;
  pass?: number;
  fail?: number;
  notCaptured?: number;
  notApplicable?: number;
  results?: ProbeResult[];
}

export interface CaptureResult {
  captureId: string;
  file: string | null;
  kitVersion: string | null;
  browser: { name: string | null; version: string | null };
  backend: { angle: string | null; webgpu: string | null };
  reportedGpu: { vendor: string | null; device: string | null; driverVersion: string | null };
  hostGpu: GpuId;
  sameModel: boolean | null;
  sameArchitecture: boolean | null;
  preconditions: Precondition[];
  counts: StatusCounts;
  scores: LayerScores;
  verdict: Verdict;
  enforcement: CaptureEnforcement;
  fields: FieldResult[];
}

export interface GpuCompareReport {
  $schema?: string;
  kind: 'gpu-dataset-compare';
  tool: 'gpu-dataset/compare';
  toolVersion: string;
  generated: string;
  expected: {
    source: 'profile' | 'record' | 'profile+record';
    profile?: {
      file: string | null;
      sha256: string | null;
      record: string | null;
      backends: Record<string, string> | null;
      fields: number;
    };
    record?: {
      file: string | null;
      id: string;
      recordClass: string;
      label: string;
      subject: { name: string; pciVendor: string; pciDevice: string; architecture: string };
    };
    profileGpu: GpuId;
    fields: number;
    byScope: { profile: number; record: number };
    inferredFields: number;
    droppedLowConfidence: string[];
  };
  options: {
    profileOnly: boolean;
    minConfidence: number;
    perfTolerance: number;
    baseline: string | null;
    hostGpu: string | null;
  };
  captures: CaptureResult[];
  aggregate: {
    captures: number;
    counts: StatusCounts;
    scores: LayerScores;
    verdict: Verdict;
    failingFields: string[];
    hostLimitedFields: string[];
  };
  enforcement: { planned: number; capturedIn: number; probes: EnforcementProbe[] };
}
