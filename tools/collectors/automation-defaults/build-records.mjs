// Usage: node tools/collectors/automation-defaults/build-records.mjs <devicelab root>  (run after index.mjs)
// Builds R14's hand-curated records (indicator matrix, CDP side effects, differences, variations,
// facts, probe definitions) from fetched-source facts. Run from the devicelab root.
import { readFileSync, writeFileSync } from 'node:fs';

const ROOT = process.argv[2];
const D = '2026-12-20';
const CR = '159.0.8154.112', FF = 'FIREFOX_162_0_1_RELEASE', WK = 'WebKit-7625.2.8.18.3', V8 = 'ac27cdef9f6b34eb0df0842974001cc4fcca4dbc';
const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
const write = (rel, header, records) => writeFileSync(`${ROOT}/research/${rel}`, JSON.stringify(sort({ ...header, records }), null, 2) + '\n');
const read = (rel) => JSON.parse(readFileSync(`${ROOT}/research/${rel}`, 'utf8'));

const cr = (path, lines) => ({ kind: 'source', repo: 'chromium/src', path, revision: CR, lines: String(lines), checked: D });
const ff = (path, lines) => ({ kind: 'source', repo: 'mozilla-firefox/firefox', path, revision: FF, lines: String(lines), checked: D });
const wk = (path, lines) => ({ kind: 'source', repo: 'WebKit/WebKit', path, revision: WK, lines: String(lines), checked: D });
const v8 = (path, lines) => ({ kind: 'source', repo: 'v8/v8', path, revision: V8, lines: String(lines), checked: D });
const pw = (path, lines) => ({ kind: 'source', repo: 'microsoft/playwright', path: 'packages/playwright-core/src/server/' + path, revision: 'v1.66.1', lines: String(lines), checked: D });
const pp = (path, lines) => ({ kind: 'source', repo: 'puppeteer/puppeteer', path: 'packages/puppeteer-core/src/' + path, revision: 'puppeteer-v26.3.0', lines: String(lines), checked: D });
const doc = (url) => ({ kind: 'vendor-doc', url, retrieved: D });
const spec = (url, section) => ({ kind: 'spec', url, ...(section ? { section } : {}), checked: D });
const CDP_DATA = { kind: 'dataset', name: 'devtools-protocol', version: '0.0.1778351', url: 'https://www.npmjs.com/package/devtools-protocol', retrieved: D };

const WD_SPEC = spec('https://w3c.github.io/webdriver/#interface', '4. Interface; 8.1 New Session step 14; Editor\'s Draft 26 November 2026');
const APPLE_ABOUT = doc('https://developer.apple.com/documentation/webkit/about-webdriver-for-safari');
const APPLE_TEST = doc('https://developer.apple.com/documentation/webkit/testing-with-webdriver-in-safari');
const APPLE_CMDS = doc('https://developer.apple.com/documentation/webkit/macos-webdriver-commands-for-safari-12-and-later');
const HEADLESS = doc('https://developer.chrome.com/docs/chromium/headless');
const HEADLESS_SHELL = doc('https://developer.chrome.com/blog/chrome-headless-shell');
const CFT_BLOG = doc('https://developer.chrome.com/blog/chrome-for-testing');
const CFT_README = doc('https://github.com/GoogleChromeLabs/chrome-for-testing');
const FLAGS_DOC = doc('https://github.com/GoogleChrome/chrome-launcher/blob/main/docs/chrome-flags-for-tools.md');

// Shared source facts
const RF = cr('content/child/runtime_features.cc', '343-347,388-403');
const NAV = cr('third_party/blink/renderer/core/frame/navigator.cc', '81-88');
const NAV_IDL = cr('third_party/blink/renderer/core/frame/navigator.idl', '33');
const WN_IDL = cr('third_party/blink/renderer/core/workers/worker_navigator.idl', '36-41');
const RPHI = cr('content/browser/renderer_host/render_process_host_impl.cc', '3931-3936,3982,4024-4025');
const HCBC = cr('headless/lib/browser/headless_content_browser_client.cc', '309-311');
const INFOBAR = cr('chrome/browser/ui/startup/infobar_utils.cc', '75-87,96-99,182-206,226-231');
const INFOBAR_DELEGATE = cr('chrome/browser/ui/startup/automation_infobar_delegate.cc', '43,57');
const EMU = cr('third_party/blink/renderer/core/inspector/inspector_emulation_agent.cc', '334,1221-1227,1269-1271');
const CD = cr('chrome/test/chromedriver/chrome_launcher.cc', '87-114,199-202');
const FF_NAV = ff('dom/base/Navigator.cpp', '2376-2398');
const FF_IDL = ff('dom/webidl/Navigator.webidl', '41,313-317');
const FF_WN = ff('dom/webidl/WorkerNavigator.webidl', '10-15,32,35');
const FF_RA = ff('remote/components/RemoteAgent.sys.mjs', '34,140-142,160-167,336,424,566-578,625,653');
const FF_MN = ff('remote/components/Marionette.sys.mjs', '103,115-117,310,486');
const FF_CUE = ff('browser/base/content/browser.js', '4164-4214');
const FF_CUE_OBS = ff('browser/base/content/browser-init.js', '511-513');
const FF_CSS = ff('browser/themes/shared/urlbar.css', '1056-1073');
const WK_NWD = wk('Source/WebCore/Modules/webdriver/NavigatorWebDriver.cpp', '46-61,74-77');
const WK_IDL = wk('Source/WebCore/Modules/webdriver/Navigator+WebDriver.idl', '27-31');
const WK_WN = wk('Source/WebCore/page/WorkerNavigator.idl', '37-46');
const WK_PREF = { kind: 'source', repo: 'WebKit/WebKit', path: 'Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml', revision: WK, lines: '5912-5922', checked: D };

// ---------------------------------------------------------------- indicator matrix
const realms = ['window', 'sameOriginIframe', 'crossOriginIframe', 'dedicatedWorker', 'sharedWorker', 'serviceWorker'];
const W = (top, workers = 'not-exposed') => Object.fromEntries(realms.map((r) => [r, r.endsWith('Worker') ? workers : top]));
const B = (top, workers = 'source') => Object.fromEntries(realms.map((r) => [r, r.endsWith('Worker') ? workers : top]));
const chromeWorkerNote = 'navigator.webdriver is defined only on Navigator (NavigatorAutomationInformation mixin); WorkerNavigator does not include it, so workers see undefined.';

