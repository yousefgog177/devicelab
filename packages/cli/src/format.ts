/** Plain-text formatting for human-readable output: values, flattened objects and aligned tables. */

/** One value on one line, truncated to `max` characters. */
export function fmtValue(v: unknown, max = 100): string {
  const s =
    typeof v === 'string' ? JSON.stringify(v) : v === undefined ? 'undefined' : (JSON.stringify(v) ?? String(v));
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export interface FlattenOptions {
  /** Objects deeper than this (counted in path segments) are shown as `{N keys}`. Default unlimited. */
  maxDepth?: number;
  prefix?: string;
}

/** Leaf paths of an object: primitives and arrays are leaves; objects past `maxDepth` collapse to a marker. */
export function flatten(value: unknown, options: FlattenOptions = {}): [string, unknown][] {
  const out: [string, unknown][] = [];
  const maxDepth = options.maxDepth ?? Number.POSITIVE_INFINITY;
  const walk = (v: unknown, path: string, depth: number) => {
    if (isPlainObject(v)) {
      const keys = Object.keys(v);
      if (keys.length === 0) {
        out.push([path, {}]);
        return;
      }
      if (depth >= maxDepth && path !== '') {
        out.push([path, new Collapsed(keys.length)]);
        return;
      }
      for (const k of keys) walk(v[k], path === '' ? k : `${path}.${k}`, depth + 1);
      return;
    }
    out.push([path, v]);
  };
  const prefixDepth = options.prefix ? options.prefix.split('.').length : 0;
  walk(value, options.prefix ?? '', prefixDepth);
  return out;
}

/** Marker for an object collapsed by {@link flatten}. */
export class Collapsed {
  constructor(readonly keys: number) {}
  toString(): string {
    return `{${this.keys} keys}`;
  }
}

export const fmtLeaf = (v: unknown, max?: number): string => (v instanceof Collapsed ? v.toString() : fmtValue(v, max));

/** Aligned columns; the last column is not padded. */
export function table(rows: readonly (readonly string[])[], options: { indent?: string; gap?: string } = {}): string {
  const indent = options.indent ?? '  ';
  const gap = options.gap ?? '  ';
  const widths: number[] = [];
  for (const r of rows) {
    r.forEach((c, i) => {
      widths[i] = Math.max(widths[i] ?? 0, c.length);
    });
  }
  return rows
    .map(
      (r) =>
        indent +
        r
          .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
          .join(gap)
          .trimEnd(),
    )
    .join('\n');
}

export const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

/** The value at a dotted path of an object, or undefined. */
export function getPath(value: unknown, path: string): unknown {
  let cur = value;
  for (const seg of path.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}
