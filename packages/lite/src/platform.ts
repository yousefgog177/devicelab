/**
 * The platform values a lite session presents, derived from a resolved profile, and the per-field plan the applied
 * report is built from (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md). Pure: no DOM.
 *
 * Values that full mode also derives come from the same code in @devicelab/surface, the package both engines share
 * (plans/02 "Package dependency graph": the engines import nothing from each other), so both engines present the same
 * values for one profile: the User-Agent string and client hints (`generateUserAgent`), `navigator.platform`, the
 * Device Memory rounding and clamp, CSS screen size from device pixels, and the pinned browser versions behind
 * channel aliases.
 */

import { requestedBrowserVersion } from '@devicelab/profiles';
import type { Reason, ReportStatus, ResolvedProfile, ResolvedProfileValue } from '@devicelab/schema';
import {
  chromiumDeviceMemory,
  cssPixels,
  type GeneratedUserAgent,
  generateUserAgent,
  navigatorPlatform,
  pinnedVersion,
  toUserAgentOverride,
} from '@devicelab/surface';
import { type CompatTarget, compatTargetFor } from './compat.js';
import { deriveApis, type LiteApis } from './device-plan.js';
import { intlDataFor, type LiteIntlData } from './intl-data.js';
import type { MediaEnvironment } from './media.js';

export type EngineFamily = 'chromium' | 'gecko' | 'webkit';

export interface UaBrandVersion {
  brand: string;
  version: string;
}

/** `navigator.userAgentData` values (Chromium family only). */
export interface UserAgentDataValues {
  brands: UaBrandVersion[];
  mobile: boolean;
  platform: string;
  /** High-entropy hints that have a value; a hint without one is absent from `getHighEntropyValues()`. */
  highEntropy: {
    architecture?: string;
    bitness?: string;
    model?: string;
    platformVersion?: string;
    uaFullVersion?: string;
    fullVersionList?: UaBrandVersion[];
    wow64?: boolean;
    formFactors?: string[];
  };
}

export interface WebGLValues {
  /** getParameter values by GL constant name (`MAX_TEXTURE_SIZE`). */
  params: Record<string, unknown>;
  extensions: string[];
  /** `VERTEX_SHADER.HIGH_FLOAT` -> [rangeMin, rangeMax, precision]. */
  precision: Record<string, [number, number, number]>;
  contextAttributes: Record<string, unknown>;
  version?: string;
  shadingLanguageVersion?: string;
  /** WebGL 2: internal format name -> sample counts (`getInternalformatParameter(RENDERBUFFER, f, SAMPLES)`). */
  renderbufferSampleCounts?: Record<string, number[]>;
}

export interface WebGLIdentity {
  vendor?: string;
  renderer?: string;
  unmaskedVendor?: string;
  unmaskedRenderer?: string;
}

export interface LitePlanEntry {
  /** Report field, named as in full mode's plan (`display.screen`, `gpu.webgl.params.MAX_TEXTURE_SIZE`). */
  field: string;
  requested: unknown;
  applied?: unknown;
  /** What lite can deliver before verification (`exact` entries still need probe evidence). */
  expected: ReportStatus;
  /** `lite:<what>`: the surface the value is delivered on. */
  mechanismDetail: string;
  /** Profile path the basis is read from (provenance); default: the field. */
  profilePath?: string;
  reason?: Reason;
  deviation?: string;
  note?: string;
  /** True when the read-back probe checks this field; it compares `probeExpect ?? applied ?? requested`. */
  probe?: boolean;
  /** What the probe should observe when it differs from `applied ?? requested`. */
  probeExpect?: unknown;
}

export interface LitePlatform {
  profileId: string;
  family: EngineFamily;
  browser: { name: string; version: string; requestedVersion: string; chromiumMajor?: number };
  os: { name: string; version: string; arch: string; mobile: boolean };
  navigator: {
    /** Undefined when nothing can produce one (a non-Chromium profile without `browser.userAgent`). */
    userAgent?: string;
    appVersion?: string;
    platform: string;
    vendor: string;
    language: string;
    languages: string[];
    hardwareConcurrency?: number;
    /** Chromium only (Firefox and Safari do not expose `navigator.deviceMemory`). */
    deviceMemory?: number;
    maxTouchPoints: number;
    userAgentData?: UserAgentDataValues;
  };
  /** `Accept-Language` as the browser sends it for `navigator.languages`. */
  acceptLanguage: string;
  screen: {
    width: number;
    height: number;
    availWidth: number;
    availHeight: number;
    availLeft: number;
    availTop: number;
    colorDepth: number;
    pixelDepth: number;
    orientation: { type: string; angle: number };
  };
  window: {
    innerWidth: number;
    innerHeight: number;
    outerWidth: number;
    outerHeight: number;
    screenX: number;
    screenY: number;
    devicePixelRatio: number;
  };
  media: MediaEnvironment;
  /** `data`: measured Intl answers for the browser release (intl-data.ts), when research has them. */
  intl: { locale: string; timeZone: string; data?: LiteIntlData };
  webgl?: {
    backend: string;
    identity: WebGLIdentity;
    webgl1?: WebGLValues;
    webgl2?: WebGLValues;
  };
  /**
   * What lite's device, permission, network and privacy APIs answer with (device-plan.ts, devices.ts): permissions,
   * geolocation, sensors, battery, gamepads, media devices, the keyboard layout map, `navigator.connection` and
   * `onLine`, Do Not Track and Global Privacy Control.
   */
  apis: LiteApis;
  /** Origins treated as secure contexts in addition to the spec's potentially trustworthy URLs. */
  treatAsSecure: string[];
  /** The compatibility-data browser and version feature gating uses (absent: no data for the browser). */
  compat?: CompatTarget;
  plan: LitePlanEntry[];
  warnings: string[];
}

