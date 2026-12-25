# Performance and timing (R11, first pass 2026-12-20)

Status: draft. Source-derived values are read at the pinned tags (Chromium `159.0.8154.112`, Firefox `FIREFOX_162_0_1_RELEASE`, brave-core `v1.101.67`, playwright `v1.66.1`, puppeteer `puppeteer-v26.3.0`). Safari has no pinned tag yet (`research/pins.json`). WebKit `WebKit-7625.2.8.18.3` stands in for it: this is the highest `WebKit-<version>` tag on the GitHub mirror on 2026-12-20. Every measured value is `needs-probe` until the timing probe below has run on the reference hosts.

Machine-readable outputs:

| File | Contents | Schema |
|---|---|---|
| `research/timing/timer-constants.json` | 110 constants extracted by `tools/collectors/timer-constants` (Chromium, Gecko, WebKit, Brave, Playwright, Puppeteer) | `schemas/timer-constant.schema.json` |
| `research/timing/{chrome,edge,brave,firefox,safari}.json` | Behaviour records per browser, each with session scope, expected values, status and the probe test that confirms it | `schemas/timing-behaviour.schema.json` |
| `research/timing/benchmark-sources.json` | Calibration benchmarks and the sources of published per-device scores | `schemas/benchmark-source.schema.json` |

## 1. What the specs require

**Timer nesting clamp.** In the HTML timer initialization steps, step 5 takes the running task's timer nesting level, or 0 when there is none. Step 7 says: "If nestingLevel is greater than 5, and timeout is less than 4, then set timeout to 4." Step 11 increments the level, and step 12.1 stores it on the task. "Run steps after a timeout" (4.3) lets user agents "wait a further implementation-defined length of time … to optimize the power usage of the device". That clause is the spec basis for every background-throttling scheme below. Source: <https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#timer-initialisation-steps>.

**Clock coarsening.** hr-time "coarsen time" sets the resolution at 100 µs, or 5 µs when the context is cross-origin isolated. In both cases the value is a minimum, and a browser may use a coarser one. The browser may also jitter. Source: <https://w3c.github.io/hr-time/#dfn-coarsen-time> (Editor's Draft, 2026-11-06).

**Frame pacing.** A navigable has a rendering opportunity when the UA can present it. That accounts for "hardware refresh rate constraints and user agent throttling for performance reasons". "Update the rendering" removes any document whose visibility state is `hidden`, so `requestAnimationFrame` callbacks do not run in hidden documents. The idle-period deadline uses `1000 / refresh rate`, which is about 16.67 ms at 60 Hz. Source: <https://html.spec.whatwg.org/multipage/webappapis.html#update-the-rendering>.

## 2. Timer behaviour per browser (source-derived; confirm by probe)

### 2.1 Nested `setTimeout` clamp

| Browser | Rule in source | First clamped timer in a chain (derived) |
|---|---|---|
| Chromium (Chrome, Edge, Brave) | `dom_timer.cc`: the counter starts at 1. When `nesting_level_ > kSpecCompliantMaxTimerNestingLevel (6)`, timeout becomes `max(timeout, 4 ms)` | 7th |
| Firefox | `TimeoutManager.cpp`: the level is set to current + 1, capped at `dom.clamp.timeout.nesting.level` = 5. It clamps to `dom.min_timeout_value` = 4 ms when the level is ≥ 5 | 5th |
| Safari (WebKit) | `DOMTimer.cpp`: `maxTimerNestingLevelForOneShotTimers` = 10. Only at that depth does the interval rise to `Settings::minimumDOMTimerInterval` (4 ms), aligned to ≥ 4 ms with a random per-process offset | 11th |

The three engines therefore differ in which chained timer is the first to be clamped. MDN's cross-browser text says "after 5 levels", and its demo shows four timers near 0 ms. Neither statement matches all three sources. Probe T1 settles the exact index.

`setInterval`: in Chromium, `kSetIntervalWithoutClamp` is enabled by default, so there is no 1 ms floor. The interval rises to 4 ms at repetition 7. Firefox clamps at repetition 5. WebKit applies a 1 ms floor from the start and 4 ms from repetition 5. WebKit can also throttle a repeating timer whose callback changes nothing visible to 1 s, while `DOMTimersThrottlingEnabled` is true (the default).

Chromium also moves timers past the nesting threshold onto the throttleable `kJavascriptTimerDelayedHighNesting` queue. Zero-delay timers below the threshold use `kJavascriptTimerImmediate`, which is never throttled, even in a hidden page.

