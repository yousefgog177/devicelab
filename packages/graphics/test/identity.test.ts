import { describe, expect, it } from 'vitest';
import { ANGLE_DATA } from '../src/generated/angle.js';
import { DAWN_GPU_INFO } from '../src/generated/dawn-gpu-info.js';
import {
  ANGLE_VENDOR_IDS,
  angleVendorString,
  chromiumIdentity,
  chromiumWebGpuAdapterInfo,
  dawnAdapterIdentity,
  dawnJsEnumCase,
  firefoxIdentity,
  firefoxSanitizeRenderer,
  firefoxSanitizeVendor,
  identityForPart,
  safariIdentity,
  sanitizeAmdGlRenderer,
  sanitizeGlVersion,
} from '../src/index.js';
import { PART_IDS, part, readJson } from './helpers.js';

const fmt = (id: string) => {
  const f = ANGLE_DATA.formats.find((x) => x.id === id);
  if (!f) throw new Error(`format ${id} missing`);
  return f;
};

describe('Chromium (ANGLE) identity', () => {
  it('D3D11 reproduces the dev-host string recorded in angle-strings.json', () => {
    const id = chromiumIdentity({
      backend: 'd3d11',
      vendorId: '0x10de',
      deviceId: '0x2c05',
      deviceName: 'NVIDIA GeForce RTX 5070 Ti',
      d3dFeatureLevel: '12.1',
    });
    expect(id.unmaskedRenderer).toBe(fmt('angle-d3d11').confirmedOnDevHost);
    expect(id.unmaskedVendor).toBe(fmt('chromium-unmasked-vendor').confirmedOnDevHost);
    expect(id).toMatchObject({ vendor: 'WebKit', renderer: 'WebKit WebGL', format: 'angle-d3d11' });
  });

  it('D3D11 follows the format template exactly', () => {
    const template = fmt('angle-d3d11').template;
    const expected = template
      .replace('{vendorShort}', 'Intel')
      .replace('{dxgiAdapterDescription}', 'Intel(R) Iris(R) Xe Graphics')
      .replace('{deviceId:0x%08X}', '0x00009A49')
      .replaceAll('{sm}', '5_0');
    const id = chromiumIdentity({
      backend: 'd3d11',
      vendorId: 0x8086,
      deviceId: 0x9a49,
      deviceName: 'Intel(R) Iris(R) Xe Graphics',
    });
    expect(id.unmaskedRenderer).toBe(expected);
    expect(id.assumptions).toContain('D3D feature level >= 11_0 (shader model 5_0)');
  });

  it('D3D11on12, feature level 10_1, non-WebGL form and comma removal', () => {
    const base = { vendorId: '0x10de', deviceId: '0x2c05', deviceName: 'NVIDIA GeForce RTX 5070 Ti' } as const;
    expect(chromiumIdentity({ ...base, backend: 'd3d11on12' }).unmaskedRenderer).toBe(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11on12 vs_5_0 ps_5_0, D3D11)',
    );
    expect(chromiumIdentity({ ...base, backend: 'd3d11', d3dFeatureLevel: '10_1' }).unmaskedRenderer).toContain(
      'vs_4_1 ps_4_1',
    );
    expect(
      chromiumIdentity({ ...base, backend: 'd3d11', webgl: false, driverVersion: '32.0.16.2147' }).unmaskedRenderer,
    ).toBe(part('nvidia-rtx-5070-ti').data.decisions?.d3d11?.nonWebglRendererString);
    expect(
      chromiumIdentity({ backend: 'd3d11', vendorId: 0x1002, deviceId: 0x7480, deviceName: 'AMD Radeon RX 7600, rev' })
        .unmaskedRenderer,
    ).toBe('ANGLE (AMD, AMD Radeon RX 7600 rev (0x00007480) Direct3D11 vs_5_0 ps_5_0, D3D11)');
  });

  it('WARP, Vulkan and SwiftShader reproduce the dev-host probe strings (gpu-identity-options section 6)', () => {
    expect(chromiumIdentity({ backend: 'd3d11-warp' }).unmaskedRenderer).toBe(
      'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    const vk = chromiumIdentity({
      backend: 'vulkan',
      vendorId: '0x10de',
      deviceId: '0x2c05',
      deviceName: 'NVIDIA GeForce RTX 5070 Ti',
      vulkan: { apiVersion: '1.4.357', driverName: 'NVIDIA' },
    });
    expect(vk.unmaskedRenderer).toBe(fmt('angle-vulkan').confirmedOnDevHost);
    const ss = chromiumIdentity({ backend: 'swiftshader' });
    expect(ss.unmaskedRenderer).toBe(
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    );
    expect(ss.unmaskedVendor).toBe('Google Inc. (Google)');
  });

  it('OpenGL / GLES and Metal formats', () => {
    const gl = chromiumIdentity({
      backend: 'opengl',
      gl: {
        vendor: 'AMD',
        renderer: 'AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, DRM 3.54, 6.5.0-generic)',
        version: '4.6 (Core Profile) Mesa 24.0.5',
        amdSanitize: true,
      },
    });
    expect(gl.unmaskedRenderer).toBe('ANGLE (AMD, AMD Radeon RX 7600 (radeonsi navi33 LLVM 17.0.6), OpenGL 4.6)');
    expect(gl.unmaskedVendor).toBe('Google Inc. (AMD)');
    expect(sanitizeAmdGlRenderer('AMD Radeon Graphics (DRM 3.40.0, 5.10.0)')).toBe('AMD Radeon Graphics');
    expect(sanitizeGlVersion('OpenGL ES 3.2 V@0502.0', true, false)).toBe('OpenGL ES 3.2');
    const mtl = chromiumIdentity({ backend: 'metal', vendorId: '0x106b', deviceId: '0x0', deviceName: 'Apple M2' });
    expect(mtl.unmaskedRenderer).toBe('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)');
  });

  it('refuses to invent driver-provided names', () => {
    expect(() => chromiumIdentity({ backend: 'd3d11', vendorId: '0x10de', deviceId: '0x2c05' })).toThrow(/deviceName/);
    expect(() =>
      chromiumIdentity({ backend: 'vulkan', vendorId: '0x10de', deviceId: '0x2c05', deviceName: 'x' }),
    ).toThrow(/apiVersion/);
  });

  it('ANGLE vendor ids agree with Dawn gpu_info.json where both list the vendor', () => {
    const dawn = new Map(DAWN_GPU_INFO.vendors.map((v) => [Number.parseInt(v.id, 16), v.nameOverride ?? v.name]));
    const pairs: [string, string][] = [
      ['AMD', 'AMD'],
      ['APPLE', 'Apple'],
      ['ARM', 'ARM'],
      ['BROADCOM', 'Broadcom'],
      ['GOOGLE', 'Google'],
      ['INTEL', 'Intel'],
      ['MESA', 'Mesa'],
      ['MICROSOFT', 'Microsoft'],
      ['NVIDIA', 'Nvidia'],
      ['POWERVR', 'Img Tec'],
      ['QUALCOMM', 'Qualcomm'],
      ['QUALCOMM_DXGI', 'Qualcomm'],
      ['SAMSUNG', 'Samsung'],
    ];
    for (const [sym, dawnName] of pairs) expect(dawn.get(ANGLE_VENDOR_IDS[sym] ?? -1), sym).toBe(dawnName);
    expect(angleVendorString(0x10de)).toBe('NVIDIA');
    expect(angleVendorString(0x5143)).toBe('Qualcomm');
    expect(angleVendorString(0x1234)).toBe('0x00001234');
  });

  it('every part stores the string the generator derives from its PCI ids and name', () => {
    for (const id of PART_IDS) {
      const p = part(id);
      const stored = p.data.identity?.webgl?.chromium?.d3d11;
      const derived = chromiumIdentity({
        backend: 'd3d11',
        vendorId: p.data.pci.vendor,
        deviceId: p.data.pci.device,
        deviceName: p.meta?.name ?? '',
      });
      expect(derived.unmaskedRenderer, id).toBe(stored?.unmaskedRenderer);
      expect(derived.unmaskedVendor, id).toBe(stored?.unmaskedVendor);
      expect(identityForPart(p, { backend: 'd3d11' })).toMatchObject({
        provenance: 'data',
        unmaskedRenderer: stored?.unmaskedRenderer,
      });
      const vk = identityForPart(p, { backend: 'vulkan', vulkan: { apiVersion: '1.4.357', driverName: 'NVIDIA' } });
      expect(vk.provenance).toBe('derived');
      expect(vk.assumptions[0]).toMatch(/part name/);
    }
  });
});