// ---------------------------------------------------------------------------------------------------------------

const CHROMIUM_UA_BROWSERS = ['chrome', 'chromium', 'edge', 'brave'] as const;
type ChromiumUaBrowser = (typeof CHROMIUM_UA_BROWSERS)[number];
const MOBILE_OS = new Set(['android', 'ios', 'ipados']);
const CHANNELS = new Set(['stable', 'beta', 'dev', 'canary', 'esr', 'nightly', 'tp']);

function familyOf(v: ResolvedProfileValue): EngineFamily {
  if (v.browser.family) return v.browser.family;
  if (v.browser.name === 'firefox') return 'gecko';
  if (v.browser.name === 'safari') return 'webkit';
  return 'chromium';
}

/**
 * The exact version behind a channel alias, from research/pins.json (the same pins full mode resolves). The profiles
 * resolver already replaces the aliases the pins cover, so an alias here is one it left (Firefox beta and ESR, whose
 * pinned versions a profile cannot hold) or a profile resolved without it.
 */
function resolveVersion(name: string, version: string, warnings: string[]): string {
  if (!CHANNELS.has(version)) return version;
  const pinned = pinnedVersion(name, version);
  if (pinned) return pinned;
  warnings.push(`no pinned ${name} ${version} version; browser.version stays "${version}"`);
  return version;
}

function why(code: Reason['code'], detail?: string): Reason {
  return detail ? { code, detail } : { code };
}

/** Chromium's `ExpandLanguageList` + `GenerateAcceptLanguageHeader`: base languages added, q-values stepped by 0.1. */
export function acceptLanguageHeader(languages: readonly string[]): string {
  const expanded: string[] = [];
  const seen = new Set<string>();
  const push = (l: string) => {
    if (!seen.has(l.toLowerCase())) {
      seen.add(l.toLowerCase());
      expanded.push(l);
    }
  };
  for (let i = 0; i < languages.length; i++) {
    const lang = languages[i] as string;
    push(lang);
    const base = lang.split('-')[0] as string;
    const nextBase = languages[i + 1]?.split('-')[0];
    if (base !== lang && nextBase?.toLowerCase() !== base.toLowerCase()) push(base);
  }
  let q = 10;
  return expanded
    .map((l, i) => {
      if (i === 0) return l;
      q = Math.max(1, q - 1);
      return `${l};q=${(q / 10).toFixed(1)}`;
    })
    .join(',');
}

interface UaResult {
  string?: string;
  data?: UserAgentDataValues;
  source: 'profile' | 'generated' | 'none';
  /** Values without a research value (generated UA), or why there is no UA. */
  missing: string[];
  modelled: string[];
}

function deriveUserAgent(
  v: ResolvedProfileValue,
  family: EngineFamily,
  version: string,
  platformName: string,
  warnings: string[],
): UaResult {
  const given = v.browser.userAgent;
  if (given?.string) {
    const ch = given.clientHints;
    const data: UserAgentDataValues | undefined =
      family === 'chromium' && ch
        ? {
            brands: ch.brands ?? [],
            mobile: ch.mobile ?? false,
            platform: ch.platform ?? '',
            highEntropy: {
              ...(ch.architecture !== undefined ? { architecture: ch.architecture } : {}),
              ...(ch.bitness !== undefined ? { bitness: ch.bitness } : {}),
              ...(ch.model !== undefined ? { model: ch.model } : {}),
              ...(ch.platformVersion !== undefined ? { platformVersion: ch.platformVersion } : {}),
              ...(ch.fullVersionList !== undefined ? { fullVersionList: ch.fullVersionList } : {}),
              ...(ch.wow64 !== undefined ? { wow64: ch.wow64 } : {}),
              ...(ch.formFactors !== undefined ? { formFactors: ch.formFactors } : {}),
            },
          }
        : undefined;
    return { string: given.string, ...(data ? { data } : {}), source: 'profile', missing: [], modelled: [] };
  }
  if (family !== 'chromium' || !(CHROMIUM_UA_BROWSERS as readonly string[]).includes(v.browser.name)) {
    return {
      source: 'none',
      missing: [`no user-agent generator for ${v.browser.name}; the profile must carry browser.userAgent`],
      modelled: [],
    };
  }
  let gen: GeneratedUserAgent;
  try {
    gen = generateUserAgent({
      browser: { name: v.browser.name as ChromiumUaBrowser, version },
      os: {
        name: v.os.name,
        version: v.os.version,
        ...(v.os.build !== undefined ? { build: v.os.build } : {}),
        ...(v.os.uaPlatformVersion !== undefined
          ? { platformVersion: v.os.uaPlatformVersion, platformVersionSource: 'profile os.uaPlatformVersion' }
          : {}),
      },
      arch: v.os.arch ?? 'x64',
    });
  } catch (e) {
    warnings.push(`user-agent generation failed: ${(e as Error).message}`);
    return { source: 'none', missing: [(e as Error).message], modelled: [] };
  }
  // The same metadata full mode sends with Emulation.setUserAgentOverride, placeholders included, so both engines
  // present identical values (a value research does not give is a stated placeholder, listed in the report).
  const override = toUserAgentOverride(gen);
  if (!override) {
    return { source: 'none', missing: gen.missing.map((m) => `${m.path}: ${m.status}`), modelled: gen.modelled };
  }
  const md = override.userAgentMetadata;
  const highEntropy: UserAgentDataValues['highEntropy'] = {
    architecture: md.architecture,
    model: md.model,
    platformVersion: md.platformVersion,
    ...(md.bitness !== undefined ? { bitness: md.bitness } : {}),
    ...(md.fullVersion !== undefined ? { uaFullVersion: md.fullVersion } : {}),
    ...(md.fullVersionList !== undefined ? { fullVersionList: md.fullVersionList.map((b) => ({ ...b })) } : {}),
    ...(md.wow64 !== undefined ? { wow64: md.wow64 } : {}),
    ...(md.formFactors !== undefined ? { formFactors: [...md.formFactors] } : {}),
  };
  const data: UserAgentDataValues = {
    brands: (md.brands ?? []).map((b) => ({ ...b })),
    mobile: md.mobile,
    platform: md.platform || platformName,
    highEntropy,
  };
  return {
    string: override.userAgent,
    data,
    source: 'generated',
    missing: override.placeholders.map(
      (ph) =>
        `${ph.path} (${ph.sent === 'omitted' ? 'omitted' : `placeholder ${JSON.stringify(ph.sent)}`}): ${ph.reason}`,
    ),
    modelled: gen.modelled,
  };
}

