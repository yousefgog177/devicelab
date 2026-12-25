/**
 * Part files (plans/03 section 2): `{ kind, id, version, data, provenance, meta? }` under
 * `profiles/parts/<kind>/<id>.json` (device kinds under `profiles/parts/devices/<kind>/<id>.json`).
 *
 * GPU parts are generated from the GPU dataset and follow research/schemas/gpu-dataset-part.schema.json: every
 * provenance entry is labelled, `meta` is required, and a part whose record class is `inferred` carries no measured
 * value and is never a reference part.
 */
import * as z from 'zod';
import {
  type CorePartKind,
  DEVICE_PART_KINDS,
  type DevicePartKind,
  GpuProvenanceEntry,
  HexId,
  Id,
  IsoDate,
  PartProvenanceMap,
} from './common.js';
import { fontsThemeSchemas } from './fonts-theme.js';
import {
  BrowserPartData,
  CpuPartData,
  DevicePartData,
  DisplayPartData,
  FontsPartData,
  GpuPartData,
  NetworkPartData,
  OsPartData,
  ThemePartData,
} from './sections.js';

const PartVersion = z.number().int().min(1);

/** Metadata of hand-written parts. Examples must say so with `status: "example"`. */
export const PartMeta = z
  .object({
    status: z.enum(['example', 'draft', 'preview', 'reviewed']).optional(),
    label: z.string().optional(),
    note: z.string().optional(),
  })
  .catchall(z.unknown());
export type PartMeta = z.infer<typeof PartMeta>;

