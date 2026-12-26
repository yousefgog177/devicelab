// Typed views of the research data bundled in src/data/*.json by scripts/sync-data.mjs (never edited by hand).

import angleJson from './data/angle.json' with { type: 'json' };
import cpuJson from './data/cpu.json' with { type: 'json' };
import deviceMemoryJson from './data/device-memory.json' with { type: 'json' };
import displayJson from './data/display.json' with { type: 'json' };
import intlJson from './data/intl.json' with { type: 'json' };
import netKnobsJson from './data/net-knobs.json' with { type: 'json' };
import platformJson from './data/platform.json' with { type: 'json' };
import webgpuTiersJson from './data/webgpu-tiers.json' with { type: 'json' };

/** A source entry as the research files write it (research/schemas/common.schema.json). */
export interface ResearchSource {
  readonly kind: string;
  readonly url?: string;
  readonly repo?: string;
  readonly path?: string;
  readonly revision?: string;
  readonly lines?: string;
  readonly [key: string]: unknown;
}

export interface AngleFormat {
  readonly id: string;
  readonly family: string;
  readonly backend?: string;
  readonly os: readonly string[];
  readonly template: string;
  readonly rules: readonly string[];
  readonly sources: readonly ResearchSource[];
}

export interface AngleData {
  readonly source: string;
  readonly revision: string;
  readonly vendorNames: Readonly<Record<string, string>>;
  readonly pciVendorShort: Readonly<Record<string, string>>;
  readonly chromiumMasked: { readonly renderer: string; readonly vendor: string };
  /** Backends whose `{backendVendor}` is ANGLE's name for the PCI vendor id (others use the driver's GL_VENDOR). */
  readonly backendVendorFromPci: readonly string[];
  readonly formats: readonly AngleFormat[];
}

export type TierValue = number | { readonly symbolic: string };

export interface WebgpuLimitTiers {
  readonly name: string;
  readonly class: 'Maximum' | 'Alignment';
  readonly scope: string;
  readonly values: Readonly<Record<string, TierValue>>;
}

export interface WebgpuTierGroup {
  readonly group: string;
  readonly tiers: readonly string[];
  readonly limits: readonly WebgpuLimitTiers[];
  readonly sources: readonly ResearchSource[];
}

export interface WebgpuTiersData {
  readonly source: string;
  readonly revision: string;
  readonly chromiumVersion: string;
  readonly chromiumMajor: number;
  readonly tieringRule: { readonly rule: string; readonly consequence: string };
  readonly groups: readonly WebgpuTierGroup[];
}

export interface DeviceMemoryRange {
  /** BCD browser key (`chrome`, `edge`). */
  readonly browser: string;
  readonly platform: 'desktop' | 'android';
  readonly fromMajor: number;
  /** Inclusive; null when the range is open to newer versions. */
  readonly untilMajor: number | null;
  readonly values: readonly number[];
  readonly basis: string;
}

export interface DeviceMemoryData {
  readonly source: readonly string[];
  readonly spec: string;
  readonly ranges: readonly DeviceMemoryRange[];
  readonly unsupported: readonly string[];
}

export interface DisplayData {
  readonly source: string;
  readonly colorDepth: { readonly sdr: number; readonly hdr: number; readonly rule: string };
  readonly windows: { readonly taskbarHeightDip: number; readonly cssScreenFromPhysical: string };
  readonly ubuntu: {
    readonly os: string;
    readonly scaleMin: number;
    readonly scaleMax: number;
    readonly stepsPerInteger: number;
    readonly minimumLogicalWidth: number;
    readonly minimumLogicalHeight: number;
  };
  readonly macos: { readonly backingScaleFactors: readonly number[] };
}

/** Chromium policy `supported_on` ranges, keyed `chrome.*`, `chrome_os`, `android`. */
export type PolicySupport = Readonly<Record<string, { readonly since: string; readonly until: string | null }>>;

export interface ChromiumPolicyKnob {
  readonly policy: string;
  readonly supportedOn: PolicySupport;
  readonly values: readonly { readonly value: unknown; readonly supportedOn?: PolicySupport }[];
}

export interface NetKnobsData {
  readonly source: string;
  readonly revision: string;
  readonly chromium: Readonly<Record<string, ChromiumPolicyKnob>>;
}

/** A per-browser bound on navigator.hardwareConcurrency that research records. */
export type ConcurrencyClamp =
  | {
      readonly browser: string;
      readonly kind: 'values';
      /** The only values the browser reports. */
      readonly values: readonly number[];
      readonly fromVersion: string;
      readonly basis: string;
      readonly source: string;
    }
  | {
      readonly browser: string;
      readonly kind: 'max';
      readonly max: number;
      /** The release research read the value from; other majors are not checked against it. */
      readonly major: number;
      readonly basis: string;
      readonly source: string;
    };

export interface UaArch {
  readonly architecture: string;
  readonly bitness: string;
}

