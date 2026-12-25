/**
 * Profile sections (plans/03 section 1) in their resolved form, plus the part-data schema of each part kind
 * (plans/03 section 2).
 *
 * A section's resolved schema is its own keys plus the keys of its part's data, because the resolver turns
 * `{ "ref": "kind/id", ...fields }` into `part.data` deep-merged with `fields` (plans/03 section 3). The profile-file
 * (layer) form of every section is derived from these schemas in layer.ts: everything optional, `null` deletes,
 * merge directives allowed.
 *
 * Version- and platform-dependent value sets are deliberately not narrowed here; the schema accepts the union and
 * @devicelab/rules checks the value against the browser version and OS:
 * - `memory.deviceMemoryGB` accepts 0.25-32 because Chromium 147+ reports 2-32 on desktop and 1-8 on Android, while
 *   older versions capped at 8 (research/decisions.md D-009).
 * - `network.tls.minVersion`, `maxVersion` and `postQuantumKeyAgreement` stay in the schema although Chromium 159 has
 *   no policy for them (research/decisions.md D-007); a rule decides whether the browser version can apply them.
 */
import * as z from 'zod';
import { HexId, IsoDate, partRef } from './common.js';
import { fontsThemeSchemas } from './fonts-theme.js';

const int = () => z.number().int();
const nonNegInt = () => z.number().int().min(0);

/** BCP 47 language tag (shape only; `locale.supported-by-icu` checks ICU support). */
export const Bcp47 = z
  .string()
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/, 'expected a BCP 47 language tag such as en-US');
/** IANA time-zone name (shape only; `locale.zone-in-tzdata` checks the browser's tzdata). */
export const TimeZone = z
  .string()
  .regex(
    /^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+|Etc\/[A-Za-z0-9_+-]+)$/,
    'expected an IANA time zone such as Europe/Berlin',
  );

// ---------------------------------------------------------------------------------------------------------------
// 1.2 browser
// ---------------------------------------------------------------------------------------------------------------

export const BROWSER_NAMES = [
  'chrome',
  'chromium',
  'edge',
  'brave',
  'firefox',
  'safari',
  'samsung-internet',
  'devicelab-chromium',
] as const;
export const BrowserName = z.enum(BROWSER_NAMES);
export type BrowserName = z.infer<typeof BrowserName>;

export const VERSION_ALIASES = ['stable', 'stable-1', 'beta', 'dev', 'canary', 'esr'] as const;
export const VersionAlias = z.enum(VERSION_ALIASES);
/** Exact (`132.0.6834.83`), major (`132`) or a channel alias. Aliases are resolved by the release watcher. */
export const BrowserVersion = z.union([VersionAlias, z.string().regex(/^\d+(\.\d+){0,3}$/)]);
export type VersionAlias = z.infer<typeof VersionAlias>;
export type BrowserVersion = z.infer<typeof BrowserVersion>;
export const Channel = z.enum(['stable', 'beta', 'dev', 'canary', 'esr', 'tp']);
export type Channel = z.infer<typeof Channel>;
export const EngineFamily = z.enum(['chromium', 'gecko', 'webkit']);
export type EngineFamily = z.infer<typeof EngineFamily>;

const SaverMode = z.enum(['off', 'on', 'on-battery']);

export const BrowserSettings = z.strictObject({
  thirdPartyCookies: z.enum(['default', 'allow', 'block', 'block-in-incognito']).optional(),
  /** Edge: off/basic/balanced/strict; Firefox: standard/strict/custom; Safari: itp-default (rule checks the family). */
  trackingPrevention: z.enum(['off', 'basic', 'balanced', 'strict', 'standard', 'custom', 'itp-default']).optional(),
  /** Brave only (`settings.shields-brave-only`); levels are those the Brave version offers. */
  shields: z.strictObject({ level: z.string().optional(), fingerprinting: z.string().optional() }).optional(),
  zoom: z.number().min(0.25).max(5).optional(),
  defaultFontSize: int().min(6).max(72).optional(),
  /** 0 is the browser default (no minimum). */
  minimumFontSize: int().min(0).max(72).optional(),
  defaultEncoding: z.string().optional(),
  autoplay: z.enum(['default', 'allow', 'block-audible', 'block-all']).optional(),
  popups: z.enum(['block', 'allow']).optional(),
  globalPrivacyControl: z.boolean().optional(),
  doNotTrack: z.boolean().optional(),
  languages: z.array(Bcp47).optional(),
  spellcheckLanguages: z.array(Bcp47).optional(),
  energySaver: SaverMode.optional(),
  memorySaver: SaverMode.optional(),
});
export type BrowserSettings = z.infer<typeof BrowserSettings>;

