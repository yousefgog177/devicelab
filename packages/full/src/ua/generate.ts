/**
 * User-Agent string and User-Agent Client Hints for a Chromium-family browser version on an OS, as the real browser
 * reports them (plans/03 §1.2 `browser.userAgent`: "generated from browser version, OS and CPU by the browser's own
 * reduction and brand-list algorithm"). Every value carries its status and the research it comes from; a value
 * research does not give (the Windows `platformVersion` of a build, Edge's full-version list, Brave's
 * `uaFullVersion`) comes back without a value and with status `needs-probe`, never a guess.
 *
 * Covered: Chrome, Chromium, Edge and Brave on desktop Windows, Linux and macOS. Pure: no I/O.
 */
import { DeviceLabError } from '../errors.js';
import type { Arch, OsName, UaBrand } from '../types.js';
import { majorOf } from '../version.js';
import { generateBrandVersionList, serializeBrandList, sfBoolean, sfString } from './brands.js';
import {
  BRAND_ALGORITHM_VERIFIED,
  BRAND_LIST_RECORDS,
  type BrandListRecord,
  EDGE_VENDOR_SAMPLE,
  PLATFORM_TOKEN,
  PRODUCT_BRAND,
  REF,
  SINCE,
  UA_FORMAT_RECORDED,
  uaFromPlatformAndProduct,
  uaTest,
  uaUtils,
} from './data.js';

export type UaBrowserName = 'chrome' | 'chromium' | 'edge' | 'brave';

export interface UaGeneratorInput {
  browser: {
    name: UaBrowserName;
    /** Exact version (`159.0.8154.112`; Brave `1.101.67`) or a major (`159`). Channel aliases must be resolved first. */
    version: string;
    /** Chromium major, needed for Brave versions research does not map (`ua-ch-brave-stable` maps 1.101.67 → 159). */
    chromiumMajor?: number;
  };
  os: {
    name: OsName;
    /** Marketing version (`11`, `24.04`, `14.5`). */
    version: string;
    build?: string;
    /** UA-CH `platformVersion` for this build when a record gives it (an OS part's `uaPlatformVersion`). */
    platformVersion?: string;
    /** Citation for `platformVersion`. */
    platformVersionSource?: string;
  };
  /** OS / CPU architecture. */
  arch: Arch;
  /** Architecture of the browser binary when it differs from the OS (a 32-bit build on 64-bit Windows is WOW64). */
  browserArch?: Arch;
  /** `--headless`: Chromium prefixes the product token with `Headless` (user_agent_utils.cc:447-451). */
  headless?: boolean;
}

/**
 * - `sourced`: a research record gives the value, or it follows from a rule or source research cites (`basis`).
 * - `modelled`: computed the same way, but research marks the result unconfirmed (Edge) or only verified it at other
 *   versions; `reason` says which.
 * - `needs-probe`: research holds no value; `probe` says how to measure it. No value is returned.
 * - `needs-exact-version`: the value depends on the exact build and only a major was given.
 * - `not-covered`: the generator has no data for this OS.
 * - `not-applicable`: this browser version does not expose the value (before the version that added it).
 */
export type UaValueStatus =
  'sourced' | 'modelled' | 'needs-probe' | 'needs-exact-version' | 'not-covered' | 'not-applicable';

export type UaBasis =
  'research-record' | 'algorithm' | 'pinned-source' | 'spec-rule' | 'vendor-doc' | 'observation' | 'profile';

export interface UaValue<T> {
  /** Absent unless the status is `sourced` or `modelled`. */
  value?: T;
  status: UaValueStatus;
  basis?: UaBasis;
  /** Citations: research records first, then the upstream source or document they rest on. */
  sources: string[];
  reason?: string;
  probe?: string;
}

export type UaHeaderName =
  | 'Sec-CH-UA'
  | 'Sec-CH-UA-Mobile'
  | 'Sec-CH-UA-Platform'
  | 'Sec-CH-UA-Platform-Version'
  | 'Sec-CH-UA-Arch'
  | 'Sec-CH-UA-Bitness'
  | 'Sec-CH-UA-Model'
  | 'Sec-CH-UA-Full-Version'
  | 'Sec-CH-UA-Full-Version-List'
  | 'Sec-CH-UA-WoW64'
  | 'Sec-CH-UA-Form-Factors';

