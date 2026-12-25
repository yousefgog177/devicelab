import { describe, expect, it } from 'vitest';
import {
  CHROMIUM_GPU_LISTS,
  computeDecisions,
  DEFAULT_CHROMIUM_TAG,
  driverFromPartContext,
  inProcessOracleSwitches,
  intelGpuGeneration,
  intelGpuSeriesType,
  oracleExpectation,
  versionContains,
} from '../src/index.js';
import { exists, PART_IDS, PILOT, part, readJson } from './helpers.js';

interface PilotRecord {
  records: {
    recordClass: string;
    subject: { pciVendor: string; pciDevice: string };
    fields: Record<string, { value: unknown }>;
  }[];
}

// Read the measured list selectively from the 1.4 MB pilot record.
function measuredPilotWorkarounds(): string[] {
  const pilot = readJson<PilotRecord>('research/gpu-dataset/records/nvidia-blackwell-pilot.json');
  const rec = pilot.records.find((r) => r.recordClass === 'measured-pilot');
  if (!rec) throw new Error('pilot record missing');
  expect(rec.subject).toMatchObject({ pciVendor: '0x10de', pciDevice: '0x2c05' });
  return rec.fields['decisions.driverBugWorkarounds']?.value as string[];
}

describe('computeDecisions: ground truth', () => {
  const measured = measuredPilotWorkarounds();

  it('the pilot record holds the 7 measured workarounds', () => {
    expect(measured).toHaveLength(7);
  });

  it('RTX 5070 Ti, driver 32.0.16.2147, Windows 10.0.26300, D3D11, FL 12.1 gives exactly the 7 measured workarounds', () => {
    const d = computeDecisions({ vendorId: '0x10de', deviceId: '0x2c05' }, PILOT.driver, PILOT.os, 'd3d11', {
      d3d11FeatureLevel: '12.1',
    });
    expect(d.workarounds).toEqual(measured);
    expect(d.settled).toBe(true);
    expect(d.conditional.workarounds).toEqual([]);
    expect(d.lists).toBe('chromium@159.0.8154.112');
    expect(d.applied.gpuDriverBugList.map((e) => e.id)).toEqual([17, 206, 256, 426, 497, 506]);
    expect(d.applied.softwareRenderingList).toEqual([]);
    expect(d.blocklistedFeatures).toEqual([]);
    expect(d.disabledExtensions).toEqual(['GL_KHR_blend_equation_advanced', 'GL_KHR_blend_equation_advanced_coherent']);
    expect(Object.values(d.featureStatus).every((s) => s === 'enabled')).toBe(true);
    expect(d.summary).toMatchObject({
      gpuCompositing: 'enabled',
      webgl: 'enabled',
      webgl2: 'enabled',
      webgpu: 'enabled',
    });
  });

  it('the measured part itself (GL renderer from its measured string) gives the same list', () => {
    const p = part('nvidia-rtx-5070-ti');
    const d = computeDecisions(p, PILOT.driver, PILOT.os, 'd3d11', { d3d11FeatureLevel: '12.1' });
    expect(d.workarounds).toEqual(measured);
    expect(d.workarounds).toEqual(p.data.decisions?.d3d11?.driverBugWorkarounds);
    expect(d.assumptions.join(' ')).toContain("part's measured non-WebGL renderer string");
  });

  it('matches the capture GPUInfo too (WARP secondary, GPU count 2, raw GL strings)', () => {
    const d = computeDecisions(
      { vendorId: '0x10de', deviceId: '0x2c05', revision: '0xa1' },
      PILOT.driver,
      PILOT.os,
      'd3d11',
      {
        d3d11FeatureLevel: '12.1',
        gpuCount: 2,
        secondaryGpus: [
          { vendorId: '0x1414', deviceId: '0x008c', driver: { vendor: 'Microsoft', version: '10.0.26100.10248' } },
        ],
        optimus: false,
        amdSwitchable: false,
        gl: {
          renderer:
            'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11-32.0.16.2147)',
          vendor: 'Google Inc. (NVIDIA)',
          version: 'OpenGL ES 3.0 (ANGLE 2.1.49393 git hash: f009ba7e446e)',
        },
      },
    );
    expect(d.workarounds).toEqual(measured);
    expect(d.settled).toBe(true);
  });

  it('without the feature level, the two FL-bounded blocklist entries stay conditional', () => {
    const d = computeDecisions({ vendorId: '0x10de', deviceId: '0x2c05' }, PILOT.driver, PILOT.os, 'd3d11');
    expect(d.workarounds).toEqual(measured);
    expect(d.settled).toBe(false);
    expect(d.conditional.softwareRenderingList.map((e) => e.id)).toEqual([122, 188]);
    for (const e of d.conditional.softwareRenderingList)
      expect([...(e.openConditions ?? []), ...(e.openExceptions ?? [])].join(' ')).toMatch(/d3d11_feature_level/);
    expect(d.featureStatus.gpu_tile_rasterization).toBe('conditional');
  });

  it('every Blackwell part gives the same 7 (same driver, OS, backend)', () => {
    for (const id of PART_IDS) {
      const d = computeDecisions(part(id), PILOT.driver, PILOT.os, 'd3d11', { d3d11FeatureLevel: '12.1' });
      expect(d.workarounds, id).toEqual(measured);
      expect(d.settled, id).toBe(true);
    }
  });

  it('reads the driver from a preview part context when none is given (labelled)', () => {
    const p = part('nvidia-rtx-5080');
    expect(driverFromPartContext(p)).toBe('32.0.16.2147');
    const d = computeDecisions(p, undefined, PILOT.os, 'd3d11', { d3d11FeatureLevel: '12.1' });
    expect(d.workarounds).toEqual(measured);
    expect(d.assumptions.join(' ')).toMatch(/driver version 32\.0\.16\.2147 from the part's capture context/);
  });
});

describe('the --in-process-gpu oracle', () => {
  const probe = '.cache/sources/gpu-identity-options/probes/cdp-ids-inproc2.json';

  it('builds decimal switches', () => {
    expect(inProcessOracleSwitches({ vendorId: '0x8086', deviceId: '0x9a49', driverVersion: '31.0.101.5186' })).toEqual(
      ['in-process-gpu', 'gpu-vendor-id=32902', 'gpu-device-id=39497', 'gpu-driver-version=31.0.101.5186'],
    );
  });

  it.runIf(exists(probe))('reproduces the measured Intel 0x9A49 oracle run on Edge 159 (22 names)', () => {
    const run = readJson<{ extra: string[]; systemInfo: { driverBugWorkarounds: string[] } }>(probe);
    expect(run.extra).toEqual([
      '--in-process-gpu',
      '--gpu-vendor-id=32902',
      '--gpu-device-id=39497',
      '--gpu-driver-version=31.0.101.5186',
    ]);
    const measured = [...run.systemInfo.driverBugWorkarounds].sort();
    expect(measured).toHaveLength(22);
    const host = {
      glRenderer:
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11-32.0.16.2147)',
      glVendor: 'Google Inc. (NVIDIA)',
      driverVendor: 'NVIDIA',
      d3d11FeatureLevel: '12.1',
    };
    const profile = { vendorId: '0x8086', deviceId: '0x9a49', driverVersion: '31.0.101.5186' };
    const full = oracleExpectation(profile, host, PILOT.os, 'd3d11');
    expect(full.settled).toBe(true);
    // Chromium 159.0.8154.112 also applies entry 515 (dont_use_d3d11_initial_data, the list's newest entry), which the
    // measured Edge 159.0.4402.55 build predates. Everything else matches exactly.
    expect(full.workarounds.filter((w) => !measured.includes(w))).toEqual(['dont_use_d3d11_initial_data']);
    expect(full.applied.gpuDriverBugList.find((e) => e.features?.includes('dont_use_d3d11_initial_data'))?.id).toBe(
      515,
    );
    const without515 = oracleExpectation(profile, host, PILOT.os, 'd3d11', { ignoredEntries: [515] });
    expect(without515.workarounds).toEqual(measured);
  });
});

