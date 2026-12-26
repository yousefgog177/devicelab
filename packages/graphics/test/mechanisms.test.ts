import { describe, expect, it } from 'vitest';
import {
  buildNativeTierProfile,
  checkHostSuperset,
  computeDecisions,
  type GpuSubject,
  HOST_STABILITY_WORKAROUNDS,
  hostStabilityWorkarounds,
  nativeTierSwitch,
  partBasisAt,
  planGpuMechanisms,
  planIdentityTier,
  renderArgs,
  webglParamRule,
} from '../src/index.js';
import { PILOT, part, readJson, relabel } from './helpers.js';

const nvHost = (): GpuSubject => ({
  part: part('nvidia-rtx-5070-ti'),
  driver: PILOT.driver,
  os: PILOT.os,
  backend: 'd3d11',
  d3d11FeatureLevel: '12.1',
});

/** Intel Iris Xe (Tiger Lake) profile. Capabilities come from the RTX 5070 Ti part (D3D11 FL 12_1 caps are
 * feature-level driven, gpu-identity-options section 6), except the NVIDIA-only vertex uniform register. */
function intelProfile(): GpuSubject {
  const p = relabel(part('nvidia-rtx-5070-ti'), '0x8086', '0x9a49', 'Intel(R) Iris(R) Xe Graphics');
  for (const api of ['webgl', 'webgl2'] as const) {
    const caps = p.data[api]?.d3d11;
    if (caps) caps.MAX_VERTEX_UNIFORM_VECTORS = 4096;
  }
  const caps2 = p.data.webgl2?.d3d11;
  if (caps2) {
    caps2.MAX_VERTEX_UNIFORM_COMPONENTS = 16384;
    caps2.MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS = 212992;
  }
  return { part: p, driver: { version: '31.0.101.5186' }, os: PILOT.os, backend: 'd3d11', d3d11FeatureLevel: '12.1' };
}

const entry = (plan: ReturnType<typeof planIdentityTier>, field: string) => plan.entries.find((e) => e.field === field);

describe('identity tier: same architecture (RTX 5060 Ti profile on the RTX 5070 Ti host)', () => {
  const plan = planIdentityTier({ ...nvHost(), part: part('nvidia-rtx-5060-ti') }, nvHost());

  it('needs only the backend switch: decisions and caps match natively', () => {
    expect(plan.tier).toBe('identity');
    expect(plan.args).toEqual(['--use-angle=d3d11']);
    expect(entry(plan, 'gpu.decisions.workarounds')).toMatchObject({ mechanism: 'browser-default', expected: 'exact' });
    expect(plan.hostSuperset).toEqual({ ok: true, verified: true, failures: [], unverified: [] });
  });

  it('only the renderer string has to be reported', () => {
    expect(plan.scriptOverlay).toEqual([
      {
        field: 'gpu.webgl.unmaskedRenderer',
        value: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Ti (0x00002D04) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      },
    ]);
    expect(entry(plan, 'gpu.webgl.unmaskedRenderer')).toMatchObject({
      expected: 'reported',
      mechanism: 'script-override',
      delegatedTo: '@devicelab/instrumentation',
    });
    expect(entry(plan, 'gpu.webgl.unmaskedVendor')?.expected).toBe('exact');
    expect(entry(plan, 'gpu.webgpu.adapterInfo.architecture')?.expected).toBe('exact');
    expect(entry(plan, 'gpu.webgpu.limits')?.expected).toBe('exact');
  });

  it("pixels, timing, precision, decode and GPUInfo are the host's (approximate)", () => {
    const approx = plan.entries.filter((e) => e.expected === 'approximate').map((e) => e.field);
    expect(approx.sort()).toEqual([
      'gpu.gpuInfo',
      'gpu.render.pixels',
      'gpu.render.precision',
      'gpu.render.timing',
      'gpu.video.hardwareDecode',
      'gpu.video.systemInfoVideoDecoding',
    ]);
  });

  it('gives the CI oracle switches and the expected workarounds', () => {
    expect(plan.oracle?.switches).toEqual([
      'in-process-gpu',
      'gpu-vendor-id=4318',
      'gpu-device-id=11524',
      'gpu-driver-version=32.0.16.2147',
    ]);
    expect(plan.oracle?.expectedWorkarounds).toHaveLength(7);
  });
});

