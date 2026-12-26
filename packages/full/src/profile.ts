/**
 * Adapter from @devicelab/schema's `ResolvedProfile` (what @devicelab/profiles resolves) to the planner's `FullProfile`
 * view: the same sections, with `display` in CSS px and the GPU part inlined from `ResolvedProfile.partFiles`.
 */
import { isGpuPart, type ResolvedProfile, type ResolvedProfileValue } from '@devicelab/schema';
import { cssPixels } from '@devicelab/surface';
import { DeviceLabError } from './errors.js';
import type { BrowserName, Channel, DisplaySpec, FullProfile, GpuPart } from './types.js';

/** Shared with @devicelab/lite through @devicelab/surface (re-exported for existing importers). */
export { cssPixels } from '@devicelab/surface';

const BROWSERS: readonly BrowserName[] = ['chrome', 'chromium', 'edge', 'brave', 'firefox'];

/** True for a schema `ResolvedProfile` (as opposed to a `FullProfile`). */
export function isResolvedProfile(p: unknown): p is ResolvedProfile {
  return (
    typeof p === 'object' &&
    p !== null &&
    'value' in p &&
    'provenance' in p &&
    'sources' in p &&
    typeof (p as { value: unknown }).value === 'object'
  );
}

type GpuSectionValue = NonNullable<ResolvedProfileValue['gpu']>;
const GPU_SECTION_ONLY = new Set(['ref', 'backend', 'powerPreference', 'secondary', 'formFactor']);

/**
 * The GPU part with the resolved section's values as its data: part fields the profile overrides take the profile's
 * value, so graphics plans what the profile asks for while keeping the part's meta and provenance.
 */
export function effectiveGpuPart(gpu: GpuSectionValue, file: GpuPart): GpuPart {
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(gpu)) if (!GPU_SECTION_ONLY.has(k) && v !== undefined) data[k] = v;
  if (data.pci === undefined) data.pci = file.data.pci;
  return { ...file, data: data as GpuPart['data'] };
}

function displayView(d: NonNullable<ResolvedProfileValue['display']>, mobile: boolean): DisplaySpec {
  const out: DisplaySpec = {};
  const screens = Array.isArray(d.screens) ? d.screens : undefined;
  const primary = screens?.find((s) => s.isPrimary === true) ?? screens?.[0];
  const scale = d.scaleFactor ?? primary?.scaleFactor;
  if (d.ref !== undefined) out.ref = d.ref;
  if (d.css) {
    out.width = d.css.width;
    out.height = d.css.height;
  } else if (primary) {
    out.width = primary.width;
    out.height = primary.height;
  } else if (d.width !== undefined && d.height !== undefined && scale !== undefined) {
    out.width = cssPixels(d.width, scale);
    out.height = cssPixels(d.height, scale);
  }
  if (scale !== undefined) out.scaleFactor = scale;
  const avail = d.avail ?? primary?.avail;
  if (avail) {
    out.availWidth = avail.width;
    out.availHeight = avail.height;
    out.availLeft = avail.left;
    out.availTop = avail.top;
  }
  const colorDepth = d.colorDepth ?? primary?.colorDepth;
  if (colorDepth !== undefined) out.colorDepth = colorDepth;
  if (d.gamut !== undefined) out.gamut = d.gamut;
  if (d.screens !== undefined) out.screens = typeof d.screens === 'number' ? d.screens : d.screens.length;
  if (d.viewport) out.viewport = d.viewport;
  const orientation = d.orientation ?? primary?.orientation;
  if (orientation !== undefined) out.orientation = orientation;
  if (mobile) out.mobile = true;
  return out;
}

/** `T` with keys that may be undefined made optional and never undefined (exactOptionalPropertyTypes). */
type Defined<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

/** Copies the keys of `from` whose value is defined. */
function defined<T extends object>(from: T): Defined<T> {
  return Object.fromEntries(Object.entries(from).filter(([, v]) => v !== undefined)) as Defined<T>;
}

/**
 * The planner's view of a resolved profile. Throws `EB_ENGINE_UNAVAILABLE` for browsers @devicelab/full does not plan
 * (Safari, Samsung Internet, the devicelab Chromium build).
 */
