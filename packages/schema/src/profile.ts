/**
 * The profile (plans/03 section 1) in three forms:
 *
 * - {@link ResolvedProfileValue}: the fully composed profile after extends, refs, merge, defaults and derivation;
 * - {@link Profile}: a profile file as written (a layer: optional keys, `null` deletes, merge directives), plus the
 *   file-only keys `id`, `extends`, `schemaVersion`, `provenance` and `$schema`;
 * - {@link ResolvedProfile}: the serialisable resolution result: the value, its sparse provenance map, the sources the
 *   provenance points at, and the parts used.
 */
import * as z from 'zod';
import {
  CURRENT_SCHEMA_VERSION,
  Id,
  PartKind,
  ProfileProvenanceMap,
  ProvenanceEntry,
  SUPPORTED_SCHEMA_VERSIONS,
} from './common.js';
import { type Layer, toLayerSchema } from './layer.js';
import { PartFile } from './parts.js';
import {
  AutomationSection,
  Bcp47,
  BrowserSection,
  CpuSection,
  DevicesSection,
  DisplaySection,
  FontsSection,
  GpuSection,
  InputSection,
  MemorySection,
  NetworkSection,
  OsSection,
  PerformanceSection,
  PermissionsSection,
  RegionalSection,
  ThemeSection,
  TimeZone,
  Waiver,
} from './sections.js';

export const SchemaVersion = z
  .number()
  .int()
  .min(1)
  .refine((v) => (SUPPORTED_SCHEMA_VERSIONS as readonly number[]).includes(v), 'unsupported schemaVersion');

const SourcePath = z.string().regex(/^sources\/.+\.json$/, 'sources are paths under profiles/sources/');

/** Sections (everything except the file-only keys). */
const sectionShape = {
  description: z.string().optional(),
  tags: z.array(z.string()),
  sources: z.array(SourcePath),
  waive: z.array(Waiver).optional(),
  /**
   * The profile serves as a reference (a reference render or parity baseline), so every value must be backed:
   * `provenance.reference-no-inferred-gpu` rejects inferred GPU values in it.
   */
  reference: z.boolean().optional(),
  browser: BrowserSection,
  os: OsSection,
  cpu: CpuSection.optional(),
  gpu: GpuSection.optional(),
  display: DisplaySection.optional(),
  memory: MemorySection.optional(),
  locale: Bcp47,
  timezone: TimeZone,
  regional: RegionalSection.optional(),
  input: InputSection.optional(),
  fonts: FontsSection.optional(),
  theme: ThemeSection.optional(),
  network: NetworkSection.optional(),
  permissions: PermissionsSection.optional(),
  devices: DevicesSection.optional(),
  performance: PerformanceSection.optional(),
  automation: AutomationSection.optional(),
};

/** The composed profile value. `id`, `schemaVersion`, `browser.name`/`version`, `os.name`/`version` are required. */
export const ResolvedProfileValue = z
  .strictObject({ id: Id, schemaVersion: z.literal(CURRENT_SCHEMA_VERSION), ...sectionShape })
  .meta({ id: 'ResolvedProfileValue', title: 'devicelab resolved profile value' });
export type ResolvedProfileValue = z.infer<typeof ResolvedProfileValue>;

const SectionsOnly = z.strictObject(sectionShape);
type Sections = z.infer<typeof SectionsOnly>;

/** One layer of profile sections: what an override, a matrix axis value or a runtime update may contain. */
export type ProfileLayer = Omit<Layer<Sections>, '$replace'>;
const layerShape = (() => {
  const layered = toLayerSchema(SectionsOnly) as z.ZodObject<Record<string, z.ZodType>>;
  const { $replace: _drop, ...rest } = layered.shape;
  return rest;
})();
export const ProfileLayer = z
  .strictObject(layerShape)
  .meta({ id: 'ProfileLayer', title: 'devicelab profile layer' }) as unknown as z.ZodType<ProfileLayer>;

/** A profile file. */
export type Profile = {
  $schema?: string;
  id: string;
  extends?: string | string[];
  schemaVersion?: number;
  /** Dotted profile path -> provenance of a value written in this file (inherits to sub-paths). */
  provenance?: ProfileProvenanceMap;
} & ProfileLayer;
export const Profile = z
  .strictObject({
    $schema: z.string().optional(),
    id: Id,
    extends: z.union([Id, z.array(Id).min(1)]).optional(),
    schemaVersion: SchemaVersion.optional(),
    provenance: ProfileProvenanceMap.optional(),
    ...layerShape,
  })
  .meta({ id: 'Profile', title: 'devicelab profile' }) as unknown as z.ZodType<Profile>;

