import { describe, expect, it } from 'vitest';
import { ANGLE_D3D_FEATURE_NAMES, angleD3D11FeatureDiff, angleD3D11Features } from '../src/index.js';
import { exists, readText } from './helpers.js';

const NV = { vendorId: '0x10de', deviceId: '0x2c05', driverVersion: '32.0.16.2147', featureLevel: '12_1' };
const INTEL_TGL = { vendorId: '0x8086', deviceId: '0x9a49', driverVersion: '31.0.101.5186', featureLevel: '12_1' };

describe('ANGLE D3D11 feature conditions', () => {
  it('every D3D feature the port emits is declared in FeaturesD3D_autogen.h', () => {
    for (const f of angleD3D11Features(NV).filter((x) => x.set === 'd3d'))
      expect(ANGLE_D3D_FEATURE_NAMES, f.name).toContain(f.name);
  });

  it.runIf(
    exists(
      '.cache/sources/gpu-identity-options/angle-a7c669049dfa/src_libANGLE_renderer_d3d_d3d11_renderer11_utils.cpp',
    ),
  )('every ported feature has an ANGLE_FEATURE_CONDITION in renderer11_utils.cpp', () => {
    const src = readText(
      '.cache/sources/gpu-identity-options/angle-a7c669049dfa/src_libANGLE_renderer_d3d_d3d11_renderer11_utils.cpp',
    );
    for (const f of angleD3D11Features(NV))
      expect(src, f.name).toContain(`ANGLE_FEATURE_CONDITION(features, ${f.name},`);
  });

  it('NVIDIA has skipVSConstantRegisterZero (measured: MAX_VERTEX_UNIFORM_VECTORS 4095 on the RTX 5070 Ti)', () => {
    const on = Object.fromEntries(angleD3D11Features(NV).map((f) => [f.name, f.enabled]));
    expect(on).toMatchObject({
      skipVSConstantRegisterZero: true,
      flushAfterEndingTransformFeedback: true,
      getDimensionsIgnoresBaseLevel: true,
      depthStencilBlitExtraCopy: false, // driver 16.2147 >= 13.6881
      preAddTexelFetchOffsets: false,
    });
  });

  it('Intel profile on an NVIDIA host: enable the Intel features, disable the NVIDIA ones', () => {
    const d = angleD3D11FeatureDiff(INTEL_TGL, NV);
    expect(d.enable).toEqual(['preAddTexelFetchOffsets', 'useSystemMemoryForConstantBuffers']);
    expect(d.disable).toEqual([
      'flushAfterEndingTransformFeedback',
      'getDimensionsIgnoresBaseLevel',
      'skipVSConstantRegisterZero',
    ]);
    expect(d.driverVersionUnknown).toBe(false);
  });

  it('driver- and family-keyed conditions', () => {
    // Skylake with a 16.x driver below 16.4771 needs callClearTwice and emulateIsnanFloat.
    const skl = Object.fromEntries(
      angleD3D11Features({ vendorId: 0x8086, deviceId: 0x1912, driverVersion: '20.19.16.4500' }).map((f) => [
        f.name,
        f.enabled,
      ]),
    );
    expect(skl).toMatchObject({ callClearTwice: true, emulateIsnanFloat: true, addMockTextureNoRenderTarget: true });
    const hsw = Object.fromEntries(
      angleD3D11Features({ vendorId: 0x8086, deviceId: 0x0412, driverVersion: '10.18.15.4500' }).map((f) => [
        f.name,
        f.enabled,
      ]),
    );
    expect(hsw).toMatchObject({
      setDataFasterThanImageUpload: false,
      rewriteUnaryMinusOperator: true,
      disableB5G6R5Support: true,
    });
    const amd = Object.fromEntries(
      angleD3D11Features({ vendorId: 0x1002, deviceId: 0x7480 }).map((f) => [f.name, f.enabled]),
    );
    expect(amd).toMatchObject({
      disableB5G6R5Support: true,
      emulateTinyStencilTextures: true,
      forceDepthAttachmentInitOnClear: true,
    });
    const qc = Object.fromEntries(
      angleD3D11Features({ vendorId: 0x4d4f4351, deviceId: 0x36334100 }).map((f) => [f.name, f.enabled]),
    );
    expect(qc.allowClearForRobustResourceInit).toBe(false);
    expect(angleD3D11FeatureDiff({ vendorId: 0x10de, deviceId: 0x2c05 }, NV).driverVersionUnknown).toBe(true);
  });

  it('same vendor and driver: no overrides', () => {
    expect(angleD3D11FeatureDiff({ ...NV, deviceId: '0x2d04' }, NV)).toMatchObject({ enable: [], disable: [] });
  });
});