### 2.2 Foreground timer precision

Chromium timers under 32 ms request precise wake-ups (`GetMaxHighResolutionInterval`). Longer timers may run late by the task leeway: 16 ms on Windows and 8 ms elsewhere (`base/task/task_features.h`; `AddTaskLeeway` is enabled by default). The 8 ms alignment feature `kAlignWakeUps` is disabled by default. WebKit's default alignment is 0. In Low Power Mode or under thermal mitigation it becomes 30 ms, and max-nested timers in cross-origin frames the user has not interacted with also align to 30 ms.

### 2.3 Background (hidden-page) throttling

| | Chromium | Firefox | Safari |
|---|---|---|---|
| Basic tier | Throttleable timers align to 1 wake-up per second (`kDefaultThrottledWakeUpInterval`), each wake-up about 3 ms long. Applies to hidden pages and hidden cross-origin frames | Minimum delay `dom.min_background_timeout_value` = 1000 ms | Page alignment of 1 s once the page is visually idle (`HiddenPageDOMTimerThrottlingEnabled`, true on Cocoa), for max-nested timers |
| Budget tier | CPU budget of 1% of wall time (initial 1 s, max 3 s), starting 10 s after hiding | Starts 30 s after load: regenerates 1 ms per 100 ms, max 50 ms, maximum delay 15 s. Not applied with active IndexedDB or peer connections | n/a in the files read |
| Intensive tier | 1 wake-up per minute for high-nesting timers in silent pages once the grace period ends. Grace period: **60 s after a loaded page is hidden**, or 300 s if it is still loading. A title or favicon change lifts it for same-origin frames for 3 s | None found on desktop (`dom.suspend_inactive.enabled` is on only on Android) | None found |
| Audio exemption | Audible now or within the last 30 s (`kRecentAudioDelay`) | A window playing audio counts as active and is not throttled | Audible pages are not visually idle (probe) |

**Conflict to resolve by probe.** The Chrome 88 blog, MDN and Microsoft's `IntensiveWakeUpThrottlingEnabled` policy page all describe intensive throttling as starting after a page has been hidden for 5 minutes. The Chromium 159 source, by contrast, uses 60 s once the page has finished loading (`GetIntensiveWakeUpThrottlingGracePeriod`, `kIntensiveWakeUpThrottling_GracePeriodSecondsLoaded_Default = 60`). Field trials can change the parameter, so the stable-channel value has to be measured (probe T4).

Firefox's `dom.timeout.defer_during_load` defaults to false at this tag, although MDN says Firefox defers timeouts during load. Probe T11 checks which is right.

### 2.4 Saver modes and tab lifecycle

- **Chrome Energy Saver** "reduces the display refresh rate, affecting scrolling and animation fidelity and video frame rates" (Chrome developer blog). In Blink at this tag, battery saver gates only `ThrottleFullscreenVideoActiveTab`, which is disabled by default. `kBatterySaverModeAlignWakeUps` is also disabled. The rAF rate under Energy Saver has to be measured (T7). For testing, enable `chrome://flags/#battery-saver-mode-available`, then use "Toggle battery saver mode" on `chrome://discards`.
- **Chrome Memory Saver** discards unused background tabs without firing an event. On return the page reloads and `document.wasDiscarded` is true.
- **Chromium renderer freezing** (`stop-in-background`, 1 min) is on by default only on Android.
- **Edge sleeping tabs:** `SleepingTabsTimeout` defaults to 900 s. With energy saver on, Edge uses the shorter of that and the energy-saver timeout: 5 min in maximum savings mode, otherwise 30 min, or 15 min with less than 6 GB of memory.
- **Safari Low Power Mode** is a half-speed throttling reason, so rendering updates run at 30 fps on a 60 Hz display. Timer alignment becomes 30 ms.
- **Firefox:** no desktop energy-saver mode affecting timers was found (`unverified`).

### 2.5 `performance.now()` resolution

