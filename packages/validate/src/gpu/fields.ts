/**
 * Per-field logic of the GPU comparison, ported from tools/collectors/gpu-dataset/compare.mjs (tool 0.1.0):
 * the layer of a dataset path, its capability direction, what a capture shows for it, and the classification of one
 * expected value against the captured one. Classification rules: tools/collectors/gpu-dataset/COMPARE.md
 * "Classification (per field)".
 */

import { canon, isPlainObject, lc, type PlainObject, round, same, sha256, toNum } from '../util.js';
import {
  type CaptureDoc,
  type DomRenderCapture,
  type FieldStatus,
  GPU_LAYERS,
  type GpuLayer,
  type LimitClass,
  type Metric,
  type SceneCapture,
} from './types.js';

/** Parts of a kit 0.3.0 DOM scene render path (see {@link domRenderKey}). */
export interface DomRenderKey {
  /** The capture key, `renders.scenes[].key`: the path without a record's trailing `@<browser>` scope. */
  key: string;
  scene: string;
  variantId: string | null;
  dpr: number;
  /** `hardware` when the key has no GPU path suffix. */
  gpuPath: string;
  /** A record's `@<browser>` or `@run-...` scope after the key, if any. */
  scope: string | null;
}

// Kit 0.3.0 DOM scene renders (run-cdp.mjs --scenes, renders.scenes[].key; scenes.mjs sceneKey()):
// render.<scene>[.<variantId>]@<dpr>x[.<gpuPath>]. The "@<dpr>x" is part of the key, not a browser scope; a record
// may still append its own "@<browser>" or "@run-..." scope after it.
const DOM_RENDER = /^(render\.([^@.]+)(?:\.([^@]+))?@(\d+(?:\.\d+)?)x(?:\.([a-z][a-z0-9-]*))?)(?:@(.+))?$/;

/** Parses a kit 0.3.0 DOM scene render path `render.<scene>[.<variantId>]@<dpr>x[.<gpuPath>][@<scope>]`; null otherwise. */
export function domRenderKey(p: string): DomRenderKey | null {
  const m = DOM_RENDER.exec(p);
  if (!m) return null;
  return {
    key: m[1] as string,
    scene: m[2] as string,
    variantId: m[3] ?? null,
    dpr: Number(m[4]),
    gpuPath: m[5] ?? 'hardware',
    scope: m[6] ?? null,
  };
}

/** The path without its record scope (`@<browser>`, `@run-...`); a DOM render path keeps its `@<dpr>x` key part. */
export const baseOf = (p: string): string => domRenderKey(p)?.key ?? p.replace(/@.*$/, '');
/** The record scope of a path (`edge`, `edge+brave`, `run-...`), or null. */
export const scopeOf = (p: string): string | null => {
  const d = domRenderKey(p);
  if (d) return d.scope;
  return p.includes('@') ? p.slice(p.indexOf('@') + 1) : null;
};

export const isGpuLayer = (v: unknown): v is GpuLayer =>
  typeof v === 'string' && (GPU_LAYERS as readonly string[]).includes(v);

/** Dataset layer of a field path (A identity and capabilities, B numerics, render, C decisions, D perf, E media). */
export function layerOf(p: string): GpuLayer {
  const b = baseOf(p);
  if (/^(identity\.|webgl[12]\.|webgpu\.)/.test(b)) return 'A';
  if (b.startsWith('decisions.')) return 'C';
  if (b.startsWith('numerics.')) return 'B';
  if (b.startsWith('render.')) return 'render';
  if (b.startsWith('perf.')) return 'D';
  if (b.startsWith('media.')) return 'E';
  return 'meta';
}

/**
 * WebGL parameters that patch 0005 clamps (DeviceLabLowerMax list), plus MAX_DRAW_BUFFERS_WEBGL. Every other WebGL
 * parameter keeps the host value (chromium-patches PLAN §2.2).
 */