function navigatorPlatformFor(v: ResolvedProfileValue): string {
  if (v.os.name === 'ios') return 'iPhone';
  if (v.os.name === 'ipados') return 'MacIntel';
  return navigatorPlatform({ name: v.os.name, arch: v.os.arch });
}

function appVersionFor(ua: string | undefined, family: EngineFamily, os: string): string | undefined {
  if (family === 'gecko') {
    const token = os === 'windows' ? 'Windows' : os === 'macos' ? 'Macintosh' : os === 'android' ? 'Android' : 'X11';
    return `5.0 (${token})`;
  }
  return ua?.replace(/^Mozilla\//, '');
}

/** Screen orientation angle: 0 for the natural orientation (landscape on desktops, portrait on phones). */
function orientationAngle(type: string, naturalPortrait: boolean): number {
  const order = naturalPortrait
    ? ['portrait-primary', 'landscape-primary', 'portrait-secondary', 'landscape-secondary']
    : ['landscape-primary', 'portrait-primary', 'landscape-secondary', 'portrait-secondary'];
  return Math.max(0, order.indexOf(type)) * 90;
}

function asRecord(x: unknown): Record<string, unknown> | undefined {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined;
}

const WEBGL_META_KEYS = new Set([
  'extensions',
  'precision',
  'contextAttributes',
  'version',
  'renderbufferSampleCounts',
]);

function webglValues(raw: unknown): WebGLValues | undefined {
  const r = asRecord(raw);
  if (!r) return undefined;
  const params: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(r)) if (!WEBGL_META_KEYS.has(k)) params[k] = val;
  const version = asRecord(r.version);
  const out: WebGLValues = {
    params,
    extensions: Array.isArray(r.extensions) ? (r.extensions as string[]).slice() : [],
    precision: (asRecord(r.precision) ?? {}) as WebGLValues['precision'],
    contextAttributes: asRecord(r.contextAttributes) ?? {},
  };
  if (typeof version?.version === 'string') out.version = version.version;
  if (typeof version?.shadingLanguageVersion === 'string') out.shadingLanguageVersion = version.shadingLanguageVersion;
  const rsc = asRecord(r.renderbufferSampleCounts);
  if (rsc) out.renderbufferSampleCounts = rsc as Record<string, number[]>;
  return out;
}

const IDENTITY_FAMILY_KEY: Record<EngineFamily, string> = { chromium: 'chromium', gecko: 'firefox', webkit: 'safari' };

// ---------------------------------------------------------------------------------------------------------------

export interface DeriveOptions {
  /**
   * Host time zone (default: this process's). Lite computes Date local time in the profile zone whatever the host's;
   * the `timezone` entry notes when they differ.
   */
  hostTimeZone?: string;
}

