/**
 * ANGLE D3D11 feature conditions that depend on the GPU (vendor, device family, driver version, feature level): a port
 * of InitializeFeatures / InitializeFrontendFeatures in src/libANGLE/renderer/d3d/d3d11/renderer11_utils.cpp at the
 * bundled ANGLE revision. Conditions that depend only on device capabilities the profile does not carry
 * (selectViewInGeometryShader: VPAndRTArrayIndexFromAnyShaderFeedingRasterizer) or are constant are left out: they
 * follow the host and need no switch.
 *
 * Only the D3D11 backend is modelled here; Vulkan and GL conditions are evaluated by src/angle-backends.ts. Metal
 * feature conditions are not bundled, so Metal plans carry no ANGLE switches and say so.
 */
import { ANGLE_DATA } from './generated/angle.js';
import { requireId } from './util.js';

export interface AngleD3D11Subject {
  vendorId: number | string;
  deviceId: number | string;
  /** Windows driver version a.b.c.d (DXGI UMD version). Unknown -> driver-version conditions are reported open. */
  driverVersion?: string;
  /** D3D feature level `12_1` / `12.1`. Default 11_0 or higher. */
  featureLevel?: string;
}

export interface AngleFeatureState {
  name: string;
  enabled: boolean;
  /** Which ANGLE feature set the name belongs to (only `d3d` names are checked against FeaturesD3D_autogen.h). */
  set: 'd3d' | 'frontend';
  /** Condition as written in ANGLE. */
  condition: string;
}

const IS = {
  nvidia: (v: number) => v === 0x10de,
  intel: (v: number) => v === 0x8086,
  amd: (v: number) => v === 0x1002,
  qualcomm: (v: number) => v === 0x5143 || v === 0x4d4f4351,
};

const inTable = (table: string, device: number): boolean =>
  (ANGLE_DATA.intelDeviceTables[table] ?? []).some((d) => Number.parseInt(d, 16) === device);

type Triple = [number, number, number];
const cmp = (a: Triple, b: Triple): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * The DXGI driver version as a LARGE_INTEGER: HighPart = (a << 16) | b, LowPart = (c << 16) | d. ANGLE's
 * GetIntelDriverVersion and the NVIDIA check both read (HIWORD(LowPart), LOWORD(LowPart)) = (c, d).
 */
function lowPartTriple(driverVersion: string | undefined): Triple | undefined {
  if (!driverVersion) return undefined;
  const parts = driverVersion.split('.').map((x) => Number.parseInt(x, 10));
  if (parts.length !== 4 || parts.some((x) => Number.isNaN(x))) return undefined;
  return [parts[2] ?? 0, parts[3] ?? 0, 0];
}

/**
 * State of each GPU-dependent ANGLE D3D11 feature for a subject. Throws for a feature level below 10_0.
 */
