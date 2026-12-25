# R14 notes (research sub-agent, first pass, 2026-12-20)

## What I did
- **Read:** plans/01-research.md (Research operations, R14), research/conventions.md, research/pins.json (including the Safari pin added during the pass), common.schema.json, and tools/collectors/lib/fetch-cached.mjs.
- **Collectors written and run:**
  - `tools/collectors/automation-defaults/index.mjs`, with `parse.mjs` and the hand-maintained `classification.mjs`, writes `research/automation/framework-defaults.json`. It is deterministic: two runs give byte-identical output (md5 d0c72c65…).
  - `tools/collectors/automation-sources/index.mjs` writes `research/automation/source-excerpts.json`. It holds 155 line-anchored excerpts from 41 files at the pinned revisions; none are missing.
  - `tools/collectors/automation-defaults/build-records.mjs` builds the curated records: indicator matrix, CDP side effects, ordinary-vs-automated, variations, facts and probes. It reads the two collector outputs plus R5's `chromium-switches.json`, and is deterministic.
- **Validation:** all eight output files pass ajv against their schemas in `research/schemas/` (draft 2020-12, with `common.schema.json` references).
- **Download footprint:** about 100 files under `.cache/sources/automation-defaults/`, `.cache/sources/automation-sources/` and `.cache/sources/automation-docs/`. These are Apple docs JSON, the Mozilla command-line wiki page, RFC 9421, the Web Bot Auth draft and the Cloudflare docs page.

## Searches and sources
- **Framework tags:** listed with `git ls-remote`.
  - Playwright tags v1.59.0–v1.66.1. v1.59.0 and v1.60.0 were added because `--enable-automation` disappears between them. Older tags v1.40.0, v1.50.0 and v1.55.0–v1.58.0 were checked by grep only; all of them had `--enable-automation`.
  - Puppeteer tags up to 26.3.0.
- **Chromium:**
  - Switch definitions come from R5's `chromium-switches.json` (23 files). The collector reads 14 more files: os_crypt, component_updater (.h/.cc), metrics (.h/.cc), search_engines (.h/.cc), sync, sandbox/policy (.h/.cc), headless/public, blink public/common switches, and extensions/common.
  - The `navigator.webdriver` path was traced through `content/child/runtime_features.cc`, `navigator.cc`, `render_process_host_impl.cc` and `headless_content_browser_client.cc`.
  - Infobars come from `chrome/browser/ui/startup/infobar_utils.cc`.
  - Variations come from `variations_service.cc`, `build/config/chrome_build.gni` and `testing/variations/README.md`.
- **V8:** `v8-runtime-agent-impl.cc` and `v8-debugger-agent-impl.cc`, fetched at the DEPS revision through googlesource.
- **Gecko:** `dom/base/Navigator.cpp`; `Navigator.webidl` and `WorkerNavigator.webidl`; `remote/components/RemoteAgent.sys.mjs` and `Marionette.sys.mjs`; `RecommendedPreferences.sys.mjs`; `browser/base/content/browser.js` (gRemoteControl) and `browser-init.js`. The file `browser/themes/shared/urlbar.css` was located with a searchfox search.
- **WebKit:** `Source/WebCore/Modules/webdriver/NavigatorWebDriver.cpp` and `Navigator+WebDriver.idl`, `page/WorkerNavigator.idl`, `page/Navigator.cpp`. raw.githubusercontent.com returned 429 for WebKit, so the collector uses `github.com/<repo>/raw/<tag>/…`. The `NavigatorWebDriverActivePolicy` pref record is R2's (`webkit-prefs.json`).
- **Docs:**
  - The developer.chrome.com headless, chrome-headless-shell and Chrome for Testing pages, the CfT README and chrome-flags-for-tools.md were fetched with WebFetch through web-fetch sub-agents, before the user's "no sub-agents" rule. Their quotes were short and verbatim. Only claims those quotes support are used.
  - Apple's safaridriver pages render on the client, so the text came from Apple's documentation JSON endpoint (`developer.apple.com/tutorials/data/documentation/webkit/<page>.json`), cached under `.cache/sources/automation-docs/`.
  - Mozilla command-line options come from wiki.mozilla.org.
