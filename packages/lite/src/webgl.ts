/**
 * WebGL and WebGL 2 contexts that report the profile GPU's values (phase L1: values only, nothing is drawn).
 *
 * Covered: `getParameter` for every parameter the GPU part records plus VENDOR, RENDERER, VERSION and
 * SHADING_LANGUAGE_VERSION; UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL after `getExtension(
 * 'WEBGL_debug_renderer_info')` and MAX_TEXTURE_MAX_ANISOTROPY_EXT after `getExtension('EXT_texture_filter_anisotropic')`,
 * as Chromium requires; `getSupportedExtensions`, `getExtension` (objects carrying the extension's constants),
 * `getShaderPrecisionFormat`, `getContextAttributes`, `getInternalformatParameter(RENDERBUFFER, f, SAMPLES)`, the
 * timer-query counter bits, `getError`, `isContextLost` and `WEBGL_lose_context`.
 *
 * Not covered (L3): every drawing, buffer, texture, shader and readback call. They are absent, so calling one throws
 * a TypeError instead of silently doing nothing; parameters the part does not record (state queries such as VIEWPORT)
 * return null with INVALID_ENUM.
 */
import type { WebGLIdentity, WebGLValues } from './platform.js';

type Win = Window & typeof globalThis;

/** GL enums for the parameters and arguments the contexts answer. */
export const GL: Readonly<Record<string, number>> = Object.freeze({
  NO_ERROR: 0,
  INVALID_ENUM: 0x0500,
  INVALID_OPERATION: 0x0502,
  CONTEXT_LOST_WEBGL: 0x9242,
  VENDOR: 0x1f00,
  RENDERER: 0x1f01,
  VERSION: 0x1f02,
  SHADING_LANGUAGE_VERSION: 0x8b8c,
  ALIASED_LINE_WIDTH_RANGE: 0x846e,
  ALIASED_POINT_SIZE_RANGE: 0x846d,
  RED_BITS: 0x0d52,
  GREEN_BITS: 0x0d53,
  BLUE_BITS: 0x0d54,
  ALPHA_BITS: 0x0d55,
  DEPTH_BITS: 0x0d56,
  STENCIL_BITS: 0x0d57,
  SUBPIXEL_BITS: 0x0d50,
  SAMPLE_BUFFERS: 0x80a8,
  SAMPLES: 0x80a9,
  IMPLEMENTATION_COLOR_READ_TYPE: 0x8b9a,
  IMPLEMENTATION_COLOR_READ_FORMAT: 0x8b9b,
  MAX_TEXTURE_SIZE: 0x0d33,
  MAX_VIEWPORT_DIMS: 0x0d3a,
  MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c,
  MAX_RENDERBUFFER_SIZE: 0x84e8,
  MAX_TEXTURE_IMAGE_UNITS: 0x8872,
  MAX_VERTEX_ATTRIBS: 0x8869,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
  MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
  MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb,
  MAX_VARYING_VECTORS: 0x8dfc,
  MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd,
  VERTEX_SHADER: 0x8b31,
  FRAGMENT_SHADER: 0x8b30,
  LOW_FLOAT: 0x8df0,
  MEDIUM_FLOAT: 0x8df1,
  HIGH_FLOAT: 0x8df2,
  LOW_INT: 0x8df3,
  MEDIUM_INT: 0x8df4,
  HIGH_INT: 0x8df5,
  RENDERBUFFER: 0x8d41,
  // WebGL 2
  MAX_3D_TEXTURE_SIZE: 0x8073,
  MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
  MAX_CLIENT_WAIT_TIMEOUT_WEBGL: 0x9247,
  MAX_COLOR_ATTACHMENTS: 0x8cdf,
  MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS: 0x8a33,
  MAX_COMBINED_UNIFORM_BLOCKS: 0x8a2e,
  MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS: 0x8a31,
  MAX_DRAW_BUFFERS: 0x8824,
  MAX_ELEMENTS_INDICES: 0x80e9,
  MAX_ELEMENTS_VERTICES: 0x80e8,
  MAX_ELEMENT_INDEX: 0x8d6b,
  MAX_FRAGMENT_INPUT_COMPONENTS: 0x9125,
  MAX_FRAGMENT_UNIFORM_BLOCKS: 0x8a2d,
  MAX_FRAGMENT_UNIFORM_COMPONENTS: 0x8b49,
  MAX_PROGRAM_TEXEL_OFFSET: 0x8905,
  MIN_PROGRAM_TEXEL_OFFSET: 0x8904,
  MAX_SAMPLES: 0x8d57,
  MAX_SERVER_WAIT_TIMEOUT: 0x9111,
  MAX_TEXTURE_LOD_BIAS: 0x84fd,
  MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS: 0x8c8a,
  MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS: 0x8c8b,
  MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS: 0x8c80,
  MAX_UNIFORM_BLOCK_SIZE: 0x8a30,
  MAX_UNIFORM_BUFFER_BINDINGS: 0x8a2f,
  MAX_VARYING_COMPONENTS: 0x8b4b,
  MAX_VERTEX_OUTPUT_COMPONENTS: 0x9122,
  MAX_VERTEX_UNIFORM_BLOCKS: 0x8a2b,
  MAX_VERTEX_UNIFORM_COMPONENTS: 0x8b4a,
  UNIFORM_BUFFER_OFFSET_ALIGNMENT: 0x8a34,
  // Renderbuffer internal formats (getInternalformatParameter)
  R8: 0x8229,
  RG8: 0x822b,
  RGB565: 0x8d62,
  RGBA4: 0x8056,
  RGB5_A1: 0x8057,
  RGB10_A2: 0x8059,
  RGBA8: 0x8058,
  SRGB8_ALPHA8: 0x8c43,
  RGBA16F: 0x881a,
  RGBA32F: 0x8814,
  R16F: 0x822d,
  RG16F: 0x822f,
  R32F: 0x822e,
  RG32F: 0x8230,
  R11F_G11F_B10F: 0x8c3a,
  RGBA8UI: 0x8d7c,
  DEPTH_COMPONENT16: 0x81a5,
  DEPTH_COMPONENT24: 0x81a6,
  DEPTH_COMPONENT32F: 0x8cac,
  DEPTH24_STENCIL8: 0x88f0,
  DEPTH32F_STENCIL8: 0x8cad,
  STENCIL_INDEX8: 0x8d48,
});

