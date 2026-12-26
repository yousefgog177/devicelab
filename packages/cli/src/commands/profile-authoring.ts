/**
 * `devicelab profile lint|new|diff|export` (plans/03 sections 6 and 7, plans/09 "CLI").
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  diffResolutions,
  exportProfile,
  formatJson,
  formatProfileFile,
  LINT_CHECKS,
  type LintResult,
  lintProfile,
  newProfile,
  openRepository,
  type Repository,
  resolveProfile,
} from '@devicelab/profiles';
import { RuleDefinitionError } from '@devicelab/rules';
import { ID_PATTERN, type Profile } from '@devicelab/schema';
import type { CliContext } from '../context.js';
import { UsageError } from '../context.js';
import { fmtValue, plural, table } from '../format.js';
import {
  type Command,
  parseSets,
  profileArgument,
  resolveForCommand,
  str,
  strs,
  unknownId,
  type Values,
} from './shared.js';

const SYMBOL = { error: '✖', warning: '⚠' } as const;

/** Comma-separated and repeated flag values, flattened. */
const list = (v: Values[string]): string[] =>
  strs(v)
    .flatMap((s) => s.split(','))
    .map((s) => s.trim())
    .filter(Boolean);

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Relative `$schema` path from a file to one of the repository's JSON Schemas, when the checkout has it. */
export async function schemaPath(ctx: CliContext, file: string, schema: string): Promise<string | undefined> {
  const profilesDir = path.resolve(ctx.cwd, (await ctx.config()).values.profilesDir);
  const target = path.resolve(profilesDir, '..', 'packages', 'schema', 'json-schema', schema);
  if (!existsSync(target)) return undefined;
  return path.relative(path.dirname(file), target).split(path.sep).join('/');
}

/** A path for messages: relative to the working directory when it is inside it, else absolute. */
export function display(ctx: CliContext, file: string): string {
  const rel = path.relative(ctx.cwd, file);
  return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/');
}

// ---------------------------------------------------------------------------------------------------------------
// profile lint
// ---------------------------------------------------------------------------------------------------------------

const lintUsage = 'devicelab profile lint <id|file> | --all [--fix] [--rules <id,id>] [--json]';

interface LintTarget {
  id?: string;
  file: string;
}

async function lintTargets(ctx: CliContext, args: string[], values: Values): Promise<LintTarget[]> {
  const repository = await ctx.repository();
  const root = repository.root ?? '';
  if (values.all === true) {
    if (args.length > 0) throw new UsageError('give a profile or --all, not both', lintUsage);
    const out: LintTarget[] = [];
    for (const id of repository.listProfiles()) {
      const lp = await repository.getProfile(id).catch(() => undefined);
      // A file the repository cannot load is still linted, so its errors are reported.
      out.push({ id, file: lp?.file ? path.join(root, lp.file) : path.join(root, 'composed', `${id}.json`) });
    }
    return out;
  }
  const arg = await profileArgument(ctx, args, values, lintUsage);
  if (repository.listProfiles().includes(arg)) {
    const lp = await repository.getProfile(arg).catch(() => undefined);
    return [{ id: arg, file: lp?.file ? path.join(root, lp.file) : path.join(root, 'composed', `${arg}.json`) }];
  }
  const file = path.resolve(ctx.cwd, arg);
  if (await isFile(file)) return [{ file }];
  throw unknownId('profile (id or file)', arg, repository.listProfiles());
}

function lintLines(r: LintResult): string[] {
  const lines: string[] = [];
  if (r.rules) lines.push(...r.rules.lines);
  for (const f of r.findings) {
    lines.push(
      `${SYMBOL[f.severity]} ${f.check}  ${f.path ? `${f.path}: ` : ''}${f.message}${f.fixable ? ' (fixable)' : ''}`,
    );
  }
  for (const c of r.changes) lines.push(`fixed: ${c}`);
  return lines;
}

