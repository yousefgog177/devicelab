/**
 * Standalone profile files for sharing (`devicelab profile export`, plans/03 section 7): the resolved profile written
 * as a profile file that needs no `extends` ancestors and no core parts, optionally with a provenance map that keeps
 * the record, dataset label and confidence of every value.
 *
 * - Part references of the core sections (`gpu.ref`, ...) are dropped: their data is already merged in. References that
 *   are plain strings (`gpu.secondary`, `devices.cameras`, ...) stay, so those parts must exist where the file is used.
 * - `provenance` (with `provenance: true`) holds one entry per path that has a labelled or record entry in the
 *   resolution, leaving out entries an ancestor's entry already gives (a path inherits its nearest ancestor's entry).
 *   Defaults and derived values have no entry.
 */
import { flattenProvenance, provenanceEntryAt } from '@devicelab/rules';
import { PROFILE_PROVENANCE_PATH, type ProvenanceEntry, REF_SECTIONS } from '@devicelab/schema';
import { canonicalProfile } from './file-format.js';
import { clone, deepEqual, isPlainObject, parsePath } from './paths.js';
import { provenanceAt } from './provenance.js';
import type { Resolution } from './resolve.js';

export interface ExportOptions {
  /** Include the provenance map. Default false. */
  provenance?: boolean;
}

/** The provenance map of an export: per-path entries, without the ones an ancestor already gives. */
export function exportProvenance(res: Resolution): Record<string, ProvenanceEntry> {
  const flat = flattenProvenance(res.resolved) as Record<string, ProvenanceEntry>;
  const out: Record<string, ProvenanceEntry> = {};
  const paths = Object.keys(flat)
    .filter((p) => PROFILE_PROVENANCE_PATH.test(p))
    .sort((a, b) => parsePath(a).length - parsePath(b).length || (a < b ? -1 : a > b ? 1 : 0));
  for (const path of paths) {
    const segs = parsePath(path);
    let inherited: ProvenanceEntry | undefined;
    for (let d = segs.length - 1; d > 0 && inherited === undefined; d--) inherited = out[segs.slice(0, d).join('.')];
    if (inherited !== undefined && deepEqual(inherited, flat[path])) continue;
    out[path] = flat[path] as ProvenanceEntry;
  }
  // A value with no entry of its own (a default, a derived value, a hand-written value without provenance) must not
  // inherit an ancestor's entry in the export: it gets an entry naming the layer that supplied it.
  const inheritsEntry = (segs: readonly string[]) => {
    for (let d = segs.length - 1; d > 0; d--) if (out[segs.slice(0, d).join('.')] !== undefined) return true;
    return false;
  };
  const walk = (v: unknown, segs: string[]) => {
    if (isPlainObject(v) && Object.keys(v).length > 0) {
      for (const [k, child] of Object.entries(v)) walk(child, [...segs, k]);
      return;
    }
    const path = segs.join('.');
    if (!PROFILE_PROVENANCE_PATH.test(path) || out[path] !== undefined || !inheritsEntry(segs)) return;
    if (provenanceEntryAt(res.resolved, path) !== undefined) return;
    const step = provenanceAt(res.resolved, segs)?.chain[0];
    if (step === undefined) return;
    out[path] = { record: `devicelab:${step.layer}`, note: `${step.label}; no provenance entry` };
  };
  walk(res.value, []);
  return Object.fromEntries(
    Object.keys(out)
      .sort()
      .map((k) => [k, out[k] as ProvenanceEntry]),
  );
}

/**
 * The resolved profile as a standalone profile file object (keys in canonical order).
 *
 * ```ts
 * const file = exportProfile(await resolveProfile('win11-26200-edge-rtx5080-1440p'), { provenance: true });
 * await resolveProfile(file, { repository: createMemoryRepository({}) }); // same value, no repository needed
 * ```
 */
export function exportProfile(res: Resolution, options: ExportOptions = {}): Record<string, unknown> {
  const value = clone(res.value) as Record<string, unknown>;
  for (const section of REF_SECTIONS) {
    const v = value[section];
    if (isPlainObject(v)) delete v.ref;
  }
  if (options.provenance) {
    const provenance = exportProvenance(res);
    if (Object.keys(provenance).length > 0) value.provenance = provenance;
  }
  return canonicalProfile(value);
}
