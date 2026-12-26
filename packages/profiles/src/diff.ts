/**
 * Field-by-field difference of two resolved profiles (`devicelab profile diff`, plans/03 section 7, plans/09 "CLI"):
 * values that differ, with the source of each side, and optionally values that are equal but come from different
 * sources.
 */
import { clone, deepEqual, formatPath, getAt, isPlainObject, parsePath } from './paths.js';
import { provenanceAt } from './provenance.js';
import type { Resolution } from './resolve.js';

export type ProfileDiffKind = 'changed' | 'added' | 'removed' | 'source';

export interface ProfileDiffEntry {
  path: string;
  /**
   * `changed`: both have a different value; `added`: only `b` has it; `removed`: only `a` has it; `source`: equal
   * values from different sources (only with `provenance: true`).
   */
  kind: ProfileDiffKind;
  a?: unknown;
  b?: unknown;
  /** The layer that supplied the value in `a` (`part gpu/nvidia-rtx-5080 v1, public 0.9`). */
  sourceA?: string;
  sourceB?: string;
}

export interface ProfileDiffOptions {
  /** Only this subtree (`gpu`, `browser.settings`). */
  only?: string;
  /** Also list equal values whose sources differ. */
  provenance?: boolean;
}

/** One-line source of a resolved value: the top provenance step's label, plus the dataset label when there is one. */
export function sourceLabel(res: Resolution, path: string | readonly string[]): string | undefined {
  const step = provenanceAt(res.resolved, path)?.chain[0];
  if (!step) return undefined;
  const entry =
    step.entry && 'provenance' in step.entry ? `, ${step.entry.provenance} ${step.entry.confidence.score}` : '';
  return `${step.label}${entry}`;
}

/** Keys of both objects: `a`'s in its order, then the keys only `b` has. */
function unionKeys(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return [...Object.keys(a), ...Object.keys(b).filter((k) => !Object.hasOwn(a, k))];
}

/**
 * Compares two resolutions. A subtree only one side has is one `added` or `removed` entry; arrays compare whole.
 * The ids are not compared.
 */
export function diffResolutions(a: Resolution, b: Resolution, options: ProfileDiffOptions = {}): ProfileDiffEntry[] {
  const out: ProfileDiffEntry[] = [];
  const withSources = (e: ProfileDiffEntry, segs: string[]): ProfileDiffEntry => {
    const sa = e.kind === 'added' ? undefined : sourceLabel(a, segs);
    const sb = e.kind === 'removed' ? undefined : sourceLabel(b, segs);
    return { ...e, ...(sa === undefined ? {} : { sourceA: sa }), ...(sb === undefined ? {} : { sourceB: sb }) };
  };
  const walk = (va: unknown, vb: unknown, segs: string[]) => {
    const path = formatPath(segs);
    if (va === undefined && vb === undefined) return;
    if (va === undefined) {
      out.push(withSources({ path, kind: 'added', b: clone(vb) }, segs));
      return;
    }
    if (vb === undefined) {
      out.push(withSources({ path, kind: 'removed', a: clone(va) }, segs));
      return;
    }
    if (isPlainObject(va) && isPlainObject(vb)) {
      if (!options.provenance && deepEqual(va, vb)) return;
      for (const k of unionKeys(va, vb)) {
        if (segs.length === 0 && k === 'id') continue;
        walk(va[k], vb[k], [...segs, k]);
      }
      return;
    }
    if (!deepEqual(va, vb)) {
      out.push(withSources({ path, kind: 'changed', a: clone(va), b: clone(vb) }, segs));
      return;
    }
    if (options.provenance) {
      const e = withSources({ path, kind: 'source' }, segs);
      if (e.sourceA !== e.sourceB) out.push(e);
    }
  };
  const segs = options.only === undefined ? [] : parsePath(options.only);
  walk(getAt(a.value, segs), getAt(b.value, segs), segs);
  return out;
}