export const profileLint: Command = {
  name: 'profile lint',
  summary: 'Lint profile files: schema, rules, key order, unknown keys, redundant values, provenance (--fix rewrites)',
  usage: lintUsage,
  details: [
    'Runs every consistency rule (or --rules) and these file checks:',
    ...LINT_CHECKS.map(
      (c) => `  ${c.id.padEnd(24)} ${c.severity.padEnd(7)} ${c.title}${c.fixable ? ' (fixable)' : ''}`,
    ),
    'Redundant: removing the value leaves the resolved profile unchanged and a part or extends ancestor gives it',
    '(a value equal only to a built-in default is kept). Provenance: hand-written values in browser, os, cpu, gpu,',
    'display, memory, fonts and theme need an entry, except refs, what is emulated (browser and os name and',
    'version) and settings or preferences (browser.channel, browser.settings, theme.colorScheme, ...).',
    '--fix applies the fixable checks and the fixes rules offer (each set value gets a provenance entry naming the',
    'rule), then writes the file as 2-space JSON with LF line endings in the canonical key order.',
    '--all lints every profile file in the repository. Exit 1 when any file has an error; warnings exit 0.',
  ],
  args: [0, 1],
  options: {
    all: { type: 'boolean' },
    fix: { type: 'boolean' },
    rules: { type: 'string' },
    profile: { type: 'string' },
  },
  async run(ctx, args, values) {
    const targets = await lintTargets(ctx, args, values);
    const rules = list(values.rules);
    let repository: Repository = await ctx.repository();
    const results: { target: LintTarget; result: LintResult; written: boolean }[] = [];
    for (const target of targets) {
      let text: string;
      try {
        text = await readFile(target.file, 'utf8');
      } catch (e) {
        throw new UsageError(
          `cannot read ${target.file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`,
        );
      }
      let result: LintResult;
      try {
        result = await lintProfile(text, {
          repository,
          file: target.file,
          ...(rules.length ? { rules } : {}),
          ...(values.fix === true ? { fix: true } : {}),
        });
      } catch (e) {
        if (e instanceof RuleDefinitionError) throw new UsageError(e.message, lintUsage);
        throw e;
      }
      let written = false;
      if (result.fixed !== undefined) {
        await writeFile(target.file, result.fixed);
        written = true;
        // Profiles that extend this one must see the rewritten file.
        if (repository.root !== undefined) repository = await openRepository(repository.root);
      }
      results.push({ target, result, written });
    }

    const ok = results.every((r) => r.result.ok);
    if (ctx.flags.json) {
      ctx.json({
        ok,
        profiles: results.map(({ target, result, written }) => ({
          id: result.id ?? target.id ?? null,
          file: display(ctx, target.file),
          ok: result.ok,
          findings: result.findings,
          rules: result.rules
            ? {
                passed: result.rules.passed,
                errors: result.rules.errors,
                warnings: result.rules.warnings,
                violations: result.rules.violations,
                waived: result.rules.waived,
              }
            : null,
          changes: result.changes,
          written,
        })),
      });
      return ok ? 0 : 1;
    }
    const out: string[] = [];
    let errors = 0;
    let warnings = 0;
    let fixable = 0;
    for (const { target, result } of results) {
      const lintErrors = result.findings.filter((f) => f.severity === 'error').length;
      errors += lintErrors + (result.rules?.errors ?? 0);
      warnings += result.findings.length - lintErrors + (result.rules?.warnings ?? 0);
      fixable += result.findings.filter((f) => f.fixable).length;
      out.push(`${result.id ?? target.id ?? '(no id)'}  ${display(ctx, target.file)}`);
      out.push(...lintLines(result).map((l) => `  ${l}`));
    }
    if (results.length > 1) {
      out.push(
        `${plural(results.length, 'profile')}: ${plural(errors, 'error')}, ${plural(warnings, 'warning')}${fixable ? ` (${fixable} fixable with --fix)` : ''}`,
      );
    }
    ctx.out(out.join('\n'));
    return ok ? 0 : 1;
  },
};

// ---------------------------------------------------------------------------------------------------------------
// profile new
// ---------------------------------------------------------------------------------------------------------------

const newUsage =
  'devicelab profile new <id> --from <kind/id,...> [<kind/id> ...] [--extends <id>] [--set <path=value>]... [--record <record>] [--description <text>] [--tag <tag>]... [--out <file>] [--force] [--dry-run] [--json]';