const WEBGL_MAX = new Set([
  'MAX_TEXTURE_SIZE',
  'MAX_CUBE_MAP_TEXTURE_SIZE',
  'MAX_3D_TEXTURE_SIZE',
  'MAX_ARRAY_TEXTURE_LAYERS',
  'MAX_RENDERBUFFER_SIZE',
  'MAX_VIEWPORT_DIMS',
  'MAX_SAMPLES',
  'MAX_COLOR_ATTACHMENTS',
  'MAX_DRAW_BUFFERS',
  'MAX_DRAW_BUFFERS_WEBGL',
  'MAX_VERTEX_ATTRIBS',
  'MAX_VERTEX_UNIFORM_VECTORS',
  'MAX_FRAGMENT_UNIFORM_VECTORS',
  'MAX_VARYING_VECTORS',
  'MAX_VARYING_COMPONENTS',
  'MAX_VERTEX_UNIFORM_COMPONENTS',
  'MAX_FRAGMENT_UNIFORM_COMPONENTS',
  'MAX_VERTEX_UNIFORM_BLOCKS',
  'MAX_FRAGMENT_UNIFORM_BLOCKS',
  'MAX_COMBINED_UNIFORM_BLOCKS',
  'MAX_UNIFORM_BUFFER_BINDINGS',
  'MAX_UNIFORM_BLOCK_SIZE',
  'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS',
  'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS',
  'MAX_TEXTURE_IMAGE_UNITS',
  'MAX_VERTEX_TEXTURE_IMAGE_UNITS',
  'MAX_COMBINED_TEXTURE_IMAGE_UNITS',
  'MAX_VERTEX_OUTPUT_COMPONENTS',
  'MAX_FRAGMENT_INPUT_COMPONENTS',
  'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS',
  'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS',
  'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS',
  'MAX_ELEMENT_INDEX',
  'MAX_ELEMENTS_INDICES',
  'MAX_ELEMENTS_VERTICES',
  'MAX_PROGRAM_TEXEL_OFFSET',
  'MAX_TEXTURE_LOD_BIAS',
  'MAX_TEXTURE_MAX_ANISOTROPY_EXT',
  'ALIASED_POINT_SIZE_RANGE',
  'ALIASED_LINE_WIDTH_RANGE',
]);

/**
 * Capability direction of a limit: `max` (larger is more capable), `min` and `alignment` (smaller is more capable),
 * `host` (not overridden by the patches; the host value stays by design). `null` for non-limit paths.
 */
export function limitClass(p: string): LimitClass | 'host' | null {
  const b = baseOf(p);
  let m = b.match(/^webgl[12]\.params\.(.+)$/);
  if (m?.[1] !== undefined) {
    const n = m[1];
    return n === 'MIN_PROGRAM_TEXEL_OFFSET'
      ? 'min'
      : n === 'UNIFORM_BUFFER_OFFSET_ALIGNMENT'
        ? 'alignment'
        : WEBGL_MAX.has(n)
          ? 'max'
          : 'host';
  }
  m = b.match(/^webgpu\.limits\.(.+)$/);
  if (m?.[1] !== undefined) return m[1].startsWith('min') ? 'alignment' : 'max';
  if (/^webgpu\.adapterInfo\.(subgroupMinSize|subgroupMaxSize|isFallbackAdapter)$/.test(b)) return 'host';
  return null;
}

const LOWERABLE_SETS = /^(webgl[12]\.extensions|webgpu\.features)$/;
const PLAIN_SETS = /^(decisions\.driverBugWorkarounds|webgpu\.wgslLanguageFeatures)$/;
/** ANGLE identity strings that patch 0004 applies only when the profile backend equals the running backend. */
export const IDENTITY_TEMPLATED = new Set(['identity.webgl.unmaskedRenderer', 'decisions.nonWebglRendererString']);

// ---------------------------------------------------------------------------------------------------------------
// capture extraction: dataset field path -> value the capture shows
// ---------------------------------------------------------------------------------------------------------------

export type Extracted = { value: unknown; conflict?: string } | { missing: string } | { notComparable: string };

const val = (value: unknown, nullIsMissing = false): Extracted =>
  value === undefined || (value === null && nullIsMissing) ? { missing: 'absent in capture' } : { value };
const miss = (why: string): Extracted => ({ missing: why });
const nc = (why: string): Extracted => ({ notComparable: why });

