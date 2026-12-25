/**
 * `devicelab profile show|resolve|check|matrix` (plans/09 "CLI", plans/03 sections 3, 6 and 7).
 */
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prunedReport, type Resolution, resolveMatrix } from '@devicelab/profiles';
import { checkResolved, RuleDefinitionError } from '@devicelab/rules';
import { Matrix } from '@devicelab/schema';
import { UsageError } from '../context.js';
import { Collapsed, flatten, fmtLeaf, getPath, plural, table } from '../format.js';
import {
  type Command,
  intFlag,
  profileArgument,
  readJsonFile,
  resolveForCommand,
  sourceOf,
  str,
  unknownId,
} from './shared.js';

const HIDDEN_TOP = new Set(['id', 'schemaVersion']);

function findingCounts(res: Resolution): string {
  const f = res.rules.findings;
  const errors = f.filter((x) => x.severity === 'error').length;
  const warnings = f.filter((x) => x.severity === 'warning').length;
  return `${plural(errors, 'error')}, ${plural(warnings, 'warning')}`;
}

function header(res: Resolution): string[] {
  const r = res.resolved;
  const lines = [res.id];
  const ext = r.layers.filter((l) => l.layer === 'extends').map((l) => l.source.replace(/^profile:/, ''));
  if (ext.length) lines.push(`  extends  ${ext.join(' -> ')}`);
  if (r.parts.length) lines.push(`  parts    ${r.parts.map((p) => `${p.ref} v${p.version}`).join(', ')}`);
  lines.push(`  rules    ${findingCounts(res)}`);
  return lines;
}

// ---------------------------------------------------------------------------------------------------------------

const showUsage = 'devicelab profile show <id|file> [--sources] [--only <path>] [--depth <n>] [--json]';

export const profileShow: Command = {
  name: 'profile show',
  summary: 'Print the resolved profile, optionally with the source of each value',
  usage: showUsage,
  args: [0, 1],
  options: {
    sources: { type: 'boolean' },
    only: { type: 'string' },
    depth: { type: 'string' },
    profile: { type: 'string' },
  },
  async run(ctx, args, values) {
    const res = await resolveForCommand(ctx, await profileArgument(ctx, args, values, showUsage));
    const only = str(values.only);
    const depth = intFlag(values.depth, 'depth', 1);
    const root = only === undefined ? res.value : getPath(res.value, only);
    if (only !== undefined && root === undefined) throw new UsageError(`profile ${res.id} has no value at ${only}`);
    const leaves = flatten(root, {
      ...(only === undefined ? {} : { prefix: only }),
      ...(depth !== undefined ? { maxDepth: depth } : only === undefined ? { maxDepth: 3 } : {}),
    }).filter(([p]) => !HIDDEN_TOP.has(p));

    if (ctx.flags.json) {
      const out: Record<string, unknown> = {
        id: res.id,
        value: only === undefined ? res.value : { [only]: root },
        findings: res.rules.findings,
      };
      if (values.sources) {
        out.sources = Object.fromEntries(
          flatten(root, only === undefined ? {} : { prefix: only }).map(([p]) => [p, res.provenance(p) ?? null]),
        );
      }
      ctx.json(out);
      return 0;
    }
    const rows = leaves.map(([p, v]) => {
      const row = [p, fmtLeaf(v, values.sources ? 60 : 100)];
      if (values.sources) row.push(sourceOf(res, p));
      return row;
    });
    ctx.out([...header(res), '', table(rows)].join('\n'));
    if (leaves.some(([, v]) => v instanceof Collapsed))
      ctx.info('(objects shown as {N keys}: use --only <path> or --depth <n>)');
    return 0;
  },
};

// ---------------------------------------------------------------------------------------------------------------

const resolveUsage = 'devicelab profile resolve <id|file> [--provenance]';

export const profileResolve: Command = {
  name: 'profile resolve',
  summary: 'Print the resolved profile as JSON (--provenance: with provenance, sources, parts and layers)',
  usage: resolveUsage,
  args: [0, 1],
  options: { provenance: { type: 'boolean' }, profile: { type: 'string' } },
  async run(ctx, args, values) {
    const res = await resolveForCommand(ctx, await profileArgument(ctx, args, values, resolveUsage));
    ctx.json(values.provenance ? { ...res.toJSON(), findings: res.rules.findings } : res.value);
    return 0;
  },
};

// ---------------------------------------------------------------------------------------------------------------

const checkUsage = 'devicelab profile check <id|file> [--rules <id,id>] [--json]';

