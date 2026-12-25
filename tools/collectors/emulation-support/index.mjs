// emulation-support generator (plans/01-research.md, R5 Output).
// Builds research/emulation-support.json: one record per profile field
// (plans/03-profiles-and-data.md section 1) per browser family (chromium, gecko,
// webkit). The field table below names each mechanism; this script resolves every
// reference against the collector outputs in research/emulation/ (CDP per-version
// table, switches, policies, Gecko policies, BiDi/WebDriver support, source-of-truth
// anchors, OS controls), against Gecko pref files fetched at the pinned tag, and
// against @mdn/browser-compat-data for API exposure. Unresolvable references make
// the record "unverified" instead of failing silently.
// Outputs: research/emulation-support.json, research/emulation/emulation-support-table.md
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fetchCached, raw, stableStringify, RESEARCH } from '../lib/fetch-cached.mjs';

const COLLECTOR = 'emulation-support';
const CHECKED = '2026-12-20';
const require = createRequire(import.meta.url);
const bcd = require('@mdn/browser-compat-data');
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const CR = pins.browsers.chrome.sourceTag;
const FX = pins.browsers.firefox.sourceTag;
const load = async (f) => JSON.parse(await readFile(path.join(RESEARCH, 'emulation', f), 'utf8'));
const cdpV = await load('cdp-protocol-versions.json');
const cdpAll = await load('cdp-protocol.json');
const sw = await load('chromium-switches.json');
const pol = await load('chromium-policies.json');
const gpol = await load('gecko-policies.json');
const bidi = await load('bidi-support.json');
const sot = await load('chromium-source-of-truth.json');
const res = await load('resource-controls.json');
// R2 outputs (read-only dependency): research/browsers/gecko-prefs.json and edge-policies.json
const loadOpt = async (rel) => { try { return JSON.parse(await readFile(path.join(RESEARCH, rel), 'utf8')); } catch { return null; } };
const r2GeckoPrefs = await loadOpt('browsers/gecko-prefs.json');
const r2EdgePolicies = await loadOpt('browsers/edge-policies.json');
const r2GeckoIdx = new Map((r2GeckoPrefs?.records || []).map((r) => [r.name, r]));
const r2EdgeIdx = new Map((r2EdgePolicies?.records || []).map((r) => [r.name, r]));
const BCD_VERSION = bcd.__meta?.version || JSON.parse(await readFile(path.join(path.dirname(require.resolve('@mdn/browser-compat-data')), 'package.json'), 'utf8')).version;
const SAFARI_CURRENT = Object.entries(bcd.browsers.safari.releases).find(([, r]) => r.status === 'current')?.[0];

// ---------- Gecko pref and Chromium pref verification files ----------
const gk = async (p) => ({ p, text: await fetchCached(COLLECTOR, FX, raw('mozilla-firefox/firefox', FX, p), p.replaceAll('/', '_')) });
const GECKO_FILES = await Promise.all([
  'modules/libpref/init/StaticPrefList.yaml', 'modules/libpref/init/all.js', 'browser/app/profile/firefox.js', 'widget/nsXPLookAndFeel.cpp',
  'netwerk/protocol/http/nsHttpHandler.cpp', 'intl/locale/LocaleService.cpp', 'browser/components/protections/ContentBlockingPrefs.sys.mjs',
  'editor/spellchecker/EditorSpellCheck.cpp', 'dom/base/Navigator.cpp',
].map(gk));
const cr = async (p) => ({ p, text: await fetchCached(COLLECTOR, CR, raw('chromium/chromium', CR, p), p.replaceAll('/', '_')) });
const CR_PREF_FILES = await Promise.all([
  'chrome/common/pref_names.h', 'components/language/core/browser/pref_names.h', 'components/spellcheck/browser/pref_names.h',
  'components/performance_manager/public/user_tuning/prefs.h',
].map(cr));
const DOCS = {
  netem: 'https://man7.org/linux/man-pages/man8/tc-netem.8.html',
  nvsmi: 'https://docs.nvidia.com/deploy/nvidia-smi/index.html',
};
const docText = {};
for (const [k, u] of Object.entries(DOCS)) {
  try { docText[k] = await fetchCached(COLLECTOR, 'docs', u, k + '.html'); } catch { docText[k] = null; }
}

function findLine(text, re) { const i = text.split(/\r?\n/).findIndex((l) => re.test(l)); return i < 0 ? null : i + 1; }
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function geckoPref(name) {
  const [spl, alljs, ffjs, ...code] = GECKO_FILES;
  let line = findLine(spl.text, new RegExp(`^- name: ${esc(name)}\\s*$`));
  if (line) {
    const block = spl.text.split(/\r?\n/).slice(line, line + 6).join('\n');
    const mirror = block.match(/mirror:\s*(\w+)/)?.[1];
    return { found: true, file: spl.p, line, mirror, live: mirror === 'once' ? false : mirror ? true : null };
  }
  for (const f of [alljs, ffjs]) { line = findLine(f.text, new RegExp(`pref\\("${esc(name)}"`)); if (line) return { found: true, file: f.p, line, live: null }; }
  for (const f of code) { line = findLine(f.text, new RegExp(`"${esc(name)}"`)); if (line) return { found: true, file: f.p, line, live: null, codeOnly: true }; }
  return { found: false };
}
function chromiumPref(name) {
  for (const f of CR_PREF_FILES) { const line = findLine(f.text, new RegExp(`"${esc(name)}"`)); if (line) return { found: true, file: f.p, line }; }
  return { found: false };
}

// ---------- mechanism constructors ----------
const cdp = (command, params = [], o = {}) => ({ kind: 'cdp', command, params, ...o });
const swi = (name, o = {}) => ({ kind: 'switch', switch: name, ...o });
const cpol = (name, o = {}) => ({ kind: 'policy', policy: name, ...o });
const epol = (name, o = {}) => ({ kind: 'edge-policy', policy: name, ...o });
const cpref = (name, o = {}) => ({ kind: 'chromium-pref', pref: name, ...o });
const build = (ids, o = {}) => ({ kind: 'devicelab-build', sourceOfTruth: ids, ...o });
const bidiCmd = (command, params = [], o = {}) => ({ kind: 'bidi', command, params, ...o });
const gpref = (name, o = {}) => ({ kind: 'gecko-pref', pref: name, ...o });
const gpolicy = (name, o = {}) => ({ kind: 'gecko-policy', policy: name, ...o });
const mar = (command, o = {}) => ({ kind: 'marionette', command, ...o });
const wka = (command, o = {}) => ({ kind: 'webkit-automation', command, ...o });
const wdc = (uriTemplate, o = {}) => ({ kind: 'webdriver-classic', uriTemplate, ...o });
const rc = (ids, o = {}) => ({ kind: 'resource-control', controls: ids, ...o });
const host = (description, o = {}) => ({ kind: 'host', description, ...o });
const osUser = (description, o = {}) => ({ kind: 'os-user', description, ...o });
const notApplied = (description) => ({ kind: 'not-applied', description });
const unsupported = (description, o = {}) => ({ kind: 'unsupported', description, ...o });
const bcdx = (paths) => ({ bcd: paths });