describe('Firefox identity (SanitizeRenderer port)', () => {
  it('buckets the angle-strings.json examples', () => {
    expect(
      firefoxSanitizeRenderer(
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      ),
    ).toBe('ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar');
    // angle-strings.json predictions for the Linux subjects
    expect(firefoxSanitizeRenderer('NVIDIA GeForce RTX 4060/PCIe/SSE2')).toBe('NVIDIA GeForce GTX 980, or similar');
    expect(firefoxSanitizeRenderer('Mesa Intel(R) UHD Graphics 770 (ADL-S GT1)')).toBe(
      'Intel(R) HD Graphics 400, or similar',
    );
    expect(firefoxSanitizeRenderer('AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, DRM 3.54, 6.5.0-generic)')).toBe(
      'Radeon R9 200 Series, or similar',
    );
    expect(
      firefoxSanitizeRenderer(
        'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      ),
    ).toBe('ANGLE (Intel, Intel(R) HD Graphics Direct3D11 vs_5_0 ps_5_0), or similar');
    expect(firefoxSanitizeRenderer('ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Version 15.3 (Build 24D60))')).toBe(
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M1), or similar',
    );
    expect(firefoxSanitizeRenderer('ANGLE (Samsung Xclipse 940) on Vulkan 1.3.264')).toBe(
      'ANGLE (Samsung Xclipse 920) on Vulkan, or similar',
    );
    expect(firefoxSanitizeRenderer('Something Unknown')).toBe('Generic Renderer');
    expect(firefoxSanitizeVendor('NVIDIA Corporation')).toBe('NVIDIA Corporation');
    expect(firefoxSanitizeVendor('ARM')).toBe('Other');
  });

  it('applies the default prefs and the native override prefs', () => {
    const raw = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)';
    const id = firefoxIdentity({ rawRenderer: raw, rawVendor: 'Google Inc. (NVIDIA)' });
    expect(id).toMatchObject({
      vendor: 'Mozilla',
      unmaskedVendor: 'Google Inc. (NVIDIA)',
      unmaskedRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar',
    });
    expect(id.renderer).toBe(id.unmaskedRenderer);
    const overridden = firefoxIdentity({
      rawRenderer: raw,
      rawVendor: 'x',
      prefs: {
        'webgl.override-unmasked-renderer':
          'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics (0x000056A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      },
    });
    expect(overridden.unmaskedRenderer).toBe(
      'ANGLE (Intel, Intel(R) Arc(TM) A750 Graphics Direct3D11 vs_5_0 ps_5_0), or similar',
    );
    expect(identityForPart(part('nvidia-rtx-5080'), { family: 'gecko', backend: 'd3d11' }).unmaskedRenderer).toBe(
      'ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar',
    );
  });

  it('Safari fixed strings', () => {
    expect(safariIdentity()).toMatchObject({
      unmaskedVendor: 'Apple Inc.',
      unmaskedRenderer: 'Apple GPU',
      vendor: 'WebKit',
    });
  });
});

