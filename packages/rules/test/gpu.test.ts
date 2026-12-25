import { describe, expect, it } from 'vitest';
import { compileTemplate, researchData } from '../src/index.js';
import { consistentProfile, outcome, paths, rtx5070Ti, variant } from './fixtures.js';

const D3D11_ID = 'gpu.identity.webgl.chromium.d3d11';
const LIMITS = 'gpu.webgpu.chromium.limits';

describe('gpu.backend-for-os', () => {
  it('passes D3D11 and Vulkan on Windows for Edge', () => {
    expect(outcome('gpu.backend-for-os', consistentProfile()).status).toBe('passed');
    const vulkan = variant((p) => {
      if (p.gpu) p.gpu.backend = 'vulkan';
    });
    expect(outcome('gpu.backend-for-os', vulkan).status).toBe('passed');
  });

  it('fails D3D11 on Linux and suggests the Linux default', () => {
    const p = variant((d) => {
      d.os = { name: 'linux', version: '24.04', distribution: 'ubuntu' };
    });
    const o = outcome('gpu.backend-for-os', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual(['gpu.backend']);
    expect(o.violations[0]?.message).toMatch(/no d3d11 backend on linux; backends on linux: opengl, vulkan/);
    expect(o.violations[0]?.fix).toEqual({ 'gpu.backend': 'opengl' });
  });

  it('fails d3d12 (a Dawn backend, not an ANGLE one) and Metal on Windows', () => {
    for (const backend of ['d3d12', 'metal'] as const) {
      const p = variant((d) => {
        if (d.gpu) d.gpu.backend = backend;
      });
      expect(outcome('gpu.backend-for-os', p).status, backend).toBe('failed');
    }
  });

  it('does not apply to Firefox or to OSes research has no backend data for', () => {
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
    });
    expect(outcome('gpu.backend-for-os', firefox).status).toBe('not-applicable');
    const android = variant((d) => {
      d.os = { name: 'android', version: '16' };
    });
    expect(outcome('gpu.backend-for-os', android).status).toBe('not-applicable');
  });
});

describe('gpu.webgl-limits-match', () => {
  it('passes when the WebGL values are the part values', () => {
    expect(outcome('gpu.webgl-limits-match', consistentProfile(), {}).status).toBe('passed');
  });

  it('fails a D3D11 MAX_TEXTURE_SIZE the part does not have (32768 is the Vulkan value on this card)', () => {
    const p = variant((d) => {
      const w = d.gpu?.webgl?.d3d11;
      if (w) w.MAX_TEXTURE_SIZE = 32768;
    });
    const o = outcome('gpu.webgl-limits-match', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]).toMatchObject({
      paths: ['gpu.webgl.d3d11.MAX_TEXTURE_SIZE'],
      fix: { 'gpu.webgl.d3d11.MAX_TEXTURE_SIZE': 16384 },
    });
  });

  it('fails an extension the GPU part does not list', () => {
    const p = variant((d) => {
      const w = d.gpu?.webgl2?.d3d11;
      if (w) w.extensions = [...(w.extensions ?? []), 'WEBGL_not_a_real_extension'];
    });
    const o = outcome('gpu.webgl-limits-match', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/not on the GPU: WEBGL_not_a_real_extension/);
  });

  it('fails a backend the part has no WebGL data for', () => {
    const p = variant((d) => {
      if (d.gpu) d.gpu.backend = 'vulkan';
    });
    const o = outcome('gpu.webgl-limits-match', p);
    expect(o.status).toBe('failed');
    expect(paths(o)).toEqual(['gpu.backend']);
  });

  it('does not apply without the part in the context', () => {
    expect(outcome('gpu.webgl-limits-match', consistentProfile(), { parts: {} }).status).toBe('not-applicable');
  });
});

