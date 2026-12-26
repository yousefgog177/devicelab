import { describe, expect, it } from 'vitest';
import {
  buildGpuOverlay,
  clampOverlayValue,
  classifyGpuReadback,
  GPU_OVERLAY_SOURCE_URL,
  gpuReadbackExpression,
  gpuReadbackValue,
} from '../src/index.js';

const RENDERER = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 (0x00002C02) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const HOST_RENDERER = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)';

const E = {
  MAX_TEXTURE_SIZE: 0x0d33,
  MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c,
  ALIASED_POINT_SIZE_RANGE: 0x846d,
  RED_BITS: 0x0d52,
  VERTEX_SHADER: 0x8b31,
  HIGH_FLOAT: 0x8df2,
};

/** A minimal realm with WebGL and WebGPU classes whose values are the "host" GPU's. */
function fakeRealm() {
  const host: Record<number, unknown> = {
    [E.MAX_TEXTURE_SIZE]: 8192,
    [E.MAX_CUBE_MAP_TEXTURE_SIZE]: 16384,
    [E.ALIASED_POINT_SIZE_RANGE]: new Float32Array([1, 2048]),
    [E.RED_BITS]: 8,
    37446: HOST_RENDERER,
  };
  const enabled: string[] = [];
  class WebGLShaderPrecisionFormat {
    constructor(
      readonly rangeMin: number,
      readonly rangeMax: number,
      readonly precision: number,
    ) {}
  }
  class WebGLRenderingContext {
    getParameter(p: number) {
      return host[p] ?? null;
    }
    getSupportedExtensions() {
      return ['ANGLE_instanced_arrays', 'OES_texture_float', 'WEBGL_debug_renderer_info'];
    }
    getExtension(name: string) {
      enabled.push(name);
      return { name };
    }
    getShaderPrecisionFormat(_shaderType: number, _precisionType: number) {
      return new WebGLShaderPrecisionFormat(127, 127, 23);
    }
  }
  for (const [k, v] of Object.entries(E)) Object.assign(WebGLRenderingContext.prototype, { [k]: v });
  const limitValues = { maxTextureDimension2D: 16384, maxBindGroups: 4, minUniformBufferOffsetAlignment: 256 };
  class GPUSupportedLimits {
    get maxTextureDimension2D() {
      return limitValues.maxTextureDimension2D;
    }
    get maxBindGroups() {
      return limitValues.maxBindGroups;
    }
    get minUniformBufferOffsetAlignment() {
      return limitValues.minUniformBufferOffsetAlignment;
    }
  }
  class GPUAdapterInfo {
    get vendor() {
      return 'nvidia';
    }
    get architecture() {
      return 'blackwell';
    }
    get subgroupMinSize() {
      return 32;
    }
  }
  const limits = new GPUSupportedLimits();
  const info = new GPUAdapterInfo();
  const features = new Set(['texture-compression-bc', 'shader-f16', 'timestamp-query']);
  const requested: unknown[] = [];
  class GPUAdapter {
    get limits() {
      return limits;
    }
    get features() {
      return features;
    }
    get info() {
      return info;
    }
    requestDevice(desc?: unknown) {
      requested.push(desc);
      return Promise.resolve({ device: true });
    }
  }
  class GPUDevice {}
  class GPU {
    get wgslLanguageFeatures() {
      return new Set(['packed_4x8_integer_dot_product', 'pointer_composite_access']);
    }
    getPreferredCanvasFormat() {
      return 'rgba8unorm';
    }
  }
  const realm = {
    WebGLRenderingContext,
    GPUSupportedLimits,
    GPUAdapterInfo,
    GPUAdapter,
    GPUDevice,
    GPU,
  };
  return { realm, enabled, requested, gl: () => new WebGLRenderingContext(), adapter: () => new GPUAdapter() };
}

