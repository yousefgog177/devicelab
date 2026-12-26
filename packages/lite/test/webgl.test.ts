import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, derivePlatform, type LiteSession } from '../src/index.js';
import { targetProfile } from './fixtures.js';

let session: LiteSession;
let gpu: Record<string, Record<string, Record<string, unknown>>>;
beforeAll(async () => {
  const p = await targetProfile();
  gpu = p.value.gpu as unknown as typeof gpu;
  session = await createLiteSession(p);
});
afterAll(async () => {
  await session.close();
});

const NON_PARAMS = new Set(['extensions', 'precision', 'contextAttributes', 'version', 'renderbufferSampleCounts']);

describe('WebGL contexts', () => {
  it('returns one context per canvas and kind, with the WebGL interfaces', async () => {
    const v = await session.page.evaluate(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl');
      const again = c.getContext('experimental-webgl');
      const other = c.getContext('webgl2');
      const c2 = document.createElement('canvas');
      const gl2 = c2.getContext('webgl2');
      return {
        isGl: gl instanceof WebGLRenderingContext,
        same: gl === again,
        other,
        isGl2: gl2 instanceof WebGL2RenderingContext,
        gl2IsNotGl1: gl2 instanceof WebGLRenderingContext,
        tag: Object.prototype.toString.call(gl),
        canvas: gl?.canvas === c,
        size: [gl?.drawingBufferWidth, gl?.drawingBufferHeight],
        lost: gl?.isContextLost(),
        twoD: document.createElement('canvas').getContext('2d'),
        constant: WebGLRenderingContext.MAX_TEXTURE_SIZE === gl?.MAX_TEXTURE_SIZE,
        noDraw: typeof (gl as unknown as Record<string, unknown>).drawArrays,
        illegal: (() => {
          try {
            new (WebGLRenderingContext as unknown as new () => unknown)();
            return 'constructed';
          } catch (e) {
            return (e as Error).constructor.name;
          }
        })(),
      };
    });
    expect(v).toEqual({
      isGl: true,
      same: true,
      other: null,
      isGl2: true,
      gl2IsNotGl1: false,
      tag: '[object WebGLRenderingContext]',
      canvas: true,
      size: [300, 150],
      lost: false,
      twoD: null,
      constant: true,
      noDraw: 'undefined',
      illegal: 'TypeError',
    });
  });

  it('reports every recorded WebGL 1 and WebGL 2 parameter of the GPU part', async () => {
    for (const [kind, key] of [
      ['webgl', 'webgl'],
      ['webgl2', 'webgl2'],
    ] as const) {
      const data = gpu[key]?.d3d11 as Record<string, unknown>;
      const names = Object.keys(data).filter((k) => !NON_PARAMS.has(k));
      const observed = await session.page.evaluate(
        ({ kind, names }: { kind: string; names: string[] }) => {
          const gl = document.createElement('canvas').getContext(kind) as WebGLRenderingContext &
            Record<string, unknown>;
          const aniso = gl.getExtension('EXT_texture_filter_anisotropic') as unknown as Record<string, number>;
          const draw = gl.getExtension('WEBGL_draw_buffers') as unknown as Record<string, number> | null;
          const timer = gl.getExtension(
            kind === 'webgl' ? 'EXT_disjoint_timer_query' : 'EXT_disjoint_timer_query_webgl2',
          ) as unknown as Record<string, number> & { getQueryEXT?(t: number, p: number): number };
          const out: Record<string, unknown> = {};
          for (const n of names) {
            let v: unknown;
            if (n === 'MAX_TEXTURE_MAX_ANISOTROPY_EXT') v = gl.getParameter(aniso[n] as number);
            else if (n === 'MAX_DRAW_BUFFERS_WEBGL') v = gl.getParameter((draw as Record<string, number>)[n] as number);
            else if (n === 'QUERY_COUNTER_BITS_TIME_ELAPSED')
              v =
                kind === 'webgl'
                  ? timer.getQueryEXT?.(timer.TIME_ELAPSED_EXT as number, timer.QUERY_COUNTER_BITS_EXT as number)
                  : (gl as unknown as WebGL2RenderingContext).getQuery(
                      timer.TIME_ELAPSED_EXT as number,
                      timer.QUERY_COUNTER_BITS_EXT as number,
                    );
            else v = gl.getParameter(gl[n] as number);
            out[n] = ArrayBuffer.isView(v)
              ? { type: v.constructor.name, values: Array.from(v as unknown as number[]) }
              : v;
          }
          return out;
        },
        { kind, names },
      );
      for (const n of names) {
        const expected = data[n];
        if (Array.isArray(expected)) {
          const type = n === 'MAX_VIEWPORT_DIMS' ? 'Int32Array' : 'Float32Array';
          expect(observed[n], `${kind} ${n}`).toEqual({ type, values: expected });
        } else expect(observed[n], `${kind} ${n}`).toEqual(expected);
      }
    }
  });

  it('gates unmasked identity and anisotropy on their extensions, as Chromium does', async () => {
    const v = await session.page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl') as WebGLRenderingContext;
      const before = gl.getParameter(0x9246);
      const err = gl.getError();
      const errAfter = gl.getError();
      const anisoBefore = gl.getParameter(0x84ff);
      gl.getError();
      const dbg = gl.getExtension('webgl_debug_renderer_info') as {
        UNMASKED_VENDOR_WEBGL: number;
        UNMASKED_RENDERER_WEBGL: number;
      };
      gl.getExtension('EXT_texture_filter_anisotropic');
      return {
        before,
        err,
        errAfter,
        anisoBefore,
        sameExt: dbg === gl.getExtension('WEBGL_debug_renderer_info'),
        constants: [dbg.UNMASKED_VENDOR_WEBGL, dbg.UNMASKED_RENDERER_WEBGL],
        vendor: gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL),
        renderer: gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL),
        masked: [gl.getParameter(gl.VENDOR), gl.getParameter(gl.RENDERER)],
        version: [gl.getParameter(gl.VERSION), gl.getParameter(gl.SHADING_LANGUAGE_VERSION)],
        aniso: gl.getParameter(0x84ff),
        unknownExt: gl.getExtension('NOT_AN_EXTENSION'),
        state: gl.getParameter(0x0ba2), // VIEWPORT: state, not recorded
      };
    });
    const id = (gpu.identity as unknown as { webgl: { chromium: { d3d11: Record<string, string> } } }).webgl.chromium
      .d3d11;
    const w1 = gpu.webgl?.d3d11 as { version: { version: string; shadingLanguageVersion: string } };
    expect(v).toEqual({
      before: null,
      err: 0x0500,
      errAfter: 0,
      anisoBefore: null,
      sameExt: true,
      constants: [0x9245, 0x9246],
      vendor: id.unmaskedVendor,
      renderer: id.unmaskedRenderer,
      masked: [id.vendor, id.renderer],
      version: [w1.version.version, w1.version.shadingLanguageVersion],
      aniso: 16,
      unknownExt: null,
      state: null,
    });
  });

  it('reports extensions, precision formats, context attributes and sample counts', async () => {
    const v = await session.page.evaluate(() => {
      const gl = document
        .createElement('canvas')
        .getContext('webgl', { antialias: false, powerPreference: 'high-performance' }) as WebGLRenderingContext;
      const gl2 = document.createElement('canvas').getContext('webgl2') as WebGL2RenderingContext;
      const f = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
      return {
        ext1: gl.getSupportedExtensions(),
        ext2: gl2.getSupportedExtensions(),
        precision: f && [f.rangeMin, f.rangeMax, f.precision],
        precisionType: f instanceof WebGLShaderPrecisionFormat,
        attrs: gl.getContextAttributes(),
        samples: Array.from(gl2.getInternalformatParameter(gl2.RENDERBUFFER, gl2.RGBA8, gl2.SAMPLES) as Int32Array),
        gl1Has3d: gl.getParameter(0x8073),
        maxElementIndex: gl2.getParameter(gl2.MAX_ELEMENT_INDEX),
      };
    });
    const w1 = gpu.webgl?.d3d11 as Record<string, unknown> & {
      precision: Record<string, number[]>;
      contextAttributes: Record<string, unknown>;
    };
    const w2 = gpu.webgl2?.d3d11 as Record<string, unknown> & { renderbufferSampleCounts: Record<string, number[]> };
    expect(v.ext1).toEqual(w1.extensions);
    expect(v.ext2).toEqual(w2.extensions);
    expect(v.precision).toEqual(w1.precision['FRAGMENT_SHADER.HIGH_FLOAT']);
    expect(v.precisionType).toBe(true);
    expect(v.attrs).toEqual({ ...w1.contextAttributes, antialias: false, powerPreference: 'high-performance' });
    expect(v.samples).toEqual(w2.renderbufferSampleCounts.RGBA8);
    expect(v.gl1Has3d).toBeNull();
    expect(v.maxElementIndex).toBe(w2.MAX_ELEMENT_INDEX);
  });

  it('simulates context loss through WEBGL_lose_context', async () => {
    const v = await session.page.evaluate(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl') as WebGLRenderingContext;
      const events: string[] = [];
      c.addEventListener('webglcontextlost', (e) => events.push(e.type));
      c.addEventListener('webglcontextrestored', (e) => events.push(e.type));
      const ext = gl.getExtension('WEBGL_lose_context') as { loseContext(): void; restoreContext(): void } | null;
      if (!ext) return { supported: false };
      ext.loseContext();
      const lost = [gl.isContextLost(), gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getError()];
      ext.restoreContext();
      return { supported: true, lost, after: gl.isContextLost(), events };
    });
    expect(v).toEqual({
      supported: true,
      lost: [true, null, 0x9242],
      after: false,
      events: ['webglcontextlost', 'webglcontextrestored'],
    });
  });

  it('has no WebGL without GPU values in the profile', async () => {
    const p = await targetProfile();
    const resolved = structuredClone(p.resolved) as typeof p.resolved;
    delete (resolved.value as { gpu?: unknown }).gpu;
    expect(derivePlatform(resolved).webgl).toBeUndefined();
    const s = await createLiteSession(resolved);
    expect(
      await s.page.evaluate(() => [document.createElement('canvas').getContext('webgl'), typeof WebGLRenderingContext]),
    ).toEqual([null, 'undefined']);
    expect(Object.keys(s.report().entries).some((k) => k.startsWith('gpu.webgl'))).toBe(false);
    await s.close();
  });
});