type PerfLayer = NonNullable<NonNullable<NonNullable<CaptureDoc['browserCapture']>['layers']>['D']>;
const PERF: Record<string, (D: PerfLayer | undefined) => unknown> = {
  'perf.webgpu.fmaChainGflops': (D) => {
    const f = D?.webgpu?.fmaThroughput;
    return f && (f.gflopsTimestamp ?? f.gflopsWall);
  },
  'perf.webgpu.copyBandwidthGBs': (D) => D?.webgpu?.copyBandwidth?.gbps,
  'perf.webgl.blendFillGpixs': (D) => D?.webgl?.blendFillRate?.gpixps,
  'perf.webgl.drawCallUs': (D) => D?.webgl?.drawCallOverhead?.usPerDraw,
  'perf.webgl.shaderCompileMs': (D) => D?.webgl?.shaderCompileLink?.medianMs,
};

// A capture made with run-cdp.mjs --scenes only has renders and no probe sections (browserCapture.layers absent or
// empty). The fields the probes measure (WebGL, WebGPU, numerics, kit 0.2.x pixel scenes, perf, media capabilities)
// are then not comparable rather than missing; fields read from metadata and systemInfo are still compared. Decided
// from the capture's structure, not its file name.
const hasProbeSections = (c: CaptureDoc): boolean => Object.keys(c.browserCapture?.layers ?? {}).length > 0;
const PROBE_FIELD =
  /^(identity\.webgl\.|webgpu\.|webgl[12]\.|numerics\.|media\.(decodingInfo|encodingInfo|videoDecoderConfig|videoEncoderConfig)$)/;
const readsProbes = (b: string): boolean =>
  PROBE_FIELD.test(b) || b in PERF || (b.startsWith('render.') && !domRenderKey(b));
const NO_PROBES =
  'capture has no probe sections (scenes-only): browserCapture.layers is absent, so probe-measured fields are not comparable';

/** A kit 0.3.0 DOM scene render as build-records.mjs records it (layer render, key = `renders.scenes[].key`). */
/**
 * Field key of a `layers.pixels` scene, as build-records.mjs sceneKey() writes it: `render.<scene>` for kit 0.1.0
 * scenes (no variantId) and kit 0.2.x scenes of the kit-v0 implementation, `render.<scene>.<variantId>` otherwise.
 */
const pixelSceneKey = (s: SceneCapture): string =>
  !s.variantId || s.implementation === 'kit-v0' ? `render.${s.scene}` : `render.${s.scene}.${s.variantId}`;

export function domRenderValue(x: DomRenderCapture): PlainObject {
  return {
    rgbaSha256: x.rgbaSha256,
    width: x.width,
    height: x.height,
    dpr: x.dpr,
    gpuPath: x.gpuPath,
    ...(x.variantId ? { variantId: x.variantId } : {}),
    variant: x.variant,
    page: x.page,
    pageSha256: x.pageSha256,
    fonts: [...new Set((x.fonts?.document ?? []).map((ff) => ff.postScriptName ?? ff.familyName))].sort(),
  };
}

/**
 * Looks a DOM render up by key, so scene, variant, DPR and GPU path must all agree. Renders the runner was not asked
 * for (another GPU path, `--dpr`, a scene selection) and renders of another page version or kit variant are not
 * comparable; a render the runner reports as failed (`renders.errors`) is missing.
 */