export const profileCheck: Command = {
  name: 'profile check',
  summary: 'Validate a profile against the schema and every consistency rule (exit 1 on errors)',
  usage: checkUsage,
  args: [0, 1],
  options: { rules: { type: 'string' }, profile: { type: 'string' } },
  async run(ctx, args, values) {
    // Schema validation happens in the resolver; the rules run here so every outcome is reported.
    const res = await resolveForCommand(ctx, await profileArgument(ctx, args, values, checkUsage), { check: false });
    const only = str(values.rules)
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    let result: ReturnType<typeof checkResolved>;
    try {
      result = checkResolved(res.resolved, only ? { only } : {});
    } catch (e) {
      if (e instanceof RuleDefinitionError) throw new UsageError(e.message, checkUsage);
      throw e;
    }
    if (ctx.flags.json) {
      const { lines: _lines, outcomes, ...rest } = result;
      ctx.json({ ...rest, profile: res.id, rulesRun: outcomes.length });
    } else {
      ctx.out([`${res.id}: ${result.ok ? 'ok' : 'failed'}`, ...result.lines.map((l) => `  ${l}`)].join('\n'));
    }
    return result.ok ? 0 : 1;
  },
};

// ---------------------------------------------------------------------------------------------------------------

const matrixUsage =
  'devicelab profile matrix <file|name> [--sample pairwise] [--seed <n>] [--out <dir>] [--dry-run] [--json]';

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** The profile file a generated combination is written as: the base profile plus the matrix values. */
function generatedProfile(res: Resolution, matrix: Matrix): Record<string, unknown> {
  const layer = res.plan.layers.find((l) => l.layer === 'matrix')?.value ?? {};
  return {
    $schema: '../../packages/schema/json-schema/profile.schema.json',
    id: res.id,
    extends: matrix.base,
    description: `Generated from matrix ${matrix.matrix}.`,
    ...layer,
  };
}

export const profileMatrix: Command = {
  name: 'profile matrix',
  summary: 'Generate a matrix, prune impossible combinations with the rules, optionally write the profiles',
  usage: matrixUsage,
  args: [1, 1],
  options: {
    sample: { type: 'string' },
    seed: { type: 'string' },
    out: { type: 'string' },
    'dry-run': { type: 'boolean' },
  },
  async run(ctx, args, values) {
    const [arg = ''] = args;
    const repository = await ctx.repository();
    const file = path.resolve(ctx.cwd, arg);
    let raw: unknown;
    if (await isFile(file)) raw = await readJsonFile(file, 'matrix');
    else if (repository.listMatrices().includes(arg)) raw = (await repository.getMatrix(arg)).matrix;
    else throw unknownId('matrix (file or name)', arg, repository.listMatrices());
    const parsed = Matrix.safeParse(raw);
    if (!parsed.success) {
      throw new UsageError(
        `${arg} is not a matrix: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
      );
    }
    const matrix: Matrix = { ...parsed.data };
    const sample = str(values.sample);
    const seed = intFlag(values.seed, 'seed');
    if (sample !== undefined && sample !== 'pairwise')
      throw new UsageError('--sample supports only "pairwise"', matrixUsage);
    if (sample !== undefined || seed !== undefined) {
      if (sample === undefined && !matrix.sample) throw new UsageError('--seed needs --sample pairwise', matrixUsage);
      matrix.sample = { strategy: 'pairwise', seed: seed ?? matrix.sample?.seed ?? 1 };
    }

    const result = await resolveMatrix(matrix, { repository });
    const out = str(values.out);
    const dryRun = values['dry-run'] === true;
    const written: string[] = [];
    if (out !== undefined && !dryRun) {
      const dir = path.resolve(ctx.cwd, out);
      await mkdir(dir, { recursive: true });
      for (const res of result.profiles) {
        const f = path.join(dir, `${res.id}.json`);
        await writeFile(f, `${JSON.stringify(generatedProfile(res, matrix), null, 2)}\n`);
        written.push(f);
      }
      const prunedFile = path.join(dir, `${matrix.matrix}.pruned.json`);
      await writeFile(prunedFile, `${JSON.stringify(prunedReport(result), null, 2)}\n`);
      written.push(prunedFile);
    }

    if (ctx.flags.json) {
      ctx.json({
        ...prunedReport(result),
        base: matrix.base,
        sample: matrix.sample ?? null,
        profiles: result.profiles.map((r) => ({
          id: r.id,
          warnings: r.rules.findings.filter((f) => f.severity === 'warning').length,
        })),
        dryRun,
        written,
      });
      return 0;
    }
    const lines = [
      `matrix ${matrix.matrix} (base ${matrix.base}): ${result.profiles.length + result.pruned.length} generated, ${result.profiles.length} kept, ${result.pruned.length} pruned${matrix.sample ? ` [pairwise sample, seed ${matrix.sample.seed}]` : ''}`,
      'kept:',
      ...result.profiles.map((r) => `  ${r.id}`),
    ];
    if (result.pruned.length) {
      lines.push('pruned:');
      for (const p of result.pruned) lines.push(`  ${p.id}`, ...p.findings.map((f) => `    ${f.rule}: ${f.message}`));
    }
    if (out === undefined) lines.push('nothing written (use --out <dir> to write the profiles)');
    else if (dryRun)
      lines.push(`dry run: would write ${result.profiles.length + 1} files to ${path.resolve(ctx.cwd, out)}`);
    else lines.push(`wrote ${written.length} files to ${path.resolve(ctx.cwd, out)}`);
    ctx.out(lines.join('\n'));
    return 0;
  },
};