describe('identity tier: Intel profile on the NVIDIA host', () => {
  const profile = intelProfile();
  const plan = planIdentityTier(profile, nvHost());
  const expected = computeDecisions(profile.part ?? part('nvidia-rtx-5070-ti'), profile.driver, PILOT.os, 'd3d11', {
    d3d11FeatureLevel: '12.1',
  });

  it('applies the Intel workaround list with per-workaround switches', () => {
    expect(plan.args[0]).toBe('--use-angle=d3d11');
    expect(plan.args).toContain('--disable-gpu-driver-bug-workarounds');
    const workaroundSwitches = plan.switches
      .filter((s) => s.kind === 'gpu-workaround' && s.fields.includes('gpu.decisions.workarounds'))
      .map((s) => s.name);
    expect(workaroundSwitches).toEqual(expected.workaroundTypes);
    expect(workaroundSwitches).toContain('max_msaa_sample_count_4');
    expect(workaroundSwitches).toContain('msaa_is_slow');
    expect(plan.args).toContain(
      '--disable-gl-extensions=GL_KHR_blend_equation_advanced,GL_KHR_blend_equation_advanced_coherent',
    );
    expect(entry(plan, 'gpu.decisions.workarounds')).toMatchObject({ mechanism: 'switch', expected: 'exact' });
    const dropped = plan.warnings.find((w) => w.startsWith('host workarounds dropped')) ?? '';
    expect(dropped).toMatch(/disable_d3d11_vp9_ksvc_decoding/);
    expect(dropped).not.toMatch(/disable_graphite_d3d11_delay_flush/); // kept for host stability (owner decision 7)
  });

  it('switches the ANGLE vendor features, which changes MAX_VERTEX_UNIFORM_VECTORS natively', () => {
    expect(plan.args).toContain('--enable-angle-features=preAddTexelFetchOffsets,useSystemMemoryForConstantBuffers');
    expect(plan.args).toContain(
      '--disable-angle-features=flushAfterEndingTransformFeedback,getDimensionsIgnoresBaseLevel,skipVSConstantRegisterZero',
    );
    for (const f of ['gpu.webgl.params.MAX_VERTEX_UNIFORM_VECTORS', 'gpu.webgl2.params.MAX_VERTEX_UNIFORM_COMPONENTS'])
      expect(entry(plan, f), f).toMatchObject({ mechanism: 'switch', expected: 'exact' });
  });

  it('reports the identity values no switch changes', () => {
    expect(plan.scriptOverlay.map((o) => o.field).sort()).toEqual([
      'gpu.webgl.unmaskedRenderer',
      'gpu.webgl.unmaskedVendor',
      'gpu.webgpu.adapterInfo.architecture',
      'gpu.webgpu.adapterInfo.vendor',
    ]);
    const v = Object.fromEntries(plan.scriptOverlay.map((o) => [o.field, o.value]));
    expect(v['gpu.webgl.unmaskedVendor']).toBe('Google Inc. (Intel)');
    expect(v['gpu.webgl.unmaskedRenderer']).toBe(
      'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(v['gpu.webgpu.adapterInfo.architecture']).toBe('gen-12lp');
    expect(entry(plan, 'gpu.webgpu.toggles')?.expected).toBe('approximate');
    expect(plan.notes.join(' ')).toMatch(/part name/);
  });

  it('every emitted switch exists in Chromium 159 (research/emulation/chromium-switches.json) or is a workaround name', () => {
    const known = new Set(
      readJson<{ records: { switch?: string; kind: string }[] }>('research/emulation/chromium-switches.json')
        .records.filter((r) => r.kind === 'switch')
        .map((r) => r.switch),
    );
    for (const s of plan.switches) if (s.kind !== 'gpu-workaround') expect(known.has(s.name), s.name).toBe(true);
  });
});

describe('host-superset check', () => {
  it('fails, and clamps the reported values, when the host cannot back the profile', () => {
    const host = nvHost();
    const weak = structuredClone(host.part ?? part('nvidia-rtx-5070-ti'));
    weak.id = 'weak-host';
    const w1 = weak.data.webgl?.d3d11;
    const gpu = weak.data.webgpu?.chromium;
    if (!w1 || !gpu?.limits || !gpu.features) throw new Error('part shape');
    w1.MAX_TEXTURE_SIZE = 8192;
    w1.extensions = (w1.extensions ?? []).filter((e) => e !== 'EXT_texture_compression_bptc');
    gpu.limits.maxSampledTexturesPerShaderStage = 16;
    gpu.features = gpu.features.filter((f) => f !== 'shader-f16');
    const plan = planIdentityTier({ ...nvHost(), part: part('nvidia-rtx-5080') }, { ...host, part: weak });
    expect(plan.hostSuperset.ok).toBe(false);
    expect(plan.hostSuperset.failures.map((f) => f.field).sort()).toEqual([
      'gpu.webgl.extensions.EXT_texture_compression_bptc',
      'gpu.webgl.params.MAX_TEXTURE_SIZE',
      'gpu.webgpu.features.shader-f16',
      'gpu.webgpu.limits.maxSampledTexturesPerShaderStage',
    ]);
    const v = Object.fromEntries(plan.scriptOverlay.map((o) => [o.field, o.value]));
    expect(v['gpu.webgl.params.MAX_TEXTURE_SIZE']).toBe(8192);
    expect((v['gpu.webgpu.limits'] as Record<string, number>).maxSampledTexturesPerShaderStage).toBe(16);
    expect(v['gpu.webgpu.features']).not.toContain('shader-f16');
    expect(entry(plan, 'gpu.webgl.params.MAX_TEXTURE_SIZE')?.expected).toBe('approximate');
    expect(checkHostSuperset({ ...nvHost(), part: part('nvidia-rtx-5080') }, { ...host, part: weak }).ok).toBe(false);
  });

  it('a profile below the host is reported (lower-only), and the check passes', () => {
    const p = structuredClone(part('nvidia-rtx-5070'));
    const caps = p.data.webgl?.d3d11;
    if (caps) caps.MAX_TEXTURE_SIZE = 8192;
    const plan = planIdentityTier({ ...nvHost(), part: p }, nvHost());
    expect(plan.hostSuperset.ok).toBe(true);
    expect(entry(plan, 'gpu.webgl.params.MAX_TEXTURE_SIZE')).toMatchObject({
      expected: 'reported',
      mechanism: 'script-override',
    });
  });

  it('flags a backend the host OS cannot run', () => {
    const r = checkHostSuperset(nvHost(), { ...nvHost(), os: { name: 'linux' }, backend: 'opengl' });
    expect(r.failures.map((f) => f.field)).toContain('gpu.backend');
  });

  it('without a host part only identity-level checks run', () => {
    const plan = planIdentityTier(
      { ...nvHost(), part: part('nvidia-rtx-5080') },
      {
        pci: { vendor: '0x10de', device: '0x2c05' },
        driver: PILOT.driver,
        os: PILOT.os,
        backend: 'd3d11',
        d3d11FeatureLevel: '12.1',
        adapterDescription: 'NVIDIA GeForce RTX 5070 Ti',
      },
    );
    expect(plan.hostSuperset.verified).toBe(false);
    expect(plan.hostSuperset.unverified[0]).toMatch(/host capabilities unknown/);
    expect(entry(plan, 'gpu.webgl.params.MAX_TEXTURE_SIZE')?.expected).toBe('reported');
    expect(entry(plan, 'gpu.webgl.unmaskedVendor')?.expected).toBe('exact');
  });

  it('a host whose own blocklist blocks a profile feature fails; --ignore-gpu-blocklist only when allowed', () => {
    // Intel HD 4000 with an old driver: the software rendering list blocks video encode and Graphite.
    const oldIntel: GpuSubject = {
      pci: { vendor: '0x8086', device: '0x0166' },
      driver: { version: '10.18.10.4358' },
      os: { name: 'windows', version: '10.0.19045.0' },
      backend: 'd3d11',
      d3d11FeatureLevel: '11.0',
      adapterDescription: 'Intel(R) HD Graphics 4000',
    };
    const strict = planIdentityTier(nvHost(), oldIntel);
    expect(strict.hostSuperset.failures.map((f) => f.field)).toEqual(
      expect.arrayContaining([
        'gpu.decisions.featureStatus.accelerated_video_encode',
        'gpu.decisions.featureStatus.skia_graphite',
      ]),
    );
    const lifted = planIdentityTier(nvHost(), oldIntel, { allowIgnoreGpuBlocklist: true });
    expect(lifted.args).toContain('--ignore-gpu-blocklist');
    expect(lifted.hostSuperset.failures.filter((f) => f.field.startsWith('gpu.decisions'))).toEqual([]);
  });

  it('a profile GPU the lists block gets the matching feature switches', () => {
    const p = relabel(part('nvidia-rtx-5070-ti'), '0x8086', '0x0166', 'Intel(R) HD Graphics 4000');
    const plan = planIdentityTier(
      {
        part: p,
        driver: { version: '10.18.10.4358' },
        os: { name: 'windows', version: '10.0.19045.0' },
        backend: 'd3d11',
        d3d11FeatureLevel: '11.0',
      },
      nvHost(),
    );
    expect(plan.args).toEqual(
      expect.arrayContaining(['--disable-accelerated-video-encode', '--disable-skia-graphite']),
    );
    expect(entry(plan, 'gpu.decisions.featureStatus.skia_graphite')).toMatchObject({
      mechanism: 'switch',
      expected: 'exact',
    });
  });
});

describe('planGpuMechanisms (the @devicelab/full entry point)', () => {
  const browser = { family: 'chromium' as const, name: 'edge', major: 159 };

  it('picks the hardware tier when the host has the profile GPU and driver', () => {
    const plan = planGpuMechanisms({
      profileGpu: { ref: 'gpu/nvidia-rtx-5070-ti', backend: 'd3d11', part: part('nvidia-rtx-5070-ti') },
      hostGpu: { vendorId: '0x10de', deviceId: '0x2c05', driverVersion: '32.0.16.2147' },
      browser,
      os: 'windows',
      osVersion: '10.0.26300',
    });
    expect(plan.tier).toBe('hardware');
    expect(plan.args).toEqual(['--use-angle=d3d11']);
    expect(plan.entries.every((e) => e.expected === 'exact')).toBe(true);
  });

  it('picks the identity tier otherwise', () => {
    const plan = planGpuMechanisms({
      profileGpu: {
        ref: 'gpu/nvidia-rtx-5080',
        backend: 'd3d11',
        part: part('nvidia-rtx-5080'),
        d3d11FeatureLevel: '12.1',
      },
      hostGpu: {
        vendorId: '0x10de',
        deviceId: '0x2c05',
        driverVersion: '32.0.16.2147',
        part: part('nvidia-rtx-5070-ti'),
        d3d11FeatureLevel: '12.1',
      },
      browser,
      os: 'windows',
      osVersion: '10.0.26300',
    });
    expect(plan.tier).toBe('identity');
    expect(plan.scriptOverlay.map((o) => o.field)).toEqual(['gpu.webgl.unmaskedRenderer']);
    expect(plan.hostSuperset.ok).toBe(true);
  });

  it('Firefox: the identity goes through the native webgl.override-unmasked-* prefs', () => {
    const plan = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: { vendorId: '0x10de', deviceId: '0x2c05', part: part('nvidia-rtx-5070-ti') },
      browser: { family: 'gecko', name: 'firefox', major: 162 },
      os: 'windows',
    });
    expect(plan.preferences['webgl.override-unmasked-renderer']).toBe(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 (0x00002C02) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(entry(plan, 'gpu.webgl.unmaskedRenderer')).toMatchObject({
      mechanism: 'preference',
      expected: 'exact',
      requested: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar',
    });
    expect(plan.args).toEqual([]);
  });

  it('native tier: builds the --envbuild-gpu-profile payload with the make-profile.mjs keys', () => {
    const native = buildNativeTierProfile(part('nvidia-rtx-5070-ti'));
    expect(native.gpu.backends).toEqual({ webgl: 'd3d11', webgpu: 'd3d12' });
    expect(native.gpu.fields['identity.pci']).toEqual({ vendor: '0x10de', device: '0x2c05' });
    expect(native.gpu.fields['identity.driverVersion']).toBe('32.0.16.2147');
    expect(native.gpu.fields['webgl1.params.MAX_DRAW_BUFFERS_WEBGL']).toBe(8);
    expect(native.gpu.fields['webgl1.params.MAX_TEXTURE_SIZE']).toBeUndefined(); // webgl2 value wins
    expect(native.gpu.fields['webgl2.params.MAX_TEXTURE_SIZE']).toBe(16384);
    expect(native.gpu.fields['webgpu.limits.maxBufferSize']).toBe(2147483648);
    const sw = nativeTierSwitch(native);
    expect(sw.name).toBe('envbuild-gpu-profile');
    expect(JSON.parse(Buffer.from(sw.value ?? '', 'base64').toString()).fields['identity.pci']).toEqual({
      vendor: '0x10de',
      device: '0x2c05',
    });
    // inferred parts below the confidence floor keep the host's values
    const strict = buildNativeTierProfile(part('nvidia-rtx-5080'), { minConfidence: 0.8 });
    expect(strict.gpu.fields['identity.webgl.unmaskedRenderer']).toBeUndefined();
    const plan = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: { vendorId: '0x10de', deviceId: '0x2c05', part: part('nvidia-rtx-5070-ti') },
      browser: { family: 'chromium', name: 'chromium', major: 159 },
      os: 'windows',
      tier: 'native',
    });
    expect(plan.tier).toBe('native');
    expect(plan.switches.map((s) => s.name)).toEqual(['use-angle', 'envbuild-gpu-profile', 'disable-features']);
    expect(entry(plan, 'gpu.webgl')?.dataStatus).toBe('unverified');
  });

  it('native tier: the trees_in_viz feature status comes from the profile through the TreesInViz feature switch', () => {
    const plan = (featureStatus?: string) => {
      const p = part('nvidia-rtx-5080');
      const fs = p.data.decisions?.d3d11?.featureStatus;
      if (!fs) throw new Error('fixture part has feature statuses');
      if (featureStatus === undefined) delete fs.trees_in_viz;
      else fs.trees_in_viz = featureStatus;
      return planGpuMechanisms({
        profileGpu: { backend: 'd3d11', part: p },
        hostGpu: undefined,
        browser: { family: 'chromium', name: 'chromium', major: 159 },
        os: 'windows',
        tier: 'native',
      });
    };
    const off = plan('disabled_off');
    expect(off.args).toContain('--disable-features=TreesInViz');
    expect(off.switches.find((s) => s.name === 'disable-features')?.fields).toEqual([
      'gpu.decisions.featureStatus.trees_in_viz',
    ]);
    expect(entry(off, 'gpu.decisions.featureStatus.trees_in_viz')).toMatchObject({
      requested: 'disabled_off',
      mechanism: 'switch',
      via: 'switch:--disable-features=TreesInViz',
      expected: 'exact',
    });
    expect(entry(off, 'gpu.decisions.featureStatus.trees_in_viz')?.sources?.join(' ')).toMatch(/compositor_util\.cc/);
    const on = plan('enabled_on');
    expect(on.args).toContain('--enable-features=TreesInViz');
    expect(on.args.some((a) => a.startsWith('--disable-features'))).toBe(false);
    // A status the feature cannot give: reported unsupported, no switch.
    const other = plan('unavailable_off');
    expect(other.args.some((a) => /TreesInViz/.test(a))).toBe(false);
    expect(entry(other, 'gpu.decisions.featureStatus.trees_in_viz')).toMatchObject({
      expected: 'unsupported',
      reason: { code: 'no-mechanism' },
    });
    // A part without the status: nothing planned.
    const none = plan(undefined);
    expect(none.args.some((a) => /TreesInViz/.test(a))).toBe(false);
    expect(entry(none, 'gpu.decisions.featureStatus.trees_in_viz')).toBeUndefined();
    // The identity tier (stock browsers) keeps the browser's own feature configuration.
    const identity = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: undefined,
      browser: { family: 'chromium', name: 'chromium', major: 159 },
      os: 'windows',
    });
    expect(identity.args.some((a) => /TreesInViz/.test(a))).toBe(false);
  });

  it('native tier: the video answers go to the GPU values script (lowering only); no WebGL or WebGPU value does', () => {
    const plan = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: undefined,
      browser: { family: 'chromium', name: 'chromium', major: 159 },
      os: 'windows',
      tier: 'native',
    });
    const apis = ['decodingInfo', 'encodingInfo', 'videoDecoderConfig', 'videoEncoderConfig'];
    expect(plan.scriptOverlay.map((o) => o.field).sort()).toEqual(apis.map((a) => `gpu.video.${a}`));
    for (const api of apis) {
      const e = entry(plan, `gpu.video.${api}`);
      expect(e, api).toMatchObject({ mechanism: 'script-override', expected: 'reported', basis: 'inferred' });
      expect(e?.requested, api).toEqual(part('nvidia-rtx-5080').data.video?.[api]);
    }
    const enc = plan.scriptOverlay.find((o) => o.field === 'gpu.video.videoEncoderConfig')?.value as Record<
      string,
      unknown
    >;
    expect(enc['hevc:prefer-hardware']).toBe(false);
    // Not visible to pages: the host's video engine.
    expect(entry(plan, 'gpu.video.systemInfoVideoDecoding')?.mechanism).toBe('host');
    // A host part with the same answers: the browser default, read back, no script value.
    const same = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: { vendorId: '0x10de', deviceId: '0x2c05', part: part('nvidia-rtx-5070-ti') },
      browser: { family: 'chromium', name: 'chromium', major: 159 },
      os: 'windows',
      tier: 'native',
    });
    expect(same.scriptOverlay).toEqual([]);
    expect(entry(same, 'gpu.video.encodingInfo')).toMatchObject({ mechanism: 'browser-default', expected: 'exact' });
  });

  it('native tier: plans the WebGL identity strings for read-back, exact with the switch as mechanism', () => {
    const plan = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: { vendorId: '0x10de', deviceId: '0x2c05', part: part('nvidia-rtx-5070-ti') },
      browser: { family: 'chromium', name: 'chromium', major: 159 },
      os: 'windows',
      tier: 'native',
    });
    const renderer = entry(plan, 'gpu.webgl.unmaskedRenderer');
    expect(renderer).toMatchObject({
      requested: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 (0x00002C02) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      mechanism: 'switch',
      via: 'switch:--envbuild-gpu-profile',
      expected: 'exact',
      basis: 'inferred',
    });
    expect(entry(plan, 'gpu.webgl.unmaskedVendor')?.requested).toBe('Google Inc. (NVIDIA)');
    // No WebGL or WebGPU script value in the native tier: the build reports them itself (the host part has the
    // profile's video answers, so none of those either).
    expect(plan.scriptOverlay).toEqual([]);
  });

  it('native tier: capability groups above the host are approximate/host-limited (lower-only hooks)', () => {
    const big = part('nvidia-rtx-5080');
    const caps = big.data.webgl2?.d3d11;
    if (!caps) throw new Error('fixture part has WebGL 2 caps');
    caps.MAX_TEXTURE_SIZE = 65536;
    const plan = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: big },
      hostGpu: { vendorId: '0x10de', deviceId: '0x2c05', part: part('nvidia-rtx-5070-ti') },
      browser: { family: 'chromium', name: 'chromium', major: 159 },
      os: 'windows',
      tier: 'native',
    });
    expect(plan.hostSuperset?.ok).toBe(false);
    expect(entry(plan, 'gpu.webgl2')).toMatchObject({ expected: 'approximate', reason: { code: 'host-limited' } });
    expect(entry(plan, 'gpu.webgl2')?.reason?.detail).toContain('gpu.webgl2.params.MAX_TEXTURE_SIZE');
    expect(entry(plan, 'gpu.webgl')?.expected).toBe('exact');
  });

  it('native tier: plans without a host GPU, noting that the superset check was skipped', () => {
    const plan = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: undefined,
      browser: { family: 'chromium', name: 'chromium', major: 159 },
      os: 'windows',
      tier: 'native',
    });
    expect(plan.tier).toBe('native');
    expect(plan.hostSuperset?.verified).toBe(false);
    expect(plan.notes.join('\n')).toMatch(/without a host GPU/);
    expect(entry(plan, 'gpu.webgl')?.note).toMatch(/host GPU unknown/);
    expect(() =>
      planGpuMechanisms({
        profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
        hostGpu: undefined,
        browser: { family: 'chromium', name: 'chromium', major: 159 },
        os: 'windows',
        tier: 'hardware',
      }),
    ).toThrow(/needs the host GPU/);
  });

  it('renders switches and classifies WebGL parameters', () => {
    expect(
      renderArgs([
        { name: 'a', fields: [] },
        { name: 'b', value: 'x,y', fields: [] },
      ]),
    ).toEqual(['--a', '--b=x,y']);
    expect(webglParamRule('MAX_TEXTURE_SIZE')).toBe('max');
    expect(webglParamRule('MIN_PROGRAM_TEXEL_OFFSET')).toBe('min');
    expect(webglParamRule('UNIFORM_BUFFER_OFFSET_ALIGNMENT')).toBe('alignment');
    expect(webglParamRule('ALIASED_POINT_SIZE_RANGE')).toBe('range');
    expect(webglParamRule('RED_BITS')).toBe('value');
  });
});