function partFile<K extends string, D extends z.ZodType>(kind: K, data: D) {
  return z.strictObject({
    $schema: z.string().optional(),
    kind: z.literal(kind),
    id: Id,
    /** Increments on every content change, so a report says which revision of a part a session used. */
    version: PartVersion,
    data,
    /** JSON path under `data` -> provenance; a path without an entry inherits its nearest ancestor's. */
    provenance: PartProvenanceMap.optional(),
    meta: PartMeta.optional(),
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Fonts and theme part data (plans/03 section 1.10, plans/12 sections 1 and 4)
// ---------------------------------------------------------------------------------------------------------------

// Single definition in fonts-theme.ts; this module builds its own instances and adds the registry ids (the profile
// sections in sections.ts use a separate, id-less set, so profile.schema.json keeps them inline).
const fontsTheme = fontsThemeSchemas();

/** Ordered font family candidates: the first installed family wins. */
export const FontFamilyList = fontsTheme.FontFamilyList;
export type FontFamilyList = z.infer<typeof FontFamilyList>;
/** Default family candidates per generic, per engine family. */
export const FontGenerics = fontsTheme.FontGenerics.meta({ id: 'FontGenerics' });
export type FontGenerics = z.infer<typeof FontGenerics>;
/** Generic used when a page sets no font-family, per engine family. */
export const FontDefaultGeneric = fontsTheme.FontDefaultGeneric.meta({ id: 'FontDefaultGeneric' });
export type FontDefaultGeneric = z.infer<typeof FontDefaultGeneric>;
/** Per-script default family candidates per generic (browser font settings), per engine family. */
export const FontPerScript = fontsTheme.FontPerScript.meta({ id: 'FontPerScript' });
export type FontPerScript = z.infer<typeof FontPerScript>;
/** Harvested fallback chain per script, per engine family. */
export const FontFallback = fontsTheme.FontFallback.meta({ id: 'FontFallback' });
export type FontFallback = z.infer<typeof FontFallback>;

/**
 * Data of a fonts part file: {@link FontsPartData} plus the browser defaults. `families` is optional here, so an OS
 * build without a font inventory can still carry its public defaults.
 */
export const FontsPartFileData = FontsPartData.extend({
  families: z.array(z.string()).optional(),
  generics: FontGenerics.optional(),
  defaultGeneric: FontDefaultGeneric.optional(),
  perScript: FontPerScript.optional(),
  fallback: FontFallback.optional(),
});
export type FontsPartFileData = z.infer<typeof FontsPartFileData>;

/** CSS system colour name (`Canvas`, `AccentColor`, ...) -> computed value. */
export const SystemColorMap = fontsTheme.SystemColorMap;
export type SystemColorMap = z.infer<typeof SystemColorMap>;
/** System colours per colour scheme. */
export const ThemeColorSchemes = fontsTheme.ThemeColorSchemes.meta({ id: 'ThemeColorSchemes' });
export type ThemeColorSchemes = z.infer<typeof ThemeColorSchemes>;
/** System colours of each Windows contrast theme (forced colours). */
export const ThemeContrastThemes = fontsTheme.ThemeContrastThemes.meta({ id: 'ThemeContrastThemes' });
export type ThemeContrastThemes = z.infer<typeof ThemeContrastThemes>;
/** Focus ring, selection and caret appearance. */
export const ThemeFocusAndSelection = fontsTheme.ThemeFocusAndSelection.meta({ id: 'ThemeFocusAndSelection' });
export type ThemeFocusAndSelection = z.infer<typeof ThemeFocusAndSelection>;
/** Layout metrics of one control in one state, in CSS px; other numeric metrics are kept under their own names. */
export const ControlMetrics = fontsTheme.ControlMetrics;
export type ControlMetrics = z.infer<typeof ControlMetrics>;
/** Control selector (`button`, `input[type=checkbox]`, `select`) -> state (`default`, `hover`, `focus-visible`, ...) -> metrics. */
export const ThemeControls = fontsTheme.ThemeControls.meta({ id: 'ThemeControls' });
export type ThemeControls = z.infer<typeof ThemeControls>;
/** Scrollbar style and the content-box width it takes. */
export const ThemeScrollbar = fontsTheme.ThemeScrollbar.meta({ id: 'ThemeScrollbar' });
export type ThemeScrollbar = z.infer<typeof ThemeScrollbar>;

/** Data of a theme part file: {@link ThemePartData} plus the harvested appearance values. */
export const ThemePartFileData = ThemePartData.extend({
  colorSchemes: ThemeColorSchemes.optional(),
  contrastThemes: ThemeContrastThemes.optional(),
  focusAndSelection: ThemeFocusAndSelection.optional(),
  controls: ThemeControls.optional(),
  scrollbar: ThemeScrollbar.optional(),
});
export type ThemePartFileData = z.infer<typeof ThemePartFileData>;

export const BrowserPart = partFile('browser', BrowserPartData);
export const OsPart = partFile('os', OsPartData);
export const CpuPart = partFile('cpu', CpuPartData);
export const DisplayPart = partFile('display', DisplayPartData);
export const FontsPart = partFile('fonts', FontsPartFileData);
export const ThemePart = partFile('theme', ThemePartFileData);
export const NetworkPart = partFile('network', NetworkPartData);
export type BrowserPart = z.infer<typeof BrowserPart>;
export type OsPart = z.infer<typeof OsPart>;
export type CpuPart = z.infer<typeof CpuPart>;
export type DisplayPart = z.infer<typeof DisplayPart>;
export type FontsPart = z.infer<typeof FontsPart>;
export type ThemePart = z.infer<typeof ThemePart>;
export type NetworkPart = z.infer<typeof NetworkPart>;

// ---------------------------------------------------------------------------------------------------------------
// GPU part (dataset format)
// ---------------------------------------------------------------------------------------------------------------

export const RECORD_CLASSES = [
  'measured-pilot',
  'measured-reference',
  'inferred',
  'community-submitted',
  'community-accepted',
] as const;
/** Record class of a GPU dataset part (`meta.recordClass`). */
export const RecordClass = z.enum(RECORD_CLASSES);
export type RecordClass = z.infer<typeof RecordClass>;

export const GpuPartMeta = z
  .strictObject({
    /** Preview parts are generated from dataset records and are not reviewed yet. */
    status: z.literal('preview'),
    generator: z.string(),
    generated: IsoDate,
    recordFile: z.string(),
    recordId: z.string().regex(/^gpurec-[a-z0-9-]+$/),
    recordClass: RecordClass,
    anchor: z
      .string()
      .regex(/^gpurec-/)
      .optional(),
    reference: z.boolean(),
    label: z.string(),
    name: z.string().optional(),
    pciDeviceAlternates: z.array(HexId).optional(),
    context: z.strictObject({
      browsers: z.array(z.string()).optional(),
      os: z.array(z.string()).optional(),
      backends: z.record(z.string(), z.string()).optional(),
      driverBranch: z.string().optional(),
    }),
    counts: z.strictObject({
      measured: z.number().int().min(0),
      public: z.number().int().min(0),
      inferred: z.number().int().min(0),
      omittedFields: z.record(z.string(), z.number().int()).optional(),
    }),
    contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
    licence: z.string().optional(),
    attribution: z.array(z.string()).optional(),
  })
  .meta({ id: 'GpuPartMeta' });
export type GpuPartMeta = z.infer<typeof GpuPartMeta>;

export const GpuProvenanceMap = z
  .record(
    z.string().regex(/^data(\.[A-Za-z0-9_+@-]+)+$/, 'provenance keys are JSON paths under data'),
    GpuProvenanceEntry,
  )
  .refine((m) => Object.keys(m).length > 0, 'a GPU part needs at least one provenance entry')
  .meta({ minProperties: 1 });
export type GpuProvenanceMap = z.infer<typeof GpuProvenanceMap>;

/** JSON Schema form of the record-class rule, copied from gpu-dataset-part.schema.json. */
const inferredClassRule = {
  if: { properties: { meta: { properties: { recordClass: { const: 'inferred' } } } } },
  // biome-ignore lint/suspicious/noThenProperty: JSON Schema if/then keyword
  then: {
    properties: {
      meta: { properties: { reference: { const: false } } },
      provenance: { additionalProperties: { properties: { provenance: { enum: ['public', 'inferred'] } } } },
    },
  },
};

export const GpuPart = z
  .strictObject({
    $schema: z.string().optional(),
    kind: z.literal('gpu'),
    id: Id,
    version: PartVersion,
    data: GpuPartData,
    provenance: GpuProvenanceMap,
    meta: GpuPartMeta,
  })
  .superRefine((part, ctx) => {
    if (part.meta.recordClass !== 'inferred') return;
    if (part.meta.reference) {
      ctx.addIssue({
        code: 'custom',
        path: ['meta', 'reference'],
        message: 'a part whose record class is inferred is never a reference part',
      });
    }
    for (const [path, entry] of Object.entries(part.provenance)) {
      if (entry.provenance === 'measured') {
        ctx.addIssue({
          code: 'custom',
          path: ['provenance', path, 'provenance'],
          message: 'a part whose record class is inferred carries no measured value (labels are never upgraded)',
        });
      }
    }
  })
  .meta({ id: 'GpuPart', allOf: [inferredClassRule] });
export type GpuPart = z.infer<typeof GpuPart>;

// ---------------------------------------------------------------------------------------------------------------
// Device parts and the union
// ---------------------------------------------------------------------------------------------------------------

const devicePartSchemas = Object.fromEntries(DEVICE_PART_KINDS.map((k) => [k, partFile(k, DevicePartData)])) as {
  [K in DevicePartKind]: ReturnType<typeof partFile<K, typeof DevicePartData>>;
};
export const DevicePart = z.discriminatedUnion(
  'kind',
  Object.values(devicePartSchemas) as unknown as [
    (typeof devicePartSchemas)['camera'],
    ...(typeof devicePartSchemas)[DevicePartKind][],
  ],
);

export const PART_SCHEMAS = {
  browser: BrowserPart,
  os: OsPart,
  cpu: CpuPart,
  gpu: GpuPart,
  display: DisplayPart,
  fonts: FontsPart,
  theme: ThemePart,
  network: NetworkPart,
  ...devicePartSchemas,
} as const;

/** Any part file, discriminated by `kind`. */
export const PartFile = z
  .discriminatedUnion('kind', [
    BrowserPart,
    OsPart,
    CpuPart,
    GpuPart,
    DisplayPart,
    FontsPart,
    ThemePart,
    NetworkPart,
    ...Object.values(devicePartSchemas),
  ])
  .meta({ id: 'PartFile' });
export type PartFile = z.infer<typeof PartFile>;
export type PartFileOf<K extends CorePartKind | DevicePartKind> = z.infer<(typeof PART_SCHEMAS)[K]>;
export type DevicePart = z.infer<typeof DevicePart>;

/** True when a part file is a GPU dataset part (`kind: "gpu"`), narrowing it to {@link GpuPart}. */
export function isGpuPart(part: PartFile | undefined): part is GpuPart {
  return part?.kind === 'gpu';
}

/** Profile section that a core part kind fills through `{ "ref": "<kind>/<id>" }`. */
export const REF_SECTIONS = ['browser', 'os', 'cpu', 'gpu', 'display', 'fonts', 'theme', 'network'] as const;
export type RefSection = (typeof REF_SECTIONS)[number];

/** Directory of a part kind under `profiles/parts/`. */
export function partDirectory(kind: CorePartKind | DevicePartKind): string {
  return (DEVICE_PART_KINDS as readonly string[]).includes(kind) ? `devices/${kind}` : kind;
}