const IND = {
  webdriverTrue: (srcs, note) => ({ name: 'navigator.webdriver', kind: 'page-visible', present: true, note, sources: srcs }),
  webdriverFalse: (srcs, note) => ({ name: 'navigator.webdriver', kind: 'page-visible', present: false, note, sources: srcs }),
  infobar: (present, note) => ({ name: 'automation infobar (IDS_CONTROLLED_BY_AUTOMATION)', kind: 'browser-ui', present, condition: 'headed window; --enable-automation in the browser process command line; not shown when policy CommandLineFlagSecurityWarningsEnabled is managed and false', note, sources: [INFOBAR, INFOBAR_DELEGATE] }),
  cftInfobar: { name: 'Chrome for Testing infobar', kind: 'browser-ui', present: 'build-dependent', condition: 'Chrome for Testing builds only (BUILDFLAG(CHROME_FOR_TESTING)), headed, same policy gate; Playwright passes --disable-infobars to hide it (Playwright comment)', sources: [INFOBAR, pw('chromium/chromiumSwitches.ts', '111-113')] },
  startupInfobarsSuppressed: { name: 'startup infobars and session-restore bubble not shown', kind: 'browser-ui', present: true, condition: '--enable-automation or --test-type', sources: [INFOBAR] },
  transport: (what, srcs) => ({ name: what, kind: 'launch-side', present: true, sources: srcs }),
};

const chromiumModes = [
  { mode: 'ordinary', launchedBy: 'user (no automation switches)', switches: [], value: false, basis: 'source', indicators: [IND.webdriverFalse([NAV, RF], 'AutomationControlled is off by default (runtime_enabled_features.json5 line 876) and no DevTools override is applied.')], note: 'Reference row.' },
  { mode: 'cdp-pipe-launch-without-enable-automation', launchedBy: 'Playwright >= 1.60 launch() / launchPersistentContext() (headed, channel chrome/msedge or bundled chromium)', switches: ['--remote-debugging-pipe'], value: true, basis: 'source', indicators: [IND.webdriverTrue([RF, RPHI, NAV], '--remote-debugging-pipe is propagated to every renderer and mapped to AutomationControlled.'), IND.infobar(false, 'Playwright 1.60.0 and later do not pass --enable-automation.'), IND.cftInfobar, IND.transport('DevTools protocol over pipes 3/4', [pw('chromium/chromium.ts', '329')])] },
  { mode: 'cdp-pipe-launch-with-enable-automation', launchedBy: 'Playwright <= 1.59 launch(); Puppeteer launch({pipe: true})', switches: ['--remote-debugging-pipe', '--enable-automation'], value: true, basis: 'source', indicators: [IND.webdriverTrue([RF, RPHI, NAV]), IND.infobar(true), IND.startupInfobarsSuppressed, IND.cftInfobar] },
  { mode: 'cdp-port0-launch-with-enable-automation', launchedBy: 'Puppeteer launch() default (pipe: false); ChromeDriver default', switches: ['--remote-debugging-port=0', '--enable-automation'], value: true, basis: 'source', indicators: [IND.webdriverTrue([RF, RPHI, NAV], 'Both --enable-automation and --remote-debugging-port=0 map to AutomationControlled.'), IND.infobar(true), IND.startupInfobarsSuppressed, IND.transport('DevTools HTTP/WebSocket endpoint on an ephemeral port', [CD, pp('node/ChromeLauncher.ts', '100-102')])] },
  { mode: 'chromedriver-classic-or-bidi', launchedBy: 'ChromeDriver 159 (Selenium classic WebDriver, or BiDi via chromium-bidi mapper)', switches: ['--enable-automation', '--remote-debugging-port=0', '--test-type=webdriver', '--disable-popup-blocking', '--allow-pre-commit-input', '…see framework-defaults.json'], value: true, basis: 'source', indicators: [IND.webdriverTrue([RF, CD]), IND.infobar(true), IND.startupInfobarsSuppressed] },
  { mode: 'cdp-specific-port-attach', launchedBy: 'user starts the browser with --remote-debugging-port=<non-zero port>; a framework attaches (Playwright connectOverCDP, Puppeteer connect)', switches: ['--remote-debugging-port=<port>'], value: false, basis: 'source', indicators: [IND.webdriverFalse([RF], 'runtime_features.cc: a specific port "is more likely for attaching a debugger, so we should leave EnableAutomationControlled unset"; neither Playwright 1.66.1 nor Puppeteer 26.3.0 sends Emulation.setAutomationOverride in the session setup read for this pass.')], note: 'Value is false only for the browser state; a client can still turn it on per session with Emulation.setAutomationOverride.' },
  { mode: 'cdp-emulation-automation-override', launchedBy: 'any CDP client sending Emulation.setAutomationOverride {enabled: true}', switches: [], value: 'needs-probe', valueWindow: true, basis: 'mixed', indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: true, note: 'InspectorEmulationAgent::ApplyAutomationOverride does enabled |= override, so the override can turn the value on but not off; it is cleared on agent disable. Scope across OOPIFs and workers is a probe item.', sources: [EMU, NAV, CDP_DATA] }] },
  { mode: 'headless-new', launchedBy: 'Chrome binary with --headless (new headless; Puppeteer headless: true passes --headless=new together with --enable-automation)', switches: ['--headless'], value: 'needs-probe', basis: 'needs-probe', indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: 'needs-probe', note: 'runtime_features.cc maps --headless to AutomationControlled in the renderer, but the fetched sources do not show --headless being copied to renderer command lines in the Chrome (new headless) embedder; frameworks also pass pipe/port/--enable-automation, which set it regardless.', sources: [RF, HEADLESS] }, { name: 'no browser window', kind: 'browser-ui', present: true, note: 'New headless "creates, but doesn\'t display, any platform windows" (since Chrome 112).', sources: [HEADLESS] }] },
  { mode: 'chrome-headless-shell', launchedBy: 'chrome-headless-shell binary (Playwright headless default executable "chromium-headless-shell"; Puppeteer headless: "shell")', switches: ['--headless (appended as --headless=old to every child process)'], value: true, basis: 'source', indicators: [IND.webdriverTrue([HCBC, RF], 'HeadlessContentBrowserClient::AppendExtraCommandLineSwitches adds --headless=old to child processes when absent.'), { name: 'separate build (old headless, //content wrapper)', kind: 'launch-side', present: true, sources: [HEADLESS, HEADLESS_SHELL, pw('chromium/chromium.ts', '391')] }] },
];