| Browser | Not isolated | Cross-origin isolated | Notes |
|---|---|---|---|
| Chromium | 100 µs, jittered | 5 µs, jittered | `TimeClamper`. The rounding threshold per interval comes from a MurmurHash3 of (clamped time xor a per-process secret) |
| Brave | as Chromium | as Chromium | `kBraveRoundTimeStamps` (disabled by default) would set both to 1 ms. Whether field trials enable it is a probe question |
| Firefox | 1 ms (`privacy.resistFingerprinting.reduceTimerPrecision.microseconds` = 1000), random-midpoint jitter | 20 µs, no jitter (`RFP_TIMER_UNCONDITIONAL_VALUE`) | Under `privacy.resistFingerprinting` the resolution is ≥ 16.667 ms |
| Safari | 1 ms (`Performance.cpp` `timePrecision`) | Unknown. `allowHighPrecisionTime()` switches to 20 µs, but its caller was not found | Probe T8 |

### 2.6 `requestAnimationFrame` pacing

| Display | Chromium (expected) | Firefox (expected; `layout.frame_rate` = -1, follows vsync) | Safari (derived from `framesPerSecondNearestFullSpeed`, `PreferPageRenderingUpdatesNear60FPSEnabled` = true) |
|---|---|---|---|
| 60 Hz | 60 fps | 60 fps | 60 fps |
| 90 Hz | 90 fps | 90 fps | 90 fps |
| 120 Hz | 120 fps | 120 fps | **60 fps** |
| 144 Hz | 144 fps | 144 fps | **72 fps** |

WebKit computes `nominal / 60` with unsigned integer division before taking the floor or ceiling. That is why 144 Hz gives 72 fps and 90 Hz stays at 90. Hidden documents get no rAF in any of the three engines (spec). Firefox's throttled refresh drivers run at 1 fps (`layout.throttled_frame_rate`). WebKit throttles frames outside the viewport to one update per 10 s. Headless and begin-frame-controlled sessions need their own probe rows (T9).

### 2.7 Automation-framework defaults (`sessionBehaviour: automation-defaults`)

| Switch or pref | Playwright 1.66.1 | Puppeteer 26.3.0 | Page-visible effect |
|---|---|---|---|
| `--disable-background-timer-throttling` | yes | yes | Turns off the Blink runtime feature `TimerThrottlingForBackgroundTabs` (`content/child/runtime_features.cc`). `ComputeThrottlingType` then never returns the background or intensive tier, so hidden pages keep foreground timer behaviour |
| `--disable-backgrounding-occluded-windows` | yes | yes | Occluded windows are not treated as backgrounded (probe whether `visibilityState` stays `visible`) |
| `--disable-renderer-backgrounding` | yes | yes | No process-priority lowering for background renderers |
| `--disable-ipc-flooding-protection` | yes | yes | Removes the rate limit on, for example, rapid history or location changes |
| `--disable-back-forward-cache` | yes | no | No bfcache restores |
| `--enable-automation` | no | yes | Not a timer switch. Recorded for R14 |
| Firefox `focusmanager.testmode` | true | true | The window behaves as focused while in the background |
| Firefox `widget.windows.window_occlusion_tracking.enabled` | false | not set | Occluded windows are not marked hidden on Windows |
| Firefox `threads.lower_mainthread_priority_in_background.enabled`, `dom.ipc.processPriorityManager.enabled` | false | not set | Background tabs keep their thread and process priority |

Neither framework changes Firefox's timer prefs, so Firefox background timer throttling is expected to stay the same in automation sessions. That needs to be confirmed by probe.

## 3. Core Web Vitals measurement rules

