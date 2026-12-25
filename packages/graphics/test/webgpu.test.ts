import { describe, expect, it } from 'vitest';
import {
  applyDawnLimitTiers,
  clampSet,
  clampWebGpuLimits,
  classifyLimitTiers,
  DAWN_CONSTANTS,
  limitClass,
  WEBGPU_TIER_DATA,
} from '../src/index.js';
import { exists, PART_IDS, part, readText } from './helpers.js';

const limitsOf = (id: (typeof PART_IDS)[number]) => {
  const l = part(id).data.webgpu?.chromium?.limits;
  if (!l) throw new Error(`${id} has no WebGPU limits`);
  return l;
};

/** An adapter's raw limits as Dawn's D3D12 backend might report them before tiering (illustrative values). */
const RAW_D3D12 = {
  maxComputeWorkgroupStorageSize: 32768,
  maxComputeInvocationsPerWorkgroup: 1024,
  maxComputeWorkgroupSizeX: 1024,
  maxComputeWorkgroupSizeY: 1024,
  maxComputeWorkgroupSizeZ: 64,
  maxComputeWorkgroupsPerDimension: 65535,
  maxStorageBufferBindingSize: 4294967295,
  maxBufferSize: 4294967295,
  maxDynamicUniformBuffersPerPipelineLayout: 12,
  maxDynamicStorageBuffersPerPipelineLayout: 8,
  maxSampledTexturesPerShaderStage: 1000000,
  maxSamplersPerShaderStage: 2048,
  maxStorageTexturesPerShaderStage: 1000000,
  maxStorageTexturesInFragmentStage: 1000000,
  maxStorageTexturesInVertexStage: 1000000,
  maxUniformBuffersPerShaderStage: 13,
  maxStorageBuffersPerShaderStage: 1000000,
  maxStorageBuffersInFragmentStage: 1000000,
  maxStorageBuffersInVertexStage: 1000000,
  maxColorAttachmentBytesPerSample: 128,
  maxInterStageShaderVariables: 31,
  maxTextureDimension1D: 16384,
  maxTextureDimension2D: 16384,
  maxTextureDimension3D: 2048,
  maxTextureArrayLayers: 2048,
  maxImmediateSize: 256,
  maxBindGroups: 4,
  maxBindGroupsPlusVertexBuffers: 24,
  maxBindingsPerBindGroup: 1000,
  maxUniformBufferBindingSize: 65536,
  minUniformBufferOffsetAlignment: 256,
  minStorageBufferOffsetAlignment: 32,
  maxVertexBuffers: 16,
  maxVertexAttributes: 32,
  maxVertexBufferArrayStride: 2048,
  maxColorAttachments: 8,
};

describe('Dawn limit tiers', () => {
  it('bundles every limit group of Limits.cpp', () => {
    expect(WEBGPU_TIER_DATA.groups.map((g) => g.group)).toEqual([
      'LIMITS_WORKGROUP_STORAGE_SIZE',
      'LIMITS_WORKGROUP_SIZE',
      'LIMITS_STORAGE_BUFFER_BINDING_SIZE',
      'LIMITS_MAX_BUFFER_SIZE',
      'LIMITS_RESOURCE_BINDINGS',
      'LIMITS_STORAGE_BUFFER_BINDINGS',
      'LIMITS_ATTACHMENTS',
      'LIMITS_INTER_STAGE_SHADER_VARIABLES',
      'LIMITS_TEXTURE_DIMENSIONS',
      'LIMITS_IMMEDIATE_SIZE',
      'LIMITS_OTHER',
    ]);
    expect(limitClass('minStorageBufferOffsetAlignment')).toBe('Alignment');
    expect(limitClass('maxBufferSize')).toBe('Maximum');
    expect(DAWN_CONSTANTS.kMaxImmediateDataBytes?.provenance).toBe('inferred');
  });

  it.runIf(exists('.cache/sources/webgpu-tiers/0538bada48babf48af3401c0a34706536fd46a3d/src_dawn_native_Limits.cpp'))(
    'tier values agree with Limits.cpp',
    () => {
      const src = readText(
        '.cache/sources/webgpu-tiers/0538bada48babf48af3401c0a34706536fd46a3d/src_dawn_native_Limits.cpp',
      );
      for (const g of WEBGPU_TIER_DATA.groups)
        for (const l of g.limits)
          expect(src, l.name).toMatch(new RegExp(`X\\(\\s*${l.scope},\\s*${l.class},\\s*${l.name},`));
    },
  );

  it('every part exposes exact tier values (what Chromium exposes with tiering on)', () => {
    for (const id of PART_IDS) {
      const groups = classifyLimitTiers(limitsOf(id));
      for (const g of groups) expect(g.exact, `${id} ${g.group}`).toBe(true);
      const byGroup = Object.fromEntries(groups.map((g) => [g.group, g.tier]));
      expect(byGroup).toMatchObject({
        LIMITS_WORKGROUP_STORAGE_SIZE: 'tier1',
        LIMITS_STORAGE_BUFFER_BINDING_SIZE: 'tier4',
        LIMITS_MAX_BUFFER_SIZE: 'tier2',
        LIMITS_RESOURCE_BINDINGS: 'tier2',
        LIMITS_STORAGE_BUFFER_BINDINGS: 'tier2',
        LIMITS_TEXTURE_DIMENSIONS: 'tier1',
        LIMITS_IMMEDIATE_SIZE: 'tier0',
      });
    }
  });

  it('applies tiers to raw limits and reports what was lowered', () => {
    const r = applyDawnLimitTiers(RAW_D3D12);
    const tier = Object.fromEntries(r.groups.map((g) => [g.group, g.tier]));
    expect(tier).toMatchObject({
      LIMITS_STORAGE_BUFFER_BINDING_SIZE: 'tier5',
      LIMITS_MAX_BUFFER_SIZE: 'tier3',
      LIMITS_RESOURCE_BINDINGS: 'tier2',
      LIMITS_INTER_STAGE_SHADER_VARIABLES: 'tier1',
    });
    expect(r.tieredLimits.maxSampledTexturesPerShaderStage).toBe(48);
    expect(r.tieredLimits.maxInterStageShaderVariables).toBe(28);
    expect(r.tieredLimits.maxImmediateSize).toBe(64);
    // NormalizeLimits: storage binding size <= maxBufferSize, aligned down to 4
    expect(r.tieredLimits.maxStorageBufferBindingSize).toBe(4294967292);
    expect(r.tieredLimits.minStorageBufferOffsetAlignment).toBe(256);
    expect(r.lowered.maxVertexAttributes).toEqual([32, 30]);
    expect(r.lowered.minStorageBufferOffsetAlignment).toEqual([32, 256]);
  });

  it('a weak adapter lands in tier0 / compat; a group with a missing limit is not classified', () => {
    const weak = {
      ...RAW_D3D12,
      maxComputeInvocationsPerWorkgroup: 256,
      maxComputeWorkgroupSizeX: 256,
      maxComputeWorkgroupSizeY: 256,
      maxColorAttachments: 4,
    };
    const r = applyDawnLimitTiers(weak);
    const t = Object.fromEntries(r.groups.map((g) => [g.group, g.tier]));
    expect(t.LIMITS_WORKGROUP_SIZE).toBe('tier0');
    expect(t.LIMITS_OTHER).toBe('compat');
    const { maxBufferSize: _drop, ...partial } = RAW_D3D12;
    expect(applyDawnLimitTiers(partial).groups.find((g) => g.group === 'LIMITS_MAX_BUFFER_SIZE')).toMatchObject({
      tier: 'unknown',
      missing: ['maxBufferSize'],
    });
  });
});

