/**
 * Profile resolution (plans/03 section 3):
 *
 *   1. load(profileId)
 *   2. resolve extends     depth-first, left to right; visited-set cycle detection; maximum depth 8
 *   3. resolve refs        each { "ref": "kind/id", ...fields } becomes part.data deep-merged with ...fields
 *   4. merge layers        part data < extends ancestors (furthest first) < the profile < matrix axis values
 *                          < launch() overrides < runtime updates
 *   5. derive / 6. normalise (defaults.ts; channel aliases to the research pins in aliases.ts)
 *   7. validate            Zod schema, then the rules engine through `options.check` (default: the built-in rules of
 *                          @devicelab/rules through its `createRuleCheck()` adapter)
 *   8. freeze              the resolved profile plus its provenance map
 *
 * The ref of each section is the one named by the highest layer that names one (a `null` section or a `$replace`
 * without `ref` drops it), and that part's data is the lowest layer of the section.
 */
import { resolve as resolvePath } from 'node:path';
import { createRuleCheck } from '@devicelab/rules';
import {
  CURRENT_SCHEMA_VERSION,
  DeviceLabError,
  isDeviceLabError,
  type LayerKind,
  type PartFile,
  type PartUse,
  type Profile,
  ProfileLayer,
  type ProvenanceInfo,
  type ProvenanceSource,
  REF_SECTIONS,
  type ResolvedProfile,
  ResolvedProfileValue,
  type RuleFinding,
} from '@devicelab/schema';
import { resolveVersionAlias } from './aliases.js';
import { applyDefaultsAndDerived } from './defaults.js';
import { profileError, schemaError } from './errors.js';
import { type LayerInput, mergeLayer, ProvenanceRecorder } from './merge.js';
import { parseContext } from './parse-context.js';
import { clone, deepFreeze, getAt, isPlainObject } from './paths.js';
import { provenanceAt } from './provenance.js';
import { type LoadedPart, type LoadedProfile, openRepository, parseProfile, type Repository } from './repository.js';
import { BUILTIN_SOURCES, partSource, partSourceKey, profileSourceKey } from './sources.js';

export const MAX_EXTENDS_DEPTH = 8;

/** A finding from the rules engine (schema `RuleFinding`). */
export type { RuleFinding };
/** Hook for the rules engine (plans/03 step 7). */
export type RuleCheck = (resolved: ResolvedProfile) => readonly RuleFinding[] | Promise<readonly RuleFinding[]>;

/** The check `resolveProfile` runs unless told otherwise: every built-in rule of @devicelab/rules. */
export const defaultRuleCheck: RuleCheck = createRuleCheck();

/** `options.check` with the default applied: `false` turns the rules off. */
export function effectiveCheck(check: RuleCheck | false | undefined): RuleCheck | undefined {
  return check === false ? undefined : (check ?? defaultRuleCheck);
}

export interface ResolveOptions {
  /** A repository, or the path of a `profiles/` directory. Default: `./profiles`. */
  repository?: Repository | string;
  /** launch() overrides, applied above the profile (and above matrix values). */
  overrides?: ProfileLayer;
  /** Rules hook; default {@link defaultRuleCheck} (the built-in rules), `false` for none. */
  check?: RuleCheck | false;
  /** When true (default), error findings throw `EB_RULE_VIOLATION`. */
  throwOnRuleErrors?: boolean;
}

/** Everything needed to recompose (runtime updates). */
export interface ResolutionPlan {
  repository: Repository;
  layers: LayerInput[];
  sources: Record<string, ProvenanceSource>;
  idSource: { layer: LayerKind; source: string };
  id: string | ((value: Record<string, unknown>) => string);
  check?: RuleCheck;
  throwOnRuleErrors: boolean;
}

