// Hand-maintained classification of every default switch, feature, argument, environment variable
// and preference the automation-defaults collector finds. Each entry gives the class and, where the
// Chromium definition is missing or does not say enough, an effect line with its own source.
// Classes: page-behaviour | automation-indicator | profile-hygiene | diagnostics.

const D = '2026-12-20';
const CR = '159.0.8154.112';
const FLAGS_DOC = { kind: 'vendor-doc', url: 'https://github.com/GoogleChrome/chrome-launcher/blob/main/docs/chrome-flags-for-tools.md', retrieved: D };
const FF_CLI = { kind: 'vendor-doc', url: 'https://wiki.mozilla.org/Firefox/CommandLineOptions', retrieved: D };
const cr = (path, lines) => ({ kind: 'source', repo: 'chromium/src', path, revision: CR, lines: String(lines), checked: D });
const ff = (path, lines) => ({ kind: 'source', repo: 'mozilla-firefox/firefox', path, revision: 'FIREFOX_162_0_1_RELEASE', lines: String(lines), checked: D });
const RUNTIME_FEATURES = cr('content/child/runtime_features.cc', '338-347,388-403');
const INFOBAR = cr('chrome/browser/ui/startup/infobar_utils.cc', '75-87,96-99,182-206,226-231');

export const SWITCHES = {
  '--allow-pre-commit-input': { class: 'page-behaviour' },
  '--auto-open-devtools-for-tabs': { class: 'diagnostics' },
  '--blink-settings': {
    class: 'page-behaviour',
    effect: 'Sets Blink settings by name. Playwright passes primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4 in headless mode; in ui/base/pointer/pointer_device.h 2 is HOVER_TYPE_HOVER and 4 is POINTER_TYPE_FINE, the values the hover/pointer media features report.',
    sources: [cr('third_party/blink/common/switches.cc', '20-24'), cr('ui/base/pointer/pointer_device.h', '52-70')],
  },
  '--disable-back-forward-cache': { class: 'page-behaviour' },
  '--disable-background-networking': { class: 'profile-hygiene' },
  '--disable-background-timer-throttling': {
    class: 'page-behaviour',
    effect: 'Disables task throttling of timer tasks from background pages; content/child/runtime_features.cc maps the switch to EnableTimerThrottlingForBackgroundTabs(false) in the renderer.',
    sources: [RUNTIME_FEATURES],
  },
  '--disable-backgrounding-occluded-windows': { class: 'page-behaviour' },
  '--disable-breakpad': { class: 'diagnostics' },
  '--disable-client-side-phishing-detection': { class: 'profile-hygiene', effect: '"Disables client-side phishing detection" (chrome-flags-for-tools.md). Definition not found in the Chromium switch files searched at 159.0.8154.112.', sources: [FLAGS_DOC] },
  '--disable-component-extensions-with-background-pages': { class: 'profile-hygiene' },
  '--disable-component-update': { class: 'profile-hygiene', alsoAffects: ['page-behaviour'], effect: 'Components listed at chrome://components/ are not updated after startup (chrome-flags-for-tools.md); the Chromium definition at chrome/common/chrome_switches.h carries no comment. Component data includes lists the network stack uses; the page-visible effect is a probe item for ordinary-vs-automated.', sources: [FLAGS_DOC] },
  '--disable-crash-reporter': { class: 'diagnostics' },
  '--disable-default-apps': { class: 'profile-hygiene' },
  '--disable-dev-shm-usage': { class: 'profile-hygiene' },
  '--disable-edgeupdater': { class: 'profile-hygiene', notInChromium: true },
  '--disable-extensions': { class: 'profile-hygiene' },
  '--disable-features': { class: 'page-behaviour', effect: 'Container switch: comma-separated list of base::Feature names to disable. Each listed feature has its own record (kind "feature").' },
  '--enable-features': { class: 'page-behaviour', effect: 'Container switch: comma-separated list of base::Feature names to enable. Each listed feature has its own record (kind "feature").' },
  '--disable-field-trial-config': {
    class: 'page-behaviour',
    effect: 'Disables the field-trial testing configuration (testing/variations/fieldtrial_testing_config.json), which Chromium developer builds and Chrome for Testing apply by default and branded Chrome does not; feature states then follow compiled defaults plus explicit switches.',
    sources: [cr('components/variations/variations_switches.cc', '11'), cr('testing/variations/README.md', '6-25')],
  },
  '--disable-hang-monitor': { class: 'diagnostics', effect: '"Suppresses hang monitor dialogs in renderer processes" (chrome-flags-for-tools.md). Definition not found in the Chromium switch files searched.', sources: [FLAGS_DOC] },
  '--disable-infobars': { class: 'automation-indicator', effect: 'Playwright comment: disables the Chrome for Testing infobar shown in persistent contexts; ignored by Chromium, Chrome and Edge. chrome-flags-for-tools.md lists --disable-infobars under "Removed flags" (May 2019). Definition not found in the Chromium switch files searched.', sources: [FLAGS_DOC] },
  '--disable-ipc-flooding-protection': { class: 'page-behaviour' },
  '--disable-popup-blocking': { class: 'page-behaviour' },
  '--disable-prompt-on-repost': { class: 'page-behaviour' },
  '--disable-renderer-backgrounding': { class: 'page-behaviour' },
  '--disable-search-engine-choice-screen': { class: 'profile-hygiene' },
  '--disable-stack-profiler': { class: 'diagnostics' },
  '--disable-sync': { class: 'profile-hygiene' },
  '--disable-updater-scheduler': { class: 'profile-hygiene' },
  '--do-not-de-elevate': { class: 'profile-hygiene' },
  '--edge-skip-compat-layer-relaunch': { class: 'profile-hygiene', notInChromium: true },
  '--enable-automation': {
    class: 'automation-indicator',
    alsoAffects: ['page-behaviour'],
    effect: 'Enables the AutomationControlled runtime feature in renderers (navigator.webdriver returns true) and, unless policy CommandLineFlagSecurityWarningsEnabled is managed false, shows the "controlled by automated test software" infobar; it also suppresses the session-restore/default-browser style startup infobars.',
    sources: [RUNTIME_FEATURES, INFOBAR, cr('third_party/blink/renderer/core/frame/navigator.cc', '81-88'), cr('content/browser/renderer_host/render_process_host_impl.cc', '3936,3982')],
  },
  '--enable-unsafe-swiftshader': { class: 'page-behaviour' },
  '--export-tagged-pdf': { class: 'diagnostics', effect: 'Affects PDF export (page.pdf) only; not listed in chrome-flags-for-tools.md and not found in the Chromium switch files searched. Effect line pending a definition lookup.' },
  '--force-color-profile': { class: 'page-behaviour' },
  '--generate-pdf-document-outline': { class: 'diagnostics', effect: 'Affects PDF export (page.pdf) only; definition not found in the Chromium switch files searched. Effect line pending a definition lookup.' },
  '--headless': {
    class: 'automation-indicator',
    alsoAffects: ['page-behaviour'],
    effect: 'Enables headless mode. content/child/runtime_features.cc maps --headless to AutomationControlled (navigator.webdriver true) in any renderer whose command line carries it; chrome-headless-shell appends --headless=old to every child process. Since Chrome 132 the Chrome binary runs only the new headless mode; the old one ships as chrome-headless-shell.',
    sources: [RUNTIME_FEATURES, cr('headless/lib/browser/headless_content_browser_client.cc', '303-311'), { kind: 'vendor-doc', url: 'https://developer.chrome.com/docs/chromium/headless', retrieved: D }],
  },
  '--hide-scrollbars': { class: 'page-behaviour' },
  '--host-resolver-rules': { class: 'profile-hygiene', effect: 'Host-resolver mapping; Playwright adds "MAP * ~NOTFOUND , EXCLUDE <proxy host>" only for a SOCKS proxy without a local SOCKS port, so name resolution happens at the proxy.' },
  '--log-level': { class: 'diagnostics' },
  '--metrics-recording-only': { class: 'diagnostics' },
  '--mute-audio': { class: 'page-behaviour', effect: 'Mutes audio sent to the audio device (media/base/media_switches.cc). Whether any page-visible audio API state changes is a probe item.' },
  '--no-default-browser-check': { class: 'profile-hygiene' },
  '--no-first-run': { class: 'profile-hygiene' },
  '--no-sandbox': { class: 'profile-hygiene' },
  '--no-service-autorun': { class: 'profile-hygiene', effect: '"Disables the service process from adding itself as an autorun process" (chrome-flags-for-tools.md). Definition not found in the Chromium switch files searched.', sources: [FLAGS_DOC] },
  '--no-startup-window': { class: 'profile-hygiene' },
  '--optimization-guide-performance-class': { class: 'profile-hygiene', effect: 'Playwright comment: skips the on-device model performance benchmark, as Chrome for Testing does. Definition not found in the Chromium switch files searched; any effect on on-device-model availability to pages is unverified.' },
  '--password-store': { class: 'profile-hygiene' },
  '--proxy-bypass-list': { class: 'profile-hygiene' },
  '--proxy-server': { class: 'profile-hygiene' },
  '--remote-debugging-pipe': {
    class: 'automation-indicator',
    effect: 'Enables the DevTools protocol over stdio pipes 3/4. The switch is propagated to renderers and content/child/runtime_features.cc maps it to AutomationControlled, so navigator.webdriver is true even without --enable-automation.',
    sources: [RUNTIME_FEATURES, cr('content/browser/renderer_host/render_process_host_impl.cc', '3936,4024-4025')],
  },
  '--remote-debugging-port': {
    class: 'automation-indicator',
    effect: 'Enables the DevTools protocol over HTTP/WebSocket. Only the value 0 (ephemeral port, ChromeDriver\'s default) sets AutomationControlled; a specific port leaves navigator.webdriver false "to ensure the browser behaves as it does when not under automation control".',
    sources: [RUNTIME_FEATURES, cr('chrome/test/chromedriver/chrome_launcher.cc', '199-202')],
  },
  '--test-type': { class: 'profile-hygiene', effect: 'Names the test harness (ChromeDriver passes test-type=webdriver). infobar_utils.cc skips the later startup infobars when --test-type is present.', sources: [INFOBAR] },
  '--unsafely-disable-devtools-self-xss-warnings': { class: 'diagnostics' },
  '--use-mock-keychain': { class: 'profile-hygiene' },
  '--user-data-dir': { class: 'profile-hygiene', alsoAffects: ['page-behaviour'], effect: 'Profile directory. Frameworks pass a fresh temporary directory unless the caller asks for a persistent context, so history, dynamic HSTS state, site engagement, permissions and caches start empty.' },
};

