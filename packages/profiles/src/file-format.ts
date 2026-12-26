/**
 * The canonical form of a profile file, which `devicelab profile lint --fix`, `profile new` and `profile export` write:
 *
 * - top-level keys in {@link PROFILE_KEY_ORDER} (file keys, then sections roughly in plans/03 section 1 order, then
 *   `sources`, `waive` and the file's `provenance` map); keys the order does not know stay at the end, in file order;
 * - `ref` first in a part-backed section (`"gpu": { "ref": "gpu/…", "backend": "d3d11" }`); other keys keep their order;
 * - JSON with 2-space indentation, LF line endings and a final newline.
 */
import { REF_SECTIONS } from '@devicelab/schema';
import { isPlainObject } from './paths.js';

/** Top-level key order of a profile file. */
export const PROFILE_KEY_ORDER: readonly string[] = [
  '$schema',
  'id',
  'extends',
  'schemaVersion',
  'description',
  'tags',
  'reference',
  'browser',
  'os',
  'cpu',
  'gpu',
  'display',
  'memory',
  'fonts',
  'theme',
  'network',
  'locale',
  'timezone',
  'regional',
  'input',
  'permissions',
  'devices',
  'performance',
  'automation',
  'sources',
  'waive',
  'provenance',
];

const RANK = new Map(PROFILE_KEY_ORDER.map((k, i) => [k, i]));
const REF_SECTION_SET = new Set<string>(REF_SECTIONS);

/** The keys of a profile object in canonical order. */
export function canonicalKeyOrder(keys: readonly string[]): string[] {
  const known = keys.filter((k) => RANK.has(k)).sort((a, b) => (RANK.get(a) ?? 0) - (RANK.get(b) ?? 0));
  return [...known, ...keys.filter((k) => !RANK.has(k))];
}

/** A copy of a profile object with its keys in canonical order (values are shared, not copied). */
export function canonicalProfile(profile: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of canonicalKeyOrder(Object.keys(profile))) {
    const value = profile[key];
    if (REF_SECTION_SET.has(key) && isPlainObject(value) && 'ref' in value) {
      const { ref, ...rest } = value;
      out[key] = { ref, ...rest };
    } else out[key] = value;
  }
  return out;
}

/** Paths whose key order differs from the canonical one: `(root)` for the top level, else the section name. */
export function keyOrderIssues(profile: Readonly<Record<string, unknown>>): string[] {
  const issues: string[] = [];
  const keys = Object.keys(profile);
  const want = canonicalKeyOrder(keys);
  if (want.some((k, i) => keys[i] !== k)) issues.push('(root)');
  for (const section of REF_SECTIONS) {
    const value = profile[section];
    if (isPlainObject(value) && 'ref' in value && Object.keys(value)[0] !== 'ref') issues.push(section);
  }
  return issues;
}

/** JSON text of a value with 2-space indentation, LF line endings and a final newline. */
export function formatJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** The canonical file text of a profile object (keys reordered, then {@link formatJson}). */
export function formatProfileFile(profile: Readonly<Record<string, unknown>>): string {
  return formatJson(canonicalProfile(profile));
}
