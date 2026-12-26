/**
 * `env.update(patch)` (plans/09 "Runtime changes during a test", plans/03 section 3 "Runtime overrides"): changes
 * profile fields of a running environment without relaunching.
 *
 * 1. The patch is checked against @devicelab/profiles' runtime rules (`RUNTIME_FIELDS`): a field that needs a relaunch
 *    (`locale`, `cpu.*`, `gpu.*`, the browser itself, ...) is refused with `EB_PROFILE_INVALID` / `RUNTIME_FIELD`,
 *    naming each one, and nothing changes.
 * 2. The profile is resolved again with the patch as its highest layer (layer `runtime`, source `runtime:<n>`), so
 *    every changed value's provenance names the update; schema and rules run as at launch.
 * 3. The engine applies the changed values: full mode with the plan's own CDP commands, to the browser target and
 *    every page, iframe and worker already open and to those opened later, in the environment's browser contexts too;
 *    lite mode through the session's platform values, in every page and frame window.
 * 4. The changed entries are read back, and the report keeps the update in `runtimeUpdates`.
 */
import type { RuntimeChange } from '@devicelab/profiles';
import { applyRuntimeUpdate, type Resolution, RUNTIME_FIELDS } from '@devicelab/profiles';
import type { ProfileLayer, RuntimeUpdateRecord } from '@devicelab/schema';
import { devicelabError, isDeviceLabError } from './errors.js';

export type { RuntimeUpdateRecord };

/** The fields `env.update()` accepts (an object field covers everything under it). */
export const UPDATABLE_FIELDS: readonly string[] = RUNTIME_FIELDS;

/** The profile with the patch as its runtime layer, and the profile paths that changed. */
export async function resolveRuntimeUpdate(
  profile: Resolution,
  patch: ProfileLayer,
): Promise<{ resolution: Resolution; changes: RuntimeChange[]; source: string; label: string }> {
  try {
    const { resolution, changes } = await applyRuntimeUpdate(profile, patch);
    const layer = resolution.resolved.layers.at(-1);
    const source = layer?.source ?? 'runtime';
    const label = (resolution.plan.sources[source] as { label?: string } | undefined)?.label ?? source;
    return { resolution, changes, source, label };
  } catch (e) {
    if (isDeviceLabError(e) && e.reason === 'RUNTIME_FIELD') {
      const refused = (e.details as { refused?: string[] }).refused ?? [];
      throw devicelabError(
        'EB_PROFILE_INVALID',
        `env.update() cannot change ${refused.join(', ')} while the session runs: ${refused.length > 1 ? 'they need' : 'it needs'} a relaunch`,
        {
          reason: 'RUNTIME_FIELD',
          details: { refused, runtimeFields: [...RUNTIME_FIELDS] },
          fix: `pass ${refused.join(', ')} as launch() overrides (or newContext() overrides) instead; env.update() accepts ${RUNTIME_FIELDS.join(', ')}`,
          cause: e,
        },
      );
    }
    throw e;
  }
}

/** The history record of one update. */
export function runtimeUpdateRecord(input: {
  seq: number;
  at: Date;
  source: string;
  label: string;
  patch: ProfileLayer;
  changes: RuntimeChange[];
  entries: readonly string[];
  mechanisms: readonly string[];
  targets?: number;
  evidence?: readonly string[];
  warnings?: readonly string[];
}): RuntimeUpdateRecord {
  return {
    seq: input.seq,
    at: input.at.toISOString(),
    source: input.source,
    label: input.label,
    patch: structuredClone(input.patch),
    changes: input.changes.map((c) => ({ field: c.field, from: structuredClone(c.from), to: structuredClone(c.to) })),
    entries: [...input.entries],
    mechanisms: [...input.mechanisms],
    ...(input.targets === undefined ? {} : { targets: input.targets }),
    ...(input.evidence?.length ? { evidence: [...input.evidence] } : {}),
    ...(input.warnings?.length ? { warnings: [...input.warnings] } : {}),
  };
}

/** Runs calls of `fn` one after another (a failed call does not block the next). */
export function serialised<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  let last: Promise<unknown> = Promise.resolve();
  return (...args) => {
    const run = last.then(() => fn(...args));
    last = run.catch(() => undefined);
    return run;
  };
}