export class Resolution {
  readonly id: string;
  readonly value: ResolvedProfileValue;
  readonly resolved: ResolvedProfile;
  readonly rules: { readonly findings: readonly RuleFinding[] };
  /**
   * What the resolver could not settle and left as it was, for example a channel alias research/pins.json pins no
   * version for (`browser.version` stays `"dev"`). Independent of the rules (also filled with `check: false`).
   */
  readonly warnings: readonly string[];
  /** @internal used by runtime updates and matrices */
  readonly plan: ResolutionPlan;

  constructor(
    resolved: ResolvedProfile,
    findings: readonly RuleFinding[],
    plan: ResolutionPlan,
    warnings: readonly string[] = [],
  ) {
    this.resolved = deepFreeze(resolved);
    this.id = resolved.id;
    this.value = this.resolved.value;
    this.rules = Object.freeze({ findings: Object.freeze([...findings]) });
    this.warnings = Object.freeze([...warnings]);
    this.plan = plan;
  }

  /** Provenance chain of a profile path (`cpu.hardwareConcurrency`), inherited from the nearest ancestor. */
  provenance(path: string | readonly string[]): ProvenanceInfo | undefined {
    return provenanceAt(this.resolved, path);
  }

  toJSON(): ResolvedProfile {
    return this.resolved;
  }
}

// ---------------------------------------------------------------------------------------------------------------

export async function toRepository(repo: Repository | string | undefined): Promise<Repository> {
  if (repo === undefined) return openRepository(resolvePath(process.cwd(), 'profiles'));
  if (typeof repo === 'string') return openRepository(resolvePath(repo));
  return repo;
}

/** Ancestors furthest first, then the profile itself. */
export async function linearizeExtends(repo: Repository, root: LoadedProfile): Promise<LoadedProfile[]> {
  const order: LoadedProfile[] = [];
  const done = new Set<string>();
  const visit = async (lp: LoadedProfile, stack: string[]): Promise<void> => {
    const id = lp.profile.id;
    if (stack.includes(id)) {
      const cycle = [...stack.slice(stack.indexOf(id)), id];
      throw profileError('PROFILE_CYCLE', `extends cycle: ${cycle.join(' -> ')}`, { details: { cycle } });
    }
    if (done.has(id)) return;
    if (stack.length > MAX_EXTENDS_DEPTH) {
      throw profileError(
        'EXTENDS_DEPTH',
        `extends is deeper than ${MAX_EXTENDS_DEPTH}: ${[...stack, id].join(' -> ')}`,
      );
    }
    const ext = lp.profile.extends;
    const parents = ext === undefined ? [] : Array.isArray(ext) ? ext : [ext];
    for (const parentId of parents) {
      let parent: LoadedProfile;
      try {
        parent = await repo.getProfile(parentId);
      } catch (e) {
        if (isDeviceLabError(e) && e.reason === 'PROFILE_NOT_FOUND') {
          throw profileError('PROFILE_NOT_FOUND', `profile ${id} extends ${parentId}, which does not exist`, {
            cause: e,
            ...(lp.file === undefined ? {} : { file: lp.file }),
          });
        }
        throw e;
      }
      await visit(parent, [...stack, id]);
    }
    done.add(id);
    order.push(lp);
  };
  await visit(root, []);
  return order;
}

const FILE_ONLY_KEYS = new Set(['$schema', 'id', 'extends', 'schemaVersion', 'provenance']);

export function profileLayer(lp: LoadedProfile, layer: LayerKind): { input: LayerInput; source: ProvenanceSource } {
  const value: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(lp.profile)) if (!FILE_ONLY_KEYS.has(k)) value[k] = v;
  const source: ProvenanceSource = {
    layer,
    label: `profile ${lp.profile.id}`,
    id: lp.profile.id,
    ...(lp.file === undefined ? {} : { file: lp.file }),
    ...(lp.profile.provenance === undefined ? {} : { provenance: lp.profile.provenance }),
  };
  return { input: { layer, source: profileSourceKey(lp.profile.id), value }, source };
}