function chromiumRow(browser, version, m, inferred) {
  const top = m.value;
  const values = m.mode === 'cdp-emulation-automation-override'
    ? { window: true, sameOriginIframe: 'needs-probe', crossOriginIframe: 'needs-probe', dedicatedWorker: 'not-exposed', sharedWorker: 'not-exposed', serviceWorker: 'not-exposed' }
    : W(top);
  const basis = m.mode === 'cdp-emulation-automation-override'
    ? { window: 'source', sameOriginIframe: 'needs-probe', crossOriginIframe: 'needs-probe', dedicatedWorker: 'source', sharedWorker: 'source', serviceWorker: 'source' }
    : B(m.basis);
  if (inferred) for (const r of realms) if (basis[r] === 'source') basis[r] = 'inferred-from-chromium-source';
  return {
    id: `${browser}-${version}:${m.mode}`, browser, version, mode: m.mode, launchedBy: m.launchedBy, switches: m.switches,
    webdriverActive: values, basis,
    indicators: m.indicators,
    notes: [chromeWorkerNote, ...(m.note ? [m.note] : []), ...(inferred ? [`${browser} is built from Chromium 159; values are inferred from Chromium source and need a probe on the branded build.`] : [])],
    status: inferred || Object.values(basis).includes('needs-probe') ? 'needs-probe' : 'source-derived',
    probe: 'webdriver-active',
    sources: [NAV_IDL, WN_IDL, ...m.indicators.flatMap((i) => i.sources)].filter((s, i, a) => a.findIndex((x) => JSON.stringify(x) === JSON.stringify(s)) === i),
    review: 'draft',
  };
}

const matrix = [];
for (const m of chromiumModes) matrix.push(chromiumRow('chrome', '159', m, false));
for (const [b, v] of [['edge', '159'], ['brave', '1.101 (Chromium 159)']]) for (const m of chromiumModes) if (!['chrome-headless-shell', 'chromedriver-classic-or-bidi'].includes(m.mode)) matrix.push(chromiumRow(b, v, m, true));

const ffWorkers = 'NavigatorAutomationInformation is included by Navigator only; dom/webidl/WorkerNavigator.webidl does not include it.';
const ffCue = { name: 'remote-control cue: robot icon (static-robot.png) in the address bar and red diagonal-striped address-bar background', kind: 'browser-ui', present: true, condition: 'headed; set while Marionette, the Remote Agent or a non-Browser-Toolbox DevTools socket is running (root attribute remotecontrol)', sources: [FF_CUE, FF_CUE_OBS, FF_CSS] };
const ffRows = [
  { mode: 'ordinary', launchedBy: 'user', value: false, indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: false, sources: [FF_NAV] }] },
  { mode: 'marionette', launchedBy: 'geckodriver / Selenium classic WebDriver (--marionette)', value: true, indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: true, note: 'Set when the Marionette server starts listening (updateWebdriverActiveFlag(true)), not per WebDriver session as the spec\'s New Session step describes.', sources: [FF_NAV, FF_MN] }, ffCue] },
  { mode: 'remote-agent-bidi', launchedBy: 'Puppeteer Firefox (--remote-debugging-port), Selenium/geckodriver with webSocketUrl, other BiDi clients', value: true, indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: true, note: 'RemoteAgent sets the shared WebDriver-active flag when its HTTP server listens; content processes read it through Services.cpmm.sharedData.', sources: [FF_NAV, FF_RA] }, ffCue] },
  { mode: 'remote-agent-dynamic-start-non-automation', launchedBy: 'RemoteAgent.startAtRuntime({isBrowserAutomation: false}); requires pref remote.experimental.dynamicstart.enabled', value: false, indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: false, note: 'isBrowserAutomationRunning = running && isBrowserAutomation; the JSDoc describes false as "tooling, agentic assisted browsing etc.".', sources: [FF_RA] }, { ...ffCue, note: 'getRemoteControlComponent() returns "RemoteAgent" whenever RemoteAgent.running, so the cue does not depend on isBrowserAutomation (source reading; needs-probe).' }] },
  { mode: 'playwright-juggler', launchedBy: 'Playwright launch() with its patched Firefox build (-juggler-pipe); not stock Firefox 162', value: 'needs-probe', indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: 'needs-probe', note: 'Juggler is neither Marionette nor the Remote Agent; behaviour depends on Playwright\'s patches, not read in this pass.', sources: [pw('firefox/firefox.ts', '110')] }] },
];
for (const r of ffRows) {
  const v = r.value;
  const basis = Object.fromEntries(realms.map((x) => [x, x.endsWith('Worker') ? 'source' : v === 'needs-probe' ? 'needs-probe' : 'source']));
  matrix.push({
    id: `firefox-162:${r.mode}`, browser: 'firefox', version: '162', mode: r.mode, launchedBy: r.launchedBy, switches: [],
    webdriverActive: W(v), basis, indicators: r.indicators,
    notes: [ffWorkers, 'The attribute is [Constant, Cached] (dom/webidl/Navigator.webidl), so a Navigator object caches the value after the first read; behaviour when automation starts after a document has read it is a probe item.', 'Iframes: the flag lives in process-wide shared data read by every content process, so same- and cross-origin frames see the same value (source reading).'],
    status: v === 'needs-probe' ? 'needs-probe' : 'source-derived', probe: 'webdriver-active',
    sources: [FF_NAV, FF_IDL, FF_WN, ...r.indicators.flatMap((i) => i.sources)].filter((s, i, a) => a.findIndex((x) => JSON.stringify(x) === JSON.stringify(s)) === i),
    review: 'draft',
  });
}
const sfRows = [
  { mode: 'ordinary', launchedBy: 'user', value: false, basisTop: 'source', indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: false, note: 'NavigatorWebDriverActivePolicy defaults to Auto, which returns Page::isControlledByAutomation().', sources: [WK_NWD, WK_PREF] }] },
  { mode: 'safaridriver', launchedBy: 'safaridriver (W3C WebDriver; one session at a time)', value: 'needs-probe', basisTop: 'needs-probe', indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: 'needs-probe', note: 'Expected true: WebKit returns Page::isControlledByAutomation() under the default Auto policy and Apple confines tests to automation windows; that automation-window pages report isControlledByAutomation is not confirmed from fetched source.', sources: [WK_NWD, APPLE_ABOUT] }, { name: 'automation window with orange Smart Search field', kind: 'browser-ui', present: true, sources: [APPLE_ABOUT] }, { name: 'glass pane over automation windows (blocks stray mouse/keyboard/resize; breaking it ends the session)', kind: 'browser-ui', present: true, sources: [APPLE_ABOUT] }] },
  { mode: 'playwright-webkit', launchedBy: 'Playwright launch() with its WebKit build (--inspector-pipe); not Safari', value: 'needs-probe', basisTop: 'needs-probe', indicators: [{ name: 'navigator.webdriver', kind: 'page-visible', present: 'needs-probe', sources: [WK_NWD, pw('webkit/webkit.ts', '109')] }] },
];
for (const r of sfRows) {
  matrix.push({
    id: `safari-27.3:${r.mode}`, browser: 'safari', version: '27.3', mode: r.mode, launchedBy: r.launchedBy, switches: [],
    webdriverActive: W(r.value), basis: Object.fromEntries(realms.map((x) => [x, x.endsWith('Worker') ? 'source' : r.basisTop])), indicators: r.indicators,
    notes: ['navigator.webdriver is a partial interface on Navigator only (Navigator+WebDriver.idl); WorkerNavigator.idl does not include it.', 'Source is the 27.2-branch tag WebKit-7625.2.8.18.3 (see research/pins.json); unverified for 27.3.'],
    status: r.value === 'needs-probe' ? 'needs-probe' : 'source-derived', probe: 'webdriver-active',
    sources: [WK_IDL, WK_WN, ...r.indicators.flatMap((i) => i.sources)].filter((s, i, a) => a.findIndex((x) => JSON.stringify(x) === JSON.stringify(s)) === i),
    review: 'draft',
  });
}
write('automation/indicator-matrix.json', { generated: D, realms, values: 'true | false | "not-exposed" (attribute absent in that realm, reads undefined) | "needs-probe"', spec: 'WebDriver: "The webdriver-active flag is set to true when the user agent is under remote control. It is initially false." Navigator includes NavigatorAutomationInformation; "should not be exposed on WorkerNavigator".', specSources: [WD_SPEC] }, matrix);

