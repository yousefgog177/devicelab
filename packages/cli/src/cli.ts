/**
 * The `devicelab` command line (plans/09 "CLI"): command dispatch, global flags, help and exit codes.
 *
 * Exit codes (plans/09, plans/02 "Error model"):
 *   0  success
 *   1  test, validation or gate failure: a schema or rule error (`EB_PROFILE_INVALID`, `EB_RULE_VIOLATION`), a
 *      failing `profile check` or `compare` verdict, an unexpected error
 *   2  usage error: unknown command or flag, missing argument, an unknown id given on the command line, an invalid
 *      configuration (`EB_CONFIG_INVALID`)
 *   3  environment error: missing engine, component or browser, or a browser that fails to start
 *      (`EB_ENGINE_UNAVAILABLE`, `EB_COMPONENT_MISSING`, `EB_BROWSER_LAUNCH`, `EB_PROTOCOL`, `EB_TIMEOUT`, ...)
 */
import path from 'node:path';
import { type ParseArgsOptionsConfig, parseArgs } from 'node:util';
import { DEVICELAB_VERSION, describeError, errorCode, isDeviceLabError } from 'devicelab';
import { browsersList } from './commands/browsers.js';
import { compareCommand } from './commands/compare.js';
import { doctorCommand } from './commands/doctor.js';
import { evidenceList, evidenceShow } from './commands/evidence.js';
import { gpuInfo } from './commands/gpu.js';
import { launchCommand } from './commands/launch.js';
import { netlabList, netlabRun } from './commands/netlab.js';
import { partNew, partShow, partWhereUsed } from './commands/part.js';
import { perfPlan } from './commands/perf.js';
import { perfCalibrate } from './commands/perf-calibrate.js';
import { profileCheck, profileMatrix, profileResolve, profileShow } from './commands/profile.js';
import { profileDiff, profileExport, profileLint, profileNew } from './commands/profile-authoring.js';
import {
  reportAccuracyCommand,
  reportDashboardCommand,
  reportMatrixCommand,
  reportParityCommand,
  reportWptCommand,
} from './commands/report.js';
import { rulesExplain, rulesList } from './commands/rules.js';
import type { Command, Values } from './commands/shared.js';
import { CliContext, type CliDeps, type CliIo, UsageError } from './context.js';

export const COMMANDS: readonly Command[] = [
  doctorCommand,
  profileShow,
  profileResolve,
  profileCheck,
  profileMatrix,
  profileLint,
  profileNew,
  profileDiff,
  profileExport,
  partShow,
  partWhereUsed,
  partNew,
  rulesList,
  rulesExplain,
  gpuInfo,
  launchCommand,
  browsersList,
  compareCommand,
  perfPlan,
  perfCalibrate,
  netlabList,
  netlabRun,
  reportParityCommand,
  reportAccuracyCommand,
  reportMatrixCommand,
  reportWptCommand,
  reportDashboardCommand,
  evidenceShow,
  evidenceList,
];

const GLOBAL_OPTIONS: ParseArgsOptionsConfig = {
  json: { type: 'boolean' },
  config: { type: 'string' },
  'profiles-dir': { type: 'string' },
  quiet: { type: 'boolean', short: 'q' },
  verbose: { type: 'boolean', short: 'v' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
};

export const EXIT = { ok: 0, failure: 1, usage: 2, environment: 3 } as const;

const ENVIRONMENT_CODES = new Set([
  'EB_ENGINE_UNAVAILABLE',
  'EB_COMPONENT_MISSING',
  'EB_BROWSER_LAUNCH',
  'EB_PROTOCOL',
  'EB_TIMEOUT',
  'EB_GRID_PLACEMENT',
  'EB_INTEGRITY',
  'EB_NETWORK',
  'EB_SNAPSHOT',
]);

/** The exit code for an error thrown by a command. */
export function exitCodeFor(e: unknown): number {
  if (e instanceof UsageError) return EXIT.usage;
  const code = errorCode(e);
  if (code === 'EB_CONFIG_INVALID' || code === 'EB_RULE_DEFINITION') return EXIT.usage;
  if (isDeviceLabError(e) && e.details.argument === true) return EXIT.usage;
  if (code !== undefined && ENVIRONMENT_CODES.has(code)) return EXIT.environment;
  return EXIT.failure;
}

function helpText(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length));
  return [
    `devicelab ${DEVICELAB_VERSION}: device-profile emulation for testing`,
    '',
    'usage: devicelab <command> [options]',
    '',
    'commands:',
    ...COMMANDS.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    '',
    'global options:',
    '  --json               machine-readable output',
    '  --config <path>      configuration file (default: devicelab.config.* in the working directory)',
    '  --profiles-dir <dir> profile repository (default: profiles)',
    '  -q, --quiet          no informational messages',
    '  -v, --verbose        more detail where a command has it',
    '  -h, --help           help for a command',
    '',
    'exit codes: 0 success, 1 validation or gate failure, 2 usage error, 3 environment error',
  ].join('\n');
}

