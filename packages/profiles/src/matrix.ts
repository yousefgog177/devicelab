/**
 * Matrices (plans/03 section 3): the cartesian product of the axes, minus `exclude` matches, optionally sampled
 * pairwise, plus `include` entries; each combination is the base profile with the axis values as a `matrix` layer.
 *
 * Pruning: every generated profile runs through `options.check` (the rules engine); combinations with error
 * findings are dropped and returned in `pruned` with their findings, ready to write to
 * `matrices/<name>.pruned.json` with {@link prunedReport}. Resolution errors (a missing part, an invalid axis
 * value) are authoring mistakes and throw.
 */
import { DeviceLabError, ID_PATTERN, type Matrix, type ProfileLayer } from '@devicelab/schema';
import { profileError } from './errors.js';
import { deepEqual, getAt, parsePath, setAt } from './paths.js';
import { parseMatrix, type Repository } from './repository.js';
import {
  compose,
  overridesLayer,
  planProfile,
  type Resolution,
  type RuleCheck,
  type RuleFinding,
  toRepository,
  validateLayer,
} from './resolve.js';
import { matrixSourceKey } from './sources.js';

export interface MatrixCombination {
  /** Axis path -> value. */
  values: Record<string, unknown>;
  /** True for combinations that come from `include`. */
  included: boolean;
}

export interface PrunedCombination {
  id: string;
  values: Record<string, unknown>;
  findings: RuleFinding[];
}

export interface MatrixResult {
  matrix: string;
  profiles: Resolution[];
  pruned: PrunedCombination[];
}

export interface MatrixOptions {
  repository?: Repository | string;
  overrides?: ProfileLayer;
  /** Rules hook used for pruning; default the built-in rules of @devicelab/rules, `false` for none. */
  check?: RuleCheck | false;
}

const FILE_ONLY = new Set(['$schema', 'id', 'extends', 'schemaVersion', 'provenance']);

function matchesAll(values: Record<string, unknown>, entry: Record<string, unknown>): boolean {
  return Object.entries(entry).every(([k, v]) => Object.hasOwn(values, k) && deepEqual(values[k], v));
}

/** Generates the combinations of a matrix (no resolution). */
export function expandMatrix(matrix: Matrix): MatrixCombination[] {
  const axes = Object.entries(matrix.axes);
  for (const [path] of [...axes, ...(matrix.include ?? []).flatMap((e) => Object.entries(e))]) {
    if (FILE_ONLY.has(parsePath(path)[0] as string)) {
      throw profileError('MATRIX', `matrix ${matrix.matrix}: ${path} is not a profile section path`);
    }
  }
  let product: Record<string, unknown>[] = [{}];
  for (const [path, values] of axes) {
    const next: Record<string, unknown>[] = [];
    for (const combo of product) for (const v of values) next.push({ ...combo, [path]: v });
    product = next;
  }
  const exclude = matrix.exclude ?? [];
  product = product.filter((combo) => !exclude.some((e) => matchesAll(combo, e)));
  if (matrix.sample) product = pairwise(product, Object.keys(matrix.axes), matrix.sample.seed);

  const out: MatrixCombination[] = product.map((values) => ({ values, included: false }));
  for (const entry of matrix.include ?? []) {
    if (!out.some((c) => deepEqual(c.values, entry))) out.push({ values: { ...entry }, included: true });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Pairwise sampling: greedy, deterministic for a seed; covers every pair of axis values that occurs in the
// (post-exclude) product.
// ---------------------------------------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pairsOf(combo: Record<string, unknown>, axes: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < axes.length; i++) {
    for (let j = i + 1; j < axes.length; j++) {
      const a = axes[i] as string;
      const b = axes[j] as string;
      out.push(`${a}=${JSON.stringify(combo[a])}\u0000${b}=${JSON.stringify(combo[b])}`);
    }
  }
  return out;
}

export function pairwise(
  combos: readonly Record<string, unknown>[],
  axes: readonly string[],
  seed: number,
): Record<string, unknown>[] {
  if (axes.length < 2) return [...combos];
  const rand = mulberry32(seed);
  const order = combos.map((c) => ({ c, pairs: pairsOf(c, axes), r: rand() })).sort((x, y) => x.r - y.r);
  const uncovered = new Set(order.flatMap((o) => o.pairs));
  const chosen: Record<string, unknown>[] = [];
  const remaining = [...order];
  while (uncovered.size > 0 && remaining.length > 0) {
    let bestIndex = 0;
    let bestCount = -1;
    remaining.forEach((o, i) => {
      const n = o.pairs.filter((p) => uncovered.has(p)).length;
      if (n > bestCount) {
        bestCount = n;
        bestIndex = i;
      }
    });
    if (bestCount <= 0) break;
    const [best] = remaining.splice(bestIndex, 1);
    if (!best) break;
    chosen.push(best.c);
    for (const p of best.pairs) uncovered.delete(p);
  }
  return chosen;
}

