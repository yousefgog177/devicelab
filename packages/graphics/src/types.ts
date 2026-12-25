/**
 * Shared types of @devicelab/graphics.
 *
 * GPU parts are @devicelab/schema's `GpuPart` (research/schemas/gpu-dataset-part.schema.json). The aliases below name
 * the parts of it this package reads. Report statuses, reasons and bases are the schema's ADR 0010 vocabulary.
 */
import type {
  EngineFamily,
  GpuBackend,
  GpuProvenanceEntry,
  GpuDecisionData as SchemaGpuDecisionData,
  GpuPart as SchemaGpuPart,
  GpuPartData as SchemaGpuPartData,
  OsName as SchemaOsName,
  WebglBackendData,
  WebglIdentity,
  WebgpuFamilyData,
} from '@devicelab/schema';

/** Part backend keys (schema `GpuBackend`, gpu-dataset-part.schema.json `$defs.backend`). */
export type GpuBackendName = GpuBackend;
/** Browser engine families (schema `EngineFamily`, gpu-dataset-part.schema.json `$defs.family`). */
export type BrowserFamily = EngineFamily;

/** The ANGLE backend a Chromium session uses for WebGL (`--use-angle=` values, plus the part backend names). */
export type AngleBackend =
  'd3d11' | 'd3d11on12' | 'd3d11-warp' | 'd3d9' | 'vulkan' | 'swiftshader' | 'metal' | 'opengl' | 'gles';

/** Profile OS names (schema `OsName`) plus the hosts Chromium's GPU lists know (`fuchsia`). */
export type OsName = SchemaOsName | 'fuchsia';

export type { Basis, Reason, ReasonCode, ReportStatus } from '@devicelab/schema';
/** The three GPU fidelity tiers of gpu-identity-options section 8. */
export type GpuTier = 'identity' | 'native' | 'hardware';

export type WebglParamValue = number | boolean | string | number[] | null;

/** WebGL capabilities of one backend (schema `WebglBackendData`). */
export type WebglBackendCaps = WebglBackendData;

/** WebGL identity strings of one family and backend (schema `WebglIdentity`). */
export type WebglIdentityStrings = WebglIdentity;

/** WebGPU adapter info as the part stores it; the named keys are the ones this package reads. */
export interface GpuAdapterInfoValues {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
  subgroupMinSize?: number;
  subgroupMaxSize?: number;
  isFallbackAdapter?: boolean;
  [key: string]: unknown;
}

/** WebGPU values of one engine family (schema `WebgpuFamilyData`). */
export type WebGpuCaps = WebgpuFamilyData;

/** Chromium GPU decisions of one backend (schema `GpuDecisionData`). */
export type GpuDecisionData = SchemaGpuDecisionData;

/** A GPU part's provenance entry (schema `GpuProvenanceEntry`). */
export type ProvenanceEntry = GpuProvenanceEntry;

/** GPU part data (schema `GpuPartData`). */
export type GpuPartData = SchemaGpuPartData;

/** A GPU part (schema `GpuPart`). `meta.name` and `meta.context.driverBranch` are used as labelled fallbacks. */
export type GpuPart = SchemaGpuPart;

/** The driver a profile or host GPU runs. */
export interface DriverInfo {
  /** GPUInfo driver_vendor (`NVIDIA`, `Intel`, ...). Unknown when omitted. */
  vendor?: string;
  /** Windows driver version (`32.0.16.2147`) or the platform's equivalent. */
  version?: string;
  /** Driver date (`2026-11-03`), informational. */
  date?: string;
}

export interface OsInfo {
  name: OsName;
  /** Full OS version as Chromium reads it (Windows: major.minor.build.patch). */
  version?: string;
}

/** A value with where it came from, when it is not read straight from the data. */
export interface Labelled<T> {
  value: T;
  provenance: 'data' | 'measured' | 'derived' | 'inferred';
  basis?: string;
}