const Brand = z.strictObject({ brand: z.string(), version: z.string() });
export const UserAgent = z.strictObject({
  string: z.string().optional(),
  clientHints: z
    .strictObject({
      brands: z.array(Brand).optional(),
      fullVersionList: z.array(Brand).optional(),
      platform: z.string().optional(),
      platformVersion: z.string().optional(),
      architecture: z.string().optional(),
      bitness: z.string().optional(),
      model: z.string().optional(),
      mobile: z.boolean().optional(),
      wow64: z.boolean().optional(),
      formFactors: z.array(z.string()).optional(),
    })
    .optional(),
});
export type UserAgent = z.infer<typeof UserAgent>;

export const BrowserEngineVersions = z.strictObject({
  v8: z.string().optional(),
  icu: z.string().optional(),
  cldr: z.string().optional(),
  tzdata: z.string().optional(),
  rootStore: z.string().optional(),
  /**
   * Chromium version the browser is built on (`159` or `159.0.8154.112`), for Chromium-family browsers whose own
   * version is not a Chromium milestone (Brave `1.101.67`, Samsung Internet `29.0`). Rules read the milestone from it.
   */
  chromium: z
    .string()
    .regex(/^\d+(\.\d+){0,3}$/, 'expected a Chromium version such as 159 or 159.0.8154.112')
    .optional(),
});
export type BrowserEngineVersions = z.infer<typeof BrowserEngineVersions>;

const browserFields = {
  name: BrowserName,
  version: BrowserVersion,
  channel: Channel.optional(),
  settings: BrowserSettings.optional(),
  userAgent: UserAgent.optional(),
  surface: z
    .string()
    .regex(/^surface\/[a-z-]+\/[A-Za-z0-9.-]+$/)
    .optional(),
  engine: BrowserEngineVersions.optional(),
  // part fields
  family: EngineFamily.optional(),
  vendor: z.string().optional(),
  displayName: z.string().optional(),
};
export const BrowserSection = z.strictObject({ ref: partRef('browser').optional(), ...browserFields });
export const BrowserPartData = z.strictObject({ ...browserFields, version: BrowserVersion.optional() });
export type BrowserSection = z.infer<typeof BrowserSection>;
export type BrowserPartData = z.infer<typeof BrowserPartData>;

// ---------------------------------------------------------------------------------------------------------------
// 1.3 os
// ---------------------------------------------------------------------------------------------------------------

export const OsName = z.enum(['windows', 'macos', 'linux', 'chromeos', 'android', 'ios', 'ipados']);
export type OsName = z.infer<typeof OsName>;
export const Arch = z.enum(['x64', 'arm64', 'x86', 'arm']);
export type Arch = z.infer<typeof Arch>;
const osFields = {
  name: OsName,
  /** Marketing version (`11`, `14.5`, `24.04`). */
  version: z.string().min(1),
  build: z.string().optional(),
  arch: Arch.optional(),
  distribution: z.enum(['ubuntu', 'fedora', 'debian']).optional(),
  // part fields
  displayName: z.string().optional(),
  /** UA-CH `platformVersion` for this build, when the OS research records give it. */
  uaPlatformVersion: z.string().optional(),
};
export const OsSection = z.strictObject({ ref: partRef('os').optional(), ...osFields });
export const OsPartData = z.strictObject(osFields);
export type OsSection = z.infer<typeof OsSection>;
export type OsPartData = z.infer<typeof OsPartData>;

// ---------------------------------------------------------------------------------------------------------------
// 1.4 cpu
// ---------------------------------------------------------------------------------------------------------------

