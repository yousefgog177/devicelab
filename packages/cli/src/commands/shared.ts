import { readFile } from 'node:fs/promises';
import type { ParseArgsOptionsConfig } from 'node:util';
import { type HostInfo, hostPlatform } from '@devicelab/full';
import { formatChain, provenanceAt, type Resolution } from '@devicelab/profiles';
import { Arch, OsName } from '@devicelab/schema';
import { closestIds, devicelabError, type ProfileInput, parseHostGpu, resolveProfileInput } from 'devicelab';
import { type CliContext, UsageError } from '../context.js';

export type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

export interface Command {
  /** Words after `devicelab`: `profile show`. */
  name: string;
  summary: string;
  usage: string;
  /** More help lines, printed by `--help` after the summary. */
  details?: readonly string[];
  options: ParseArgsOptionsConfig;
  /** Positional arguments the command takes: [min, max]. */
  args: [number, number];
  run(ctx: CliContext, args: string[], values: Values): Promise<number>;
}

export const str = (v: Values[string]): string | undefined => (typeof v === 'string' ? v : undefined);
export const strs = (v: Values[string]): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [];

export function intFlag(v: Values[string], name: string, min = 0): number | undefined {
  const s = str(v);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`--${name} must be an integer >= ${min}, got "${s}"`);
  return n;
}

/** The profile a command applies to: the positional argument, `--profile`, or the configured default. */
export async function profileArgument(ctx: CliContext, args: string[], values: Values, usage: string): Promise<string> {
  const id = args[0] ?? str(values.profile) ?? (await ctx.config()).values.defaultProfile;
  if (id === undefined)
    throw new UsageError('missing profile id (or set defaultProfile in devicelab.config.ts)', usage);
  return id;
}

/** Resolves a profile id or file for a command (rule errors are reported, not thrown, unless `strict`). */
export async function resolveForCommand(
  ctx: CliContext,
  input: ProfileInput,
  options: { strict?: boolean; check?: false } = {},
): Promise<Resolution> {
  return resolveProfileInput(input, {
    repository: await ctx.repository(),
    cwd: ctx.cwd,
    throwOnRuleErrors: options.strict ?? false,
    ...(options.check === false ? { check: false } : {}),
  });
}

/** A usage error for an unknown id, with suggestions. */
export function unknownId(what: string, id: string, known: readonly string[]): UsageError {
  const s = closestIds(id, known);
  return new UsageError(`unknown ${what} "${id}"${s.length ? `; did you mean ${s.join(', ')}?` : ''}`);
}

export async function readJsonFile(file: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new UsageError(`cannot read ${what} ${file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw devicelabError('EB_PROFILE_INVALID', `${what} ${file} is not valid JSON: ${(e as Error).message}`, {
      reason: 'PARSE',
      file,
      cause: e,
    });
  }
}

/** One-line source of a profile value: the top provenance step, with the dataset label when there is one. */
export function sourceOf(res: Resolution, path: string, full = false): string {
  const info = provenanceAt(res.resolved, path);
  if (!info) return '';
  if (full) return formatChain(info);
  const step = info.chain[0];
  if (!step) return '';
  const entry =
    step.entry && 'provenance' in step.entry ? `, ${step.entry.provenance} ${step.entry.confidence.score}` : '';
  return `${step.label}${entry}`;
}

/** Parses `--set path=value` (value as JSON when it parses, else a string) into a nested object. */
export function parseSets(sets: readonly string[]): Record<string, unknown> | undefined {
  if (sets.length === 0) return undefined;
  const out: Record<string, unknown> = {};
  for (const s of sets) {
    const eq = s.indexOf('=');
    if (eq <= 0) throw new UsageError(`--set expects path=value, got "${s}"`);
    const path = s.slice(0, eq).split('.');
    const raw = s.slice(eq + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // a plain string
    }
    let cur = out;
    path.forEach((seg, i) => {
      if (i === path.length - 1) {
        cur[seg] = value;
        return;
      }
      if (typeof cur[seg] !== 'object' || cur[seg] === null) cur[seg] = {};
      cur = cur[seg] as Record<string, unknown>;
    });
  }
  return out;
}

export const HOST_OPTIONS: ParseArgsOptionsConfig = {
  'host-gpu': { type: 'string' },
  'host-os': { type: 'string' },
  'host-os-version': { type: 'string' },
  'host-arch': { type: 'string' },
};

const OSES: readonly string[] = OsName.options;
const ARCHES: readonly string[] = Arch.options;

/** The `host` launch option from `--host-*` flags. */
export function hostFromFlags(values: Values): Record<string, string> | undefined {
  const host: Record<string, string> = {};
  const os = str(values['host-os']);
  const arch = str(values['host-arch']);
  if (os !== undefined) {
    if (!OSES.includes(os)) throw new UsageError(`--host-os must be one of ${OSES.join(', ')}`);
    host.os = os;
  }
  if (arch !== undefined) {
    if (!ARCHES.includes(arch)) throw new UsageError(`--host-arch must be one of ${ARCHES.join(', ')}`);
    host.arch = arch;
  }
  const osVersion = str(values['host-os-version']);
  if (osVersion !== undefined) host.osVersion = osVersion;
  const gpu = str(values['host-gpu']);
  if (gpu !== undefined) host.gpu = gpu;
  return Object.keys(host).length ? host : undefined;
}

/** The planning host from `--host-*` flags over this machine's OS and architecture (no GPU unless given). */
export function hostInfo(values: Values): HostInfo {
  const f = hostFromFlags(values) ?? {};
  const d = hostPlatform();
  return {
    os: (f.os ?? d.os) as HostInfo['os'],
    arch: (f.arch ?? d.arch) as HostInfo['arch'],
    ...(f.osVersion === undefined ? {} : { osVersion: f.osVersion }),
    ...(f.gpu === undefined ? {} : { gpu: parseHostGpu(f.gpu) }),
  };
}