// ---------- the field table ----------
// Each entry: field, readBack, and per family either a mechanism or { primary, alternatives, status, note, evidence }.
const PERM_READ = 'navigator.permissions.query({ name })';
const T = [
  // 1.1 top level
  ...['id', 'extends', 'description', 'tags', 'sources', 'schemaVersion'].map((f) => ({ field: f, readBack: 'applied report only', all: notApplied('Profile metadata consumed by the resolver and the report; nothing is applied to the browser.') })),
  // 1.2 browser
  { field: 'browser.name', readBack: 'navigator.userAgent; navigator.userAgentData.brands', all: notApplied('Selects which browser binary the session launches (acquisition); no runtime mechanism.') },
  { field: 'browser.version', readBack: 'navigator.userAgentData.getHighEntropyValues(["fullVersionList"])', all: notApplied('Selects the binary version (acquisition).') },
  { field: 'browser.channel', readBack: 'applied report (binary channel)', all: notApplied('Selects the binary channel (acquisition).') },
  { field: 'browser.surface', readBack: 'surface probe', all: notApplied('Derived by @devicelab/surface; checked by probe, not applied.') },
  { field: 'browser.engine', readBack: 'applied report', all: notApplied('Derived from the version (component version maps).') },
  { field: 'browser.userAgent', readBack: 'navigator.userAgent; navigator.userAgentData.getHighEntropyValues([...]); User-Agent and Sec-CH-UA* request headers',
    chromium: { primary: build(['ua.metadata', 'ua.oscpu']), alternatives: [cdp('Emulation.setUserAgentOverride', ['userAgent', 'acceptLanguage', 'platform', 'userAgentMetadata'], { scope: 'target' }), cdp('Network.setUserAgentOverride', ['userAgent', 'userAgentMetadata'], { scope: 'target' }), bidiCmd('userAgentClientHints.setClientHintsOverride')], note: 'The devicelab build reads the UA and UA-CH metadata natively, so workers and every realm agree; CDP overrides are per target and must be repeated on every auto-attached worker target.' },
    gecko: { primary: gpref('general.useragent.override'), alternatives: [bidiCmd('emulation.setUserAgentOverride', ['userAgent', 'contexts', 'userContexts'])], note: 'general.useragent.override has no default value; it is read in nsHttpHandler. The BiDi command is partial in Firefox (throws UnsupportedOperationError for some arguments).' },
    webkit: { primary: host('The Safari version\'s own UA string on a macOS host of the profile\'s OS version.'), status: 'needs-probe', evidence: [{ kind: 'webkit-automation-absent', what: 'no UA override command in Automation.json' }] } },
  // 1.2.1 settings
  { field: 'browser.settings.thirdPartyCookies', readBack: 'cross-site cookie test page: set a cookie in a cross-site iframe and read it back; document.hasStorageAccess()',
    chromium: { primary: cpol('BlockThirdPartyCookies'), alternatives: [cpol('DefaultCookiesSetting')] },
    gecko: { primary: gpref('network.cookie.cookieBehavior'), alternatives: [gpolicy('Cookies')] },
    webkit: { primary: osUser('Safari "Prevent cross-site tracking" setting in the session OS user\'s Safari defaults'), alternatives: [wka('setStorageAccessPolicy')], status: 'needs-probe' } },
  { field: 'browser.settings.trackingPrevention', readBack: 'tracker-list test page (blocked third-party resource loads); Edge: edge://settings/privacy state',
    chromium: { primary: epol('TrackingPrevention'), note: 'Edge only. TrackingPrevention is absent from Chromium\'s policy_definitions (chromium-policies.json missingFromChromium); Chrome and Brave have no equivalent setting (Brave uses Shields).' },
    gecko: { primary: gpref('browser.contentblocking.category'), alternatives: [gpolicy('EnableTrackingProtection')] },
    webkit: { primary: osUser('Intelligent Tracking Prevention ships enabled; the only automation hook found is the storage-access policy'), alternatives: [wka('setStorageAccessPolicy')], status: 'needs-probe' } },
  { field: 'browser.settings.shields', readBack: 'Brave shields test page (fingerprinting farbling, ad/tracker blocking)',
    chromium: { primary: unsupported('Brave only: Shields preferences in the session profile. Brave-core pref names were not fetched in this pass.'), status: 'unverified' },
    gecko: notApplied('Brave-only setting.'), webkit: notApplied('Brave-only setting.') },
  { field: 'browser.settings.zoom', readBack: 'devicePixelRatio and window.outerWidth / innerWidth ratio at a fixed window size',
    chromium: { primary: cpref('partition.default_zoom_level', { note: 'stored as log base 1.2 of the factor (plan 03); written to the profile Preferences file before launch' }) },
    gecko: { primary: unsupported('Default zoom is a content preference in content-prefs.sqlite (browser.content.full-zoom), not a pref; not verified in source this pass. layout.css.devPixelsPerPx changes devicePixelRatio instead and is not a zoom.'), alternatives: [gpref('layout.css.devPixelsPerPx')], status: 'unverified' },
    webkit: { primary: wka('setPageZoomFactorOfBrowsingContext'), status: 'needs-probe' } },
  { field: 'browser.settings.defaultFontSize', readBack: 'getComputedStyle(document.documentElement).fontSize on an unstyled page',
    chromium: cpref('webkit.webprefs.default_font_size'), gecko: gpref('font.size.variable.x-western', { note: 'per language group; x-western shown, set every group the locale uses' }),
    webkit: { primary: osUser('Safari default font size in the session user\'s Safari defaults'), status: 'needs-probe' } },
  { field: 'browser.settings.minimumFontSize', readBack: 'computed font-size of an element styled 1px',
    chromium: cpref('webkit.webprefs.minimum_font_size'), gecko: gpref('font.minimum-size.x-western'),
    webkit: { primary: osUser('Safari Advanced > "Never use font sizes smaller than"'), status: 'needs-probe' } },
  { field: 'browser.settings.defaultEncoding', readBack: 'document.characterSet of a page served without a charset',
    chromium: cpref('intl.charset_default'),
    gecko: { primary: unsupported('Firefox has no default-encoding pref at the pinned tag (intl.charset.fallback.override not found in StaticPrefList.yaml, all.js or firefox.js); the fallback encoding follows the locale.'), status: 'unverified' },
    webkit: { primary: osUser('Safari default text encoding in the session user\'s Safari defaults'), status: 'needs-probe' } },
  { field: 'browser.settings.autoplay', readBack: 'HTMLMediaElement.play() promise result for muted and audible media without a user gesture',
    chromium: { primary: swi('autoplay-policy'), alternatives: [cpol('AutoplayAllowed')] }, gecko: { primary: gpref('media.autoplay.default'), alternatives: [gpolicy('Permissions')] },
    webkit: { primary: osUser('Safari per-website Auto-Play default in the session user\'s Safari defaults'), status: 'needs-probe' } },
  { field: 'browser.settings.popups', readBack: 'window.open() return value without a user gesture',
    chromium: { primary: cpol('DefaultPopupsSetting'), alternatives: [swi('disable-popup-blocking')] }, gecko: { primary: gpref('dom.disable_open_during_load'), alternatives: [gpolicy('PopupBlocking')] },
    webkit: { primary: osUser('Safari "Block pop-up windows" / per-site pop-up setting'), status: 'needs-probe' } },
  { field: 'browser.settings.globalPrivacyControl', readBack: 'navigator.globalPrivacyControl; Sec-GPC request header',
    chromium: { primary: unsupported('BCD lists navigator.globalPrivacyControl in Chrome 159; the setting or policy that enables it was not identified in this pass. Brave sends it by default.'), status: 'unverified', evidence: [bcdx(['api.Navigator.globalPrivacyControl'])] },
    gecko: { primary: gpref('privacy.globalprivacycontrol.enabled'), alternatives: [mar('GPC:SetGlobalPrivacyControl')] },
    webkit: { primary: osUser('BCD lists navigator.globalPrivacyControl from Safari 27.3; the controlling setting is not identified'), status: 'needs-probe', evidence: [bcdx(['api.Navigator.globalPrivacyControl'])] } },
  { field: 'browser.settings.doNotTrack', readBack: 'navigator.doNotTrack; DNT request header',
    chromium: cpref('enable_do_not_track'), gecko: gpref('privacy.donottrackheader.enabled'),
    webkit: { primary: unsupported('No DNT setting identified for Safari in this pass.'), status: 'unverified', evidence: [bcdx(['api.Navigator.doNotTrack'])] } },
  { field: 'browser.settings.languages', readBack: 'navigator.languages; Accept-Language request header',
    chromium: { primary: cpref('intl.accept_languages'), alternatives: [swi('accept-lang'), cdp('Emulation.setUserAgentOverride', ['userAgent', 'acceptLanguage'], { scope: 'target' })] },
    gecko: { primary: gpref('intl.accept_languages') },
    webkit: { primary: osUser('Preferred languages of the session macOS user (AppleLanguages)'), status: 'needs-probe' } },
  { field: 'browser.settings.spellcheckLanguages', readBack: 'spellcheck squiggles on a contenteditable (screenshot); not web-exposed',
    chromium: { primary: cpref('spellcheck.dictionaries'), alternatives: [cpol('SpellcheckLanguage')] }, gecko: gpref('spellchecker.dictionary'),
    webkit: { primary: osUser('macOS spelling language of the session user'), status: 'needs-probe' } },
  { field: 'browser.settings.energySaver', readBack: 'timer-throttling probe (setTimeout drift in a background tab), requestAnimationFrame rate',
    chromium: { primary: cpref('performance_tuning.battery_saver_mode.state'), alternatives: [cpol('BatterySaverModeAvailability')] },
    gecko: { primary: unsupported('No Firefox energy-saver pref identified.'), status: 'unverified' },
    webkit: { primary: osUser('macOS Low Power Mode of the host'), status: 'needs-probe' } },
  { field: 'browser.settings.memorySaver', readBack: 'tab-discard probe (document.wasDiscarded after background time)',
    chromium: { primary: cpref('performance_tuning.high_efficiency_mode.state'), alternatives: [cpol('HighEfficiencyModeEnabled'), cpol('MemorySaverModeSavings')] },
    gecko: { primary: gpref('browser.tabs.unloadOnLowMemory') },
    webkit: { primary: unsupported('No Safari memory-saver setting identified.'), status: 'unverified' } },
  // 1.3 os
  ...['os.name', 'os.version', 'os.build', 'os.arch', 'os.distribution'].map((f) => ({ field: f,
    readBack: f === 'os.arch' ? 'navigator.userAgentData.getHighEntropyValues(["architecture","bitness","wow64"]); navigator.platform' : 'navigator.userAgentData.getHighEntropyValues(["platformVersion"]); navigator.userAgent; navigator.platform',
    chromium: { primary: host('The grid places the session on a host running this OS / build; Chromium reads it from the OS.'), evidence: [{ sot: ['ua.metadata', 'ua.oscpu'] }] },
    gecko: { primary: host('Host OS; Gecko reads it from the OS (navigator.oscpu / platform).'), evidence: [{ geckoCode: { file: 'dom/base/Navigator.cpp', re: 'Navigator::GetOscpu' } }] },
    webkit: { primary: host('macOS host of this version (Safari runs only on macOS / iOS).'), status: 'needs-probe' } })),
  // 1.4 cpu
  { field: 'cpu.ref', readBack: 'n/a', all: notApplied('Part reference; its values are applied through the cpu.* fields.') },
  { field: 'cpu.hardwareConcurrency', readBack: 'navigator.hardwareConcurrency in window, dedicated, shared and service workers',
    chromium: { primary: build(['sysinfo.processors.win', 'sysinfo.processors.posix', 'blink.hardwareConcurrency']), alternatives: [cdp('Emulation.setHardwareConcurrencyOverride', ['hardwareConcurrency'], { scope: 'target' })], note: 'NavigatorConcurrentHardware::hardwareConcurrency returns base::SysInfo::NumberOfProcessors() directly, so one config read in SysInfo covers every realm.' },
    gecko: { primary: gpref('dom.maxHardwareConcurrency', { note: 'Navigator::HardwareConcurrency clamps the real count; the pref is an upper bound, so values above the host core count need a host with at least that many cores (probe).' }), status: 'needs-probe', evidence: [{ geckoCode: { file: 'dom/base/Navigator.cpp', re: 'Navigator::HardwareConcurrency' } }] },
    webkit: { primary: host('Host CPU of a matching grid host'), status: 'needs-probe', evidence: [bcdx(['api.Navigator.hardwareConcurrency'])] } },
  { field: 'cpu.enforceCores', readBack: 'worker throughput benchmark; OS-side: cpuset.cpus.effective / job affinity query',
    chromium: rc(['linux.cgroup2.cpuset.cpus', 'windows.job.affinity'], { macos: 'host with that core count' }), gecko: rc(['linux.cgroup2.cpuset.cpus', 'windows.job.affinity']), webkit: rc(['macos.taskpolicy'], { note: 'macOS has no CPU-affinity control; the grid picks a host with that core count' }) },
  { field: 'cpu.hybrid', readBack: 'OS-side affinity mask check; benchmark per core class',
    chromium: { primary: rc(['linux.cgroup2.cpuset.cpus', 'windows.job.affinity']), status: 'needs-probe', note: 'Which logical CPUs are performance vs efficiency cores comes from the host topology (probe).' },
    gecko: { primary: rc(['linux.cgroup2.cpuset.cpus', 'windows.job.affinity']), status: 'needs-probe' }, webkit: { primary: rc(['macos.taskpolicy']), status: 'needs-probe' } },
  // 1.5 gpu
  { field: 'gpu.ref', readBack: 'WEBGL_debug_renderer_info UNMASKED_VENDOR/RENDERER; GPUAdapter.info; WebGL parameter set',
    chromium: { primary: host('Grid host with this GPU model'), alternatives: [build(['gpu.collector.win', 'gpu.collector.linux', 'gpu.collector.mac', 'gpu.info', 'webgl.unmasked', 'webgpu.adapterinfo'])], note: 'The GPU testing switches (--gpu-testing-vendor-id and siblings) that the plan names were removed from gpu/config/gpu_switches.cc in Chromium 65 (present at 64.0.3282.186, absent at 65.0.3325.181 and at the pinned tag); GPU identity can only come from the host or from an devicelab-build patch in the GPU info collector.' },
    gecko: { primary: host('Grid host with this GPU model'), status: 'needs-probe' }, webkit: { primary: host('Mac host with this GPU'), status: 'needs-probe' } },
  { field: 'gpu.backend', readBack: 'UNMASKED_RENDERER_WEBGL string (contains the ANGLE backend); chrome://gpu',
    chromium: { primary: swi('use-angle'), alternatives: [swi('use-gl')] },
    gecko: { primary: host('Gecko picks its backend (WebRender / ANGLE on Windows) itself; no backend pref verified this pass'), status: 'unverified' },
    webkit: { primary: host('Metal on macOS'), status: 'needs-probe' } },
  { field: 'gpu.powerPreference', readBack: 'GPUAdapter.info for requestAdapter({ powerPreference }); WebGL renderer with powerPreference context attribute',
    chromium: { primary: host('Adapter selection on dual-GPU hosts'), alternatives: [swi('force-high-performance-gpu')], status: 'needs-probe' },
    gecko: { primary: host('Adapter selection on dual-GPU hosts'), status: 'needs-probe' }, webkit: { primary: host('Adapter selection on dual-GPU Macs'), status: 'needs-probe' } },
  { field: 'gpu.secondary', readBack: 'GPUAdapter.info with powerPreference low-power vs high-performance',
    chromium: { primary: host('Dual-GPU host'), evidence: [{ sot: ['gpu.collector.win'] }], status: 'needs-probe' }, gecko: { primary: host('Dual-GPU host'), status: 'needs-probe' }, webkit: { primary: host('Dual-GPU Mac'), status: 'needs-probe' } },
  // 1.6 display
  { field: 'display.ref', readBack: 'screen.width/height/availWidth/availHeight/colorDepth, devicePixelRatio, matchMedia("(dynamic-range: high)"), matchMedia("(color-gamut: p3)")',
    chromium: { primary: build(['display.win', 'display.mac', 'display.x11', 'display.wayland', 'display.screeninfo', 'blink.screen']), alternatives: [cdp('Emulation.setDeviceMetricsOverride', ['width', 'height', 'deviceScaleFactor', 'mobile', 'screenWidth', 'screenHeight'], { scope: 'target' }), cdp('Emulation.addScreen', [], { scope: 'browser' })] },
    gecko: { primary: bidiCmd('emulation.setScreenSettingsOverride'), alternatives: [host('Host display')], status: 'needs-probe' },
    webkit: { primary: host('Mac host display'), status: 'needs-probe' } },
  { field: 'display.screens', readBack: 'window.getScreenDetails() (Chromium); screen.isExtended',
    chromium: { primary: build(['display.win', 'display.mac', 'display.x11', 'display.wayland']), alternatives: [cdp('Emulation.addScreen', [], { scope: 'browser' }), cdp('Emulation.removeScreen', [], { scope: 'browser' }), cdp('Emulation.setPrimaryScreen', [], { scope: 'browser' })] },
    gecko: { primary: host('Host display layout; Window Management API is not exposed in Firefox'), evidence: [bcdx(['api.Window.getScreenDetails'])] },
    webkit: { primary: host('Host display layout; Window Management API is not exposed in Safari'), evidence: [bcdx(['api.Window.getScreenDetails'])] } },
  { field: 'display.viewport', readBack: 'window.innerWidth, window.innerHeight, devicePixelRatio, visualViewport',
    chromium: cdp('Emulation.setDeviceMetricsOverride', ['width', 'height', 'deviceScaleFactor', 'mobile'], { scope: 'target' }),
    gecko: bidiCmd('browsingContext.setViewport', ['context', 'viewport', 'devicePixelRatio']),
    webkit: { primary: wdc('/session/$sessionId/window/rect'), alternatives: [wka('setWindowFrameOfBrowsingContext')], note: 'Sets the window rect; the viewport is the rect minus Safari\'s window chrome, which the harvest measures.' } },
  { field: 'display.orientation', readBack: 'screen.orientation.type / angle; matchMedia("(orientation: portrait)")',
    chromium: cdp('Emulation.setDeviceMetricsOverride', ['screenOrientation'], { scope: 'target' }), gecko: bidiCmd('emulation.setScreenOrientationOverride'),
    webkit: { primary: unsupported('No orientation command for desktop Safari; iOS devices in the device farm'), status: 'needs-device' } },
  // 1.7 memory
  { field: 'memory.deviceMemoryGB', readBack: 'navigator.deviceMemory in window and workers; Sec-CH-Device-Memory header',
    chromium: { primary: build(['blink.deviceMemory.approx', 'blink.deviceMemory', 'sysinfo.processors.win', 'sysinfo.memory.linux']), note: 'ApproximatedDeviceMemory::Initialize reads base::SysInfo::AmountOfTotalPhysicalMemory once per process.' },
    gecko: { primary: notApplied('navigator.deviceMemory is not exposed in Firefox'), evidence: [bcdx(['api.Navigator.deviceMemory'])] },
    webkit: { primary: notApplied('navigator.deviceMemory is not exposed in Safari'), evidence: [bcdx(['api.Navigator.deviceMemory'])] } },
  { field: 'memory.enforceGB', readBack: 'OS-side: memory.max / job memory limit query; OOM behaviour probe',
    chromium: rc(['linux.cgroup2.memory.max', 'windows.job.memory']), gecko: rc(['linux.cgroup2.memory.max', 'windows.job.memory']), webkit: { primary: rc(['macos.taskpolicy']), status: 'needs-probe' } },
  { field: 'memory.diskGB', readBack: 'navigator.storage.estimate().quota',
    chromium: { primary: host('Session storage volume of this size'), alternatives: [cdp('Storage.overrideQuotaForOrigin', ['origin', 'quotaSize'], { scope: 'browser' })], status: 'needs-probe' },
    gecko: { primary: host('Session storage volume of this size (quota derives from free space)'), status: 'needs-probe' }, webkit: { primary: host('Session storage volume'), status: 'needs-probe' } },
  // 1.8 locale
  { field: 'locale', readBack: 'Intl.DateTimeFormat().resolvedOptions().locale; new Date().toLocaleString(); navigator.language',
    chromium: { primary: cdp('Emulation.setLocaleOverride', ['locale'], { scope: 'target' }), alternatives: [swi('lang'), cpol('ApplicationLocaleValue')], note: 'setLocaleOverride is experimental at every sampled version; it must be sent to each worker target too.' },
    gecko: { primary: bidiCmd('emulation.setLocaleOverride'), alternatives: [gpref('intl.locale.requested'), gpolicy('RequestedLocales')] },
    webkit: { primary: osUser('Language and region of the session macOS user'), status: 'needs-probe' } },
  { field: 'timezone', readBack: 'Intl.DateTimeFormat().resolvedOptions().timeZone; new Date().getTimezoneOffset() in window and workers',
    chromium: cdp('Emulation.setTimezoneOverride', ['timezoneId'], { scope: 'target' }), gecko: bidiCmd('emulation.setTimezoneOverride'),
    webkit: { primary: osUser('Time zone of the session macOS user / host'), status: 'needs-probe' } },
  { field: 'regional', readBack: 'new Intl.Locale(navigator.language).getWeekInfo(); Intl.DateTimeFormat().resolvedOptions().hourCycle',
    chromium: { primary: osUser('Regional settings of the session OS user'), alternatives: [cdp('Emulation.setLocaleOverride', ['locale'], { scope: 'target', note: 'with -u-hc-/-u-fw-/-u-ms- extensions; whether the override keeps extensions needs a probe' })], status: 'needs-probe' },
    gecko: { primary: osUser('Regional settings of the session OS user (intl.regional_prefs.use_os_locales)'), status: 'needs-probe' }, webkit: { primary: osUser('Region settings of the session macOS user'), status: 'needs-probe' } },
  // 1.9 input
  { field: 'input.touch', readBack: 'navigator.maxTouchPoints; "ontouchstart" in window; matchMedia("(pointer: coarse)")',
    chromium: cdp('Emulation.setTouchEmulationEnabled', ['enabled', 'maxTouchPoints'], { scope: 'target' }),
    gecko: { primary: gpref('dom.maxtouchpoints.testing.value'), alternatives: [gpref('dom.w3c_touch_events.enabled')], note: 'BiDi emulation.setTouchOverride is in chromium-bidi but not in Firefox 162.', status: 'needs-probe' },
    webkit: { primary: unsupported('Touch requires the iOS Simulator or a device'), status: 'needs-device' } },
  { field: 'input.pointer', readBack: 'matchMedia("(pointer: fine|coarse|none)"), matchMedia("(any-pointer: ...)")',
    chromium: { primary: cdp('Emulation.setEmulatedMedia', ['media', 'features'], { scope: 'target' }), alternatives: [cdp('Emulation.setTouchEmulationEnabled', ['enabled'], { scope: 'target' })], status: 'needs-probe', note: 'Whether setEmulatedMedia accepts the pointer/hover features is not stated in the PDL (features are free-form); MediaValues::CalculatePrimaryPointerType is the exposure point for an devicelab-build read.' , evidence: [{ sot: ['blink.mediavalues', 'input.pointer.win'] }] },
    gecko: { primary: gpref('dom.w3c_touch_events.enabled'), status: 'needs-probe' }, webkit: { primary: host('Host input devices'), status: 'needs-probe' } },
  { field: 'input.hover', readBack: 'matchMedia("(hover: hover|none)")',
    chromium: { primary: cdp('Emulation.setEmulatedMedia', ['features'], { scope: 'target' }), status: 'needs-probe', evidence: [{ sot: ['input.pointer.win'] }] },
    gecko: { primary: gpref('dom.w3c_touch_events.enabled'), status: 'needs-probe' }, webkit: { primary: host('Host input devices'), status: 'needs-probe' } },
  { field: 'input.pen', readBack: 'PointerEvent.pointerType === "pen" in a pointerdown listener',
    chromium: cdp('Input.dispatchMouseEvent', ['type', 'x', 'y', 'pointerType'], { scope: 'target' }), gecko: bidiCmd('input.performActions'), webkit: wdc('/session/$sessionId/actions', { note: 'pointerType "pen" in a pointer input source; support needs a probe' }) },
  { field: 'input.keyboardLayout', readBack: 'navigator.keyboard.getLayoutMap() (Chromium); KeyboardEvent.key for physical codes',
    all: { primary: osUser('Keyboard layout of the session OS user'), status: 'needs-probe' } },
  // 1.10 fonts and theme
  { field: 'fonts.ref', readBack: 'font-availability probe (canvas measureText over a font list); queryLocalFonts() in Chromium',
    chromium: { primary: host('Host of the profile OS build with that font set'), alternatives: [build(['fonts.dwrite.proxy', 'fonts.cache.win', 'fonts.cache.linux', 'fonts.localfontaccess.win', 'fonts.localfontaccess.linux', 'fonts.localfontaccess.mac'])] },
    gecko: { primary: host('Host of the profile OS build') }, webkit: { primary: host('macOS host of the profile version') } },
  { field: 'fonts.addOns', readBack: 'font-availability probe', all: { primary: host('Installed on the host image') } },
  { field: 'fonts.extra', readBack: 'font-availability probe', all: { primary: osUser('Installed for the session OS user only (per-user font directory)'), status: 'needs-probe' } },
  { field: 'theme.ref', readBack: 'system-colour probe (getComputedStyle of CSS system colours: Canvas, ButtonFace, Highlight, AccentColor)', all: { primary: host('Native theme of the host OS'), evidence: [{ sot: ['theme.common', 'theme.os-settings'] }] } },
  { field: 'theme.colorScheme', readBack: 'matchMedia("(prefers-color-scheme: dark)")',
    chromium: cdp('Emulation.setEmulatedMedia', ['features'], { scope: 'target' }),
    gecko: { primary: bidiCmd('emulation.setMediaFeaturesOverride'), alternatives: [gpref('layout.css.prefers-color-scheme.content-override'), gpref('ui.systemUsesDarkTheme')] },
    webkit: { primary: osUser('Appearance (Light/Dark) of the session macOS user'), status: 'needs-probe' } },
  { field: 'theme.contrast', readBack: 'matchMedia("(prefers-contrast: more|less|custom)")',
    chromium: cdp('Emulation.setEmulatedMedia', ['features'], { scope: 'target' }), gecko: { primary: bidiCmd('emulation.setMediaFeaturesOverride'), status: 'needs-probe' },
    webkit: { primary: osUser('Increase contrast accessibility setting of the session user'), status: 'needs-probe', evidence: [{ sot: ['theme.os-settings.mac'] }] } },
  { field: 'theme.forcedColors', readBack: 'matchMedia("(forced-colors: active)"); system colours',
    chromium: { primary: osUser('Windows contrast theme of the session OS user'), alternatives: [cdp('Emulation.setEmulatedMedia', ['features'], { scope: 'target' }), bidiCmd('emulation.setForcedColorsModeThemeOverride')], evidence: [{ sot: ['blink.mediavalues', 'theme.win'] }] },
    gecko: { primary: osUser('Windows contrast theme of the session OS user'), alternatives: [gpref('browser.display.document_color_use'), gpref('ui.useAccessibilityTheme')] },
    webkit: { primary: unsupported('macOS has no forced-colors mode equivalent identified'), status: 'unverified', evidence: [bcdx(['css.at-rules.media.forced-colors'])] } },
  { field: 'theme.contrastTheme', readBack: 'system colours under forced colours',
    chromium: { primary: osUser('Windows contrast theme name (Aquatic, Desert, Dusk, Night sky) of the session OS user'), status: 'needs-probe' },
    gecko: { primary: osUser('Windows contrast theme of the session OS user'), status: 'needs-probe' }, webkit: notApplied('Windows-only setting.') },
  { field: 'theme.reducedMotion', readBack: 'matchMedia("(prefers-reduced-motion: reduce)")',
    chromium: cdp('Emulation.setEmulatedMedia', ['features'], { scope: 'target' }), gecko: { primary: gpref('ui.prefersReducedMotion'), alternatives: [bidiCmd('emulation.setMediaFeaturesOverride')] },
    webkit: { primary: osUser('Reduce motion accessibility setting of the session user'), status: 'needs-probe' } },
  { field: 'theme.reducedTransparency', readBack: 'matchMedia("(prefers-reduced-transparency: reduce)")',
    chromium: { primary: cdp('Emulation.setEmulatedMedia', ['features'], { scope: 'target' }), status: 'needs-probe', evidence: [{ sot: ['theme.os-settings.win'] }] },
    gecko: gpref('ui.prefersReducedTransparency'), webkit: { primary: notApplied('prefers-reduced-transparency is not exposed in Safari'), evidence: [bcdx(['css.at-rules.media.prefers-reduced-transparency'])] } },
  { field: 'theme.invertedColors', readBack: 'matchMedia("(inverted-colors: inverted)")',
    chromium: { primary: notApplied('inverted-colors is not exposed in Chrome'), evidence: [bcdx(['css.at-rules.media.inverted-colors'])] },
    gecko: gpref('ui.invertedColors'), webkit: { primary: osUser('Invert colours accessibility setting of the session user'), status: 'needs-probe' } },
  { field: 'theme.accentColor', readBack: 'getComputedStyle with color: AccentColor; accent-color: auto rendering',
    chromium: { primary: osUser('Accent colour of the session OS user'), evidence: [{ sot: ['theme.os-settings.win', 'theme.os-settings.mac'] }] },
    gecko: { primary: osUser('Accent colour of the session OS user'), status: 'needs-probe' }, webkit: { primary: osUser('Accent colour of the session macOS user'), status: 'needs-probe' } },
  // 1.11 network
  { field: 'network.ref', readBack: 'n/a', all: notApplied('Part reference; applied through the network.* fields.') },
  { field: 'network.protocols.http2', readBack: 'performance.getEntriesByType("resource")[i].nextHopProtocol',
    chromium: swi('disable-http2'), gecko: gpref('network.http.http2.enabled'), webkit: { primary: unsupported('No Safari HTTP/2 toggle identified'), status: 'unverified' } },
  { field: 'network.protocols.http3', readBack: 'nextHopProtocol === "h3"',
    chromium: { primary: cpol('QuicAllowed'), alternatives: [swi('enable-quic'), swi('disable-quic'), swi('origin-to-force-quic-on')] }, gecko: gpref('network.http.http3.enable'),
    webkit: { primary: unsupported('No Safari HTTP/3 toggle identified'), status: 'unverified' } },
  { field: 'network.protocols.forceQuicOn', readBack: 'nextHopProtocol === "h3" on the first request to the origin',
    chromium: swi('origin-to-force-quic-on'), gecko: gpref('network.http.http3.alt-svc-mapping-for-testing'), webkit: { primary: unsupported('No equivalent identified'), status: 'unverified' } },
  { field: 'network.tls.minVersion', readBack: 'network-lab server log of the ClientHello supported_versions; handshake to a TLS 1.0/1.1-only server',
    chromium: { primary: unsupported('SSLVersionMin is supported only in Chrome 66-97 and SSLVersionMax only in 58-74 (policy YAML supported_on); the YAML also says support for the tls1 and tls1.1 values was removed in 91. At the pinned tag Chromium has no TLS-version policy; an devicelab-build patch is the remaining route.'), evidence: [{ policyRef: ['SSLVersionMin'] }] },
    gecko: gpref('security.tls.version.min', { note: 'Not settable through the Preferences enterprise policy (security.* allow-list); write it to the profile\'s user.js / prefs.js or use the SSLVersionMin Firefox policy' }), webkit: { primary: unsupported('No Safari TLS-version setting'), status: 'unverified' } },
  { field: 'network.tls.maxVersion', readBack: 'ClientHello supported_versions in the network-lab log',
    chromium: { primary: unsupported('SSLVersionMax policy ended in Chrome 74.'), evidence: [{ policyRef: ['SSLVersionMax'] }] },
    gecko: { primary: gpref('security.tls.version.max'), alternatives: [gpolicy('SSLVersionMax')] }, webkit: { primary: unsupported('No Safari TLS-version setting'), status: 'unverified' } },
  { field: 'network.tls.postQuantumKeyAgreement', readBack: 'ClientHello key_share groups in the network-lab log',
    chromium: { primary: unsupported('PostQuantumKeyAgreementEnabled was supported in Chrome 116-146 only (policy YAML); at the pinned tag there is no policy knob. Feature-flag control needs research (living track).'), evidence: [{ policyRef: ['PostQuantumKeyAgreementEnabled'] }], status: 'unverified' },
    gecko: { primary: gpref('security.tls.enable_kyber'), alternatives: [gpref('network.http.http3.enable_kyber'), gpolicy('PostQuantumKeyAgreementEnabled')] },
    webkit: { primary: unsupported('No Safari setting identified'), status: 'unverified' } },
  { field: 'network.tls.encryptedClientHello', readBack: 'network-lab server sees ECH (outer SNI = public name); https://tls-ech.dev style probe in the lab',
    chromium: cpol('EncryptedClientHelloEnabled'), gecko: gpref('network.dns.echconfig.enabled'), webkit: { primary: unsupported('No Safari setting identified'), status: 'unverified' } },
  { field: 'network.tls.cipherSuites', readBack: 'ClientHello cipher_suites in the network-lab log',
    chromium: { primary: unsupported('No cipher-suite policy was in the fetched policy subset; Chromium exposes no user cipher-suite control at the pinned tag in the files read.'), status: 'unverified' },
    gecko: gpref('security.ssl3.ecdhe_rsa_aes_128_gcm_sha256', { note: 'one security.ssl3.<suite> boolean per suite; the example shows one' }), webkit: { primary: unsupported('No Safari setting'), status: 'unverified' } },
  { field: 'network.dns.map', readBack: 'fetch to the mapped host reaches the lab server (server log); Resource Timing',
    chromium: swi('host-resolver-rules'), gecko: { primary: gpref('network.trr.uri'), alternatives: [gpref('network.trr.mode'), gpref('network.dns.forceResolve'), gpref('network.dns.localDomains')] },
    webkit: { primary: host('Resolver of the session (network namespace / hosts file on the host)'), status: 'needs-probe' } },
  { field: 'network.dns.httpsRecords', readBack: 'ECH / h3 upgrade without Alt-Svc in the lab',
    chromium: { primary: host('Network lab resolver serves HTTPS/SVCB records'), status: 'needs-probe', evidence: [{ policyRef: ['BuiltInDnsClientEnabled'] }] },
    gecko: { primary: gpref('network.dns.native_https_query') }, webkit: { primary: host('Network lab resolver'), status: 'needs-probe' } },
  { field: 'network.dns.dnsOverHttps', readBack: 'lab DoH server log',
    chromium: { primary: cpol('DnsOverHttpsMode'), alternatives: [cpol('DnsOverHttpsTemplates')] }, gecko: { primary: gpref('network.trr.mode'), alternatives: [gpref('network.trr.uri'), gpolicy('DNSOverHTTPS')] },
    webkit: { primary: osUser('System DNS settings / configuration profile of the session'), status: 'needs-probe' } },
  { field: 'network.proxy', readBack: 'lab proxy log; PAC evaluation result',
    chromium: { primary: swi('proxy-server'), alternatives: [swi('proxy-bypass-list'), swi('proxy-pac-url'), cpol('ProxySettings')] },
    gecko: { primary: gpref('network.proxy.type'), alternatives: [gpref('network.proxy.http'), gpref('network.proxy.ssl'), gpref('network.proxy.no_proxies_on'), gpref('network.proxy.autoconfig_url'), gpolicy('Proxy')], note: 'Firefox also applies a per-user-context proxy from WebDriver BiDi browser.createUserContext (ProxyPerUserContextManager.sys.mjs).' },
    webkit: { primary: osUser('System proxy settings of the session'), status: 'needs-probe' } },
  { field: 'network.trust.extraRoots', readBack: 'HTTPS fetch to a lab origin signed by the extra root succeeds',
    chromium: { primary: osUser('Session OS user certificate store (Windows/macOS) or the session NSS database (Linux)'), alternatives: [cpol('CACertificates'), cpol('CAPlatformIntegrationEnabled')], status: 'needs-probe' },
    gecko: { primary: gpolicy('Certificates', { note: 'Certificates.Install, or import into the profile cert9.db' }) }, webkit: { primary: osUser('Session user keychain with trust settings'), status: 'needs-probe' } },
  { field: 'network.trust.clientCertificates', readBack: 'lab mTLS server log shows the client certificate',
    chromium: { primary: cpol('AutoSelectCertificateForUrls'), status: 'needs-probe' }, gecko: gpref('security.default_personal_cert'), webkit: { primary: osUser('Keychain identity preference for the origin'), status: 'needs-probe' } },
  { field: 'network.trust.treatAsSecure', readBack: 'window.isSecureContext on the http: origin',
    chromium: { primary: swi('unsafely-treat-insecure-origin-as-secure'), alternatives: [cpol('OverrideSecurityRestrictionsOnInsecureOrigin')] },
    gecko: { primary: unsupported('dom.securecontext.allowlist was not found at the pinned tag (only dom.securecontext.allowlist_onions)'), status: 'unverified' }, webkit: { primary: unsupported('No equivalent identified'), status: 'unverified' } },
  ...['network.shaping.preset', 'network.shaping.custom', 'network.shaping.schedule'].map((f) => ({ field: f, readBack: 'lab throughput / RTT measurement page; Navigation Timing',
    chromium: { primary: host('Packet-level shaper around the session (netem/tbf in a per-session network namespace on Linux; WinDivert on Windows; dnctl+pf on macOS) - R8 owns the shaper'), alternatives: [cdp('Network.emulateNetworkConditions', ['offline', 'latency', 'downloadThroughput', 'uploadThroughput'], { scope: 'target' })], evidence: [{ doc: 'netem' }], status: 'needs-probe' },
    gecko: { primary: host('Packet-level shaper around the session (R8)'), alternatives: [bidiCmd('emulation.setNetworkConditions')], evidence: [{ doc: 'netem' }], status: 'needs-probe' },
    webkit: { primary: host('Packet-level shaper around the session (R8)'), evidence: [{ doc: 'netem' }], status: 'needs-probe' } })),
  // 1.12 permissions
  { field: 'permissions.<name>', readBack: PERM_READ,
    chromium: cdp('Browser.setPermission', ['permission', 'setting', 'origin', 'browserContextId'], { scope: 'browser-context' }),
    gecko: { primary: bidiCmd('permissions.setPermission'), alternatives: [mar('Permissions:SetPermission'), gpolicy('Permissions')] },
    webkit: { primary: wka('setSessionPermissions'), status: 'needs-probe' } },
  { field: 'permissions.prompts', readBack: 'permission prompt outcome seen by the page (promise resolution)',
    chromium: { primary: cdp('Browser.setPermission', ['permission', 'setting'], { scope: 'browser-context', note: 'prompts are avoided by pre-setting state; answering a live prompt needs a probe' }), status: 'needs-probe' },
    gecko: { primary: bidiCmd('permissions.setPermission'), status: 'needs-probe' }, webkit: { primary: wka('setSessionPermissions'), status: 'needs-probe' } },
  // 1.13 devices
  ...['devices.cameras', 'devices.microphones', 'devices.speakers'].map((f) => ({ field: f, readBack: 'navigator.mediaDevices.enumerateDevices() labels after permission; getUserMedia frames',
    chromium: { primary: host('OS-level virtual devices fed from media files (v4l2loopback/PipeWire, Media Foundation virtual camera, CoreMediaIO extension)'), alternatives: [swi('use-fake-device-for-media-stream')], status: 'needs-probe' },
    gecko: { primary: host('OS-level virtual devices'), alternatives: [gpref('media.navigator.streams.fake')], status: 'needs-probe' }, webkit: { primary: host('OS-level virtual devices'), status: 'needs-probe' } })),
  { field: 'devices.authenticators', readBack: 'navigator.credentials.create/get against the virtual authenticator',
    chromium: cdp('WebAuthn.addVirtualAuthenticator', ['options'], { scope: 'target' }), gecko: mar('WebAuthn:AddVirtualAuthenticator'), webkit: { primary: wka('addVirtualAuthenticator'), status: 'needs-probe' } },
  { field: 'devices.sensors', readBack: 'new Accelerometer() etc. readings; DeviceOrientationEvent',
    chromium: { primary: cdp('Emulation.setSensorOverrideEnabled', ['enabled', 'type'], { scope: 'target' }), alternatives: [cdp('Emulation.setSensorOverrideReadings', ['type', 'reading'], { scope: 'target' })] },
    gecko: { primary: notApplied('Generic Sensor API is not exposed in Firefox and Marionette has no sensor commands'), evidence: [bcdx(['api.Accelerometer'])] },
    webkit: { primary: notApplied('Generic Sensor API is not exposed in Safari'), evidence: [bcdx(['api.Accelerometer'])] } },
  { field: 'devices.gamepads', readBack: 'navigator.getGamepads() id, mapping, axes, buttons',
    all: { primary: host('OS-level virtual HID gamepads with the real controller IDs'), status: 'needs-probe', evidence: [bcdx(['api.Gamepad'])] } },
  { field: 'devices.bluetooth', readBack: 'navigator.bluetooth.requestDevice() result',
    chromium: { primary: bidiCmd('bluetooth.simulateAdapter'), alternatives: [bidiCmd('bluetooth.simulatePreconnectedPeripheral')] },
    gecko: { primary: notApplied('Web Bluetooth is not exposed in Firefox'), evidence: [bcdx(['api.Bluetooth'])] }, webkit: { primary: notApplied('Web Bluetooth is not exposed in Safari'), evidence: [bcdx(['api.Bluetooth'])] } },
  { field: 'devices.usb', readBack: 'navigator.usb.getDevices() after a grant',
    chromium: { primary: host('USB/IP-attached emulated device on the host'), status: 'needs-probe' },
    gecko: { primary: notApplied('WebUSB is not exposed in Firefox'), evidence: [bcdx(['api.USB'])] }, webkit: { primary: notApplied('WebUSB is not exposed in Safari'), evidence: [bcdx(['api.USB'])] } },
  { field: 'devices.serial', readBack: 'navigator.serial.getPorts()',
    chromium: { primary: host('USB CDC-ACM device attached over USB/IP'), status: 'needs-probe' },
    gecko: { primary: host('USB CDC-ACM device attached over USB/IP (BCD lists Web Serial in Firefox 151+)'), status: 'needs-probe', evidence: [bcdx(['api.Serial'])] },
    webkit: { primary: notApplied('Web Serial is not exposed in Safari'), evidence: [bcdx(['api.Serial'])] } },
  { field: 'devices.hid', readBack: 'navigator.hid.getDevices()',
    chromium: { primary: host('OS-level virtual HID device'), status: 'needs-probe' },
    gecko: { primary: notApplied('WebHID is not exposed in Firefox'), evidence: [bcdx(['api.HID'])] }, webkit: { primary: notApplied('WebHID is not exposed in Safari'), evidence: [bcdx(['api.HID'])] } },
  { field: 'devices.nfc', readBack: 'new NDEFReader().scan() on Android',
    all: { primary: unsupported('Web NFC is Chrome-on-Android only; BCD marks desktop browsers unsupported'), status: 'needs-device', evidence: [bcdx(['api.NDEFReader'])] } },
  { field: 'devices.xr', readBack: 'navigator.xr.isSessionSupported()',
    chromium: { primary: host('WebXR Test API simulated devices (test-only API)'), status: 'needs-probe', evidence: [bcdx(['api.XRSystem'])] },
    gecko: { primary: notApplied('WebXR is not exposed in Firefox'), evidence: [bcdx(['api.XRSystem'])] }, webkit: { primary: notApplied('WebXR is not exposed in Safari on macOS per BCD'), evidence: [bcdx(['api.XRSystem'])] } },
  { field: 'devices.battery', readBack: 'navigator.getBattery() level, charging, chargingTime, dischargingTime',
    chromium: build(['battery.win', 'battery.linux', 'battery.mac', 'battery.service', 'blink.battery']),
    gecko: { primary: notApplied('navigator.getBattery was removed from Firefox web content in 52'), evidence: [bcdx(['api.Navigator.getBattery'])] },
    webkit: { primary: notApplied('navigator.getBattery is not exposed in Safari'), evidence: [bcdx(['api.Navigator.getBattery'])] } },
  { field: 'devices.geolocation', readBack: 'navigator.geolocation.getCurrentPosition() coords',
    chromium: cdp('Emulation.setGeolocationOverride', ['latitude', 'longitude', 'accuracy'], { scope: 'target' }), gecko: bidiCmd('emulation.setGeolocationOverride'),
    webkit: { primary: unsupported('No geolocation override in Automation.json; macOS location services of the host'), status: 'needs-probe' } },
  // 1.14 performance
  { field: 'performance.cpuThrottle', readBack: 'calibration benchmark (Speedometer subset) within tolerance of the target CPU',
    chromium: { primary: rc(['linux.cgroup2.cpu.max', 'windows.job.cpu-rate']), alternatives: [cdp('Emulation.setCPUThrottlingRate', ['rate'], { scope: 'target' })] },
    gecko: rc(['linux.cgroup2.cpu.max', 'windows.job.cpu-rate']), webkit: { primary: rc(['macos.taskpolicy']), status: 'needs-probe', note: 'No CPU quota on macOS; QoS clamp only, so calibration relies on host selection.' } },
  { field: 'performance.clock', readBack: 'performance.now() / Date.now() advance under virtual time',
    chromium: cdp('Emulation.setVirtualTimePolicy', ['policy', 'budget'], { scope: 'target' }),
    gecko: { primary: unsupported('No virtual-time control in Firefox BiDi or Marionette at the pinned tag'), status: 'unverified' }, webkit: { primary: unsupported('No virtual-time control in WebKit automation'), status: 'unverified' } },
  { field: 'performance.refreshRate', readBack: 'requestAnimationFrame interval',
    chromium: { primary: host('Host display refresh rate'), alternatives: [cdp('HeadlessExperimental.beginFrame', ['frameTimeTicks', 'interval'], { scope: 'target', note: 'headless only' })], status: 'needs-probe' },
    gecko: { primary: host('Host display refresh rate'), status: 'needs-probe' }, webkit: { primary: host('Host display refresh rate'), status: 'needs-probe' } },
  { field: 'performance.gpuClock', readBack: 'nvidia-smi -q -d CLOCK on the host',
    all: { primary: host('Vendor clock locking on the host (nvidia-smi --lock-gpu-clocks; rocm-smi)'), evidence: [{ doc: 'nvsmi' }], status: 'needs-probe' } },
  // 1.15 automation
  { field: 'automation.protocol', readBack: 'applied report',
    chromium: { primary: swi('remote-debugging-pipe'), alternatives: [swi('remote-debugging-port')] },
    gecko: { primary: bidiCmd('session.subscribe', [], { note: 'WebDriver BiDi over Firefox\'s Remote Agent' }) },
    webkit: { primary: wdc('/session/$sessionId/window', { note: 'safaridriver (WebDriver classic); WebKit\'s BiDi is declared behind ENABLE(WEBDRIVER_BIDI) at the pinned WebKit tag' }), status: 'needs-probe' } },
  { field: 'automation.sessionBehaviour', readBack: 'navigator.webdriver; background timer throttling probe; bfcache probe (pageshow persisted); popup probe',
    chromium: { primary: cdp('Emulation.setAutomationOverride', ['enabled'], { scope: 'target' }), alternatives: [swi('enable-automation'), swi('disable-background-timer-throttling'), swi('disable-renderer-backgrounding'), swi('disable-backgrounding-occluded-windows'), swi('disable-back-forward-cache'), swi('disable-popup-blocking'), swi('disable-component-update'), swi('disable-field-trial-config'), swi('force-color-profile')], note: '"ordinary" leaves these switches out; Emulation.setAutomationOverride(false) is the CDP hook for navigator.webdriver. Whether the infobar and navigator.webdriver stay off with remote debugging alone needs the realm-reach/indicator probe.', status: 'needs-probe' },
    gecko: { primary: unsupported('navigator.webdriver is set while the Remote Agent is active; no pref to suppress it was verified this pass'), status: 'needs-probe' },
    webkit: { primary: unsupported('Safari shows its automation UI and navigator.webdriver under safaridriver; no suppression verified'), status: 'needs-probe' } },
  { field: 'automation.variations', readBack: 'chrome://version variations list; feature state probe',
    chromium: { primary: swi('variations-test-seed-path'), alternatives: [cpol('ChromeVariations'), swi('force-fieldtrials'), swi('enable-features'), swi('disable-features')] },
    gecko: notApplied('Chromium-only (Firefox uses Nimbus/Normandy, out of scope here).'), webkit: notApplied('Chromium-only.') },
  { field: 'automation.variationsSeed', readBack: 'chrome://version variations list',
    chromium: swi('variations-test-seed-path'), gecko: notApplied('Chromium-only.'), webkit: notApplied('Chromium-only.') },
  ...['automation.agentSignature.enabled', 'automation.agentSignature.keyRef', 'automation.agentSignature.signatureAgent'].map((f) => ({ field: f, readBack: 'lab server verifies Signature / Signature-Input / Signature-Agent headers',
    chromium: { primary: cdp('Fetch.continueRequest', ['requestId', 'headers'], { scope: 'target', note: 'after Fetch.enable with patterns; Fetch.requestPaused gives the request to sign' }) },
    gecko: { primary: bidiCmd('network.continueRequest', [], { note: 'after network.addIntercept beforeRequestSent' }) },
    webkit: { primary: unsupported('No request interception in safaridriver; signing would have to happen in the network lab proxy'), status: 'needs-probe' } })),
];

