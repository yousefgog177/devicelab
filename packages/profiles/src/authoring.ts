/**
 * Authoring helpers behind `devicelab profile new` and `devicelab part new` (plans/03 sections 2 and 7): a profile
 * file composed from part references, `extends` and explicit values, and a part skeleton that passes the part schema
 * and lists every field it has no value for under `meta.missing`.
 */
import {
  CORE_PART_KINDS,
  DEVICE_PART_KINDS,
  PART_SCHEMAS,
  type PartFile,
  type PartKind,
  type ProvenanceEntry,
} from '@devicelab/schema';
import { profileError } from './errors.js';
import { canonicalProfile } from './file-format.js';
import { formatPath, isPlainObject } from './paths.js';
import { parsePart } from './repository.js';

/**
 * Why a value is missing, as `meta.missing` entries state it. The same list as @devicelab/data-pipeline's
 * `MISSING_STATUSES`, whose part check rejects any other status.
 */
export const MISSING_STATUSES = [
  'needs-probe',
  'needs-device',
  'needs-build',
  'needs-decision',
  'not-in-research',
] as const;
export type MissingStatus = (typeof MISSING_STATUSES)[number];

/** Profile list a device part kind is named in (`devices.cameras: ["camera/…"]`); usb and hid have none. */
export const DEVICE_REF_LISTS: Readonly<Partial<Record<PartKind, string>>> = {
  camera: 'cameras',
  mic: 'microphones',
  speaker: 'speakers',
  gamepad: 'gamepads',
  bluetooth: 'bluetooth',
  xr: 'xr',
};

const REF = /^([a-z]+)\/([a-z0-9-]{3,120})$/;

export interface NewProfileInput {
  id: string;
  /** Part references (`gpu/nvidia-rtx-5080`, `camera/integrated-hd`): one per core kind, any number of device parts. */
  from?: readonly string[];
  extends?: readonly string[];
  description?: string;
  tags?: readonly string[];
  /** Values to write, as a nested object (`{ gpu: { backend: 'd3d11' } }`), merged over the part references. */
  values?: Readonly<Record<string, unknown>>;
  /** Provenance entry written for every value in `values` that has no entry yet. */
  provenance?: ProvenanceEntry;
  /** `$schema` to write first, when given. */
  schema?: string;
}

function leafPaths(value: unknown, segs: string[] = []): string[][] {
  if (isPlainObject(value) && Object.keys(value).length > 0) {
    return Object.entries(value).flatMap(([k, v]) => leafPaths(v, [...segs, k]));
  }
  return [segs];
}

function mergeInto(target: Record<string, unknown>, source: Readonly<Record<string, unknown>>): void {
  for (const [k, v] of Object.entries(source)) {
    const cur = target[k];
    if (isPlainObject(cur) && isPlainObject(v)) mergeInto(cur, v);
    else target[k] = v;
  }
}

/**
 * A new profile file object (keys in canonical order). Throws `EB_PROFILE_INVALID` for a malformed reference, two
 * parts of the same core kind, or a part kind profiles do not reference; the caller resolves the result to check it.
 */
export function newProfile(input: NewProfileInput): Record<string, unknown> {
  const profile: Record<string, unknown> = {};
  if (input.schema !== undefined) profile.$schema = input.schema;
  profile.id = input.id;
  const ext = input.extends ?? [];
  if (ext.length === 1) profile.extends = ext[0];
  else if (ext.length > 1) profile.extends = [...ext];
  if (input.description !== undefined) profile.description = input.description;
  if (input.tags !== undefined && input.tags.length > 0) profile.tags = [...input.tags];

  const devices: Record<string, string[]> = {};
  for (const ref of input.from ?? []) {
    const m = REF.exec(ref);
    const kind = m?.[1] as PartKind | undefined;
    if (!m || kind === undefined || !Object.hasOwn(PART_SCHEMAS, kind)) {
      throw profileError('SCHEMA', `"${ref}" is not a part reference <kind>/<id>`, { details: { argument: true } });
    }
    if ((CORE_PART_KINDS as readonly string[]).includes(kind)) {
      if (profile[kind] !== undefined) {
        throw profileError('SCHEMA', `two ${kind} parts given (${(profile[kind] as { ref: string }).ref}, ${ref})`, {
          details: { argument: true },
        });
      }
      profile[kind] = { ref };
      continue;
    }
    const list = DEVICE_REF_LISTS[kind];
    if (list === undefined) {
      throw profileError('SCHEMA', `${kind} parts are not referenced from profiles (devices.${kind} is inline)`, {
        details: { argument: true },
      });
    }
    devices[list] = [...(devices[list] ?? []), ref];
  }
  if (Object.keys(devices).length > 0) profile.devices = devices;
  if (input.values !== undefined) {
    mergeInto(profile, input.values);
    if (input.provenance !== undefined) {
      const map: Record<string, ProvenanceEntry> = {};
      for (const segs of leafPaths(input.values)) map[formatPath(segs)] = { ...input.provenance };
      profile.provenance = map;
    }
  }
  return canonicalProfile(profile);
}