// ---------------------------------------------------------------- CDP side effects
const cdp = [
  { command: 'Runtime.enable', experimental: false, protocolDescription: 'Enables reporting of execution contexts creation by means of executionContextCreated event. When the reporting gets enabled the event will be sent immediately for each existing execution context.', facts: [
    { statement: 'V8RuntimeAgentImpl::enable() asks the embedder to ensure all contexts in the group exist (beginEnsureAllContextsInGroup), sets the maximum call-stack size to capture to the default, reports all contexts, then replays every message in the context group\'s console-message storage through reportMessage().', sources: [v8('src/inspector/v8-runtime-agent-impl.cc', '1204-1237')] },
    { statement: 'A code comment in enable() states that "The message queue can be cleared by a getter during message formatting", i.e. formatting replayed console messages can run page-defined getters.', sources: [v8('src/inspector/v8-runtime-agent-impl.cc', '1218-1221')] },
    { statement: 'Playwright 1.66.1 sends Runtime.enable on every page/frame session and service-worker session; Puppeteer 26.3.0 sends it in FrameManager session initialisation.', sources: [pw('chromium/crPage.ts', '582'), pw('chromium/crServiceWorker.ts', '70'), pp('cdp/FrameManager.ts', '323')] },
  ] },
  { command: 'Debugger.enable', experimental: false, protocolDescription: 'Enables debugger for the given page. Clients should not assume that the debugging has been enabled until the result for this command is received.', facts: [
    { statement: 'V8DebuggerAgentImpl::enableImpl() enables the V8 debugger, re-announces every already-compiled script (getCompiledScripts → didParseSource) and restores breakpoint activity; enable() fails with "Script execution is prohibited" if the client cannot execute scripts.', sources: [v8('src/inspector/v8-debugger-agent-impl.cc', '494-536')] },
    { statement: 'Neither Playwright 1.66.1 crPage.ts nor Puppeteer 26.3.0 FrameManager.ts sends Debugger.enable during default session setup (not found in the files read).', sources: [pw('chromium/crPage.ts', '544-633'), pp('cdp/FrameManager.ts', '318-326')] },
  ] },
  { command: 'Page.addScriptToEvaluateOnNewDocument', experimental: false, protocolDescription: 'Evaluates given script in every frame upon creation (before loading frame\'s scripts). Parameters: source; worldName (experimental): if specified, creates an isolated world with the given name and evaluates the script in it; includeCommandLineAPI; runImmediately (experimental).', facts: [
    { statement: 'Playwright registers an empty script in its utility world (__playwright_utility_world_<guid>) for every frame session and evaluates user init scripts in the main world with runImmediately; Puppeteer registers //# sourceURL=pptr:internal in its utility world.', sources: [pw('chromium/crPage.ts', '111,583-586,1197'), pp('cdp/FrameManager.ts', '731-734'), pp('common/util.ts', '330')] },
  ] },
  { command: 'Page.createIsolatedWorld', experimental: false, protocolDescription: 'Creates an isolated world for the given frame. Parameters: frameId; worldName; grantUniveralAccess ("a powerful option, use with caution"); contentSecurityPolicy; sandboxWorld (experimental).', facts: [
    { statement: 'Both frameworks create a named utility world per frame with grantUniveralAccess: true.', sources: [pw('chromium/crPage.ts', '559-563'), pp('cdp/FrameManager.ts', '745-748')] },
  ] },
  { command: 'Target.setAutoAttach', experimental: false, protocolDescription: 'Controls whether to automatically attach to new targets which are considered to be directly related to this one (for example, iframes or workers). waitForDebuggerOnStart: whether to pause new targets when attaching to them; use Runtime.runIfWaitingForDebugger to run paused targets.', facts: [
    { statement: 'Playwright sets autoAttach with waitForDebuggerOnStart: true and flatten: true at browser level and on every page/frame session, then releases each target with Runtime.runIfWaitingForDebugger after its setup commands; Puppeteer does the same through TargetManager.', sources: [pw('chromium/crBrowser.ts', '91'), pw('chromium/crPage.ts', '588,633'), pp('cdp/TargetManager.ts', '171-172,269,433,525')] },
    { statement: 'Each new target (OOPIF, worker, popup) therefore starts paused until the client\'s setup round-trips complete; the per-target time cost is not documented in source and is a probe item.', sources: [CDP_DATA] },
  ] },
  { command: 'Runtime.runIfWaitingForDebugger', experimental: false, protocolDescription: 'Tells inspected instance to run if it was waiting for debugger to attach.', facts: [] },
  { command: 'Emulation.setAutomationOverride', experimental: true, protocolDescription: 'Allows overriding the automation flag.', facts: [
    { statement: 'Blink ORs the override into navigator.webdriver (enabled |= automation_override_) and resets it to false when the emulation agent is disabled.', sources: [EMU, NAV] },
  ] },
  { command: 'Emulation.setFocusEmulationEnabled', experimental: true, protocolDescription: 'Enables or disables simulating a focused and active page.', facts: [
    { statement: 'Playwright 1.66.1 enables focus emulation on every main-frame session.', sources: [pw('chromium/crPage.ts', '598')] },
  ] },
];
write('automation/cdp-side-effects.json', { generated: D, protocolVersion: 'devtools-protocol 0.0.1778351 (experimental flags per research/emulation/cdp-protocol.json)', probe: 'cdp-side-effects' }, cdp.map((c) => ({
  id: c.command, command: c.command, experimental: c.experimental, protocolDescription: c.protocolDescription, facts: c.facts,
  pageVisibleEffect: 'needs-probe', status: 'needs-probe', probe: 'cdp-side-effects',
  sources: [CDP_DATA, ...c.facts.flatMap((f) => f.sources)].filter((s, i, a) => a.findIndex((x) => JSON.stringify(x) === JSON.stringify(s)) === i),
  review: 'draft',
})));