export interface UaHeader extends UaValue<string> {
  /** Low-entropy hints are sent on every secure request; the others only after the site asks with Accept-CH. */
  sentByDefault: boolean;
}

export interface UaMissing {
  path: string;
  status: Extract<UaValueStatus, 'needs-probe' | 'needs-exact-version' | 'not-covered'>;
  reason: string;
  probe?: string;
}

export interface GeneratedUserAgent {
  input: UaGeneratorInput;
  chromiumMajor: number;
  /** `navigator.userAgent` and the User-Agent request header. */
  userAgent: UaValue<string>;
  /** `navigator.userAgentData` brands, mobile, platform. */
  lowEntropy: { brands: UaValue<UaBrand[]>; mobile: UaValue<boolean>; platform: UaValue<string> };
  /** `getHighEntropyValues()` hints. */
  highEntropy: {
    platformVersion: UaValue<string>;
    architecture: UaValue<string>;
    bitness: UaValue<string>;
    model: UaValue<string>;
    uaFullVersion: UaValue<string>;
    fullVersionList: UaValue<UaBrand[]>;
    wow64: UaValue<boolean>;
    formFactors: UaValue<string[]>;
  };
  headers: Record<UaHeaderName, UaHeader>;
  /** Values without a value, with the reason and the probe that would supply them. */
  missing: UaMissing[];
  /** Paths of values that are present but modelled. */
  modelled: string[];
  /** True when every value is `sourced` or `not-applicable`. */
  complete: boolean;
}

// ---------------------------------------------------------------------------------------------------------------

const DESKTOP_OS = ['windows', 'linux', 'macos'] as const;
type DesktopOs = (typeof DESKTOP_OS)[number];

function isDesktop(os: OsName): os is DesktopOs {
  return (DESKTOP_OS as readonly string[]).includes(os);
}

function sourced<T>(value: T, basis: UaBasis, sources: string[], reason?: string): UaValue<T> {
  return { value, status: 'sourced', basis, sources, ...(reason ? { reason } : {}) };
}

function modelled<T>(value: T, basis: UaBasis, sources: string[], reason: string, probe?: string): UaValue<T> {
  return { value, status: 'modelled', basis, sources, reason, ...(probe ? { probe } : {}) };
}

function absent<T>(
  status: Exclude<UaValueStatus, 'sourced' | 'modelled'>,
  sources: string[],
  reason: string,
  probe?: string,
): UaValue<T> {
  return { status, sources, reason, ...(probe ? { probe } : {}) };
}

function gate<T>(major: number, since: { major: number; feature: string }, make: () => UaValue<T>): UaValue<T> {
  if (major < since.major) {
    return absent('not-applicable', [REF.bcd(since.feature)], `${since.feature} ships from Chromium ${since.major}`);
  }
  return make();
}

/** Chromium major of the browser version (Brave via the research mapping or `chromiumMajor`). */
export function uaChromiumMajor(browser: UaGeneratorInput['browser']): number {
  if (!/^\d+(\.\d+)*$/.test(browser.version)) {
    throw new DeviceLabError(
      'EB_PROFILE_INVALID',
      `user-agent generation needs a resolved version, not "${browser.version}" (resolve channel aliases first)`,
    );
  }
  if (browser.name !== 'brave') return majorOf(browser.version);
  const rec = BRAND_LIST_RECORDS.find((r) => r.product === 'brave' && r.browserVersion === browser.version);
  if (rec) return rec.chromiumMajor;
  if (browser.chromiumMajor !== undefined) return browser.chromiumMajor;
  throw new DeviceLabError(
    'EB_PROFILE_INVALID',
    `Brave ${browser.version}: research maps no Chromium major to this version; pass browser.chromiumMajor`,
  );
}

function isExactVersion(browser: UaGeneratorInput['browser']): boolean {
  return browser.name === 'brave'
    ? /^\d+\.\d+\.\d+$/.test(browser.version)
    : /^\d+\.\d+\.\d+\.\d+$/.test(browser.version);
}

function sameBrands(a: readonly UaBrand[], b: readonly UaBrand[]): boolean {
  return a.length === b.length && a.every((x, i) => x.brand === b[i]?.brand && x.version === b[i]?.version);
}

function recordRef(r: BrandListRecord): string {
  return `research/browsers/ua-ch.json#${r.id}`;
}

