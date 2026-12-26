// The rules engine (plans/03-profiles-and-data.md section 6): rule definition, registration and the runner.

import { type ResearchData, researchData } from './data.js';
import type { PartDataByKind, PartFile, PartKind, RulesProfile } from './types.js';

export type Severity = 'error' | 'warning' | 'info';

/** plans/03 §6 "Rules by category". `provenance` holds the GPU dataset labelling rules (phase0-plan.md §3). */
export type RuleCategory =
  | 'meta'
  | 'hardware'
  | 'graphics'
  | 'display'
  | 'browser'
  | 'fonts'
  | 'theme'
  | 'locale'
  | 'network'
  | 'network/TLS'
  | 'settings'
  | 'devices'
  | 'permissions'
  | 'input'
  | 'performance'
  | 'automation'
  | 'provenance';

/** Every rule category, in plans/03 §6 order (for validating a category given on a command line). */
export const RULE_CATEGORIES: readonly RuleCategory[] = [
  'meta',
  'hardware',
  'graphics',
  'display',
  'browser',
  'fonts',
  'theme',
  'locale',
  'network',
  'network/TLS',
  'settings',
  'devices',
  'permissions',
  'input',
  'performance',
  'automation',
  'provenance',
];

/** The serialisable description of a rule (`devicelab rules list|explain`). */
export interface RuleDescription {
  readonly id: string;
  readonly category: RuleCategory;
  readonly severity: Severity;
  readonly title: string;
  readonly cites: readonly string[];
  /** The rule has an applicability condition, so it is skipped (not applicable) on some profiles. */
  readonly conditional: boolean;
}

/** A rule as plain data: everything but its functions. */
export function describeRule(rule: Rule): RuleDescription {
  return {
    id: rule.id,
    category: rule.category,
    severity: rule.severity,
    title: rule.title,
    cites: [...rule.cites],
    conditional: rule.appliesTo !== undefined,
  };
}

/** A suggested fix: profile paths and the values that would satisfy the rule (`devicelab profile lint --fix`). */
export type Fix = Readonly<Record<string, unknown>>;

/** What a rule reports: a message and the offending profile paths. */
export interface ViolationInput {
  readonly paths: string | readonly string[];
  readonly message: string;
  readonly fix?: Fix;
}

export interface Violation {
  readonly rule: string;
  readonly category: RuleCategory;
  readonly severity: Severity;
  readonly message: string;
  readonly paths: readonly string[];
  readonly cites: readonly string[];
  readonly fix?: Fix;
}

/** Collects violations inside `check`; `fail` may be called any number of times. */
export interface RuleReport {
  fail(paths: string | readonly string[], message: string, options?: { readonly fix?: Fix }): void;
}

/** Read access to everything a rule may consult besides the profile (plans/03 §6 "Context"). */
export interface RuleContext {
  /** The bundled research data (src/data/*.json). */
  readonly data: ResearchData;
  /** A part by `kind/id` reference, as the resolver loaded it; undefined when not supplied. */
  part<K extends PartKind>(ref: `${K}/${string}`): PartFile<PartDataByKind[K]> | undefined;
  part(ref: string): PartFile | undefined;
}

export interface RuleDefinition {
  /** `<category prefix>.<name>`, for example `gpu.backend-for-os`. */
  readonly id: string;
  readonly category: RuleCategory;
  readonly severity: Severity;
  /** One sentence: what the rule checks. */
  readonly title: string;
  /** Spec URLs (`https://…`) and data source paths (`research/…`, `profiles/…`, `parts/…`); at least one. */
  readonly cites: readonly string[];
  /** When false the rule is skipped and counted as not applicable. Defaults to always applicable. */
  readonly appliesTo?: (profile: RulesProfile, ctx: RuleContext) => boolean;
  /** Pure and deterministic: report through `report.fail` and/or return violations. Never mutates its inputs. */
  // biome-ignore lint/suspicious/noConfusingVoidType: a check that only calls report.fail returns nothing
  readonly check: (profile: RulesProfile, report: RuleReport, ctx: RuleContext) => readonly ViolationInput[] | void;
}

export type Rule = Readonly<RuleDefinition>;