describe('GpuControlList port details', () => {
  it('Intel series and generation (gpu_util.cc)', () => {
    expect(intelGpuSeriesType(0x8086, 0x9a49)).toBe('tigerlake');
    expect(intelGpuGeneration(0x8086, 0x9a49)).toBe(12);
    expect(intelGpuSeriesType(0x8086, 0x7d55)).toBe('meteorlake');
    expect(intelGpuSeriesType(0x8086, 0xe20b)).toBe('battlemage');
    expect(intelGpuGeneration(0x8086, 0xb080)).toBe(14);
    expect(intelGpuGeneration(0x10de, 0x2c05)).toBe(0);
    expect(intelGpuGeneration(0x8086, 0xffff)).toBe(1);
  });

  it('version schemas', () => {
    // nvidia_driver: 32.0.16.2147 -> 621.47
    expect(versionContains({ op: '<', value: '621.48', schema: 'nvidia_driver' }, '32.0.16.2147').v).toBe(true);
    expect(versionContains({ op: '>=', value: '621.48', schema: 'nvidia_driver' }, '32.0.16.2147').v).toBe(false);
    // intel_driver compares the last two components
    expect(versionContains({ op: '<', value: '0.0.101.6000', schema: 'intel_driver' }, '31.0.101.5186').v).toBe(true);
    // An OS version without the patch is undecided when the bound needs it
    expect(versionContains({ op: '<', value: '10.0.26300.100' }, '10.0.26300', { incomplete: true }).v).toBeNull();
    expect(versionContains({ op: 'between', value: '10.0', value2: '10.0.30000' }, '10.0.26300').v).toBe(true);
  });

  it('bundles both lists with the GPU feature types of gpu_util.cc', () => {
    const L = CHROMIUM_GPU_LISTS[DEFAULT_CHROMIUM_TAG];
    expect(L?.softwareRenderingList.entries.length).toBe(82);
    expect(L?.gpuDriverBugList.entries.length).toBe(236);
    expect(L?.featureTypes).toContain('accelerated_webgpu');
    expect(L?.workaroundNames).toContain('exit_on_context_lost');
  });

  it('swiftshader sessions enable GL-backed features regardless of the list; WebGPU is software', () => {
    const d = computeDecisions({ vendorId: '0x10de', deviceId: '0x2c05' }, PILOT.driver, PILOT.os, 'swiftshader', {
      d3d11FeatureLevel: '12.1',
    });
    expect(d.featureStatus.accelerated_webgl).toBe('enabled');
    expect(d.featureStatus.accelerated_webgpu).toBe('software');
  });

  it('a GPU the software rendering list blocks: old Intel driver on Windows', () => {
    // Intel HD 4000 (Ivy Bridge) with an old driver: the list blocklists features for it.
    const d = computeDecisions(
      { vendorId: '0x8086', deviceId: '0x0166', deviceName: 'Intel(R) HD Graphics 4000' },
      { version: '10.18.10.4358' },
      { name: 'windows', version: '10.0.19045.0' },
      'd3d11',
      { d3d11FeatureLevel: '11.0' },
    );
    expect(d.blocklistedFeatures.length + d.conditional.blocklistedFeatures.length).toBeGreaterThan(0);
  });

  it('rejects platforms the lists do not cover', () => {
    expect(() => computeDecisions({ vendorId: '0x106b', deviceId: '0x0' }, undefined, 'ios', 'metal')).toThrow(
      /do not apply/,
    );
  });
});
