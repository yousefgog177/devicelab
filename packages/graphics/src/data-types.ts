/**
 * Types of the data that scripts/bundle-data.mjs copies into src/generated/. The generated modules cast their
 * literal to these types; the bundler checks the shapes the code relies on (condition keys, feature types).
 */

// ---------------------------------------------------------------------------------------------------------------
// Chromium gpu/config lists (software_rendering_list.json, gpu_driver_bug_list.json)

export interface ListVersion {
  op: '=' | '<' | '<=' | '>' | '>=' | 'any' | 'between';
  value?: string;
  value2?: string;
  style?: 'lexical' | 'numerical';
  schema?: 'intel_driver' | 'nvidia_driver';
  comment?: string;
  comment2?: string;
}

export type ListOsType = 'win' | 'macosx' | 'linux' | 'chromeos' | 'android' | 'fuchsia' | 'any';

/** One condition set: an entry's own conditions or one of its exceptions (GpuControlList::Conditions). */
export interface ListConditions {
  os?: { type: ListOsType; version?: ListVersion; comment?: string };
  vendor_id?: string;
  device_id?: string[];
  device_revision?: string[];
  multi_gpu_category?: 'primary' | 'secondary' | 'active' | 'any' | 'npu';
  multi_gpu_style?: 'optimus' | 'amd_switchable' | 'amd_switchable_discrete' | 'amd_switchable_integrated';
  driver_vendor?: string;
  driver_version?: ListVersion;
  gl_type?: 'gl' | 'gles' | 'angle_gl' | 'angle_gles' | 'angle_vulkan';
  gl_version?: ListVersion;
  gl_version_string?: string;
  gl_vendor?: string;
  gl_renderer?: string;
  gl_extensions?: string;
  gl_reset_notification_strategy?: string;
  direct_rendering_version?: ListVersion;
  in_process_gpu?: boolean;
  pixel_shader_version?: ListVersion;
  intel_gpu_series?: string[];
  intel_gpu_generation?: ListVersion;
  d3d11_feature_level?: ListVersion;
  gpu_count?: ListVersion;
  subpixel_font_rendering?: 'supported' | 'unsupported';
  machine_model_name?: string[];
  machine_model_version?: ListVersion;
  comment?: string | string[];
}

export type ListFeature = string | { exceptions?: string[] };

export interface ListEntry extends ListConditions {
  id: number;
  description?: string;
  cr_bugs?: number[];
  webkit_bugs?: number[];
  features?: ListFeature[];
  exceptions?: ListConditions[];
  test_group?: number;
  driver_update_url?: string;
  disabled_extensions?: string[];
  disabled_webgl_extensions?: string[];
}

export interface ControlList {
  name: string;
  /** Path of the list in chromium/src. */
  file: string;
  entries: ListEntry[];
  /** 1-based line of each entry's `"id"` in the source file, keyed by entry id. */
  entryLines: Record<string, number>;
}

export interface ChromiumGpuListBundle {
  /** Chromium tag the lists were taken from, e.g. `159.0.8154.112`. */
  tag: string;
  /** GPU feature types (lower case, without GPU_FEATURE_TYPE_), from ComputeGpuFeatureInfo in gpu_util.cc. */
  featureTypes: string[];
  /** Every workaround name the driver-bug list uses (each is accepted as a command-line switch). */
  workaroundNames: string[];
  /** Line numbers of the C++ functions the port follows (gpu_control_list.cc, gpu_util.cc, device_perf_info.h). */
  anchors: Record<string, number>;
  softwareRenderingList: ControlList;
  gpuDriverBugList: ControlList;
}

// ---------------------------------------------------------------------------------------------------------------
// Dawn gpu_info.json

export interface DawnArchitecture {
  name: string;
  deviceIds: string[];
}
export interface DawnDeviceSet {
  mask?: string;
  internal?: boolean;
  architectures: DawnArchitecture[];
}
export interface DawnVendor {
  name: string;
  nameOverride?: string;
  id: string;
  deviceSets: DawnDeviceSet[];
}
export interface DawnGpuInfoBundle {
  revision: string;
  vendors: DawnVendor[];
}

// ---------------------------------------------------------------------------------------------------------------
// WebGPU limit tiers (Dawn Limits.cpp via research/hardware/webgpu-tiers.json)

export type DawnTierValue = number | { symbolic: string };
export interface DawnTieredLimit {
  name: string;
  /** `Maximum`: larger is better. `Alignment`: smaller is better. */
  class: 'Maximum' | 'Alignment';
  /** `v1` core limit or `compat` (compatibility-mode limit). */
  scope: 'v1' | 'compat';
  values: Record<string, DawnTierValue>;
}
export interface DawnLimitGroup {
  group: string;
  /** Tier names from lowest to highest: `compat`, `tier0`, `tier1`, ... */
  tiers: string[];
  limits: DawnTieredLimit[];
  sourceLines: string;
}
export interface WebGpuTierBundle {
  revision: string;
  groups: DawnLimitGroup[];
  rule: string;
}

// ---------------------------------------------------------------------------------------------------------------
// ANGLE identity formats and tables

export interface IdentityFormat {
  id: string;
  family: 'chromium' | 'gecko' | 'webkit';
  backend?: string;
  os?: string;
  applies?: string;
  template: string;
  rules: string[];
  confirmedOnDevHost?: string;
  status?: string;
  review: string;
}
export interface AngleBundle {
  revision: string;
  /** ANGLE GetVendorString() names keyed by ANGLE's VENDOR_ID_* symbol. */
  vendorNames: Record<string, string>;
  formats: IdentityFormat[];
  /** Device id tables from ANGLE driver_utils.cpp (lower-case hex), keyed by table name (`Skylake`, ...). */
  intelDeviceTables: Record<string, string[]>;
  /** Feature names declared in FeaturesD3D_autogen.h (valid `--enable/--disable-angle-features` names on D3D). */
  d3dFeatureNames: string[];
  initializeFeaturesLine: number;
}

export interface BundledSource {
  key: string;
  cachePath: string;
  repo: string;
  path: string;
  revision: string;
  sha256: string;
}

/** One statement of an ANGLE backend's feature-init function (scripts/angle-backends.mjs). */
export interface AngleBackendStatement {
  kind: 'feature' | 'def';
  /** Feature name (`feature`) or local bool name (`def`). */
  name: string;
  /** The C++ condition / initializer, whitespace-normalized. */
  expr: string;
  /** 1-based line in the source file. */
  line: number;
  /** Enclosing if / else conditions, outermost first (`<...>` for an opaque for / while / switch block). */
  guards?: string[];
}
export interface AngleBackendSource {
  file: string;
  sha256: string;
  functionLine: number;
  statements: AngleBackendStatement[];
  featureNames: string[];
}
export interface AngleBackendBundle {
  revision: string;
  vulkan: AngleBackendSource;
  gl: AngleBackendSource;
}