function extractDomRender(c: CaptureDoc, d: DomRenderKey, expected: unknown): Extracted {
  const R = c.renders;
  if (!R || !Array.isArray(R.scenes))
    return nc('no DOM scene renders in capture (renders.scenes is written by kit 0.3.0 run-cdp.mjs --scenes)');
  const s = R.scenes.find((x) => x.key === d.key);
  if (!s) {
    const err = (R.errors ?? []).find((x) => x.key === d.key);
    if (err) return miss(`render failed in capture: ${err.error}`);
    if (R.gpuPath && R.gpuPath !== d.gpuPath)
      return nc(
        `not rendered in this capture: GPU path differs (expected ${d.gpuPath}, capture rendered the ${R.gpuPath} path)`,
      );
    const sib = R.scenes
      .filter((x) => x.scene === d.scene)
      .map((x) => String(x.key))
      .sort();
    return nc(
      `not rendered in this capture: ${sib.length ? `scene ${d.scene} has only ${sib.join(', ')}` : `scene ${d.scene} not selected (${R.selection ?? 'selection unknown'})`}`,
    );
  }
  const ev = get(expected, 'variant');
  const ep = get(expected, 'pageSha256');
  if (ev !== undefined && ev !== s.variant)
    return nc(`kit variant differs: expected "${String(ev)}", capture has "${String(s.variant)}"`);
  if (ep !== undefined && ep !== s.pageSha256)
    return nc(
      `scene page differs: expected page sha256 ${String(ep)}, capture ${String(s.pageSha256)}; renders of different page versions are not comparable`,
    );
  return val(domRenderValue(s));
}

function activeDevice(c: CaptureDoc) {
  const g = c.metadata?.gpu;
  const devs = c.systemInfo?.devices ?? [];
  return (
    devs.find(
      (d) =>
        g &&
        d.vendorId === Number.parseInt(String(g.pciVendor), 16) &&
        d.deviceId === Number.parseInt(String(g.pciDevice), 16),
    ) ?? devs[0]
  );
}