export const FEATURES = {
  AcceptCHFrame: { class: 'page-behaviour' },
  AimEnabled: { class: 'profile-hygiene' },
  AutoDeElevate: { class: 'profile-hygiene' },
  AutomationControlled: { class: 'automation-indicator', effect: 'Listed in Playwright 1.59.0 disabledFeatures only when assistantMode is set. The name matches the Blink runtime-enabled feature AutomationControlled (runtime_enabled_features.json5 line 876, see research/browsers/blink-features.json); whether --disable-features reaches that runtime feature is unverified.' },
  AvoidCorsURLLoaderRestartOnRedirect: { class: 'page-behaviour' },
  AvoidUnnecessaryBeforeUnloadCheckSync: { class: 'page-behaviour' },
  BlockOriginHeaderModificationOnRedirect: { class: 'page-behaviour' },
  BoundaryEventDispatchTracksNodeRemoval: { class: 'page-behaviour' },
  CDPScreenshotNewSurface: { class: 'diagnostics', effect: 'Enabled (not disabled) by Playwright unless PLAYWRIGHT_LEGACY_SCREENSHOT is set; changes how DevTools screenshots are captured.' },
  DestroyProfileOnBrowserClose: { class: 'profile-hygiene' },
  DialMediaRouteProvider: { class: 'page-behaviour' },
  GlobalMediaControls: { class: 'page-behaviour' },
  HttpsFirstBalancedModeAutoEnable: { class: 'page-behaviour' },
  HttpsUpgrades: { class: 'page-behaviour' },
  IgnoreDuplicateNavs: { class: 'page-behaviour' },
  IsolateSandboxedIframes: { class: 'page-behaviour' },
  LensOverlay: { class: 'profile-hygiene' },
  MediaRouter: { class: 'page-behaviour' },
  NetworkTimeServiceQuerying: { class: 'profile-hygiene' },
  OptimizationHints: { class: 'profile-hygiene' },
  PaintHolding: { class: 'page-behaviour' },
  PdfOopif: { class: 'page-behaviour', effect: 'Enabled (not disabled) by Puppeteer: the PDF viewer runs as an out-of-process iframe.' },
  PreconnectToSearch: { class: 'profile-hygiene' },
  Prewarm: { class: 'profile-hygiene' },
  ProcessPerSiteUpToMainFrameThreshold: { class: 'page-behaviour' },
  RenderDocument: { class: 'page-behaviour' },
  SkipListAccountsWithoutGaiaCookies: { class: 'profile-hygiene' },
  SuppressFullscreenFromUnfocusedView: { class: 'page-behaviour' },
  TcpPortRandomizationWin: { class: 'profile-hygiene' },
  ThirdPartyStoragePartitioning: { class: 'page-behaviour' },
  Translate: { class: 'profile-hygiene' },
  WebUIOmniboxAimPopup: { class: 'profile-hygiene' },
  WebUIOmniboxPopup: { class: 'profile-hygiene' },
  WebUIReloadButton: { class: 'profile-hygiene' },
  msEdgeUpdateLaunchServicesPreferredVersion: { class: 'profile-hygiene', notInChromium: true },
  msForceBrowserSignIn: { class: 'profile-hygiene', notInChromium: true },
};