const RULE_ID = /^[a-z]+(\.[a-z0-9]+(-[a-z0-9]+)*)+$/;
const CITATION = /^(https:\/\/\S+|(research|profiles|parts|reference)\/\S+)$/;

export class RuleDefinitionError extends Error {
  readonly code = 'EB_RULE_DEFINITION';
  override readonly name = 'RuleDefinitionError';
}

/** Validates and freezes a rule definition. */
export function defineRule(definition: RuleDefinition): Rule {
  const { id, cites } = definition;
  if (!RULE_ID.test(id)) throw new RuleDefinitionError(`rule id "${id}" is not of the form category.name`);
  if (cites.length === 0) throw new RuleDefinitionError(`rule ${id} has no citation`);
  for (const c of cites) {
    if (!CITATION.test(c)) {
      throw new RuleDefinitionError(`rule ${id}: citation "${c}" is neither an https URL nor a data source path`);
    }
  }
  if (!['error', 'warning', 'info'].includes(definition.severity)) {
    throw new RuleDefinitionError(`rule ${id}: unknown severity "${String(definition.severity)}"`);
  }
  return Object.freeze({ ...definition, cites: Object.freeze([...cites]) });
}

export type RuleStatus = 'passed' | 'failed' | 'not-applicable' | 'waived';

export interface RuleOutcome {
  readonly rule: string;
  readonly category: RuleCategory;
  readonly severity: Severity;
  readonly status: RuleStatus;
  /** Violations found, including waived ones (status `waived`). */
  readonly violations: readonly Violation[];
  /** The waiver's reason when status is `waived`. */
  readonly waiver?: string;
}

/** The result of running rules on one profile; `lines` follows the `devicelab profile lint` output in plans/03 §6. */
export interface RulesResult {
  readonly profileId: string;
  /** No unwaived error. */
  readonly ok: boolean;
  /** Rules that ran and found nothing. */
  readonly passed: number;
  /** Unwaived violations by severity. */
  readonly errors: number;
  readonly warnings: number;
  readonly infos: number;
  readonly notApplicable: number;
  /** Unwaived violations, in rule-id order. */
  readonly violations: readonly Violation[];
  /** Violations covered by a waiver in the profile's `waive` list. */
  readonly waived: readonly (Violation & { readonly reason: string })[];
  /** One entry per rule run, in rule-id order. */
  readonly outcomes: readonly RuleOutcome[];
  readonly lines: readonly string[];
}

export interface CheckOptions {
  /** Parts by `kind/id` reference, or a lookup function; rules comparing a profile with its part need it. */
  readonly parts?: Readonly<Record<string, PartFile>> | ((ref: string) => PartFile | undefined);
  /** Replaces the bundled research data (tests, or a newer data release). */
  readonly data?: ResearchData;
  /** Run only these rule ids. */
  readonly only?: readonly string[];
  /** Run only rules of these categories. */
  readonly categories?: readonly RuleCategory[];
}

export function createContext(options: Pick<CheckOptions, 'parts' | 'data'> = {}): RuleContext {
  const { parts } = options;
  const lookup: (ref: string) => PartFile | undefined =
    parts === undefined ? () => undefined : typeof parts === 'function' ? parts : (ref) => parts[ref];
  return { data: options.data ?? researchData, part: lookup } as RuleContext;
}

function toPaths(paths: string | readonly string[]): readonly string[] {
  return typeof paths === 'string' ? [paths] : [...paths];
}

const SYMBOL: Record<Severity, string> = { error: '✖', warning: '⚠', info: 'ℹ' };

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Runs one rule; a rule that throws yields an error violation, so a broken rule rejects rather than passes. */
export function runRule(rule: Rule, profile: RulesProfile, ctx: RuleContext): RuleOutcome {
  const base = { rule: rule.id, category: rule.category, severity: rule.severity };
  const violations: Violation[] = [];
  const add = (v: ViolationInput, severity: Severity = rule.severity) => {
    violations.push({
      rule: rule.id,
      category: rule.category,
      severity,
      message: v.message,
      paths: toPaths(v.paths),
      cites: rule.cites,
      ...(v.fix === undefined ? {} : { fix: v.fix }),
    });
  };
  try {
    if (rule.appliesTo && !rule.appliesTo(profile, ctx)) return { ...base, status: 'not-applicable', violations };
    const report: RuleReport = {
      fail: (paths, message, options) => add({ paths, message, ...(options?.fix ? { fix: options.fix } : {}) }),
    };
    const returned = rule.check(profile, report, ctx);
    for (const v of returned ?? []) add(v);
  } catch (e) {
    add({ paths: [], message: `rule threw: ${e instanceof Error ? e.message : String(e)}` }, 'error');
  }
  if (violations.length === 0) return { ...base, status: 'passed', violations };
  const waiver = profile.waive?.find((w) => w.rule === rule.id);
  if (waiver) return { ...base, status: 'waived', violations, waiver: waiver.reason };
  return { ...base, status: 'failed', violations };
}

