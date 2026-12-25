/**
 * Values compared across submissions. Keys follow the GPU dataset record field names
 * (research/gpu-dataset/records/*.json) so they can be checked against owner and rental anchors:
 *
 *   categorical  identity.webgl.*, webgl1|webgl2.{version,extensions,params.*,precision,contextAttributes,
 *                renderbufferSampleCounts}, webgpu.{adapterInfo.*,features,limits.*,wgslLanguageFeatures,
 *                preferredCanvasFormat} (default adapter), numerics.<api>.<fn> (output hash), numerics.<api>.special,
 *                numerics.webgpu.filterWeights, render.<scene>[.<variantId>] (RGBA hash), media.<answer> leaves,
 *                decisions.driverBugWorkarounds
 *   perf         perf.webgpu.fmaChainGflops, perf.webgpu.copyBandwidthGBs, perf.webgl.blendFillGpixs,
 *                perf.webgl.drawCallUs, perf.webgl.shaderCompileMs, suffixed @kit<major.minor> because kit 0.1 and
 *                0.2 perf protocols are never mixed (phase0-plan.md section 4.1a)
 */
import { hashJson, isRecord } from './util.js';

export type FieldValue = { kind: 'categorical'; value: unknown; hash: string } | { kind: 'perf'; value: number };

const cat = (value: unknown): FieldValue => ({ kind: 'categorical', value, hash: hashJson(value) });

// biome-ignore lint/suspicious/noExplicitAny: layer D is free-form kit output, read defensively
type Loose = Record<string, any>;

const PERF: [string, (d: Loose) => unknown][] = [
  [
    'perf.webgpu.fmaChainGflops',
    (d) => d.webgpu?.fmaThroughput?.gflopsTimestamp ?? d.webgpu?.fmaThroughput?.gflopsWall,
  ],
  ['perf.webgpu.copyBandwidthGBs', (d) => d.webgpu?.copyBandwidth?.gbps],
  ['perf.webgl.blendFillGpixs', (d) => d.webgl?.blendFillRate?.gpixps],
  ['perf.webgl.drawCallUs', (d) => d.webgl?.drawCallOverhead?.usPerDraw],
  ['perf.webgl.shaderCompileMs', (d) => d.webgl?.shaderCompileLink?.medianMs],
];

/** Base key of a field (perf protocol suffix removed). */
export const baseKey = (k: string): string => k.replace(/@kit\d+\.\d+$/, '');

export function extractFields(capture: Record<string, unknown>): Map<string, FieldValue> {
  const out = new Map<string, FieldValue>();
  const bc = isRecord(capture.browserCapture) ? capture.browserCapture : {};
  const L = isRecord(bc.layers) ? (bc.layers as Loose) : {};
  const A = L.A ?? {};

  for (const t of ['webgl2', 'webgl1'] as const) {
    const g = A[t];
    if (!isRecord(g) || g.available === false) continue;
    if (t === 'webgl2' || !isRecord(A.webgl2) || !A.webgl2.unmaskedRenderer) {
      if (g.unmaskedRenderer !== undefined) out.set('identity.webgl.unmaskedRenderer', cat(g.unmaskedRenderer));
      if (g.unmaskedVendor !== undefined) out.set('identity.webgl.unmaskedVendor', cat(g.unmaskedVendor));
    }
    // as in the dataset records: [version, shading language version]
    if (g.version !== undefined) out.set(`${t}.version`, cat([g.version, g.shadingLanguageVersion ?? null]));
    for (const k of ['extensions', 'precision', 'contextAttributes', 'renderbufferSampleCounts']) {
      if (g[k] !== undefined) out.set(`${t}.${k}`, cat(g[k]));
    }
    if (isRecord(g.params)) for (const [k, v] of Object.entries(g.params)) out.set(`${t}.params.${k}`, cat(v));
  }

  const W = A.webgpu ?? {};
  const def = W.default;
  if (isRecord(def) && def.available) {
    if (isRecord(def.info)) for (const [k, v] of Object.entries(def.info)) out.set(`webgpu.adapterInfo.${k}`, cat(v));
    if (def.features !== undefined) out.set('webgpu.features', cat(def.features));
    if (isRecord(def.limits)) for (const [k, v] of Object.entries(def.limits)) out.set(`webgpu.limits.${k}`, cat(v));
  }
  for (const k of ['wgslLanguageFeatures', 'preferredCanvasFormat'])
    if (W[k] !== undefined) out.set(`webgpu.${k}`, cat(W[k]));

  const B = L.B ?? {};
  for (const api of ['webgpu', 'webgl'] as const) {
    for (const f of Array.isArray(B[api]?.functions) ? B[api].functions : []) {
      if (isRecord(f) && typeof f.function === 'string' && typeof f.outputSha256 === 'string')
        out.set(`numerics.${api}.${f.function}`, cat(f.outputSha256));
    }
    if (isRecord(B[api]?.special)) out.set(`numerics.${api}.special`, cat(B[api].special));
  }
  const fw = B.webgpuFilterWeights;
  if (isRecord(fw))
    out.set(
      'numerics.webgpu.filterWeights',
      cat({ distinctWeights: fw.distinctWeights, impliedSubtexelBits: fw.impliedSubtexelBits, weights: fw.weights }),
    );

  for (const s of Array.isArray(L.pixels?.scenes) ? L.pixels.scenes : []) {
    if (isRecord(s) && typeof s.scene === 'string' && typeof s.rgbaSha256 === 'string') {
      out.set(`render.${s.scene}${typeof s.variantId === 'string' ? `.${s.variantId}` : ''}`, cat(s.rgbaSha256));
    }
  }

  const E = L.E;
  if (isRecord(E)) {
    const walk = (v: unknown, p: string, depth: number) => {
      if (isRecord(v) && depth < 3) for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`, depth + 1);
      else if (!(typeof v === 'string' && p.endsWith('.error'))) out.set(p, cat(v));
    };
    walk(E, 'media', 0);
  }

  const si = isRecord(capture.systemInfo) ? capture.systemInfo : undefined;
  if (si && Array.isArray(si.driverBugWorkarounds))
    out.set('decisions.driverBugWorkarounds', cat([...si.driverBugWorkarounds].sort()));

  const kitVersion = isRecord(capture.kit) && typeof capture.kit.version === 'string' ? capture.kit.version : '0.0.0';
  const protocol = kitVersion.split('.').slice(0, 2).join('.');
  const D = L.D;
  if (isRecord(D)) {
    for (const [key, get] of PERF) {
      const v = get(D);
      if (typeof v === 'number' && Number.isFinite(v) && v > 0)
        out.set(`${key}@kit${protocol}`, { kind: 'perf', value: v });
    }
  }
  return out;
}

/** The comparable form of an anchor record value for a field key (hashes for numerics and renders). */
export function anchorComparable(key: string, value: unknown): unknown {
  if (/^numerics\.(webgpu|webgl)\.[A-Za-z0-9]+$/.test(key) && !key.endsWith('.special') && isRecord(value))
    return value.outputSha256;
  if (key.startsWith('render.') && isRecord(value)) return value.rgbaSha256;
  return value;
}