// ---------------------------------------------------------------------------------------------------------------
// Resolution result
// ---------------------------------------------------------------------------------------------------------------

/** The layer a value came from, lowest precedence first (plans/03 section 3 step 4, plus defaults and derivation). */
export const LAYER_KINDS = [
  'default',
  'part',
  'extends',
  'profile',
  'matrix',
  'override',
  'runtime',
  'derived',
] as const;
export const LayerKind = z.enum(LAYER_KINDS);
export type LayerKind = z.infer<typeof LayerKind>;

/**
 * One step of a value's provenance chain. `source` is a key of {@link ResolvedProfile.sources}; `path` is the
 * location inside that source (`data.webgl2.d3d11` for a part, `gpu.backend` for a profile).
 */
export const ProvenanceStep = z
  .strictObject({
    layer: LayerKind,
    source: z.string(),
    path: z.string(),
    op: z.enum(['set', 'replace', 'append', 'remove', 'delete', 'default', 'derive']),
    /** Profile paths a derived value was computed from. */
    from: z.array(z.string()).optional(),
  })
  .meta({ id: 'ProvenanceStep' });
export type ProvenanceStep = z.infer<typeof ProvenanceStep>;

/** What a provenance step points at: a part file, a profile file, a matrix, launch overrides, a runtime update. */
export const ProvenanceSource = z
  .strictObject({
    layer: LayerKind,
    /** Human-readable name: `part gpu/nvidia-rtx-5070-ti v1`, `profile win11-chromium-base`. */
    label: z.string(),
    file: z.string().optional(),
    kind: PartKind.optional(),
    id: z.string().optional(),
    version: z.number().int().optional(),
    /** The source's own provenance map (part `provenance` or profile `provenance`), keyed as in the file. */
    provenance: z.record(z.string(), ProvenanceEntry).optional(),
  })
  .meta({ id: 'ProvenanceSource' });
export type ProvenanceSource = z.infer<typeof ProvenanceSource>;

export const PartUse = z.strictObject({
  ref: z.string(),
  kind: PartKind,
  id: z.string(),
  version: z.number().int(),
  file: z.string().optional(),
  /** Profile path the part filled (`gpu`), or the list it was named in (`devices.cameras`). */
  usedAt: z.string(),
});
export type PartUse = z.infer<typeof PartUse>;

/**
 * Serialisable resolution result. `provenance` is sparse: a path without an entry inherits its nearest ancestor's
 * chain (plans/03 section 2); `@devicelab/profiles` `provenanceAt()` does the lookup and attaches dataset labels.
 */
export const ResolvedProfile = z
  .strictObject({
    schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
    id: Id,
    value: ResolvedProfileValue,
    provenance: z.record(z.string(), z.array(ProvenanceStep)),
    sources: z.record(z.string(), ProvenanceSource),
    parts: z.array(PartUse),
    layers: z.array(z.strictObject({ layer: LayerKind, source: z.string() })),
    /**
     * The part files the resolution used, keyed by reference (`gpu/nvidia-rtx-5070-ti`), inlined so consumers (rules,
     * full, graphics) need no repository. Their data is already merged into `value`; this keeps `meta` and
     * `provenance` (for a GPU part the dataset's record class, labels and capture context).
     */
    partFiles: z.record(z.string(), PartFile).optional(),
  })
  .meta({ id: 'ResolvedProfile', title: 'devicelab resolved profile with provenance' });
export type ResolvedProfile = z.infer<typeof ResolvedProfile>;

/** A provenance step with its source resolved and the dataset entry that applies at the step's path. */
export interface ProvenanceChainStep extends ProvenanceStep {
  label: string;
  file?: string;
  /** The provenance-map key whose entry applies (the step's path or its nearest ancestor). */
  entryPath?: string;
  entry?: ProvenanceEntry;
}

/** Result of a provenance lookup for one profile path. */
export interface ProvenanceInfo {
  path: string;
  /** Path at which the chain was recorded: `path` itself or its nearest recorded ancestor. */
  recordedAt: string;
  inherited: boolean;
  /** Highest precedence first. */
  chain: ProvenanceChainStep[];
}
