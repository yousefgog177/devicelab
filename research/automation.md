# R14: Automation protocols and instrumentation (first pass, 2026-12-20)

Status: draft. Pins: Chromium 159.0.8154.112, Firefox `FIREFOX_162_0_1_RELEASE`, WebKit `WebKit-7625.2.8.18.3` (27.2 branch, standing in for Safari 27.3), V8 `ac27cdef9f6b34eb0df0842974001cc4fcca4dbc` (from Chromium's DEPS), Playwright v1.66.1, Puppeteer 26.3.0, devtools-protocol 0.0.1778351.

This pass collects facts only. It describes how each protocol attaches, what each framework passes at launch, which automation indicators each browser exposes, and how automated sessions differ from ordinary installs. Wherever a page-visible effect needs a real launch on a reference host, the record says `needs-probe` and points to a probe definition in `automation/probes.json`.

Citations below use the form `path:lines @revision`. Each one is also a record in `automation/source-excerpts.json` (collector `automation-sources`), which stores the matched line text so it can be checked again.

## Outputs

| File | Records | What it holds |
|---|---|---|
| `automation/framework-defaults.json` | 1,729 | Every default switch, feature, argument, environment variable and Firefox pref for Playwright 1.66.1, 1.65.2, 1.64.1, 1.60.0 and 1.59.0, Puppeteer 26.3.0, 26.2.0, 26.1.0 and 25.19.0, and ChromeDriver 159. Each one is classified, with its effect and source (collector `automation-defaults`). The header gives counts per class and the switches added or removed between versions. |
| `automation/indicator-matrix.json` | 31 | Browser × version × mode, with the `navigator.webdriver` value in six realms and the visible and launch-side indicators. |
| `automation/cdp-side-effects.json` | 8 | Protocol descriptions and source facts for the CDP commands the frameworks send. The page-visible effect of each is `needs-probe`. |
| `automation/ordinary-vs-automated.json` | 183 | Differences between an ordinary install and an automated session for each M1 browser, each with its page-visible effect. Observation of each is `needs-probe`. |
| `automation/variations.json` | 27 | Variations and field-trial switches by role, plus three sourced facts about build flavours. |
| `automation/facts.json` | 30 | Headless modes, Chrome for Testing, the WebDriver spec flag, the Firefox remote agent, safaridriver rules, and agent signing (RFC 9421 and Web Bot Auth). |
| `automation/source-excerpts.json` | 155 | Line-anchored excerpts behind the citations. |
| `automation/probes.json` | 5 | Probe definitions as data: `webdriver-active`, `cdp-side-effects`, `ordinary-vs-automated`, `variations-capture`, `signature-interop`. |

The WebDriver BiDi support matrix is R5's (`research/emulation/bidi-support.json`) and is not repeated here. The CDP domain and experimental tables are also R5's (`research/emulation/cdp-protocol.json`). Chromium switch definitions come from R5's `research/emulation/chromium-switches.json` plus eight more headers this collector reads. Feature defaults come from R2's `research/browsers/chromium-features.json`.

## 1. How each protocol attaches

- **Playwright → Chromium.**
  - Launches with `--remote-debugging-pipe` and a temporary `--user-data-dir` (`packages/playwright-core/src/server/chromium/chromium.ts:327-334 @v1.66.1`).
  - Sets up sessions with `Target.setAutoAttach {autoAttach, waitForDebuggerOnStart: true, flatten: true}` at browser level (`crBrowser.ts:91`) and on every page or frame session (`crPage.ts:588`). On each session it then sends `Page.enable`, `Runtime.enable`, a named utility world `__playwright_utility_world_<guid>` created with `grantUniveralAccess: true`, and `Emulation.setFocusEmulationEnabled` on the main frame. It resumes each target with `Runtime.runIfWaitingForDebugger` (`crPage.ts:111,544-633`).
  - In headless mode with no channel, it runs the `chromium-headless-shell` executable (`chromium.ts:391`).
- **Playwright → Firefox and WebKit.**
  - Firefox: Playwright drives its own patched Firefox over Juggler with `-juggler-pipe` (`firefox/firefox.ts:110`). It configures the build with `browser_patches/firefox/preferences/playwright.cfg`, which holds 171 prefs at v1.66.1. It does not drive stock Firefox 162.
  - WebKit: Playwright drives its own WebKit build with `--inspector-pipe`, or with `--remote-debugging-port=0` for the `webkit-wsl` channel (`webkit/webkit.ts:109`).
- **Puppeteer → Chrome.**
  - Uses `--remote-debugging-port=0` by default, or `--remote-debugging-pipe` with `pipe: true` (`packages/puppeteer-core/src/node/ChromeLauncher.ts:100-102 @puppeteer-v26.3.0`).
  - Sets `Target.setAutoAttach {waitForDebuggerOnStart: true}` through `TargetManager` (`cdp/TargetManager.ts:171-172,525`).
  - On each frame session sends `Runtime.enable`, plus a utility world registered with `Page.addScriptToEvaluateOnNewDocument` and `Page.createIsolatedWorld {grantUniveralAccess: true}` (`cdp/FrameManager.ts:323,731-748`).
- **Puppeteer → Firefox.** Puppeteer launches stock Firefox with `--remote-debugging-port=<port|0>`, which starts the Remote Agent (WebDriver BiDi) (`node/FirefoxLauncher.ts:70-82`). It writes 74 prefs to `user.js` through `@puppeteer/browsers` (`packages/browsers/src/browser-data/firefox.ts`), plus `fission.webContentIsolationStrategy=0`.
- **ChromeDriver 159.**
  - Always adds `kCommonSwitches`: `--disable-popup-blocking`, `--enable-automation`, `--allow-pre-commit-input`, `--disable-features=IgnoreDuplicateNavs`, `--disable-features=Prewarm`, background-networking, timer and occlusion switches.
  - On desktop it also adds `kDesktopSwitches`, which include `--test-type=webdriver`, `--password-store=basic` and `--use-mock-keychain`.
  - If the caller gives neither `--remote-debugging-port` nor `--remote-debugging-pipe`, it sets `--remote-debugging-port=0` (`chrome/test/chromedriver/chrome_launcher.cc:87-114,199-202 @159.0.8154.112`).
- **Firefox remote protocols.**
  - `--marionette` starts Marionette ("Enable remote control server", `remote/components/Marionette.sys.mjs:486`).
  - `--remote-debugging-port [<port>]` starts the Remote Agent (`RemoteAgent.sys.mjs:653`).
  - Either one refuses to start under the enterprise-policy pref `remote.policy.disabled`.
  - The Remote Agent applies its recommended preferences unless `remote.prefs.recommended` is false (`remote/shared/RecommendedPreferences.sys.mjs:16,32`).
- **safaridriver.**
  - A W3C WebDriver HTTP server (`/usr/bin/safaridriver`), off by default and enabled once with `safaridriver --enable`.
  - Allows one Safari instance and one session at a time.
  - Apple lists 53 supported endpoints since Safari 12 / STP 60. Sources: [About WebDriver for Safari](https://developer.apple.com/documentation/webkit/about-webdriver-for-safari), [Testing with WebDriver in Safari](https://developer.apple.com/documentation/webkit/testing-with-webdriver-in-safari), [macOS WebDriver commands](https://developer.apple.com/documentation/webkit/macos-webdriver-commands-for-safari-12-and-later).
  - The pages fetched do not cover iOS/iPadOS automation rules.

## 2. Framework default switches (R14.1)

`automation-defaults` extracts the switches statically from each release's launcher source and classifies all of them; the header's `unclassified` list is empty. There are four classes:

| Class | Meaning |
|---|---|
| `page-behaviour` | Changes what a page observes or how it runs. |
| `automation-indicator` | Marks the session as automated. |
| `profile-hygiene` | Profile, updater, background-network and process settings. |
| `diagnostics` | Crash reporting, logging, DevTools and PDF output. |

Each effect line comes from the Chromium definition comment at 159.0.8154.112 where one exists (`effectSource: chromium-definition`), otherwise from a classification note with its own source, otherwise from the framework's code comment.

Findings:

- **Playwright dropped `--enable-automation` in 1.60.0.** Releases up to 1.59.0 passed `assistantMode ? '' : '--enable-automation'` and, in assistant mode, `--disable-features=AutomationControlled` (`chromiumSwitches.ts:47,86 @v1.59.0`). From 1.60.0 neither appears. Playwright still always launches with `--remote-debugging-pipe`, so `navigator.webdriver` stays true (§3).
- **Playwright 1.64.1 → 1.66.1 changes:**
  - Added: `--disable-stack-profiler`, `--do-not-de-elevate`, `--optimization-guide-performance-class=8`, a separate `--enable-features` list (`CDPScreenshotNewSurface`, `SkipListAccountsWithoutGaiaCookies`), and disabled features `HttpsFirstBalancedModeAutoEnable`, `PreconnectToSearch`, `TcpPortRandomizationWin` and `SuppressFullscreenFromUnfocusedView`.
  - Removed: `--disable-client-side-phishing-detection`, `--export-tagged-pdf`, and the disabled features `Translate`, `AutoDeElevate`, `DialMediaRouteProvider` and `GlobalMediaControls`.
  - The Firefox environment gained `MOZ_REMOTE_SETTINGS_DISABLED=1`.
  - The full per-pair lists are in the header field `changes`.
- **Puppeteer's Chrome defaults are identical across 25.19.0, 26.1.0, 26.2.0 and 26.3.0.**
  - It passes `--enable-automation`.
  - Enabled features: `PdfOopif`.
  - Disabled features: `Translate`, `AcceptCHFrame`, `MediaRouter`, `OptimizationHints`, `WebUIReloadButton`, `WebUIOmniboxPopup` and `WebUIOmniboxAimPopup`, plus `ProcessPerSiteUpToMainFrameThreshold` and `IsolateSandboxedIframes` unless `PUPPETEER_TEST_EXPERIMENTAL_CHROME_FEATURES=true`.
- **Page-behaviour switches shared by Playwright and Puppeteer:**
  - background and timer throttling: `--disable-background-timer-throttling`, `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`
  - `--disable-ipc-flooding-protection`, `--disable-popup-blocking`, `--disable-prompt-on-repost`
  - `--force-color-profile=srgb`, `--allow-pre-commit-input`
  - in headless mode: `--hide-scrollbars` and `--mute-audio`
- **Page-behaviour switches only Playwright adds:**
  - `--disable-back-forward-cache` and `--disable-field-trial-config`
  - disabled features `ThirdPartyStoragePartitioning`, `HttpsUpgrades` and `PaintHolding`
  - in headless mode, `--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4`. In `ui/base/pointer/pointer_device.h:55,69` the value 2 is `HOVER_TYPE_HOVER` and 4 is `POINTER_TYPE_FINE`.
  - `--disable-background-timer-throttling` maps in the renderer to `EnableTimerThrottlingForBackgroundTabs(false)` (`content/child/runtime_features.cc:343`).
- **Gaps.**
  - Seven Chromium switches have no definition in the switch files read (R5's 23 files plus 14 more): `--disable-client-side-phishing-detection`, `--disable-hang-monitor`, `--disable-infobars`, `--export-tagged-pdf`, `--generate-pdf-document-outline`, `--no-service-autorun` and `--optimization-guide-performance-class`. Their records say `chromiumDefinition: not-found` and take the effect from chrome-flags-for-tools.md or the framework comment. Two more, `--disable-edgeupdater` and `--edge-skip-compat-layer-relaunch`, are Edge-only and recorded as `not-in-chromium`.
  - Twenty-three feature names (for example `MediaRouter`, `Translate`, `OptimizationHints`; two of them, `msForceBrowserSignIn` and `msEdgeUpdateLaunchServicesPreferredVersion`, are Edge-only) are not in R2's feature table; those records say `chromiumDefault: not-found` or `not-in-chromium`.
  - Firefox prefs (187 distinct) are classified by ordered prefix rules plus explicit overrides, recorded in `classifiedBy`, and take their effect from the framework comment.

## 3. `navigator.webdriver` and automation indicators (R14.2)

**Spec.** "The webdriver-active flag is set to true when the user agent is under remote control. It is initially false." New Session sets it and closing the last session clears it. `Navigator includes NavigatorAutomationInformation`, and the spec notes that the mixin "should not be exposed on WorkerNavigator" ([WebDriver ED 26 Nov 2026 §4, §8.1](https://w3c.github.io/webdriver/#interface)). All three engines follow this. The attribute exists on `Navigator` only:

- Chromium: `navigator.idl:33`, `worker_navigator.idl:36-41`
- Gecko: `Navigator.webidl:41`, `WorkerNavigator.webidl`
- WebKit: `Navigator+WebDriver.idl:29-30`, `WorkerNavigator.idl:37-46`

As a result every worker realm in the matrix reads `not-exposed`, from source.

**Chromium 159.**
- `Navigator::webdriver()` returns true when the runtime feature `AutomationControlled` is on. Otherwise it returns the DevTools override (`navigator.cc:81-88`).
- The renderer turns `AutomationControlled` on when its command line has `--enable-automation`, `--headless` or `--remote-debugging-pipe`, or `--remote-debugging-port=0` (`content/child/runtime_features.cc:345-347,388-403`).
- A specific port leaves the feature off, "to ensure the browser behaves as it does when not under automation control" (same file, line 394).
- `--enable-automation`, `--remote-debugging-pipe` and `--remote-debugging-port` are propagated to every renderer (`render_process_host_impl.cc:3931-3936,3982,4024-4025`). Same-origin and cross-origin iframes therefore see the same value.
- `chrome-headless-shell` appends `--headless=old` to every child process (`headless_content_browser_client.cc:309-311`).
- The fetched sources do not show `--headless` reaching renderers in the new headless mode of the Chrome binary. That cell is `needs-probe`; in practice every framework also passes pipe, port 0 or `--enable-automation`.
- `Emulation.setAutomationOverride` (experimental) ORs into the value. It can turn `navigator.webdriver` on but not off, and is reset when the agent is disabled (`inspector_emulation_agent.cc:334,1221-1227,1269-1271`).

**Chromium visible indicators.**
- With `--enable-automation`, a headed browser shows the automation infobar (`AutomationInfoBarDelegate`, string `IDS_CONTROLLED_BY_AUTOMATION`). Chrome for Testing builds additionally show the Chrome for Testing infobar.
- Both infobars are suppressed only when the `CommandLineFlagSecurityWarningsEnabled` policy is managed and false (`infobar_utils.cc:75-87,96-99,182-206`).
- `--enable-automation` or `--test-type` also suppresses the later startup infobars and the session-restore bubble (`infobar_utils.cc:226-231`).
- Playwright's comment says `--disable-infobars` hides the Chrome for Testing infobar and that other builds ignore it. No definition was found in the files read, and chrome-flags-for-tools.md lists it as removed in May 2019.

**Firefox 162.**
- `Navigator::Webdriver()` (only `#ifdef ENABLE_WEBDRIVER`) returns true when Marionette's or the Remote Agent's `isBrowserAutomationRunning` is true (`dom/base/Navigator.cpp:2376-2398`).
- Both servers set the WebDriver-active shared flag when they start listening, not per session (`RemoteAgent.sys.mjs:160-167,336`; `Marionette.sys.mjs:310`). This differs from the spec, which ties the flag to sessions.
- A Remote Agent started at runtime with `isBrowserAutomation: false`, described in the JSDoc as "tooling, agentic assisted browsing etc.", keeps the flag false. It requires `remote.experimental.dynamicstart.enabled` (`RemoteAgent.sys.mjs:34,140-142,566-578`).
- The attribute is `[Constant, Cached]`, so a Navigator object keeps the first value it reads (`Navigator.webidl:313-317`).
- Visible cue: when Marionette, the Remote Agent or a DevTools socket that is not from the Browser Toolbox is running, `gRemoteControl` sets `remotecontrol="true"` on the window (`browser/base/content/browser.js:4164-4214`, observers at `browser-init.js:511-513`). The CSS then shows a robot icon (`static-robot.png`) and a red diagonal-striped address bar (`browser/themes/shared/urlbar.css:1056-1073`).
- Headless mode alone does not set `navigator.webdriver`.

**WebKit / Safari.**
- `NavigatorWebDriver::isControlledByAutomation()` follows the setting `NavigatorWebDriverActivePolicy`: `Enabled` returns true, `Disabled` returns false, and `Auto`, the default, returns `Page::isControlledByAutomation()` (`Source/WebCore/Modules/webdriver/NavigatorWebDriver.cpp:46-61`; preference record in R2's `webkit-prefs.json`, `UnifiedWebPreferences.yaml:5912-5922`).
- Apple's docs describe automation windows "recognize[d]… by their orange Smart Search field", isolated from normal browsing data like a private session. A transparent "glass pane" catches stray input; "breaking" it ends the session and leaves the window open.
- The `navigator.webdriver` value inside a safaridriver window is expected to be true but is `needs-probe`.
- WebKit also resolves a Web Share request without showing a share sheet when the page is controlled by automation (`Source/WebCore/page/Navigator.cpp:228`).

**Matrix coverage.**

| Browser | Modes | Notes |
|---|---|---|
| Chrome 159 | 9 | Includes ordinary, the Playwright ≤1.59 and ≥1.60 variants, Puppeteer port 0, ChromeDriver, attach to a fixed port, CDP override, new headless, and headless shell. |
| Edge 159 | 7 | Same modes as Chrome without ChromeDriver and headless shell. Inferred from Chromium source and marked `needs-probe`. |
| Brave 1.101 (Chromium 159) | 7 | As Edge. |
| Firefox 162 | 5 | Ordinary, Marionette, Remote Agent, dynamic start without automation, Playwright Juggler. |
| Safari 27.3 | 3 | Ordinary, safaridriver, Playwright WebKit. |

Every row covers six realms. Cells that need observation are `needs-probe`, and probe `webdriver-active` defines how to fill them.

## 4. CDP side effects (source and docs only)

| Command | What source and docs say |
|---|---|
| `Runtime.enable` | V8 ensures all contexts exist, sets the default stack-capture size, reports every context, then replays the context group's stored console messages through `reportMessage()`. A code comment notes that "the message queue can be cleared by a getter during message formatting", so replaying can run page-defined getters (`v8/src/inspector/v8-runtime-agent-impl.cc:1204-1237 @ac27cdef`). |
| `Debugger.enable` | Enables the V8 debugger and re-announces every compiled script (`v8-debugger-agent-impl.cc:494-536`). Neither framework sends it in default session setup. |
| `Page.addScriptToEvaluateOnNewDocument` and `Page.createIsolatedWorld` | Both frameworks create named utility worlds with universal access in every frame. |
| `Target.setAutoAttach {waitForDebuggerOnStart: true}` | Every new frame, worker or popup target starts paused until the client resumes it. The per-target time cost is not documented. |

All page-visible effects in this section are `needs-probe` (probe `cdp-side-effects`).

## 5. Automated versus ordinary sessions (R14.3)

`ordinary-vs-automated.json` lists, for Chrome 159, Edge 159, Brave 1.101 and Firefox 162:

- every `page-behaviour` and `automation-indicator` default of the current Playwright, Puppeteer and ChromeDriver releases, with its effect line
- for Firefox, the Puppeteer prefs, which apply to stock Firefox; Playwright prefs apply only to its patched build
- common items: the fresh temporary profile, utility isolated worlds, `Runtime.enable`, auto-attach pausing, field-trial state and component-updater data

Sourced points:

- **Headless.** Since Chrome 132.0.6793.0, `--headless` runs the new headless mode, which is "the real Chrome browser". Old headless is the separate `chrome-headless-shell` binary, a wrapper around `//content` without `//chrome` code, published by Chrome for Testing since v120.0.6098.0. Playwright's headless default is the shell; Puppeteer's default is new headless. Sources: [Chrome headless docs](https://developer.chrome.com/docs/chromium/headless), [chrome-headless-shell blog](https://developer.chrome.com/blog/chrome-headless-shell), [Chrome for Testing README](https://github.com/GoogleChromeLabs/chrome-for-testing).
- **Chrome for Testing vs branded Chrome.**
  - Chrome for Testing is a separate build flavour, "not compatible with `is_chrome_branded`" (`build/config/chrome_build.gni:19-23`).
  - Variations seed fetching runs only in `GOOGLE_CHROME_BRANDING` builds, or with `--variations-server-url` (`components/variations/service/variations_service.cc:290-309`).
  - Chromium developer builds and Chrome for Testing apply `fieldtrial_testing_config.json` by default; branded Chrome does not (`testing/variations/README.md:6-29`).
  - An automated Chrome for Testing session therefore runs testing-config feature states without a seed, while an ordinary branded Chrome runs seed-assigned states. Playwright's `--disable-field-trial-config` leaves compiled defaults only.
  - The Chrome for Testing docs fetched do not mention infobars, variations or the component updater; the source facts above fill that gap.
- **Observation.** No item has been observed yet: `observed: needs-probe` throughout.

## 6. Variations

`variations.json` sorts the variations switches into roles:

| Role | Switches |
|---|---|
| Pin feature state | `--enable-features`, `--disable-features`, `--force-fieldtrials` (`base/base_switches.h:18,30,57`), `--force-fieldtrial-params`, `--variations-state-file` |
| Testing config | `--enable-field-trial-config`, `--disable-field-trial-config` |
| Seed source | `--variations-test-seed-path`, `--variations-server-url`, `--variations-insecure-server-url`, `--disable-variations-seed-fetch`, `--accept-empty-variations-seed-signature` |
| Filter override | `--fake-variations-channel`, `--fake-variations-platform`, `--variations-override-country`, `--variations-override-geo-level-1`, `--variations-seed-corpus` |

The `--variations-state-file` description says to copy "Command-line Variations" from chrome://version (`variations_switches.cc:124-130`). Seed captures from ordinary installs need reference hosts (probe `variations-capture`). Edge's own experimentation service is not covered by Chromium source.

## 7. Agent signing

**RFC 9421.**
- Defines `Signature-Input` and `Signature`, the parameters `created`, `expires`, `nonce`, `alg`, `keyid` and `tag`, the derived components, and `ed25519` (§3.3.6).
- §5: responses to `Accept-Signature` negotiation SHOULD be uncacheable or send `Vary: Accept-Signature`.

**draft-ietf-webbotauth-httpsig-protocol-01** (29 Oct 2026; it replaces the separate directory draft).
- The signature MUST cover `@authority` or `@target-uri`, plus the `Signature-Agent` member.
- It MUST include `created`, `expires` (RECOMMENDED no more than 24 h after `created`), `keyid` (a JWK SHA-256 thumbprint) and `tag="web-bot-auth"`.
- `Signature-Agent` is a Structured Dictionary of https URIs; the legacy string form MAY be accepted.
- The directory is a JWKS at `/.well-known/http-message-signatures-directory`, served as `application/http-message-signatures-directory+json`. The example key uses `kty: OKP, crv: Ed25519`. Signing the directory response is RECOMMENDED.
- Verifiers use normal HTTP caching for directories and cache negative results for at most five minutes. Proxies SHOULD NOT strip `Signature` or `Signature-Agent`.

**Who publicly documents verification.**
- **Cloudflare:** targets the -03 string form of `Signature-Agent`, rejects the dictionary form, and requires the directory response to be signed. This conflicts with -01 of the IETF draft.
- **AWS WAF:** CloudFront only, announced 21 Nov 2025.
- **Akamai:** edge verification "using RFC 9421 rules".
- **Vercel:** Bot Protection.
- **Google:** signs some agent requests itself, experimentally, with `Signature-Agent: g="https://agent.bot.goog"`.

**Independent RFC 9421 libraries** for R14.4 interop: `cloudflare/web-bot-auth` (npm `web-bot-auth` 0.3.0 / `http-message-sig` 0.4.0), pyauth `http-message-signatures` 3.1.0, and Go `yaronf/httpsign`. R14.4 is blocked until devicelab has a signer.

## Left for living-track re-runs

- Probe runs for every `needs-probe` cell: webdriver-active, cdp-side-effects, ordinary-vs-automated and variations-capture.
- Chromium definitions for the 7 switches not found and for the 23 features not in R2's table. This needs a broader file list or code search.
- Playwright's Firefox and WebKit patches: whether Juggler or the inspector pipe set `navigator.webdriver` or show a cue.
- Edge and Brave branded behaviour, and Edge's experimentation service.
- iOS/iPadOS safaridriver rules.
- The text of `IDS_CONTROLLED_BY_AUTOMATION`.