// ---------- resolution ----------
const cdpIdx = new Map(cdpV.records.map((r) => [r.id, r]));
const cdpAllIdx = new Map();
for (const d of cdpAll.records) for (const c of d.commands) cdpAllIdx.set(`${d.domain}.${c.name}`, { d, c });
const swIdx = new Map(sw.records.filter((r) => r.kind === 'switch').map((r) => [r.switch, r]));
const polIdx = new Map(pol.records.map((r) => [r.id, r]));
const gpolIdx = new Map(gpol.records.map((r) => [r.id, r]));
const bidiIdx = new Map(bidi.records.map((r) => [r.id, r]));
const sotIdx = new Map(sot.records.map((r) => [r.id, r]));
const resIdx = new Map(res.records.map((r) => [r.id, r]));
const marIdx = new Map(bidi.firefoxMarionetteCommands.commands.map((c) => [c.command, c]));
const wkaIdx = new Map(bidi.webkit.automationProtocol.commands.map((c) => [c.name, c]));
const wdcIdx = new Map(bidi.webkit.classicCommands.commands.map((c) => [c.uriTemplate, c]));
const latestMajor = Object.keys(cdpV.sampledVersions).map(Number).sort((a, b) => a - b);
const PIN_MAJOR = CR.split('.')[0];