export function validateLayer(value: unknown, what: string): Record<string, unknown> {
  const result = ProfileLayer.safeParse(value, parseContext(ProfileLayer));
  if (!result.success) throw schemaError(what, result.error);
  return result.data as Record<string, unknown>;
}

/** Builds the plan for a profile: extends chain, plus optional extra layers above it. */
export async function planProfile(
  repo: Repository,
  root: LoadedProfile,
  extra: readonly { input: LayerInput; source: ProvenanceSource }[],
  options: Pick<ResolveOptions, 'check' | 'throwOnRuleErrors'>,
): Promise<ResolutionPlan> {
  const chain = await linearizeExtends(repo, root);
  const check = effectiveCheck(options.check);
  const sources: Record<string, ProvenanceSource> = { ...BUILTIN_SOURCES };
  const layers: LayerInput[] = [];
  for (const lp of chain) {
    const { input, source } = profileLayer(lp, lp === root ? 'profile' : 'extends');
    layers.push(input);
    sources[input.source] = source;
  }
  for (const e of extra) {
    layers.push(e.input);
    sources[e.input.source] = e.source;
  }
  return {
    repository: repo,
    layers,
    sources,
    idSource: { layer: 'profile', source: profileSourceKey(root.profile.id) },
    id: root.profile.id,
    throwOnRuleErrors: options.throwOnRuleErrors ?? true,
    ...(check === undefined ? {} : { check }),
  };
}

function findRef(layers: readonly LayerInput[], section: string): string | undefined {
  for (let i = layers.length - 1; i >= 0; i--) {
    const v = (layers[i] as LayerInput).value[section];
    if (v === undefined) continue;
    if (v === null || !isPlainObject(v)) return undefined;
    if ('ref' in v && v.ref !== undefined) return v.ref === null ? undefined : String(v.ref);
    if (v.$replace === true) return undefined;
  }
  return undefined;
}

async function loadPart(repo: Repository, ref: string, usedAt: string): Promise<LoadedPart> {
  try {
    return await repo.getPart(ref);
  } catch (e) {
    if (isDeviceLabError(e) && e.reason === 'PART_NOT_FOUND') {
      throw profileError('PART_NOT_FOUND', `${usedAt} refers to part ${ref}, which does not exist`, {
        cause: e,
        details: { ref, usedAt },
      });
    }
    throw e;
  }
}

/** Part references that are plain strings rather than `{ ref }` objects. */
const STRING_REF_PATHS = [
  'gpu.secondary',
  'devices.cameras',
  'devices.microphones',
  'devices.speakers',
  'devices.gamepads',
  'devices.bluetooth',
  'devices.xr',
];