export const profileNew: Command = {
  name: 'profile new',
  summary: 'Compose a new profile file from parts, extends and --set values (no prompts); checks it before writing',
  usage: newUsage,
  details: [
    'Part references come from --from (comma-separated or repeated) and from extra arguments after the id; one part',
    'per core kind (browser, os, cpu, gpu, display, fonts, theme, network); device parts (camera, mic, ...) go to',
    'their devices list. --set takes a profile path and a value (JSON when it parses, else a string); --record writes',
    'a provenance entry naming that record for every --set value. The id may also be given as --id.',
    'The profile is resolved and checked with every rule first: on a schema or rule error nothing is written (exit 1).',
    'Default output: <profiles-dir>/composed/<id>.json; an existing file or repository id needs --force.',
    '--dry-run prints the file instead of writing it.',
  ],
  args: [0, 64],
  options: {
    id: { type: 'string' },
    from: { type: 'string', multiple: true },
    extends: { type: 'string', multiple: true },
    set: { type: 'string', multiple: true },
    record: { type: 'string' },
    description: { type: 'string' },
    tag: { type: 'string', multiple: true },
    out: { type: 'string' },
    force: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
  },
  async run(ctx, args, values) {
    const rest = [...args];
    const id = str(values.id) ?? rest.shift();
    if (id === undefined) throw new UsageError('missing profile id', newUsage);
    if (!ID_PATTERN.test(id)) throw new UsageError(`"${id}" is not a profile id (3-120 characters of a-z, 0-9 and -)`);
    const repository = await ctx.repository();
    const from = [...list(values.from), ...rest];
    const parts = repository.listParts();
    for (const ref of from) if (!parts.includes(ref)) throw unknownId('part', ref, parts);
    const ext = list(values.extends);
    for (const e of ext)
      if (!repository.listProfiles().includes(e)) throw unknownId('profile', e, repository.listProfiles());

    const profilesDir = path.resolve(ctx.cwd, (await ctx.config()).values.profilesDir);
    const outArg = str(values.out);
    const existing = repository.listProfiles().includes(id) ? await repository.getProfile(id) : undefined;
    const file = outArg
      ? path.resolve(ctx.cwd, outArg)
      : existing?.file && repository.root
        ? path.join(repository.root, existing.file)
        : path.join(profilesDir, 'composed', `${id}.json`);
    const dryRun = values['dry-run'] === true;
    if (!dryRun && values.force !== true) {
      if (existing) throw new UsageError(`profile ${id} already exists (${existing.file}); use --force to overwrite`);
      if (await isFile(file)) throw new UsageError(`${display(ctx, file)} exists; use --force to overwrite`);
    }

    const sets = parseSets(strs(values.set));
    const record = str(values.record);
    const description = str(values.description);
    const schema = await schemaPath(ctx, file, 'profile.schema.json');
    const profile = newProfile({
      id,
      from,
      extends: ext,
      tags: strs(values.tag),
      ...(description === undefined ? {} : { description }),
      ...(sets === undefined ? {} : { values: sets }),
      ...(record === undefined ? {} : { provenance: { record } }),
      ...(schema === undefined ? {} : { schema }),
    });
    const res = await resolveProfile(profile as Profile, { repository, throwOnRuleErrors: false });
    const text = formatProfileFile(profile);
    const lint = await lintProfile(text, { repository, file });
    const ruleErrors = res.rules.findings.filter((f) => f.severity === 'error');
    const written = !dryRun && ruleErrors.length === 0;
    if (written) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    if (ctx.flags.json) {
      ctx.json({
        id,
        file: display(ctx, file),
        written,
        dryRun,
        profile,
        findings: res.rules.findings,
        lint: lint.findings,
      });
      return ruleErrors.length === 0 ? 0 : 1;
    }
    if (dryRun) ctx.out(text.trimEnd());
    const lines = [...(lint.rules?.lines ?? []), ...lintLines({ findings: lint.findings, changes: [], ok: lint.ok })];
    if (ruleErrors.length) lines.push(`not written: ${plural(ruleErrors.length, 'rule error')}`);
    else if (written) lines.unshift(`wrote ${display(ctx, file)}`);
    if (lines.length) (dryRun ? ctx.info.bind(ctx) : ctx.out.bind(ctx))(lines.join('\n'));
    return ruleErrors.length === 0 ? 0 : 1;
  },
};

// ---------------------------------------------------------------------------------------------------------------
// profile diff
// ---------------------------------------------------------------------------------------------------------------

