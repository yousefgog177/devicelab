// @devicelab/rules: the consistency rules engine (plans/03-profiles-and-data.md section 6).

import { type CheckOptions, RuleRegistry, type RulesResult, RuleViolationError } from './engine.js';
import { builtinRules } from './rules/index.js';
import type { RulesProfile } from './types.js';

export const packageName = '@devicelab/rules';

export {
  checkResolved,
  createRuleCheck,
  displayView,
  flattenProvenance,
  partLookup,
  partView,
  provenanceEntryAt,
  type ResolvedCheckOptions,
  type ResolvedRuleCheck,
  toRuleFindings,
  toRulesProfile,
} from './adapter.js';
export { type ResearchData, researchData } from './data.js';
export * from './engine.js';
export * from './rules/index.js';
export type * from './types.js';

/** A new registry holding the built-in rules; register more on it. */
export function createRegistry(): RuleRegistry {
  return new RuleRegistry(builtinRules);
}

const defaultRegistry = createRegistry();

/** Runs the built-in rules on a resolved profile. */
export function checkProfile(profile: RulesProfile, options: CheckOptions = {}): RulesResult {
  return defaultRegistry.check(profile, options);
}

/** Like `checkProfile`, but throws `RuleViolationError` (`EB_RULE_VIOLATION`) when an unwaived error is found. */
export function assertConsistent(profile: RulesProfile, options: CheckOptions = {}): RulesResult {
  const result = checkProfile(profile, options);
  if (!result.ok) throw new RuleViolationError(result);
  return result;
}
