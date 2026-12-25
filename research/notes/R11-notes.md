# R11 notes (research sub-agent, first pass 2026-12-20)

## What was searched and fetched
- **Chromium 159.0.8154.112** (GitHub mirror raw): `third_party/blink/renderer/core/scheduler/dom_timer.cc` (the file lives under `core/scheduler`, not `core/frame`); `core/timing/time_clamper.{h,cc}`; `platform/scheduler/main_thread/{page_scheduler_impl.{h,cc},frame_scheduler_impl.cc,main_thread_scheduler_impl.cc}`; `platform/scheduler/common/features.{h,cc}`; `third_party/blink/common/features.cc`; `base/task/task_features.{h,cc}`; `base/message_loop/message_pump.cc`; `content/child/runtime_features.cc`; `content/public/common/content_{switches,features}.cc`; `components/viz/common/features.cc` (nothing timer-relevant was found there).
- **Gecko FIREFOX_162_0_1_RELEASE**: `dom/base/TimeoutManager.{cpp,h}`, `modules/libpref/init/StaticPrefList.yaml`, `toolkit/components/resistfingerprinting/nsRFPService.{cpp,h}`, `dom/performance/Performance.cpp`.
- **WebKit WebKit-7625.2.8.18.3**: `Source/WebCore/page/{DOMTimer.{cpp,h},Performance.{cpp,h},Page.{cpp,h},SettingsBase.cpp}`, `Source/WebCore/dom/Document.cpp`, `Source/WTF/wtf/Seconds.h`, `Source/WebCore/platform/graphics/AnimationFrameRate.{h,cpp}`, `Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml`, `Source/WebKit/WebProcess/WebProcess.cpp` and `cocoa/WebProcessCocoa.mm` (to look for the `allowHighPrecisionTime` caller; not found).
- **brave-core v1.101.67**: `chromium_src/third_party/blink/renderer/core/timing/time_clamper.{h,cc}`, `chromium_src/third_party/blink/common/features.cc`. The directory listing via the github.com HTML tree page showed only `scheduled_action.{h,cc}` under `core/scheduler`. The GitHub API tree call was rate-limited (403).
- **Frameworks**: `microsoft/playwright@v1.66.1` `packages/playwright-core/src/server/chromium/chromiumSwitches.ts`, `browser_patches/firefox/preferences/playwright.cfg`; `puppeteer/puppeteer@puppeteer-v26.3.0` `packages/puppeteer-core/src/node/{ChromeLauncher,FirefoxLauncher}.ts`, `packages/browsers/src/browser-data/firefox.ts`.
- **Specs and docs (WebFetch)**: HTML timers and event-loop rendering (the latter extracted with curl and Python because the page is too large for WebFetch), hr-time ED, Event Timing ED, the Chrome 88 timer-throttling blog, the Chrome memory and energy saver blog, MDN `setTimeout` and `performance.now`, web.dev vitals/LCP/INP/CLS, Microsoft Edge policy pages `SleepingTabsTimeout` and `IntensiveWakeUpThrottlingEnabled`, browserbench.org, and Notebookcheck benchmark lists.