const diffUsage = 'devicelab profile diff <a> <b> [--only <path>] [--provenance] [--json]';

export const profileDiff: Command = {
  name: 'profile diff',
  summary: 'Field-by-field difference of two resolved profiles, with the source of each value',
  usage: diffUsage,
  details: [
    'Each profile is an id or a file. Lists values that differ, that only one profile has (a whole subtree as one',
    'line) and, with --provenance, equal values that come from different sources. --only limits it to one subtree',
    '(gpu, browser.settings). Exit 0 whether or not the profiles differ.',
  ],
  args: [2, 2],
  options: { only: { type: 'string' }, provenance: { type: 'boolean' } },
  async run(ctx, [a = '', b = ''], values) {
    const ra = await resolveForCommand(ctx, a, { check: false });
    const rb = await resolveForCommand(ctx, b, { check: false });
    const only = str(values.only);
    const entries = diffResolutions(ra, rb, {
      ...(only === undefined ? {} : { only }),
      ...(values.provenance === true ? { provenance: true } : {}),
    });
    if (ctx.flags.json) {
      ctx.json({ a: ra.id, b: rb.id, ...(only === undefined ? {} : { only }), differences: entries });
      return 0;
    }
    const absent = '(absent)';
    const src = (e: (typeof entries)[number]) =>
      e.sourceA === e.sourceB ? (e.sourceA ?? '') : `${e.sourceA ?? absent} -> ${e.sourceB ?? absent}`;
    const valueRows = entries
      .filter((e) => e.kind !== 'source')
      .map((e) => [
        e.path,
        e.kind === 'added' ? absent : fmtValue(e.a, 50),
        '->',
        e.kind === 'removed' ? absent : fmtValue(e.b, 50),
        src(e),
      ]);
    const sourceRows = entries.filter((e) => e.kind === 'source').map((e) => [e.path, src(e)]);
    const lines = [`${ra.id} -> ${rb.id}${only ? ` (${only})` : ''}`];
    if (valueRows.length) lines.push(table(valueRows));
    if (sourceRows.length) lines.push('same value, different source:', table(sourceRows));
    lines.push(
      entries.length === 0
        ? 'no differences'
        : `${plural(valueRows.length, 'value difference')}${values.provenance ? `, ${plural(sourceRows.length, 'source difference')}` : ''}`,
    );
    ctx.out(lines.join('\n'));
    return 0;
  },
};

// ---------------------------------------------------------------------------------------------------------------
// profile export
// ---------------------------------------------------------------------------------------------------------------

const exportUsage = 'devicelab profile export <id|file> [--format json] [--provenance] [--out <file>]';

export const profileExport: Command = {
  name: 'profile export',
  summary: 'Write the resolved profile as a standalone profile file for sharing (--provenance keeps the sources)',
  usage: exportUsage,
  details: [
    'The file needs no extends ancestors and no core parts: their values are merged in and the refs dropped (string',
    'references such as devices.cameras stay). --provenance adds a provenance map with the record, dataset label and',
    'confidence of each value; defaults and derived values under a section with entries get an entry naming their',
    'layer. JSON is the only format. Without --out the file goes to stdout.',
  ],
  args: [0, 1],
  options: {
    format: { type: 'string' },
    provenance: { type: 'boolean' },
    out: { type: 'string' },
    profile: { type: 'string' },
  },
  async run(ctx, args, values) {
    const format = str(values.format) ?? 'json';
    if (format !== 'json') throw new UsageError(`--format supports only "json", got "${format}"`, exportUsage);
    const res = await resolveForCommand(ctx, await profileArgument(ctx, args, values, exportUsage));
    const errors = res.rules.findings.filter((f) => f.severity === 'error').length;
    if (errors) ctx.info(`note: profile ${res.id} has ${plural(errors, 'rule error')} (devicelab profile check)`);
    const text = formatJson(exportProfile(res, values.provenance === true ? { provenance: true } : {}));
    const out = str(values.out);
    if (out === undefined) {
      ctx.io.stdout(text);
      return 0;
    }
    const file = path.resolve(ctx.cwd, out);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    if (ctx.flags.json) ctx.json({ id: res.id, file: display(ctx, file), provenance: values.provenance === true });
    else ctx.out(`wrote ${display(ctx, file)}`);
    return 0;
  },
};