const src = (repo, p, rev, lines) => ({ kind: 'source', repo, path: p, revision: rev, ...(lines ? { lines: String(lines) } : {}), checked: CHECKED });
const problems = [];

function resolve(m, family) {
  const out = { mech: { ...m }, sources: [], ok: true };
  const fail = (why) => { out.ok = false; out.mech.unresolved = why; problems.push(`${family} ${m.kind} ${m.command || m.switch || m.policy || m.pref || m.uriTemplate || ''}: ${why}`); };
  switch (m.kind) {
    case 'cdp': {
      const r = cdpIdx.get(m.command);
      if (r) {
        out.mech.since = r.since; out.mech.versionRange = { from: r.since, to: r.removedAfter ?? null, basis: `CDP PDL at sampled tags ${latestMajor.join(', ')}` };
        out.mech.experimental = r.experimentalIn.includes(PIN_MAJOR); out.mech.deprecated = r.deprecatedIn.includes(PIN_MAJOR);
        if (!r.presentIn.includes(PIN_MAJOR)) fail(`absent at pinned ${PIN_MAJOR}`);
        const names = new Set(r.parameters.map((p) => p.name));
        const bad = (m.params || []).filter((p) => !names.has(p));
        if (bad.length) fail(`unknown params ${bad.join(',')}`);
        out.mech.paramsSince = Object.fromEntries((m.params || []).filter((p) => names.has(p)).map((p) => [p, r.parameters.find((x) => x.name === p).firstSeen]));
        out.sources.push(...r.sources);
      } else if (cdpAllIdx.has(m.command)) {
        const { d, c } = cdpAllIdx.get(m.command);
        out.mech.experimental = c.experimental; out.mech.versionRange = { from: null, to: null, basis: `present in devtools-protocol ${cdpAll.revision}; domain outside the per-version table` };
        const bad = (m.params || []).filter((p) => !c.parameters.some((x) => x.name === p)); if (bad.length) fail(`unknown params ${bad.join(',')}`);
        out.sources.push(...d.sources);
      } else fail('command not found');
      out.mech.scope ||= 'target'; out.mech.live = true;
      break;
    }
    case 'switch': {
      const r = swIdx.get(m.switch);
      if (!r) { fail('switch not found at pinned tag'); break; }
      out.mech.switch = `--${m.switch}`; out.mech.constant = r.constant; out.mech.scope = 'browser'; out.mech.live = false;
      out.mech.versionRange = { from: null, to: null, checkedAt: [PIN_MAJOR], basis: 'switch constant present at the pinned tag; first version not extracted' };
      out.sources.push(...r.sources); break;
    }
    case 'policy': {
      const r = polIdx.get(m.policy);
      if (!r) { fail('policy not in fetched subset'); break; }
      const desk = r.supportedOn.find((s) => s.platform === 'chrome.*') || r.supportedOn.find((s) => /^chrome\./.test(s.platform || ''));
      out.mech.since = desk?.since ?? null; out.mech.versionRange = { from: desk?.since ?? null, to: desk?.until ?? null, platforms: r.supportedOn.map((s) => s.platform).filter(Boolean), basis: 'policy YAML supported_on' };
      out.mech.scope = r.scope; out.mech.live = r.dynamicRefresh; out.mech.deprecated = r.deprecated;
      if (!r.supportedAtPinnedTag) fail(`not supported at the pinned tag (supported_on ends ${desk?.until})`);
      out.sources.push(...r.sources); break;
    }
    case 'edge-policy': {
      const r = r2EdgeIdx.get(m.policy);
      if (!r) { fail('Edge policy not in research/browsers/edge-policies.json (R2)'); break; }
      out.mech.since = r.windowsSince ?? null; out.mech.versionRange = { from: r.windowsSince ?? null, to: null, basis: `Edge policy docs via R2 edge-policies.json: ${r.supportedOn}` };
      out.mech.scope = 'browser'; out.mech.live = null; out.mech.appliesTo = 'Microsoft Edge only'; out.mech.crossRef = 'research/browsers/edge-policies.json (R2)';
      out.sources.push(...r.sources); break;
    }
    case 'chromium-pref': {
      const r = chromiumPref(m.pref);
      if (!r.found) { fail('pref name not found in the fetched pref_names files'); break; }
      out.mech.scope = 'profile'; out.mech.live = false; out.mech.applied = 'written to the session profile Preferences file before launch';
      out.mech.versionRange = { from: null, to: null, checkedAt: [PIN_MAJOR], basis: 'pref name constant present at the pinned tag' };
      out.sources.push(src('chromium/src', r.file, CR, r.line)); break;
    }
    case 'devicelab-build': {
      const locs = m.sourceOfTruth.map((id) => sotIdx.get(id));
      if (locs.some((l) => !l || l.status !== 'verified')) fail('source-of-truth location missing or unverified');
      out.mech.scope = 'browser'; out.mech.live = false; out.mech.applied = 'config file read at the origin points; applies to every realm';
      out.mech.versionRange = { from: null, to: null, checkedAt: [PIN_MAJOR], basis: 'code locations verified at the pinned tag; the patch is rebased per release' };
      for (const l of locs.filter(Boolean)) out.sources.push(...l.sources); break;
    }
    case 'bidi': {
      const r = bidiIdx.get(m.command);
      const fam = family === 'gecko' ? 'firefox' : family === 'chromium' ? 'chromium' : 'webkit';
      const st = r?.[fam];
      if (!r || st === 'absent' || st === 'unsupported') { fail(`BiDi ${m.command} ${st || 'not found'} for ${fam}`); if (r) out.sources.push(...r.sources); break; }
      out.mech.support = st; out.mech.scope = m.scope || 'context'; out.mech.live = true;
      out.mech.versionRange = { from: null, to: null, checkedAt: [family === 'gecko' ? FX : CR], basis: family === 'chromium' ? `chromium-bidi ${bidi.chromiumBidi.version} vendored at the pinned tag` : 'root BiDi module at the pinned tag' };
      out.sources.push(...r.sources); break;
    }
    case 'gecko-pref': {
      const r = geckoPref(m.pref);
      if (!r.found) { fail('pref not found in StaticPrefList.yaml, all.js, firefox.js, nsXPLookAndFeel.cpp or the code files read'); break; }
      out.mech.scope = 'profile'; out.mech.live = r.live; if (r.mirror) out.mech.mirror = r.mirror; if (r.codeOnly) out.mech.noDefault = true;
      out.mech.applied = 'user.js / prefs.js in the session profile (or the Preferences policy where its allow-list permits)';
      out.mech.versionRange = { from: null, to: null, checkedAt: [FX], basis: 'pref present at the pinned tag' };
      const r2 = r2GeckoIdx.get(m.pref);
      if (r2) { out.mech.default = r2.effective?.['release-windows-x64']?.value ?? null; out.mech.crossRef = 'research/browsers/gecko-prefs.json (R2)'; }
      out.sources.push(src('mozilla-firefox/firefox', r.file, FX, r.line)); break;
    }
    case 'gecko-policy': {
      const r = gpolIdx.get(m.policy);
      if (!r) { fail('Firefox policy not found'); break; }
      out.mech.since = r.since; out.mech.versionRange = { from: r.since, to: r.removedIn ?? null, basis: 'policies-schema.json x-compatibility' };
      out.mech.scope = 'browser'; out.mech.live = r.restartRequired === false ? true : r.restartRequired === true ? false : null;
      out.sources.push(...r.sources); break;
    }
    case 'marionette': {
      const r = marIdx.get(m.command);
      if (!r) { fail('Marionette command not found'); break; }
      out.mech.scope = 'session'; out.mech.live = true; out.mech.versionRange = { from: null, to: null, checkedAt: [FX] };
      out.sources.push(src('mozilla-firefox/firefox', bidi.firefoxMarionetteCommands.path, FX, r.line)); break;
    }
    case 'webkit-automation': {
      const r = wkaIdx.get(m.command);
      if (!r) { fail('Automation.json command not found'); break; }
      out.mech.scope = 'session'; out.mech.live = true; out.mech.versionRange = { from: null, to: null, checkedAt: [bidi.webkit.revision], basis: 'declared at the pinned WebKit tag (Safari 27.2 branch); Safari 27.3 support needs a probe' };
      out.sources.push(src('WebKit/WebKit', bidi.webkit.automationProtocol.path, bidi.webkit.revision, r.line)); break;
    }
    case 'webdriver-classic': {
      const r = wdcIdx.get(m.uriTemplate);
      if (!r) { fail('WebDriver endpoint not in WebKit WebDriverService.cpp'); break; }
      out.mech.scope = 'session'; out.mech.live = true; out.mech.versionRange = { from: null, to: null, checkedAt: [bidi.webkit.revision] };
      out.sources.push(src('WebKit/WebKit', bidi.webkit.classicCommands.path, bidi.webkit.revision, r.line)); break;
    }
    case 'resource-control': {
      const rs = m.controls.map((id) => resIdx.get(id));
      if (rs.some((r) => !r)) { fail('resource-control record missing'); break; }
      out.mech.scope = 'session'; out.mech.live = rs.every((r) => r.live);
      for (const r of rs) out.sources.push(...r.sources); break;
    }
    default: out.mech.scope ||= m.kind === 'os-user' ? 'os-user' : m.kind === 'host' ? 'host' : null;
  }
  return out;
}