// ---------------------------------------------------------------- ordinary vs automated
const fd = read('automation/framework-defaults.json').records;
const diffs = [];
const pick = (fw, ver, browser) => fd.filter((r) => r.framework === fw && r.version === ver && r.browser === browser && ['page-behaviour', 'automation-indicator'].includes(r.class) && !(r.kind === 'switch' && ['--disable-features', '--enable-features'].includes(r.switch)));
const targets = [
  ['chrome', '159', [['playwright', '1.66.1'], ['puppeteer', '26.3.0'], ['chromedriver', CR]]],
  ['edge', '159', [['playwright', '1.66.1'], ['puppeteer', '26.3.0']]],
  ['brave', '1.101 (Chromium 159)', [['playwright', '1.66.1'], ['puppeteer', '26.3.0']]],
];
for (const [browser, version, fws] of targets) {
  for (const [fw, fv] of fws) {
    for (const r of pick(fw, fv, 'chromium')) {
      diffs.push({
        id: `${browser}-${version}:${fw}@${fv}:${r.kind}:${r.feature || r.switch}${r.value && !r.value.startsWith('<') ? '=' + r.value : ''}`,
        browser, version, framework: fw, frameworkVersion: fv, category: r.kind === 'feature' ? 'feature-state' : 'launch-switch',
        item: r.kind === 'feature' ? `${r.switch}=${r.feature}` : r.switch + (r.value ? '=' + r.value : ''), condition: r.condition, class: r.class,
        pageVisibleEffect: r.effect, effectSource: r.effectSource, observed: 'needs-probe', probe: 'ordinary-vs-automated',
        notes: browser === 'chrome' ? [] : [`Same switch list as for Chrome; ${browser}-specific handling of Chromium switches/features is not established from source (needs-probe).`],
        sources: r.sources, review: 'draft',
      });
    }
  }
}
for (const r of pick('puppeteer', '26.3.0', 'firefox')) {
  diffs.push({
    id: `firefox-162:puppeteer@26.3.0:${r.kind}:${r.pref || r.switch}`, browser: 'firefox', version: '162', framework: 'puppeteer', frameworkVersion: '26.3.0',
    category: r.kind === 'pref' ? 'profile-pref' : 'launch-arg', item: r.kind === 'pref' ? `${r.pref}=${r.value}` : r.switch, condition: r.condition ?? null, class: r.class,
    pageVisibleEffect: r.effect, effectSource: r.effectSource, observed: 'needs-probe', probe: 'ordinary-vs-automated', notes: [], sources: r.sources, review: 'draft',
  });
}
const common = (browser, version) => [
  { item: 'fresh temporary profile', category: 'profile-state', pageVisibleEffect: 'No history, cookies, storage, permissions, site engagement, dynamic HSTS/expect-CT state or HTTP cache; first visits behave as first-ever visits.', sources: [pw('chromium/chromium.ts', '328'), pp('node/ChromeLauncher.ts', '119')] },
  { item: 'utility isolated worlds and init scripts', category: 'protocol', pageVisibleEffect: 'Framework scripts run in named isolated worlds created with universal access; whether anything is observable from the main world is a probe item.', sources: [pw('chromium/crPage.ts', '111,559-586'), pp('cdp/FrameManager.ts', '731-748')] },
  { item: 'Runtime.enable on every session', category: 'protocol', pageVisibleEffect: 'Console messages buffered before attach are replayed and formatted; formatting can run page getters (V8 comment). Page-visible effect needs-probe.', sources: [v8('src/inspector/v8-runtime-agent-impl.cc', '1204-1237')] },
  { item: 'Target.setAutoAttach with waitForDebuggerOnStart', category: 'protocol', pageVisibleEffect: 'New frames/workers start paused until the client resumes them; adds start-up latency per target (magnitude needs-probe).', sources: [pw('chromium/crPage.ts', '588,633'), pp('cdp/TargetManager.ts', '171-172')] },
];
for (const [browser, version] of [['chrome', '159'], ['edge', '159'], ['brave', '1.101 (Chromium 159)']]) {
  for (const c of common(browser, version)) diffs.push({ id: `${browser}-${version}:all:${c.item}`, browser, version, framework: 'all CDP frameworks', frameworkVersion: null, category: c.category, item: c.item, condition: null, class: 'page-behaviour', pageVisibleEffect: c.pageVisibleEffect, effectSource: 'source-reading', observed: 'needs-probe', probe: 'ordinary-vs-automated', notes: [], sources: c.sources, review: 'draft' });
  diffs.push({ id: `${browser}-${version}:all:field-trial state`, browser, version, framework: 'all', frameworkVersion: null, category: 'variations', item: 'field-trial / variations state', condition: 'depends on the binary: branded Chrome fetches the variations seed; Chromium and Chrome for Testing builds do not fetch it (no GOOGLE_CHROME_BRANDING) and apply fieldtrial_testing_config.json unless --disable-field-trial-config is given (Playwright passes it)', class: 'page-behaviour', pageVisibleEffect: 'Feature states that field trials control differ from an ordinary branded install of the same version and country; which page-visible features differ needs a variations capture.', effectSource: 'source-reading', observed: 'needs-probe', probe: 'variations-capture', notes: browser === 'chrome' ? [] : [`${browser} runs its own experimentation service; not covered by Chromium source (needs-probe).`], sources: [cr('components/variations/service/variations_service.cc', '290-309'), cr('build/config/chrome_build.gni', '12,19-23'), cr('testing/variations/README.md', '6-29')], review: 'draft' });
  diffs.push({ id: `${browser}-${version}:all:component updater`, browser, version, framework: 'playwright/puppeteer', frameworkVersion: null, category: 'component-data', item: 'component updater disabled or background networking disabled', condition: 'Playwright passes --disable-component-update; both pass --disable-background-networking', class: 'profile-hygiene', pageVisibleEffect: 'Component-delivered data (listed at chrome://components) stays at the version bundled with or already in the profile; for a fresh profile some components are absent. Which components (CRLSet, CT log list, origin-trial keys, Safe Browsing lists) affect page loads needs-probe.', effectSource: 'vendor-doc', observed: 'needs-probe', probe: 'ordinary-vs-automated', notes: [], sources: [FLAGS_DOC], review: 'draft' });
}
diffs.push({ id: 'firefox-162:all:fresh temporary profile', browser: 'firefox', version: '162', framework: 'all', frameworkVersion: null, category: 'profile-state', item: 'fresh temporary profile', condition: null, class: 'page-behaviour', pageVisibleEffect: 'As for Chromium: empty history, storage, permissions and caches.', effectSource: 'source-reading', observed: 'needs-probe', probe: 'ordinary-vs-automated', notes: ['Playwright drives only its patched Firefox build, so its prefs (framework-defaults.json, playwright.cfg) do not apply to stock Firefox 162.'], sources: [pp('node/FirefoxLauncher.ts', '84-110')], review: 'draft' });
write('automation/ordinary-vs-automated.json', { generated: D, derivedFrom: ['research/automation/framework-defaults.json', 'research/automation/indicator-matrix.json'], note: 'Source-derived difference list. Every item still needs the ordinary-vs-automated probe on a reference host to confirm its observed page-visible effect.' }, diffs);