/** Parameters an extension must be enabled for, by context version. */
const EXTENSION_GATED: Record<string, { ext: string; versions: (1 | 2)[] }> = {
  UNMASKED_VENDOR_WEBGL: { ext: 'WEBGL_debug_renderer_info', versions: [1, 2] },
  UNMASKED_RENDERER_WEBGL: { ext: 'WEBGL_debug_renderer_info', versions: [1, 2] },
  MAX_TEXTURE_MAX_ANISOTROPY_EXT: { ext: 'EXT_texture_filter_anisotropic', versions: [1, 2] },
  MAX_DRAW_BUFFERS_WEBGL: { ext: 'WEBGL_draw_buffers', versions: [1] },
  MAX_COLOR_ATTACHMENTS_WEBGL: { ext: 'WEBGL_draw_buffers', versions: [1] },
};

const EXT_ENUMS: Record<string, number> = {
  UNMASKED_VENDOR_WEBGL: 0x9245,
  UNMASKED_RENDERER_WEBGL: 0x9246,
  TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe,
  MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff,
  MAX_DRAW_BUFFERS_WEBGL: 0x8824,
  MAX_COLOR_ATTACHMENTS_WEBGL: 0x8cdf,
  QUERY_COUNTER_BITS_EXT: 0x8864,
  CURRENT_QUERY_EXT: 0x8865,
  QUERY_RESULT_EXT: 0x8866,
  QUERY_RESULT_AVAILABLE_EXT: 0x8867,
  TIME_ELAPSED_EXT: 0x88bf,
  TIMESTAMP_EXT: 0x8e28,
  GPU_DISJOINT_EXT: 0x8fbb,
};