/** The values a lite session presents for a resolved profile, and the per-field plan. */
export function derivePlatform(resolved: ResolvedProfile, options: DeriveOptions = {}): LitePlatform {
  const v = resolved.value;
  const warnings: string[] = [];
  const plan: LitePlanEntry[] = [];
  const entry = (e: LitePlanEntry) => plan.push(e);
  const family = familyOf(v);
  const mobile = MOBILE_OS.has(v.os.name);
  const version = resolveVersion(v.browser.name, v.browser.version, warnings);
  // Brave's own version (1.x) is not a Chromium milestone: its part names the Chromium major under engine.chromium.
  const engineChromium = (v.browser as { engine?: { chromium?: string } }).engine?.chromium;
  const chromiumMajorText =
    family !== 'chromium'
      ? undefined
      : v.browser.name === 'brave'
        ? engineChromium?.split('.')[0]
        : version.split('.')[0];
  const chromiumMajor = chromiumMajorText && /^\d+$/.test(chromiumMajorText) ? Number(chromiumMajorText) : undefined;
  const platformName = navigatorPlatformFor(v);

  const compat = compatTargetFor(v.browser.name, version, chromiumMajor);
  if (!compat) warnings.push(`no compatibility data for ${v.browser.name} ${version}: the surface is not gated`);

  // --- navigator ------------------------------------------------------------------------------------------------
  const ua = deriveUserAgent(v, family, version, platformName, warnings);
  if (ua.string !== undefined) {
    const deviations: string[] = [];
    if (family === 'chromium' && ua.data) {
      deviations.push(
        'Sec-CH-UA* headers are sent as Chromium sends them (low-entropy on secure requests, high-entropy after Accept-CH); Critical-CH retries and Permissions-Policy delegation are not modelled',
      );
    }
    if (ua.missing.length)
      deviations.push(`client hints without research data, as full mode sends them: ${ua.missing.join('; ')}`);
    entry({
      field: 'browser.userAgent',
      requested: ua.source === 'profile' ? v.browser.userAgent : 'generated',
      applied: { string: ua.string, ...(ua.data ? { userAgentData: ua.data } : {}) },
      expected: 'approximate',
      mechanismDetail: 'lite:navigator.userAgent+navigator.userAgentData+User-Agent header',
      profilePath: 'browser',
      probeExpect: {
        string: ua.string,
        ...(ua.data
          ? { userAgentData: { brands: ua.data.brands, mobile: ua.data.mobile, platform: ua.data.platform } }
          : {}),
      },
      reason: why(
        'mechanism-limited',
        'navigator values, the User-Agent header and Sec-CH-UA* headers are set over the node transport, not by the browser network stack',
      ),
      ...(deviations.length ? { deviation: deviations.join('; ') } : {}),
      ...(ua.modelled.length ? { note: `modelled (not confirmed by research): ${ua.modelled.join(', ')}` } : {}),
      probe: true,
    });
  } else {
    entry({
      field: 'browser.userAgent',
      requested: 'generated',
      expected: 'unsupported',
      mechanismDetail: 'none',
      profilePath: 'browser',
      reason: why('no-mechanism', ua.missing.join('; ')),
    });
  }

  const languages = v.browser.settings?.languages?.length ? [...v.browser.settings.languages] : [v.locale];
  const acceptLanguage = acceptLanguageHeader(languages);
  entry({
    field: 'browser.settings.languages',
    requested: languages,
    applied: languages,
    expected: 'exact',
    mechanismDetail: 'lite:navigator.languages+Accept-Language header',
    note: `Accept-Language: ${acceptLanguage} (Chromium's base-language expansion and q-values)`,
    probe: true,
  });

  const hc = v.cpu?.hardwareConcurrency;
  if (hc !== undefined) {
    entry({
      field: 'cpu.hardwareConcurrency',
      requested: hc,
      expected: 'exact',
      mechanismDetail: 'lite:navigator.hardwareConcurrency',
      note: 'reported value only; lite does not limit the cores the page can use (cpu.enforceCores)',
      probe: true,
    });
  }

  let deviceMemory: number | undefined;
  const dm = v.memory?.deviceMemoryGB;
  if (dm !== undefined) {
    if (family === 'chromium') {
      deviceMemory = chromiumDeviceMemory(dm, v.os.name);
      entry({
        field: 'memory.deviceMemoryGB',
        requested: dm,
        applied: deviceMemory,
        expected: 'exact',
        mechanismDetail: 'lite:navigator.deviceMemory',
        note:
          deviceMemory === dm
            ? 'exposed in secure contexts only, as in Chromium'
            : `Chromium rounds and clamps navigator.deviceMemory to ${deviceMemory} (D-009); secure contexts only`,
        probe: true,
      });
    } else {
      entry({
        field: 'memory.deviceMemoryGB',
        requested: dm,
        expected: 'unsupported',
        mechanismDetail: 'none',
        reason: why('no-mechanism', `${v.browser.name} does not expose navigator.deviceMemory`),
      });
    }
  }

  const touch = v.input?.touch;
  const maxTouchPoints = touch === undefined || touch === false ? 0 : touch;
  if (touch !== undefined) {
    entry({
      field: 'input.touch',
      requested: touch,
      applied: maxTouchPoints,
      expected: 'exact',
      mechanismDetail: 'lite:navigator.maxTouchPoints',
      note:
        maxTouchPoints === 0
          ? 'ontouch* handlers are removed, as in a desktop browser without a touch screen'
          : 'touch input events are not generated (L4)',
      probe: true,
    });
  }

  // --- screen and window ------------------------------------------------------------------------------------------
  const d = v.display ?? {};
  const screens = Array.isArray(d.screens) ? d.screens : undefined;
  const primary = screens?.find((s) => s.isPrimary === true) ?? screens?.[0];
  const scale = d.scaleFactor ?? primary?.scaleFactor ?? 1;
  let sw: number;
  let sh: number;
  if (d.css) {
    sw = d.css.width;
    sh = d.css.height;
  } else if (primary) {
    sw = primary.width;
    sh = primary.height;
  } else if (d.width !== undefined && d.height !== undefined) {
    sw = cssPixels(d.width, scale);
    sh = cssPixels(d.height, scale);
  } else {
    sw = 1920;
    sh = 1080;
    warnings.push('the profile has no display size; screen is 1920x1080');
  }
  const avail = d.avail ?? primary?.avail ?? { left: 0, top: 0, width: sw, height: sh };
  const colorDepth = d.colorDepth ?? primary?.colorDepth ?? 24;
  const pixelDepth = d.pixelDepth ?? colorDepth;
  const orientationType =
    d.orientation ?? primary?.orientation ?? (sw >= sh ? 'landscape-primary' : 'portrait-primary');
  const orientation = { type: orientationType, angle: orientationAngle(orientationType, mobile) };
  const zoom = v.browser.settings?.zoom ?? 1;
  const dprAtZoom1 = d.devicePixelRatio ?? scale;
  const devicePixelRatio = dprAtZoom1 * zoom;
  const outerWidth = avail.width;
  const outerHeight = avail.height;
  const vp = d.viewport ?? { width: outerWidth, height: outerHeight };
  const innerWidth = Math.floor(vp.width / zoom);
  const innerHeight = Math.floor(vp.height / zoom);

  if (v.display) {
    entry({
      field: 'display.screen',
      requested: { width: sw, height: sh },
      expected: 'exact',
      mechanismDetail: 'lite:screen.width/height',
      profilePath: 'display',
      probe: true,
    });
    entry({
      field: 'display.availableArea',
      requested: { availWidth: avail.width, availHeight: avail.height, availLeft: avail.left, availTop: avail.top },
      expected: 'exact',
      mechanismDetail: 'lite:screen.avail*',
      profilePath: d.avail ? 'display.avail' : 'display',
      probe: true,
    });
    entry({
      field: 'display.colorDepth',
      requested: colorDepth,
      applied: { colorDepth, pixelDepth },
      expected: 'exact',
      mechanismDetail: 'lite:screen.colorDepth/pixelDepth+matchMedia(color)',
      profilePath: 'display.colorDepth',
      probe: true,
    });
    entry({
      field: 'display.orientation',
      requested: orientationType,
      applied: orientation.type,
      expected: 'exact',
      mechanismDetail: 'lite:screen.orientation+matchMedia(orientation)',
      note: `angle ${orientation.angle} (0 is the device's natural orientation)`,
      probe: true,
    });
    entry({
      field: 'display.scaleFactor',
      requested: scale,
      applied: devicePixelRatio,
      expected: 'reported',
      mechanismDetail: 'lite:window.devicePixelRatio+matchMedia(resolution)',
      note: 'nothing is rendered at this scale in L1 (no layout or raster)',
      probe: true,
    });
    entry({
      field: 'display.viewport',
      requested: d.viewport,
      applied: { innerWidth, innerHeight, outerWidth, outerHeight },
      ...(d.viewport
        ? { expected: 'reported' as const, note: 'window metrics and matchMedia only; no layout in L1' }
        : {
            expected: 'approximate' as const,
            reason: why(
              'unknown-input',
              'the profile gives no viewport: the window fills the available screen area and no browser UI height is modelled',
            ),
          }),
      mechanismDetail: 'lite:window.innerWidth/innerHeight/outerWidth/outerHeight+matchMedia(width/height)',
      profilePath: d.viewport ? 'display.viewport' : 'display',
      probe: true,
    });
    if (d.gamut !== undefined) {
      entry({
        field: 'display.gamut',
        requested: d.gamut,
        expected: 'reported',
        mechanismDetail: 'lite:matchMedia(color-gamut)',
        note: 'no colour management in L1',
        probe: true,
      });
    }
    if (d.hdr !== undefined) {
      entry({
        field: 'display.hdr',
        requested: d.hdr,
        expected: 'reported',
        mechanismDetail: 'lite:matchMedia(dynamic-range)',
        probe: true,
      });
    }
    if (d.refreshRate !== undefined) {
      entry({
        field: 'display.refreshRate',
        requested: d.refreshRate,
        applied: 60,
        ...(d.refreshRate === 60
          ? { expected: 'reported' as const }
          : {
              expected: 'approximate' as const,
              reason: why('mechanism-limited', 'jsdom runs requestAnimationFrame at 60 Hz'),
              deviation: `requestAnimationFrame runs at 60 Hz, not ${d.refreshRate} Hz`,
            }),
        mechanismDetail: 'lite:requestAnimationFrame (jsdom pretendToBeVisual, 60 Hz)',
      });
    }
    const screenCount = typeof d.screens === 'number' ? d.screens : (screens?.length ?? 1);
    if (screenCount > 1) {
      entry({
        field: 'display.screens',
        requested: d.screens,
        expected: 'unsupported',
        mechanismDetail: 'none',
        reason: why('no-mechanism', 'screen.isExtended and the Window Management API are not implemented in L1'),
      });
    }
  }
  if (zoom !== 1 || v.browser.settings?.zoom !== undefined) {
    entry({
      field: 'browser.settings.zoom',
      requested: zoom,
      applied: { devicePixelRatio, innerWidth, innerHeight },
      expected: 'reported',
      mechanismDetail: 'lite:window.devicePixelRatio+innerWidth/innerHeight',
      note: 'zoom scales devicePixelRatio and divides the viewport, as Chromium does; no layout in L1',
    });
  }

  // --- media features -------------------------------------------------------------------------------------------
  const t = v.theme ?? {};
  const input = v.input ?? {};
  const media: MediaEnvironment = {
    family,
    viewport: { width: innerWidth, height: innerHeight },
    screen: { width: sw, height: sh },
    devicePixelRatio,
    colorDepth,
    gamut: d.gamut ?? 'srgb',
    hdr: d.hdr ?? false,
    fontSize: v.browser.settings?.defaultFontSize ?? 16,
    colorScheme: t.colorScheme ?? 'light',
    reducedMotion: t.reducedMotion ?? false,
    reducedTransparency: t.reducedTransparency ?? false,
    contrast: t.contrast ?? 'no-preference',
    forcedColors: t.forcedColors ?? 'none',
    invertedColors: t.invertedColors ?? false,
    pointer: input.pointer ?? (mobile ? 'coarse' : 'fine'),
    hover: input.hover ?? !mobile,
    touchPoints: maxTouchPoints,
  };
  const mediaNote = 'matchMedia() answers from the profile; style sheet @media rules are not evaluated in L1 (L2)';
  const mediaEntry = (field: string, requested: unknown, feature: string) => {
    if (requested === undefined) return;
    entry({
      field,
      requested,
      expected: 'reported',
      mechanismDetail: `lite:matchMedia(${feature})`,
      note: mediaNote,
      probe: true,
    });
  };
  mediaEntry('theme.colorScheme', t.colorScheme, 'prefers-color-scheme');
  mediaEntry('theme.contrast', t.contrast, 'prefers-contrast');
  mediaEntry('theme.reducedMotion', t.reducedMotion, 'prefers-reduced-motion');
  if (t.reducedTransparency !== undefined) {
    if (family === 'chromium')
      mediaEntry('theme.reducedTransparency', t.reducedTransparency, 'prefers-reduced-transparency');
    else {
      entry({
        field: 'theme.reducedTransparency',
        requested: t.reducedTransparency,
        expected: 'unsupported',
        mechanismDetail: 'none',
        reason: why('no-mechanism', `${v.browser.name} does not expose prefers-reduced-transparency`),
      });
    }
  }
  mediaEntry('theme.forcedColors', t.forcedColors, 'forced-colors');
  if (t.invertedColors !== undefined) {
    if (family !== 'chromium') mediaEntry('theme.invertedColors', t.invertedColors, 'inverted-colors');
    else if (t.invertedColors === false) {
      entry({
        field: 'theme.invertedColors',
        requested: false,
        expected: 'reported',
        mechanismDetail: 'lite:matchMedia(inverted-colors) unknown feature',
        note: 'Chromium does not expose inverted-colors; queries on it never match, as in Chromium',
      });
    } else {
      entry({
        field: 'theme.invertedColors',
        requested: true,
        expected: 'unsupported',
        mechanismDetail: 'none',
        reason: why('no-mechanism', 'Chromium does not expose the inverted-colors media feature'),
      });
    }
  }
  mediaEntry('input.pointer', input.pointer, 'pointer');
  mediaEntry('input.hover', input.hover, 'hover');

  // --- Intl and time zone -------------------------------------------------------------------------------------------
  const hostTimeZone = options.hostTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const intlData = intlDataFor(v.browser.name, chromiumMajor);
  const nodeIcu = `Node's ICU ${process.versions.icu ?? '?'}, CLDR ${process.versions.cldr ?? '?'}, tz ${process.versions.tz ?? '?'}`;
  entry({
    field: 'locale',
    requested: v.locale,
    expected: 'exact',
    mechanismDetail: intlData
      ? 'lite:Intl default locale+toLocale*String+Intl.supportedValuesOf+supportedLocalesOf (measured data)'
      : 'lite:Intl default locale+toLocale*String',
    note: intlData
      ? `Intl.supportedValuesOf and supportedLocalesOf answer from data measured in ${intlData.measuredIn} (${intlData.source}, ${intlData.date})${intlData.measured ? '' : ` for ${v.browser.name} at Chromium ${chromiumMajor}, whose ICU data is identical for those answers`}${intlData.hostAnswers.length > 0 ? `; ${intlData.hostAnswers.join(', ')} keep Node's answer (no identical data)` : ''}. Formatting and resolvedOptions().locale use ${nodeIcu}; the browser ships ICU ${intlData.versions.icu}, CLDR ${intlData.versions.cldr}, tz ${intlData.versions.tzdata}, with fewer locales`
      : `the host ICU (Node's full-icu) formats and answers supportedValuesOf and supportedLocalesOf: ${nodeIcu}, not the browser's. Research has measured Intl data only for Chromium-family browsers at the measured milestone (research/intl/)`,
    probe: true,
  });
  entry({
    field: 'timezone',
    requested: v.timezone,
    expected: 'exact',
    note:
      hostTimeZone === v.timezone
        ? 'the host time zone equals the profile time zone'
        : `Date local time is computed from Intl for ${v.timezone} (the host zone is ${hostTimeZone}); the read-back checks Date offsets against Intl`,
    mechanismDetail:
      'lite:Intl.DateTimeFormat default timeZone+Date.prototype.toLocale*String+Date local time (getTimezoneOffset, local getters and setters, toString, Date(y, m, d), Date.parse)',
    probe: true,
  });

  // --- OS (reflected through the UA and navigator.platform) --------------------------------------------------------------
  entry({
    field: 'os.name',
    requested: v.os.name,
    applied: { platform: platformName },
    expected: 'reported',
    mechanismDetail: 'lite:navigator.platform+userAgent',
    note: 'the OS is presented through navigator values only; scripts run on the host OS',
  });

  // --- WebGL --------------------------------------------------------------------------------------------------------
  let webgl: LitePlatform['webgl'];
  const gpu = asRecord(v.gpu);
  if (gpu) {
    const backend = typeof gpu.backend === 'string' ? gpu.backend : undefined;
    const pick = (section: unknown) => {
      const s = asRecord(section);
      if (!s) return { key: undefined, value: undefined };
      const key = backend && s[backend] !== undefined ? backend : Object.keys(s)[0];
      return { key, value: key ? s[key] : undefined };
    };
    const w1 = pick(gpu.webgl);
    const w2 = pick(gpu.webgl2);
    const idFamily = asRecord(asRecord(asRecord(gpu.identity)?.webgl)?.[IDENTITY_FAMILY_KEY[family]]);
    const idKey =
      backend && idFamily?.[backend] !== undefined ? backend : idFamily ? Object.keys(idFamily)[0] : undefined;
    const identity = (idKey ? asRecord(idFamily?.[idKey]) : undefined) as WebGLIdentity | undefined;
    const webgl1 = webglValues(w1.value);
    const webgl2 = webglValues(w2.value);
    const chosen = w1.key ?? w2.key ?? backend ?? 'default';
    if (backend && chosen !== backend) warnings.push(`the GPU part has no ${backend} WebGL values; using ${chosen}`);
    if (webgl1 || webgl2) {
      webgl = {
        backend: chosen,
        identity: identity ?? {},
        ...(webgl1 ? { webgl1 } : {}),
        ...(webgl2 ? { webgl2 } : {}),
      };
      planWebGL(entry, webgl, idKey ? `gpu.identity.webgl.${IDENTITY_FAMILY_KEY[family]}.${idKey}` : undefined);
    }
    entry({
      field: 'area.webgl.rendering',
      requested: undefined,
      expected: 'unsupported',
      mechanismDetail: 'none',
      reason: why(
        'no-mechanism',
        'L1 reports WebGL values only; drawing, shaders and readback are not implemented (L3)',
      ),
    });
    if (gpu.webgpu !== undefined) {
      entry({
        field: 'gpu.webgpu',
        requested: 'profile WebGPU adapter',
        expected: 'unsupported',
        mechanismDetail: 'none',
        reason: why('no-mechanism', 'navigator.gpu is not implemented in L1 (L3: Dawn on SwiftShader)'),
      });
    }
  }

  // --- device APIs, permissions, network conditions, privacy settings --------------------------------------------------
  const apis = deriveApis({ resolved, family, browser: v.browser.name, ...(compat ? { compat } : {}), entry });

  // --- areas lite L1 does not implement -----------------------------------------------------------------------------
  for (const [field, detail] of AREAS) {
    entry({
      field,
      requested: undefined,
      expected: 'unsupported',
      mechanismDetail: 'none',
      reason: why('no-mechanism', detail),
    });
  }
  planUnsupportedSections(entry, v);

  return {
    profileId: v.id,
    family,
    browser: {
      name: v.browser.name,
      version,
      requestedVersion: requestedBrowserVersion(resolved),
      ...(chromiumMajor !== undefined ? { chromiumMajor } : {}),
    },
    os: { name: v.os.name, version: v.os.version, arch: v.os.arch ?? 'x64', mobile },
    navigator: {
      ...(ua.string !== undefined ? { userAgent: ua.string } : {}),
      ...(appVersionFor(ua.string, family, v.os.name) !== undefined
        ? { appVersion: appVersionFor(ua.string, family, v.os.name) as string }
        : {}),
      platform: platformName,
      vendor: family === 'chromium' ? 'Google Inc.' : family === 'webkit' ? 'Apple Computer, Inc.' : '',
      language: languages[0] as string,
      languages,
      ...(hc !== undefined ? { hardwareConcurrency: hc } : {}),
      ...(deviceMemory !== undefined ? { deviceMemory } : {}),
      maxTouchPoints,
      ...(ua.data ? { userAgentData: ua.data } : {}),
    },
    acceptLanguage,
    screen: {
      width: sw,
      height: sh,
      availWidth: avail.width,
      availHeight: avail.height,
      availLeft: avail.left,
      availTop: avail.top,
      colorDepth,
      pixelDepth,
      orientation,
    },
    window: {
      innerWidth,
      innerHeight,
      outerWidth,
      outerHeight,
      screenX: avail.left,
      screenY: avail.top,
      devicePixelRatio,
    },
    media,
    intl: { locale: v.locale, timeZone: v.timezone, ...(intlData ? { data: intlData } : {}) },
    ...(webgl ? { webgl } : {}),
    apis,
    treatAsSecure: [...(v.network?.trust?.treatAsSecure ?? [])],
    ...(compat ? { compat } : {}),
    plan,
    warnings,
  };
}