/** A set of rules with unique ids. */
export class RuleRegistry {
  private readonly rules = new Map<string, Rule>();

  constructor(rules: Iterable<Rule> = []) {
    for (const r of rules) this.register(r);
  }

  register(...rules: Rule[]): this {
    for (const rule of rules) {
      if (this.rules.has(rule.id)) throw new RuleDefinitionError(`rule ${rule.id} is already registered`);
      this.rules.set(rule.id, rule);
    }
    return this;
  }

  get(id: string): Rule | undefined {
    return this.rules.get(id);
  }

  has(id: string): boolean {
    return this.rules.has(id);
  }

  get size(): number {
    return this.rules.size;
  }

  /** Rules sorted by id, optionally filtered by category. */
  list(filter: { readonly category?: RuleCategory } = {}): readonly Rule[] {
    return [...this.rules.values()]
      .filter((r) => filter.category === undefined || r.category === filter.category)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** Runs the selected rules on a profile, in rule-id order. */
  check(profile: RulesProfile, options: CheckOptions = {}): RulesResult {
    if (options.only) {
      for (const id of options.only) if (!this.rules.has(id)) throw new RuleDefinitionError(`unknown rule ${id}`);
    }
    const ctx = createContext(options);
    const selected = this.list().filter(
      (r) =>
        (options.only === undefined || options.only.includes(r.id)) &&
        (options.categories === undefined || options.categories.includes(r.category)),
    );
    return summarise(
      profile.id,
      selected.map((r) => runRule(r, profile, ctx)),
    );
  }
}

function summarise(profileId: string, outcomes: readonly RuleOutcome[]): RulesResult {
  const violations = outcomes.filter((o) => o.status === 'failed').flatMap((o) => o.violations);
  const waived = outcomes
    .filter((o) => o.status === 'waived')
    .flatMap((o) => o.violations.map((v) => ({ ...v, reason: o.waiver ?? '' })));
  const count = (s: Severity) => violations.filter((v) => v.severity === s).length;
  const errors = count('error');
  const warnings = count('warning');
  const infos = count('info');
  const passed = outcomes.filter((o) => o.status === 'passed').length;
  const notApplicable = outcomes.filter((o) => o.status === 'not-applicable').length;

  const summary = [`✔ ${plural(passed, 'rule')} passed`];
  if (warnings > 0) summary.push(`⚠ ${plural(warnings, 'warning')}`);
  if (errors > 0) summary.push(`✖ ${plural(errors, 'error')}`);
  if (waived.length > 0) summary.push(`${waived.length} waived`);
  const lines = [summary.join('   ')];
  for (const v of violations) lines.push(`${SYMBOL[v.severity]} ${v.rule}  ${v.message}`);
  for (const v of waived) lines.push(`- ${v.rule}  waived (${v.reason}): ${v.message}`);

  return {
    profileId,
    ok: errors === 0,
    passed,
    errors,
    warnings,
    infos,
    notApplicable,
    violations,
    waived,
    outcomes,
    lines,
  };
}

/** `lines` joined for printing. */
export function formatResult(result: RulesResult): string {
  return result.lines.join('\n');
}

/** Thrown by `assertConsistent` (error model, plans/02: `EB_RULE_VIOLATION`). */
export class RuleViolationError extends Error {
  readonly code = 'EB_RULE_VIOLATION';
  override readonly name = 'RuleViolationError';
  readonly result: RulesResult;

  constructor(result: RulesResult) {
    super(`profile ${result.profileId} violates ${plural(result.errors, 'rule')}:\n${formatResult(result)}`);
    this.result = result;
  }
}