/** Runs steps 3-8 for a plan. */
export async function compose(plan: ResolutionPlan): Promise<Resolution> {
  const { repository: repo, layers } = plan;
  const sources: Record<string, ProvenanceSource> = { ...plan.sources };
  const parts: PartUse[] = [];
  const partFiles: Record<string, PartFile> = {};
  const rec = new ProvenanceRecorder();
  const value: Record<string, unknown> = {};
  const partLayers: { layer: LayerKind; source: string }[] = [];

  // 3. refs: the part's data is the lowest layer of its section.
  for (const section of REF_SECTIONS) {
    const ref = findRef(layers, section);
    if (ref === undefined) continue;
    const lp = await loadPart(repo, ref, `${section}.ref`);
    if (lp.kind !== section) {
      throw profileError('REF_KIND', `${section}.ref names a ${lp.kind} part (${ref})`, { details: { ref, section } });
    }
    const key = partSourceKey(ref);
    value[section] = clone(lp.part.data);
    rec.record([section], { layer: 'part', source: key, segs: ['data'], op: 'set' }, false);
    sources[key] = partSource(lp);
    parts.push(partUse(lp, section));
    partFiles[ref] = lp.part;
    partLayers.push({ layer: 'part', source: key });
  }

  // 4. merge layers, lowest first.
  for (const layer of layers) mergeLayer(value, layer, rec);

  // 5-6. defaults and derived values (`browser.channel` from a version alias), then the alias to its pinned version.
  applyDefaultsAndDerived(value, rec);
  const warnings: string[] = [];
  const alias = resolveVersionAlias(value, rec, sources);
  if (alias?.warning !== undefined) warnings.push(alias.warning);

  // Parts named by plain strings must exist; they are recorded but not merged.
  for (const path of STRING_REF_PATHS) {
    const v = getAt(value, path.split('.'));
    const refs = typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    for (const ref of refs) {
      const lp = await loadPart(repo, ref, path);
      sources[partSourceKey(ref)] = partSource(lp);
      parts.push(partUse(lp, path));
      partFiles[ref] = lp.part;
    }
  }

  const id = typeof plan.id === 'function' ? plan.id(value) : plan.id;
  rec.record(['id'], { ...plan.idSource, segs: ['id'], op: 'set' }, false);
  rec.record(
    ['schemaVersion'],
    { layer: 'default', source: 'defaults', segs: ['schemaVersion'], op: 'default' },
    false,
  );

  // 7. validate.
  const parsed = ResolvedProfileValue.safeParse(
    { ...value, id, schemaVersion: CURRENT_SCHEMA_VERSION },
    parseContext(ResolvedProfileValue),
  );
  if (!parsed.success) throw schemaError(`resolved profile ${id}`, parsed.error);

  const resolved: ResolvedProfile = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id,
    value: parsed.data,
    provenance: rec.toJSON(),
    sources,
    parts,
    layers: [...partLayers, ...layers.map((l) => ({ layer: l.layer, source: l.source }))],
    partFiles,
  };

  const findings = plan.check ? [...(await plan.check(resolved))] : [];
  const errors = findings.filter((f) => f.severity === 'error');
  if (errors.length > 0 && plan.throwOnRuleErrors) {
    throw new DeviceLabError(
      'EB_RULE_VIOLATION',
      `profile ${id} breaks ${errors.length} rule(s): ${errors.map((f) => `${f.rule} (${f.path ?? ''}) ${f.message}`).join('; ')}`,
      { reason: 'RULES', details: { profile: id, findings } },
    );
  }
  // 8. freeze (in the constructor).
  return new Resolution(resolved, findings, plan, warnings);
}

function partUse(lp: LoadedPart, usedAt: string): PartUse {
  return {
    ref: lp.ref,
    kind: lp.kind,
    id: lp.id,
    version: lp.part.version,
    usedAt,
    ...(lp.file === undefined ? {} : { file: lp.file }),
  };
}

export function overridesLayer(overrides: unknown): { input: LayerInput; source: ProvenanceSource } {
  const value = validateLayer(overrides, 'launch() overrides');
  return {
    input: { layer: 'override', source: 'override', value },
    source: { layer: 'override', label: 'launch() overrides' },
  };
}

/**
 * Resolves a profile by id (from the repository) or an inline profile object.
 *
 * ```ts
 * const p = await resolveProfile('example-win11-edge-rtx5070ti-1440p', { repository: 'profiles' });
 * p.value.gpu?.pci;                              // { vendor: '0x10de', device: '0x2c05' }
 * p.provenance('gpu.webgl2.d3d11.MAX_SAMPLES');  // chain ending in the part's dataset entry (measured, 0.9)
 * ```
 */
export async function resolveProfile(profile: string | Profile, options: ResolveOptions = {}): Promise<Resolution> {
  const repo = await toRepository(options.repository);
  const root = typeof profile === 'string' ? await repo.getProfile(profile) : parseProfile(profile);
  const extra = options.overrides === undefined ? [] : [overridesLayer(options.overrides)];
  const plan = await planProfile(repo, root, extra, options);
  return compose(plan);
}
