/**
 * Deterministic JSON: recursively sorted object keys, two-space indent and a trailing newline, so a re-run over the
 * same inputs writes byte-identical files (research/conventions.md "Output is sorted and stable").
 */
import { createHash } from 'node:crypto';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** Returns a copy of `value` whose object keys are sorted at every depth. `undefined` members are dropped. */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => sortKeysDeep(v));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeysDeep(v);
    }
    return out;
  }
  return value;
}

/** JSON with sorted keys at every depth. */
export function stableStringify(value: unknown, indent = 2): string {
  return JSON.stringify(sortKeysDeep(value), null, indent);
}

/** SHA-256 (hex) of the stable JSON form of `value`. */
export function sha256Of(value: unknown): string {
  return createHash('sha256').update(stableStringify(value, 0)).digest('hex');
}

/** Deep structural equality on JSON-like values (key order ignored). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a, 0) === stableStringify(b, 0);
}

/** Splits a dotted record path (`cacheKB.l3`) into segments. Keys never contain dots (part provenance keys forbid them). */
export function splitPath(path: string): string[] {
  return path.split('.').filter((s) => s.length > 0);
}

/** Reads a dotted path from a JSON-like value. */
export function getPath(root: unknown, path: string | readonly string[]): unknown {
  let cur: unknown = root;
  for (const seg of typeof path === 'string' ? splitPath(path) : path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Sets a dotted path, creating intermediate objects. Throws when a segment is already a non-object value. */
export function setPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const segs = splitPath(path);
  if (segs.length === 0) throw new Error('setPath: empty path');
  let cur: Record<string, unknown> = root;
  for (const seg of segs.slice(0, -1)) {
    const next = cur[seg];
    if (next === undefined) {
      const created: Record<string, unknown> = {};
      cur[seg] = created;
      cur = created;
    } else if (next !== null && typeof next === 'object' && !Array.isArray(next)) {
      cur = next as Record<string, unknown>;
    } else {
      throw new Error(`setPath: ${path} crosses a non-object value at "${seg}"`);
    }
  }
  const last = segs[segs.length - 1] as string;
  if (cur[last] !== undefined) throw new Error(`setPath: ${path} is set twice`);
  cur[last] = value;
}

/** Every leaf path of a JSON-like object (arrays are leaves: they are replaced whole, plans/03 section 3). */
export function leafPaths(root: unknown, prefix: readonly string[] = []): string[][] {
  if (root === null || typeof root !== 'object' || Array.isArray(root)) return [prefix.slice()];
  const out: string[][] = [];
  for (const key of Object.keys(root).sort()) {
    out.push(...leafPaths((root as Record<string, unknown>)[key], [...prefix, key]));
  }
  return out;
}

/** Locale-independent string order (code units), for output that must not depend on the host's locale. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