// ---------------------------------------------------------------- variations
const r5 = read('emulation/chromium-switches.json').records;
const roles = {
  'enable-features': 'pin-feature-state', 'disable-features': 'pin-feature-state', 'force-fieldtrials': 'pin-feature-state', 'force-fieldtrial-params': 'pin-feature-state', 'variations-state-file': 'pin-feature-state',
  'disable-field-trial-config': 'testing-config', 'enable-field-trial-config': 'testing-config',
  'variations-test-seed-path': 'seed-source', 'variations-server-url': 'seed-source', 'variations-insecure-server-url': 'seed-source', 'disable-variations-seed-fetch': 'seed-source', 'accept-empty-variations-seed-signature': 'seed-source', 'variations-seed-fetch-interval': 'seed-source', 'enable-finch-seed-delta-compression': 'seed-source', 'disable-variations-seed-fetch-throttling': 'seed-source',
  'fake-variations-channel': 'filter-override', 'fake-variations-platform': 'filter-override', 'variations-override-country': 'filter-override', 'variations-override-geo-level-1': 'filter-override', 'variations-seed-corpus': 'filter-override',
  'disable-variations-safe-mode': 'safe-mode', 'field-trial-handle': 'internal', 'variations-seed-version': 'internal', 'background-thread-pool-field-trial': 'internal',
};
const vrecs = r5.filter((r) => r.kind === 'switch' && roles[r.switch]).map((r) => ({
  id: '--' + r.switch, switch: '--' + r.switch, role: roles[r.switch], description: r.description, definedIn: `${r.file}:${r.line}`,
  sources: [cr(r.file, r.line)], seeAlso: 'research/emulation/chromium-switches.json', review: 'draft',
}));
vrecs.push({ id: 'fact:testing-config-scope', switch: null, role: 'fact', description: 'fieldtrial_testing_config.json is the default for Chromium developer builds and Chrome for Testing builds; Chrome branded builds do not use it by default but can with --enable-field-trial-config. An experiment that touches a feature explicitly overridden with --enable-features/--disable-features is skipped.', definedIn: 'testing/variations/README.md', sources: [cr('testing/variations/README.md', '6-29')], review: 'draft' });
vrecs.push({ id: 'fact:seed-fetch-branding', switch: null, role: 'fact', description: 'Seed fetching is enabled only in GOOGLE_CHROME_BRANDING builds (unless --disable-variations-seed-fetch); unofficial builds fetch only with --variations-server-url. Chrome for Testing is a separate flavour (is_chrome_for_testing) "not compatible with is_chrome_branded", so it does not fetch a seed by default.', definedIn: 'components/variations/service/variations_service.cc', sources: [cr('components/variations/service/variations_service.cc', '290-309'), cr('build/config/chrome_build.gni', '8-29')], review: 'draft' });
vrecs.push({ id: 'fact:chrome-version-variations', switch: null, role: 'fact', description: 'The --variations-state-file description says to copy the "Command-line Variations" value from chrome://version to reproduce an experiment state; reading active variations from chrome://version and from Local State on an ordinary install is the variations-capture probe.', definedIn: 'components/variations/variations_switches.cc:130', sources: [cr('components/variations/variations_switches.cc', '124-130')], review: 'draft' });
write('automation/variations.json', { generated: D, probe: 'variations-capture', captures: 'none yet (needs-probe on reference hosts)' }, vrecs.sort((a, b) => a.id.localeCompare(b.id)));

