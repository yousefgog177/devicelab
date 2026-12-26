/**
 * The GPU values script of the stock-browser `identity` tier (research/gpu-identity-options.md section 8, ADR 0008
 * sections 1 to 3): the overlay values the planner lists (`GpuMechanismPlan.scriptOverlay`) become one plain script
 * that @devicelab/full installs in every page, iframe and worker before their own scripts run, through the session's
 * init path (`Page.addScriptToEvaluateOnNewDocument` for documents, `Runtime.evaluate` on paused workers).
 *
 * What the script does, per value class (ADR 0008 section 2), always against the value the browser returns at the
 * time of the call, so it never reports more than the host GPU has, whatever the plan knew about the host:
 * - identity strings (WebGL vendor, renderer, unmasked strings, version strings, WebGPU adapter info strings, the
 *   preferred canvas format) are replaced;
 * - "larger is better" limits are `min(profile, host)`, "smaller is better" ones `max(profile, host)`, alignments
 *   are raised to the profile value only when it is a power-of-two multiple of the host's;
 * - sets (WebGL extensions, WebGPU features, WGSL language features, renderbuffer sample counts) are intersected;
 * - shader precision formats are lowered only;
 * - execution properties (non-limit WebGL parameters such as `RED_BITS`, the context attributes, the WebGPU subgroup
 *   sizes and `isFallbackAdapter`) are left as the browser reports them.
 * Enforcement at wrapped entry points: `getExtension` returns `null` for an extension the profile hides (and does not
 * enable it), and `GPUAdapter.requestDevice` rejects `requiredFeatures` outside the reported set (`TypeError`) and
 * `requiredLimits` beyond the reported limits (`OperationError`). Everything else is reported only: the report keeps
 * these entries at `reported` (ADR 0010), or `approximate` / `host-limited` where the host value was lower.
 *
 * Video capability answers (`gpu.video.decodingInfo`, `encodingInfo`, `videoDecoderConfig`, `videoEncoderConfig`) are a
 * second part of the same script (media.ts): the wrapped MediaCapabilities and WebCodecs entry points ask the browser
 * first and only lower its answer, for the configurations the part lists; everything else is the browser's answer.
 *
 * The script does not hide itself: the wrapped functions are ordinary functions, and the source carries a
 * `sourceURL` naming it. The read-back (`gpuReadbackExpression`) runs the same reads in the page's main world (the
 * values the page sees) and in devicelab's isolated world (the browser's own values, which the script does not
 * touch), and {@link classifyGpuReadback} decides each entry's status from the two.
 */
import type { ScriptOverlayValue } from './mechanisms.js';
import {
  buildMediaSpec,
  expectedMediaValue,
  type MediaApi,
  type MediaOverlaySpec,
  mediaApiOf,
  mediaOverlaySource,
  mediaReadbackPlan,
  mediaReadbackRuntime,
  normaliseMediaValue,
} from './media.js';
import { deepEqual } from './util.js';
import { limitClass } from './webgpu.js';

/** How a value is derived from the profile value and the browser's own value (see the module comment). */
export type OverlayKind =
  | 'replace'
  | 'max'
  | 'min'
  | 'alignment'
  | 'range'
  | 'dims'
  | 'set'
  | 'precision'
  | 'keep'
  /** Video capability answers, lowered only (media.ts `lowerMediaAnswer`). */
  | 'media';

export interface WebglOverlaySpec {
  /** GL parameter name -> profile value and how it is clamped. `keep` parameters are not in the spec. */
  params: Record<string, { value: unknown; kind: OverlayKind }>;
  /** Replaced strings: vendor, renderer, unmaskedVendor, unmaskedRenderer, version, shadingLanguageVersion. */
  strings: Record<string, string>;
  extensions?: string[];
  /** `VERTEX_SHADER.HIGH_FLOAT` -> [rangeMin, rangeMax, precision]. */
  precision?: Record<string, number[]>;
  /** Internal format name -> sample counts (WebGL 2 `getInternalformatParameter(RENDERBUFFER, f, SAMPLES)`). */
  sampleCounts?: Record<string, number[]>;
}

export interface WebGpuOverlaySpec {
  /** Replaced adapter info strings (vendor, architecture, device, description). */
  info: Record<string, string>;
  limits?: Record<string, { value: number; kind: OverlayKind }>;
  features?: string[];
  wgslLanguageFeatures?: string[];
  preferredCanvasFormat?: string;
}

/** The JSON the script is built from. */
export interface GpuOverlaySpec {
  webgl?: WebglOverlaySpec;
  webgl2?: WebglOverlaySpec;
  webgpu?: WebGpuOverlaySpec;
  /** Video capability answers (media.ts): canonical configuration -> part answer, per API. */
  video?: MediaOverlaySpec;
}