describe('host-GPU stability workarounds on cross-vendor profiles (owner decision 7)', () => {
  const hostEntries = (plan: ReturnType<typeof planIdentityTier>) =>
    plan.entries.filter((e) => e.field.startsWith('gpu.decisions.hostWorkarounds.'));

  it('the data file lists each workaround with id, reason, citation and reviewed: false', () => {
    for (const list of Object.values(HOST_STABILITY_WORKAROUNDS))
      for (const w of list) {
        expect(w.id).toMatch(/^[a-z0-9_]+$/);
        expect(w.reason.length).toBeGreaterThan(10);
        expect(w.citation).toMatch(/gpu_driver_bug_list\.json/);
        expect(w.reviewed).toBe(false);
      }
    expect(hostStabilityWorkarounds(0x10de, 'windows').map((w) => w.id)).toEqual([
      'disable_graphite_d3d11_delay_flush',
    ]);
    expect(hostStabilityWorkarounds(0x10de, 'linux')).toEqual([]);
    expect(hostStabilityWorkarounds(0x1234, 'windows')).toEqual([]);
  });

  it('same vendor: no host workaround is added', () => {
    const plan = planIdentityTier({ ...nvHost(), part: part('nvidia-rtx-5080') }, nvHost());
    expect(hostEntries(plan)).toEqual([]);
    expect(plan.switches.filter((s) => s.fields.some((f) => f.startsWith('gpu.decisions.hostWorkarounds')))).toEqual(
      [],
    );
  });

  it("cross vendor: the host vendor's listed workarounds are applied and each is reported on its own", () => {
    const plan = planIdentityTier(intelProfile(), nvHost());
    expect(plan.args).toContain('--disable_graphite_d3d11_delay_flush');
    expect(plan.switches.find((s) => s.name === 'disable_graphite_d3d11_delay_flush')).toMatchObject({
      kind: 'gpu-workaround',
      fields: ['gpu.decisions.hostWorkarounds.disable_graphite_d3d11_delay_flush'],
    });
    expect(hostEntries(plan)).toEqual([
      expect.objectContaining({
        field: 'gpu.decisions.hostWorkarounds.disable_graphite_d3d11_delay_flush',
        expected: 'approximate',
        reason: { code: 'host-workaround', detail: expect.stringMatching(/flickering with Skia Graphite/) },
        note: expect.stringMatching(/owner decision 7.*not yet reviewed/),
        sources: expect.arrayContaining([expect.stringMatching(/entry 506/)]),
        basis: 'none',
      }),
    ]);
    expect(plan.warnings).toContain(
      'host stability workaround disable_graphite_d3d11_delay_flush is applied but not yet reviewed',
    );
  });

  it('a workaround the host list does not select for this host, or the profile already has, is not added', () => {
    const list = {
      ...HOST_STABILITY_WORKAROUNDS,
      nvidia: [
        { id: 'disable_d3d11_vp9_ksvc_decoding', reason: 'r'.repeat(12), citation: 'c', reviewed: true },
        { id: 'exit_on_context_lost', reason: 'r'.repeat(12), citation: 'c', reviewed: true }, // the profile has it
        { id: 'msaa_is_slow', reason: 'r'.repeat(12), citation: 'c', reviewed: true }, // Intel's, not the host's
      ],
    };
    const plan = planIdentityTier(intelProfile(), nvHost(), { hostStabilityWorkarounds: list });
    expect(hostEntries(plan).map((e) => e.field)).toEqual([
      'gpu.decisions.hostWorkarounds.disable_d3d11_vp9_ksvc_decoding',
    ]);
    expect(hostEntries(plan)[0]?.note).not.toMatch(/not yet reviewed/);
  });

  it('native tier: cross-vendor profiles keep the listed host workarounds too', () => {
    const intel = intelProfile();
    const browser = { family: 'chromium' as const, name: 'chromium', major: 159 };
    const plan = planGpuMechanisms({
      profileGpu: {
        backend: 'd3d11',
        ...(intel.part ? { part: intel.part } : {}),
        driver: { version: '31.0.101.5186' },
      },
      hostGpu: {
        vendorId: '0x10de',
        deviceId: '0x2c05',
        driverVersion: '32.0.16.2147',
        part: part('nvidia-rtx-5070-ti'),
      },
      browser,
      os: 'windows',
      osVersion: '10.0.26300',
      tier: 'native',
    });
    expect(plan.args).toContain('--disable_graphite_d3d11_delay_flush');
    expect(entry(plan, 'gpu.decisions.hostWorkarounds.disable_graphite_d3d11_delay_flush')?.reason?.code).toBe(
      'host-workaround',
    );
    const same = planGpuMechanisms({
      profileGpu: { backend: 'd3d11', part: part('nvidia-rtx-5080') },
      hostGpu: { vendorId: '0x10de', deviceId: '0x2c05', part: part('nvidia-rtx-5070-ti') },
      browser,
      os: 'windows',
      tier: 'native',
    });
    expect(same.entries.filter((e) => e.field.startsWith('gpu.decisions.hostWorkarounds'))).toEqual([]);
  });
});