const Benchmark = z.strictObject({
  score: z.number(),
  source: z.string(),
  browser: z.string().optional(),
  date: IsoDate.optional(),
});
const Hybrid = z.strictObject({ performance: nonNegInt(), efficiency: nonNegInt() });
const cpuPartFields = {
  vendor: z.string().optional(),
  model: z.string().optional(),
  cores: int().min(1).max(256).optional(),
  threads: int().min(1).max(256).optional(),
  baseClockGHz: z.number().positive().optional(),
  boostClockGHz: z.number().positive().optional(),
  cacheKB: z
    .strictObject({
      l1d: z.number().optional(),
      l1i: z.number().optional(),
      l2: z.number().optional(),
      l3: z.number().optional(),
    })
    .optional(),
  arch: Arch.optional(),
  microarchitecture: z.string().optional(),
  isaExtensions: z.array(z.string()).optional(),
  benchmarks: z
    .strictObject({
      speedometer3: Benchmark.optional(),
      jetstream: Benchmark.optional(),
      motionmark: Benchmark.optional(),
    })
    .optional(),
  hybrid: Hybrid.optional(),
};
export const CpuSection = z.strictObject({
  ref: partRef('cpu').optional(),
  hardwareConcurrency: int().min(1).max(256).optional(),
  enforceCores: int().min(1).max(256).optional(),
  ...cpuPartFields,
});
export const CpuPartData = z.strictObject({
  ...cpuPartFields,
  vendor: z.string(),
  model: z.string(),
  cores: int().min(1).max(256),
  threads: int().min(1).max(256),
});
export type CpuSection = z.infer<typeof CpuSection>;
export type CpuPartData = z.infer<typeof CpuPartData>;

// ---------------------------------------------------------------------------------------------------------------
// 1.5 gpu: part data follows research/schemas/gpu-dataset-part.schema.json `data` exactly
// ---------------------------------------------------------------------------------------------------------------

export const GPU_BACKENDS = ['d3d11', 'd3d12', 'metal', 'vulkan', 'opengl', 'gles'] as const;
export const GpuBackend = z.enum(GPU_BACKENDS);
export type GpuBackend = z.infer<typeof GpuBackend>;

/**
 * GPU form factor, as the GPU dataset record gives it (research/schemas/gpu-dataset-record.schema.json
 * `subject.formFactor`). Dataset parts do not carry it yet, so it is a profile-level `gpu.formFactor`.
 */
export const GPU_FORM_FACTORS = ['desktop', 'laptop', 'integrated', 'datacenter', 'soc'] as const;
export const GpuFormFactor = z.enum(GPU_FORM_FACTORS);
export type GpuFormFactor = z.infer<typeof GpuFormFactor>;

export const GpuPowerPreference = z.enum(['default', 'low-power', 'high-performance']);
export type GpuPowerPreference = z.infer<typeof GpuPowerPreference>;

const WEBGL_NAMED_KEYS = ['extensions', 'precision', 'contextAttributes', 'version', 'renderbufferSampleCounts'];
const GL_ENUM_NAME = /^[A-Z][A-Z0-9_]*$/;
/** A WebGL `getParameter` answer as the dataset stores it. */
const GlParameter = z.union([z.number(), z.boolean(), z.string(), z.array(z.number())]);

/** WebGL parameters (upper-case GL enum names) plus extensions, precision formats and the other named keys. */
export const WebglBackendData = z
  .object({
    extensions: z.array(z.string()).optional(),
    precision: z.record(z.string(), z.array(int()).length(3)).optional(),
    contextAttributes: z.record(z.string(), z.unknown()).optional(),
    version: z.strictObject({ version: z.string(), shadingLanguageVersion: z.string() }).optional(),
    renderbufferSampleCounts: z.record(z.string(), z.array(int())).optional(),
  })
  .catchall(GlParameter)
  .superRefine((value, ctx) => {
    for (const key of Object.keys(value)) {
      if (!WEBGL_NAMED_KEYS.includes(key) && !GL_ENUM_NAME.test(key)) {
        ctx.addIssue({ code: 'custom', path: [key], message: `"${key}" is not a GL enum name or a known key` });
      }
    }
  })
  .meta({
    id: 'WebglBackendData',
    propertyNames: { anyOf: [{ pattern: GL_ENUM_NAME.source }, { enum: WEBGL_NAMED_KEYS }] },
  });
export type WebglBackendData = z.infer<typeof WebglBackendData>;

export const WebglIdentity = z.strictObject({
  unmaskedVendor: z.string().optional(),
  unmaskedRenderer: z.string().optional(),
  vendor: z.string().optional(),
  renderer: z.string().optional(),
});

