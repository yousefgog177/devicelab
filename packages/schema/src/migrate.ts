/**
 * Profile schema migrations (plans/02 "Versioning"): a profile file with an older `schemaVersion` is rewritten to the
 * current one on load. Version 1 is the first, so the table is empty; each entry upgrades from its key to key + 1.
 */
import { CURRENT_SCHEMA_VERSION } from './common.js';
import { DeviceLabError } from './errors.js';

type Migration = (profile: Record<string, unknown>) => Record<string, unknown>;
const MIGRATIONS: Readonly<Record<number, Migration>> = {};

/** Returns the profile at the current schema version (a copy when a migration ran). */
export function migrateProfile(raw: unknown, file?: string): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  let profile = raw as Record<string, unknown>;
  const declared = profile.schemaVersion;
  if (declared === undefined) return raw;
  if (typeof declared !== 'number' || !Number.isInteger(declared)) return raw; // the schema reports it
  if (declared > CURRENT_SCHEMA_VERSION) {
    throw new DeviceLabError(
      'EB_PROFILE_INVALID',
      `schemaVersion ${declared} is newer than this devicelab supports (${CURRENT_SCHEMA_VERSION})`,
      { reason: 'SCHEMA_VERSION', ...(file === undefined ? {} : { file }) },
    );
  }
  for (let v = declared; v < CURRENT_SCHEMA_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) {
      throw new DeviceLabError('EB_PROFILE_INVALID', `no migration from schemaVersion ${v}`, {
        reason: 'SCHEMA_VERSION',
        ...(file === undefined ? {} : { file }),
      });
    }
    profile = { ...step(profile), schemaVersion: v + 1 };
  }
  return profile;
}