export interface GpuOverlay {
  spec: GpuOverlaySpec;
  /** The script: install it in every realm before the realm's own scripts. */
  source: string;
  /** Report fields the script delivers (left-as-is execution properties included: the read-back decides them). */
  fields: string[];
  /** Overlay fields the script does not deliver, with why; their entries stay delegated. */
  notDelivered: { field: string; reason: string }[];
  /** Per video API field: the part keys the script answers and the ones it leaves to the browser. */
  media?: Record<string, { answered: string[]; passedThrough: { key: string; reason: string }[] }>;
}

/** Name of the script in stack traces and the DevTools source list. */
export const GPU_OVERLAY_SOURCE_URL = 'devicelab-gpu-profile-values.js';

const WEBGL_STRINGS = new Set(['vendor', 'renderer', 'unmaskedVendor', 'unmaskedRenderer']);
const ADAPTER_STRINGS = new Set(['vendor', 'architecture', 'device', 'description']);

/** How a WebGL parameter is derived (chromium-patches PLAN section 2.2; `value` parameters are execution properties). */
function webglParamKind(name: string): OverlayKind {
  if (name === 'MIN_PROGRAM_TEXEL_OFFSET') return 'min';
  if (name.endsWith('_ALIGNMENT')) return 'alignment';
  if (name.startsWith('ALIASED_') && name.endsWith('_RANGE')) return 'range';
  if (name === 'MAX_VIEWPORT_DIMS') return 'dims';
  if (name === 'MAX_CLIENT_WAIT_TIMEOUT_WEBGL' || name === 'MAX_SERVER_WAIT_TIMEOUT') return 'keep';
  if (name.startsWith('MAX_') || name === 'QUERY_COUNTER_BITS_TIME_ELAPSED') return 'max';
  return 'keep';
}

const webgpuLimitKind = (name: string): OverlayKind => (limitClass(name) === 'Alignment' ? 'alignment' : 'max');

/** How a GPU report field (or one key of it) is derived; `undefined` for fields this module does not handle. */
export function gpuOverlayKind(field: string, key?: string): OverlayKind | undefined {
  if (mediaApiOf(field) !== undefined) return 'media';
  const m = /^gpu\.(webgl2?|webgpu)\.(.+)$/.exec(field);
  if (!m) return undefined;
  const [, api, rest = ''] = m;
  if (api === 'webgpu') {
    if (rest === 'limits') return key === undefined ? undefined : webgpuLimitKind(key);
    if (rest === 'features' || rest === 'wgslLanguageFeatures') return 'set';
    if (rest === 'preferredCanvasFormat') return 'replace';
    const info = /^adapterInfo\.(.+)$/.exec(rest)?.[1];
    if (info !== undefined) return ADAPTER_STRINGS.has(info) ? 'replace' : 'keep';
    return undefined;
  }
  if (rest.startsWith('params.')) return webglParamKind(rest.slice('params.'.length));
  if (WEBGL_STRINGS.has(rest) || rest === 'version') return 'replace';
  if (rest === 'extensions') return 'set';
  if (rest === 'precision') return 'precision';
  if (rest === 'renderbufferSampleCounts') return 'set';
  if (rest === 'contextAttributes') return 'keep';
  return undefined;
}

/**
 * The value the page should see for one value class, given the profile value `p` and the browser's own value `h`.
 * Self-contained (the overlay script embeds its source): no references outside its body.
 */
export function clampOverlayValue(kind: string, p: unknown, h: unknown): unknown {
  if (h === null || h === undefined) return h;
  const isNum = (x: unknown): x is number => typeof x === 'number' && !Number.isNaN(x);
  const arr = (x: unknown): number[] | undefined =>
    Array.isArray(x) && x.every((y) => typeof y === 'number') ? (x as number[]) : undefined;
  switch (kind) {
    case 'replace':
      return p;
    case 'max':
      return isNum(p) && isNum(h) ? Math.min(p, h) : h;
    case 'min':
      return isNum(p) && isNum(h) && p <= 0 ? Math.max(p, h) : h;
    case 'alignment':
      return isNum(p) && isNum(h) && h > 0 && p >= h && p % h === 0 && (p & (p - 1)) === 0 ? p : h;
    case 'range': {
      const pa = arr(p);
      const ha = arr(h);
      if (!pa || !ha || pa.length !== 2 || ha.length !== 2) return h;
      return [Math.max(pa[0] as number, ha[0] as number), Math.min(pa[1] as number, ha[1] as number)];
    }
    case 'dims':
    case 'precision': {
      const pa = arr(p);
      const ha = arr(h);
      if (!pa || !ha || pa.length !== ha.length) return h;
      return ha.map((x, i) => Math.min(x, pa[i] as number));
    }
    case 'set': {
      if (!Array.isArray(p) || !Array.isArray(h)) return h;
      const keep = new Set(p.map((x) => (typeof x === 'string' ? x.toLowerCase() : x)));
      return h.filter((x) => keep.has(typeof x === 'string' ? x.toLowerCase() : x));
    }
    default:
      return h;
  }
}