| Metric | Good | Poor | Measurement rules |
|---|---|---|---|
| LCP | ≤ 2.5 s | > 4.0 s | The browser stops reporting new entries once the user taps, scrolls or presses a key. Entries for pages loaded in the background should be excluded (<https://web.dev/articles/lcp>) |
| INP | ≤ 200 ms | > 500 ms | Only clicks, taps and key presses count. The value is the longest interaction, ignoring one highest per 50 interactions (<https://web.dev/articles/inp>) |
| CLS | ≤ 0.1 | > 0.25 | Shifts are grouped into session windows: a gap of 1 s or more starts a new window, and window length is capped. Shifts within 500 ms of discrete input carry `hadRecentInput` and are excluded (<https://web.dev/articles/cls>) |

All three are assessed at the 75th percentile, segmented by mobile and desktop (<https://web.dev/articles/vitals>, updated 2024-10-31). Event Timing reports event entries of 104 ms or more by default. The `durationThreshold` floor is 16 ms, and `duration` is rounded to 8 ms. Only `keyup`, `compositionstart`, `input`, `pointercancel`, `pointerup`, `click` and `contextmenu` can carry an `interactionId` (<https://w3c.github.io/event-timing/>). Every value is coarsened by the clock rules in 2.5, and long tasks and frame drops depend on the CPU shaping in plans/07. In lite mode, devicelab has to produce these entries with the same thresholds and rounding.

## 4. Calibration benchmarks and published scores

The current versions linked from browserbench.org are Speedometer 3.1, JetStream 3.0 and MotionMark 1.3.2. Per-CPU published scores are available from Notebookcheck's processor benchmark lists, which have columns `speedometer31`, `jetstream2`, `jetstream2_2` and `jetstream3`, and no MotionMark column. Each list value is an aggregate over Notebookcheck device reviews, so the browser and OS behind a score have to be taken from the linked review. OpenBenchmarking.org returned HTTP 403 to automated fetches, and Geekbench Browser also returned 403. Neither is used. Published scores only seed `profiles/parts/cpu/*` benchmark fields. The calibration table that `@devicelab/perf` uses comes from devicelab's own reference-host runs (plans/07 A2), which are `needs-probe`.

## 5. Timing probe (design)

One static page, `probe/timing/index.html`, is served from the network lab. A second copy is served with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, so that it is cross-origin isolated. Each test writes JSON to `harvest/<date>/<host>-<browser>-<version>/timing-<session>.json`. The page reads only standard APIs. The harness drives visibility from outside the page.

| Test | Measures | Method |
|---|---|---|
| T1 nested-settimeout | First clamped chain index, clamp value | 20 chained `setTimeout(f, 0)` calls. Record `performance.now()` deltas. Repeat 30 times and take the median per index |
| T2 setinterval | Interval floor and clamp repetition | `setInterval(f, 0)` for 50 iterations. Add a variant whose callback changes nothing visible (WebKit 1 s rule) |
| T3 timer-lateness | Precision and leeway by delay | `setTimeout(f, d)` for d ∈ {1, 4, 10, 16, 31, 32, 50, 100, 1000}, 50 runs each. Report the lateness distribution |
| T4 background | 1 s tier, intensive tier and grace period | Hide the page three ways (a new foreground tab, minimising, an occluding window). A 100 ms chained `setTimeout` and a 50 ms `setInterval` log `Date.now()` for 12 min. Run two variants, a fully loaded page and one whose load never ends. Report a histogram of firing intervals per minute since hiding |
| T5 background-cpu | CPU budget tier | A hidden page runs a chained busy loop of 50 ms per callback. Report CPU share per 10 s window |
| T6 freeze | Freezing and discard | A hidden page logs `freeze`, `resume` and `visibilitychange` events and timer gaps for 60 min, with energy saver or sleeping tabs off and on |
| T7 energy-saver | Saver and Low Power Mode | rAF intervals, T3 lateness and a CSS animation frame count, saver off against saver on. Chrome: `chrome://discards` toggle. Edge: maximum savings. macOS: Low Power Mode |
| T8 clock | `performance.now()` step | Spin for 200 ms collecting distinct values. Report the minimum step and the step histogram, in the normal and the isolated page, and in workers |
| T9 raf | rAF pacing | 600 rAF timestamps at display rates of 60, 90, 120 and 144 Hz (EDID emulator or real panels, R13), plus headless. Report the median and p95 interval and dropped frames. Firefox: add an offscreen cross-origin iframe |
| T10 automation-diff | Session-behaviour differences | Run T1–T9 twice per host, once with devicelab `sessionBehaviour: ordinary` and once with the framework defaults (Playwright, Puppeteer, safaridriver). Diff the two |
| T11 load-deferral | Firefox defer-during-load | A `setTimeout(0)` scheduled while a 5 s streaming subresource is still loading. Record when it fires relative to `load` |

Harness modes: `ordinary` (devicelab's own launch without the framework switches) and `automation-defaults` (the framework's default launch). Hosts: every M1 reference host per browser, plus a macOS host for Safari. Each result is recorded as `{ "kind": "probe", "run": "harvest/…/timing-….json", "host": "<hostId>" }` and replaces the `needs-probe` status of the matching records.

## 6. Usage

`@devicelab/perf` reads `timing/<browser>.json` `expected` fields as its timer model. These cover clamp index, background tiers, grace periods, clock resolution and rAF rate per refresh rate. Lite mode applies the model for the profile's browser, and full mode uses it to classify `sessionBehaviour` differences. `timer-constants.json` is re-collected on every browser release. A changed constant opens a review item on every behaviour record whose `constants` list names it.