/** Status of an algorithm-computed list for a product and major that no research record tabulates. */
function algorithmList(
  name: UaBrowserName,
  major: number,
  list: UaBrand[],
  what: string,
  extraSources: string[] = [],
): UaValue<UaBrand[]> {
  const sources = [REF.algorithm, ...extraSources, uaUtils('153-174,210-256,504-552')];
  if (name === 'edge') {
    return modelled(
      list,
      'algorithm',
      [...sources, REF.edgeNotes, REF.edgeVendorDoc],
      `Edge is closed source: its ${what} is modelled as the upstream algorithm with brand "Microsoft Edge" (the port reproduces Microsoft's Chromium ${EDGE_VENDOR_SAMPLE.major} sample); unconfirmed until probed`,
    );
  }
  const v = BRAND_ALGORITHM_VERIFIED;
  if (major >= v.minMajor && major <= v.maxMajor) return sourced(list, 'algorithm', sources);
  return modelled(
    list,
    'algorithm',
    sources,
    `the brand-list algorithm is verified at Chromium ${v.tags.join(' and ')} only; Chromium ${major} is outside that range`,
  );
}

// ---------------------------------------------------------------------------------------------------------------

function userAgentString(input: UaGeneratorInput, major: number): UaValue<string> {
  const os = input.os.name;
  if (!isDesktop(os)) {
    return absent('not-covered', [REF.uaStringFormat], `research records no ${os} user-agent format`);
  }
  const product = `${input.headless ? 'Headless' : ''}Chrome/${major}.0.0.0`;
  let ua = uaFromPlatformAndProduct(PLATFORM_TOKEN[os], product);
  if (input.browser.name === 'edge') ua += ` Edg/${major}.0.0.0`;

  const sources: string[] = [REF.uaStringFormat, uaUtils('278-312,466-471,890-901'), uaTest('150-166')];
  const notes: string[] = [];
  let basis: UaBasis = 'research-record';
  if (input.browser.name === 'edge') sources.push(REF.edgeNotes, REF.edgeVendorDoc);
  if (input.browser.name === 'brave') {
    // Brave keeps the Chromium UA in its default (balanced) mode; only strict farbling appends spaces in JS.
    basis = 'observation';
    sources.push(REF.braveObservedUa, REF.braveUaStrict, REF.braveReduceMinor);
    notes.push('Brave sends the Chromium UA without a Brave token (dev-host observation; default Shields mode)');
  }
  if (os === 'linux') {
    basis = 'pinned-source';
    sources.push(uaUtils('304'));
    notes.push(
      'the Linux token is read from user_agent_utils.cc:304 at the pinned tag; diff-ua-string-format records only the Windows and macOS tokens',
    );
  }
  if (input.headless) {
    sources.push(uaUtils('447-451'), REF.edgeObservedUa, REF.chromeObservedUa);
    notes.push('headless: the product token is HeadlessChrome, as the browser itself reports in headless mode');
  }
  if (major < UA_FORMAT_RECORDED.minMajor || major > UA_FORMAT_RECORDED.maxMajor) {
    return modelled(
      ua,
      basis,
      [...sources, REF.uaReductionHistory],
      `the reduced format (kReduceUserAgentMinorVersion, unified platform) is recorded at Chromium ${UA_FORMAT_RECORDED.minMajor}; Chromium ${major} is assumed to use it`,
    );
  }
  return sourced(ua, basis, sources, notes.length ? notes.join('; ') : undefined);
}

function brands(input: UaGeneratorInput, major: number): UaValue<UaBrand[]> {
  const name = input.browser.name;
  const computed = generateBrandVersionList(major, PRODUCT_BRAND[name], String(major), 'major');
  const rec = BRAND_LIST_RECORDS.find((r) => r.product === name && r.chromiumMajor === major);
  if (!rec) return algorithmList(name, major, computed, 'brand list', [REF.ruleBrands]);
  if (!sameBrands(rec.brands, computed)) {
    throw new DeviceLabError('EB_INTEGRITY', `brand-list port disagrees with ${recordRef(rec)}`);
  }
  if (rec.status === 'needs-probe') {
    return modelled(
      rec.brands,
      'research-record',
      [recordRef(rec), REF.algorithm, REF.edgeNotes, REF.edgeVendorDoc],
      'research models this list from the upstream algorithm with brand "Microsoft Edge" (record status needs-probe)',
      rec.probe,
    );
  }
  return sourced(rec.brands, 'research-record', [recordRef(rec), REF.algorithm]);
}