/** Constants each extension object carries. */
const EXTENSION_CONSTANTS: Record<string, string[]> = {
  WEBGL_debug_renderer_info: ['UNMASKED_VENDOR_WEBGL', 'UNMASKED_RENDERER_WEBGL'],
  EXT_texture_filter_anisotropic: ['TEXTURE_MAX_ANISOTROPY_EXT', 'MAX_TEXTURE_MAX_ANISOTROPY_EXT'],
  WEBGL_draw_buffers: ['MAX_DRAW_BUFFERS_WEBGL', 'MAX_COLOR_ATTACHMENTS_WEBGL'],
  EXT_disjoint_timer_query: [
    'QUERY_COUNTER_BITS_EXT',
    'CURRENT_QUERY_EXT',
    'QUERY_RESULT_EXT',
    'QUERY_RESULT_AVAILABLE_EXT',
    'TIME_ELAPSED_EXT',
    'TIMESTAMP_EXT',
    'GPU_DISJOINT_EXT',
  ],
  EXT_disjoint_timer_query_webgl2: ['QUERY_COUNTER_BITS_EXT', 'TIME_ELAPSED_EXT', 'TIMESTAMP_EXT', 'GPU_DISJOINT_EXT'],
};

const FLOAT_ARRAY_PARAMS = new Set(['ALIASED_LINE_WIDTH_RANGE', 'ALIASED_POINT_SIZE_RANGE']);
const INT_ARRAY_PARAMS = new Set(['MAX_VIEWPORT_DIMS']);
/** Recorded by the part as a parameter but read through the timer-query extension. */
const TIMER_PARAM = 'QUERY_COUNTER_BITS_TIME_ELAPSED';

interface ContextState {
  version: 1 | 2;
  values: WebGLValues;
  identity: WebGLIdentity;
  canvas: HTMLCanvasElement;
  requested: Record<string, unknown>;
  enabled: Map<string, object>;
  error: number;
  lost: boolean;
}

export interface WebGLInstallOptions {
  webgl1?: WebGLValues;
  webgl2?: WebGLValues;
  identity: WebGLIdentity;
}

const ILLEGAL = 'Illegal constructor';

/**
 * Installs `WebGLRenderingContext`, `WebGL2RenderingContext` and `WebGLShaderPrecisionFormat` on the window and makes
 * `HTMLCanvasElement.prototype.getContext` return them for `webgl` / `experimental-webgl` / `webgl2`.
 */
/** A canvas has one context, whichever realm's `getContext` made it (shared by every installed window). */
const byCanvas = new WeakMap<object, { type: string; ctx: object }>();
/** Each installed window's context factory: a context is made in its canvas's realm (a frame canvas: the frame's). */
const factories = new WeakMap<
  object,
  (canvas: HTMLCanvasElement, kind: string, attributes?: unknown) => object | null
>();