## Key findings
1. The nested-clamp onset differs by engine. Chromium clamps from the 7th chained timer (counter > 6), Firefox from the 5th (level ≥ 5), and WebKit one-shot timers only from the 11th (`maxTimerNestingLevelForOneShotTimers` = 10). All three are derived from code and need probe T1.
2. Chromium's intensive-throttling grace period at 159 is 60 s for pages that finished loading, and 300 s only while a page is still loading. The Chrome blog, MDN and the Edge policy page all say 5 minutes. This is recorded as a conflict.
3. Chromium's `kJavascriptTimerImmediate` queue (zero-delay timers below the nesting threshold) is not throttleable even in hidden pages.
4. `performance.now()`: Chromium 100 µs / 5 µs (jittered); Firefox 1 ms jittered / 20 µs for cross-origin isolated (RFP ≥ 16.667 ms); WebKit 1 ms by default, with a 20 µs path whose trigger was not found. Brave matches Chromium unless `kBraveRoundTimeStamps` (off by default) is on.
5. Safari rAF: `PreferPageRenderingUpdatesNear60FPSEnabled` defaults to true, and the integer-division logic gives 120 Hz → 60 fps and 144 Hz → 72 fps. Low Power Mode halves the rate.
6. Firefox has no once-per-minute tier. It uses a 1 s background minimum plus budget throttling (1% CPU, ≤ 15 s delay, from 30 s after load), and `dom.timeout.defer_during_load` is false (MDN says otherwise).
7. Playwright and Puppeteer both pass `--disable-background-timer-throttling`, which turns off `TimerThrottlingForBackgroundTabs` and therefore all background and intensive tiers, plus the occluded-window and renderer-backgrounding switches. Playwright also disables bfcache. In Firefox, neither framework touches timer prefs. Playwright's Firefox build disables occlusion tracking and background priority lowering.
8. Energy saver: Chrome documents a reduced refresh rate. In Blink, the only energy-saver-gated timer feature (fullscreen video, 1 Hz) is disabled by default. Edge's energy saver shortens the sleeping-tab timeout to as little as 5 min.

## Assumptions
- WebKit tag `WebKit-7625.2.8.18.3` was chosen as the highest `WebKit-<version>` tag on the GitHub mirror (`git ls-remote` on 2026-12-20). The newest `releases/Apple/Safari-*` tag on the mirror is Safari 18.3.1, which is too old. The mapping from this tag to a Safari stable version is unconfirmed (R2/R5 own `pins.json`).
- The "first clamped chain index" numbers count the initial `setTimeout` call as timer 1.
- Edge's Chromium base is assumed to match Chrome 159's scheduler, since Edge source is not public. Every Edge value is `needs-probe`.
- The Notebookcheck list URL `Mobile-Processors-Benchmarklist.2436.0.html` was found by trial. It returned 200 and contains Speedometer 3.1 and JetStream columns. The reuse terms were not reviewed.

## Blocked or left open
- **All measurements** (R11.1) need probe runs T1–T11 on reference hosts (Windows 11 26100/26200 and Ubuntu 24.04 for Chrome, Edge, Brave and Firefox; macOS for Safari), in both ordinary and automation-default sessions. None was run. The local Windows host was not used, because the track needs reference-host measurements under controlled displays and power settings.
- Chrome's Energy Saver frame-rate cap and any browser-side freezing (performance manager) were not located in source. They need probe T6/T7, or a further source read of `chrome/browser/performance_manager/` (a living-track item).
- WebKit `Performance::allowHighPrecisionTime()` caller not found, so Safari's cross-origin-isolated resolution is unknown.
- OpenBenchmarking.org and Geekbench Browser returned 403 to automated fetches. Notebookcheck has no MotionMark column, so per-device MotionMark scores have no published source yet.
- The WebRTC and WebSocket exemptions from Chromium intensive throttling come from the Chrome 88 blog only. The opt-out path in source (`opted_out_from_aggressive_throttling`) was seen but not traced to its feature list.
- Firefox's tracking-script timeout throttling (MDN: 10 s in background, 30 s after load) was not traced to prefs at this tag.

## Reproducibility
- Collector: `node tools/collectors/timer-constants/index.mjs`. It fetched 28 files into `.cache/sources/timer-constants/`, produced 110 records with no unmatched extractors, and gives byte-identical output on a re-run.
- The behaviour records were authored as data in `tools/collectors/timing-records/index.mjs` (moved there from research/notes by the coordinator) (shared citation helpers), then validated with ajv 2020 against the three R11 schemas. Every `constants` reference resolves to a collector record id.

## Requests to other tracks
- R2/R5: set Safari's stable version and WebKit tag in `pins.json`. R11 then re-runs the collector at that tag.
- R13: the T9 rAF probe needs EDID-emulated or real 90/120/144 Hz displays, and the T7 probe needs controllable power states (Windows power plan, macOS Low Power Mode).
- R14: `--enable-automation` (Puppeteer) and `--disable-back-forward-cache` (Playwright) are recorded here only for their timing effects.