function fullVersionList(input: UaGeneratorInput, major: number): UaValue<UaBrand[]> {
  const { name, version } = input.browser;
  if (name === 'edge') {
    const rec = BRAND_LIST_RECORDS.find((r) => r.product === 'edge' && r.chromiumMajor === major);
    return absent(
      'needs-probe',
      [...(rec ? [recordRef(rec)] : []), REF.edgeNotes],
      'research leaves the Edge full-version list null: the version Edge puts on the Chromium brand is closed source',
      rec?.probe ?? BRAND_LIST_RECORDS.find((r) => r.product === 'edge')?.probe,
    );
  }
  if (name === 'brave') {
    // BRAVE_BRAND_VERSION_OVERRIDE_FOR_FULL_BRAND_VERSION_TYPE: every non-GREASE brand carries `<major>.0.0.0`.
    const list = generateBrandVersionList(major, 'Brave', `${major}.0.0.0`, 'full');
    const rec = BRAND_LIST_RECORDS.find((r) => r.product === 'brave' && r.chromiumMajor === major);
    if (rec?.fullVersionList && sameBrands(rec.fullVersionList, list)) {
      return sourced(rec.fullVersionList, 'research-record', [recordRef(rec), REF.algorithm, REF.braveNotes]);
    }
    return algorithmList(name, major, list, 'full-version list', [REF.braveNotes]);
  }
  if (!isExactVersion(input.browser)) {
    return absent(
      'needs-exact-version',
      [REF.ruleFullVersionList],
      `browser version "${version}" is not an exact build`,
    );
  }
  const list = generateBrandVersionList(major, PRODUCT_BRAND[name], version, 'full');
  const rec = BRAND_LIST_RECORDS.find((r) => r.product === name && r.browserVersion === version);
  if (rec?.fullVersionList && sameBrands(rec.fullVersionList, list)) {
    return sourced(rec.fullVersionList, 'research-record', [recordRef(rec), REF.algorithm]);
  }
  return algorithmList(name, major, list, 'full-version list', [REF.ruleFullVersionList]);
}

function uaFullVersion(input: UaGeneratorInput): UaValue<string> {
  const { name, version } = input.browser;
  if (name === 'brave') {
    return absent(
      'needs-probe',
      [REF.braveNotes, 'brave/brave-core chromium_src/components/embedder_support/user_agent_utils.cc@v1.101.67'],
      "Brave's patch rewrites only the brand full-version list; metadata.full_version comes from version_info::GetVersionNumber() (user_agent_utils.cc:664), which Brave's version_info overrides, and research records no value",
      `navigator.userAgentData.getHighEntropyValues(['uaFullVersion']) in Brave ${version} on the reference host`,
    );
  }
  if (!isExactVersion(input.browser)) {
    return absent('needs-exact-version', [uaUtils('664')], `browser version "${version}" is not an exact build`);
  }
  if (name === 'edge') {
    return modelled(
      version,
      'vendor-doc',
      [REF.edgeNotes, REF.edgeVendorDoc],
      "Microsoft's sample reports uaFullVersion 120.0.2210.91 (an Edge build number) for Edge 120; research records no value for this version",
      `navigator.userAgentData.getHighEntropyValues(['uaFullVersion']) in Edge ${version} on the reference host`,
    );
  }
  const rec = BRAND_LIST_RECORDS.find((r) => r.product === name && r.browserVersion === version);
  return sourced(version, 'pinned-source', [...(rec ? [recordRef(rec)] : []), uaUtils('664')]);
}

function platformName(os: DesktopOs): string {
  return os === 'windows' ? 'Windows' : os === 'macos' ? 'macOS' : 'Linux';
}

