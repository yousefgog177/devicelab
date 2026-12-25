/**
 * @devicelab/profiles: parts, composed profiles, matrices and the resolver (plans/03 sections 2-3).
 */
export const packageName = '@devicelab/profiles';

export { applyDefaultsAndDerived } from './defaults.js';
export { schemaError, toSchemaIssues } from './errors.js';
export {
  expandMatrix,
  type MatrixCombination,
  type MatrixOptions,
  type MatrixResult,
  type PrunedCombination,
  pairwise,
  prunedReport,
  renderId,
  resolveMatrix,
} from './matrix.js';
export { type LayerInput, mergeLayer, ProvenanceRecorder } from './merge.js';
export { deepEqual, formatPath, getAt, parsePath } from './paths.js';
export { type BasisInfo, basisAt, basisInfoAt, entryAt, formatChain, provenanceAt } from './provenance.js';
export {
  createMemoryRepository,
  type LoadedMatrix,
  type LoadedPart,
  type LoadedProfile,
  type MemoryRepositoryInput,
  openRepository,
  parseMatrix,
  parsePart,
  parseProfile,
  type Repository,
} from './repository.js';
export {
  compose,
  defaultRuleCheck,
  effectiveCheck,
  linearizeExtends,
  MAX_EXTENDS_DEPTH,
  Resolution,
  type ResolutionPlan,
  type ResolveOptions,
  type RuleCheck,
  type RuleFinding,
  resolveProfile,
} from './resolve.js';
export { applyRuntimeUpdate, RUNTIME_FIELDS, type RuntimeChange } from './runtime.js';