// ---------------------------------------------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------------------------------------------

const PLACEHOLDER = /\{([^}|]+)(?:\|([a-z]+))?\}/g;

/**
 * Renders an id template. A placeholder takes the combination's axis value, or else the resolved profile's value
 * at that path (so `include` entries that leave an axis out still get a name), or else `none`. The result is
 * lower-cased and every run of other characters becomes `-`.
 */
export function renderId(template: string, lookup: (path: string) => unknown, matrixName = ''): string {
  const raw = template.replace(PLACEHOLDER, (_m, path: string, filter: string | undefined) => {
    const v = lookup(path.trim());
    let s: string;
    if (v === undefined || v === null) s = 'none';
    else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') s = String(v);
    else throw profileError('MATRIX', `matrix ${matrixName}: {${path}} is not a scalar and cannot be part of an id`);
    if (filter === 'basename') s = s.slice(s.lastIndexOf('/') + 1);
    else if (filter === 'lower') s = s.toLowerCase();
    else if (filter !== undefined) throw profileError('MATRIX', `matrix ${matrixName}: unknown id filter "${filter}"`);
    return s;
  });
  const id = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!ID_PATTERN.test(id)) throw profileError('MATRIX', `matrix ${matrixName}: generated id "${id}" is not valid`);
  return id;
}

// ---------------------------------------------------------------------------------------------------------------

/** Expands, resolves and prunes a matrix (by name from the repository, or a matrix object). */
export async function resolveMatrix(matrixOrName: string | Matrix, options: MatrixOptions = {}): Promise<MatrixResult> {
  const repo = await toRepository(options.repository);
  const loaded =
    typeof matrixOrName === 'string' ? await repo.getMatrix(matrixOrName) : parseMatrix(matrixOrName, undefined);
  const { matrix } = loaded;
  const base = await repo.getProfile(matrix.base);
  const sourceKey = matrixSourceKey(matrix.matrix);
  const overrides = options.overrides === undefined ? [] : [overridesLayer(options.overrides)];

  const profiles: Resolution[] = [];
  const pruned: PrunedCombination[] = [];
  const seen = new Map<string, Record<string, unknown>>();

  for (const combo of expandMatrix(matrix)) {
    const layerValue: Record<string, unknown> = {};
    for (const [path, v] of Object.entries(combo.values)) setAt(layerValue, parsePath(path), v);
    const value = validateLayer(layerValue, `matrix ${matrix.matrix} combination ${JSON.stringify(combo.values)}`);
    const matrixLayer = {
      input: { layer: 'matrix' as const, source: sourceKey, value },
      source: {
        layer: 'matrix' as const,
        label: `matrix ${matrix.matrix}`,
        id: matrix.matrix,
        ...(loaded.file === undefined ? {} : { file: loaded.file }),
      },
    };
    const plan = await planProfile(repo, base, [matrixLayer, ...overrides], {
      throwOnRuleErrors: false,
      ...(options.check === undefined ? {} : { check: options.check }),
    });
    plan.idSource = { layer: 'matrix', source: sourceKey };
    plan.id = (v) =>
      renderId(
        matrix.idTemplate,
        (p) => (Object.hasOwn(combo.values, p) ? combo.values[p] : getAt(v, parsePath(p))),
        matrix.matrix,
      );
    const resolution = await compose(plan);
    const dup = seen.get(resolution.id);
    if (dup) {
      throw new DeviceLabError(
        'EB_PROFILE_INVALID',
        `matrix ${matrix.matrix}: id ${resolution.id} is generated twice (${JSON.stringify(dup)} and ${JSON.stringify(combo.values)}); make idTemplate name every axis`,
        { reason: 'MATRIX' },
      );
    }
    seen.set(resolution.id, combo.values);
    const errors = resolution.rules.findings.filter((f) => f.severity === 'error');
    if (errors.length > 0) pruned.push({ id: resolution.id, values: combo.values, findings: [...errors] });
    else profiles.push(resolution);
  }
  return { matrix: matrix.matrix, profiles, pruned };
}

/** Content for `matrices/<name>.pruned.json`. */
export function prunedReport(result: MatrixResult): {
  matrix: string;
  generated: number;
  kept: number;
  pruned: PrunedCombination[];
} {
  return {
    matrix: result.matrix,
    generated: result.profiles.length + result.pruned.length,
    kept: result.profiles.length,
    pruned: result.pruned,
  };
}