function platformVersion(input: UaGeneratorInput): UaValue<string> {
  const os = input.os;
  if (os.platformVersion !== undefined) {
    return sourced(os.platformVersion, 'profile', [os.platformVersionSource ?? 'profile os.uaPlatformVersion']);
  }
  switch (os.name) {
    case 'linux':
      return sourced('', 'spec-rule', [REF.rulePlatformVersion, uaUtils('593-594')]);
    case 'macos': {
      const [maj = '0', min = '0', fix = '0'] = os.version.split('.');
      return sourced(`${maj}.${min}.${fix}`, 'spec-rule', [REF.rulePlatformVersion, uaUtils('595-600')]);
    }
    case 'windows': {
      const build = os.build ?? `(version ${os.version}, no build)`;
      return absent(
        'needs-probe',
        [REF.rulePlatformVersion, uaUtils('109-150')],
        `research records no Windows.Foundation.UniversalApiContract version for Windows build ${build}; Chromium reads it from the registry`,
        `navigator.userAgentData.getHighEntropyValues(['platformVersion']) on a reference host of Windows build ${build}`,
      );
    }
    default:
      return absent('not-covered', [REF.rulePlatformVersion], `the generator has no ${os.name} data`);
  }
}

function architecture(os: DesktopOs, arch: Arch): UaValue<string> {
  const value = arch === 'arm64' || arch === 'arm' ? 'arm' : 'x86';
  const lines = os === 'windows' ? '701-715' : os === 'macos' ? '716-723' : '357-368,732-733';
  return sourced(value, 'pinned-source', [REF.ruleArchitecture, uaUtils(lines)]);
}

function bitness(input: UaGeneratorInput, os: DesktopOs): UaValue<string> {
  const { arch, browserArch } = input;
  if (os === 'windows') {
    if (browserArch !== undefined && browserArch !== arch) {
      return absent(
        'needs-probe',
        [REF.ruleBitness, uaUtils('750-755')],
        `bitness for a ${browserArch} build on ${arch} Windows depends on base::win::OSInfo::GetArchitecture(), which research does not cover`,
        "navigator.userAgentData.getHighEntropyValues(['bitness']) from that build on the reference host",
      );
    }
    return sourced(arch === 'x86' ? '32' : '64', 'pinned-source', [REF.ruleBitness, uaUtils('750-755')]);
  }
  if (os === 'macos') return sourced('64', 'pinned-source', [REF.ruleBitness, uaUtils('756-757')]);
  return sourced(arch === 'x64' || arch === 'arm64' ? '64' : '32', 'pinned-source', [
    REF.ruleBitness,
    uaUtils('764-765'),
  ]);
}

const HEADER_SOURCES = [REF.specHeaders];

function header(
  value: UaValue<unknown>,
  serialize: () => string,
  sentByDefault: boolean,
  extra: string[] = HEADER_SOURCES,
): UaHeader {
  if (value.status !== 'sourced' && value.status !== 'modelled') {
    const { value: _omit, ...rest } = value;
    return { ...rest, sentByDefault };
  }
  return { ...value, value: serialize(), sources: [...value.sources, ...extra], sentByDefault };
}

/**
 * The user agent and client hints that `input.browser` reports on `input.os` (desktop, not mobile).
 * Throws `EB_PROFILE_INVALID` for unresolved versions or a Brave version without a Chromium major.
 */