const REMOTE_AGENT = { class: 'automation-indicator', effect: 'Starts the Firefox Remote Agent (WebDriver BiDi) on the port; when it listens it sets the WebDriver-active shared flag, so navigator.webdriver returns true, and the browser window shows the remote-control cue (robot icon, striped address bar).', sources: [ff('remote/components/RemoteAgent.sys.mjs', '140-142,160-167,336,653'), ff('dom/base/Navigator.cpp', '2376-2398'), ff('browser/base/content/browser.js', '4164-4214')] };
export const FIREFOX_ARGS = {
  '-no-remote': { class: 'profile-hygiene', effect: '"Do not accept or send remote commands. Implies -new-instance."', sources: [FF_CLI] },
  '-headless': { class: 'page-behaviour', effect: '"Runs Firefox in headless mode". Gecko\'s navigator.webdriver getter checks only Marionette and the Remote Agent, so headless alone does not set it.', sources: [FF_CLI, ff('dom/base/Navigator.cpp', '2376-2398')] },
  '--headless': { class: 'page-behaviour', effect: '"Runs Firefox in headless mode". Gecko\'s navigator.webdriver getter checks only Marionette and the Remote Agent, so headless alone does not set it.', sources: [FF_CLI, ff('dom/base/Navigator.cpp', '2376-2398')] },
  '-wait-for-browser': { class: 'profile-hygiene', effect: '"Make the launcher process (Windows only) stay alive until the browser shuts down."', sources: [FF_CLI] },
  '--wait-for-browser': { class: 'profile-hygiene', effect: '"Make the launcher process (Windows only) stay alive until the browser shuts down."', sources: [FF_CLI] },
  '-foreground': { class: 'profile-hygiene', effect: '"Make this instance the active application."', sources: [FF_CLI] },
  '--foreground': { class: 'profile-hygiene', effect: '"Make this instance the active application."', sources: [FF_CLI] },
  '-profile': { class: 'profile-hygiene', effect: '"Start with the profile with the given path." Frameworks pass a fresh temporary profile unless asked for a persistent one.', sources: [FF_CLI] },
  '--profile': { class: 'profile-hygiene', effect: '"Start with the profile with the given path." Frameworks pass a fresh temporary profile unless asked for a persistent one.', sources: [FF_CLI] },
  '-silent': { class: 'profile-hygiene', effect: 'Passed by Playwright for non-persistent launches instead of a start URL (no window opened at startup). Not documented on the Firefox command-line options page; effect taken from Playwright\'s launch code.' },
  '--devtools': { class: 'diagnostics', effect: '"Start with native developer tools opened."', sources: [FF_CLI] },
  '-juggler-pipe': { class: 'automation-indicator', effect: 'Starts Playwright\'s Juggler protocol over a pipe in Playwright\'s patched Firefox build. Whether Juggler sets navigator.webdriver or the remote-control cue is not established from source in this pass (needs-probe).' },
  '--remote-debugging-port': REMOTE_AGENT,
};