// ---------------------------------------------------------------- facts
const facts = [
  ['headless', 'new-headless-unified', 'Chrome has unified headless and headful modes; --headless runs the new headless mode, which is "the real Chrome browser"; it creates but does not display platform windows (since Chrome 112).', [HEADLESS, HEADLESS_SHELL]],
  ['headless', 'old-headless-is-chrome-headless-shell', 'Since Chrome 132.0.6793.0 the old headless mode is only available as the standalone chrome-headless-shell binary, a lightweight wrapper around //content that does not share //chrome browser code; Chrome for Testing publishes it since v120.0.6098.0.', [HEADLESS, HEADLESS_SHELL, CFT_README]],
  ['headless', 'headless-new-flag-removed', '--headless=new is unnecessary from Chrome 132 because plain --headless runs the new headless mode (chrome-flags-for-tools.md "Removed flags").', [FLAGS_DOC]],
  ['headless', 'framework-headless-binaries', 'Playwright 1.66.1 launches the chromium-headless-shell executable when headless and no channel is given (passing --headless); Puppeteer 26.3.0 passes --headless=new for headless: true and --headless for headless: "shell".', [pw('chromium/chromium.ts', '348-355,391'), pp('node/ChromeLauncher.ts', '273-278')]],
  ['chrome-for-testing', 'cft-purpose', 'Chrome for Testing is a Chrome flavour for testing and automation, without auto-update, published for every Chrome release; "It should only be used to consume trustworthy content."', [CFT_BLOG, CFT_README]],
  ['chrome-for-testing', 'cft-infobar', 'CfT builds show a Chrome for Testing infobar at startup (BUILDFLAG(CHROME_FOR_TESTING)) unless the test type is gpu or the CommandLineFlagSecurityWarningsEnabled policy is managed false.', [INFOBAR]],
  ['chrome-for-testing', 'cft-variations', 'CfT applies the field-trial testing config by default and, lacking GOOGLE_CHROME_BRANDING, does not fetch the variations seed; branded Chrome does the opposite.', [cr('testing/variations/README.md', '14-17'), cr('components/variations/service/variations_service.cc', '290-309')]],
  ['chrome-for-testing', 'cft-docs-gaps', 'The Chrome for Testing blog and README fetched on 2026-12-20 do not document field-trial, component-updater or API-key differences; those come from source only or remain needs-probe.', [CFT_BLOG, CFT_README]],
  ['webdriver-spec', 'webdriver-active-flag', '"The webdriver-active flag is set to true when the user agent is under remote control. It is initially false." New Session sets it to true; closing the last session sets it to false. navigator.webdriver returns the flag; the mixin "should not be exposed on WorkerNavigator".', [WD_SPEC]],
  ['firefox-remote', 'recommended-prefs', 'The Remote Agent applies a set of recommended preferences unless remote.prefs.recommended is false; the file notes that automation prefs are also set by Puppeteer\'s @puppeteer/browsers firefox.ts.', [ff('remote/shared/RecommendedPreferences.sys.mjs', '16,32,40-43,67')]],
  ['firefox-remote', 'policy-disable', 'Marionette and the Remote Agent refuse to start when the remote.policy.disabled pref is set by enterprise policy.', [FF_MN, ff('remote/components/RemoteAgent.sys.mjs', '37')]],
  ['safaridriver', 'enable', 'safaridriver is off by default; on macOS High Sierra and later run "safaridriver --enable" once (older: Develop > Allow Remote Automation). /usr/bin/safaridriver drives Safari; Safari Technology Preview ships its own driver; each launches only its own Safari.', [APPLE_TEST]],
  ['safaridriver', 'isolation', 'Tests run in automation windows isolated from normal windows, settings and preferences, starting from a clean slate like private browsing, without access to history, AutoFill or other browsing data.', [APPLE_ABOUT]],
  ['safaridriver', 'one-session', 'Only one Safari instance can be active and only one WebDriver session can attach to it at a time.', [APPLE_ABOUT]],
  ['safaridriver', 'glass-pane', 'A transparent glass pane over automation windows catches stray mouse, keyboard and resize interactions; breaking it interrupts the session permanently and leaves the window open for inspection.', [APPLE_ABOUT]],
  ['safaridriver', 'capabilities', 'safari:automaticInspection preloads Web Inspector and the debugger; safari:automaticProfiling starts a timeline recording.', [APPLE_ABOUT]],
  ['safaridriver', 'commands', 'Apple lists 53 W3C endpoints supported since Safari 12 / STP 60 (sessions, timeouts, navigation, windows/frames, element find/state/interaction, execute sync/async, cookies, actions, alerts, screenshots). iOS/iPadOS automation rules were not in the pages fetched (needs a further source).', [APPLE_CMDS]],
  ['agent-signing', 'rfc9421-components', 'RFC 9421 defines Signature-Input and Signature fields, parameters created, expires, nonce, alg, keyid, tag, derived components (@method, @target-uri, @authority, @scheme, @request-target, @path, @query, @query-param, @status) and the ed25519 algorithm (Section 3.3.6).', [spec('https://www.rfc-editor.org/rfc/rfc9421', '2.2, 2.3, 3.3.6, 4')]],
  ['agent-signing', 'rfc9421-caching', 'RFC 9421 Section 5: responses from resources that support Accept-Signature negotiation SHOULD be uncacheable or carry Vary: Accept-Signature so a cache does not return a signature meant for a different request.', [spec('https://www.rfc-editor.org/rfc/rfc9421', '5')]],
  ['agent-signing', 'wba-request', 'draft-ietf-webbotauth-httpsig-protocol-01 (29 Oct 2026): agents MUST cover @authority or @target-uri and the Signature-Agent member; MUST include created, expires (RECOMMENDED ≤ 24 h after created), keyid = base64url JWK SHA-256 thumbprint, tag = "web-bot-auth".', [spec('https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt', '5.2')]],
  ['agent-signing', 'wba-signature-agent', 'Signature-Agent is a Dictionary Structured Header whose members are https URI strings; signers MUST send the dictionary form; verifiers MAY accept the legacy bare-string form.', [spec('https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt', '5.2.1')]],
  ['agent-signing', 'wba-directory', 'The key directory is a JWKS served over HTTPS; at /.well-known/http-message-signatures-directory it MUST use media type application/http-message-signatures-directory+json; example key {kty: OKP, crv: Ed25519}; signing the directory response is RECOMMENDED, not required.', [spec('https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt', '5.5.1, 8.1, 8.2.1, B.1')]],
  ['agent-signing', 'wba-caching', 'Verifiers should cache key directories with normal HTTP caching semantics, cache failed discovery for no more than five minutes, and proxies SHOULD NOT strip Signature or Signature-Agent.', [spec('https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt', '6.6, C.4, C.5')]],
  ['agent-signing', 'verifier-cloudflare', 'Cloudflare verifies Web Bot Auth signatures; it implements the Signature-Agent structured-string form of draft-meunier-http-message-signatures-directory-03 and rejects the later dictionary form; it requires the directory response to be signed per key.', [doc('https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/')]],
  ['agent-signing', 'verifier-aws', 'AWS WAF (Bot Control, CloudFront distributions only) supports Web Bot Auth; verified WBA bots are allowed by default (announced 21 Nov 2025).', [doc('https://aws.amazon.com/about-aws/whats-new/2025/11/aws-waf-web-bot-auth-support')]],
  ['agent-signing', 'verifier-akamai', 'Akamai\'s edge retrieves the bot\'s signature directory and validates the signature using RFC 9421 rules (blog, 10 Nov 2025).', [doc('https://www.akamai.com/blog/security/2025/nov/redefine-trust-web-bot-authentication')]],
  ['agent-signing', 'verifier-vercel', 'Vercel Bot Protection can use HTTP Message Signatures to verify automated traffic (changelog, 12 Aug 2025).', [doc('https://vercel.com/changelog/vercels-bot-verification-now-supports-web-bot-auth')]],
  ['agent-signing', 'signer-google', 'Google signs some agent requests (experimental) with Signature-Agent: g="https://agent.bot.goog" and publishes keys at https://agent.bot.goog/.well-known/http-message-signatures-directory.', [doc('https://developers.google.com/crawling/docs/crawlers-fetchers/web-bot-auth')]],
  ['agent-signing', 'verifier-libraries', 'Independent RFC 9421 implementations usable for interop: cloudflare/web-bot-auth (npm web-bot-auth 0.3.0, http-message-sig 0.4.0; Rust crates), pyauth http-message-signatures 3.1.0 (PyPI), yaronf/httpsign (Go, RFC 9421).', [doc('https://github.com/cloudflare/web-bot-auth'), doc('https://pypi.org/project/http-message-signatures/'), doc('https://pkg.go.dev/github.com/yaronf/httpsign')]],
  ['bidi', 'support-matrix', 'The WebDriver BiDi module/command support matrix (Chromium via chromium-bidi 17.0.2 vendored in Chromium 159, Firefox, WebKit) is maintained by R5 in research/emulation/bidi-support.json and is not duplicated here.', [cr('third_party/chromium-bidi/src/bidiMapper/CommandProcessor.ts', '173')]],
];
write('automation/facts.json', { generated: D }, facts.map(([topic, id, statement, sources]) => ({ id: `${topic}:${id}`, topic, statement, status: /needs-probe|needs a further source/.test(statement) ? 'partial' : 'sourced', sources, review: 'draft' })));