describe('WebGPU adapter identity (Dawn gpu_info.json)', () => {
  it('js_enum_case', () => {
    expect(dawnJsEnumCase('Gen 12 LP')).toBe('gen-12lp');
    expect(dawnJsEnumCase('RDNA 3')).toBe('rdna-3');
    expect(dawnJsEnumCase('Xe 2 HPG')).toBe('xe-2hpg');
    expect(dawnJsEnumCase('Img Tec')).toBe('img-tec');
  });

  it('every part adapterInfo matches the Dawn derivation', () => {
    for (const id of PART_IDS) {
      const p = part(id);
      const info = p.data.webgpu?.chromium?.adapterInfo;
      expect(chromiumWebGpuAdapterInfo(p.data.pci.vendor, p.data.pci.device), id).toEqual({
        vendor: info?.vendor,
        architecture: info?.architecture,
        device: info?.device,
        description: info?.description,
      });
    }
  });

  it('matches the webgpu-tiers.json adapter-info records', () => {
    const j = readJson<{
      records: {
        kind: string;
        vendor: string;
        device: string;
        adapterInfo: { vendor: string; architecture: string };
      }[];
    }>('research/hardware/webgpu-tiers.json');
    const recs = j.records.filter((r) => r.kind === 'adapter-info');
    expect(recs.length).toBeGreaterThan(3);
    for (const r of recs) {
      const d = dawnAdapterIdentity(r.vendor, r.device);
      expect({ vendor: d.vendor, architecture: d.architecture }, `${r.vendor}:${r.device}`).toEqual(
        r.adapterInfo && {
          vendor: r.adapterInfo.vendor,
          architecture: r.adapterInfo.architecture,
        },
      );
    }
  });

  it('special adapters and masks', () => {
    expect(dawnAdapterIdentity(0x1ae0, 0xc0de)).toMatchObject({ vendor: 'google', architecture: 'swiftshader' });
    expect(dawnAdapterIdentity(0x1414, 0x8c)).toMatchObject({ vendor: 'microsoft', architecture: 'warp' });
    expect(dawnAdapterIdentity(0x5143, 0x43050a01)).toMatchObject({ vendor: 'qualcomm', architecture: 'adreno-7xx' });
    expect(dawnAdapterIdentity(0x106b, 0)).toMatchObject({ vendor: 'apple', architecture: '' });
    expect(dawnAdapterIdentity(0x1234, 1)).toEqual({ vendor: '', architecture: '' });
  });
});
