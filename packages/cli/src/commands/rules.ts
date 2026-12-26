/**
 * `devicelab rules list|explain` (plans/03 section 6 "Usage"): the built-in consistency rules of @devicelab/rules.
 */
import { LINT_CHECKS } from '@devicelab/profiles';
import {
  builtinRules,
  checkResolved,
  describeRule,
  RULE_CATEGORIES,
  type RuleCategory,
  type Severity,
} from '@devicelab/rules';
import { UsageError } from '../context.js';
import { fmtValue, plural, table } from '../format.js';
import { type Command, resolveForCommand, str, unknownId } from './shared.js';

const SEVERITIES: readonly Severity[] = ['error', 'warning', 'info'];

const listUsage = 'devicelab rules list [--category <category>] [--severity error|warning|info] [--json]';

export const rulesList: Command = {
  name: 'rules list',
  summary: 'List the built-in consistency rules (id, severity, category, what each checks)',
  usage: listUsage,
  details: [`Categories: ${RULE_CATEGORIES.join(', ')}.`, 'devicelab rules explain <rule> prints one rule in full.'],
  args: [0, 0],
  options: { category: { type: 'string' }, severity: { type: 'string' } },
  async run(ctx, _args, values) {
    const category = str(values.category);
    const severity = str(values.severity);
    if (category !== undefined && !(RULE_CATEGORIES as readonly string[]).includes(category)) {
      throw new UsageError(`--category must be one of ${RULE_CATEGORIES.join(', ')}`, listUsage);
    }
    if (severity !== undefined && !(SEVERITIES as readonly string[]).includes(severity)) {
      throw new UsageError(`--severity must be one of ${SEVERITIES.join(', ')}`, listUsage);
    }
    const rules = builtinRules
      .filter((r) => category === undefined || r.category === (category as RuleCategory))
      .filter((r) => severity === undefined || r.severity === severity)
      .map(describeRule);
    if (ctx.flags.json) {
      ctx.json({ rules });
      return 0;
    }
    ctx.out(
      [
        table(
          rules.map((r) => [r.id, r.severity, r.category, r.title]),
          { indent: '' },
        ),
        plural(rules.length, 'rule'),
      ].join('\n'),
    );
    return 0;
  },
};

const explainUsage = 'devicelab rules explain <rule> [--profile <id|file>] [--json]';

export const rulesExplain: Command = {
  name: 'rules explain',
  summary: 'Explain one rule (citations, applicability) and, with --profile, its outcome and fix on that profile',
  usage: explainUsage,
  details: [
    'Also explains the file checks of devicelab profile lint (lint.*).',
    'With --profile the rule runs on that profile: passed, failed (with each violation and the fix it offers),',
    'not applicable or waived. Exit 0 either way.',
  ],
  args: [1, 1],
  options: { profile: { type: 'string' } },
  async run(ctx, [id = ''], values) {
    const lint = LINT_CHECKS.find((c) => c.id === id);
    if (lint) {
      if (ctx.flags.json) ctx.json({ check: lint });
      else
        ctx.out(
          [
            `${lint.id}  (profile lint check, ${lint.severity})`,
            `  ${lint.title}`,
            `  fix: ${lint.fixable ? 'devicelab profile lint --fix repairs it' : 'by hand'}`,
          ].join('\n'),
        );
      return 0;
    }
    const rule = builtinRules.find((r) => r.id === id);
    if (!rule) throw unknownId('rule', id, [...builtinRules.map((r) => r.id), ...LINT_CHECKS.map((c) => c.id)]);
    const d = describeRule(rule);
    const profileArg = str(values.profile);
    let outcome: Record<string, unknown> | undefined;
    if (profileArg !== undefined) {
      const res = await resolveForCommand(ctx, profileArg, { check: false });
      const o = checkResolved(res.resolved, { only: [id] }).outcomes[0];
      if (o)
        outcome = {
          profile: res.id,
          status: o.status,
          violations: o.violations,
          ...(o.waiver ? { waiver: o.waiver } : {}),
        };
    }
    if (ctx.flags.json) {
      ctx.json({ rule: d, ...(outcome ? { outcome } : {}) });
      return 0;
    }
    const lines = [
      `${d.id}  (${d.category}, ${d.severity})`,
      `  ${d.title}`,
      `  applies to: ${d.conditional ? 'profiles that meet its condition (others count as not applicable)' : 'every profile'}`,
      `  on failure: ${d.severity === 'error' ? 'the profile is rejected and matrices prune it' : `reported as ${d.severity === 'warning' ? 'a warning' : 'information'}`}; a profile can waive it ("waive": [{ "rule": "${d.id}", "reason": "..." }])`,
      '  cites:',
      ...d.cites.map((c) => `    ${c}`),
    ];
    if (outcome) {
      lines.push(
        `on ${outcome.profile as string}: ${outcome.status as string}${outcome.waiver ? ` (${outcome.waiver as string})` : ''}`,
      );
      for (const v of outcome.violations as { message: string; paths: string[]; fix?: Record<string, unknown> }[]) {
        lines.push(`  ${v.paths.join(', ') || '(profile)'}: ${v.message}`);
        if (v.fix) {
          for (const [p, value] of Object.entries(v.fix))
            lines.push(`    fix: ${p} = ${fmtValue(value, 80)} (devicelab profile lint --fix)`);
        }
      }
    }
    ctx.out(lines.join('\n'));
    return 0;
  },
};