export function installWebGL(win: Win, opts: WebGLInstallOptions): void {
  const states = new WeakMap<object, ContextState>();
  let constructing = false;

  const stateOf = (self: unknown): ContextState => {
    const s = states.get(self as object);
    if (!s) throw new win.TypeError('Illegal invocation');
    return s;
  };

  class WebGLShaderPrecisionFormat {
    readonly rangeMin: number;
    readonly rangeMax: number;
    readonly precision: number;
    constructor(token?: symbol, values?: [number, number, number]) {
      if (token !== PRECISION_TOKEN || !values) throw new win.TypeError(ILLEGAL);
      [this.rangeMin, this.rangeMax, this.precision] = values;
    }
  }
  Object.setPrototypeOf(WebGLShaderPrecisionFormat.prototype, win.Object.prototype);

  const toPageValue = (name: string, value: unknown): unknown => {
    if (Array.isArray(value)) {
      if (FLOAT_ARRAY_PARAMS.has(name)) return new win.Float32Array(value as number[]);
      if (INT_ARRAY_PARAMS.has(name)) return new win.Int32Array(value as number[]);
      return win.Array.from(value);
    }
    return value;
  };

  const ENUM_NAME = new Map<number, string>();
  for (const [k, n] of Object.entries(GL)) if (!ENUM_NAME.has(n)) ENUM_NAME.set(n, k);

  function makeExtension(s: ContextState, name: string): object {
    const ext: Record<string, unknown> = Object.create(win.Object.prototype);
    for (const c of EXTENSION_CONSTANTS[name] ?? []) {
      Object.defineProperty(ext, c, { value: EXT_ENUMS[c], enumerable: true });
    }
    if (name === 'WEBGL_lose_context') {
      ext.loseContext = () => {
        if (s.lost) return;
        s.lost = true;
        s.error = GL.CONTEXT_LOST_WEBGL as number;
        s.canvas.dispatchEvent(new win.Event('webglcontextlost', { cancelable: true }));
      };
      ext.restoreContext = () => {
        if (!s.lost) return;
        s.lost = false;
        s.error = GL.NO_ERROR as number;
        s.canvas.dispatchEvent(new win.Event('webglcontextrestored'));
      };
    }
    if (name === 'EXT_disjoint_timer_query') {
      ext.getQueryEXT = (target: number, pname: number) =>
        target === EXT_ENUMS.TIME_ELAPSED_EXT && pname === EXT_ENUMS.QUERY_COUNTER_BITS_EXT
          ? (s.values.params[TIMER_PARAM] ?? null)
          : null;
    }
    return ext;
  }

  function makeContextClass(className: string, version: 1 | 2) {
    const ctor = function WebGLContext(this: unknown) {
      if (!constructing) throw new win.TypeError(ILLEGAL);
    } as unknown as { new (): object; prototype: Record<string, unknown> };
    Object.defineProperty(ctor, 'name', { value: className });
    const proto: Record<string, unknown> = Object.create(win.Object.prototype);
    ctor.prototype = proto;
    Object.defineProperty(proto, 'constructor', { value: ctor, writable: true, configurable: true });
    Object.defineProperty(proto, Symbol.toStringTag, { value: className, configurable: true });
    for (const [k, n] of Object.entries(GL)) {
      if (version === 1 && GL2_ONLY.has(k)) continue;
      Object.defineProperty(ctor, k, { value: n, enumerable: true });
      Object.defineProperty(proto, k, { value: n, enumerable: true });
    }
    const methods: Record<string, (this: unknown, ...a: never[]) => unknown> = {
      getParameter(this: unknown, pname: number) {
        const s = stateOf(this);
        if (s.lost) return null;
        const id = s.identity;
        switch (pname) {
          case GL.VENDOR:
            return id.vendor ?? null;
          case GL.RENDERER:
            return id.renderer ?? null;
          case GL.VERSION:
            return s.values.version ?? null;
          case GL.SHADING_LANGUAGE_VERSION:
            return s.values.shadingLanguageVersion ?? null;
        }
        for (const [name, gate] of Object.entries(EXTENSION_GATED)) {
          if (EXT_ENUMS[name] !== pname || !gate.versions.includes(s.version)) continue;
          if (!s.enabled.has(gate.ext)) break;
          if (name === 'UNMASKED_VENDOR_WEBGL') return id.unmaskedVendor ?? null;
          if (name === 'UNMASKED_RENDERER_WEBGL') return id.unmaskedRenderer ?? null;
          const v = s.values.params[name];
          return v === undefined ? null : toPageValue(name, v);
        }
        const name = ENUM_NAME.get(pname);
        if (name && !EXTENSION_GATED[name] && s.values.params[name] !== undefined) {
          if (s.version === 1 && GL2_ONLY.has(name)) {
            s.error = GL.INVALID_ENUM as number;
            return null;
          }
          return toPageValue(name, s.values.params[name]);
        }
        s.error = GL.INVALID_ENUM as number;
        return null;
      },
      getSupportedExtensions(this: unknown) {
        const s = stateOf(this);
        return s.lost ? null : win.Array.from(s.values.extensions);
      },
      getExtension(this: unknown, name: string) {
        const s = stateOf(this);
        if (s.lost) return null;
        const canonical = s.values.extensions.find((e) => e.toLowerCase() === String(name).toLowerCase());
        if (!canonical) return null;
        let ext = s.enabled.get(canonical);
        if (!ext) {
          ext = makeExtension(s, canonical);
          s.enabled.set(canonical, ext);
        }
        return ext;
      },
      getShaderPrecisionFormat(this: unknown, shaderType: number, precisionType: number) {
        const s = stateOf(this);
        if (s.lost) return null;
        const shader =
          shaderType === GL.VERTEX_SHADER
            ? 'VERTEX_SHADER'
            : shaderType === GL.FRAGMENT_SHADER
              ? 'FRAGMENT_SHADER'
              : undefined;
        const precision = ENUM_NAME.get(precisionType);
        const v = shader && precision ? s.values.precision[`${shader}.${precision}`] : undefined;
        if (!v) {
          s.error = GL.INVALID_ENUM as number;
          return null;
        }
        return new WebGLShaderPrecisionFormat(PRECISION_TOKEN, v);
      },
      getContextAttributes(this: unknown) {
        const s = stateOf(this);
        if (s.lost) return null;
        const out: Record<string, unknown> = win.Object.assign(new win.Object(), s.values.contextAttributes);
        for (const k of [
          'alpha',
          'depth',
          'stencil',
          'antialias',
          'premultipliedAlpha',
          'preserveDrawingBuffer',
          'desynchronized',
          'failIfMajorPerformanceCaveat',
          'xrCompatible',
        ]) {
          if (typeof s.requested[k] === 'boolean') out[k] = s.requested[k];
        }
        if (typeof s.requested.powerPreference === 'string') out.powerPreference = s.requested.powerPreference;
        return out;
      },
      getError(this: unknown) {
        const s = stateOf(this);
        const e = s.error;
        if (!s.lost) s.error = GL.NO_ERROR as number;
        return e;
      },
      isContextLost(this: unknown) {
        return stateOf(this).lost;
      },
    };
    if (version === 2) {
      methods.getInternalformatParameter = function (
        this: unknown,
        target: number,
        internalformat: number,
        pname: number,
      ) {
        const s = stateOf(this);
        if (s.lost) return null;
        const format = ENUM_NAME.get(internalformat);
        const counts = format ? s.values.renderbufferSampleCounts?.[format] : undefined;
        if (target !== GL.RENDERBUFFER || pname !== GL.SAMPLES || !counts) {
          s.error = GL.INVALID_ENUM as number;
          return null;
        }
        return new win.Int32Array(counts);
      };
      methods.getQuery = function (this: unknown, target: number, pname: number) {
        const s = stateOf(this);
        if (s.lost) return null;
        if (
          s.enabled.has('EXT_disjoint_timer_query_webgl2') &&
          (target === EXT_ENUMS.TIME_ELAPSED_EXT || target === EXT_ENUMS.TIMESTAMP_EXT) &&
          pname === EXT_ENUMS.QUERY_COUNTER_BITS_EXT
        ) {
          return s.values.params[TIMER_PARAM] ?? null;
        }
        s.error = GL.INVALID_ENUM as number;
        return null;
      };
    }
    for (const [k, fn] of Object.entries(methods)) {
      Object.defineProperty(proto, k, { value: fn, writable: true, enumerable: true, configurable: true });
    }
    Object.defineProperty(proto, 'canvas', {
      get(this: unknown) {
        return stateOf(this).canvas;
      },
      enumerable: true,
      configurable: true,
    });
    for (const dim of ['drawingBufferWidth', 'drawingBufferHeight'] as const) {
      Object.defineProperty(proto, dim, {
        get(this: unknown) {
          const c = stateOf(this).canvas;
          return dim === 'drawingBufferWidth' ? c.width : c.height;
        },
        enumerable: true,
        configurable: true,
      });
    }
    return ctor;
  }

  const WebGLRenderingContext = makeContextClass('WebGLRenderingContext', 1);
  const WebGL2RenderingContext = makeContextClass('WebGL2RenderingContext', 2);

  const define = (name: string, value: unknown) =>
    Object.defineProperty(win, name, { value, writable: true, configurable: true, enumerable: false });
  if (opts.webgl1) define('WebGLRenderingContext', WebGLRenderingContext);
  if (opts.webgl2) define('WebGL2RenderingContext', WebGL2RenderingContext);
  define('WebGLShaderPrecisionFormat', WebGLShaderPrecisionFormat);

  const original = win.HTMLCanvasElement.prototype.getContext;
  function getContext(this: HTMLCanvasElement, type: string, attributes?: Record<string, unknown>) {
    const kind = String(type);
    const version = kind === 'webgl' || kind === 'experimental-webgl' ? 1 : kind === 'webgl2' ? 2 : 0;
    const existing = byCanvas.get(this);
    if (version === 0) {
      if (existing) return null;
      return (original as (this: HTMLCanvasElement, ...a: unknown[]) => unknown).call(this, type, attributes);
    }
    if (existing) {
      const sameKind =
        existing.type === kind || (version === 1 && ['webgl', 'experimental-webgl'].includes(existing.type));
      return sameKind ? existing.ctx : null;
    }
    const owner = (this as { ownerDocument?: { defaultView?: object | null } }).ownerDocument?.defaultView;
    const make = (owner && owner !== win ? factories.get(owner) : undefined) ?? create;
    return make(this, kind, attributes);
  }
  function create(canvas: HTMLCanvasElement, kind: string, attributes?: unknown): object | null {
    const version = kind === 'webgl2' ? 2 : 1;
    const values = version === 1 ? opts.webgl1 : opts.webgl2;
    if (!values) return null;
    const ctor = version === 1 ? WebGLRenderingContext : WebGL2RenderingContext;
    constructing = true;
    let ctx: object;
    try {
      ctx = new ctor();
    } finally {
      constructing = false;
    }
    states.set(ctx, {
      version,
      values,
      identity: opts.identity,
      canvas,
      requested: attributes && typeof attributes === 'object' ? { ...(attributes as Record<string, unknown>) } : {},
      enabled: new Map(),
      error: GL.NO_ERROR as number,
      lost: false,
    });
    byCanvas.set(canvas, { type: kind, ctx });
    return ctx;
  }
  factories.set(win, create);
  Object.defineProperty(win.HTMLCanvasElement.prototype, 'getContext', {
    value: getContext,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

const PRECISION_TOKEN = Symbol('WebGLShaderPrecisionFormat');

const GL2_ONLY = new Set([
  'MAX_3D_TEXTURE_SIZE',
  'MAX_ARRAY_TEXTURE_LAYERS',
  'MAX_CLIENT_WAIT_TIMEOUT_WEBGL',
  'MAX_COLOR_ATTACHMENTS',
  'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS',
  'MAX_COMBINED_UNIFORM_BLOCKS',
  'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS',
  'MAX_DRAW_BUFFERS',
  'MAX_ELEMENTS_INDICES',
  'MAX_ELEMENTS_VERTICES',
  'MAX_ELEMENT_INDEX',
  'MAX_FRAGMENT_INPUT_COMPONENTS',
  'MAX_FRAGMENT_UNIFORM_BLOCKS',
  'MAX_FRAGMENT_UNIFORM_COMPONENTS',
  'MAX_PROGRAM_TEXEL_OFFSET',
  'MIN_PROGRAM_TEXEL_OFFSET',
  'MAX_SAMPLES',
  'MAX_SERVER_WAIT_TIMEOUT',
  'MAX_TEXTURE_LOD_BIAS',
  'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS',
  'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS',
  'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS',
  'MAX_UNIFORM_BLOCK_SIZE',
  'MAX_UNIFORM_BUFFER_BINDINGS',
  'MAX_VARYING_COMPONENTS',
  'MAX_VERTEX_OUTPUT_COMPONENTS',
  'MAX_VERTEX_UNIFORM_BLOCKS',
  'MAX_VERTEX_UNIFORM_COMPONENTS',
  'UNIFORM_BUFFER_OFFSET_ALIGNMENT',
  'R8',
  'RG8',
  'RGB10_A2',
  'RGBA8',
  'SRGB8_ALPHA8',
  'RGBA16F',
  'RGBA32F',
  'R16F',
  'RG16F',
  'R32F',
  'RG32F',
  'R11F_G11F_B10F',
  'RGBA8UI',
  'DEPTH_COMPONENT24',
  'DEPTH_COMPONENT32F',
  'DEPTH24_STENCIL8',
  'DEPTH32F_STENCIL8',
]);
