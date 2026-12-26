import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Resolution, resolveProfile } from '@devicelab/profiles';
import type { ProfileLayer } from '@devicelab/schema';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const PROFILE_ID = 'example-win11-edge-rtx5070ti-1440p';

let cached: Promise<Resolution> | undefined;
/** The target profile, resolved once per test file. */
export function targetProfile(): Promise<Resolution> {
  cached ??= resolveProfile(PROFILE_ID, { repository: path.join(repoRoot, 'profiles') });
  return cached;
}

/** The target profile with launch-style overrides (rules off: tests combine values freely). */
export function resolveWith(overrides: ProfileLayer): Promise<Resolution> {
  return resolveProfile(PROFILE_ID, { repository: path.join(repoRoot, 'profiles'), overrides, check: false });
}

export function readRepoJson<T = unknown>(rel: string): T {
  return JSON.parse(readFileSync(path.join(repoRoot, rel), 'utf8')) as T;
}