export function angleD3D11Features(s: AngleD3D11Subject): AngleFeatureState[] {
  const vendor = requireId(s.vendorId, 'vendorId');
  const device = requireId(s.deviceId, 'deviceId');
  const isNvidia = IS.nvidia(vendor);
  const isIntel = IS.intel(vendor);
  const isAMD = IS.amd(vendor);
  const isQualcomm = IS.qualcomm(vendor);
  const isSkylake = isIntel && inTable('Skylake', device);
  const isBroadwell = isIntel && inTable('Broadwell', device);
  const isHaswell = isIntel && inTable('Haswell', device);
  const isIvyBridge = isIntel && inTable('IvyBridge', device);
  const driver = lowPartTriple(s.driverVersion);
  const caps: Triple = isIntel ? (driver ?? [0, 0, 0]) : [0, 0, 0];
  const between = (lo: Triple, hi: Triple) => cmp(caps, lo) >= 0 && cmp(caps, hi) < 0;
  const fl = (s.featureLevel ?? '11_0').replace('.', '_');
  const fl101OrAbove = !['10_0', '9_3', '9_2', '9_1'].includes(fl);

  const out: AngleFeatureState[] = [];
  const d3d = (name: string, enabled: boolean, condition: string) => out.push({ name, enabled, set: 'd3d', condition });

  if (isNvidia)
    d3d(
      'depthStencilBlitExtraCopy',
      driver ? cmp(driver, [13, 6881, 0]) < 0 : true,
      'isNvidia && (driver version (HIWORD, LOWORD of LowPart) < 13.6881, or no valid driver version)',
    );
  else d3d('depthStencilBlitExtraCopy', false, 'isNvidia && ...');
  d3d('flushAfterEndingTransformFeedback', isNvidia, 'isNvidia');
  d3d('getDimensionsIgnoresBaseLevel', isNvidia, 'isNvidia');
  d3d('skipVSConstantRegisterZero', isNvidia, 'isNvidia');
  d3d('preAddTexelFetchOffsets', isIntel, 'isIntel');
  d3d('useSystemMemoryForConstantBuffers', isIntel, 'isIntel');
  d3d(
    'callClearTwice',
    isIntel && isSkylake && between([16, 0, 0], [16, 4771, 0]),
    'isIntel && isSkylake && 16.0 <= capsVersion < 16.4771',
  );
  d3d(
    'emulateIsnanFloat',
    isIntel && isSkylake && between([16, 0, 0], [16, 4542, 0]),
    'isIntel && isSkylake && 16.0 <= capsVersion < 16.4542',
  );
  d3d(
    'rewriteUnaryMinusOperator',
    isIntel && (isBroadwell || isHaswell) && between([15, 0, 0], [15, 4624, 0]),
    'isIntel && (isBroadwell || isHaswell) && 15.0 <= capsVersion < 15.4624',
  );
  d3d(
    'addMockTextureNoRenderTarget',
    isIntel && between([16, 0, 0], [16, 4815, 0]),
    'isIntel && 16.0 <= capsVersion < 16.4815',
  );
  d3d(
    'setDataFasterThanImageUpload',
    !(isIvyBridge || isBroadwell || isHaswell),
    '!(isIvyBridge || isBroadwell || isHaswell)',
  );
  d3d(
    'disableB5G6R5Support',
    (isIntel && between([15, 0, 0], [15, 4539, 0])) || isAMD,
    '(isIntel && 15.0 <= capsVersion < 15.4539) || isAMD',
  );
  d3d('emulateTinyStencilTextures', isAMD && fl101OrAbove, 'isAMD && featureLevel >= 10_1');
  d3d('allowClearForRobustResourceInit', !isQualcomm, '!isQualcomm');
  out.push({ name: 'forceDepthAttachmentInitOnClear', enabled: isAMD, set: 'frontend', condition: 'isAMD' });
  return out;
}

export interface AngleFeatureDiff {
  /** Features the profile GPU has on and the host has off: `--enable-angle-features`. */
  enable: string[];
  /** Features the host has on and the profile GPU has off: `--disable-angle-features`. */
  disable: string[];
  /** Whether a driver-version condition could not be evaluated (unknown driver version on an Intel / NVIDIA GPU). */
  driverVersionUnknown: boolean;
}

/** ANGLE feature overrides that make the host's D3D11 renderer take the profile GPU's vendor-keyed paths. */
export function angleD3D11FeatureDiff(profile: AngleD3D11Subject, host: AngleD3D11Subject): AngleFeatureDiff {
  const p = angleD3D11Features(profile);
  const h = new Map(angleD3D11Features(host).map((f) => [f.name, f.enabled]));
  const enable: string[] = [];
  const disable: string[] = [];
  for (const f of p) {
    const hostOn = h.get(f.name) ?? false;
    if (f.enabled && !hostOn) enable.push(f.name);
    if (!f.enabled && hostOn) disable.push(f.name);
  }
  const needsDriver = (s: AngleD3D11Subject) => {
    const v = requireId(s.vendorId, 'vendorId');
    return (IS.intel(v) || IS.nvidia(v)) && !lowPartTriple(s.driverVersion);
  };
  return {
    enable: enable.sort(),
    disable: disable.sort(),
    driverVersionUnknown: needsDriver(profile) || needsDriver(host),
  };
}

/** Every ANGLE D3D feature name the port can emit is declared in FeaturesD3D_autogen.h (checked in the tests). */
export const ANGLE_D3D_FEATURE_NAMES: readonly string[] = ANGLE_DATA.d3dFeatureNames;