function planWebGL(
  entry: (e: LitePlanEntry) => void,
  webgl: NonNullable<LitePlatform['webgl']>,
  identityPath?: string,
) {
  const id = webgl.identity;
  const idFields: [keyof WebGLIdentity, string][] = [
    ['unmaskedVendor', 'UNMASKED_VENDOR_WEBGL'],
    ['unmaskedRenderer', 'UNMASKED_RENDERER_WEBGL'],
    ['vendor', 'VENDOR'],
    ['renderer', 'RENDERER'],
  ];
  for (const [k, pname] of idFields) {
    const value = id[k];
    entry(
      value === undefined
        ? {
            field: `gpu.webgl.${k}`,
            requested: undefined,
            expected: 'unsupported',
            mechanismDetail: 'none',
            reason: why('no-mechanism', 'the GPU part has no identity string for this browser family and backend'),
          }
        : {
            field: `gpu.webgl.${k}`,
            requested: value,
            expected: 'reported',
            mechanismDetail: `lite:WebGLRenderingContext.getParameter(${pname})`,
            ...(identityPath ? { profilePath: `${identityPath}.${k}` } : {}),
            note: 'value only; no GPU executes in L1',
            probe: true,
          },
    );
  }
  for (const [ver, values] of [
    ['webgl', webgl.webgl1],
    ['webgl2', webgl.webgl2],
  ] as const) {
    if (!values) continue;
    const base = `gpu.${ver}.${webgl.backend}`;
    const iface = ver === 'webgl' ? 'WebGLRenderingContext' : 'WebGL2RenderingContext';
    for (const [name, value] of Object.entries(values.params)) {
      entry({
        field: `gpu.${ver}.params.${name}`,
        requested: value,
        expected: 'reported',
        mechanismDetail: `lite:${iface}.getParameter`,
        profilePath: `${base}.${name}`,
        probe: true,
      });
    }
    entry({
      field: `gpu.${ver}.extensions`,
      requested: values.extensions,
      expected: 'reported',
      mechanismDetail: `lite:${iface}.getSupportedExtensions`,
      profilePath: `${base}.extensions`,
      note: 'getExtension() returns objects with the extension constants; extension functions are not implemented',
      probe: true,
    });
    entry({
      field: `gpu.${ver}.precision`,
      requested: values.precision,
      expected: 'reported',
      mechanismDetail: `lite:${iface}.getShaderPrecisionFormat`,
      profilePath: `${base}.precision`,
      probe: true,
    });
    entry({
      field: `gpu.${ver}.contextAttributes`,
      requested: values.contextAttributes,
      expected: 'reported',
      mechanismDetail: `lite:${iface}.getContextAttributes`,
      profilePath: `${base}.contextAttributes`,
      probe: true,
    });
    if (values.version !== undefined) {
      entry({
        field: `gpu.${ver}.version`,
        requested: { version: values.version, shadingLanguageVersion: values.shadingLanguageVersion },
        expected: 'reported',
        mechanismDetail: `lite:${iface}.getParameter(VERSION, SHADING_LANGUAGE_VERSION)`,
        profilePath: `${base}.version`,
        probe: true,
      });
    }
    if (values.renderbufferSampleCounts) {
      entry({
        field: `gpu.${ver}.renderbufferSampleCounts`,
        requested: values.renderbufferSampleCounts,
        expected: 'reported',
        mechanismDetail: `lite:${iface}.getInternalformatParameter(RENDERBUFFER, *, SAMPLES)`,
        profilePath: `${base}.renderbufferSampleCounts`,
        probe: true,
      });
    }
  }
}

