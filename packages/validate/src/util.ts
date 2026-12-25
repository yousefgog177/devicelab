/**
 * Small deterministic helpers shared by the comparators and scorers. They reproduce the helpers of
 * tools/collectors/gpu-dataset/compare.mjs exactly (canonical JSON, 4-decimal rounding, value display cap), so the
 * TypeScript port gives byte-identical classifications.
 */
import { createHash } from 'node:crypto';

export type PlainObject = Record<string, unknown>;

export const isPlainObject = (v: unknown): v is PlainObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep copy with object keys sorted (arrays keep their order). */
export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isPlainObject(v)) {
    const out: PlainObject = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

/** Canonical JSON (sorted keys). `undefined` stays `undefined`, as with JSON.stringify. */
export const canon = (v: unknown): string => JSON.stringify(sortKeys(v));
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
/** Deep equality through canonical JSON. */
export const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);

/** Rounds to `d` decimals the way compare.mjs does (`+x.toFixed(d)`); non-finite values pass through. */
export function round(x: number, d = 4): number {
  return Number.isFinite(x) ? +x.toFixed(d) : x;
}

/** Bytes of canonical JSON above which a reported value is replaced by its hash. */
export const VALUE_CAP = 4096;

/** A value as shown in a report: itself (keys sorted), or `{sha256, bytes}` when its canonical JSON exceeds 4 KiB. */
export function display(v: unknown): unknown {
  if (v === undefined) return undefined;
  const s = canon(v);
  return s.length > VALUE_CAP ? { sha256: sha256(s), bytes: s.length } : sortKeys(v);
}

export const lc = <T>(s: T): T => (typeof s === 'string' ? (s.toLowerCase() as T) : s);

/** Number from a number, a `0x` hex string or a decimal string; anything else is returned unchanged. */
export function toNum(v: unknown): unknown {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v)) return Number.parseInt(v, 16);
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return v;
}

export const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `T` with every property that may be `undefined` turned into an optional property without `undefined`. */
export type Compact<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

/** Removes keys whose value is `undefined` (for exactOptionalPropertyTypes-friendly object building). */
export function compact<T extends object>(o: T): Compact<T> {
  const out: PlainObject = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as Compact<T>;
}
