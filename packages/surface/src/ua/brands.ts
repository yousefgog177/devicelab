/**
 * Chromium's User-Agent Client Hints brand list and GREASE algorithm, ported from
 * `components/embedder_support/user_agent_utils.cc` at 159.0.8154.112 (research/browsers/ua-ch.json#ua-ch-algorithm):
 *
 * - `GetRandomOrder` lines 210-239, `ShuffleBrandList` 241-256
 * - `GenerateBrandVersionList` 504-533, `GetGreasedUserAgentBrandVersion` 535-552
 * - serialization: `third_party/blink/common/user_agent/user_agent_metadata.cc` 38-66 (RFC 8941 list)
 *
 * The constants equal ua-ch-algorithm `constants` (checked in test/ua.test.ts), and the port is compared with the
 * research collector's own port (`tools/collectors/ua-ch/brand-list.mjs`, verified against the 23 brand-list
 * assertions of `user_agent_utils_unittest.cc` at 159 and 161).
 */
import type { UaBrand } from '../types.js';

export const GREASEY_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'] as const;
export const GREASED_VERSIONS = ['8', '99', '24'] as const;

const ORDERS_3: readonly (readonly number[])[] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

/** The 24 permutations of 0..3 in the lexicographic order the source lists them. */
const ORDERS_4: readonly (readonly number[])[] = (() => {
  const out: number[][] = [];
  for (const a of [0, 1, 2, 3])
    for (const b of [0, 1, 2, 3])
      for (const c of [0, 1, 2, 3])
        for (const d of [0, 1, 2, 3]) if (new Set([a, b, c, d]).size === 4) out.push([a, b, c, d]);
  return out;
})();

export type BrandVersionType = 'major' | 'full';

function at<T>(list: readonly T[], i: number): T {
  const v = list[i];
  if (v === undefined) throw new RangeError(`index ${i} outside 0..${list.length - 1}`);
  return v;
}

export function getRandomOrder(seed: number, size: number): number[] {
  if (size < 2 || size > 4) throw new RangeError(`brand list size ${size} outside 2..4`);
  if (size === 2) return [seed % size, (seed + 1) % size];
  const orders = size === 3 ? ORDERS_3 : ORDERS_4;
  return [...at(orders, seed % orders.length)];
}

export function shuffleBrandList(list: readonly UaBrand[], seed: number): UaBrand[] {
  const order = getRandomOrder(seed, list.length);
  const out: UaBrand[] = new Array(list.length);
  order.forEach((target, i) => {
    out[target] = { ...at(list, i) };
  });
  return out;
}

export function greasedBrandVersion(seed: number, type: BrandVersionType): UaBrand {
  const c1 = at(GREASEY_CHARS, seed % GREASEY_CHARS.length);
  const c2 = at(GREASEY_CHARS, (seed + 1) % GREASEY_CHARS.length);
  const v = at(GREASED_VERSIONS, seed % GREASED_VERSIONS.length);
  return { brand: `Not${c1}A${c2}Brand`, version: type === 'full' ? `${v}.0.0.0` : v };
}

/**
 * `GenerateBrandVersionList(seed, brand, version, type, additional)`: `[GREASE, Chromium, brand?, additional?]`
 * shuffled by the fixed permutation table indexed by `seed % n!`. The seed is the major version.
 */
export function generateBrandVersionList(
  seed: number,
  brand: string | null,
  version: string,
  type: BrandVersionType,
  additional?: UaBrand,
): UaBrand[] {
  if (!Number.isInteger(seed) || seed < 0) throw new RangeError('seed must be a non-negative integer (DCHECK_GE)');
  const list: UaBrand[] = [greasedBrandVersion(seed, type), { brand: 'Chromium', version }];
  if (brand !== null) list.push({ brand, version });
  if (additional) list.push({ ...additional });
  return shuffleBrandList(list, seed);
}

/** RFC 8941 sf-string. */
export function sfString(s: string): string {
  if (!/^[\x20-\x7e]*$/.test(s)) throw new Error(`not serializable as an sf-string: ${JSON.stringify(s)}`);
  return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/** RFC 8941 sf-boolean. */
export function sfBoolean(v: boolean): string {
  return v ? '?1' : '?0';
}

/** `UserAgentMetadata::SerializeBrand{Major,Full}VersionList`: `"brand";v="version"` joined by `, `. */
export function serializeBrandList(list: readonly UaBrand[]): string {
  return list
    .map(({ brand, version }) => (version === '' ? sfString(brand) : `${sfString(brand)};v=${sfString(version)}`))
    .join(', ');
}
