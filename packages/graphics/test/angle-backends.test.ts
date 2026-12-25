import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ANGLE_GL_FEATURE_NAMES,
  ANGLE_VK_FEATURE_NAMES,
  type AngleBackendSubject,
  angleBackendFeatureDiff,
  angleGlFeatures,
  angleVulkanFeatures,
  type GpuSubject,
  planIdentityTier,
} from '../src/index.js';
import { PILOT, part, relabel } from './helpers.js';

const vk = (s: AngleBackendSubject) => new Map(angleVulkanFeatures(s).map((f) => [f.name, f]));
const status = (s: AngleBackendSubject, name: string) => vk(s).get(name)?.status;

const NV: AngleBackendSubject = {
  vendorId: '0x10de',
  deviceId: '0x2c05',
  os: 'windows',
  driverVersion: '552.44.0',
  driverId: 'NVIDIA_PROPRIETARY',
};
const AMD: AngleBackendSubject = {
  vendorId: '0x1002',
  deviceId: '0x744c',
  os: 'windows',
  driverVersion: '2.0.200',
  driverId: 'AMD_PROPRIETARY',
};
const INTEL_LINUX: AngleBackendSubject = {
  vendorId: '0x8086',
  deviceId: '0x9a49',
  os: 'linux',
  driverVersion: '24.1.0',
  driverId: 'INTEL_OPEN_SOURCE_MESA',
};
const QCOM: AngleBackendSubject = {
  vendorId: '0x5143',
  deviceId: '0x43050a01',
  os: 'android',
  driverVersion: '512.700.0',
  driverId: 'QUALCOMM_PROPRIETARY',
};

describe('ANGLE Vulkan feature conditions (vk_renderer.cpp Renderer::initFeatures)', () => {
  it('NVIDIA: driver-version windows from the source', () => {
    // clampPointSize: isNvidia && driverVersion < VersionTriple(IsWindows() ? 430 : 421, 0, 0)
    expect(status(NV, 'clampPointSize')).toBe('disabled');
    expect(status({ ...NV, driverVersion: '425.31.0' }, 'clampPointSize')).toBe('enabled');
    expect(status({ ...NV, os: 'linux', driverVersion: '425.31.0' }, 'clampPointSize')).toBe('disabled');
    // avoidOpSelectWithMismatchingRelaxedPrecision: isNvidia && 535 <= driverVersion < 552
    expect(status(NV, 'avoidOpSelectWithMismatchingRelaxedPrecision')).toBe('disabled');
    expect(status({ ...NV, driverVersion: '546.17.0' }, 'avoidOpSelectWithMismatchingRelaxedPrecision')).toBe(
      'enabled',
    );
    // preferAggregateBarrierCalls: isImmediateModeRenderer
    expect(status(NV, 'preferAggregateBarrierCalls')).toBe('enabled');
    const f = vk(NV).get('clampPointSize');
    expect(f?.source).toMatch(/^vk_renderer\.cpp:\d+$/);
    expect(f?.condition).toContain('isNvidia');
  });

  it('AMD: vendor and #if ANGLE_PLATFORM_WINDOWS conditions', () => {
    // padBuffersToMaxVertexAttribStride: isAMD || isSamsung
    expect(status(AMD, 'padBuffersToMaxVertexAttribStride')).toBe('enabled');
    expect(status(NV, 'padBuffersToMaxVertexAttribStride')).toBe('disabled');
    // forceDisableFullScreenExclusive (Windows only): isAMD && driverVersion < VersionTriple(2, 0, 262)
    expect(status(AMD, 'forceDisableFullScreenExclusive')).toBe('enabled');
    expect(status({ ...AMD, driverVersion: '2.0.300' }, 'forceDisableFullScreenExclusive')).toBe('disabled');
    expect(vk(AMD).get('forceDisableFullScreenExclusive')?.condition).toContain('defined(ANGLE_PLATFORM_WINDOWS)');
    expect(status({ ...AMD, os: 'linux' }, 'forceDisableFullScreenExclusive')).toBeUndefined();
  });

  it('Intel: OS-keyed and device-table conditions', () => {
    // wrapSwitchInIfTrue: isIntel && IsLinux()
    expect(status(INTEL_LINUX, 'wrapSwitchInIfTrue')).toBe('enabled');
    expect(status({ ...INTEL_LINUX, os: 'windows' }, 'wrapSwitchInIfTrue')).toBe('disabled');
    // preferCachedNoncoherentForDynamicStreamBufferUsage: IsMeteorLake(deviceID) (driver_utils.cpp table)
    expect(status(INTEL_LINUX, 'preferCachedNoncoherentForDynamicStreamBufferUsage')).toBe('disabled');
    expect(status({ ...INTEL_LINUX, deviceId: '0x7d55' }, 'preferCachedNoncoherentForDynamicStreamBufferUsage')).toBe(
      'enabled',
    );
  });

  it('Qualcomm: proprietary-driver and driver-version conditions', () => {
    // forceD16TexFilter: IsAndroid() && isQualcommProprietary
    expect(status(QCOM, 'forceD16TexFilter')).toBe('enabled');
    expect(status({ ...QCOM, driverId: 'MESA_TURNIP' }, 'forceD16TexFilter')).toBe('disabled');
    // preferDrawClearOverVkCmdClearAttachments: isQualcommProprietary && driverVersion < VersionTriple(512, 762, 12)
    expect(status(QCOM, 'preferDrawClearOverVkCmdClearAttachments')).toBe('enabled');
    expect(status({ ...QCOM, driverVersion: '512.800.0' }, 'preferDrawClearOverVkCmdClearAttachments')).toBe(
      'disabled',
    );
  });

  it('reports conditions the profile cannot decide as conditional, naming the missing input', () => {
    const { driverVersion: _v, ...noVersion } = NV;
    const cps = vk(noVersion).get('clampPointSize');
    expect(cps).toMatchObject({ status: 'conditional', missing: ['driverVersion'] });
    const { driverId: _d, ...noDriverId } = QCOM;
    expect(vk(noDriverId).get('forceD16TexFilter')?.status).toBe('conditional');
    expect(vk(noDriverId).get('forceD16TexFilter')?.missing.join()).toContain('driverId');
    // Extension-dependent conditions are not guessed.
    const eds3 = vk(NV).get('supportsExtendedDynamicState3');
    expect(eds3?.status).toBe('conditional');
    expect(eds3?.missing.some((m) => m.startsWith('extension VK_EXT_EXTENDED_DYNAMIC_STATE_3'))).toBe(true);
    // ...but a vendor term that decides the condition does (isNvidia && x is off on AMD whatever x is).
    expect(status({ vendorId: AMD.vendorId, deviceId: AMD.deviceId, os: 'windows' }, 'clampPointSize')).toBe(
      'disabled',
    );
    // Unknown OS.
    const { os: _o, ...noOs } = INTEL_LINUX;
    expect(vk(noOs).get('wrapSwitchInIfTrue')).toMatchObject({ status: 'conditional', missing: ['os'] });
  });

  it('emits only names declared in FeaturesVk_autogen.h / FeaturesGL_autogen.h', () => {
    for (const s of [NV, AMD, INTEL_LINUX, QCOM]) {
      for (const f of angleVulkanFeatures(s)) expect(ANGLE_VK_FEATURE_NAMES).toContain(f.name);
      for (const f of angleGlFeatures(s)) expect(ANGLE_GL_FEATURE_NAMES).toContain(f.name);
    }
  });

  const checkout = process.env.ANGLE_CHECKOUT ?? 'C:/src/chromium/src/third_party/angle';
  it.skipIf(!existsSync(checkout))('source references point at the feature in the ANGLE checkout', () => {
    const lines = readFileSync(path.join(checkout, 'src/libANGLE/renderer/vulkan/vk_renderer.cpp'), 'utf8').split(
      /\r?\n/,
    );
    for (const f of angleVulkanFeatures(QCOM)) {
      const n = Number(f.source.split(':')[1]);
      expect(lines.slice(n - 1, n + 2).join(' ')).toContain(f.name);
    }
  });

  it('diff: AMD profile on an NVIDIA host', () => {
    const d = angleBackendFeatureDiff('vulkan', AMD, NV);
    expect(d.enable).toContain('padBuffersToMaxVertexAttribStride');
    expect(d.enable).toContain('forceDisableFullScreenExclusive');
    expect(d.conditional.find((c) => c.name === 'supportsExtendedDynamicState3')).toBeDefined();
    expect([...d.enable, ...d.disable].some((n) => d.conditional.some((c) => c.name === n))).toBe(false);
  });
});