export const WebgpuFamilyData = z.strictObject({
  adapterInfo: z.record(z.string(), z.unknown()).optional(),
  limits: z.record(z.string(), z.number()).optional(),
  features: z.array(z.string()).optional(),
  wgslLanguageFeatures: z.array(z.string()).optional(),
  preferredCanvasFormat: z.string().optional(),
  compatibilityAdapter: z.record(z.string(), z.unknown()).optional(),
  powerPreferenceSameAdapter: z.boolean().optional(),
});

export const GpuDecisionData = z.strictObject({
  driverBugWorkarounds: z
    .array(z.string().regex(/^[a-z0-9_]+$|^disabled_(webgl_)?extension_[A-Za-z0-9_]+$/))
    .optional(),
  featureStatus: z.record(z.string(), z.string()).optional(),
  glImplementationParts: z.string().optional(),
  nonWebglRendererString: z.string().optional(),
  skiaBackend: z.string().optional(),
});

export type WebglIdentity = z.infer<typeof WebglIdentity>;
export type WebgpuFamilyData = z.infer<typeof WebgpuFamilyData>;
export type GpuDecisionData = z.infer<typeof GpuDecisionData>;

export const GpuPci = z.strictObject({ vendor: HexId, device: HexId });
export type GpuPci = z.infer<typeof GpuPci>;

const gpuPartFields = {
  pci: GpuPci,
  identity: z
    .strictObject({
      webgl: z.partialRecord(EngineFamily, z.partialRecord(GpuBackend, WebglIdentity)).optional(),
    })
    .optional(),
  webgl: z.partialRecord(GpuBackend, WebglBackendData).optional(),
  webgl2: z.partialRecord(GpuBackend, WebglBackendData).optional(),
  webgpu: z.partialRecord(EngineFamily, WebgpuFamilyData).optional(),
  /** Chromium GPU decisions per ANGLE backend: workaround names, chrome://gpu feature status, Skia backend. */
  decisions: z.partialRecord(GpuBackend, GpuDecisionData).optional(),
  /** WebCodecs and MediaCapabilities answers; a value that differs per browser is keyed by browser name. */
  video: z.record(z.string(), z.unknown()).optional(),
  /** Spec-sheet facts; units are part of the key name. */
  specs: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
};
export const GpuPartData = z.strictObject(gpuPartFields).meta({ id: 'GpuPartData' });
export type GpuPartData = z.infer<typeof GpuPartData>;

export const GpuSection = z.strictObject({
  ref: partRef('gpu').optional(),
  backend: GpuBackend.optional(),
  powerPreference: GpuPowerPreference.optional(),
  secondary: partRef('gpu').optional(),
  /** Not in dataset parts yet (the record's `subject.formFactor`); set by the profile when a rule needs it. */
  formFactor: GpuFormFactor.optional(),
  ...gpuPartFields,
  pci: GpuPci.optional(),
});
export type GpuSection = z.infer<typeof GpuSection>;

// ---------------------------------------------------------------------------------------------------------------
// 1.6 display
// ---------------------------------------------------------------------------------------------------------------