const overlay = buildGpuOverlay([
  { field: 'gpu.webgl.unmaskedRenderer', value: RENDERER },
  { field: 'gpu.webgl.params.MAX_TEXTURE_SIZE', value: 16384 },
  { field: 'gpu.webgl.params.MAX_CUBE_MAP_TEXTURE_SIZE', value: 4096 },
  { field: 'gpu.webgl.params.ALIASED_POINT_SIZE_RANGE', value: [1, 1024] },
  { field: 'gpu.webgl.params.RED_BITS', value: 10 },
  { field: 'gpu.webgl.extensions', value: ['ANGLE_instanced_arrays', 'WEBGL_debug_renderer_info', 'EXT_missing'] },
  { field: 'gpu.webgl.precision', value: { 'VERTEX_SHADER.HIGH_FLOAT': [127, 127, 10] } },
  { field: 'gpu.webgpu.adapterInfo.vendor', value: 'nvidia-profile' },
  {
    field: 'gpu.webgpu.limits',
    value: { maxTextureDimension2D: 8192, maxBindGroups: 8, minUniformBufferOffsetAlignment: 512 },
  },
  { field: 'gpu.webgpu.features', value: ['texture-compression-bc', 'timestamp-query', 'float32-filterable'] },
  { field: 'gpu.webgpu.wgslLanguageFeatures', value: ['packed_4x8_integer_dot_product'] },
  { field: 'gpu.webgpu.preferredCanvasFormat', value: 'bgra8unorm' },
  { field: 'gpu.video.capabilities', value: { h264: true } },
]);

function install() {
  const f = fakeRealm();
  // `globalThis` inside the script is the fake realm's global (a sloppy-mode parameter shadows it).
  new Function('globalThis', overlay.source)(f.realm);
  return f;
}

describe('buildGpuOverlay', () => {
  it('lists the fields the script delivers and the ones it leaves to another component', () => {
    expect(overlay.fields).toContain('gpu.webgl.unmaskedRenderer');
    expect(overlay.fields).toContain('gpu.webgpu.limits');
    // Execution properties are delivered as the browser reports them; the read-back decides their status.
    expect(overlay.fields).toContain('gpu.webgl.params.RED_BITS');
    expect(overlay.spec.webgl?.params.RED_BITS).toBeUndefined();
    expect(overlay.notDelivered.map((n) => n.field)).toEqual(['gpu.video.capabilities']);
  });

  it('is a plain script that names itself and does not disguise its functions', () => {
    expect(overlay.source).toContain(`//# sourceURL=${GPU_OVERLAY_SOURCE_URL}`);
    expect(overlay.source).not.toMatch(/toString\s*=|Function\.prototype\.toString|\[native code\]/);
  });
});

describe('the GPU values script in a realm', () => {
  it('replaces identity strings and clamps limits to what the browser reports', () => {
    const { gl } = install();
    const c = gl();
    expect(c.getParameter(0x9246)).toBe(RENDERER);
    // Profile above the host: the host value (never more than the host GPU has).
    expect(c.getParameter(E.MAX_TEXTURE_SIZE)).toBe(8192);
    // Profile below the host: lowered to the profile.
    expect(c.getParameter(E.MAX_CUBE_MAP_TEXTURE_SIZE)).toBe(4096);
    const range = c.getParameter(E.ALIASED_POINT_SIZE_RANGE);
    expect(range).toBeInstanceOf(Float32Array);
    expect(Array.from(range as Float32Array)).toEqual([1, 1024]);
    // Execution property: the browser's value.
    expect(c.getParameter(E.RED_BITS)).toBe(8);
  });

  it('intersects the extensions and does not enable a hidden one', () => {
    const { gl, enabled } = install();
    const c = gl();
    expect(c.getSupportedExtensions()).toEqual(['ANGLE_instanced_arrays', 'WEBGL_debug_renderer_info']);
    expect(c.getExtension('OES_texture_float')).toBeNull();
    expect(c.getExtension('angle_instanced_arrays')).toEqual({ name: 'angle_instanced_arrays' });
    expect(enabled).toEqual(['angle_instanced_arrays']);
  });

  it('lowers precision formats only', () => {
    const { gl } = install();
    const f = gl().getShaderPrecisionFormat(E.VERTEX_SHADER, E.HIGH_FLOAT);
    expect([f.rangeMin, f.rangeMax, f.precision]).toEqual([127, 127, 10]);
  });

  it('clamps WebGPU limits, intersects features and enforces them in requestDevice', async () => {
    const { adapter, requested, realm } = install();
    const a = adapter();
    expect(a.limits.maxTextureDimension2D).toBe(8192);
    expect(a.limits.maxBindGroups).toBe(4);
    expect(a.limits.minUniformBufferOffsetAlignment).toBe(512);
    expect(a.limits).toBeInstanceOf(realm.GPUSupportedLimits);
    expect(a.limits).toBe(a.limits);
    expect([...a.features]).toEqual(['texture-compression-bc', 'timestamp-query']);
    expect(a.features.has('shader-f16')).toBe(false);
    expect(a.info.vendor).toBe('nvidia-profile');
    expect(a.info.architecture).toBe('blackwell');
    expect(a.info.subgroupMinSize).toBe(32);
    await expect(a.requestDevice({ requiredFeatures: ['shader-f16'] })).rejects.toBeInstanceOf(TypeError);
    await expect(a.requestDevice({ requiredLimits: { maxTextureDimension2D: 16384 } })).rejects.toMatchObject({
      name: 'OperationError',
    });
    await expect(a.requestDevice({ requiredLimits: { maxTextureDimension2D: 8192 } })).resolves.toEqual({
      device: true,
    });
    expect(requested).toHaveLength(1);
    const g = new realm.GPU();
    expect([...g.wgslLanguageFeatures]).toEqual(['packed_4x8_integer_dot_product']);
    expect(g.getPreferredCanvasFormat()).toBe('bgra8unorm');
  });
});