describe('ANGLE GL feature conditions (renderergl_utils.cpp InitializeFeatures)', () => {
  it('evaluates vendor-keyed GL conditions and leaves GL-string ones conditional', () => {
    const gl = angleGlFeatures({ vendorId: '0x10de', deviceId: '0x2c05', os: 'linux' });
    expect(gl.length).toBeGreaterThan(10);
    expect(gl.some((f) => f.status !== 'conditional')).toBe(true);
    expect(gl.every((f) => f.source.startsWith('renderergl_utils.cpp:'))).toBe(true);
  });
});

describe('planner: Vulkan backend', () => {
  it('switches decided features and marks undecided ones approximate (unknown-input)', () => {
    const amd = relabel(part('nvidia-rtx-5070-ti'), '0x1002', '0x744c', 'AMD Radeon RX 7900 XTX');
    const profile: GpuSubject = {
      part: amd,
      driver: { version: '31.0.24033.1003' },
      os: PILOT.os,
      backend: 'vulkan',
      vulkanDriver: { version: '2.0.200', driverId: 'AMD_PROPRIETARY' },
      vulkan: { apiVersion: '1.3.280' },
    };
    const host: GpuSubject = {
      part: part('nvidia-rtx-5070-ti'),
      driver: PILOT.driver,
      os: PILOT.os,
      backend: 'vulkan',
      vulkanDriver: { version: '552.44.0', driverId: 'NVIDIA_PROPRIETARY' },
      vulkan: { apiVersion: '1.4.303' },
    };
    const plan = planIdentityTier(profile, host);
    expect(plan.angleBackendFeatures?.backend).toBe('vulkan');
    const sw = plan.switches.find((s) => s.name === 'enable-angle-features');
    expect(sw?.value).toContain('padBuffersToMaxVertexAttribStride');
    const e = plan.entries.find((x) => x.field === 'gpu.angle.features.padBuffersToMaxVertexAttribStride');
    expect(e).toMatchObject({ mechanism: 'switch', expected: 'exact' });
    const c = plan.entries.find((x) => x.field === 'gpu.angle.features.supportsExtendedDynamicState3');
    expect(c).toMatchObject({ expected: 'approximate', reason: { code: 'unknown-input' } });
    expect(plan.entries.find((x) => x.field === 'gpu.angle.features')).toBeUndefined();
  });
});