export function fullProfileFromResolved(resolved: ResolvedProfile): FullProfile {
  const v = resolved.value;
  if (!(BROWSERS as readonly string[]).includes(v.browser.name)) {
    throw new DeviceLabError(
      'EB_ENGINE_UNAVAILABLE',
      `@devicelab/full plans ${BROWSERS.join(', ')}; ${v.browser.name} is not supported by this runtime`,
    );
  }
  const b = v.browser;
  const browser: FullProfile['browser'] = { name: b.name as BrowserName, version: b.version };
  if (b.channel !== undefined && b.channel !== 'tp') browser.channel = b.channel as Channel;
  if (b.settings) browser.settings = b.settings;
  // A profile-given UA is passed through; otherwise planLaunch generates one when the host differs (@devicelab/surface).
  if (b.userAgent?.string !== undefined) {
    const ch = b.userAgent.clientHints;
    browser.userAgent = { string: b.userAgent.string };
    if (ch?.platform !== undefined && ch.platformVersion !== undefined) {
      browser.userAgent.clientHints = defined({
        platform: ch.platform,
        platformVersion: ch.platformVersion,
        architecture: ch.architecture ?? '',
        model: ch.model ?? '',
        mobile: ch.mobile ?? false,
        brands: ch.brands,
        fullVersionList: ch.fullVersionList,
        bitness: ch.bitness,
        wow64: ch.wow64,
        formFactors: ch.formFactors,
      }) as NonNullable<FullProfile['browser']['userAgent']>['clientHints'] & object;
    }
  }

  const out: FullProfile = {
    id: v.id,
    browser,
    os: defined({
      name: v.os.name,
      version: v.os.version,
      build: v.os.build,
      arch: v.os.arch,
      uaPlatformVersion: v.os.uaPlatformVersion,
    }),
    locale: v.locale,
    timezone: v.timezone,
  };
  if (v.cpu) {
    out.cpu = defined({
      ref: v.cpu.ref,
      hardwareConcurrency: v.cpu.hardwareConcurrency,
      enforceCores: v.cpu.enforceCores,
    });
  }
  if (v.gpu) {
    const g = v.gpu;
    const gpu: NonNullable<FullProfile['gpu']> = defined({
      ref: g.ref,
      backend: g.backend,
      powerPreference: g.powerPreference,
      secondary: g.secondary,
    });
    const file = g.ref === undefined ? undefined : resolved.partFiles?.[g.ref];
    if (isGpuPart(file)) gpu.part = effectiveGpuPart(g, file);
    out.gpu = gpu;
  }
  if (v.display) out.display = displayView(v.display, v.os.name === 'android' || v.os.name === 'ios');
  if (v.memory) out.memory = defined({ ...v.memory });
  if (v.regional) out.regional = v.regional;
  if (v.input) out.input = v.input;
  if (v.fonts) out.fonts = defined({ ref: v.fonts.ref, addOns: v.fonts.addOns, extra: v.fonts.extra });
  if (v.theme) out.theme = v.theme;
  if (v.network) out.network = v.network;
  if (v.permissions) {
    const permissions: Record<string, string> = {};
    for (const [name, setting] of Object.entries(v.permissions)) if (setting !== undefined) permissions[name] = setting;
    out.permissions = permissions;
  }
  if (v.devices) {
    const { geolocation, ...rest } = v.devices;
    const devices = defined({ ...rest }) as NonNullable<FullProfile['devices']>;
    // A route (`{ route }`) is replayed by @devicelab/vdev at run time; the planner delegates it.
    if (geolocation && 'latitude' in geolocation) {
      devices.geolocation = defined({
        latitude: geolocation.latitude,
        longitude: geolocation.longitude,
        accuracy: geolocation.accuracy,
        altitude: geolocation.altitude,
        altitudeAccuracy: geolocation.altitudeAccuracy,
        heading: geolocation.heading,
        speed: geolocation.speed,
      });
    } else if (geolocation) devices.geolocation = { route: geolocation.route };
    // Gamepad parts are named by plain strings; the resolver loads each one into `partFiles`.
    const gamepadParts: Record<string, Record<string, unknown>> = {};
    for (const ref of v.devices.gamepads ?? []) {
      const data = resolved.partFiles?.[ref]?.data;
      if (data && typeof data === 'object') gamepadParts[ref] = data as Record<string, unknown>;
    }
    if (Object.keys(gamepadParts).length > 0) devices.gamepadParts = gamepadParts;
    out.devices = devices;
  }
  if (v.performance) out.performance = v.performance;
  return out;
}
