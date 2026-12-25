/**
 * Layer merge with provenance (plans/03 section 3 "Merge semantics").
 *
 * | Value  | Behaviour                                     | Directive                          |
 * |--------|-----------------------------------------------|------------------------------------|
 * | object | deep merge, key by key                        | `"$replace": true` replaces it     |
 * | array  | replaced by the higher layer                  | `{ "$append": [] }`, `{ "$remove": [] }` (deep equality) |
 * | scalar | higher layer wins                             |                                    |
 * | null   | deletes the key, so the default applies       |                                    |
 *
 * Provenance is sparse: a step is recorded at each path a layer writes (leaves, replaced objects, part mount
 * points); a path without an entry inherits its nearest ancestor's chain. When a layer overrides a value, the new
 * step is put in front of the chain the path had, so the history stays visible
 * (`cpu.hardwareConcurrency <- profile ... <- part cpu/...`).
 */
import type { LayerKind, ProvenanceStep } from '@devicelab/schema';
import { profileError } from './errors.js';
import { clone, deepEqual, formatPath, isPlainObject, isPrefix, type PathSegments } from './paths.js';

export interface Step {
  layer: LayerKind;
  source: string;
  /** Path inside the source. */
  segs: string[];
  op: ProvenanceStep['op'];
  from?: string[];
}

interface Entry {
  segs: string[];
  chain: Step[];
}

export class ProvenanceRecorder {
  private readonly entries = new Map<string, Entry>();

  /** Chain at a path: its own, or its nearest ancestor's with each step's path extended to this path. */
  effectiveChain(segs: PathSegments): Step[] {
    for (let d = segs.length; d >= 0; d--) {
      const hit = this.entries.get(formatPath(segs.slice(0, d)));
      if (hit) {
        const rest = segs.slice(d);
        return rest.length === 0 ? hit.chain : hit.chain.map((s) => ({ ...s, segs: [...s.segs, ...rest] }));
      }
    }
    return [];
  }

  /** True when a chain is recorded at exactly this path. */
  has(segs: PathSegments): boolean {
    return this.entries.has(formatPath(segs));
  }

  /**
   * Puts a step in front of the path's chain and drops the entries below it (the value there was rewritten).
   * `keepHistory` should be true only when the path held a value (or a recorded deletion) before this step;
   * otherwise the inherited ancestor chain would claim the lower layer supplied a value it never had.
   */
  record(segs: PathSegments, step: Step, keepHistory: boolean): void {
    const chain = keepHistory ? this.effectiveChain(segs) : [];
    this.clearBelow(segs);
    this.entries.set(formatPath(segs), { segs: [...segs], chain: [step, ...chain] });
  }

  /** Appends steps to the end of the chain recorded at exactly this path. */
  appendHistory(segs: PathSegments, steps: readonly Step[]): void {
    const entry = this.entries.get(formatPath(segs));
    if (entry) entry.chain.push(...steps);
  }

  private clearBelow(segs: PathSegments): void {
    for (const [key, entry] of this.entries) {
      if (entry.segs.length > segs.length && isPrefix(segs, entry.segs)) this.entries.delete(key);
    }
  }

  toJSON(): Record<string, ProvenanceStep[]> {
    const out: Record<string, ProvenanceStep[]> = {};
    const keys = [...this.entries.keys()].sort();
    for (const key of keys) {
      const entry = this.entries.get(key) as Entry;
      out[key] = entry.chain.map(toProvenanceStep);
    }
    return out;
  }
}

export function toProvenanceStep(s: Step): ProvenanceStep {
  return {
    layer: s.layer,
    source: s.source,
    path: formatPath(s.segs),
    op: s.op,
    ...(s.from === undefined ? {} : { from: s.from }),
  };
}

export interface LayerInput {
  layer: LayerKind;
  /** Key into the resolution's sources. */
  source: string;
  /** Sections only (file-only keys removed). */
  value: Record<string, unknown>;
}

