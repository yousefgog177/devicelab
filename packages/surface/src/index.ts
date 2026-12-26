/**
 * @devicelab/surface: the platform surface per browser version that both engines present (plans/02 "Packages",
 * "Package dependency graph": the engines share behaviour through @devicelab/instrumentation, @devicelab/perf,
 * @devicelab/graphics and @devicelab/surface, and import nothing from each other).
 *
 * Today it holds the values both engines derive from a profile, so one profile gives the same values in either
 * engine: the User-Agent string and User-Agent Client Hints (`generateUserAgent`, `toUserAgentOverride`),
 * `navigator.platform`, the Device Memory rounding and clamp, the CSS screen size from device pixels, the pinned
 * browser versions behind channel aliases, the dotted-version helpers and the error class they throw; the device API
 * values (battery, gamepads, sensor rounding), the network conditions `navigator.connection` reports, and the
 * keyboard layout tables with Chromium's `getLayoutMap()` rules. Web IDL
 * exposure sets, CSS tables and the other per-version surface data plans/02 lists come later.
 *
 * ```ts
 * import { generateUserAgent, navigatorPlatform, pinnedVersion } from '@devicelab/surface';
 * const version = pinnedVersion('edge', 'stable');                    // '159.0.4402.72'
 * const ua = generateUserAgent({ browser: { name: 'edge', version: version as string }, os: { name: 'windows', version: '11' }, arch: 'x64' });
 * navigatorPlatform({ name: 'windows' });                              // 'Win32'
 * ```
 */
export const packageName = '@devicelab/surface';

// Device APIs
export {
  type BatterySpec,
  type BatteryTime,
  type BatteryValues,
  batteryValues,
  type GamepadValues,
  gamepadValues,
  pageSensorReading,
  roundSensorValue,
  SENSOR_CLASSES,
  SENSOR_ROUNDING,
  STANDARD_AXES,
  STANDARD_BUTTONS,
  sensorReading,
} from './devices.js';
export { DeviceLabError, type DeviceLabErrorCode, SURFACE_ERROR_CODES } from './errors.js';
// Keyboard layouts
export {
  type ChromiumLayoutMap,
  chromiumLayoutMap,
  DEAD_KEY_COMBINING,
  findKeyboardLayout,
  isAsciiCapable,
  KEYBOARD_LAYOUTS,
  keyLevelValue,
  LAYOUT_MAP_SOURCES,
  layoutMapEntries,
  WRITING_SYSTEM_CODES,
} from './keyboard/layout-map.js';
export type { KeyboardLayoutData, KeyboardLayoutRecord, KeyLevels, KeyLevelValue } from './keyboard/types.js';
// Network conditions
export {
  effectiveTypeFor,
  type NetworkInformationValues,
  networkInformationValues,
  SHAPING_PRESETS,
  type ShapingLink,
  shapingLink,
} from './network.js';
export { type BrowserPins, PINNED_BROWSERS, type PinnedBrowserVersions, pinnedVersion } from './pins.js';
export { chromiumDeviceMemory, cssPixels, navigatorPlatform } from './platform.js';
export type { Arch, OsName, UaBrand, UaClientHints } from './types.js';
// User agent and client hints
export {
  BRAND_LIST_RECORDS,
  type BrandListRecord,
  type BrandVersionType,
  type CdpUserAgentMetadata,
  type GeneratedUserAgent,
  GREASED_VERSIONS,
  GREASEY_CHARS,
  generateBrandVersionList,
  generateUserAgent,
  greasedBrandVersion,
  PLATFORM_TOKEN,
  serializeBrandList,
  toUserAgentOverride,
  type UaBasis,
  type UaBrowserName,
  type UaGeneratorInput,
  type UaHeader,
  type UaHeaderName,
  type UaMissing,
  type UaOverridePlaceholder,
  type UaValue,
  type UaValueStatus,
  type UserAgentOverride,
  uaChromiumMajor,
} from './ua/index.js';
export { compareVersions, majorOf, newestVersion, parseVersion } from './version.js';