export const Orientation = z.enum([
  'landscape-primary',
  'portrait-primary',
  'landscape-secondary',
  'portrait-secondary',
]);
export type Orientation = z.infer<typeof Orientation>;
export const ColorGamut = z.enum(['srgb', 'p3', 'rec2020']);
export type ColorGamut = z.infer<typeof ColorGamut>;
export const Rect = z.strictObject({ left: int(), top: int(), width: int().min(1), height: int().min(1) });
export type Rect = z.infer<typeof Rect>;
const Size = z.strictObject({ width: int().min(1), height: int().min(1) });
export const ScreenSpec = z.strictObject({
  label: z.string().optional(),
  left: int(),
  top: int(),
  /** CSS pixels. */
  width: int().min(1),
  height: int().min(1),
  scaleFactor: z.number().positive().optional(),
  isPrimary: z.boolean().optional(),
  isInternal: z.boolean().optional(),
  avail: Rect.optional(),
  colorDepth: int().min(1).max(64).optional(),
  orientation: Orientation.optional(),
  refreshRate: z.number().positive().optional(),
});
export type ScreenSpec = z.infer<typeof ScreenSpec>;
const displayPartFields = {
  label: z.string().optional(),
  /** Device pixels. */
  width: int().min(1).optional(),
  height: int().min(1).optional(),
  scaleFactor: z.number().positive().optional(),
  /** Available area in CSS pixels for the default taskbar or dock layout. */
  avail: Rect.optional(),
  /** Available area per taskbar or dock layout, keyed by layout name. */
  availByLayout: z.record(z.string(), Rect).optional(),
  colorDepth: int().min(1).max(64).optional(),
  gamut: ColorGamut.optional(),
  hdr: z.boolean().optional(),
  refreshRate: z.number().positive().optional(),
  /**
   * Web-exposed values when the source records them (research/hardware/display.json): `screen.width`/`height` in CSS
   * px, `devicePixelRatio` at zoom 1 and `screen.pixelDepth`. Rules check them against width, height and scaleFactor.
   */
  css: Size.optional(),
  devicePixelRatio: z.number().positive().optional(),
  pixelDepth: int().min(1).max(64).optional(),
};
export const DisplaySection = z.strictObject({
  ref: partRef('display').optional(),
  screens: z.union([int().min(1).max(8), z.array(ScreenSpec).min(1).max(8)]).optional(),
  viewport: z.strictObject({ width: int().min(1), height: int().min(1) }).optional(),
  orientation: Orientation.optional(),
  ...displayPartFields,
});
export const DisplayPartData = z.strictObject({
  ...displayPartFields,
  width: int().min(1),
  height: int().min(1),
  scaleFactor: z.number().positive(),
  orientation: Orientation.optional(),
  screens: z.union([int().min(1).max(8), z.array(ScreenSpec).min(1).max(8)]).optional(),
});
export type DisplaySection = z.infer<typeof DisplaySection>;
export type DisplayPartData = z.infer<typeof DisplayPartData>;

// ---------------------------------------------------------------------------------------------------------------
// 1.7 memory, 1.8 locale and timezone, 1.9 input
// ---------------------------------------------------------------------------------------------------------------

/** Union of every value some browser version reports (D-009); the per-version set is a rule. */
export const DEVICE_MEMORY_VALUES = [0.25, 0.5, 1, 2, 4, 8, 16, 32] as const;
export const MemorySection = z.strictObject({
  deviceMemoryGB: z.literal(DEVICE_MEMORY_VALUES).optional(),
  enforceGB: z.number().min(0.5).max(512).optional(),
  diskGB: z.number().min(1).max(16384).optional(),
});
export type MemorySection = z.infer<typeof MemorySection>;

export const RegionalSection = z.strictObject({
  hourCycle: z.enum(['h11', 'h12', 'h23', 'h24']).optional(),
  firstDayOfWeek: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']).optional(),
  measurementSystem: z.enum(['metric', 'ussystem', 'uksystem']).optional(),
});
export type RegionalSection = z.infer<typeof RegionalSection>;

export const InputSection = z.strictObject({
  /** `false`, or the maximum number of touch points (1-10). */
  touch: z.union([z.literal(false), int().min(1).max(10)]).optional(),
  pointer: z.enum(['fine', 'coarse', 'none']).optional(),
  hover: z.boolean().optional(),
  pen: z.boolean().optional(),
  keyboardLayout: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/)
    .optional(),
});
export type InputSection = z.infer<typeof InputSection>;

// ---------------------------------------------------------------------------------------------------------------
// 1.10 fonts and theme
// ---------------------------------------------------------------------------------------------------------------

// Browser font defaults and harvested theme values a profile may set or inherit from a fonts/theme part. Their single
// definition is fonts-theme.ts; parts.ts builds its own instances from it and adds the registry ids.
const fontsTheme = fontsThemeSchemas();

const fontDefaultsFields = {
  generics: fontsTheme.FontGenerics.optional(),
  defaultGeneric: fontsTheme.FontDefaultGeneric.optional(),
  perScript: fontsTheme.FontPerScript.optional(),
  fallback: fontsTheme.FontFallback.optional(),
};

const themeAppearanceFields = {
  colorSchemes: fontsTheme.ThemeColorSchemes.optional(),
  contrastThemes: fontsTheme.ThemeContrastThemes.optional(),
  focusAndSelection: fontsTheme.ThemeFocusAndSelection.optional(),
  controls: fontsTheme.ThemeControls.optional(),
  scrollbar: fontsTheme.ThemeScrollbar.optional(),
};