function commandHelp(c: Command): string {
  return [`usage: ${c.usage}`, '', c.summary, ...(c.details?.length ? ['', ...c.details] : [])].join('\n');
}

/** Finds the command named by the leading positional words. */
function findCommand(positionals: readonly string[]): { command: Command; rest: string[] } | undefined {
  for (const c of COMMANDS) {
    const words = c.name.split(' ');
    if (words.every((w, i) => positionals[i] === w)) return { command: c, rest: positionals.slice(words.length) };
  }
  return undefined;
}

function printError(io: CliIo, e: unknown, json: boolean, usage?: string): void {
  if (json) {
    io.stderr(`${JSON.stringify({ error: describeError(e) }, null, 2)}\n`);
    return;
  }
  const info = describeError(e);
  const lines = [`error${info.code ? ` ${info.code}${info.reason ? ` (${info.reason})` : ''}` : ''}: ${info.message}`];
  if (info.fix) lines.push(`  fix: ${info.fix}`);
  if (info.cause) lines.push(`  cause: ${info.cause}`);
  if (info.docs) lines.push(`  docs: ${info.docs}`);
  if (usage) lines.push(`usage: ${usage}`);
  io.stderr(`${lines.join('\n')}\n`);
}

export interface RunCliOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  deps?: CliDeps;
}

const defaultIo: CliIo = {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
};

/**
 * Runs one CLI invocation in-process and returns its exit code.
 *
 * ```ts
 * const out: string[] = [];
 * const code = await runCli(['profile', 'show', 'example-win11-chromium-base'], { stdout: (t) => out.push(t), stderr: () => {} });
 * ```
 */
export async function runCli(
  argv: readonly string[],
  io: CliIo = defaultIo,
  options: RunCliOptions = {},
): Promise<number> {
  const all: ParseArgsOptionsConfig = { ...GLOBAL_OPTIONS };
  for (const c of COMMANDS) Object.assign(all, c.options);
  // First pass: find the command words (lenient), second pass: strict parse with that command's options.
  let positionals: string[];
  let loose: Values;
  try {
    const first = parseArgs({ args: [...argv], options: all, allowPositionals: true, strict: false });
    positionals = first.positionals;
    loose = first.values as Values;
  } catch (e) {
    printError(io, new UsageError((e as Error).message), false);
    return EXIT.usage;
  }
  const json = loose.json === true;
  if (loose.version === true && positionals.length === 0) {
    io.stdout(`${DEVICELAB_VERSION}\n`);
    return EXIT.ok;
  }
  if (positionals.length === 0 || (positionals[0] === 'help' && positionals.length === 1)) {
    const asked = loose.help === true || positionals[0] === 'help';
    (asked ? io.stdout : io.stderr)(`${helpText()}\n`);
    return asked ? EXIT.ok : EXIT.usage;
  }
  const found = findCommand(positionals[0] === 'help' ? positionals.slice(1) : positionals);
  if (!found) {
    const group = COMMANDS.filter((c) => c.name.startsWith(`${positionals[0]} `)).map((c) => c.name);
    const hint = group.length ? `; did you mean ${group.join(', ')}?` : '; run devicelab --help for the commands';
    printError(io, new UsageError(`unknown command "${positionals.join(' ')}"${hint}`), json);
    return EXIT.usage;
  }
  const { command } = found;
  if (loose.help === true || positionals[0] === 'help') {
    io.stdout(`${commandHelp(command)}\n`);
    return EXIT.ok;
  }

  let values: Values;
  let rest: string[];
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: { ...GLOBAL_OPTIONS, ...command.options },
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values as Values;
    rest = parsed.positionals.slice(command.name.split(' ').length);
    const [min, max] = command.args;
    if (rest.length < min) throw new UsageError(`missing argument${min - rest.length > 1 ? 's' : ''}`);
    if (rest.length > max) throw new UsageError(`unexpected argument "${rest[max]}"`);
  } catch (e) {
    printError(io, e instanceof UsageError ? e : new UsageError((e as Error).message), json, command.usage);
    return EXIT.usage;
  }

  const cwd = path.resolve(options.cwd ?? process.cwd());
  const ctx = new CliContext(
    io,
    cwd,
    options.env ?? process.env,
    {
      json,
      quiet: values.quiet === true,
      verbose: values.verbose === true,
      ...(typeof values.config === 'string' ? { config: values.config } : {}),
      ...(typeof values['profiles-dir'] === 'string' ? { profilesDir: values['profiles-dir'] } : {}),
    },
    options.deps ?? {},
  );
  try {
    return await command.run(ctx, rest, values);
  } catch (e) {
    const code = exitCodeFor(e);
    printError(io, e, json, code === EXIT.usage ? ((e as UsageError).usage ?? command.usage) : undefined);
    return code;
  }
}
