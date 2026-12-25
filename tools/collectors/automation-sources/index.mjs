// automation-sources: fetches the browser and framework source files R14's prose cites and records
// the line number and text of every cited statement, so each citation can be re-checked at the pinned
// revision (and re-located automatically when a living-track re-run moves to a new revision).
// Usage: node tools/collectors/automation-sources/index.mjs
import { fetchCached, raw, googlesource, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'automation-sources';
const D = '2026-12-20';
const CR = '159.0.8154.112';
const FF = 'FIREFOX_162_0_1_RELEASE';
const WK = 'WebKit-7625.2.8.18.3';
const V8 = 'ac27cdef9f6b34eb0df0842974001cc4fcca4dbc'; // v8_revision in chromium/src DEPS at 159.0.8154.112
const PW = 'v1.66.1';
const PP = 'puppeteer-v26.3.0';

const chromium = (path, topic, patterns) => ({ repo: 'chromium/src', mirror: 'chromium/chromium', revision: CR, path, topic, patterns });
const gecko = (path, topic, patterns) => ({ repo: 'mozilla-firefox/firefox', mirror: 'mozilla-firefox/firefox', revision: FF, path, topic, patterns });
const webkit = (path, topic, patterns) => ({ repo: 'WebKit/WebKit', mirror: 'WebKit/WebKit', revision: WK, path, topic, patterns, githubRaw: true });
const v8 = (path, topic, patterns) => ({ repo: 'v8/v8', revision: V8, path, topic, patterns, googlesource: 'v8/v8' });
const pw = (path, topic, patterns) => ({ repo: 'microsoft/playwright', mirror: 'microsoft/playwright', revision: PW, path, topic, patterns });
const pp = (path, topic, patterns) => ({ repo: 'puppeteer/puppeteer', mirror: 'puppeteer/puppeteer', revision: PP, path, topic, patterns });

export const FILES = [
  chromium('DEPS', 'pins', ["'v8_revision'"]),
  chromium('content/child/runtime_features.cc', 'webdriver-chromium', ['{wrf::EnableAutomationControlled, switches::kEnableAutomation, true}', '{wrf::EnableAutomationControlled, switches::kHeadless, true}', '{wrf::EnableAutomationControlled, switches::kRemoteDebuggingPipe, true}', 'switches::kDisableBackgroundTimerThrottling, false}', 'Set EnableAutomationControlled if the caller passes', 'EnableAutomationControlled unset to ensure the browser behaves as it does', 'port == 0']),
  chromium('third_party/blink/renderer/core/frame/navigator.cc', 'webdriver-chromium', ['bool Navigator::webdriver() const', 'if (RuntimeEnabledFeatures::AutomationControlledEnabled())', 'probe::ApplyAutomationOverride(GetExecutionContext(), automation_enabled);']),
  chromium('third_party/blink/renderer/core/frame/navigator_automation_information.idl', 'webdriver-chromium', ['interface mixin NavigatorAutomationInformation', 'readonly attribute boolean webdriver;']),
  chromium('third_party/blink/renderer/core/frame/navigator.idl', 'webdriver-chromium', ['Navigator includes NavigatorAutomationInformation;']),
  chromium('third_party/blink/renderer/core/workers/worker_navigator.idl', 'webdriver-chromium', ['WorkerNavigator includes']),
  chromium('third_party/blink/renderer/platform/runtime_enabled_features.json5', 'webdriver-chromium', ['name: "AutomationControlled"']),
  chromium('third_party/blink/renderer/core/inspector/inspector_emulation_agent.cc', 'cdp', ['protocol::Response InspectorEmulationAgent::setAutomationOverride(', 'automation_override_.Set(enabled);', 'enabled |= automation_override_.Get();', 'setAutomationOverride(false);']),
  chromium('content/browser/renderer_host/render_process_host_impl.cc', 'webdriver-chromium', ['void RenderProcessHostImpl::PropagateBrowserCommandLineToRenderer(', 'switches::kEnableAutomation,', 'switches::kRemoteDebuggingPipe,', 'switches::kRemoteDebuggingPort,']),
  chromium('headless/lib/browser/headless_content_browser_client.cc', 'headless', ['command_line->AppendSwitchASCII(::switches::kHeadless, "old");']),
  chromium('chrome/browser/ui/startup/infobar_utils.cc', 'indicators-chromium', ['bool ShouldShowBadFlagsSecurityWarnings()', 'prefs::kCommandLineFlagSecurityWarningsEnabled);', 'The warnings can only be disabled by policy.', 'bool IsAutomationEnabled()', '#if BUILDFLAG(CHROME_FOR_TESTING)', 'ChromeForTestingInfoBarDelegate::Create();', 'AutomationInfoBarDelegate::Create();', 'These info bars are not shown when the browser is being controlled by', 'if (startup_command_line.HasSwitch(switches::kTestType) ||']),
  chromium('chrome/browser/ui/startup/automation_infobar_delegate.cc', 'indicators-chromium', ['IDS_CONTROLLED_BY_AUTOMATION', 'bool AutomationInfoBarDelegate::ShouldExpire(']),
  chromium('chrome/test/chromedriver/chrome_launcher.cc', 'framework-chromedriver', ['const char* const kCommonSwitches[] = {', '"enable-automation",', 'const char* const kDesktopSwitches[] = {', '"test-type=webdriver",', 'switches.SetSwitch("remote-debugging-port", "0");']),
  chromium('components/variations/service/variations_service.cc', 'variations', ['// Variations seed fetching is only enabled in official Chrome builds, if a URL', 'bool IsFetchingEnabled() {', '#if BUILDFLAG(GOOGLE_CHROME_BRANDING)', 'switches::kDisableVariationsSeedFetch)) {', 'Not performing repeated fetching in unofficial build without --']),
  chromium('build/config/chrome_build.gni', 'variations', ['is_chrome_branded = false', '# Whether to enable the Chrome for Testing (CfT) flavor. This arg is not', '# compatible with `is_chrome_branded`.', 'is_chrome_for_testing = false']),
  chromium('testing/variations/README.md', 'variations', ['will be used as the default for Chromium builds', 'Chrome for Testing branded', 'Chrome branded builds do not use these definitions by default', '`--disable-field-trial-config` switch', 'will be skipped.']),
  chromium('components/variations/variations_switches.cc', 'variations', ['kDisableFieldTrialTestingConfig[]', 'kEnableFieldTrialTestingConfig[]', 'kFakeVariationsChannel[]', 'kForceFieldTrialParams[]', 'kVariationsOverrideCountry[]', 'kVariationsTestSeedJsonPath[]', 'kVariationsServerURL[]', 'kVariationsStateFile[]', 'kDisableVariationsSeedFetch[]', 'kAcceptEmptySeedSignatureForTesting[]', 'kDisableVariationsSafeMode[]', 'kVariationsSeedVersion[]']),
  chromium('base/base_switches.h', 'variations', ['kDisableFeatures[]', 'kEnableFeatures[]', 'kForceFieldTrials[]']),
  chromium('ui/base/pointer/pointer_device.h', 'framework-playwright', ['POINTER_TYPE_FINE = 1 << 2,', 'HOVER_TYPE_HOVER = 1 << 1,']),
  v8('src/inspector/v8-runtime-agent-impl.cc', 'cdp', ['Response V8RuntimeAgentImpl::enable() {', 'm_session->reportAllContexts(this);', 'setMaxCallStackSizeToCapture(', 'm_inspector->ensureConsoleMessageStorage(m_session->contextGroupId());', '// The message queue can be cleared by a getter during message formatting.', 'if (!reportMessage(&message, false)) {', 'Response V8RuntimeAgentImpl::disable() {']),
  v8('src/inspector/v8-debugger-agent-impl.cc', 'cdp', ['void V8DebuggerAgentImpl::enableImpl() {', 'm_debugger->enable();', 'm_debugger->getCompiledScripts(m_session->contextGroupId(), this);', 'didParseSource(std::move(script));', 'Response V8DebuggerAgentImpl::enable(std::optional<double> maxScriptsCacheSize,', 'return Response::ServerError("Script execution is prohibited");']),
  gecko('dom/base/Navigator.cpp', 'webdriver-firefox', ['bool Navigator::Webdriver() {', '#ifdef ENABLE_WEBDRIVER', 'marionette->GetIsBrowserAutomationRunning(&isBrowserAutomationRunning);', 'agent->GetIsBrowserAutomationRunning(&isBrowserAutomationRunning);']),
  gecko('dom/webidl/Navigator.webidl', 'webdriver-firefox', ['interface mixin NavigatorAutomationInformation {', '[Constant, Cached]', 'Navigator includes NavigatorAutomationInformation;']),
  gecko('dom/webidl/WorkerNavigator.webidl', 'webdriver-firefox', ['WorkerNavigator includes']),
  gecko('remote/components/RemoteAgent.sys.mjs', 'webdriver-firefox', ['const PREF_DYNAMIC_START_ENABLED = "remote.experimental.dynamicstart.enabled";', 'get isBrowserAutomationRunning() {', 'return this.running && this.#isBrowserAutomation;', 'updateWebdriverActiveFlag(value) {', 'value && this.#isBrowserAutomation', 'this.updateWebdriverActiveFlag(true);', 'this.updateWebdriverActiveFlag(false);', 'True if the server is started for regular browser automation (as', 'const { isBrowserAutomation = true } = options;', '--remote-debugging-port [<port>] Start the Firefox Remote Agent,']),
  gecko('remote/components/Marionette.sys.mjs', 'webdriver-firefox', ['Marionette is disabled by enterprise policy', 'get isBrowserAutomationRunning() {', 'this.updateWebdriverActiveFlag(true);', '--marionette       Enable remote control server.']),
  gecko('remote/shared/RecommendedPreferences.sys.mjs', 'webdriver-firefox', ['"remote.prefs.recommended",', 'remote.prefs.recommended has been set to false.', '- remote/test/puppeteer/packages/browsers/src/browser-data/firefox.ts']),
  gecko('browser/base/content/browser.js', 'indicators-firefox', ['const gRemoteControl = {', '"browser.chrome.disableRemoteControlCueForTests",', 'mainWindow.setAttribute("remotecontrol", "true");', 'return "DevTools";', 'return "Marionette";', 'return "RemoteAgent";']),
  gecko('browser/base/content/browser-init.js', 'indicators-firefox', ['Services.obs.addObserver(gRemoteControl, "marionette-listening");', 'Services.obs.addObserver(gRemoteControl, "remote-listening");', 'Services.obs.addObserver(gRemoteControl, "devtools-socket");']),
  gecko('browser/themes/shared/urlbar.css', 'indicators-firefox', [':root[remotecontrol] {', 'list-style-image: url(chrome://browser/content/static-robot.png);', 'background-image: repeating-linear-gradient(-45deg, rgba(255, 60, 60, 0.25) 0 25px, rgba(175, 0, 0, 0.25) 25px 50px);']),
  webkit('Source/WebCore/Modules/webdriver/NavigatorWebDriver.cpp', 'webdriver-webkit', ['bool NavigatorWebDriver::isControlledByAutomation(const Navigator& navigator)', 'switch (frame->settings().navigatorWebDriverActivePolicy()) {', 'case NavigatorWebDriverActivePolicy::Enabled:', 'case NavigatorWebDriverActivePolicy::Disabled:', 'return frame->page()->isControlledByAutomation();', 'bool NavigatorWebDriver::webdriver(const Navigator& navigator)']),
  webkit('Source/WebCore/Modules/webdriver/Navigator+WebDriver.idl', 'webdriver-webkit', ['] partial interface Navigator {', 'readonly attribute boolean webdriver;']),
  webkit('Source/WebCore/page/WorkerNavigator.idl', 'webdriver-webkit', ['WorkerNavigator includes']),
  webkit('Source/WebCore/page/Navigator.cpp', 'webdriver-webkit', ['if (frame->page()->isControlledByAutomation()) {']),
  pw('packages/playwright-core/src/server/chromium/crPage.ts', 'cdp', ["this.utilityWorldName = `__playwright_utility_world_${this._page.guid}`;", "this._client.send('Page.enable'),", "void this._client._sendMayFail('Page.createIsolatedWorld', {", 'grantUniveralAccess: true,', "this._client.send('Runtime.enable', {}),", "this._client.send('Page.addScriptToEvaluateOnNewDocument', {", "this._client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),", "promises.push(this._client.send('Emulation.setFocusEmulationEnabled', { enabled: true }));", "promises.push(this._client.send('Runtime.runIfWaitingForDebugger'));", "await this._client.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript.source, worldName, runImmediately });"]),
  pw('packages/playwright-core/src/server/chromium/crBrowser.ts', 'cdp', ["await session.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });"]),
  pw('packages/playwright-core/src/server/chromium/crServiceWorker.ts', 'cdp', ["session.send('Runtime.enable', {}).catch(e => {});", "session.send('Runtime.runIfWaitingForDebugger').catch(e => {});"]),
  pw('packages/playwright-core/src/server/chromium/chromium.ts', 'framework-playwright', ["return options.headless ? 'chromium-headless-shell' : 'chromium';", "chromeArguments.push('--remote-debugging-pipe');"]),
  pp('packages/puppeteer-core/src/cdp/FrameManager.ts', 'cdp', ["client.send('Runtime.enable').then(() => {", "await session.send('Page.addScriptToEvaluateOnNewDocument', {", ".send('Page.createIsolatedWorld', {", 'grantUniveralAccess: true,']),
  pp('packages/puppeteer-core/src/cdp/TargetManager.ts', 'cdp', ["await this.#connection.send('Target.setAutoAttach', {", 'waitForDebuggerOnStart: true,', "await session.send('Runtime.runIfWaitingForDebugger').catch(error => {"]),
  pp('packages/puppeteer-core/src/common/util.ts', 'cdp', ['export const UTILITY_WORLD_NAME']),
];

function urlFor(f) {
  if (f.googlesource) return { url: googlesource(f.googlesource, f.revision, f.path), base64: true };
  if (f.githubRaw) return { url: `https://github.com/${f.mirror}/raw/${f.revision}/${f.path}`, base64: false };
  return { url: raw(f.mirror, f.revision, f.path), base64: false };
}

const records = [];
const missing = [];
for (const f of FILES) {
  const { url, base64 } = urlFor(f);
  let text;
  try {
    text = await fetchCached(C, f.revision, url, f.path, { base64 });
  } catch (e) {
    missing.push({ path: f.path, revision: f.revision, error: e.message });
    continue;
  }
  const lines = text.split('\n');
  for (const p of f.patterns) {
    const hits = [];
    lines.forEach((l, i) => { if (l.includes(p)) hits.push(i + 1); });
    if (!hits.length) missing.push({ path: f.path, revision: f.revision, pattern: p });
    records.push({
      id: `${f.repo}:${f.path}#${p}`, topic: f.topic, repo: f.repo, path: f.path, revision: f.revision, pattern: p,
      found: hits.length > 0, lines: hits.join(','),
      text: hits.slice(0, 3).map((n) => lines[n - 1].trim()),
      sources: [{ kind: 'source', repo: f.repo, path: f.path, revision: f.revision, ...(hits.length ? { lines: hits.join(',') } : {}), checked: D }],
      review: 'draft',
    });
  }
}
records.sort((a, b) => a.id.localeCompare(b.id));
const out = await writeRecords('automation/source-excerpts.json', { collector: C, revision: { chromium: CR, firefox: FF, webkit: WK, v8: V8, playwright: PW, puppeteer: PP }, generated: D, missing }, records);
console.log(`wrote ${records.length} excerpts to ${out}; missing: ${missing.length}`);
for (const m of missing) console.log('MISSING', JSON.stringify(m));
