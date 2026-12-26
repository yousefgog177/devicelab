// The view of a resolved profile that the rules read.
//
// Value types come from @devicelab/schema. `RulesProfile` is a derived view of the schema's `ResolvedProfile`, built by
// `toRulesProfile()` (adapter.ts): the same sections and field names, except that
// - `display` names its sizes `physical` (device px), `css` (screen.width/height) and `avail` (Size), so the display
//   rules read web-exposed values rather than the part's `width`/`height`;
// - `provenance` is flattened to one entry per profile path (the entry the value's source gives for it), instead of
//   the resolver's per-path chains plus source maps.
// Tests may build a `RulesProfile` directly.

import type {
  AutomationSection,
  BrowserName,
  BrowserSettings,
  ColorGamut,
  CpuSection,
  DevicesSection,
  EngineFamily,
  FontsSection,
  GpuBackend,
  GpuPowerPreference,
  GpuSection,
  InputSection,
  NetworkSection,
  Orientation,
  OsName,
  PerformanceSection,
  PermissionsSection,
  ProvenanceLabel,
  RegionalSection,
  CaptureMeta as SchemaCaptureMeta,
  CpuPartData as SchemaCpuPartData,
  GpuFormFactor as SchemaGpuFormFactor,
  GpuPartData as SchemaGpuPartData,
  TlsVersion as SchemaTlsVersion,
  ValidFor as SchemaValidFor,
  Waiver as SchemaWaiver,
  ThemeSection,
  Tristate,
} from '@devicelab/schema';

export type {
  Arch,
  BrowserName,
  EngineFamily,
  GpuBackend,
  OsName,
  ProvenanceLabel,
} from '@devicelab/schema';

export type PowerPreference = GpuPowerPreference;

/** research/schemas/gpu-dataset-record.schema.json `subject.formFactor` (schema `GpuFormFactor`). */
export type GpuFormFactor = SchemaGpuFormFactor;

export type ScreenOrientationType = Orientation;

export type { ColorGamut };

export type TlsVersion = SchemaTlsVersion;

export type TriState = Tristate;

export interface Size {
  readonly width: number;
  readonly height: number;
}

// -- GPU -----------------------------------------------------------------------------------------------------------

/** WebGL getParameter() values (upper-case GL enum names) plus the extension list, for one backend. */
export interface WebglParameters {
  readonly extensions?: readonly string[] | undefined;
  readonly [parameter: string]: unknown;
}

/** WebGL vendor and renderer strings for one engine family and backend. */
export interface WebglIdentity {
  readonly vendor?: string | undefined;
  readonly renderer?: string | undefined;
  readonly unmaskedVendor?: string | undefined;
  readonly unmaskedRenderer?: string | undefined;
}

/** MediaCapabilities `decodingInfo()` answer, as the GPU part's `video.decodingInfo` stores it. */
export interface MediaCapabilitiesAnswer {
  readonly supported?: boolean | undefined;
  readonly smooth?: boolean | undefined;
  readonly powerEfficient?: boolean | undefined;
}

/** GPU part data: the schema's `GpuPartData` (research/schemas/gpu-dataset-part.schema.json `data`). */
export type GpuPartData = SchemaGpuPartData;

/** Resolved `gpu` section: the part's data merged with the profile's own `gpu` fields (schema `GpuSection`). */
export type RulesGpu = GpuSection;

// -- CPU -----------------------------------------------------------------------------------------------------------

/** CPU part data (schema `CpuPartData`, profiles/parts/cpu/*.json `data`). */
export type CpuPartData = SchemaCpuPartData;

/** Resolved `cpu` section: the part's data merged with the profile's own `cpu` fields (schema `CpuSection`). */
export type RulesCpu = CpuSection;

/** One UA-CH brand (schema `browser.userAgent.clientHints.brands[]`). */
export interface RulesBrand {
  readonly brand: string;
  readonly version: string;
}

/** UA-CH values the rules read (schema `browser.userAgent.clientHints`). */
export interface RulesClientHints {
  readonly brands?: readonly RulesBrand[] | undefined;
  readonly fullVersionList?: readonly RulesBrand[] | undefined;
  readonly platform?: string | undefined;
  readonly architecture?: string | undefined;
  readonly bitness?: string | undefined;
  readonly wow64?: boolean | undefined;
}

// -- Display -------------------------------------------------------------------------------------------------------

/** Display values the display rules read (derived from the schema's `DisplaySection` by `toRulesProfile`). */
export interface DisplayPartData {
  /** Resolution in device pixels (schema `display.width` / `display.height`). */
  readonly physical?: Size | undefined;
  readonly scaleFactor?: number | undefined;
  /** `screen.width` / `screen.height` in CSS px. */
  readonly css?: Size | undefined;
  /** `screen.availWidth` / `screen.availHeight` in CSS px, for the profile's OS and taskbar or dock layout. */
  readonly avail?: Size | undefined;
  readonly devicePixelRatio?: number | undefined;
  readonly colorDepth?: number | undefined;
  readonly pixelDepth?: number | undefined;
  readonly gamut?: ColorGamut | undefined;
  readonly hdr?: boolean | undefined;
  readonly refreshRate?: number | undefined;
  readonly orientation?: ScreenOrientationType | undefined;
}

/** Resolved `display` section, in the rules' view. */
export interface RulesDisplay extends DisplayPartData {
  readonly ref?: string | undefined;
  readonly screens?: number | readonly unknown[] | undefined;
  readonly viewport?: Size | undefined;
}

