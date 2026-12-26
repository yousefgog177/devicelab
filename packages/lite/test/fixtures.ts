import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRepository, parsePart, type Repository, type Resolution, resolveProfile } from '@devicelab/profiles';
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

/** Device parts the repository does not carry yet (camera, microphone and gamepad), for device API tests. */
export const DEVICE_PARTS: Record<string, { label: string; vendorId?: string; productId?: string }> = {
  'gamepad/xbox-series': { label: 'Xbox Wireless Controller', vendorId: '0x045e', productId: '0x0b13' },
  'camera/integrated-hd': { label: 'Integrated HD Camera' },
  'mic/integrated-array': { label: 'Microphone Array' },
};

let withParts: Promise<Repository> | undefined;
/** The repository with {@link DEVICE_PARTS} added. */
function deviceRepository(): Promise<Repository> {
  withParts ??= openRepository(path.join(repoRoot, 'profiles')).then((base) => ({
    ...base,
    listProfiles: () => base.listProfiles(),
    listParts: (kind) => base.listParts(kind),
    listMatrices: () => base.listMatrices(),
    getProfile: (id) => base.getProfile(id),
    getMatrix: (name) => base.getMatrix(name),
    async getPart(ref) {
      const data = DEVICE_PARTS[ref];
      if (!data) return base.getPart(ref);
      const [kind, id] = ref.split('/');
      return parsePart({ kind, id, version: 1, data });
    },
  }));
  return withParts;
}

/** The target profile with overrides that may name the {@link DEVICE_PARTS} (rules off). */
export async function resolveWithDevices(overrides: ProfileLayer): Promise<Resolution> {
  return resolveProfile(PROFILE_ID, { repository: await deviceRepository(), overrides, check: false });
}
