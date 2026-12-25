/**
 * Provenance lookup on a resolved profile. A path without an entry inherits its nearest ancestor's chain; each
 * step then gets the provenance-map entry of its source that applies at the step's path (again the nearest
 * ancestor, plans/03 section 2). For a GPU value that entry carries the dataset label, confidence and rule.
 */
import type {
  Basis,
  ProvenanceChainStep,
  ProvenanceEntry,
  ProvenanceInfo,
  ProvenanceSource,
  ResolvedProfile,
} from '@devicelab/schema';
import { formatPath, isPrefix, type PathSegments, parsePath } from './paths.js';

interface ParsedMap {
  entries: { segs: string[]; key: string; entry: ProvenanceEntry }[];
}

const mapCache = new WeakMap<ProvenanceSource, ParsedMap>();

function parsedMap(source: ProvenanceSource): ParsedMap {
  let m = mapCache.get(source);
  if (!m) {
    m = {
      entries: Object.entries(source.provenance ?? {})
        .map(([key, entry]) => ({ key, entry, segs: parsePath(key) }))
        // Longest first, so the first prefix match is the nearest ancestor.
        .sort((a, b) => b.segs.length - a.segs.length),
    };
    mapCache.set(source, m);
  }
  return m;
}

/** The entry of a source's provenance map that applies at `segs` (exact or nearest ancestor). */
export function entryAt(
  source: ProvenanceSource,
  segs: PathSegments,
): { key: string; entry: ProvenanceEntry } | undefined {
  for (const e of parsedMap(source).entries) if (isPrefix(e.segs, segs)) return { key: e.key, entry: e.entry };
  return undefined;
}

/** Provenance of one profile path, or undefined when nothing in the resolution wrote it or any ancestor. */
export function provenanceAt(resolved: ResolvedProfile, path: string | PathSegments): ProvenanceInfo | undefined {
  const segs = typeof path === 'string' ? parsePath(path) : [...path];
  for (let d = segs.length; d >= 0; d--) {
    const at = formatPath(segs.slice(0, d));
    const chain = resolved.provenance[at];
    if (!chain) continue;
    const rest = segs.slice(d);
    return {
      path: formatPath(segs),
      recordedAt: at,
      inherited: rest.length > 0,
      chain: chain.map((step): ProvenanceChainStep => {
        const stepSegs = [...parsePath(step.path), ...rest];
        const source = resolved.sources[step.source];
        const out: ProvenanceChainStep = { ...step, path: formatPath(stepSegs), label: source?.label ?? step.source };
        if (source?.file !== undefined) out.file = source.file;
        if (source) {
          const hit = entryAt(source, stepSegs);
          if (hit) {
            out.entryPath = hit.key;
            out.entry = hit.entry;
          }
        }
        return out;
      }),
    };
  }
  return undefined;
}

/** Renders a chain as `profile x <- part gpu/y v1 (data.webgl2.d3d11, measured 0.9)`. */
export function formatChain(info: ProvenanceInfo): string {
  return info.chain
    .map((s) => {
      const label = s.entry && 'provenance' in s.entry ? `, ${s.entry.provenance} ${s.entry.confidence.score}` : '';
      return `${s.label} (${s.path}${label})`;
    })
    .join(' <- ');
}

/** The report basis of a profile path, with the label of the layer that supplied the value. */
export interface BasisInfo {
  basis: Basis;
  /** The layer label (`part gpu/nvidia-rtx-5070-ti v1`). */
  source?: string;
}

const LABELS = ['inferred', 'public', 'measured'] as const;

/**
 * ADR 0010 section 5: the basis of a profile value. It is the dataset label of the labelled provenance entry that
 * applies (`measured`, `public`, `inferred`); for a whole subtree without its own entry (`gpu.webgl`), the weakest
 * label below it; `authored` for a value written without a labelled record (hand-written values, built-in defaults
 * and derived values); `none` when nothing in the resolution wrote the path.
 */
export function basisInfoAt(resolved: ResolvedProfile, path: string | PathSegments): BasisInfo {
  let info: ProvenanceInfo | undefined;
  try {
    info = provenanceAt(resolved, path);
  } catch {
    return { basis: 'none' };
  }
  const step = info?.chain[0];
  if (!info || !step) return { basis: 'none' };
  if (step.entry && 'provenance' in step.entry) return { basis: step.entry.provenance, source: step.label };
  const prefix = `${step.path}.`;
  const below = new Set(
    Object.entries(resolved.sources[step.source]?.provenance ?? {})
      .filter(([k]) => k.startsWith(prefix))
      .map(([, e]) => ('provenance' in e ? e.provenance : undefined)),
  );
  const weakest = LABELS.find((l) => below.has(l));
  return { basis: weakest ?? 'authored', source: step.label };
}

/** {@link basisInfoAt} without the source label. */
export function basisAt(resolved: ResolvedProfile, path: string | PathSegments): Basis {
  return basisInfoAt(resolved, path).basis;
}