function bcdSources(paths, family) {
  const b = family === 'chromium' ? 'chrome' : family === 'gecko' ? 'firefox' : 'safari';
  const pinned = family === 'chromium' ? PIN_MAJOR : family === 'gecko' ? FX.match(/FIREFOX_(\d+)/)[1] : SAFARI_CURRENT;
  const exposure = {};
  for (const p of paths) {
    const s = p.split('.').reduce((o, k) => o?.[k], bcd)?.__compat?.support?.[b];
    const st = [].concat(s || [])[0] || {};
    const added = st.version_added; const removed = st.version_removed;
    exposure[p] = { versionAdded: added ?? null, ...(removed ? { versionRemoved: removed } : {}), exposedAtPinned: !!added && added !== 'preview' && (!removed || Number(removed) > Number(pinned)) };
  }
  return { exposure, source: { kind: 'dataset', name: '@mdn/browser-compat-data', version: BCD_VERSION, url: `https://github.com/mdn/browser-compat-data/tree/v${BCD_VERSION}`, retrieved: CHECKED } };
}

const ABSENCE = {
  chromium: [{ what: 'CDP (every domain, devtools-protocol npm)', source: { kind: 'dataset', name: 'devtools-protocol (npm)', version: cdpAll.revision.replace('devtools-protocol@', ''), url: `https://github.com/ChromeDevTools/devtools-protocol/tree/v${cdpAll.revision.replace('devtools-protocol@', '')}/pdl`, retrieved: CHECKED } },
    { what: 'chromium-bidi CommandProcessor', source: src('chromium/src', 'third_party/chromium-bidi/src/bidiMapper/CommandProcessor.ts', CR) }],
  gecko: [{ what: 'Firefox root BiDi modules (jar.mn)', source: src('mozilla-firefox/firefox', 'remote/webdriver-bidi/jar.mn', FX) },
    { what: 'Marionette command map', source: src('mozilla-firefox/firefox', bidi.firefoxMarionetteCommands.path, FX) }],
  webkit: [{ what: 'WebKit Automation.json', source: src('WebKit/WebKit', bidi.webkit.automationProtocol.path, bidi.webkit.revision) },
    { what: 'WebKit WebDriverService.cpp command table', source: src('WebKit/WebKit', bidi.webkit.classicCommands.path, bidi.webkit.revision) },
    { what: 'WebKit BiDi protocol JSON', source: src('WebKit/WebKit', 'Source/WebKit/DerivedSources-input.xcfilelist', bidi.webkit.revision) }],
};
const records = [];
for (const entry of T) {
  for (const family of ['chromium', 'gecko', 'webkit']) {
    let spec = entry[family] ?? entry.all;
    if (!spec) throw new Error(`no ${family} entry for ${entry.field}`);
    if (spec.kind) spec = { primary: spec };
    const prim = resolve(spec.primary, family);
    const alts = (spec.alternatives || []).map((a) => resolve(a, family));
    const sources = [...prim.sources, ...alts.flatMap((a) => a.sources)];
    const extra = {};
    for (const ev of spec.evidence || []) {
      if (ev.sot) for (const id of ev.sot) { const l = sotIdx.get(id); if (l) sources.push(...l.sources); }
      if (ev.policyRef) for (const id of ev.policyRef) { const p = polIdx.get(id); if (p) { sources.push(...p.sources); extra.policyHistory = { ...(extra.policyHistory || {}), [id]: p.supportedOn.filter((s) => s.platform === 'chrome.*') }; } }
      if (ev.bcd) { const b = bcdSources(ev.bcd, family); sources.push(b.source); extra.apiExposure = b.exposure; }
      if (ev.geckoCode) { const f = GECKO_FILES.find((g) => g.p === ev.geckoCode.file); const line = f && findLine(f.text, new RegExp(ev.geckoCode.re)); if (line) sources.push(src('mozilla-firefox/firefox', ev.geckoCode.file, FX, line)); }
      if (ev.doc && docText[ev.doc]) sources.push({ kind: 'vendor-doc', url: DOCS[ev.doc], retrieved: CHECKED });
    }
    // de-duplicate sources
    const seen = new Set();
    const uniq = sources.filter((s) => { const k = JSON.stringify(s); if (seen.has(k)) return false; seen.add(k); return true; });
    const kind = spec.primary.kind;
    let status = spec.status || (kind === 'not-applied' ? 'not-applied' : kind === 'unsupported' ? 'unsupported' : (kind === 'host' || kind === 'os-user') ? 'needs-probe' : 'documented');
    if (!prim.ok && status !== 'not-applied') status = 'unverified';
    let absenceCheckedIn;
    if (!uniq.length && kind !== 'not-applied') {
      // No positive source: cite the automation surfaces that were searched and contain no
      // command for this field, so the "no browser mechanism" part of the claim is checkable.
      absenceCheckedIn = ABSENCE[family].map((a) => a.what);
      uniq.push(...ABSENCE[family].map((a) => a.source));
      if (status === 'documented') status = 'unverified';
    }
    records.push({
      field: entry.field, family,
      mechanism: prim.mech,
      ...(alts.length ? { alternatives: alts.map((a) => a.mech) } : {}),
      readBack: entry.readBack,
      status,
      ...(spec.note ? { notes: spec.note } : {}),
      ...(absenceCheckedIn ? { absenceCheckedIn } : {}),
      ...extra,
      sources: uniq.length ? uniq : [{ kind: 'dataset', name: 'not applied: profile metadata or acquisition field (plans/03-profiles-and-data.md section 1)', retrieved: CHECKED }],
      review: 'draft',
    });
  }
}
records.sort((a, b) => (a.field + a.family).localeCompare(b.field + b.family));
const counts = {};
for (const r of records) counts[r.status] = (counts[r.status] || 0) + 1;
const out = {
  collector: COLLECTOR, revision: `chromium ${CR}; firefox ${FX}; webkit ${bidi.webkit.revision}; safari current per BCD ${BCD_VERSION}: ${SAFARI_CURRENT}`, generated: CHECKED,
  families: { chromium: `Chrome/Edge/Brave on Chromium ${PIN_MAJOR} (pinned ${CR})`, gecko: `Firefox ${pins.browsers.firefox.stable} (${FX})`, webkit: `Safari ${SAFARI_CURRENT} (BCD current); source at ${bidi.webkit.revision} (27.2 branch, pins.json)` },
  statusLegend: { documented: 'mechanism found at the pinned revision in source or spec', 'needs-probe': 'mechanism identified, effect or scope must be observed', 'needs-device': 'needs a mobile device or simulator', unverified: 'mechanism named but not confirmed in a fetched source', unsupported: 'no mechanism exists at the pinned revision', 'not-applied': 'field is not applied to the browser (metadata, acquisition, or API not exposed)' },
  counts, fieldCount: T.length,
  unresolvedReferences: problems.sort(),
  records,
};
await writeFile(path.join(RESEARCH, 'emulation-support.json'), stableStringify(out));

// table
let md = `# Emulation support table (generated by tools/collectors/emulation-support, ${CHECKED})\n\nOne row per profile field; each cell is the primary mechanism and status for the family. Details, alternatives, version ranges and sources are in research/emulation-support.json.\n\n| field | chromium | gecko | webkit |\n|---|---|---|---|\n`;
const cellOf = (r) => { const m = r.mechanism; const what = m.command || m.switch || m.policy || m.pref || m.uriTemplate || (m.sourceOfTruth ? 'devicelab build' : m.controls ? m.controls.join(', ') : m.kind); return `${m.kind}: \`${what}\` (${r.status})`.replace(/\|/g, '/'); };
for (const e of T) {
  const row = ['chromium', 'gecko', 'webkit'].map((f) => cellOf(records.find((r) => r.field === e.field && r.family === f)));
  md += `| ${e.field} | ${row.join(' | ')} |\n`;
}
await writeFile(path.join(RESEARCH, 'emulation', 'emulation-support-table.md'), md);
console.log(`emulation-support: ${records.length} records for ${T.length} fields`, counts);
if (problems.length) console.log('unresolved:\n  ' + problems.join('\n  '));