/** Value a capture shows for a dataset field path (`b` is the path without its `@browser` scope). */
export function extract(c: CaptureDoc, b: string, expected?: unknown): Extracted {
  if (readsProbes(b) && !hasProbeSections(c)) return nc(NO_PROBES);
  const L = c.browserCapture?.layers ?? {};
  const A = L.A ?? {};
  const md = c.metadata ?? {};
  const sys = c.systemInfo ?? {};
  const gl = (t: 'webgl1' | 'webgl2') => (A[t]?.available ? (A[t] ?? null) : null);
  const both = (k: (g: NonNullable<ReturnType<typeof gl>>) => unknown): Extracted => {
    const g2 = gl('webgl2');
    const g1 = gl('webgl1');
    if (!g2 && !g1) return miss('no WebGL context in capture');
    const v2 = g2 ? k(g2) : undefined;
    const v1 = g1 ? k(g1) : undefined;
    if (g2 && g1 && !same(v2, v1)) return { value: v2, conflict: `WebGL 1 reports ${JSON.stringify(v1)}` };
    return val(v2 ?? v1);
  };
  const W = A.webgpu;
  const def = W?.default?.available ? W.default : null;
  switch (b) {
    case 'identity.pci':
      return md.gpu?.pciVendor
        ? val({ vendor: lc(md.gpu.pciVendor), device: lc(md.gpu.pciDevice) })
        : miss('metadata.gpu absent');
    case 'identity.driverVersion':
      return val(md.gpu?.driverVersion);
    case 'identity.pci.subSys':
      return val(md.gpu?.subSysId);
    case 'identity.pci.revision':
      return val(md.gpu?.revision);
    case 'identity.adapterDescription':
      return val(activeDevice(c)?.deviceString);
    case 'identity.webgl.unmaskedVendor':
      return both((g) => g.unmaskedVendor);
    case 'identity.webgl.unmaskedRenderer':
      return both((g) => g.unmaskedRenderer);
    case 'identity.webgl.maskedVendorRenderer':
      return both((g) => [g.vendor, g.renderer]);
    case 'decisions.nonWebglRendererString':
      return val(sys.auxAttributes?.glRenderer);
    case 'decisions.driverBugWorkarounds':
      return val(sys.driverBugWorkarounds);
    case 'decisions.featureStatus':
      return val(sys.featureStatus);
    case 'decisions.skiaBackend':
      return val(md.backend?.skiaBackendType ?? sys.auxAttributes?.skiaBackendType);
    case 'decisions.glImplementationParts':
      return val(md.backend?.glImplementationParts ?? sys.auxAttributes?.glImplementationParts);
    case 'webgpu.features':
      return def ? val(def.features) : miss('no WebGPU adapter in capture');
    case 'webgpu.wgslLanguageFeatures':
      return val(W?.wgslLanguageFeatures, true);
    case 'webgpu.preferredCanvasFormat':
      return val(W?.preferredCanvasFormat, true);
    case 'webgpu.compatibilityAdapter':
      return W
        ? val({ available: W.compatibility?.available, features: W.compatibility?.features?.length })
        : miss('no WebGPU section');
    case 'webgpu.powerPreferenceSameAdapter':
      return W?.lowPower?.info && W?.highPerformance?.info
        ? val(same(W.lowPower.info, W.highPerformance.info))
        : miss('low-power or high-performance adapter absent');
    case 'webgpu.adapterInfo.vendorArchitecture.observed':
      return def ? val([def.info?.vendor, def.info?.architecture]) : miss('no WebGPU adapter in capture');
    case 'media.systemInfoVideoDecoding':
      return val(sys.videoDecoding);
    case 'media.hwDecode':
      return nc(
        'no page-visible equivalent of the decode table; needs the media.hwdecode-* enforcement probes (COMPARE.md)',
      );
    case 'numerics.webgpu.filterWeights':
      return val(L.B?.webgpuFilterWeights);
    default:
      break;
  }
  let m = b.match(/^(webgl[12])\.(version|extensions|precision|contextAttributes|renderbufferSampleCounts)$/);
  if (m) {
    const api = m[1] as 'webgl1' | 'webgl2';
    const g = gl(api);
    if (!g) return miss(`no ${api} context in capture`);
    const key = m[2] as 'version' | 'extensions' | 'precision' | 'contextAttributes' | 'renderbufferSampleCounts';
    return val(key === 'version' ? [g.version, g.shadingLanguageVersion] : g[key]);
  }
  m = b.match(/^(webgl[12])\.params\.(.+)$/);
  if (m) {
    const api = m[1] as 'webgl1' | 'webgl2';
    const g = gl(api);
    if (!g) return miss(`no ${api} context in capture`);
    return val(g.params?.[m[2] as string]);
  }
  m = b.match(/^webgpu\.adapterInfo\.(.+)$/);
  if (m) return def ? val(def.info?.[m[1] as string]) : miss('no WebGPU adapter in capture');
  m = b.match(/^webgpu\.limits\.(.+)$/);
  if (m) return def ? val(def.limits?.[m[1] as string]) : miss('no WebGPU adapter in capture');
  m = b.match(/^numerics\.(webgpu|webgl)\.special$/);
  if (m) return val(L.B?.[m[1] as 'webgpu' | 'webgl']?.special);
  m = b.match(/^numerics\.(webgpu|webgl)\.(.+)\.perRange$/);
  if (m) {
    // kit 0.2.x per-range statistics (build-records.mjs numerics.<api>.<fn>.perRange): the function entry carries
    // ranges[]; outputSha256 covers the same corpus as kit 0.1.0, so the hash decides like the other numerics
    const api = m[1] as 'webgpu' | 'webgl';
    const fn = m[2];
    const r = L.B?.[api]?.functions?.find((x) => x.function === fn);
    if (!r) return miss(`numerics.${api} has no ${fn}`);
    if (!r.ranges)
      return nc(`kit version differs: numerics.${api}.${fn} in this capture has no per-range statistics (kit 0.1.0)`);
    return val({
      outputSha256: r.outputSha256,
      bitExactVsCorrectlyRounded: r.bitExactVsCorrectlyRounded,
      inDomain: r.inDomain,
      nanInDomain: r.nanInDomain,
    });
  }
  m = b.match(/^numerics\.(webgpu|webgl)\.(.+)$/);
  if (m) {
    const api = m[1] as 'webgpu' | 'webgl';
    const r = L.B?.[api]?.functions?.find((x) => x.function === m?.[2]);
    return r
      ? val({
          outputSha256: r.outputSha256,
          bitExactVsCorrectlyRounded: r.bitExactVsCorrectlyRounded,
          inDomain: r.inDomain,
        })
      : miss(`numerics.${api} has no ${m[2]}`);
  }
  const dom = domRenderKey(b);
  if (dom) return extractDomRender(c, dom, expected);
  m = b.match(/^render\.(.+)$/);
  if (m) {
    const name = m[1];
    // kit 0.2.x scenes are keyed scene + variantId unless they are the kit-v0 implementation (build-records.mjs
    // sceneKey()); a key no scene carries falls back to the plain scene id
    const all = L.pixels?.scenes ?? [];
    const keyed = all.filter((s) => pixelSceneKey(s) === b);
    const scenes = keyed.length ? keyed : all.filter((s) => s.scene === name);
    if (!scenes.length) return miss(`scene ${name} not rendered`);
    const ev = isPlainObject(expected) ? expected.variant : undefined;
    const s =
      scenes.find((x) => x.variant === ev) ?? (ev === undefined && scenes.length === 1 ? (scenes[0] ?? null) : null);
    if (!s)
      return nc(
        `kit variant differs: expected "${String(ev)}", capture has ${scenes.map((x) => `"${String(x.variant)}"`).join(', ')}`,
      );
    return val({ rgbaSha256: s.rgbaSha256, width: s.width, height: s.height, variant: s.variant });
  }
  const perf = PERF[b];
  if (perf) return val(perf(L.D));
  m = b.match(/^media\.(decodingInfo|encodingInfo|videoDecoderConfig|videoEncoderConfig)$/);
  if (m) return val(L.E?.[m[1] as string]);
  if (b.startsWith('spec.')) return nc('public spec-sheet fact; not observable from a browser session');
  if (b.startsWith('native.'))
    return nc('host-native measurement (nvidia-smi, vulkaninfo); never emulated by the browser');
  return nc('no capture mapping for this field path (compare.mjs extract())');
}