export interface CpuData {
  readonly source: readonly string[];
  readonly hardwareConcurrency: {
    readonly spec: string;
    readonly min: number;
    readonly uaMayLower: boolean;
    readonly clamps: readonly ConcurrencyClamp[];
  };
  readonly uaClientHints: {
    readonly spec: { readonly architecture: string; readonly bitness: string };
    readonly architectures: readonly string[];
    readonly bitnesses: readonly string[];
    readonly wow64: string;
    /** Profile `os.arch` -> the UA-CH architecture bucket and bitness. */
    readonly osArch: Readonly<Record<string, UaArch>>;
  };
}

/** A BCD support range list per desktop browser key (`chrome`, `edge`, `firefox`, `safari`), as bcd-ranges.json writes it. */
export type BcdRanges = Readonly<Record<string, readonly string[]>>;

/** research/emulation-support.json: how one engine family applies one profile field. */
export interface EmulationMechanism {
  readonly status: string;
  /** Mechanism kind; `unsupported` and `not-applied` mean research found no way to apply the field. */
  readonly kind: string | null;
  readonly description?: string;
  readonly note?: string;
}

export interface IcuRelease {
  readonly family: string;
  /** `chrome-159`, `brave-1.101`, `safari`. */
  readonly browsers: readonly string[];
  readonly icu: string | null;
  readonly cldr: string | null;
  readonly tzdata: string | null;
}

export interface PlatformData {
  readonly source: readonly string[];
  readonly bcd: {
    readonly revision: string;
    readonly generated: string;
    readonly features: Readonly<Record<string, BcdRanges>>;
  };
  readonly emulation: {
    readonly revision: string;
    readonly generated: string;
    readonly fields: Readonly<Record<string, Readonly<Record<string, EmulationMechanism>>>>;
  };
  readonly icu: readonly IcuRelease[];
  /** Layout engine (`xkb`, `keylayout`, `kbd-dll`) -> layout ids research has a key map for. */
  readonly keyboardLayouts: Readonly<Record<string, readonly string[]>>;
  readonly uaCh: { readonly greasedVersions: readonly string[]; readonly greaseyChars: readonly string[] };
  readonly geckoCipherSuites: { readonly revision: string; readonly suites: readonly string[] };
  /** Pinned release version per browser and channel (research/pins.json). */
  readonly releases: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** One encoding of the Encoding Standard table and its labels (research/intl/encoding-labels.json). */
export interface EncodingEntry {
  readonly name: string;
  readonly labels: readonly string[];
}

/** Intl data measured in one browser release (research/intl/<browser>-<major>/, research/intl/harvest/run.mjs). */
export interface IntlRelease {
  /** `edge-159`. */
  readonly key: string;
  readonly browser: string;
  readonly version: string;
  readonly chromiumMajor: number;
  readonly date: string;
  readonly run: string;
  /** The research directory the release was read from. */
  readonly source: string;
  /**
   * Whether the other Chromium-family browsers at the same milestone share the answer: every ICU item it is read from
   * is byte-identical in Chromium's own icudtl.dat (research/intl/<release>/versions.json).
   */
  readonly sameAsChromium: { readonly locales: boolean; readonly timeZones: boolean };
  /** tzdata release of the zone identifiers the run probed. */
  readonly tzdata: string;
  /** Locales Intl.DateTimeFormat has data for (canonical BCP 47 tags). */
  readonly locales: readonly string[];
  /** Time-zone identifiers Intl.DateTimeFormat accepts, spelled as ICU spells them. */
  readonly timeZones: readonly string[];
  /** Encoding Standard labels the release's TextDecoder rejects (the replacement encoding's). */
  readonly textDecoderRejectsStandardLabels: readonly string[];
}

export interface IntlData {
  readonly source: readonly string[];
  readonly encodingLabels: {
    readonly revision: string;
    readonly generated: string;
    readonly encodings: readonly EncodingEntry[];
  };
  readonly releases: readonly IntlRelease[];
}

/** Everything the built-in rules read from research/, as bundled at build time. */
export interface ResearchData {
  readonly angle: AngleData;
  readonly webgpuTiers: WebgpuTiersData;
  readonly deviceMemory: DeviceMemoryData;
  readonly display: DisplayData;
  readonly netKnobs: NetKnobsData;
  readonly cpu: CpuData;
  readonly platform: PlatformData;
  readonly intl: IntlData;
}

export const researchData: ResearchData = {
  angle: angleJson as AngleData,
  webgpuTiers: webgpuTiersJson as WebgpuTiersData,
  deviceMemory: deviceMemoryJson as DeviceMemoryData,
  display: displayJson as DisplayData,
  netKnobs: netKnobsJson as NetKnobsData,
  cpu: cpuJson as CpuData,
  platform: platformJson as PlatformData,
  intl: intlJson as IntlData,
};
