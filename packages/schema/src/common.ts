/**
 * Shared primitives: identifiers, references, dates and the provenance vocabulary.
 *
 * Provenance labels and confidence follow the GPU dataset (research/gpu-dataset/phase0-plan.md section 3 and
 * research/schemas/gpu-dataset-record.schema.json), so a value taken from a dataset keeps its label unchanged.
 * The label rules are expressed structurally (discriminated unions on `provenance` and `band`) rather than with
 * refinements, so the exported JSON Schema enforces the same rules as the Zod schema.
 */
import * as z from 'zod';

/** Current profile schema version (plans/02 "Versioning", plans/03 section 1.1 `schemaVersion`). */
export const CURRENT_SCHEMA_VERSION = 1;
/** Every schema version this package can load (older ones are migrated on load). */
export const SUPPORTED_SCHEMA_VERSIONS = [1] as const;

export const ID_PATTERN = /^[a-z0-9-]{3,120}$/;
/** Profile, matrix and part id: `[a-z0-9-]{3,120}` (plans/03 section 1.1). */
export const Id = z.string().regex(ID_PATTERN, 'ids are 3-120 characters of a-z, 0-9 and -');

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected a YYYY-MM-DD date');

/** Lower-case PCI-style hex id, as the GPU dataset writes them (`0x10de`). */
export const HexId = z.string().regex(/^0x[0-9a-f]{4}$/, 'expected a 4-digit lower-case hex id such as 0x10de');

/** Parts whose files live directly under `profiles/parts/<kind>/`. */
export const CORE_PART_KINDS = ['browser', 'os', 'cpu', 'gpu', 'display', 'fonts', 'theme', 'network'] as const;
/** Device parts, which live under `profiles/parts/devices/<kind>/` (plans/03 section 2 layout). */
export const DEVICE_PART_KINDS = ['camera', 'mic', 'speaker', 'gamepad', 'usb', 'hid', 'bluetooth', 'xr'] as const;
export const PART_KINDS = [...CORE_PART_KINDS, ...DEVICE_PART_KINDS] as const;
export const PartKind = z.enum(PART_KINDS);
export type PartKind = z.infer<typeof PartKind>;
export type CorePartKind = (typeof CORE_PART_KINDS)[number];
export type DevicePartKind = (typeof DEVICE_PART_KINDS)[number];

/** A part reference `"<kind>/<id>"`, for one kind. */
export function partRef<K extends PartKind>(kind: K) {
  return z
    .string()
    .regex(new RegExp(`^${kind}/[a-z0-9-]{3,120}$`), `expected a ${kind} part reference such as "${kind}/<id>"`);
}
/** A part reference of any kind. */
export const AnyPartRef = z
  .string()
  .regex(new RegExp(`^(${PART_KINDS.join('|')})/[a-z0-9-]{3,120}$`), 'expected a part reference "<kind>/<id>"');

// ---------------------------------------------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------------------------------------------

/** `measured`, `public` or `inferred` (phase0-plan.md section 3.1). A label never changes in place. */
export const ProvenanceLabel = z
  .enum(['measured', 'public', 'inferred'])
  .meta({ id: 'ProvenanceLabel', description: 'phase0-plan.md section 3.1 provenance label' });
export type ProvenanceLabel = z.infer<typeof ProvenanceLabel>;

const basis = z.string().optional();

/** Confidence with the band/score coupling of phase0-plan.md section 3.3: high >= 0.8, medium 0.5-0.8, low < 0.5. */
export const Confidence = z
  .discriminatedUnion('band', [
    z.strictObject({ band: z.literal('high'), score: z.number().min(0.8).max(1), basis }),
    z.strictObject({ band: z.literal('medium'), score: z.number().min(0.5).lt(0.8), basis }),
    z.strictObject({ band: z.literal('low'), score: z.number().min(0).lt(0.5), basis }),
  ])
  .meta({ id: 'Confidence' });
export type Confidence = z.infer<typeof Confidence>;

/** Confidence of an inferred value: as {@link Confidence}, capped at 0.9. */
export const InferredConfidence = z
  .discriminatedUnion('band', [
    z.strictObject({ band: z.literal('high'), score: z.number().min(0.8).max(0.9), basis }),
    z.strictObject({ band: z.literal('medium'), score: z.number().min(0.5).lt(0.8), basis }),
    z.strictObject({ band: z.literal('low'), score: z.number().min(0).lt(0.5), basis }),
  ])
  .meta({ id: 'InferredConfidence' });

/** Status of a value that still needs validation (dataset vocabulary). Inferred values start `unverified`. */
export const VerificationStatus = z.enum(['unverified', 'needs-probe', 'needs-device', 'blocked-licence']);
export type VerificationStatus = z.infer<typeof VerificationStatus>;

/** Inference rule id (phase0-plan.md section 3.2), for example `R-ARCH-INHERIT-D3D11CAPS`. */
export const InferenceMethod = z
  .string()
  .regex(/^R-[A-Z0-9-]+$/, 'expected an inference rule id such as R-ARCH-INHERIT');

