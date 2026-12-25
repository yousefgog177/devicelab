/**
 * A resolved devicelab profile (from @devicelab/profiles) as the GPU field set the comparison checks.
 *
 * The resolved `gpu` section holds part data (research/schemas/gpu-dataset-part.schema.json `data`) with the profile's
 * own overrides merged on top. This module maps that data back to dataset field paths: the inverse of
 * tools/collectors/gpu-dataset/build-parts.mjs `mapField()`. Labels and confidences come from the provenance chain of
 * each value (the part's dataset entry), and are dropped when a profile layer overrides the part value.
 */
import { provenanceAt } from '@devicelab/profiles';
import type { ResolvedProfile } from '@devicelab/schema';
import { compact, isPlainObject, type PlainObject, same } from '../util.js';
import type { GpuCompareProfile, GpuFieldMeta, ProvenanceLabel } from './types.js';

/** Browser names the part format uses as per-browser keys under `video.<name>` (build-parts.mjs FAMILY). */
export const PART_BROWSER_KEYS = new Set(['chrome', 'edge', 'brave', 'chromium', 'opera', 'firefox', 'safari']);
const WEBGL_NAMED = new Set(['extensions', 'precision', 'contextAttributes', 'renderbufferSampleCounts']);

export interface GpuProfileOptions {
  /** ANGLE backend whose WebGL data, identity strings and decisions apply. Default: `gpu.backend`, else the only one. */
  backend?: string;
  /** Browser engine family for identity strings and WebGPU data. Default: `browser.family`, else the only one. */
  family?: string;
  /** Dawn backend (`d3d12`); default: the `validFor.backend` of the WebGPU dataset entries. */
  webgpuBackend?: string;
  /** Dataset record id; default: the record the part's provenance entries name. */
  recordId?: string;
  /** Keep the per-browser media values of every browser in the part (default), or only the profile's browser. */
  mediaBrowsers?: 'all' | 'profile';
}

/** One dataset field derived from profile data, with the profile paths it came from. */
export interface DerivedGpuField {
  field: string;
  value: unknown;
  from: string[];
}

const onlyKey = (o: unknown): string | undefined => {
  const ks = isPlainObject(o) ? Object.keys(o) : [];
  return ks.length === 1 ? ks[0] : undefined;
};

/**
 * Maps a resolved `gpu` section to dataset fields (`webgl2.params.MAX_SAMPLES`, `identity.webgl.maskedVendorRenderer`,
 * `media.encodingInfo@edge`...). Pure: no provenance lookup.
 */