describe('clamp-only rule', () => {
  it('a profile equal to the host is unchanged', () => {
    const l = limitsOf('nvidia-rtx-5070-ti');
    const c = clampWebGpuLimits(limitsOf('nvidia-rtx-5060-ti'), l);
    expect(c.lowered).toEqual([]);
    expect(c.limits).toEqual(l);
  });

  it('never exceeds the host; lists what was lowered; alignment is raised', () => {
    const host = applyDawnLimitTiers({
      ...RAW_D3D12,
      maxSampledTexturesPerShaderStage: 16,
      maxBufferSize: 1073741824,
      maxStorageBufferBindingSize: 1073741824,
    }).tieredLimits;
    const profile = { ...limitsOf('nvidia-rtx-5070-ti'), minStorageBufferOffsetAlignment: 128 };
    const c = clampWebGpuLimits(profile, host);
    const lowered = Object.fromEntries(c.lowered.map((l) => [l.name, [l.profile, l.value]]));
    expect(lowered).toMatchObject({
      maxSampledTexturesPerShaderStage: [48, 16],
      maxBufferSize: [2147483648, 1073741824],
      maxStorageBufferBindingSize: [2147483644, 1073741824],
      minStorageBufferOffsetAlignment: [128, 256],
    });
    for (const [k, v] of Object.entries(c.limits)) {
      const h = host[k] ?? Number.NaN;
      if (limitClass(k) === 'Maximum') expect(v, k).toBeLessThanOrEqual(h);
      else expect(v, k).toBeGreaterThanOrEqual(h);
    }
    // the clamped set is still a tier set group by group
    const groups = classifyLimitTiers(c.limits).filter((g) => g.group === 'LIMITS_RESOURCE_BINDINGS');
    expect(groups[0]?.exact).toBe(true);
    expect(groups[0]?.tier).toBe('tier1');
  });

  it('limits the host lacks are reported, not invented', () => {
    const c = clampWebGpuLimits({ maxFoo: 4, maxBindGroups: 4 }, { maxBindGroups: 4, maxBar: 1 });
    expect(c.missingOnHost).toEqual(['maxFoo']);
    expect(c.hostOnly).toEqual(['maxBar']);
    expect(c.limits).toEqual({ maxBindGroups: 4 });
  });

  it('feature sets are intersected', () => {
    const host = part('nvidia-rtx-5070-ti').data.webgpu?.chromium?.features ?? [];
    const s = clampSet(['shader-f16', 'timestamp-query', 'texture-compression-astc'], host);
    expect(s.values).toEqual(['shader-f16', 'timestamp-query']);
    expect(s.removed).toEqual(['texture-compression-astc']);
    expect(s.hidden).toContain('subgroups');
  });
});