interface Ctx {
  layer: LayerInput;
  rec: ProvenanceRecorder;
  /** Inside a `$replace`d object: the replace step covers everything below, so nothing more is recorded. */
  quiet: boolean;
}

/** Merges one layer into `target` (mutating it). */
export function mergeLayer(target: Record<string, unknown>, layer: LayerInput, rec: ProvenanceRecorder): void {
  const ctx: Ctx = { layer, rec, quiet: false };
  for (const [key, value] of Object.entries(layer.value)) applyKey(target, key, value, [], ctx);
}

function step(ctx: Ctx, segs: string[], op: Step['op']): Step {
  return { layer: ctx.layer.layer, source: ctx.layer.source, segs, op };
}

function record(ctx: Ctx, segs: string[], op: Step['op'], existed: boolean): void {
  if (!ctx.quiet) ctx.rec.record(segs, step(ctx, segs, op), existed || ctx.rec.has(segs));
}

function directiveError(segs: string[], ctx: Ctx, message: string): never {
  throw profileError('DIRECTIVE', `${formatPath(segs)} in ${ctx.layer.source}: ${message}`, {
    details: { path: formatPath(segs), source: ctx.layer.source },
  });
}

function applyKey(parent: Record<string, unknown>, key: string, over: unknown, base: string[], ctx: Ctx): void {
  const segs = [...base, key];
  if (key === '$replace' || key === '$append' || key === '$remove') {
    directiveError(segs, ctx, `${key} is only valid as described in the merge rules`);
  }
  if (over === undefined) return;
  const existed = parent[key] !== undefined;
  if (over === null) {
    delete parent[key];
    record(ctx, segs, 'delete', existed);
    return;
  }
  if (Array.isArray(over)) {
    parent[key] = clone(over);
    record(ctx, segs, 'set', existed);
    return;
  }
  if (!isPlainObject(over)) {
    parent[key] = over;
    record(ctx, segs, 'set', existed);
    return;
  }
  if ('$append' in over || '$remove' in over) {
    applyArrayDirective(parent, key, over, segs, ctx);
    return;
  }
  if ('$replace' in over) {
    if (over.$replace !== true) directiveError(segs, ctx, '$replace must be true');
    const fresh: Record<string, unknown> = {};
    parent[key] = fresh;
    record(ctx, segs, 'replace', existed);
    const inner: Ctx = { ...ctx, quiet: true };
    for (const [k, v] of Object.entries(over)) if (k !== '$replace') applyKey(fresh, k, v, segs, inner);
    return;
  }
  let target = parent[key];
  if (!isPlainObject(target)) {
    // An object over a scalar or array rewrites the value; over nothing it just creates the container.
    if (target !== undefined) record(ctx, segs, 'replace', true);
    target = {};
    parent[key] = target;
  }
  for (const [k, v] of Object.entries(over)) applyKey(target as Record<string, unknown>, k, v, segs, ctx);
}

function applyArrayDirective(
  parent: Record<string, unknown>,
  key: string,
  over: Record<string, unknown>,
  segs: string[],
  ctx: Ctx,
): void {
  const keys = Object.keys(over);
  if (keys.length !== 1) directiveError(segs, ctx, '$append and $remove must be the only key of their object');
  const op = keys[0] === '$append' ? 'append' : 'remove';
  const items = over[keys[0] as string];
  if (!Array.isArray(items)) directiveError(segs, ctx, `$${op} takes an array`);
  const current = parent[key];
  if (current !== undefined && !Array.isArray(current)) {
    directiveError(segs, ctx, `$${op} needs an array below it, found ${typeof current}`);
  }
  const base = (current as unknown[] | undefined) ?? [];
  parent[key] =
    op === 'append' ? [...base, ...clone(items)] : base.filter((x) => !items.some((item) => deepEqual(item, x)));
  record(ctx, segs, op, current !== undefined);
}