/** Builds the overlay spec and script from the planner's overlay values. */
export function buildGpuOverlay(values: readonly ScriptOverlayValue[]): GpuOverlay {
  const spec: GpuOverlaySpec = {};
  const fields: string[] = [];
  const notDelivered: GpuOverlay['notDelivered'] = [];
  const media: NonNullable<GpuOverlay['media']> = {};
  const gl = (api: 'webgl' | 'webgl2'): WebglOverlaySpec => {
    spec[api] ??= { params: {}, strings: {} };
    return spec[api];
  };
  const gpu = (): WebGpuOverlaySpec => {
    spec.webgpu ??= { info: {} };
    return spec.webgpu;
  };
  for (const { field, value } of values) {
    const mediaApi = mediaApiOf(field);
    if (mediaApi !== undefined) {
      const r =
        value && typeof value === 'object' && !Array.isArray(value)
          ? buildMediaSpec(mediaApi, value as Record<string, unknown>)
          : undefined;
      if (r && r.answered.length > 0) {
        spec.video ??= {};
        spec.video[mediaApi as MediaApi] = r.spec;
        media[field] = { answered: r.answered, passedThrough: r.passedThrough };
        fields.push(field);
      } else
        notDelivered.push({
          field,
          reason: 'no answer of the part has a known configuration; the browser answers every configuration',
        });
      continue;
    }
    const m = /^gpu\.(webgl2?|webgpu)\.(.+)$/.exec(field);
    if (!m) {
      if (field.startsWith('gpu.'))
        notDelivered.push({
          field,
          reason: 'not a WebGL, WebGPU or video capability value; the GPU values script does not set it',
        });
      continue;
    }
    const api = m[1] as 'webgl' | 'webgl2' | 'webgpu';
    const rest = m[2] as string;
    let delivered = true;
    if (api === 'webgpu') {
      const w = gpu();
      const info = /^adapterInfo\.(.+)$/.exec(rest)?.[1];
      if (info !== undefined && ADAPTER_STRINGS.has(info) && typeof value === 'string') w.info[info] = value;
      else if (rest === 'limits' && value && typeof value === 'object') {
        w.limits = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>))
          if (typeof v === 'number') w.limits[k] = { value: v, kind: webgpuLimitKind(k) };
      } else if ((rest === 'features' || rest === 'wgslLanguageFeatures') && Array.isArray(value))
        w[rest] = value.filter((x): x is string => typeof x === 'string');
      else if (rest === 'preferredCanvasFormat' && typeof value === 'string') w.preferredCanvasFormat = value;
      else delivered = false;
    } else {
      const o = gl(api);
      if (rest.startsWith('params.')) {
        const name = rest.slice('params.'.length);
        const kind = webglParamKind(name);
        // Execution properties keep the browser's value (ADR 0008 section 2); the read-back reports a difference.
        if (kind !== 'keep') o.params[name] = { value, kind };
      } else if (WEBGL_STRINGS.has(rest) && typeof value === 'string') o.strings[rest] = value;
      else if (rest === 'version' && value && typeof value === 'object') {
        const v = value as { version?: unknown; shadingLanguageVersion?: unknown };
        if (typeof v.version === 'string') o.strings.version = v.version;
        if (typeof v.shadingLanguageVersion === 'string') o.strings.shadingLanguageVersion = v.shadingLanguageVersion;
      } else if (rest === 'extensions' && Array.isArray(value))
        o.extensions = value.filter((x): x is string => typeof x === 'string');
      else if (rest === 'precision' && value && typeof value === 'object')
        o.precision = value as Record<string, number[]>;
      else if (rest === 'renderbufferSampleCounts' && value && typeof value === 'object')
        o.sampleCounts = value as Record<string, number[]>;
      else if (rest === 'contextAttributes') {
        // Left as the browser reports them: they follow what the page asks for at getContext().
      } else delivered = false;
    }
    if (delivered) fields.push(field);
    else notDelivered.push({ field, reason: 'value shape not handled by the GPU values script' });
  }
  // The identity strings are the GPU's, not the context version's: WebGL 2 contexts report the same ones.
  if (spec.webgl && spec.webgl2) {
    for (const [k, v] of Object.entries(spec.webgl.strings))
      if (k !== 'version' && k !== 'shadingLanguageVersion') spec.webgl2.strings[k] ??= v;
  }
  const { video, ...gpuSpec } = spec;
  const source = [
    '/* devicelab: GPU profile values of the device profile (@devicelab/graphics, identity tier; ADR 0008). */',
    `(${gpuOverlayRuntime.toString()})(${JSON.stringify(gpuSpec)}, ${clampOverlayValue.toString()});`,
    ...(video ? [mediaOverlaySource(video)] : []),
    `//# sourceURL=${GPU_OVERLAY_SOURCE_URL}`,
  ].join('\n');
  return {
    spec,
    source,
    fields: [...new Set(fields)].sort(),
    notDelivered,
    ...(Object.keys(media).length ? { media } : {}),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: wrapped platform methods take and return anything
type AnyFunction = (this: any, ...args: any[]) => any;

/**
 * The script body. Runs in a page, iframe or worker realm; self-contained (its source is embedded in the script).
 * `clamp` is {@link clampOverlayValue}.
 */
function gpuOverlayRuntime(spec: GpuOverlaySpec, clamp: (kind: string, p: unknown, h: unknown) => unknown): void {
  // biome-ignore lint/suspicious/noExplicitAny: the realm's global, typed loosely so the body runs in pages and workers
  const G = globalThis as any;
  const replaceMethod = (proto: object | undefined, name: string, make: (orig: AnyFunction) => AnyFunction) => {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || typeof d.value !== 'function') return;
    Object.defineProperty(proto, name, { ...d, value: make(d.value) });
  };
  const replaceGetter = (proto: object | undefined, name: string, make: (orig: () => unknown) => () => unknown) => {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || typeof d.get !== 'function') return;
    Object.defineProperty(proto, name, { ...d, get: make(d.get) });
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const isView = (x: unknown): x is ArrayLike<number> & { constructor: new (v: number[]) => unknown } =>
    typeof x === 'object' && x !== null && ArrayBuffer.isView(x);
  /** An object that reads like `real` (same prototype chain) with `values` as own, read-only properties. */
  const view = (real: object, values: Record<string, unknown>) => {
    const props: PropertyDescriptorMap = {};
    for (const [k, v] of Object.entries(values)) props[k] = { value: v, enumerable: true };
    return Object.create(real, props);
  };
  /** Copies every attribute of a platform object (getters of `proto`) into a view, overriding some of them. */
  const attributeView = (real: object, proto: object, over: Record<string, unknown>) => {
    const values: Record<string, unknown> = {};
    for (const k of Object.getOwnPropertyNames(proto)) {
      const d = Object.getOwnPropertyDescriptor(proto, k);
      if (!d || typeof d.get !== 'function') continue;
      values[k] = k in over ? over[k] : (real as Record<string, unknown>)[k];
    }
    return view(real, values);
  };
  /** A set-like view of `real` (GPUSupportedFeatures, WGSLLanguageFeatures) holding only `allowed` members. */
  const setView = (real: Iterable<string> & object, allowed: readonly string[]) => {
    const keep = new Set(allowed);
    const s = new Set<string>();
    for (const x of real) if (keep.has(x)) s.add(x);
    const out = Object.create(real, {
      size: { value: s.size, enumerable: true },
      has: { value: (x: string) => s.has(x) },
      values: { value: () => s.values() },
      keys: { value: () => s.keys() },
      entries: { value: () => s.entries() },
      forEach: {
        value: (cb: (v: string, k: string, set: unknown) => void, thisArg?: unknown) => {
          for (const x of s) cb.call(thisArg, x, x, out);
        },
      },
      [Symbol.iterator]: { value: () => s.values() },
    });
    return out;
  };
  const cached = <T extends object>() => {
    const m = new WeakMap<object, T>();
    return (real: object, make: () => T): T => {
      let v = m.get(real);
      if (!v) {
        v = make();
        m.set(real, v);
      }
      return v;
    };
  };

  // ---- WebGL and WebGL 2 ----
  const EXTRA_ENUMS: Record<string, number> = {
    MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff,
    MAX_DRAW_BUFFERS_WEBGL: 0x8824,
  };
  const STRING_ENUMS: Record<string, number> = {
    vendor: 0x1f00,
    renderer: 0x1f01,
    version: 0x1f02,
    shadingLanguageVersion: 0x8b8c,
    unmaskedVendor: 0x9245,
    unmaskedRenderer: 0x9246,
  };
  const SHADERS: Record<number, string> = { 35633: 'VERTEX_SHADER', 35632: 'FRAGMENT_SHADER' };
  const PRECISIONS: Record<number, string> = {
    36336: 'LOW_FLOAT',
    36337: 'MEDIUM_FLOAT',
    36338: 'HIGH_FLOAT',
    36339: 'LOW_INT',
    36340: 'MEDIUM_INT',
    36341: 'HIGH_INT',
  };
  const timerProtos = new WeakSet<object>();
  const QUERY_COUNTER_BITS = 0x8864;
  const TIME_ELAPSED = 0x88bf;
  const installGl = (Ctor: { prototype: Record<string, unknown> } | undefined, o: WebglOverlaySpec | undefined) => {
    if (!Ctor || !o) return;
    const P = Ctor.prototype;
    const byEnum = new Map<number, [unknown, string]>();
    let timerBits: [unknown, string] | undefined;
    for (const [name, r] of Object.entries(o.params)) {
      if (name === 'QUERY_COUNTER_BITS_TIME_ELAPSED') {
        timerBits = [r.value, r.kind];
        continue;
      }
      const e = typeof P[name] === 'number' ? (P[name] as number) : EXTRA_ENUMS[name];
      if (e !== undefined) byEnum.set(e, [r.value, r.kind]);
    }
    for (const [k, v] of Object.entries(o.strings)) {
      const e = STRING_ENUMS[k];
      if (e !== undefined) byEnum.set(e, [v, 'replace']);
    }
    const derive = (r: [unknown, string], real: unknown) => {
      const v = clamp(r[1], r[0], isView(real) ? Array.from(real) : real);
      if (isView(real)) return same(v, Array.from(real)) ? real : new real.constructor(v as number[]);
      return v;
    };
    replaceMethod(
      P,
      'getParameter',
      (orig) =>
        function getParameter(this: unknown, pname: number) {
          const real = orig.call(this, pname);
          const r = byEnum.get(pname);
          return r && real !== null && real !== undefined ? derive(r, real) : real;
        },
    );
    if (o.extensions) {
      const allowed = new Set(o.extensions.map((x) => x.toLowerCase()));
      replaceMethod(
        P,
        'getSupportedExtensions',
        (orig) =>
          function getSupportedExtensions(this: unknown) {
            const real = orig.call(this) as string[] | null;
            return real ? real.filter((x) => allowed.has(x.toLowerCase())) : real;
          },
      );
      replaceMethod(
        P,
        'getExtension',
        (orig) =>
          function getExtension(this: unknown, name: string) {
            // A hidden extension is not enabled: the context behaves as on a GPU without it.
            if (this instanceof (Ctor as unknown as new () => object) && !allowed.has(String(name).toLowerCase()))
              return null;
            const ext = orig.call(this, name);
            if (ext && timerBits && /^EXT_disjoint_timer_query$/i.test(String(name))) {
              const proto = Object.getPrototypeOf(ext);
              if (!timerProtos.has(proto)) {
                timerProtos.add(proto);
                const bits = timerBits;
                replaceMethod(
                  proto,
                  'getQueryEXT',
                  (q) =>
                    function getQueryEXT(this: unknown, target: number, pname: number) {
                      const real = q.call(this, target, pname);
                      return target === TIME_ELAPSED && pname === QUERY_COUNTER_BITS && typeof real === 'number'
                        ? clamp(bits[1], bits[0], real)
                        : real;
                    },
                );
              }
            }
            return ext;
          },
      );
    }
    if (timerBits && typeof P.getQuery === 'function') {
      const bits = timerBits;
      replaceMethod(
        P,
        'getQuery',
        (orig) =>
          function getQuery(this: unknown, target: number, pname: number) {
            const real = orig.call(this, target, pname);
            return target === TIME_ELAPSED && pname === QUERY_COUNTER_BITS && typeof real === 'number'
              ? clamp(bits[1], bits[0], real)
              : real;
          },
      );
    }
    if (o.precision) {
      const table = o.precision;
      replaceMethod(
        P,
        'getShaderPrecisionFormat',
        (orig) =>
          function getShaderPrecisionFormat(this: unknown, shaderType: number, precisionType: number) {
            const real = orig.call(this, shaderType, precisionType) as {
              rangeMin: number;
              rangeMax: number;
              precision: number;
            } | null;
            const p = real ? table[`${SHADERS[shaderType]}.${PRECISIONS[precisionType]}`] : undefined;
            if (!real || !p) return real;
            const h = [real.rangeMin, real.rangeMax, real.precision];
            const v = clamp('precision', p, h) as number[];
            return same(v, h) ? real : view(real, { rangeMin: v[0], rangeMax: v[1], precision: v[2] });
          },
      );
    }
    if (o.sampleCounts && typeof P.getInternalformatParameter === 'function') {
      const byFormat = new Map<number, number[]>();
      for (const [name, counts] of Object.entries(o.sampleCounts)) {
        const e = P[name];
        if (typeof e === 'number') byFormat.set(e, counts);
      }
      const SAMPLES = P.SAMPLES as number;
      const RENDERBUFFER = P.RENDERBUFFER as number;
      replaceMethod(
        P,
        'getInternalformatParameter',
        (orig) =>
          function getInternalformatParameter(this: unknown, target: number, format: number, pname: number) {
            const real = orig.call(this, target, format, pname);
            const p = byFormat.get(format);
            if (!p || target !== RENDERBUFFER || pname !== SAMPLES || !isView(real)) return real;
            return derive([p, 'set'], real);
          },
      );
    }
  };
  installGl(G.WebGLRenderingContext, spec.webgl);
  installGl(G.WebGL2RenderingContext, spec.webgl2);

  // ---- WebGPU ----
  const w = spec.webgpu;
  if (w && G.GPUAdapter && G.GPU) {
    const limitsOf = cached<object>();
    const featuresOf = cached<object>();
    const infoOf = cached<object>();
    const limitsView = (real: object | null | undefined) => {
      if (!real || !w.limits || !G.GPUSupportedLimits) return real;
      const table = w.limits;
      return limitsOf(real, () => {
        const over: Record<string, unknown> = {};
        for (const [k, r] of Object.entries(table)) {
          const h = (real as Record<string, unknown>)[k];
          if (typeof h === 'number') over[k] = clamp(r.kind, r.value, h);
        }
        return attributeView(real, G.GPUSupportedLimits.prototype, over);
      });
    };
    const featuresView = (real: (Iterable<string> & object) | null | undefined) =>
      real && w.features ? featuresOf(real, () => setView(real, w.features as string[])) : real;
    const infoView = (real: object | null | undefined) =>
      real && G.GPUAdapterInfo && Object.keys(w.info).length
        ? infoOf(real, () => attributeView(real, G.GPUAdapterInfo.prototype, w.info))
        : real;
    for (const Ctor of [G.GPUAdapter, G.GPUDevice]) {
      const proto = Ctor?.prototype;
      replaceGetter(
        proto,
        'limits',
        (get) =>
          function limits(this: unknown) {
            return limitsView(get.call(this) as object);
          },
      );
      replaceGetter(
        proto,
        'features',
        (get) =>
          function features(this: unknown) {
            return featuresView(get.call(this) as Iterable<string> & object);
          },
      );
      replaceGetter(
        proto,
        Ctor === G.GPUAdapter ? 'info' : 'adapterInfo',
        (get) =>
          function info(this: unknown) {
            return infoView(get.call(this) as object);
          },
      );
    }
    replaceMethod(
      G.GPUAdapter.prototype,
      'requestDevice',
      (orig) =>
        function requestDevice(
          this: { features: { has(x: string): boolean }; limits: Record<string, number> },
          desc?: { requiredFeatures?: Iterable<string>; requiredLimits?: Record<string, number | undefined> },
        ) {
          if (this instanceof G.GPUAdapter && desc) {
            if (w.features && desc.requiredFeatures) {
              for (const f of desc.requiredFeatures) {
                if (!this.features.has(f)) {
                  return Promise.reject(new TypeError(`requiredFeatures: "${f}" is not in this adapter's features`));
                }
              }
            }
            if (w.limits && desc.requiredLimits) {
              const limits = this.limits;
              for (const [k, v] of Object.entries(desc.requiredLimits)) {
                const have = limits[k];
                const r = w.limits[k];
                if (v === undefined || typeof have !== 'number' || !r) continue;
                if (r.kind === 'alignment' ? v < have : v > have) {
                  return Promise.reject(
                    new DOMException(
                      `requiredLimits.${k} (${v}) is better than the adapter's limit (${have})`,
                      'OperationError',
                    ),
                  );
                }
              }
            }
          }
          return orig.call(this, desc);
        },
    );
    if (w.wgslLanguageFeatures) {
      const wgsl = cached<object>();
      const allowed = w.wgslLanguageFeatures;
      replaceGetter(
        G.GPU.prototype,
        'wgslLanguageFeatures',
        (get) =>
          function wgslLanguageFeatures(this: unknown) {
            const real = get.call(this) as (Iterable<string> & object) | null;
            return real ? wgsl(real, () => setView(real, allowed)) : real;
          },
      );
    }
    if (w.preferredCanvasFormat) {
      const format = w.preferredCanvasFormat;
      replaceMethod(
        G.GPU.prototype,
        'getPreferredCanvasFormat',
        (orig) =>
          function getPreferredCanvasFormat(this: unknown) {
            orig.call(this);
            return format;
          },
      );
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Read-back.

/** What {@link gpuReadbackExpression} returns: per API, the values in the profile's shapes. */
export interface GpuReadbackValues {
  webgl?: Record<string, unknown> | null;
  webgl2?: Record<string, unknown> | null;
  webgpu?: Record<string, unknown> | null;
  /** Video capability answers per API, keyed by the part's keys (the capture kit's shapes). */
  video?: Partial<Record<string, Record<string, unknown>>> | null;
  errors?: string[];
}

/** What to read: parameter names and renderbuffer formats per WebGL API, from the report fields. */
interface ReadbackPlan {
  webgl?: { params: string[]; formats: string[] };
  webgl2?: { params: string[]; formats: string[] };
  webgpu?: boolean;
  video?: ReturnType<typeof mediaReadbackPlan>;
}

/** Report fields the GPU read-back covers. */
export function gpuReadbackCovers(field: string): boolean {
  return gpuOverlayKind(field) !== undefined || /^gpu\.webgpu\.limits$/.test(field);
}

/** The part keys of each video API field (`gpu.video.decodingInfo` -> its keys), for the read-back. */
export function mediaReadbackKeys(
  entries: readonly { field: string; requested?: unknown }[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const e of entries) {
    const api = mediaApiOf(e.field);
    if (api && e.requested && typeof e.requested === 'object') out[api] = Object.keys(e.requested).sort();
  }
  return out;
}

/**
 * An expression (a promise of {@link GpuReadbackValues}) that reads the given GPU report fields the way the capture
 * kit does (research/gpu-dataset/capture-kit/kit.js `dumpGL`, layer B). Evaluate it in the page's main world for what
 * the page sees and in an isolated world for the browser's own values.
 */
export function gpuReadbackExpression(
  fields: readonly string[],
  sampleFormats: Record<string, string[]> = {},
  mediaKeys: Record<string, readonly string[]> = {},
): string {
  const plan: ReadbackPlan = {};
  const media: Record<string, readonly string[]> = {};
  for (const f of fields) {
    const mediaApi = mediaApiOf(f);
    if (mediaApi !== undefined) {
      if (mediaKeys[mediaApi]) media[mediaApi] = mediaKeys[mediaApi];
      continue;
    }
    const m = /^gpu\.(webgl2?|webgpu)\.(.+)$/.exec(f);
    if (!m) continue;
    const api = m[1] as 'webgl' | 'webgl2' | 'webgpu';
    if (api === 'webgpu') {
      plan.webgpu = true;
      continue;
    }
    plan[api] ??= { params: [], formats: sampleFormats[api] ?? [] };
    const name = /^params\.(.+)$/.exec(m[2] as string)?.[1];
    if (name) plan[api].params.push(name);
  }
  const video = mediaReadbackPlan(media);
  if (Object.keys(video).length) plan.video = video;
  return `(${gpuReadbackRuntime.toString()})(${JSON.stringify(plan)}, ${mediaReadbackRuntime.toString()})`;
}

async function gpuReadbackRuntime(
  plan: ReadbackPlan,
  readMedia: typeof mediaReadbackRuntime,
): Promise<GpuReadbackValues> {
  // biome-ignore lint/suspicious/noExplicitAny: the realm's global
  const G = globalThis as any;
  const errors: string[] = [];
  const arr = (v: unknown) =>
    typeof v === 'object' && v !== null && ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v;
  const dump = (type: 'webgl' | 'webgl2', what: { params: string[]; formats: string[] }) => {
    // biome-ignore lint/suspicious/noExplicitAny: WebGL context, typed loosely
    let gl: any = null;
    try {
      gl = G.document
        ? G.document.createElement('canvas').getContext(type)
        : new G.OffscreenCanvas(1, 1).getContext(type);
    } catch (e) {
      errors.push(`${type}: ${(e as Error).message}`);
    }
    if (!gl) return null;
    const o: Record<string, unknown> = {};
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    o.vendor = gl.getParameter(gl.VENDOR);
    o.renderer = gl.getParameter(gl.RENDERER);
    o.unmaskedVendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null;
    o.unmaskedRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null;
    o.version = {
      version: gl.getParameter(gl.VERSION),
      shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
    };
    o.extensions = gl.getSupportedExtensions();
    const params: Record<string, unknown> = {};
    for (const n of what.params) {
      try {
        if (n === 'MAX_TEXTURE_MAX_ANISOTROPY_EXT') {
          const af = gl.getExtension('EXT_texture_filter_anisotropic');
          params[n] = af ? gl.getParameter(af.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : null;
        } else if (n === 'MAX_DRAW_BUFFERS_WEBGL') {
          const db = gl.getExtension('WEBGL_draw_buffers');
          params[n] = db ? gl.getParameter(db.MAX_DRAW_BUFFERS_WEBGL) : null;
        } else if (n === 'QUERY_COUNTER_BITS_TIME_ELAPSED') {
          const tq = gl.getExtension(
            type === 'webgl2' ? 'EXT_disjoint_timer_query_webgl2' : 'EXT_disjoint_timer_query',
          );
          params[n] = tq
            ? type === 'webgl2'
              ? gl.getQuery(tq.TIME_ELAPSED_EXT, tq.QUERY_COUNTER_BITS_EXT)
              : tq.getQueryEXT(tq.TIME_ELAPSED_EXT, tq.QUERY_COUNTER_BITS_EXT)
            : null;
        } else if (typeof gl[n] === 'number') params[n] = arr(gl.getParameter(gl[n]));
      } catch (e) {
        errors.push(`${type} ${n}: ${(e as Error).message}`);
      }
    }
    o.params = params;
    const precision: Record<string, number[]> = {};
    for (const s of ['VERTEX_SHADER', 'FRAGMENT_SHADER'])
      for (const p of ['LOW_FLOAT', 'MEDIUM_FLOAT', 'HIGH_FLOAT', 'LOW_INT', 'MEDIUM_INT', 'HIGH_INT']) {
        const f = gl.getShaderPrecisionFormat(gl[s], gl[p]);
        if (f) precision[`${s}.${p}`] = [f.rangeMin, f.rangeMax, f.precision];
      }
    o.precision = precision;
    o.contextAttributes = gl.getContextAttributes();
    if (type === 'webgl2' && what.formats.length) {
      gl.getExtension('EXT_color_buffer_float');
      gl.getExtension('EXT_color_buffer_half_float');
      const counts: Record<string, unknown> = {};
      for (const f of what.formats) {
        try {
          counts[f] = Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl[f], gl.SAMPLES) || []);
        } catch {
          counts[f] = null;
        }
      }
      o.renderbufferSampleCounts = counts;
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return o;
  };
  const out: GpuReadbackValues = {};
  if (plan.webgl) out.webgl = dump('webgl', plan.webgl);
  if (plan.webgl2) out.webgl2 = dump('webgl2', plan.webgl2);
  if (plan.webgpu) {
    out.webgpu = null;
    try {
      const a = G.navigator.gpu ? await G.navigator.gpu.requestAdapter() : null;
      if (a) {
        const i = a.info;
        const limits: Record<string, number> = {};
        for (const k in a.limits) limits[k] = a.limits[k];
        out.webgpu = {
          adapterInfo: {
            vendor: i.vendor,
            architecture: i.architecture,
            device: i.device,
            description: i.description,
          },
          limits,
          features: [...a.features],
          wgslLanguageFeatures: [...G.navigator.gpu.wgslLanguageFeatures],
          preferredCanvasFormat: G.navigator.gpu.getPreferredCanvasFormat(),
        };
      }
    } catch (e) {
      errors.push(`webgpu: ${(e as Error).message}`);
    }
  }
  if (plan.video) {
    out.video = null;
    try {
      out.video = await readMedia(plan.video);
    } catch (e) {
      errors.push(`video: ${(e as Error).message}`);
    }
  }
  if (errors.length) out.errors = errors;
  return out;
}

/** The value of one report field in a read-back, `undefined` when the read-back does not have it. */
export function gpuReadbackValue(values: GpuReadbackValues | undefined, field: string, requested?: unknown): unknown {
  const m = /^gpu\.(webgl2?|webgpu|video)\.(.+)$/.exec(field);
  if (!m || !values) return undefined;
  const api = values[m[1] as 'webgl' | 'webgl2' | 'webgpu' | 'video'];
  if (!api) return undefined;
  const path = (m[2] as string).split('.');
  let v: unknown = api;
  for (const k of path) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  // Object values are compared on the profile's keys (the browser has more limits, formats and attributes).
  if (v && typeof v === 'object' && !Array.isArray(v) && requested && typeof requested === 'object') {
    const picked: Record<string, unknown> = {};
    for (const k of Object.keys(requested as object)) picked[k] = (v as Record<string, unknown>)[k];
    return picked;
  }
  return v;
}

/** The value the page should see for a field (any shape), given the profile and browser values. */
export function expectedOverlayValue(field: string, requested: unknown, host: unknown): unknown {
  const kind = gpuOverlayKind(field);
  if (kind === 'media') return expectedMediaValue(requested, host);
  if (kind === 'precision' || (kind === 'set' && field.endsWith('.renderbufferSampleCounts'))) {
    if (!requested || typeof requested !== 'object' || !host || typeof host !== 'object') return host;
    const out: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(requested as object))
      out[k] = clampOverlayValue(kind, p, (host as Record<string, unknown>)[k]);
    return out;
  }
  if (field === 'gpu.webgpu.limits') {
    if (!requested || typeof requested !== 'object' || !host || typeof host !== 'object') return host;
    const out: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(requested as object))
      out[k] = clampOverlayValue(webgpuLimitKind(k), p, (host as Record<string, unknown>)[k]);
    return out;
  }
  return clampOverlayValue(kind ?? 'keep', requested, host);
}

/** Set-valued fields compare without order. */
function normalise(field: string, v: unknown): unknown {
  const sortArr = (x: unknown) =>
    Array.isArray(x) ? [...x].sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0)) : x;
  if (/\.(extensions|features|wgslLanguageFeatures)$/.test(field)) return sortArr(v);
  if (mediaApiOf(field) !== undefined) return normaliseMediaValue(v);
  if (field.endsWith('.renderbufferSampleCounts') && v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as object)) out[k] = sortArr(x);
    return out;
  }
  return v;
}

export interface GpuReadbackVerdict {
  /** `match`: the page reads the profile value; `host-limited`: it reads the value clamped to the browser's (lower)
   * one, as ADR 0008 requires; `mismatch`: neither. */
  kind: 'match' | 'host-limited' | 'mismatch';
  /** What the page should read after the clamp. */
  expected: unknown;
  /** True when the value is an execution property the script leaves as the browser reports it. */
  kept: boolean;
}

/** Classifies one field from the profile value, what the page read and the browser's own value. */
export function classifyGpuReadback(
  field: string,
  requested: unknown,
  page: unknown,
  host: unknown,
): GpuReadbackVerdict {
  const expected = expectedOverlayValue(field, requested, host);
  const kept = gpuOverlayKind(field) === 'keep';
  const eq = (a: unknown, b: unknown) => deepEqual(normalise(field, a), normalise(field, b));
  if (eq(page, requested)) return { kind: 'match', expected, kept };
  if (host !== undefined && host !== null && eq(page, expected)) return { kind: 'host-limited', expected, kept };
  return { kind: 'mismatch', expected, kept };
}