// ---------------------------------------------------------------------------------------------------------------

export interface PartSkeletonInput {
  kind: PartKind;
  id: string;
  /** Values under `data`, as a nested object. Every leaf gets a provenance entry from `record`. */
  values?: Readonly<Record<string, unknown>>;
  /** The record the values come from (`research/hardware/cpu.json#intel-core-i5-1235u`); required with `values`. */
  record?: string;
  /** `meta.label`; default `<kind>/<id>`. */
  label?: string;
  /** Status of the `meta.missing` entries; default `not-in-research`. */
  missingStatus?: MissingStatus;
  /** `$schema` to write first, when given. */
  schema?: string;
}

/** The fields of a part kind's `data`, and which of them the schema requires. */
export function partDataFields(kind: PartKind): { name: string; required: boolean }[] {
  const file = PART_SCHEMAS[kind] as unknown as { shape: { data: { shape: Record<string, SafeParser> } } };
  return Object.entries(file.shape.data.shape).map(([name, schema]) => ({
    name,
    required: !schema.safeParse(undefined).success,
  }));
}
interface SafeParser {
  safeParse(v: unknown): { success: boolean };
}

/**
 * A part file skeleton: `version` 1, the given values with their provenance, `meta.status: "draft"`, and a
 * `meta.missing` entry for every top-level data field without a value. It passes the part schema (checked here).
 *
 * GPU parts are generated from the GPU dataset (`meta.recordId`, labelled provenance on every value), so a skeleton is
 * refused for them, as it is when a field the schema requires has no value.
 */
export function partSkeleton(input: PartSkeletonInput): PartFile {
  const { kind, id } = input;
  if (kind === 'gpu') {
    throw profileError(
      'SCHEMA',
      'GPU parts are generated from GPU dataset records (research/gpu-dataset), not written by hand; see packages/profiles/scripts/copy-gpu-parts.ts',
      { details: { argument: true } },
    );
  }
  if (
    !(CORE_PART_KINDS as readonly string[]).includes(kind) &&
    !(DEVICE_PART_KINDS as readonly string[]).includes(kind)
  ) {
    throw profileError('SCHEMA', `unknown part kind ${kind}`, { details: { argument: true } });
  }
  const data: Record<string, unknown> = structuredClone({ ...(input.values ?? {}) });
  const fields = partDataFields(kind);
  const absentRequired = fields.filter((f) => f.required && data[f.name] === undefined).map((f) => f.name);
  if (absentRequired.length > 0) {
    throw profileError(
      'SCHEMA',
      `${kind} parts need ${absentRequired.map((n) => `data.${n}`).join(', ')}: give ${absentRequired.length === 1 ? 'it' : 'them'} a value (with the record it comes from)`,
      { details: { argument: true, missing: absentRequired } },
    );
  }
  const leaves = leafPaths(data).filter((s) => s.length > 0);
  if (leaves.length > 0 && input.record === undefined) {
    throw profileError('SCHEMA', 'values need the record they come from (provenance)', {
      details: { argument: true },
    });
  }
  const provenance: Record<string, ProvenanceEntry> = {};
  for (const segs of leaves) provenance[`data.${segs.join('.')}`] = { record: input.record as string };
  const status = input.missingStatus ?? 'not-in-research';
  const missing: Record<string, unknown> = {};
  for (const f of fields) {
    if (data[f.name] !== undefined) continue;
    missing[`data.${f.name}`] = { status, reason: 'no value yet: the part was created as a skeleton' };
  }
  const part: Record<string, unknown> = {
    ...(input.schema === undefined ? {} : { $schema: input.schema }),
    kind,
    id,
    version: 1,
    data,
    ...(leaves.length > 0 ? { provenance } : {}),
    meta: {
      status: 'draft',
      label: input.label ?? `${kind}/${id}`,
      ...(Object.keys(missing).length > 0 ? { missing } : {}),
    },
  };
  parsePart(part);
  return part as PartFile;
}
