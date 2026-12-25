/**
 * WebGPU limit tiers (Dawn Limits.cpp ApplyLimitTiers, bundled from research/hardware/webgpu-tiers.json) and the
 * clamp-only rule for profile values (gpu-identity-options section 5.4: a reported value may never exceed the host's).
 */
import type { DawnLimitGroup, DawnTierValue } from './data-types.js';
import { WEBGPU_TIERS } from './generated/webgpu-tiers.js';
import { difference, sortUnique } from './util.js';

export type LimitClass = 'Maximum' | 'Alignment';

/**
 * Values of Dawn constants that appear symbolically in the tier table. kMaxImmediateDataBytes (src/dawn/common/
 * Constants.h) is not in the source cache: 64 is inferred from the measured RTX 5070 Ti (D3D12 adapter, whose root
 * constants allow far more, reports maxImmediateSize 64 after NormalizeLimits clamps it to this constant).
 */
export const DAWN_CONSTANTS: Readonly<Record<string, { value: number; provenance: 'inferred'; basis: string }>> = {
  kMaxImmediateDataBytes: {
    value: 64,
    provenance: 'inferred',
    basis:
      'measured maxImmediateSize = 64 on a D3D12 adapter (RTX 5070 Ti pilot), which NormalizeLimits clamps to kMaxImmediateDataBytes',
  },
};

export const WEBGPU_TIER_DATA = WEBGPU_TIERS;

function tierValue(v: DawnTierValue | undefined, constants: Record<string, number>): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'number') return v;
  return constants[v.symbolic] ?? DAWN_CONSTANTS[v.symbolic]?.value;
}

const LIMIT_INDEX = new Map<string, { group: DawnLimitGroup; cls: LimitClass; scope: 'v1' | 'compat' }>();
for (const g of WEBGPU_TIERS.groups)
  for (const l of g.limits) LIMIT_INDEX.set(l.name, { group: g, cls: l.class, scope: l.scope });

/** `Alignment` limits are better when smaller (min*OffsetAlignment); every other limit is better when larger. */
export function limitClass(name: string): LimitClass {
  return LIMIT_INDEX.get(name)?.cls ?? (/^min.*Alignment$/.test(name) ? 'Alignment' : 'Maximum');
}

/** CheckLimit<Class>::IsBetter(a, b): a is strictly better than b. */
export const isBetter = (cls: LimitClass, a: number, b: number): boolean => (cls === 'Alignment' ? a < b : a > b);

export interface GroupTier {
  group: string;
  /** Highest tier every limit of the group meets (`compat`, `tier0`, ...), or `below-compat`. */
  tier: string;
  /** Tier index in the group's tier list (0 = compat), -1 below compat. */
  index: number;
  /** Limits of the group absent from the input (treated as unknown: the group is not classified). */
  missing: string[];
  /** True when the input values equal the tier's values exactly (what Chromium exposes with tiering on). */
  exact: boolean;
}

export interface TierResult {
  groups: GroupTier[];
  /** The input limits after Dawn's tiering and the NormalizeLimits dependencies (what Chromium exposes). */
  tieredLimits: Record<string, number>;
  /** Limits the tiering lowered: name -> [raw, tiered]. */
  lowered: Record<string, [number, number]>;
  /** Input names that no tier group covers (passed through unchanged). */
  untiered: string[];
}

/**
 * Classifies raw adapter limits into Dawn's tiers and applies them, exactly as ApplyLimitTiers walks the groups:
 * from the highest tier down, the first tier whose every value the adapter meets (Maximum: >=, Alignment: <=) wins
 * and each limit is clamped to it. NormalizeLimits' dependent clamps follow (storage / uniform binding size <=
 * maxBufferSize, compat per-stage counts <= per-shader-stage counts). Groups with a missing limit are left as is.
 */