export function generateUserAgent(input: UaGeneratorInput): GeneratedUserAgent {
  const major = uaChromiumMajor(input.browser);
  const osName = input.os.name;
  const desktop = isDesktop(osName);
  const notCovered = <T>(): UaValue<T> =>
    absent('not-covered', [], `the generator covers desktop Windows, Linux and macOS, not ${osName}`);
  const ua = gate(major, SINCE.userAgentData, () => sourced(true, 'spec-rule', []));
  const uaData = ua.status !== 'not-applicable';

  const lowEntropy: GeneratedUserAgent['lowEntropy'] = {
    brands: uaData ? brands(input, major) : (ua as UaValue<never>),
    mobile: !desktop
      ? notCovered()
      : uaData
        ? sourced(false, 'pinned-source', [REF.ruleMobile, uaUtils('554-569')])
        : (ua as UaValue<never>),
    platform: !desktop
      ? notCovered()
      : gate(major, SINCE.platform, () =>
          sourced(platformName(osName), 'pinned-source', [REF.rulePlatform, uaUtils('603-632'), uaTest('350-367')]),
        ),
  };

  const he = <T>(make: () => UaValue<T>): UaValue<T> =>
    !desktop ? notCovered() : uaData ? make() : (ua as UaValue<never>);
  const highEntropy: GeneratedUserAgent['highEntropy'] = {
    platformVersion: he(() => platformVersion(input)),
    architecture: he(() => architecture(osName as DesktopOs, input.arch)),
    bitness: he(() => gate(major, SINCE.bitness, () => bitness(input, osName as DesktopOs))),
    model: he(() =>
      sourced('', 'pinned-source', [
        REF.ruleModel,
        uaUtils('820-837'),
        ...(input.browser.name === 'brave' ? [REF.braveModelEmpty] : []),
      ]),
    ),
    uaFullVersion: he(() => uaFullVersion(input)),
    fullVersionList: uaData
      ? gate(major, SINCE.fullVersionList, () => fullVersionList(input, major))
      : (ua as UaValue<never>),
    wow64: he(() =>
      gate(major, SINCE.wow64, () =>
        sourced(osName === 'windows' && input.arch === 'x64' && input.browserArch === 'x86', 'pinned-source', [
          REF.ruleWow64,
          uaUtils('903-909'),
        ]),
      ),
    ),
    formFactors: he(() =>
      gate(major, SINCE.formFactors, () =>
        sourced(['Desktop'], 'pinned-source', [
          REF.bcd(SINCE.formFactors.feature),
          uaUtils('667,674-687'),
          uaTest('383-385'),
        ]),
      ),
    ),
  };

  const brandHeaderSources = [
    REF.algorithm,
    'chromium/src third_party/blink/common/user_agent/user_agent_metadata.cc:38-66',
  ];
  const docSample = [...HEADER_SOURCES, REF.edgeVendorDoc];
  const headers: Record<UaHeaderName, UaHeader> = {
    'Sec-CH-UA': header(
      lowEntropy.brands,
      () => serializeBrandList(lowEntropy.brands.value ?? []),
      true,
      brandHeaderSources,
    ),
    'Sec-CH-UA-Mobile': header(lowEntropy.mobile, () => sfBoolean(lowEntropy.mobile.value ?? false), true, docSample),
    'Sec-CH-UA-Platform': header(lowEntropy.platform, () => sfString(lowEntropy.platform.value ?? ''), true, docSample),
    'Sec-CH-UA-Platform-Version': header(
      highEntropy.platformVersion,
      () => sfString(highEntropy.platformVersion.value ?? ''),
      false,
    ),
    'Sec-CH-UA-Arch': header(highEntropy.architecture, () => sfString(highEntropy.architecture.value ?? ''), false),
    'Sec-CH-UA-Bitness': header(highEntropy.bitness, () => sfString(highEntropy.bitness.value ?? ''), false),
    'Sec-CH-UA-Model': header(highEntropy.model, () => sfString(highEntropy.model.value ?? ''), false),
    'Sec-CH-UA-Full-Version': header(
      highEntropy.uaFullVersion,
      () => sfString(highEntropy.uaFullVersion.value ?? ''),
      false,
    ),
    'Sec-CH-UA-Full-Version-List': header(
      highEntropy.fullVersionList,
      () => serializeBrandList(highEntropy.fullVersionList.value ?? []),
      false,
      brandHeaderSources,
    ),
    'Sec-CH-UA-WoW64': header(highEntropy.wow64, () => sfBoolean(highEntropy.wow64.value ?? false), false),
    'Sec-CH-UA-Form-Factors': header(
      highEntropy.formFactors,
      () => (highEntropy.formFactors.value ?? []).map(sfString).join(', '),
      false,
    ),
  };

  const userAgent = userAgentString(input, major);
  const values: [string, UaValue<unknown>][] = [
    ['userAgent', userAgent],
    ...Object.entries(lowEntropy).map(([k, v]): [string, UaValue<unknown>] => [`lowEntropy.${k}`, v]),
    ...Object.entries(highEntropy).map(([k, v]): [string, UaValue<unknown>] => [`highEntropy.${k}`, v]),
  ];
  const missing: UaMissing[] = [];
  const modelledPaths: string[] = [];
  for (const [path, v] of values) {
    if (v.status === 'modelled') modelledPaths.push(path);
    if (v.status === 'needs-probe' || v.status === 'needs-exact-version' || v.status === 'not-covered') {
      missing.push({ path, status: v.status, reason: v.reason ?? '', ...(v.probe ? { probe: v.probe } : {}) });
    }
  }

  return {
    input,
    chromiumMajor: major,
    userAgent,
    lowEntropy,
    highEntropy,
    headers,
    missing,
    modelled: modelledPaths,
    complete: missing.length === 0 && modelledPaths.length === 0,
  };
}