/** Engine areas with no L1 implementation (report keys `area.*`, plans/02). */
const AREAS: [string, string][] = [
  ['area.css', "jsdom's cascade and computed styles, not the browser's; @media follows the profile (L2: Stylo)"],
  ['area.layout', 'no layout: geometry APIs return zeros (L2)'],
  ['area.paint', 'no painting, compositing or screenshots (L3)'],
  ['area.canvas2d', 'canvas.getContext("2d") returns null (L3)'],
  [
    'area.workers',
    'Worker, SharedWorker and service workers are not implemented (jsdom has no workers); values are set in window and frame realms only (L4)',
  ],
  [
    'area.surface',
    "the Web IDL surface is jsdom's and V8's with lite's additions (moveBefore, ProcessingInstruction attributes, fetch, window.open and opener, and the device, permission, network and privacy APIs: dom.ts, fetch.ts, windows.ts, devices.ts), gated per browser version from compatibility data; other members the version has that jsdom lacks are not implemented (see surface.*; L1 follow-up: @devicelab/surface)",
  ],
  [
    'area.realm',
    "scripts run in a node:vm context of the host Node.js V8, not the profile browser's JavaScript engine (L6: pinned-v8)",
  ],
];

const UNSUPPORTED_DETAIL: Record<string, string> = {
  'browser.settings': 'browser preference with no L1 implementation',
  'input.pen': 'pen input (PointerEvent pointerType pen) is not generated in L1 (L4)',
  'browser.settings.popups':
    'no popup blocker: window.open() always opens a page (lite has no user activation, so blocking as browsers do without a user gesture cannot be modelled)',
  network: 'the node transport (undici) does not apply profile network settings (L4: lite-net transports)',
  performance: 'no CPU or GPU shaping in L1 (session.clock controls time, not speed)',
  regional: 'regional preferences are not applied to Intl in L1',
  fonts: 'no font matching or text shaping in L1 (L2)',
  automation: 'lite L1 serves no CDP or BiDi endpoint (lite-cdp)',
};

