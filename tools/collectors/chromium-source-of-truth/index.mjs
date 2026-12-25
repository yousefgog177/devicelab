// chromium-source-of-truth collector (plans/01-research.md, R5).
// For each profile value the devicelab Chromium build must supply natively, lists
// the Chromium source locations where that value originates (system info, GPU
// info collection, display enumeration, font enumeration, battery, native theme,
// locale/time zone, user-agent metadata) and where Blink exposes it, at the
// pinned tag. Each location is verified by finding anchor patterns in the file;
// the record keeps the line number and the matched line as evidence. A location
// whose file or anchor is not found is kept with found: false so the gap is visible.
// Output: research/emulation/chromium-source-of-truth.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';
import { locate } from './anchors.mjs';

const COLLECTOR = 'chromium-source-of-truth';
const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const TAG = process.argv[2] || pins.browsers.chrome.sourceTag;
const REPO = 'chromium/chromium';

// role: "origin" = where the value is read from the OS/hardware; "transport" = where it
// is carried to the renderer; "exposure" = where the web-exposed API returns it.
const L = [
  // ---- system info: CPU and memory ----
  { id: 'sysinfo.processors.win', category: 'system-info', role: 'origin', fields: ['cpu.hardwareConcurrency'], file: 'base/system/sys_info_win.cc',
    anchors: [{ label: 'SysInfo::NumberOfProcessors', re: /SysInfo::NumberOfProcessors\(\)/ }, { label: 'AmountOfTotalPhysicalMemoryImpl', re: /AmountOfTotalPhysicalMemoryImpl/ }] },
  { id: 'sysinfo.processors.posix', category: 'system-info', role: 'origin', fields: ['cpu.hardwareConcurrency'], file: 'base/system/sys_info_posix.cc',
    anchors: [{ label: 'NumberOfProcessors impl', re: /NumberOfProcessors/ }] },
  { id: 'sysinfo.memory.linux', category: 'system-info', role: 'origin', fields: ['memory.deviceMemoryGB'], file: 'base/system/sys_info_linux.cc',
    anchors: [{ label: 'AmountOfPhysicalMemory', re: /AmountOfPhysicalMemory/ }] },
  { id: 'blink.hardwareConcurrency', category: 'system-info', role: 'exposure', fields: ['cpu.hardwareConcurrency'], file: 'third_party/blink/renderer/core/frame/navigator_concurrent_hardware.cc',
    anchors: [{ label: 'hardwareConcurrency()', re: /hardwareConcurrency\(/ }, { label: 'NumberOfProcessors call', re: /NumberOfProcessors/ }] },
  { id: 'blink.deviceMemory.approx', category: 'system-info', role: 'transport', fields: ['memory.deviceMemoryGB'], file: 'third_party/blink/common/device_memory/approximated_device_memory.cc',
    anchors: [{ label: 'Initialize', re: /ApproximatedDeviceMemory::Initialize/ }, { label: 'physical memory read', re: /AmountOfTotalPhysicalMemory/ }] },
  { id: 'blink.deviceMemory', category: 'system-info', role: 'exposure', fields: ['memory.deviceMemoryGB'], file: 'third_party/blink/renderer/core/frame/navigator_device_memory.cc',
    anchors: [{ label: 'deviceMemory()', re: /deviceMemory\(/ }] },
  { id: 'ua.metadata', category: 'system-info', role: 'origin', fields: ['browser.userAgent', 'os.version', 'os.arch'], file: 'components/embedder_support/user_agent_utils.cc',
    anchors: [{ label: 'GetUserAgentMetadata', re: /GetUserAgentMetadata\(/ }, { label: 'platform version', re: /GetPlatformVersion|platform_version/ }, { label: 'architecture', re: /GetCpuArchitecture|architecture/ }] },
  { id: 'ua.oscpu', category: 'system-info', role: 'origin', fields: ['browser.userAgent', 'os.arch'], file: 'components/embedder_support/user_agent_utils.cc',
    anchors: [{ label: 'BuildOSCpuInfo', re: /^std::string BuildOSCpuInfo\(/ }, { label: 'GetCpuArchitecture', re: /^std::string GetCpuArchitecture\(/ }, { label: 'GetCpuBitness', re: /^std::string GetCpuBitness\(/ }] },
  // ---- GPU info collection ----
  { id: 'gpu.collector', category: 'gpu-info', role: 'origin', fields: ['gpu.ref'], file: 'gpu/config/gpu_info_collector.cc',
    anchors: [{ label: 'CollectGraphicsInfoGL', re: /CollectGraphicsInfoGL\(/ }, { label: 'GL_RENDERER read', re: /GL_RENDERER/ }, { label: 'GL_VENDOR read', re: /GL_VENDOR/ }] },
  { id: 'gpu.collector.win', category: 'gpu-info', role: 'origin', fields: ['gpu.ref', 'gpu.secondary'], file: 'gpu/config/gpu_info_collector_win.cc',
    anchors: [{ label: 'CollectBasicGraphicsInfo', re: /CollectBasicGraphicsInfo\(/ }, { label: 'DXGI adapter enumeration', re: /EnumAdapters/ }, { label: 'vendor_id', re: /vendor_id/ }, { label: 'driver version', re: /driver_version/ }] },
  { id: 'gpu.collector.linux', category: 'gpu-info', role: 'origin', fields: ['gpu.ref'], file: 'gpu/config/gpu_info_collector_linux.cc',
    anchors: [{ label: 'CollectBasicGraphicsInfo', re: /CollectBasicGraphicsInfo\(/ }] },
  { id: 'gpu.collector.mac', category: 'gpu-info', role: 'origin', fields: ['gpu.ref'], file: 'gpu/config/gpu_info_collector_mac.mm',
    anchors: [{ label: 'CollectBasicGraphicsInfo', re: /CollectBasicGraphicsInfo\(/ }] },
  { id: 'gpu.info', category: 'gpu-info', role: 'transport', fields: ['gpu.ref'], file: 'gpu/config/gpu_info.h',
    anchors: [{ label: 'struct GPUInfo', re: /struct \w+ GPUInfo \{/ }, { label: 'GPUDevice', re: /struct \w+ GPUDevice \{/ }] },
  { id: 'gpu.blocklist', category: 'gpu-info', role: 'transport', fields: ['gpu.ref', 'gpu.backend'], file: 'gpu/config/gpu_util.cc',
    anchors: [{ label: 'ComputeGpuFeatureInfo', re: /ComputeGpuFeatureInfo\(/ }, { label: 'blocklist', re: /[Bb]locklist/ }] },
  { id: 'webgl.unmasked', category: 'gpu-info', role: 'exposure', fields: ['gpu.ref'], file: 'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc',
    anchors: [{ label: 'UNMASKED_RENDERER_WEBGL', re: /kUnmaskedRendererWebgl/ }, { label: 'UNMASKED_VENDOR_WEBGL', re: /kUnmaskedVendorWebgl/ }] },
  { id: 'webgpu.adapterinfo', category: 'gpu-info', role: 'exposure', fields: ['gpu.ref'], file: 'third_party/blink/renderer/modules/webgpu/gpu_adapter.cc',
    anchors: [{ label: 'GPUAdapterInfo construction', re: /GPUAdapterInfo/ }] },
  { id: 'angle.backend', category: 'gpu-info', role: 'origin', fields: ['gpu.backend'], file: 'ui/gl/gl_display.cc',
    anchors: [{ label: 'use-angle handling', re: /kUseANGLE|use-angle|ANGLEImplementation/ }] },
  // ---- display enumeration ----
  { id: 'display.win', category: 'display', role: 'origin', fields: ['display.ref', 'display.screens'], file: 'ui/display/win/screen_win.cc',
    anchors: [{ label: 'EnumDisplayMonitors', re: /EnumDisplayMonitors/ }, { label: 'GetDisplays', re: /ScreenWin::GetAllDisplays|GetDisplays\(/ }, { label: 'scale factor', re: /GetScaleFactorForHWND|scale_factor|ScaleFactor/ }] },
  { id: 'display.mac', category: 'display', role: 'origin', fields: ['display.ref', 'display.screens'], file: 'ui/display/mac/screen_mac.mm',
    anchors: [{ label: 'BuildDisplayForScreen', re: /BuildDisplayForScreen/ }, { label: 'NSScreen', re: /NSScreen/ }] },
  { id: 'display.x11', category: 'display', role: 'origin', fields: ['display.ref', 'display.screens'], file: 'ui/base/x/x11_display_util.cc',
    anchors: [{ label: 'BuildDisplaysFromXRandRInfo', re: /BuildDisplaysFromXRandRInfo/ }] },
  { id: 'display.wayland', category: 'display', role: 'origin', fields: ['display.ref', 'display.screens'], file: 'ui/ozone/platform/wayland/host/wayland_screen.cc',
    anchors: [{ label: 'AddOrUpdateDisplay', re: /AddOrUpdateDisplay/ }] },
  { id: 'display.screeninfo', category: 'display', role: 'transport', fields: ['display.ref'], file: 'ui/display/screen_info.h',
    anchors: [{ label: 'struct ScreenInfo', re: /struct DISPLAY_EXPORT ScreenInfo|struct ScreenInfo/ }, { label: 'device_scale_factor', re: /device_scale_factor/ }, { label: 'depth', re: /\bdepth\b/ }] },
  { id: 'blink.screen', category: 'display', role: 'exposure', fields: ['display.ref', 'display.orientation'], file: 'third_party/blink/renderer/core/frame/screen.cc',
    anchors: [{ label: 'Screen::width', re: /Screen::width\(/ }, { label: 'colorDepth', re: /Screen::colorDepth\(/ }, { label: 'availWidth', re: /Screen::availWidth\(/ }] },
  // ---- font enumeration ----
  { id: 'fonts.dwrite.proxy', category: 'fonts', role: 'origin', fields: ['fonts.ref', 'fonts.extra'], file: 'content/browser/renderer_host/dwrite_font_proxy_impl_win.cc',
    anchors: [{ label: 'system font collection', re: /GetSystemFontCollection/ }, { label: 'FindFamily', re: /FindFamily/ }] },
  { id: 'fonts.cache.win', category: 'fonts', role: 'transport', fields: ['fonts.ref'], file: 'third_party/blink/renderer/platform/fonts/win/font_cache_skia_win.cc',
    anchors: [{ label: 'CreateFontPlatformData', re: /FontCache::CreateFontPlatformData/ }] },
  { id: 'fonts.cache.linux', category: 'fonts', role: 'transport', fields: ['fonts.ref'], file: 'third_party/blink/renderer/platform/fonts/linux/font_cache_linux.cc',
    anchors: [{ label: 'GetFontForCharacter', re: /GetFontForCharacter/ }] },
  { id: 'fonts.localfontaccess.win', category: 'fonts', role: 'origin', fields: ['fonts.ref', 'fonts.extra'], file: 'content/browser/font_access/font_enumeration_data_source_win.cc',
    anchors: [{ label: 'GetFonts', re: /GetFonts\(/ }, { label: 'DirectWrite', re: /IDWriteFont/ }] },
  { id: 'fonts.localfontaccess.linux', category: 'fonts', role: 'origin', fields: ['fonts.ref'], file: 'content/browser/font_access/font_enumeration_data_source_linux.cc',
    anchors: [{ label: 'GetFonts', re: /GetFonts\(/ }, { label: 'fontconfig', re: /FcFontList|Fc[A-Z]/ }] },
  { id: 'fonts.localfontaccess.mac', category: 'fonts', role: 'origin', fields: ['fonts.ref'], file: 'content/browser/font_access/font_enumeration_data_source_mac.mm',
    anchors: [{ label: 'GetFonts', re: /GetFonts\(/ }] },
  // ---- battery ----
  { id: 'battery.win', category: 'battery', role: 'origin', fields: ['devices.battery'], file: 'services/device/battery/battery_status_manager_win.cc',
    anchors: [{ label: 'GetSystemPowerStatus / power notifications', re: /GetSystemPowerStatus|RegisterPowerSettingNotification|SYSTEM_POWER_STATUS/ }] },
  { id: 'battery.linux', category: 'battery', role: 'origin', fields: ['devices.battery'], file: 'services/device/battery/battery_status_manager_linux.cc',
    anchors: [{ label: 'UPower', re: /UPower|upower/ }] },
  { id: 'battery.mac', category: 'battery', role: 'origin', fields: ['devices.battery'], file: 'services/device/battery/battery_status_manager_mac.cc',
    anchors: [{ label: 'IOPowerSources', re: /IOPS|IOPowerSources/ }] },
  { id: 'battery.service', category: 'battery', role: 'transport', fields: ['devices.battery'], file: 'services/device/battery/battery_status_service.cc',
    anchors: [{ label: 'NotifyConsumers', re: /NotifyConsumers/ }] },
  { id: 'blink.battery', category: 'battery', role: 'exposure', fields: ['devices.battery'], file: 'third_party/blink/renderer/modules/battery/battery_manager.cc',
    anchors: [{ label: 'BatteryManager::level', re: /BatteryManager::level/ }, { label: 'charging', re: /BatteryManager::charging/ }] },
  // ---- native theme ----
  { id: 'theme.win', category: 'native-theme', role: 'transport', fields: ['theme.colorScheme', 'theme.forcedColors', 'theme.contrastTheme', 'theme.accentColor', 'theme.reducedTransparency'], file: 'ui/native_theme/native_theme_win.cc',
    anchors: [{ label: 'reads OsSettingsProvider', re: /OsSettingsProvider::Get\(\)/ }, { label: 'contrast parameter', re: /PreferredContrast contrast/ }] },
  { id: 'theme.os-settings.win', category: 'native-theme', role: 'origin', fields: ['theme.accentColor', 'theme.reducedMotion', 'theme.reducedTransparency'], file: 'ui/native_theme/os_settings_provider_win.cc',
    anchors: [{ label: 'accent colour', re: /AccentColor|accent_color|DwmGetColorizationColor/ }, { label: 'transparency', re: /EnableTransparency|Transparency/ }] },
  { id: 'theme.os-settings.mac', category: 'native-theme', role: 'origin', fields: ['theme.colorScheme', 'theme.contrast', 'theme.reducedMotion', 'theme.accentColor'], file: 'ui/native_theme/os_settings_provider_mac.mm',
    anchors: [{ label: 'dark appearance', re: /DarkAqua|Dark/ }, { label: 'increase contrast', re: /IncreaseContrast|ShouldIncreaseContrast/ }] },
  { id: 'theme.os-settings', category: 'native-theme', role: 'transport', fields: ['theme.colorScheme', 'theme.contrast', 'theme.forcedColors', 'theme.accentColor'], file: 'ui/native_theme/os_settings_provider.cc',
    anchors: [{ label: 'OsSettingsProvider::Get', re: /OsSettingsProvider::Get\(/ }] },
  { id: 'theme.common', category: 'native-theme', role: 'transport', fields: ['theme.colorScheme', 'theme.contrast', 'theme.forcedColors'], file: 'ui/native_theme/native_theme.cc',
    anchors: [{ label: 'PreferredColorScheme', re: /PreferredColorScheme/ }, { label: 'PreferredContrast', re: /PreferredContrast/ }] },
  { id: 'blink.mediavalues', category: 'native-theme', role: 'exposure', fields: ['theme.colorScheme', 'theme.contrast', 'theme.forcedColors', 'theme.reducedMotion', 'input.pointer', 'input.hover'], file: 'third_party/blink/renderer/core/css/media_values.cc',
    anchors: [{ label: 'CalculatePreferredColorScheme', re: /CalculatePreferredColorScheme/ }, { label: 'CalculateForcedColors', re: /CalculateForcedColors/ }, { label: 'CalculatePrefersReducedMotion', re: /CalculatePrefersReducedMotion/ }, { label: 'CalculatePrimaryPointerType', re: /CalculatePrimaryPointerType/ }] },
  // ---- locale and time zone ----
  { id: 'locale.app', category: 'locale', role: 'origin', fields: ['locale', 'browser.settings.languages'], file: 'ui/base/l10n/l10n_util.cc',
    anchors: [{ label: 'GetApplicationLocale', re: /GetApplicationLocale\(/ }] },
  { id: 'blink.languages', category: 'locale', role: 'exposure', fields: ['browser.settings.languages'], file: 'third_party/blink/renderer/core/frame/navigator_language.cc',
    anchors: [{ label: 'languages()', re: /NavigatorLanguage::languages/ }] },
  { id: 'timezone.monitor.win', category: 'locale', role: 'origin', fields: ['timezone'], file: 'services/device/time_zone_monitor/time_zone_monitor_win.cc',
    anchors: [{ label: 'WM_TIMECHANGE / settings change', re: /WM_TIMECHANGE|TimeZone/ }] },
  { id: 'timezone.blink', category: 'locale', role: 'exposure', fields: ['timezone'], file: 'third_party/blink/renderer/core/timezone/timezone_controller.cc',
    anchors: [{ label: 'SetTimeZoneOverride', re: /SetTimeZoneOverride/ }, { label: 'OnTimeZoneChange', re: /OnTimeZoneChange/ }] },
  // ---- input ----
  { id: 'input.pointer.win', category: 'input', role: 'origin', fields: ['input.pointer', 'input.hover', 'input.touch'], file: 'ui/base/pointer/pointer_device_win.cc',
    anchors: [{ label: 'GetAvailablePointerTypes', re: /GetAvailablePointerTypes|GetAvailablePointerAndHoverTypes/ }, { label: 'MaxTouchPoints', re: /MaxTouchPoints|SM_MAXIMUMTOUCHES/ }] },
];

const records = [];
for (const loc of L) {
  const res = await locate(COLLECTOR, TAG, raw(REPO, TAG, loc.file), loc.file.replaceAll('/', '_'), loc.anchors);
  const found = res.anchors.filter((a) => a.found);
  records.push({
    id: loc.id, category: loc.category, role: loc.role, fields: loc.fields, file: loc.file,
    fileFound: res.fileFound,
    status: !res.fileFound ? 'file-not-found' : found.length === res.anchors.length ? 'verified' : found.length ? 'partial' : 'anchor-not-found',
    anchors: res.anchors,
    sources: [{ kind: 'source', repo: 'chromium/src', path: loc.file, revision: TAG, ...(found.length ? { lines: found.map((a) => a.line).join(',') } : {}), checked: CHECKED }],
    review: 'draft',
  });
}
records.sort((a, b) => (a.category + a.id).localeCompare(b.category + b.id));
const byField = {};
for (const r of records) if (r.status !== 'file-not-found') for (const f of r.fields) (byField[f] ||= []).push(`${r.role}:${r.id}`);
await writeRecords('emulation/chromium-source-of-truth.json', {
  collector: COLLECTOR, revision: TAG, generated: CHECKED,
  note: 'role origin = where Chromium reads the value from the OS or hardware (the place an devicelab config-file read replaces it); transport = the struct or service that carries it; exposure = the Blink code returning it to pages. status verified = file present and every anchor found. Descriptions are from reading the matched lines; the call graph between the locations is not machine-verified in this pass.',
  byField,
}, records);
const st = records.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});
console.log(`chromium-source-of-truth: ${records.length} locations at ${TAG}`, st);