- **Agent signing:**
  - RFC 9421 and draft-ietf-webbotauth-httpsig-protocol-01 were fetched as text and grepped for each claim. Line numbers in the draft: §5.2 at 505-535, §5.2.1 at 583-605, §5.5.1 at 880-915, C.4/C.5 at 1636-1660.
  - The Cloudflare docs page was fetched and grepped; it targets the -03 string form.
  - A web search, then WebFetch, covered the AWS What's New post (21 Nov 2025), the Akamai blog (10 Nov 2025), the Vercel changelog (12 Aug 2025) and Google's Web Bot Auth crawling doc. No Fastly documentation was found.
  - Library versions came from the npm and PyPI registries; `yaronf/httpsign` from pkg.go.dev.

## Key findings
1. Playwright 1.60.0 removed `--enable-automation` (`chromiumSwitches.ts:86 @v1.59.0` was `assistantMode ? '' : '--enable-automation'`). Playwright still always uses `--remote-debugging-pipe`, which Chromium maps to `AutomationControlled`, so `navigator.webdriver` stays true but the automation infobar no longer appears.
2. Chromium sets `navigator.webdriver` from the renderer command line when it has `--enable-automation`, `--headless` or `--remote-debugging-pipe`, or `--remote-debugging-port=0`, but not a fixed port. The CDP `Emulation.setAutomationOverride` can only turn it on.
3. In all three engines `navigator.webdriver` is absent from WorkerNavigator.
4. Firefox sets the WebDriver-active flag when Marionette or the Remote Agent starts listening, not per session. A runtime-started Remote Agent with `isBrowserAutomation: false` ("agentic assisted browsing") keeps it false. The attribute is `[Constant, Cached]`.
5. Firefox's visual cue (robot icon and red striped URL bar) follows any running Marionette, Remote Agent or external DevTools socket.
6. WebKit has a `NavigatorWebDriverActivePolicy` setting (Auto, Enabled or Disabled) that decides `navigator.webdriver`.
7. Chrome for Testing applies the field-trial testing config and does not fetch the variations seed; branded Chrome fetches the seed and does not apply the testing config.
8. Cloudflare's Web Bot Auth verifier implements the older -03 `Signature-Agent` string form, while IETF draft -01 requires signers to send the dictionary form. This is a documented interop gap.

## Assumptions
- Edge 159 and Brave 1.101 behave like Chromium 159 for the code paths read. They are marked inferred and `needs-probe`.
- WebKit `WebKit-7625.2.8.18.3` (27.2 branch) stands in for Safari 27.3, per pins.json.
- Firefox prefs are classified by prefix rules (`classifiedBy` records the rule) plus explicit overrides. A rule-based class is a first approximation for review.
- `--host-resolver-rules`, the proxy switches and `--user-data-dir` are applied conditionally on framework options. They are recorded with their `condition`, and classified as profile-hygiene or as profile with `alsoAffects` page-behaviour.

## Blocked or left open
- **Probe runs.** No reference hosts were used. All `needs-probe` cells in indicator-matrix, cdp-side-effects, ordinary-vs-automated and variations are defined as data in `probes.json`.
- **Chromium definitions not found:** `--disable-client-side-phishing-detection`, `--disable-hang-monitor`, `--disable-infobars`, `--export-tagged-pdf`, `--generate-pdf-document-outline`, `--no-service-autorun` and `--optimization-guide-performance-class`. They may be defined in files not read, or removed; this needs Chromium code search. The 23 feature names not in R2's table are in the same position.
- **New headless renderer propagation.** Whether Chrome (new headless) copies `--headless` into renderer command lines was not found in `chrome_content_browser_client.cc` or `headless_mode_util.cc`, so it is `needs-probe`.
- **Playwright's patched builds.** The Juggler (Firefox) and WebKit patches were not read. Their `navigator.webdriver` and cue behaviour is `needs-probe`.
- **Not in fetched docs:** iOS/iPadOS safaridriver rules, the `IDS_CONTROLLED_BY_AUTOMATION` string text (`generated_resources.grd` not fetched), and Edge's experimentation service.
- **R14.4.** No devicelab signer exists yet. Verifier candidates are recorded.
- **No changes needed** to conventions.md, pins.json or lib/.

## Coordination
- R5's `bidi-support.json` and `cdp-protocol.json` are referenced, not duplicated.
- R5's `chromium-switches.json` and R2's `chromium-features.json`, `blink-features.json` and `webkit-prefs.json` are read as inputs and cited by their Chromium or WebKit source lines.