export function gpuSectionToFields(
  gpu: PlainObject,
  ctx: {
    backend: string | undefined;
    family: string | undefined;
    browser?: string | undefined;
    mediaBrowsers?: 'all' | 'profile';
  },
): DerivedGpuField[] {
  const out: DerivedGpuField[] = [];
  const push = (field: string, value: unknown, ...from: string[]) => {
    if (value !== undefined) out.push({ field, value, from });
  };
  const { backend, family } = ctx;
  if (isPlainObject(gpu.pci)) push('identity.pci', { vendor: gpu.pci.vendor, device: gpu.pci.device }, 'gpu.pci');

  const ident = family && backend ? (gpu.identity as PlainObject | undefined)?.webgl : undefined;
  const id =
    isPlainObject(ident) && family && backend ? (ident[family] as PlainObject | undefined)?.[backend] : undefined;
  if (isPlainObject(id)) {
    const base = `gpu.identity.webgl.${family}.${backend}`;
    push('identity.webgl.unmaskedVendor', id.unmaskedVendor, `${base}.unmaskedVendor`);
    push('identity.webgl.unmaskedRenderer', id.unmaskedRenderer, `${base}.unmaskedRenderer`);
    if (id.vendor !== undefined && id.renderer !== undefined)
      push('identity.webgl.maskedVendorRenderer', [id.vendor, id.renderer], `${base}.vendor`, `${base}.renderer`);
  }

  for (const [sec, api] of [
    ['webgl', 'webgl1'],
    ['webgl2', 'webgl2'],
  ] as const) {
    const data = backend && isPlainObject(gpu[sec]) ? (gpu[sec] as PlainObject)[backend] : undefined;
    if (!isPlainObject(data)) continue;
    const base = `gpu.${sec}.${backend}`;
    for (const k of Object.keys(data).sort()) {
      const v = data[k];
      if (k === 'version') {
        if (isPlainObject(v)) push(`${api}.version`, [v.version, v.shadingLanguageVersion], `${base}.version`);
      } else if (WEBGL_NAMED.has(k)) push(`${api}.${k}`, v, `${base}.${k}`);
      else push(`${api}.params.${k}`, v, `${base}.${k}`);
    }
  }

  const wg = family && isPlainObject(gpu.webgpu) ? gpu.webgpu[family] : undefined;
  if (isPlainObject(wg)) {
    const base = `gpu.webgpu.${family}`;
    for (const k of Object.keys(wg).sort()) {
      const v = wg[k];
      if ((k === 'adapterInfo' || k === 'limits') && isPlainObject(v)) {
        for (const kk of Object.keys(v).sort()) push(`webgpu.${k}.${kk}`, v[kk], `${base}.${k}.${kk}`);
      } else push(`webgpu.${k}`, v, `${base}.${k}`);
    }
  }

  const dec = backend && isPlainObject(gpu.decisions) ? gpu.decisions[backend] : undefined;
  if (isPlainObject(dec))
    for (const k of Object.keys(dec).sort()) push(`decisions.${k}`, dec[k], `gpu.decisions.${backend}.${k}`);

  if (isPlainObject(gpu.video)) {
    for (const name of Object.keys(gpu.video).sort()) {
      const v = gpu.video[name];
      const keys = isPlainObject(v) ? Object.keys(v) : [];
      const perBrowser = isPlainObject(v) && keys.length > 0 && keys.every((k) => PART_BROWSER_KEYS.has(k));
      if (!perBrowser) {
        push(`media.${name}`, v, `gpu.video.${name}`);
        continue;
      }
      for (const b of keys.sort()) {
        if (ctx.mediaBrowsers === 'profile' && ctx.browser && b !== ctx.browser) continue;
        push(`media.${name}@${b}`, (v as PlainObject)[b], `gpu.video.${name}.${b}`);
      }
    }
  }

  if (isPlainObject(gpu.specs))
    for (const k of Object.keys(gpu.specs).sort()) push(`spec.${k}`, gpu.specs[k], `gpu.specs.${k}`);
  return out;
}

interface LabelledEntry {
  record?: string;
  field?: string;
  provenance?: ProvenanceLabel;
  confidence?: { score?: number };
  method?: string;
  validFor?: { backend?: string[] };
}

/** Dataset entry behind a profile path, when the highest-precedence layer that wrote it is a part with a label. */
function datasetEntry(resolved: ResolvedProfile, path: string): LabelledEntry | undefined {
  const info = provenanceAt(resolved, path);
  const top = info?.chain[0];
  if (top?.layer !== 'part') return undefined;
  const e = top.entry as LabelledEntry | undefined;
  return e && 'provenance' in e ? e : undefined;
}

const RANK: Record<ProvenanceLabel, number> = { measured: 0, public: 1, inferred: 2 };

/**
 * Per-browser media fields that come from one multi-browser record field (`media.encodingInfo@brave+chrome`, split by
 * build-parts.mjs into `video.encodingInfo.brave` and `.chrome`) get that record key back when every browser it names
 * is present with an equal value, so a profile+record comparison does not check the same value twice.
 */