/** Where a value is known to hold (dataset `validFor`). */
export const ValidFor = z
  .strictObject({
    browsers: z.array(z.string()).optional(),
    os: z.array(z.string()).optional(),
    backend: z.array(z.string()).optional(),
    driverBranch: z.string().optional(),
  })
  .meta({ id: 'ValidFor' });
export type ValidFor = z.infer<typeof ValidFor>;

const FieldKey = z.string().regex(/^[A-Za-z0-9_.:@+-]+$/);

/**
 * Capture metadata of a measured value (research/schemas/gpu-dataset-record.schema.json `captureMeta`): the captures
 * the value was read in and their context. Optional on measured provenance entries; GPU part entries name their record
 * and `validFor` instead.
 */
export const CaptureMeta = z
  .strictObject({
    captureIds: z.array(z.string()).optional(),
    browser: z.string().optional(),
    browserVersion: z.string().optional(),
    os: z.string().optional(),
    osVersion: z.string().optional(),
    driverVersion: z.string().optional(),
    backend: z.string().optional(),
    date: z.string().optional(),
    reference: z.boolean().optional(),
    agreement: z.string().optional(),
  })
  .meta({ id: 'CaptureMeta' });
export type CaptureMeta = z.infer<typeof CaptureMeta>;

/**
 * Builds the three labelled entry variants. Measured and public entries never carry a `method`; inferred entries
 * need `method` and `status` and a confidence of at most 0.9 (gpu-dataset-part.schema.json `provenanceEntry`).
 */
function labelledEntry<M extends z.ZodRawShape = Record<never, never>>(
  record: z.ZodString,
  extra: { note?: z.ZodOptional<z.ZodString> },
  id: string,
  measuredExtra: M = {} as M,
) {
  const common = {
    record,
    field: FieldKey.optional(),
    validFor: ValidFor.optional(),
    ...extra,
  };
  return z
    .discriminatedUnion('provenance', [
      z.strictObject({
        ...common,
        provenance: z.literal('measured'),
        confidence: Confidence,
        status: VerificationStatus.optional(),
        ...measuredExtra,
      }),
      z.strictObject({
        ...common,
        provenance: z.literal('public'),
        confidence: Confidence,
        status: VerificationStatus.optional(),
      }),
      z.strictObject({
        ...common,
        provenance: z.literal('inferred'),
        confidence: InferredConfidence,
        method: InferenceMethod,
        status: VerificationStatus,
      }),
    ])
    .meta({ id });
}

/** A provenance entry that carries a dataset label and confidence. */
export const LabelledProvenanceEntry = labelledEntry(
  z.string().min(1),
  { note: z.string().optional() },
  'LabelledProvenanceEntry',
  { capture: CaptureMeta.optional() },
);
export type LabelledProvenanceEntry = z.infer<typeof LabelledProvenanceEntry>;

/** A provenance entry that only names its record (the plans/03 section 2 example form). */
export const RecordProvenanceEntry = z
  .strictObject({
    record: z.string().min(1),
    field: FieldKey.optional(),
    validFor: ValidFor.optional(),
    note: z.string().optional(),
  })
  .meta({ id: 'RecordProvenanceEntry' });

/** Any provenance entry: labelled (dataset values) or record-only (hand-written or not yet labelled values). */
export const ProvenanceEntry = z
  .union([LabelledProvenanceEntry, RecordProvenanceEntry])
  .meta({ id: 'ProvenanceEntry' });
export type ProvenanceEntry = z.infer<typeof ProvenanceEntry>;

/** The GPU dataset's own entry: always labelled, record pointing at a dataset record. */
export const GpuProvenanceEntry = labelledEntry(
  z
    .string()
    .regex(
      /^research\/gpu-dataset\/records\/[a-z0-9-]+\.json#gpurec-[a-z0-9-]+$/,
      'expected research/gpu-dataset/records/<file>.json#gpurec-<id>',
    ),
  {},
  'GpuProvenanceEntry',
);
export type GpuProvenanceEntry = z.infer<typeof GpuProvenanceEntry>;

/** Keys of a part's provenance map: JSON paths under `data` (plans/03 section 2). */
export const PART_PROVENANCE_PATH = /^data(\.[A-Za-z0-9_+@:-]+)*$/;
/** Keys of a profile's provenance map: dotted profile paths. */
export const PROFILE_PROVENANCE_PATH = /^[A-Za-z0-9_$]+(\.[A-Za-z0-9_+@:$-]+)*$/;

export const PartProvenanceMap = z
  .record(z.string().regex(PART_PROVENANCE_PATH, 'provenance keys are JSON paths under data'), ProvenanceEntry)
  .meta({ id: 'PartProvenanceMap' });
export type PartProvenanceMap = z.infer<typeof PartProvenanceMap>;

export const ProfileProvenanceMap = z
  .record(z.string().regex(PROFILE_PROVENANCE_PATH, 'provenance keys are dotted profile paths'), ProvenanceEntry)
  .meta({ id: 'ProfileProvenanceMap' });
export type ProfileProvenanceMap = z.infer<typeof ProfileProvenanceMap>;
