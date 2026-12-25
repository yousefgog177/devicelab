/**
 * Runtime overrides (plans/03 section 3 "Runtime overrides"): `session.update()` changes fields during a session.
 * This module recomposes the profile with the update as the highest layer and reports what changed; the engines
 * apply the change and fire the browser's events. Only the fields in the section 3 table may change at runtime.
 */
import type { ProfileLayer } from '@devicelab/schema';
import { profileError } from './errors.js';
import { deepEqual, formatPath, isPlainObject, isPrefix, parsePath } from './paths.js';
import { compose, type Resolution, validateLayer } from './resolve.js';

/** Fields that can change during a session (plans/03 section 3). `permissions` covers every permission. */
export const RUNTIME_FIELDS = [
  'theme.colorScheme',
  'theme.contrast',
  'theme.reducedMotion',
  'theme.forcedColors',
  'display.viewport',
  'browser.settings.zoom',
  'display.orientation',
  'display.screens',
  'network.shaping',
  'browser.settings.languages',
  'timezone',
  'permissions',
  'devices.cameras',
  'devices.microphones',
  'devices.geolocation',
  'devices.sensors',
  'devices.battery',
  'input.touch',
] as const;

const RUNTIME_SEGS = RUNTIME_FIELDS.map((f) => parsePath(f));

export interface RuntimeChange {
  field: string;
  from: unknown;
  to: unknown;
}

/** Paths a patch writes (leaves, directives, deletions, replaced objects). */
function writtenPaths(value: unknown, base: string[], out: string[][]): void {
  if (!isPlainObject(value) || '$append' in value || '$remove' in value || '$replace' in value) {
    out.push(base);
    return;
  }
  const keys = Object.keys(value);
  if (keys.length === 0) out.push(base);
  for (const k of keys) writtenPaths(value[k], [...base, k], out);
}

function leafDiff(a: unknown, b: unknown, base: string[], out: RuntimeChange[]): void {
  if (deepEqual(a, b)) return;
  if (isPlainObject(a) && isPlainObject(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) leafDiff(a[k], b[k], [...base, k], out);
    return;
  }
  out.push({ field: formatPath(base), from: a, to: b });
}

/** Applies a runtime update; returns the new resolution and the changed leaf fields. */
export async function applyRuntimeUpdate(
  resolution: Resolution,
  patch: ProfileLayer,
): Promise<{ resolution: Resolution; changes: RuntimeChange[] }> {
  const value = validateLayer(patch, 'runtime update');
  const written: string[][] = [];
  for (const [k, v] of Object.entries(value)) writtenPaths(v, [k], written);
  const refused = written.filter((segs) => !RUNTIME_SEGS.some((allowed) => isPrefix(allowed, segs)));
  if (refused.length > 0) {
    throw profileError(
      'RUNTIME_FIELD',
      `cannot change ${refused.map((s) => formatPath(s)).join(', ')} during a session; runtime fields are ${RUNTIME_FIELDS.join(', ')}`,
      { details: { refused: refused.map((s) => formatPath(s)) } },
    );
  }
  const n = resolution.plan.layers.filter((l) => l.layer === 'runtime').length + 1;
  const source = `runtime:${n}`;
  const next = await compose({
    ...resolution.plan,
    layers: [...resolution.plan.layers, { layer: 'runtime', source, value }],
    sources: { ...resolution.plan.sources, [source]: { layer: 'runtime', label: `runtime update ${n}` } },
    throwOnRuleErrors: true,
  });
  const changes: RuntimeChange[] = [];
  leafDiff(resolution.value, next.value, [], changes);
  return { resolution: next, changes };
}