export const ENV = {
  MOZ_DISABLE_SAFE_MODE_KEY: { class: 'profile-hygiene' },
  MOZ_REMOTE_SETTINGS_DISABLED: { class: 'profile-hygiene', alsoAffects: ['page-behaviour'], effect: 'Playwright comment: turns off Remote Settings (no polling, no sync, no startup bundle, no sync attachments). Remote Settings collections can carry data that affects page loading; the page-visible effect is a probe item.' },
  MOZ_REMOTE_SETTINGS_DEVTOOLS: { class: 'profile-hygiene' },
};

export const WEBKIT_ARGS = {
  '--inspector-pipe': { class: 'automation-indicator', effect: 'Playwright WebKit (patched MiniBrowser/Playwright build) remote inspector over a pipe. navigator.webdriver in WebKit follows Page::isControlledByAutomation() unless the NavigatorWebDriverActivePolicy setting overrides it; what Playwright\'s build sets is needs-probe.', sources: [{ kind: 'source', repo: 'WebKit/WebKit', path: 'Source/WebCore/Modules/webdriver/NavigatorWebDriver.cpp', revision: 'WebKit-7625.2.8.18.3', lines: '46-61', checked: D }] },
  '--remote-debugging-port': { class: 'automation-indicator', effect: 'Used instead of --inspector-pipe for the webkit-wsl channel.' },
  '--disable-accelerated-compositing': { class: 'page-behaviour', effect: 'Passed on Windows (non-WSL) only; disables accelerated compositing in Playwright\'s WebKit build.' },
  '--headless': { class: 'page-behaviour' },
  '--user-data-dir': { class: 'profile-hygiene' },
  '--no-startup-window': { class: 'profile-hygiene' },
  '--proxy': { class: 'profile-hygiene' },
  '--proxy-bypass-list': { class: 'profile-hygiene' },
  '--ignore-host': { class: 'profile-hygiene' },
  '--curl-proxy': { class: 'profile-hygiene' },
  '--curl-noproxy': { class: 'profile-hygiene' },
};