describe('basis from the profile part provenance (ADR 0010 section 5, owner decision 5)', () => {
  it('labels inferred part values inferred, measured ones measured and PCI-derived decisions by the PCI label', () => {
    expect(partBasisAt(part('nvidia-rtx-5080'), 'data.webgl.d3d11.MAX_TEXTURE_SIZE')).toBe('inferred');
    expect(partBasisAt(part('nvidia-rtx-5080'), 'data.webgpu.chromium.limits')).toBe('inferred');
    expect(partBasisAt(part('nvidia-rtx-5070-ti'), 'data.webgpu.chromium.limits')).toBe('measured');
    expect(partBasisAt(part('nvidia-rtx-5070-ti'), 'data.nothing')).toBeUndefined();

    const inferred = planIdentityTier({ ...nvHost(), part: part('nvidia-rtx-5080') }, nvHost());
    expect(entry(inferred, 'gpu.webgl.params.MAX_TEXTURE_SIZE')?.basis).toBe('inferred');
    expect(entry(inferred, 'gpu.webgl.unmaskedRenderer')?.basis).toBe('inferred');
    expect(entry(inferred, 'gpu.webgpu.adapterInfo.vendor')?.basis).toBe('public');
    expect(entry(inferred, 'gpu.webgpu.limits')?.basis).toBe('inferred');
    expect(entry(inferred, 'gpu.backend')?.basis).toBeUndefined();

    const measured = planIdentityTier({ ...nvHost(), part: part('nvidia-rtx-5070-ti') }, nvHost());
    expect(entry(measured, 'gpu.webgl.params.MAX_TEXTURE_SIZE')?.basis).toBe('measured');
    const intel = planIdentityTier(intelProfile(), nvHost());
    expect(entry(intel, 'gpu.decisions.workarounds')?.basis).toBe('public'); // relabelled part: decisions from the PCI ids
  });
});