describe('clampOverlayValue', () => {
  it('follows the lower-only rule per value class (ADR 0008 section 2)', () => {
    expect(clampOverlayValue('max', 16384, 8192)).toBe(8192);
    expect(clampOverlayValue('max', 4096, 8192)).toBe(4096);
    expect(clampOverlayValue('min', -8, -12)).toBe(-8);
    expect(clampOverlayValue('min', -16, -12)).toBe(-12);
    expect(clampOverlayValue('alignment', 512, 256)).toBe(512);
    expect(clampOverlayValue('alignment', 128, 256)).toBe(256);
    expect(clampOverlayValue('alignment', 768, 256)).toBe(256);
    expect(clampOverlayValue('range', [0.5, 4096], [1, 2048])).toEqual([1, 2048]);
    expect(clampOverlayValue('dims', [32768, 32768], [16384, 16384])).toEqual([16384, 16384]);
    expect(clampOverlayValue('set', ['a', 'c'], ['a', 'b'])).toEqual(['a']);
    expect(clampOverlayValue('keep', 10, 8)).toBe(8);
    expect(clampOverlayValue('replace', 'x', 'y')).toBe('x');
    expect(clampOverlayValue('replace', 'x', null)).toBeNull();
  });
});

describe('GPU read-back', () => {
  it('reads the requested parameters and picks object values on the profile keys', () => {
    expect(gpuReadbackExpression(['gpu.webgl.params.MAX_TEXTURE_SIZE', 'gpu.webgpu.limits'])).toMatch(
      /"MAX_TEXTURE_SIZE"/,
    );
    const values = { webgpu: { limits: { maxBindGroups: 4, maxBufferSize: 1 } } };
    expect(gpuReadbackValue(values, 'gpu.webgpu.limits', { maxBindGroups: 8 })).toEqual({ maxBindGroups: 4 });
    expect(gpuReadbackValue(values, 'gpu.webgl.vendor')).toBeUndefined();
  });

  it('classifies match, host-limited and mismatch', () => {
    expect(classifyGpuReadback('gpu.webgl.params.MAX_TEXTURE_SIZE', 16384, 16384, 16384).kind).toBe('match');
    expect(classifyGpuReadback('gpu.webgl.params.MAX_TEXTURE_SIZE', 16384, 8192, 8192).kind).toBe('host-limited');
    expect(classifyGpuReadback('gpu.webgl.params.MAX_TEXTURE_SIZE', 4096, 16384, 16384).kind).toBe('mismatch');
    expect(classifyGpuReadback('gpu.webgl.extensions', ['b', 'a'], ['a', 'b'], ['a', 'b', 'c']).kind).toBe('match');
    expect(classifyGpuReadback('gpu.webgl.extensions', ['a', 'x'], ['a'], ['a', 'b']).kind).toBe('host-limited');
    const kept = classifyGpuReadback('gpu.webgl.params.RED_BITS', 10, 8, 8);
    expect(kept).toMatchObject({ kind: 'host-limited', kept: true });
    expect(
      classifyGpuReadback('gpu.webgpu.limits', { maxBindGroups: 8 }, { maxBindGroups: 4 }, { maxBindGroups: 4 }).kind,
    ).toBe('host-limited');
    expect(classifyGpuReadback('gpu.webgl.unmaskedRenderer', RENDERER, HOST_RENDERER, HOST_RENDERER).kind).toBe(
      'mismatch',
    );
  });
});