export function applyDawnLimitTiers(raw: Record<string, number>, constants: Record<string, number> = {}): TierResult {
  const out: Record<string, number> = { ...raw };
  const groups: GroupTier[] = [];
  for (const g of WEBGPU_TIERS.groups) {
    const missing = g.limits.filter((l) => raw[l.name] === undefined).map((l) => l.name);
    if (missing.length) {
      groups.push({ group: g.group, tier: 'unknown', index: -1, missing, exact: false });
      continue;
    }
    // X_EACH_GROUP / X_CHECK_BETTER_AND_CLAMP: walk tiers from the top; within a tier, limits before the first one
    // the tier beats are already clamped to it (harmless for monotonic tiers, and kept for exactness below compat).
    let index = -1;
    for (let i = g.tiers.length - 1; i >= 0 && index < 0; i--) {
      const tier = g.tiers[i] ?? '';
      let failed = false;
      for (const l of g.limits) {
        const tv = tierValue(l.values[tier], constants);
        const cur = out[l.name] ?? 0;
        if (tv === undefined || isBetter(l.class, tv, cur)) {
          failed = true;
          break;
        }
        if (tv !== cur) out[l.name] = tv;
      }
      if (!failed) index = i;
    }
    const tier = index >= 0 ? (g.tiers[index] ?? '') : 'below-compat';
    const exact = index >= 0 && g.limits.every((l) => raw[l.name] === tierValue(l.values[tier], constants));
    groups.push({ group: g.group, tier, index, missing, exact });
  }
  normalizeDependentLimits(out);
  const lowered: Record<string, [number, number]> = {};
  for (const [k, v] of Object.entries(raw)) {
    const t = out[k];
    if (t !== undefined && t !== v) lowered[k] = [v, t];
  }
  return {
    groups,
    tieredLimits: out,
    lowered,
    untiered: Object.keys(raw)
      .filter((k) => !LIMIT_INDEX.has(k))
      .sort(),
  };
}

/** The dependent-limit part of Dawn NormalizeLimits (the constant clamps are not modelled). */
function normalizeDependentLimits(l: Record<string, number>): void {
  const min = (a: string, b: string) => {
    const x = l[a];
    const y = l[b];
    if (x !== undefined && y !== undefined && y < x) l[a] = y;
  };
  min('maxStorageBuffersInVertexStage', 'maxStorageBuffersPerShaderStage');
  min('maxStorageTexturesInVertexStage', 'maxStorageTexturesPerShaderStage');
  min('maxStorageBuffersInFragmentStage', 'maxStorageBuffersPerShaderStage');
  min('maxStorageTexturesInFragmentStage', 'maxStorageTexturesPerShaderStage');
  const sbbs = l.maxStorageBufferBindingSize;
  const mbs = l.maxBufferSize;
  if (sbbs !== undefined && mbs !== undefined) l.maxStorageBufferBindingSize = Math.floor(Math.min(sbbs, mbs) / 4) * 4;
  min('maxUniformBufferBindingSize', 'maxBufferSize');
}

/**
 * Which tier each group of an already web-exposed limit set sits in. With tiering on (Chromium's default), every
 * group of a valid profile is `exact`; a non-exact group means the values are not what Chromium can expose.
 */
export function classifyLimitTiers(
  limits: Record<string, number>,
  constants: Record<string, number> = {},
): GroupTier[] {
  return applyDawnLimitTiers(limits, constants).groups;
}

export interface LoweredLimit {
  name: string;
  profile: number;
  host: number;
  /** The value reported after clamping (the host's). */
  value: number;
  cls: LimitClass;
}

export interface ClampResult {
  /** The profile limits with every value capped at the host's (Maximum: min, Alignment: max). */
  limits: Record<string, number>;
  /** Profile values that exceeded the host's and were lowered. */
  lowered: LoweredLimit[];
  /** Profile limits the host does not report at all (kept out of `limits`). */
  missingOnHost: string[];
  /** Limits the host reports but the profile does not (the host value stays). */
  hostOnly: string[];
}

/**
 * Clamp-only rule: a profile limit may never exceed the host's. For tier values the result stays a tier value,
 * because tiers are monotonic per limit and the per-limit minimum of two tier vectors is the lower tier's vector.
 */
export function clampWebGpuLimits(profile: Record<string, number>, host: Record<string, number>): ClampResult {
  const limits: Record<string, number> = {};
  const lowered: LoweredLimit[] = [];
  const missingOnHost: string[] = [];
  for (const [name, p] of Object.entries(profile)) {
    const h = host[name];
    if (h === undefined) {
      missingOnHost.push(name);
      continue;
    }
    const cls = limitClass(name);
    if (isBetter(cls, p, h)) {
      limits[name] = h;
      lowered.push({ name, profile: p, host: h, value: h, cls });
    } else limits[name] = p;
  }
  return {
    limits,
    lowered,
    missingOnHost: missingOnHost.sort(),
    hostOnly: Object.keys(host)
      .filter((k) => profile[k] === undefined)
      .sort(),
  };
}

export interface SetClampResult {
  /** Profile entries the host has (the reported set). */
  values: string[];
  /** Profile entries the host lacks: they cannot be offered and are dropped. */
  removed: string[];
  /** Host entries the profile lacks: hidden from the page. */
  hidden: string[];
}

/** Intersection rule for WebGPU features, WGSL language features and WebGL extensions. */
export function clampSet(profile: readonly string[], host: readonly string[]): SetClampResult {
  return {
    values: sortUnique(profile.filter((f) => host.includes(f))),
    removed: sortUnique(difference(profile, host)),
    hidden: sortUnique(difference(host, profile)),
  };
}