// ---------------------------------------------------------------------------------------------------------------
// comparison of one field
// ---------------------------------------------------------------------------------------------------------------

/** Classification of one value, before gating (the `metric`, `status` and evidence keys of a field result). */
export interface ValueComparison {
  metric: Metric;
  status?: FieldStatus;
  limitClass?: LimitClass;
  reason?: string;
  hostKept?: true;
  jaccard?: number;
  missingItems?: unknown[];
  extraItems?: unknown[];
  orderDiffers?: true;
  differingKeys?: string[];
  expectedHash?: string;
  actualHash?: string | null;
  relativeError?: number;
  details?: { hostDependentDiffs: string[] };
}

export interface SetDiff {
  missingItems: unknown[];
  extraItems: unknown[];
  jaccard: number;
  orderDiffers: boolean;
}

/** Set difference by canonical JSON, with the Jaccard similarity |E ∩ A| / |E ∪ A| (1 for two empty sets). */
export function setDiff(e: readonly unknown[], a: readonly unknown[]): SetDiff {
  const ek = e.map(canon);
  const ak = a.map(canon);
  const es = new Set(ek);
  const as = new Set(ak);
  const missingItems = [...es]
    .filter((x) => !as.has(x))
    .sort()
    .map((x) => JSON.parse(x) as unknown);
  const extraItems = [...as]
    .filter((x) => !es.has(x))
    .sort()
    .map((x) => JSON.parse(x) as unknown);
  const inter = [...es].filter((x) => as.has(x)).length;
  const uni = new Set([...es, ...as]).size;
  return {
    missingItems,
    extraItems,
    jaccard: uni ? inter / uni : 1,
    orderDiffers: !missingItems.length && !extraItems.length && canon(ek) !== canon(ak),
  };
}

function cmpLimit(cls: LimitClass, e: unknown, a: unknown): FieldStatus {
  const ea: unknown[] = ([] as unknown[]).concat(e);
  const aa: unknown[] = ([] as unknown[]).concat(a);
  if (ea.length !== aa.length || aa.some((x) => typeof x !== 'number') || ea.some((x) => typeof x !== 'number'))
    return 'mismatch';
  if (same(ea, aa)) return 'match';
  const better = (x: number, y: number) => (cls === 'max' ? x > y : x < y);
  return (aa as number[]).every((x, i) => !better(x, ea[i] as number)) ? 'lower' : 'mismatch';
}