// ---------------------------------------------------------------- probe definitions
const probes = [
  { id: 'webdriver-active', purpose: 'Fill the indicator matrix cells marked needs-probe.', hosts: ['reference Windows 11 host', 'reference Ubuntu 24.04 host', 'reference macOS host (Safari 27.3)'], browsers: ['chrome-159', 'edge-159', 'brave-1.101', 'firefox-162', 'safari-27.3', 'Playwright bundled chromium/chromium-headless-shell/firefox/webkit 1.66.1'], modes: [...new Set(matrix.map((m) => m.mode))], steps: ['Serve a local page that reads navigator.webdriver (value and typeof, and Object.getOwnPropertyDescriptor on Navigator.prototype) in: top window, same-origin iframe, cross-origin iframe (separate site so it is an OOPIF in Chromium), dedicated worker, shared worker, service worker.', 'Launch the browser in each mode, load the page, record each realm\'s result and the visible browser UI (screenshot of window chrome).', 'For Firefox, also read the value before and after starting the Remote Agent in an already-open document ([Cached] behaviour).'], output: 'research/automation/probe-runs/webdriver-active/<host>/<browser>-<mode>.json', status: 'needs-probe' },
  { id: 'cdp-side-effects', purpose: 'Record observable state before and after each CDP command devicelab issues.', hosts: ['reference Windows 11 host'], browsers: ['chrome-159'], commands: cdp.map((c) => c.command), steps: ['Probe page logs objects with getters to console before attach and counts getter invocations after Runtime.enable.', 'Measure Error.stack depth/format, performance.now() gaps and frame/worker start latency with and without Target.setAutoAttach(waitForDebuggerOnStart).', 'Enumerate window properties, document.currentScript, and Function.prototype.toString of built-ins before and after Page.addScriptToEvaluateOnNewDocument (isolated world) and Page.createIsolatedWorld.', 'Repeat with Debugger.enable.'], output: 'research/automation/probe-runs/cdp-side-effects/<host>/<command>.json', status: 'needs-probe' },
  { id: 'ordinary-vs-automated', purpose: 'Confirm the observed page-visible effect of every ordinary-vs-automated.json item.', hosts: ['reference Windows 11 host', 'reference Ubuntu 24.04 host'], browsers: ['chrome-159', 'edge-159', 'brave-1.101', 'firefox-162'], steps: ['Run the timing, feature and probe suites in an ordinary install with a used profile, then under Playwright 1.66.1, Puppeteer 26.3.0 and ChromeDriver/geckodriver with their defaults.', 'Diff results per item; record which differences are page-visible.'], output: 'research/automation/probe-runs/ordinary-vs-automated/<host>/<browser>.json', status: 'needs-probe' },
  { id: 'variations-capture', purpose: 'Store the variations seed and active variations of ordinary branded installs.', hosts: ['reference hosts per country/channel'], browsers: ['chrome-159 stable', 'chrome-161 beta', 'edge-159 (own experimentation service; capture method to be established)'], steps: ['Copy chrome://version "Variations" and "Command-line variations" text.', 'Copy the variations seed entries from the profile\'s Local State file (keys named in components/variations; see variations_switches.cc variations-test-seed-path description).', 'Record country, channel and date.'], output: 'research/automation/variations-captures/<browser>-<version>-<channel>-<country>.json', status: 'needs-probe' },
  { id: 'signature-interop', purpose: 'R14.4: verify devicelab request signatures with independent RFC 9421 verifiers.', hosts: ['any'], verifiers: ['cloudflare/web-bot-auth (TypeScript)', 'pyauth http-message-signatures (Python)', 'yaronf/httpsign (Go)'], steps: ['Blocked until devicelab\'s signer exists; then sign requests per draft-ietf-webbotauth-httpsig-protocol-01 and verify with each library.'], output: 'research/automation/probe-runs/signature-interop/<verifier>.json', status: 'blocked' },
];
const probeSources = { 'webdriver-active': [WD_SPEC, RF, FF_NAV, WK_NWD], 'cdp-side-effects': [CDP_DATA, v8('src/inspector/v8-runtime-agent-impl.cc', '1204-1237')], 'ordinary-vs-automated': [FLAGS_DOC], 'variations-capture': [cr('components/variations/variations_switches.cc', '94,124-130')], 'signature-interop': [spec('https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt', '5.2'), doc('https://github.com/cloudflare/web-bot-auth')] };
write('automation/probes.json', { generated: D }, probes.map((p) => ({ ...p, sources: probeSources[p.id], review: 'draft' })));
console.log('matrix', matrix.length, 'cdp', cdp.length, 'diffs', diffs.length, 'variations', vrecs.length, 'facts', facts.length, 'probes', probes.length);