function mergeBrowserScopes(resolved: ResolvedProfile, derived: DerivedGpuField[]): DerivedGpuField[] {
  const groups = new Map<string, DerivedGpuField[]>();
  for (const d of derived) {
    if (!d.field.startsWith('media.') || !d.field.includes('@') || d.from.length !== 1) continue;
    const f = datasetEntry(resolved, d.from[0] as string)?.field;
    if (!f?.includes('+') || f.split('@')[0] !== d.field.split('@')[0]) continue;
    groups.set(f, [...(groups.get(f) ?? []), d]);
  }
  const replaced = new Set<DerivedGpuField>();
  const merged: DerivedGpuField[] = [];
  for (const [f, ds] of groups) {
    const want = (f.split('@')[1] ?? '').split('+').sort().join('+');
    const have = ds
      .map((d) => d.field.split('@')[1])
      .sort()
      .join('+');
    const first = ds[0] as DerivedGpuField;
    if (want !== have || !ds.every((d) => same(d.value, first.value))) continue;
    for (const d of ds) replaced.add(d);
    merged.push({ field: f, value: first.value, from: ds.flatMap((d) => d.from) });
  }
  return [...derived.filter((d) => !replaced.has(d)), ...merged];
}

/**
 * GPU profile in field-path form from a resolved profile (or a `Resolution`, which carries one in `.resolved`).
 *
 * ```ts
 * const res = await resolveProfile('example-win11-edge-rtx5070ti-1440p', { repository: 'profiles' });
 * const profile = gpuProfileFromResolved(res);
 * const report = compareCaptures({ captures, profile });
 * ```
 */
export function gpuProfileFromResolved(
  input: ResolvedProfile | { resolved: ResolvedProfile },
  options: GpuProfileOptions = {},
): GpuCompareProfile {
  const resolved = 'resolved' in input ? input.resolved : input;
  const value = resolved.value as PlainObject;
  const gpu = value.gpu;
  if (!isPlainObject(gpu)) throw new Error(`profile ${resolved.id} has no gpu section`);
  const browserSec = isPlainObject(value.browser) ? value.browser : {};
  const backend =
    options.backend ??
    (typeof gpu.backend === 'string' ? gpu.backend : undefined) ??
    onlyKey(gpu.webgl2) ??
    onlyKey(gpu.webgl) ??
    onlyKey(gpu.decisions);
  const family =
    options.family ??
    (typeof browserSec.family === 'string' ? browserSec.family : undefined) ??
    onlyKey(gpu.webgpu) ??
    onlyKey((gpu.identity as PlainObject | undefined)?.webgl);
  const browser = typeof browserSec.name === 'string' ? browserSec.name : undefined;

  const derived = mergeBrowserScopes(
    resolved,
    gpuSectionToFields(gpu, { backend, family, browser, mediaBrowsers: options.mediaBrowsers ?? 'all' }),
  );
  const fields: Record<string, unknown> = {};
  const meta: Record<string, GpuFieldMeta> = {};
  const records = new Map<string, number>();
  const webgpuBackends = new Map<string, number>();
  derived.sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
  for (const d of derived) {
    fields[d.field] = d.value;
    // A field built from several paths takes the weakest label and lowest confidence of its parts.
    let label: ProvenanceLabel | undefined;
    let conf: number | undefined;
    let method: string | undefined;
    let complete = true;
    for (const p of d.from) {
      const e = datasetEntry(resolved, p);
      if (!e?.provenance) {
        complete = false;
        continue;
      }
      if (label === undefined || RANK[e.provenance] > RANK[label]) label = e.provenance;
      const s = e.confidence?.score;
      if (typeof s === 'number') conf = conf === undefined ? s : Math.min(conf, s);
      method ??= e.method;
      const rec = e.record?.split('#')[1];
      if (rec) records.set(rec, (records.get(rec) ?? 0) + 1);
      if (d.field.startsWith('webgpu.'))
        for (const b of e.validFor?.backend ?? []) webgpuBackends.set(b, (webgpuBackends.get(b) ?? 0) + 1);
    }
    if (complete && label) meta[d.field] = compact({ provenance: label, confidence: conf, method });
  }
  const most = (m: Map<string, number>) =>
    [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
  const webgpu = options.webgpuBackend ?? most(webgpuBackends);
  const backends: Record<string, string> = {};
  if (backend) backends.webgl = backend;
  if (webgpu) backends.webgpu = webgpu;
  return {
    devicelabProfile: { id: resolved.id },
    gpu: {
      record: options.recordId ?? most(records) ?? null,
      backends: Object.keys(backends).length ? backends : null,
      fields,
      meta,
    },
  };
}