// Firefox preferences: first matching rule wins; overrides take precedence.
export const PREF_OVERRIDES = {
  'remote.bidi.dismiss_file_pickers.enabled': { class: 'page-behaviour', effect: 'File pickers opened while WebDriver BiDi is active are dismissed automatically (Puppeteer comment, Bug 1999693).' },
  'browser.toolbars.bookmarks.visibility': { class: 'page-behaviour', effect: 'Bookmarks-toolbar visibility changes the browser chrome height and so the content area size; classified page-behaviour for that reason.' },
  'focusmanager.testmode': { class: 'page-behaviour', effect: 'Allow the application to have focus even if it runs in the background (Puppeteer comment); focus state is page-visible through document.hasFocus() and focus events.' },
  'toolkit.cosmeticAnimations.enabled': { class: 'profile-hygiene' },
  'security.notification_enable_delay': { class: 'profile-hygiene' },
  'security.certerrors.mitm.priming.enabled': { class: 'profile-hygiene' },
  'network.http.speculative-parallel-limit': { class: 'profile-hygiene' },
  'browser.tabs.closeWindowWithLastTab': { class: 'profile-hygiene' },
  'geo.prompt.open_system_prefs': { class: 'profile-hygiene' },
};
export const PREF_RULES = [
  [/^(devtools\.|javascript\.options\.showInConsole|browser\.dom\.window\.dump|services\.settings\.loglevel|hangmonitor\.|dom\.ipc\.reportProcessHangs|dom\.max_chrome_script_run_time|toolkit\.startup\.max_resumed_crashes|media\.sanity-test|telemetry\.fog\.test|toolkit\.shutdown|toolkit\.crashreporter|security\.sandbox\.warn)/, 'diagnostics'],
  [/^(app\.update|app\.normandy|extensions\.|browser\.(search|region|safebrowsing|newtabpage|library|topsites|pocket|discovery|uitour|startup|shell|sessionstore|usedOnWindows10|preonboarding|backup|policies|warnOnQuit|pagethumbnails|ml|urlbar|compactmode|download|translations|tabs\.warn)|datareporting|toolkit\.telemetry|services\.settings\.server|network\.(captive-portal|connectivity-service|sntp)|captivedetect|geo\.provider\.network|startup\.homepage|signon\.|screenshots\.|termsofuse|places\.|plugin\.state|media\.gmp-manager|general\.useragent\.updates)/, 'profile-hygiene'],
  [/^(dom\.|apz\.|focusmanager|geo\.|gfx\.|layout\.|media\.|mousewheel|network\.|privacy\.|security\.|fission\.|ui\.|webgl\.|widget\.|threads\.|browser\.tabs|browser\.contentblocking|browser\.http|prompts\.|permissions\.|pdfjs)/, 'page-behaviour'],
];