const get = (o: unknown, k: string): unknown => (isPlainObject(o) ? o[k] : undefined);
const project = (o: unknown, keys: readonly string[]): PlainObject =>
  Object.fromEntries(keys.map((k) => [k, get(o, k)]));
const DOM_RENDER_PROPS = ['dpr', 'fonts', 'gpuPath', 'height', 'width'] as const;
const keysOf = (o: unknown): string[] => (isPlainObject(o) ? Object.keys(o) : []);
function differingKeys(e: unknown, a: unknown): string[] {
  return [...new Set([...keysOf(e), ...keysOf(a)])].filter((k) => !same(get(e, k), get(a, k))).sort();
}
const setExtras = (d: SetDiff): Partial<ValueComparison> => ({
  ...(d.missingItems.length ? { missingItems: d.missingItems } : {}),
  ...(d.extraItems.length ? { extraItems: d.extraItems } : {}),
});

/**
 * Classifies one expected value `e` against the captured value `a` for the dataset path `b` (scope removed).
 * Layer D values get `relativeError` and no status; the caller applies the tolerance.
 */
export function compareValue(b: string, e: unknown, a: unknown): ValueComparison {
  const cls = limitClass(b);
  if (cls === 'host') {
    if (same(e, a)) return { metric: 'exact', status: 'match' };
    return {
      metric: 'exact',
      status: 'not-comparable',
      reason: 'not overridden by the patches; the host value stays by design (PLAN §2.2)',
      hostKept: true,
    };
  }
  if (cls) return { metric: 'limit', limitClass: cls, status: cmpLimit(cls, e, a) };
  if (b === 'identity.pci') {
    const alternates = get(e, 'alternates');
    const ok =
      lc(get(e, 'vendor')) === lc(get(a, 'vendor')) &&
      (lc(get(e, 'device')) === lc(get(a, 'device')) ||
        (Array.isArray(alternates) ? alternates : []).map(lc).includes(lc(get(a, 'device'))));
    return {
      metric: 'exact',
      status: ok ? 'match' : 'mismatch',
      ...(ok ? {} : { differingKeys: differingKeys(project(e, ['vendor', 'device']), a) }),
    };
  }
  if (/^identity\.pci\.(subSys|revision)$/.test(b))
    return { metric: 'exact', status: toNum(e) === toNum(a) ? 'match' : 'mismatch' };
  if (LOWERABLE_SETS.test(b) || PLAIN_SETS.test(b)) {
    if (!Array.isArray(a)) return { metric: 'set', status: 'mismatch', reason: 'capture value is not a list' };
    const d = setDiff(Array.isArray(e) ? e : [], a);
    const status: FieldStatus =
      !d.missingItems.length && !d.extraItems.length
        ? 'match'
        : !d.extraItems.length && LOWERABLE_SETS.test(b)
          ? 'lower'
          : 'mismatch';
    return {
      metric: 'set',
      status,
      jaccard: round(d.jaccard),
      ...setExtras(d),
      ...(d.orderDiffers ? { orderDiffers: true as const } : {}),
    };
  }
  if (b === 'webgl2.renderbufferSampleCounts') {
    const pairs = (o: unknown) =>
      Object.entries(isPlainObject(o) ? o : {}).flatMap(([f, l]) =>
        (Array.isArray(l) ? l : []).map((n) => `${f}:${String(n)}`),
      );
    const d = setDiff(pairs(e), pairs(a));
    const status: FieldStatus =
      !d.missingItems.length && !d.extraItems.length ? 'match' : !d.extraItems.length ? 'lower' : 'mismatch';
    return { metric: 'set', status, jaccard: round(d.jaccard), ...setExtras(d) };
  }
  if (/^webgl[12]\.precision$/.test(b)) {
    const keys = differingKeys(e, a);
    if (!keys.length) return { metric: 'limit', limitClass: 'max', status: 'match' };
    const lower = keys.every(
      (k) => Array.isArray(get(a, k)) && Array.isArray(get(e, k)) && cmpLimit('max', get(e, k), get(a, k)) === 'lower',
    );
    return { metric: 'limit', limitClass: 'max', status: lower ? 'lower' : 'mismatch', differingKeys: keys };
  }
  if (/^numerics\.(webgpu|webgl)\.(special|filterWeights)$/.test(b)) {
    const keys = keysOf(e).sort();
    const pa = project(a, keys);
    const ok = same(e, pa);
    return {
      metric: 'hash',
      status: ok ? 'match' : 'mismatch',
      ...(ok
        ? {}
        : { differingKeys: differingKeys(e, pa), expectedHash: sha256(canon(e)), actualHash: sha256(canon(pa)) }),
    };
  }
  if (b.startsWith('numerics.')) {
    const eh = get(e, 'outputSha256');
    if (!eh) return { metric: 'hash', status: 'not-comparable', reason: 'expected value carries no outputSha256' };
    const ah = get(a, 'outputSha256');
    return {
      metric: 'hash',
      status: eh === ah ? 'match' : 'mismatch',
      expectedHash: eh as string,
      ...(ah === undefined ? {} : { actualHash: ah as string | null }),
    };
  }
  if (domRenderKey(b)) {
    // hash equality; on a mismatch, differingKeys names the render properties that also differ (platform fonts,
    // screenshot size), which usually explain it
    const eh = get(e, 'rgbaSha256');
    const ah = get(a, 'rgbaSha256');
    const ok = eh === ah;
    const keys = ok ? [] : differingKeys(project(e, DOM_RENDER_PROPS), project(a, DOM_RENDER_PROPS));
    return {
      metric: 'hash',
      status: ok ? 'match' : 'mismatch',
      ...(eh === undefined ? {} : { expectedHash: eh as string }),
      ...(ah === undefined ? {} : { actualHash: ah as string | null }),
      ...(keys.length ? { differingKeys: keys } : {}),
      ...(keys.includes('fonts') ? { reason: 'platform fonts differ: text pixels follow the host fonts' } : {}),
    };
  }
  if (b.startsWith('render.')) {
    const eh = get(e, 'rgbaSha256');
    const ah = get(a, 'rgbaSha256');
    return {
      metric: 'hash',
      status: eh === ah ? 'match' : 'mismatch',
      ...(eh === undefined ? {} : { expectedHash: eh as string }),
      ...(ah === undefined ? {} : { actualHash: ah as string | null }),
    };
  }
  if (b.startsWith('perf.')) {
    if (typeof a !== 'number' || typeof e !== 'number' || e === 0)
      return { metric: 'relative-error', status: 'missing', reason: 'no numeric value' };
    return { metric: 'relative-error', relativeError: round(Math.abs(a - e) / Math.abs(e)) };
  }
  if (b === 'media.decodingInfo' || b === 'media.encodingInfo') {
    // supported (or the thrown error) is deterministic; smooth and powerEfficient depend on the host and the
    // media perf-history database, so they are reported in details and never decide the status.
    const det = (o: unknown) =>
      Object.fromEntries(
        Object.entries(isPlainObject(o) ? o : {}).map(([k, v]) => [
          k,
          isPlainObject(v) && 'error' in v ? { error: v.error } : { supported: get(v, 'supported') },
        ]),
      );
    const keys = differingKeys(det(e), det(a));
    const hostDep = [...new Set([...keysOf(e), ...keysOf(a)])]
      .filter(
        (k) =>
          !keys.includes(k) &&
          (get(get(e, k), 'smooth') !== get(get(a, k), 'smooth') ||
            get(get(e, k), 'powerEfficient') !== get(get(a, k), 'powerEfficient')),
      )
      .sort();
    return {
      metric: 'exact',
      status: keys.length ? 'mismatch' : 'match',
      ...(keys.length ? { differingKeys: keys } : {}),
      ...(hostDep.length ? { details: { hostDependentDiffs: hostDep } } : {}),
    };
  }
  if (e && a && typeof e === 'object' && typeof a === 'object' && !Array.isArray(e)) {
    const keys = differingKeys(e, a);
    return {
      metric: 'exact',
      status: keys.length ? 'mismatch' : 'match',
      ...(keys.length ? { differingKeys: keys } : {}),
    };
  }
  return { metric: 'exact', status: same(e, a) ? 'match' : 'mismatch' };
}