const fontsPartFields = {
  os: z.string().optional(),
  families: z.array(z.string()).optional(),
  files: z
    .array(
      z.strictObject({
        family: z.string(),
        file: z.string(),
        sha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      }),
    )
    .optional(),
};
export const FontsSection = z.strictObject({
  ref: partRef('fonts').optional(),
  addOns: z.array(z.string()).optional(),
  extra: z.array(z.string()).optional(),
  ...fontsPartFields,
  ...fontDefaultsFields,
});
export const FontsPartData = z.strictObject({ ...fontsPartFields, families: z.array(z.string()) });
export type FontsSection = z.infer<typeof FontsSection>;
export type FontsPartData = z.infer<typeof FontsPartData>;

const themeFields = {
  colorScheme: z.enum(['light', 'dark']).optional(),
  contrast: z.enum(['no-preference', 'more', 'less', 'custom']).optional(),
  forcedColors: z.enum(['none', 'active']).optional(),
  contrastTheme: z.enum(['aquatic', 'desert', 'dusk', 'night-sky']).optional(),
  reducedMotion: z.boolean().optional(),
  reducedTransparency: z.boolean().optional(),
  invertedColors: z.boolean().optional(),
  /** CSS colour. */
  accentColor: z.string().optional(),
  // part fields
  os: z.string().optional(),
  family: EngineFamily.optional(),
  /** CSS system colour name -> value, from harvested data. */
  systemColors: z.record(z.string(), z.string()).optional(),
  scrollbarWidth: z.number().min(0).optional(),
};
export const ThemeSection = z.strictObject({
  ref: partRef('theme').optional(),
  ...themeFields,
  ...themeAppearanceFields,
});
export const ThemePartData = z.strictObject(themeFields);
export type ThemeSection = z.infer<typeof ThemeSection>;
export type ThemePartData = z.infer<typeof ThemePartData>;

// ---------------------------------------------------------------------------------------------------------------
// 1.11 network
// ---------------------------------------------------------------------------------------------------------------

export const TlsVersion = z.enum(['1.0', '1.1', '1.2', '1.3']);
export type TlsVersion = z.infer<typeof TlsVersion>;
export const Tristate = z.enum(['default', 'on', 'off']);
export type Tristate = z.infer<typeof Tristate>;
export const ShapingPreset = z.enum(['fiber', 'cable', 'dsl', '4g', '3g', 'slow-3g', 'satellite', 'offline', 'custom']);
export const ShapingCustom = z.strictObject({
  downKbps: z.number().min(0).optional(),
  upKbps: z.number().min(0).optional(),
  rttMs: z.number().min(0).optional(),
  jitterMs: z.number().min(0).optional(),
  jitterDistribution: z.enum(['uniform', 'normal', 'pareto', 'paretonormal']).optional(),
  loss: z
    .union([
      z.number().min(0).max(1),
      z.strictObject({ model: z.literal('gilbert-elliott'), p: z.number().min(0).max(1), r: z.number().min(0).max(1) }),
    ])
    .optional(),
  reorder: z.number().min(0).max(1).optional(),
  duplicate: z.number().min(0).max(1).optional(),
  queue: int().min(0).optional(),
});

