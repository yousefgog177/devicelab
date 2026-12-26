/**
 * Research facts the user-agent generator reads, transcribed from research/ with the record each value comes from.
 * test/ua.test.ts checks every transcribed value against the research files, so a research change fails the tests
 * instead of drifting silently.
 *
 * Citation format: `research/<file>#<record id or JSON path>` for research records; upstream source as
 * `<repo> <path>:<lines>@<revision>` (the same form research uses) when research cites the file but does not
 * extract the value.
 */
import type { UaBrand } from '../types.js';

export const CHROMIUM_UA_SOURCE_REVISION = '159.0.8154.112';
const UAU = `chromium/src components/embedder_support/user_agent_utils.cc`;

/** Upstream citation into `components/embedder_support/user_agent_utils.cc` at the pinned tag. */
export function uaUtils(lines: string): string {
  return `${UAU}:${lines}@${CHROMIUM_UA_SOURCE_REVISION}`;
}

/** Upstream citation into `components/embedder_support/user_agent_utils_unittest.cc` at the pinned tag. */
export function uaTest(lines: string): string {
  return `${UAU.replace('.cc', '_unittest.cc')}:${lines}@${CHROMIUM_UA_SOURCE_REVISION}`;
}

export const REF = {
  algorithm: 'research/browsers/ua-ch.json#ua-ch-algorithm',
  uaStringFormat: 'research/browsers/differences.json#diff-ua-string-format',
  uaReductionHistory: 'research/browsers/differences.json#diff-history-ua-reduction',
  uaClientHintsDiff: 'research/browsers/differences.json#diff-ua-client-hints',
  chromeNotes: 'research/browsers/chrome.md#user-agent-and-client-hints',
  edgeNotes: 'research/browsers/edge.md#user-agent-and-client-hints',
  braveNotes: 'research/browsers/brave.md#user-agent-and-client-hints',
  braveModelEmpty: 'research/browsers/brave-diff.json#brave-user-agent-model-empty',
  braveUaStrict: 'research/browsers/brave-diff.json#brave-farbling-user-agent-strict',
  braveReduceMinor: 'research/browsers/brave-diff.json#brave-override-blink.features.kReduceUserAgentMinorVersion',
  braveObservedUa:
    'research/gpu-dataset/pilot/captures/cap-2026-12-20-nvidia-2c05-brave159-d3d11-011929.json#metadata.browser.userAgent',
  edgeObservedUa:
    'research/gpu-dataset/pilot/captures/cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859.json#metadata.browser.userAgent',
  chromeObservedUa:
    'research/gpu-dataset/pilot/captures/cap-2026-12-20-nvidia-2c05-chrome158-d3d11-011921.json#metadata.browser.userAgent',
  edgeVendorDoc: 'https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance',
  ruleMobile: 'research/specs/value-rules.curated.json#records.NavigatorUAData.mobile',
  rulePlatform: 'research/specs/value-rules.curated.json#records.NavigatorUAData.platform',
  rulePlatformVersion: 'research/specs/value-rules.curated.json#records.UADataValues.platformVersion',
  ruleArchitecture: 'research/specs/value-rules.curated.json#records.UADataValues.architecture',
  ruleBitness: 'research/specs/value-rules.curated.json#records.UADataValues.bitness',
  ruleModel: 'research/specs/value-rules.curated.json#records.UADataValues.model',
  ruleWow64: 'research/specs/value-rules.curated.json#records.UADataValues.wow64',
  ruleFullVersionList: 'research/specs/value-rules.curated.json#records.UADataValues.fullVersionList',
  ruleBrands: 'research/specs/value-rules.curated.json#records.NavigatorUAData.brands',
  specHeaders: 'research/specs/ua-client-hints.json#spec (https://wicg.github.io/ua-client-hints/ at a7175eef)',
  bcd: (feature: string) => `research/browsers/bcd-ranges.json#${feature}`,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Brand lists (research/browsers/ua-ch.json `kind: brand-list` records)
// ---------------------------------------------------------------------------------------------------------------

export type UaChProduct = 'chromium' | 'chrome' | 'edge' | 'brave';

export interface BrandListRecord {
  id: string;
  product: UaChProduct;
  browserVersion: string;
  chromiumMajor: number;
  brands: UaBrand[];
  /** `null` where research leaves it open (Edge: the Chromium brand's full version is closed source). */
  fullVersionList: UaBrand[] | null;
  status: 'derived-from-source' | 'needs-probe';
  probe?: string;
}

const b = (brand: string, version: string): UaBrand => ({ brand, version });
const EDGE_PROBE =
  'Launch Edge at this version on the Windows reference host, request a page from the network lab with Accept-CH: Sec-CH-UA-Full-Version-List, and record Sec-CH-UA, Sec-CH-UA-Full-Version-List and navigator.userAgentData.brands. The Sec-CH-UA value here assumes Edge keeps the upstream algorithm with brand "Microsoft Edge"; the full-version list is left null because the version Edge puts on the Chromium brand is closed-source.';

export const BRAND_LIST_RECORDS: readonly BrandListRecord[] = [
  {
    id: 'ua-ch-chrome-stable',
    product: 'chrome',
    browserVersion: '159.0.8154.112',
    chromiumMajor: 159,
    brands: [b('Google Chrome', '159'), b('Not/A)Brand', '8'), b('Chromium', '159')],
    fullVersionList: [
      b('Google Chrome', '159.0.8154.112'),
      b('Not/A)Brand', '8.0.0.0'),
      b('Chromium', '159.0.8154.112'),
    ],
    status: 'derived-from-source',
  },
  {
    id: 'ua-ch-chrome-beta',
    product: 'chrome',
    browserVersion: '161.0.8219.4',
    chromiumMajor: 161,
    brands: [b('Google Chrome', '161'), b('Chromium', '161'), b('Not;A=Brand', '24')],
    fullVersionList: [b('Google Chrome', '161.0.8219.4'), b('Chromium', '161.0.8219.4'), b('Not;A=Brand', '24.0.0.0')],
    status: 'derived-from-source',
  },
  {
    id: 'ua-ch-chromium-stable',
    product: 'chromium',
    browserVersion: '159.0.8154.112',
    chromiumMajor: 159,
    brands: [b('Chromium', '159'), b('Not/A)Brand', '8')],
    fullVersionList: [b('Chromium', '159.0.8154.112'), b('Not/A)Brand', '8.0.0.0')],
    status: 'derived-from-source',
  },
  {
    id: 'ua-ch-brave-stable',
    product: 'brave',
    browserVersion: '1.101.67',
    chromiumMajor: 159,
    brands: [b('Brave', '159'), b('Not/A)Brand', '8'), b('Chromium', '159')],
    fullVersionList: [b('Brave', '159.0.0.0'), b('Not/A)Brand', '8.0.0.0'), b('Chromium', '159.0.0.0')],
    status: 'derived-from-source',
  },
  {
    id: 'ua-ch-edge-stable',
    product: 'edge',
    browserVersion: '159.0.4402.72',
    chromiumMajor: 159,
    brands: [b('Microsoft Edge', '159'), b('Not/A)Brand', '8'), b('Chromium', '159')],
    fullVersionList: null,
    status: 'needs-probe',
    probe: EDGE_PROBE,
  },
  {
    id: 'ua-ch-edge-beta',
    product: 'edge',
    browserVersion: '160.0.4443.27',
    chromiumMajor: 160,
    brands: [b('Chromium', '160'), b('Microsoft Edge', '160'), b('Not)A;Brand', '99')],
    fullVersionList: null,
    status: 'needs-probe',
    probe: EDGE_PROBE,
  },
];

/** Product brand per browser (`null`: unbranded Chromium). Brave hard-codes "Brave" (brave.md; ua-ch-brave-stable). */
export const PRODUCT_BRAND: Record<UaChProduct, string | null> = {
  chromium: null,
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
  brave: 'Brave',
};

/**
 * Chromium majors at which research verified the brand-list port against `user_agent_utils_unittest.cc`
 * (ua-ch-algorithm `verification[].tag`). Majors inside this range are treated as covered; outside it the list is
 * still computed but marked modelled.
 */
export const BRAND_ALGORITHM_VERIFIED = { tags: ['159.0.8154.112', '161.0.8219.4'], minMajor: 159, maxMajor: 161 };

/** Microsoft's v120 sample that the port reproduces with brand "Microsoft Edge" (ua-ch-algorithm edgeVendorDocSamples). */
export const EDGE_VENDOR_SAMPLE = {
  major: 120,
  secChUa: '"Not_A Brand";v="8", "Chromium";v="120", "Microsoft Edge";v="120"',
};

// ---------------------------------------------------------------------------------------------------------------
// User-Agent string (research/browsers/differences.json#diff-ua-string-format)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Chromium majors for which the reduced format is recorded: `kReduceUserAgentMinorVersion` is a stable runtime
 * feature at 159.0.8154.112 (diff-history-ua-reduction). Other majors are computed the same way but marked modelled.
 */
export const UA_FORMAT_RECORDED = { minMajor: 159, maxMajor: 159 };

/** Unified (frozen) platform tokens. */
export const PLATFORM_TOKEN = {
  /** diff-ua-string-format values.chromium.windowsPlatformToken (user_agent_utils.cc:300). */
  windows: 'Windows NT 10.0; Win64; x64',
  /** diff-ua-string-format values.chromium.macPlatformToken (user_agent_utils.cc:298). */
  macos: 'Macintosh; Intel Mac OS X 10_15_7',
  /**
   * Read from user_agent_utils.cc:304 at the pinned tag (`GetUnifiedPlatform`, IS_LINUX branch). The research record
   * cites this file but extracts only the Windows and macOS tokens; the gap is reported with the value.
   */
  linux: 'X11; Linux x86_64',
} as const;

/** `BuildUserAgentFromOSAndProduct` (user_agent_utils.cc:890-901); matches every observed UA in research. */
export function uaFromPlatformAndProduct(platform: string, product: string): string {
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) ${product} Safari/537.36`;
}

// ---------------------------------------------------------------------------------------------------------------
// Version gates (research/browsers/bcd-ranges.json, @mdn/browser-compat-data 8.1.14; Chrome ranges)
// ---------------------------------------------------------------------------------------------------------------

export const SINCE = {
  userAgentData: { major: 90, feature: 'api.Navigator.userAgentData' },
  platform: { major: 93, feature: 'api.NavigatorUAData.platform' },
  bitness: { major: 93, feature: 'http.headers.Sec-CH-UA-Bitness' },
  fullVersionList: { major: 98, feature: 'http.headers.Sec-CH-UA-Full-Version-List' },
  wow64: { major: 100, feature: 'http.headers.Sec-CH-UA-WoW64' },
  formFactors: { major: 124, feature: 'http.headers.Sec-CH-UA-Form-Factors' },
} as const;