// -- Fonts and theme -------------------------------------------------------------------------------------------------

/** Resolved `fonts` section: the fonts part's data merged with the profile's own `fonts` fields (schema `FontsSection`). */
export type RulesFonts = FontsSection;

/** Resolved `theme` section: the theme part's data merged with the profile's own `theme` fields (schema `ThemeSection`). */
export type RulesTheme = ThemeSection;

// -- Provenance ----------------------------------------------------------------------------------------------------

/** research/schemas/gpu-dataset-record.schema.json `captureMeta` (schema `CaptureMeta`). */
export type CaptureMeta = Readonly<SchemaCaptureMeta>;

/** research/schemas/gpu-dataset-record.schema.json `validFor` (schema `ValidFor`). */
export type ValidFor = Readonly<SchemaValidFor>;

/**
 * One entry of the flattened provenance map: a schema `ProvenanceEntry` (labelled or record-only) seen through
 * optional fields, so a rule can test each one.
 */
export interface ProvenanceEntry {
  readonly from?: string | undefined;
  readonly record?: string | undefined;
  readonly field?: string | undefined;
  /** The value's provenance label. */
  readonly provenance?: ProvenanceLabel | undefined;
  readonly confidence?:
    | { readonly score: number; readonly band?: string | undefined; readonly basis?: string | undefined }
    | undefined;
  /** Inference rule id (`R-...`), inferred values only. */
  readonly method?: string | undefined;
  readonly status?: string | undefined;
  readonly validFor?: ValidFor | undefined;
  readonly capture?: CaptureMeta | undefined;
  /** Free text (schema `note`). */
  readonly note?: unknown;
}

// -- Profile -------------------------------------------------------------------------------------------------------

/** plans/03 §6 "Waivers" (schema `Waiver`). */
export type Waiver = Readonly<SchemaWaiver>;

export interface RulesProfile {
  readonly id: string;
  /** The profile serves as a reference, so every value in it must be backed (schema `reference`). */
  readonly reference?: boolean | undefined;
  readonly browser: {
    readonly name: BrowserName;
    /**
     * Exact (`159.0.4402.72`) or major (`159`) once the resolver has resolved channel aliases; an alias the research
     * pins do not cover stays (`browser.alias-resolved`).
     */
    readonly version: string;
    readonly channel?: string | undefined;
    /** Schema `browser.settings`; `shields` is Brave only. */
    readonly settings?: BrowserSettings | undefined;
    /** Schema `browser.engine`; `chromium` gives the milestone of Brave and Samsung Internet. */
    readonly engine?:
      | {
          readonly chromium?: string | undefined;
          readonly icu?: string | undefined;
          readonly cldr?: string | undefined;
          readonly tzdata?: string | undefined;
        }
      | undefined;
    /** Engine family the browser part declares (schema `browser.family`); `browser.family-matches-name` checks it. */
    readonly family?: EngineFamily | undefined;
    readonly userAgent?:
      | { readonly string?: string | undefined; readonly clientHints?: RulesClientHints | undefined }
      | undefined;
  };
  readonly os: {
    readonly name: OsName;
    readonly version: string;
    readonly build?: string | undefined;
    readonly arch?: string | undefined;
    readonly distribution?: string | undefined;
  };
  readonly cpu?: RulesCpu | undefined;
  readonly gpu?: RulesGpu | undefined;
  readonly display?: RulesDisplay | undefined;
  readonly fonts?: RulesFonts | undefined;
  readonly theme?: RulesTheme | undefined;
  readonly memory?: { readonly deviceMemoryGB?: number | undefined } | undefined;
  /** BCP 47 tag (schema `locale`). */
  readonly locale?: string | undefined;
  /** IANA time zone (schema `timezone`). */
  readonly timezone?: string | undefined;
  readonly regional?: RegionalSection | undefined;
  readonly input?: InputSection | undefined;
  readonly network?: Omit<NetworkSection, 'ref'> | undefined;
  readonly permissions?: PermissionsSection | undefined;
  readonly devices?: DevicesSection | undefined;
  readonly performance?: PerformanceSection | undefined;
  readonly automation?: AutomationSection | undefined;
  readonly waive?: readonly Waiver[] | undefined;
  /** Dotted profile path (`gpu.webgl.d3d11.MAX_TEXTURE_SIZE`) to provenance; a path inherits its nearest ancestor. */
  readonly provenance?: Readonly<Record<string, ProvenanceEntry>> | undefined;
}

// -- Parts, as the rule context hands them out -----------------------------------------------------------------------

export interface PartDataByKind {
  readonly cpu: CpuPartData;
  readonly gpu: GpuPartData;
  readonly display: DisplayPartData;
}

export type PartKind = keyof PartDataByKind;

/**
 * A part file as a rule sees it (plans/03 §2): `kind`, `id`, `version`, `data`, `provenance`, `meta`. A schema
 * `GpuPart` is a `PartFile<GpuPartData>`; display parts are handed out in the rules' display view
 * (`displayPartView`).
 */
export interface PartFile<D = unknown> {
  readonly kind: string;
  readonly id: string;
  readonly version?: number | undefined;
  readonly data: D;
  readonly provenance?: Readonly<Record<string, ProvenanceEntry>> | undefined;
  readonly meta?:
    | {
        readonly recordClass?: string | undefined;
        readonly reference?: boolean | undefined;
        readonly [key: string]: unknown;
      }
    | undefined;
}

/** Engine backends a WebGL value can be keyed by (schema `GpuBackend`). */
export type WebglBackend = GpuBackend;
