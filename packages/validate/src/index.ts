/**
 * @devicelab/validate: accuracy and parity scoring, capture-vs-profile comparison and hold-out calibration (plans/08).
 *
 * This first part covers what today's data supports:
 * - GPU capture-versus-profile comparison (TypeScript port of tools/collectors/gpu-dataset/compare.mjs), with a
 *   resolved @devicelab/profiles profile as the expected side;
 * - leave-one-card-out hold-out validation and confidence calibration (research/gpu-dataset/phase0-plan.md §3.4);
 * - the plans/08 score definitions (accuracy, parity, parity bar, coverage, intervals, significance) and the GPU
 *   per-layer sub-scores of research/gpu-identity-options.md §19;
 * - the parity, accuracy and capability-matrix reports and the dashboard generated from them (`src/reports/`).
 */
export const packageName = '@devicelab/validate';

export {
  type BuildExpectedInput,
  buildExpected,
  type CaptureInput,
  COMPARE_TOOL_VERSION,
  type CompareInput,
  type CompareOptions,
  compareCaptures,
  DEFAULT_PERF_TOLERANCE,
  type ExpectedField,
  type ExpectedSet,
  expectedKits,
  layerScores,
  parseGpuArg,
  statusCounts,
  summarise,
  verdictOf,
  worstVerdict,
} from './gpu/compare.js';
export { evaluateEnforcement, outcomeOk, planEnforcement } from './gpu/enforcement.js';
export {
  baseOf,
  compareValue,
  type DomRenderKey,
  domRenderKey,
  domRenderValue,
  type Extracted,
  extract,
  IDENTITY_TEMPLATED,
  isGpuLayer,
  layerOf,
  limitClass,
  type SetDiff,
  scopeOf,
  setDiff,
  type ValueComparison,
} from './gpu/fields.js';
export {
  type DerivedGpuField,
  type GpuProfileOptions,
  gpuProfileFromResolved,
  gpuSectionToFields,
  PART_BROWSER_KEYS,
} from './gpu/profile.js';
export * from './gpu/types.js';
export {
  applyCalibration,
  bandOf,
  compareForHoldOut,
  DEMOTED_CONFIDENCE_CAP,
  DEMOTION_RATE,
  type FieldComparison,
  HOLDOUT_PERF_TOLERANCE,
  type HoldOutFold,
  type HoldOutOptions,
  type HoldOutReport,
  type HoldOutTarget,
  INFERRED_CONFIDENCE_CAP,
  type InferenceFn,
  type RuleCalibration,
  runHoldOut,
  WILSON_CARD_THRESHOLD,
} from './holdout.js';
export * from './reports/accuracy.js';
export * from './reports/dashboard.js';
export * from './reports/markdown.js';
export * from './reports/matrix.js';
export * from './reports/matrix-markdown.js';
export * from './reports/parity.js';
export * from './scores.js';
export * from './stats.js';