describe('gpu.webgpu-tier', () => {
  const setLimit = (name: string, value: number) =>
    variant((d) => {
      const limits = d.gpu?.webgpu?.chromium?.limits as Record<string, number> | undefined;
      if (limits) limits[name] = value;
    });

  it('passes the measured limits, which are all Chromium 159 tier values', () => {
    expect(outcome('gpu.webgpu-tier', consistentProfile()).status).toBe('passed');
  });

  it('fails a limit that is not a tier value', () => {
    const o = outcome('gpu.webgpu-tier', setLimit('maxBufferSize', 3_000_000_000));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual([`${LIMITS}.maxBufferSize`]);
    expect(o.violations[0]?.message).toMatch(/not a tier value in Chromium 159\.0\.8154\.112 \(compat=268435456/);
  });

  it('fails limits of one group that fall in different tiers', () => {
    // maxComputeInvocationsPerWorkgroup 256 is tier0, while the workgroup sizes stay at tier1 (1024).
    const o = outcome('gpu.webgpu-tier', setLimit('maxComputeInvocationsPerWorkgroup', 256));
    expect(o.status).toBe('failed');
    const group = o.violations.find((v) => v.message.includes('LIMITS_WORKGROUP_SIZE'));
    expect(group?.paths).toContain(`${LIMITS}.maxComputeInvocationsPerWorkgroup`);
    expect(group?.paths).toContain(`${LIMITS}.maxComputeWorkgroupSizeX`);
  });

  it('fails maxStorageBufferBindingSize above maxBufferSize', () => {
    const o = outcome('gpu.webgpu-tier', setLimit('maxStorageBufferBindingSize', 4294967292));
    expect(o.violations.some((v) => v.message.includes('NormalizeLimits'))).toBe(true);
  });

  it('accepts maxStorageBufferBindingSize clamped to maxBufferSize by NormalizeLimits (apart from the part check)', () => {
    const o = outcome('gpu.webgpu-tier', setLimit('maxStorageBufferBindingSize', 2147483648));
    expect(o.violations.map((v) => v.message)).toEqual([
      'maxStorageBufferBindingSize is 2147483648 but gpu/nvidia-rtx-5070-ti has 2147483644',
    ]);
  });

  it('fails a valid tier value that differs from the GPU part', () => {
    const p = variant((d) => {
      const limits = d.gpu?.webgpu?.chromium?.limits as Record<string, number> | undefined;
      if (!limits) return;
      // Both tier0 (8192), so the group stays consistent; only the part comparison fails.
      limits.maxTextureDimension1D = 8192;
      limits.maxTextureDimension2D = 8192;
      limits.maxTextureArrayLayers = 256;
    });
    const o = outcome('gpu.webgpu-tier', p);
    expect(o.violations.map((v) => v.paths[0])).toEqual([
      `${LIMITS}.maxTextureArrayLayers`,
      `${LIMITS}.maxTextureDimension1D`,
      `${LIMITS}.maxTextureDimension2D`,
    ]);
  });

  it('fails a limit name Dawn does not tier', () => {
    const o = outcome('gpu.webgpu-tier', setLimit('maxWarpCount', 32));
    expect(o.violations[0]?.message).toMatch(/maxWarpCount is not a limit Dawn tiers/);
  });

  it('applies only to the Chromium milestone the tier data was read from', () => {
    const chrome158 = variant((d) => {
      d.browser = { name: 'chrome', version: '158.0.8127.109' };
    });
    expect(researchData.webgpuTiers.chromiumMajor).toBe(159);
    expect(outcome('gpu.webgpu-tier', chrome158).status).toBe('not-applicable');
  });
});

describe('gpu.renderer-format', () => {
  const setIdentity = (key: 'unmaskedRenderer' | 'unmaskedVendor' | 'renderer' | 'vendor', value: string) =>
    variant((d) => {
      const id = d.gpu?.identity?.webgl?.chromium?.d3d11;
      if (id) id[key] = value;
    });

  it('passes the measured D3D11 strings', () => {
    expect(rtx5070Ti.data.identity?.webgl?.chromium?.d3d11?.unmaskedRenderer).toBe(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(outcome('gpu.renderer-format', consistentProfile()).status).toBe('passed');
  });

  it('fails a renderer string that does not follow the D3D11 template', () => {
    const o = outcome(
      'gpu.renderer-format',
      setIdentity('unmaskedRenderer', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)'),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual([`${D3D11_ID}.unmaskedRenderer`]);
    expect(o.violations[0]?.message).toMatch(/does not follow the angle-d3d11 format/);
  });

  it('fails lower-case device ids, mismatched shader models and the non-WebGL version suffix', () => {
    for (const s of [
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002c05) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_4_1, D3D11)',
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11-32.0.16.2147)',
    ]) {
      expect(outcome('gpu.renderer-format', setIdentity('unmaskedRenderer', s)).status, s).toBe('failed');
    }
  });

  it("fails a device id or vendor that is not the part's PCI identity", () => {
    const device = outcome(
      'gpu.renderer-format',
      setIdentity(
        'unmaskedRenderer',
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 (0x00002C02) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      ),
    );
    expect(device.violations[0]?.paths).toEqual([`${D3D11_ID}.unmaskedRenderer`, 'gpu.pci.device']);
    const vendor = outcome(
      'gpu.renderer-format',
      setIdentity(
        'unmaskedRenderer',
        'ANGLE (AMD, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      ),
    );
    expect(vendor.violations[0]?.paths).toEqual([`${D3D11_ID}.unmaskedRenderer`, 'gpu.pci.vendor']);
    const unmaskedVendor = outcome('gpu.renderer-format', setIdentity('unmaskedVendor', 'Google Inc. (AMD)'));
    expect(unmaskedVendor.violations[0]?.paths).toEqual([`${D3D11_ID}.unmaskedVendor`, 'gpu.pci.vendor']);
  });

  it('fails masked strings other than Chromium\'s "WebKit WebGL" / "WebKit"', () => {
    const o = outcome('gpu.renderer-format', setIdentity('renderer', 'NVIDIA GeForce RTX 5070 Ti'));
    expect(o.violations[0]).toMatchObject({
      paths: [`${D3D11_ID}.renderer`],
      fix: { [`${D3D11_ID}.renderer`]: 'WebKit WebGL' },
    });
  });

  it('fails identity strings for a backend without an ANGLE format (d3d12)', () => {
    const p = variant((d) => {
      const chromium = d.gpu?.identity?.webgl?.chromium;
      if (chromium) chromium.d3d12 = { unmaskedRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti, D3D12)' };
    });
    const o = outcome('gpu.renderer-format', p);
    expect(o.violations[0]?.message).toMatch(/no renderer string format for d3d12/);
  });

  it('compiles every ANGLE template so that the strings confirmed on the dev host match it', () => {
    const confirmed = researchData.angle.formats.filter(
      (f): f is typeof f & { confirmedOnDevHost: string } =>
        typeof (f as { confirmedOnDevHost?: unknown }).confirmedOnDevHost === 'string' && f.backend !== undefined,
    );
    expect(confirmed.map((f) => f.id).sort()).toEqual(['angle-d3d11', 'angle-vulkan']);
    for (const f of confirmed) expect(compileTemplate(f.template).regex.test(f.confirmedOnDevHost), f.id).toBe(true);
  });
});

describe('gpu.hw-decode-matches', () => {
  it('passes the measured decode answers', () => {
    expect(outcome('gpu.hw-decode-matches', consistentProfile()).status).toBe('passed');
  });

  it("warns when a hardware-decode answer differs from the GPU's", () => {
    const p = variant((d) => {
      const cfg = d.gpu?.video?.videoDecoderConfig as Record<string, boolean> | undefined;
      if (cfg) cfg['av1:prefer-hardware'] = false;
    });
    const o = outcome('gpu.hw-decode-matches', p);
    expect(o).toMatchObject({ status: 'failed', severity: 'warning' });
    expect(o.violations[0]?.paths).toEqual(['gpu.video.videoDecoderConfig.av1:prefer-hardware']);
  });

  it('warns on a MediaCapabilities answer that differs from the part', () => {
    const p = variant((d) => {
      const info = d.gpu?.video?.decodingInfo as Record<string, object> | undefined;
      if (info) info['av1-main-8bit@2160p60'] = { supported: true, smooth: false, powerEfficient: false };
    });
    expect(outcome('gpu.hw-decode-matches', p).violations[0]?.severity).toBe('warning');
  });
});

describe('gpu.dual-gpu-required', () => {
  it('passes high-performance on the discrete (desktop) RTX 5070 Ti', () => {
    expect(consistentProfile().gpu?.formFactor).toBe('desktop');
    expect(outcome('gpu.dual-gpu-required', consistentProfile()).status).toBe('passed');
  });

  it('fails high-performance on an integrated GPU without a secondary GPU', () => {
    const p = variant((d) => {
      if (d.gpu) d.gpu.formFactor = 'integrated';
    });
    const o = outcome('gpu.dual-gpu-required', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'gpu.powerPreference': 'default' });
  });

  it('passes an integrated GPU with a secondary GPU, and does not apply without a form factor', () => {
    const dual = variant((d) => {
      if (d.gpu) {
        d.gpu.formFactor = 'integrated';
        d.gpu.secondary = 'gpu/nvidia-rtx-5070-ti';
      }
    });
    expect(outcome('gpu.dual-gpu-required', dual).status).toBe('passed');
    const unknown = variant((d) => {
      if (d.gpu) delete d.gpu.formFactor;
    });
    expect(outcome('gpu.dual-gpu-required', unknown).status).toBe('not-applicable');
  });
});