/** Settings with their own entries (platform.ts, device-plan.ts). */
const HANDLED_SETTINGS = new Set(['languages', 'zoom', 'doNotTrack', 'globalPrivacyControl']);

function planUnsupportedSections(entry: (e: LitePlanEntry) => void, v: ResolvedProfileValue): void {
  const add = (field: string, requested: unknown, area: string) => {
    if (requested === undefined) return;
    entry({
      field,
      requested,
      expected: 'unsupported',
      mechanismDetail: 'none',
      reason: why('no-mechanism', UNSUPPORTED_DETAIL[field] ?? UNSUPPORTED_DETAIL[area] ?? 'no L1 implementation'),
    });
  };
  for (const [k, val] of Object.entries(v.browser.settings ?? {})) {
    if (!HANDLED_SETTINGS.has(k)) add(`browser.settings.${k}`, val, 'browser.settings');
  }
  // Permissions, devices, network.shaping and input.keyboardLayout have their own entries (device-plan.ts).
  for (const [group, sub] of Object.entries(v.network ?? {})) {
    if (group === 'shaping') continue;
    const rec = asRecord(sub);
    if (!rec) add(`network.${group}`, sub, 'network');
    else for (const [k, val] of Object.entries(rec)) add(`network.${group}.${k}`, val, 'network');
  }
  for (const [k, val] of Object.entries(v.performance ?? {})) add(`performance.${k}`, val, 'performance');
  for (const [k, val] of Object.entries(v.regional ?? {})) add(`regional.${k}`, val, 'regional');
  for (const [k, val] of Object.entries(v.automation ?? {})) add(`automation.${k}`, val, 'automation');
  if (v.fonts !== undefined) add('fonts', v.fonts.ref ?? 'profile fonts', 'fonts');
  const cpuEnforce = v.cpu?.enforceCores;
  if (cpuEnforce !== undefined) add('cpu.enforceCores', cpuEnforce, 'performance');
  if (v.memory?.enforceGB !== undefined) add('memory.enforceGB', v.memory.enforceGB, 'performance');
  if (v.memory?.diskGB !== undefined) add('memory.diskGB', v.memory.diskGB, 'performance');
  const gpu = asRecord(v.gpu);
  if (gpu?.powerPreference !== undefined) add('gpu.powerPreference', gpu.powerPreference, 'performance');
  if (gpu?.decisions !== undefined) {
    entry({
      field: 'gpu.decisions',
      requested: 'profile GPU decisions',
      expected: 'unsupported',
      mechanismDetail: 'none',
      reason: why('no-mechanism', 'GPU feature status and driver workarounds have no L1 equivalent (no GPU process)'),
    });
  }
  if (gpu?.video !== undefined) {
    entry({
      field: 'gpu.video',
      requested: 'profile media capabilities',
      expected: 'unsupported',
      mechanismDetail: 'none',
      reason: why('no-mechanism', 'navigator.mediaCapabilities and codecs are not implemented in L1 (L4: lite-media)'),
    });
  }
  if (v.input?.pen !== undefined) add('input.pen', v.input.pen, 'input.pen');
  if (v.theme?.accentColor !== undefined) add('theme.accentColor', v.theme.accentColor, 'fonts');
}