const networkFields = {
  protocols: z
    .strictObject({
      http2: z.boolean().optional(),
      http3: z.enum(['auto', 'off', 'force']).optional(),
      forceQuicOn: z.array(z.string().regex(/^[^\s:]+:\d{1,5}$/, 'expected host:port')).optional(),
    })
    .optional(),
  /** minVersion, maxVersion and postQuantumKeyAgreement have no Chromium 159 policy (D-007); rules decide. */
  tls: z
    .strictObject({
      minVersion: TlsVersion.optional(),
      maxVersion: TlsVersion.optional(),
      postQuantumKeyAgreement: Tristate.optional(),
      encryptedClientHello: Tristate.optional(),
      cipherSuites: z.strictObject({ disable: z.array(z.string()).optional() }).optional(),
    })
    .optional(),
  dns: z
    .strictObject({
      /** Host name -> IP address. */
      map: z.record(z.string(), z.string()).optional(),
      httpsRecords: z.boolean().optional(),
      dnsOverHttps: z
        .union([z.enum(['off', 'automatic', 'secure']), z.strictObject({ template: z.string().url() })])
        .optional(),
    })
    .optional(),
  proxy: z
    .strictObject({ server: z.string().optional(), bypass: z.array(z.string()).optional(), pac: z.string().optional() })
    .optional(),
  trust: z
    .strictObject({
      extraRoots: z.array(z.string()).optional(),
      clientCertificates: z
        .array(
          z.strictObject({
            origin: z.string(),
            cert: z.string().optional(),
            key: z.string().optional(),
            pfx: z.string().optional(),
            passphrase: z.string().optional(),
          }),
        )
        .optional(),
      treatAsSecure: z.array(z.string()).optional(),
    })
    .optional(),
  shaping: z
    .strictObject({
      preset: ShapingPreset.optional(),
      custom: ShapingCustom.optional(),
      schedule: z
        .array(
          z.strictObject({
            /** Milliseconds on the session clock. */
            at: z.number().min(0),
            preset: ShapingPreset.optional(),
            custom: ShapingCustom.optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  // part field
  label: z.string().optional(),
};
export const NetworkSection = z.strictObject({ ref: partRef('network').optional(), ...networkFields });
export const NetworkPartData = z.strictObject(networkFields);
export type NetworkSection = z.infer<typeof NetworkSection>;
export type NetworkPartData = z.infer<typeof NetworkPartData>;

// ---------------------------------------------------------------------------------------------------------------
// 1.12 permissions, 1.13 devices
// ---------------------------------------------------------------------------------------------------------------

export const PermissionState = z.enum(['granted', 'denied', 'prompt']);
export type PermissionState = z.infer<typeof PermissionState>;
/** Permission names from the Permissions Registry (plans/03 section 1.12). Other names pass to `perm.name-known`. */
export const PERMISSION_NAMES = [
  'geolocation',
  'notifications',
  'camera',
  'microphone',
  'clipboard-read',
  'clipboard-write',
  'midi',
  'local-fonts',
  'window-management',
  'idle-detection',
  'storage-access',
  'screen-wake-lock',
  'persistent-storage',
  'speaker-selection',
  'background-sync',
] as const;
const permissionShape = Object.fromEntries(PERMISSION_NAMES.map((n) => [n, PermissionState.optional()])) as {
  [K in (typeof PERMISSION_NAMES)[number]]: z.ZodOptional<typeof PermissionState>;
};
export const PermissionsSection = z
  .strictObject({ prompts: z.enum(['accept', 'deny', 'dismiss', 'manual']).optional(), ...permissionShape })
  .catchall(PermissionState);
export type PermissionsSection = z.infer<typeof PermissionsSection>;

export const SENSOR_TYPES = [
  'accelerometer',
  'linear-acceleration',
  'gravity',
  'gyroscope',
  'magnetometer',
  'uncalibrated-magnetometer',
  'absolute-orientation',
  'relative-orientation',
  'ambient-light',
] as const;
const SensorSpec = z.strictObject({
  available: z.boolean(),
  readings: z.record(z.string(), z.number()).optional(),
});

/** Virtual authenticator options (CDP `WebAuthn.addVirtualAuthenticator`, WebDriver Add Virtual Authenticator). */
export const VirtualAuthenticator = z.strictObject({
  protocol: z.enum(['ctap2', 'u2f']),
  ctap2Version: z.enum(['ctap2_0', 'ctap2_1']).optional(),
  transport: z.enum(['usb', 'nfc', 'ble', 'cable', 'internal', 'hybrid']),
  hasResidentKey: z.boolean().optional(),
  hasUserVerification: z.boolean().optional(),
  hasLargeBlob: z.boolean().optional(),
  hasCredBlob: z.boolean().optional(),
  hasMinPinLength: z.boolean().optional(),
  hasPrf: z.boolean().optional(),
  automaticPresenceSimulation: z.boolean().optional(),
  isUserVerified: z.boolean().optional(),
});

/** Seconds, or "Infinity" (JSON has no Infinity, and `null` deletes a key in a profile layer). */
const BatteryTime = z.union([z.number().min(0), z.literal('Infinity')]);

// TODO(plans/12): typed USB, serial, HID and NFC descriptors; until then they are open objects.
const OpenDescriptor = z.record(z.string(), z.unknown());

export const DevicesSection = z.strictObject({
  cameras: z.array(partRef('camera')).optional(),
  microphones: z.array(partRef('mic')).optional(),
  speakers: z.array(partRef('speaker')).optional(),
  authenticators: z.array(VirtualAuthenticator).optional(),
  sensors: z.partialRecord(z.enum(SENSOR_TYPES), SensorSpec).optional(),
  gamepads: z.array(partRef('gamepad')).optional(),
  bluetooth: z.array(partRef('bluetooth')).optional(),
  usb: z.array(OpenDescriptor).optional(),
  serial: z.array(OpenDescriptor).optional(),
  hid: z.array(OpenDescriptor).optional(),
  nfc: z.array(OpenDescriptor).optional(),
  xr: z.array(partRef('xr')).optional(),
  battery: z
    .strictObject({
      level: z.number().min(0).max(1).optional(),
      charging: z.boolean().optional(),
      chargingTime: BatteryTime.optional(),
      dischargingTime: BatteryTime.optional(),
    })
    .optional(),
  geolocation: z
    .union([
      z.strictObject({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        accuracy: z.number().min(0).optional(),
        altitude: z.number().optional(),
        altitudeAccuracy: z.number().min(0).optional(),
        heading: z.number().min(0).max(360).optional(),
        speed: z.number().min(0).optional(),
      }),
      z.strictObject({ route: z.string() }),
    ])
    .optional(),
});
export type DevicesSection = z.infer<typeof DevicesSection>;
export type VirtualAuthenticator = z.infer<typeof VirtualAuthenticator>;

// TODO(plans/12): per-kind device part schemas (camera formats, gamepad report descriptors, XR headset data).
export const DevicePartData = z
  .object({
    label: z.string(),
    vendorId: HexId.optional(),
    productId: HexId.optional(),
  })
  .catchall(z.unknown());

// ---------------------------------------------------------------------------------------------------------------
// 1.14 performance, 1.15 automation
// ---------------------------------------------------------------------------------------------------------------

export const PerformanceSection = z.strictObject({
  cpuThrottle: z.union([z.enum(['none', 'calibrated']), z.number().min(1)]).optional(),
  clock: z.enum(['real', 'throttled', 'virtual']).optional(),
  refreshRate: int().min(24).max(360).optional(),
  gpuClock: z.enum(['default', 'locked']).optional(),
});
export type PerformanceSection = z.infer<typeof PerformanceSection>;

/**
 * Automation settings. Only `protocol` and `agentSignature` are acted on by devicelab packages today.
 *
 * TODO(out of scope): `sessionBehaviour`, `variations` and `variationsSeed` are modelled as plain data placeholders
 * only. devicelab does not implement behaviour whose purpose is to make an automated session indistinguishable from an
 * ordinary one, and nothing in @devicelab/profiles reads, derives or defaults these fields.
 */
export const AutomationSection = z.strictObject({
  protocol: z.enum(['auto', 'cdp', 'bidi', 'safaridriver']).optional(),
  /** TODO(out of scope): placeholder data only, see the section comment. */
  sessionBehaviour: z.enum(['ordinary', 'automation-defaults']).optional(),
  /** TODO(out of scope): placeholder data only, see the section comment. */
  variations: z.enum(['none', 'seed', 'population']).optional(),
  /** TODO(out of scope): placeholder data only, see the section comment. Path under `profiles/seeds/`. */
  variationsSeed: z.string().optional(),
  /** HTTP Message Signatures (RFC 9421) per the Web Bot Auth draft: identifies the automated client to sites. */
  agentSignature: z
    .strictObject({
      enabled: z.boolean().optional(),
      keyRef: z.string().optional(),
      signatureAgent: z
        .string()
        .regex(/^https:\/\//, 'signatureAgent must be an https: URL')
        .optional(),
    })
    .optional(),
});
export type AutomationSection = z.infer<typeof AutomationSection>;

/** A waiver of one rule for one profile (plans/03 section 6). */
export const Waiver = z.strictObject({ rule: z.string().min(1), reason: z.string().min(1) });
export type Waiver = z.infer<typeof Waiver>;
