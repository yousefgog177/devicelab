/**
 * Turning what `launch(profile)` receives into a resolved profile (plans/09 "`launch(profile, options)`"): a profile
 * id from the repository, a path to a profile file, or a profile object. Every form goes through @devicelab/profiles'
 * resolver, which validates with the Zod schema and runs the rules engine (@devicelab/rules) before anything starts.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { openRepository, type Repository, Resolution, type ResolveOptions, resolveProfile } from '@devicelab/profiles';
import type { Profile, ProfileLayer } from '@devicelab/schema';
import { devicelabError } from './errors.js';

/** A profile id, a profile file path, a profile object, or an already resolved profile (a matrix entry). */
export type ProfileInput = string | Profile | Resolution;

export interface ProfileRefOptions {
  repository: Repository;
  /** Base directory for profile file paths; default `process.cwd()`. */
  cwd?: string;
  overrides?: ProfileLayer;
  check?: ResolveOptions['check'];
  /** Default true: rule errors throw `EB_RULE_VIOLATION`. */
  throwOnRuleErrors?: boolean;
}

/** Opens the profile repository at `dir` (indexed now, files parsed on first use). */
export function profileRepository(dir: string): Promise<Repository> {
  return openRepository(path.resolve(dir));
}

/** Levenshtein distance, for "did you mean" suggestions. */
export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0] as number;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j] as number;
      prev[j] = Math.min(up + 1, (prev[j - 1] as number) + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length] as number;
}

/** Up to `max` known ids closest to `id` by edit distance (substring matches are always candidates). */
export function closestIds(id: string, known: readonly string[], max = 3): string[] {
  const needle = id.toLowerCase();
  return known
    .map((k) => {
      const lower = k.toLowerCase();
      const contains = lower.includes(needle) || needle.includes(lower);
      return { k, contains, score: editDistance(needle, lower) };
    })
    .filter((x) => x.contains || x.score <= Math.max(3, Math.floor(id.length / 3)))
    .sort((a, b) => a.score - b.score || a.k.localeCompare(b.k))
    .slice(0, max)
    .map((x) => x.k);
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

const looksLikePath = (s: string) => s.endsWith('.json') || s.includes('/') || s.includes('\\');

/**
 * The error for an id that is neither a profile in the repository nor a profile file. `details.argument` marks it as
 * a lookup of what the caller passed (the CLI reports it as a usage error).
 */
export function profileNotFound(id: string, repository: Repository): Error {
  const suggestions = closestIds(id, repository.listProfiles());
  const where = repository.root ? ` in ${repository.root}` : '';
  return devicelabError(
    'EB_PROFILE_INVALID',
    `profile "${id}" was not found${where}${suggestions.length ? `; did you mean ${suggestions.join(', ')}?` : ''}`,
    {
      reason: 'PROFILE_NOT_FOUND',
      details: { id, suggestions, argument: true, ...(repository.root ? { profilesDir: repository.root } : {}) },
      fix: suggestions.length
        ? `use one of: ${suggestions.join(', ')}`
        : 'check the id, or set profilesDir (DEVICELAB_PROFILES_DIR, --profiles-dir) to the repository that has it',
    },
  );
}

/** Resolves a profile id, a profile file path or a profile object (with the rules, unless `check: false`). */
export async function resolveProfileInput(input: ProfileInput, options: ProfileRefOptions): Promise<Resolution> {
  const { repository } = options;
  const resolveOptions: ResolveOptions = {
    repository,
    ...(options.overrides === undefined ? {} : { overrides: options.overrides }),
    ...(options.check === undefined ? {} : { check: options.check }),
    ...(options.throwOnRuleErrors === undefined ? {} : { throwOnRuleErrors: options.throwOnRuleErrors }),
  };
  if (input instanceof Resolution) {
    if (options.overrides !== undefined) {
      throw devicelabError(
        'EB_CONFIG_INVALID',
        `profile ${input.id} is already resolved; overrides cannot be applied to it`,
        {
          fix: 'pass the overrides when resolving the profile or matrix (resolveMatrix(name, { overrides }))',
        },
      );
    }
    return input;
  }
  if (typeof input !== 'string') return resolveProfile(input, resolveOptions);
  if (repository.listProfiles().includes(input)) return resolveProfile(input, resolveOptions);
  const file = path.resolve(options.cwd ?? process.cwd(), input);
  if (looksLikePath(input) && (await isFile(file))) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, 'utf8'));
    } catch (e) {
      throw devicelabError('EB_PROFILE_INVALID', `${file} is not valid JSON: ${(e as Error).message}`, {
        reason: 'PARSE',
        file,
        cause: e,
      });
    }
    return resolveProfile(raw as Profile, resolveOptions);
  }
  throw profileNotFound(input, repository);
}

/** JSON with sorted object keys, for hashing. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** `sha256:<hex>` of the resolved profile value (the profile hash evidence is keyed on, ADR 0010 §4). */
export function profileHash(resolution: Resolution): string {
  return `sha256:${createHash('sha256').update(canonicalJson(resolution.value)).digest('hex')}`;
}
