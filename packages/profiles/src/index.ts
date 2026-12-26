/**
 * @devicelab/profiles: parts, composed profiles, matrices and the resolver (plans/03 sections 2-3).
 */
export const packageName = '@devicelab/profiles';

export {
  type AliasResolution,
  isVersionAlias,
  pinsKey,
  requestedBrowserVersion,
  resolveAlias,
  resolveVersionAlias,
} from './aliases.js';
export {
  DEVICE_REF_LISTS,
  MISSING_STATUSES,
  type MissingStatus,
  type NewProfileInput,
  newProfile,
  type PartSkeletonInput,
  partDataFields,
  partSkeleton,
} from './authoring.js';
export { applyDefaultsAndDerived } from './defaults.js';
export {
  diffResolutions,
  type ProfileDiffEntry,
  type ProfileDiffKind,
  type ProfileDiffOptions,
  sourceLabel,
} from './diff.js';
export { schemaError, toSchemaIssues } from './errors.js';
export { type ExportOptions, exportProfile, exportProvenance } from './export.js';
export {
  canonicalKeyOrder,
  canonicalProfile,
  formatJson,
  formatProfileFile,
  keyOrderIssues,
  PROFILE_KEY_ORDER,
} from './file-format.js';
export {
  LINT_CHECKS,
  type LintCheck,
  type LintFinding,
  type LintOptions,
  type LintResult,
  type LintSeverity,
  lintProfile,
  needsProvenance,
  ownValuePaths,
} from './lint.js';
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
