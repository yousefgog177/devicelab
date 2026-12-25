/** Parses a PCI id given as a number or a hex string (`0x10de` or `10de`). */
export function parseId(v: number | string | undefined): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number') return v;
  const s = v.trim();
  const n = Number.parseInt(s.replace(/^0x/i, ''), 16);
  return Number.isNaN(n) ? undefined : n;
}

export function requireId(v: number | string | undefined, what: string): number {
  const n = parseId(v);
  if (n === undefined) throw new Error(`${what} is required (PCI id as 0x-hex string or number)`);
  return n;
}

/** gl::FmtHex: `0x` then 8 upper-case hex digits, zero padded. */
export const fmtHex8 = (n: number): string => `0x${(n >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
/** Lower-case 4-digit form used by the part files (`0x2c05`). */
export const fmtHex4 = (n: number): string => `0x${n.toString(16).padStart(4, '0')}`;

export const sortUnique = <T extends string>(xs: Iterable<T>): T[] => [...new Set(xs)].sort();

export const difference = <T>(a: readonly T[], b: readonly T[]): T[] => {
  const s = new Set(b);
  return a.filter((x) => !s.has(x));
};

export const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && difference(a, b).length === 0 && difference(b, a).length === 0;

export const deepEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
