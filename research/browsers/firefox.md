# Firefox 162 (Gecko) — R2 browser notes

First pass, 2026-12-20. Review state: draft. Pinned: Firefox 162.0.1, tag `FIREFOX_162_0_1_RELEASE` of `mozilla-firefox/firefox` (`research/pins.json`).

## Data files
| File | What | Records |
|---|---|---|
| `gecko-prefs.json` | Every pref in StaticPrefList.yaml, all.js and firefox.js | 5,836 prefs |
| `exception-messages.json` | Gecko message tables | 962 Gecko records |
| `bcd-diff.json` | BCD support where Firefox 162 differs from the other browsers | — |

### gecko-prefs.json
- **Counts.** 2,827 static prefs, 1,988 all.js definitions and 1,585 firefox.js definitions.
- **Fields per pref.** Type, mirror mode, raw and parsed default, and the `#if` conditions around each definition.
- **Effective values.** Resolved for three assumed release builds (windows-x64, linux-x64, macos-arm64), following libpref's load order: static, then all.js, then firefox.js.
- **Assumed build defines.** The defines are assumptions about Mozilla's official release builds, not values read from the build system (listed in the file header). R5 and R8 consume this file.

### exception-messages.json
- `dom/base/domerr.msg`: 75 entries.
- `js/public/friend/ErrorNumbers.msg`: 819 entries.
- `dom/bindings/Errors.msg`: 68 entries.

### bcd-diff.json
- 595 features are supported in Firefox 162 but not in Chrome 159.
- 3,601 are supported in Chrome but not in Firefox.

## Defaults with compatibility impact (release-windows-x64)
| Pref | Value | Citation (`@FIREFOX_162_0_1_RELEASE`) |
|---|---|---|
| network.cookie.cookieBehavior | 5 (BEHAVIOR_PARTITION_FOREIGN, "Dynamic First-Party Isolation") | `browser/app/profile/firefox.js:2742` |
| network.cookie.cookieBehavior.pbmode | 5 | `firefox.js:2745` |
| privacy.dynamic_firstparty.use_site | true | `modules/libpref/init/StaticPrefList.yaml:19020` |
| network.cookie.sameSite.laxByDefault | false | `StaticPrefList.yaml:15194` |
| dom.security.https_first | true | `StaticPrefList.yaml:5252` |
| dom.security.https_first_schemeless | true | `StaticPrefList.yaml:5286` |
| dom.security.https_first_pbm | true | `StaticPrefList.yaml:5278` |
| dom.security.https_only_mode | false | `StaticPrefList.yaml:5179` |
| security.mixed_content.upgrade_display_content | true | `StaticPrefList.yaml:19297` |
| security.mixed_content.block_display_content | false | `StaticPrefList.yaml:19291` |
| privacy.trackingprotection.enabled | false (ETP standard is driven by other prefs) | `StaticPrefList.yaml:18474` |
| privacy.trackingprotection.fingerprinting.enabled | true | `firefox.js:2751` |
| privacy.fingerprintingProtection | false | `StaticPrefList.yaml:18799` |
| network.http.referer.defaultPolicy | 2 | `StaticPrefList.yaml:15415` |
| dom.webgpu.enabled | true on Windows and on macOS aarch64, `@IS_NIGHTLY_BUILD@` elsewhere (false on release Linux) | `StaticPrefList.yaml:6289-6296` |

## Timers and timing
- **Nesting clamp.** Delay becomes at least `dom.min_timeout_value` (4 ms) when the nesting level is `>= dom.clamp.timeout.nesting.level` (5). See `dom/base/TimeoutManager.cpp:327-339`, `StaticPrefList.yaml:2767` and `:4104`.
- **Background timers.** `dom.min_background_timeout_value` is 1000 ms. Budget throttling is on (`dom.timeout.enable_budget_timer_throttling` = true), starts after `dom.timeout.throttling_delay` = 30000 ms, and has a background max budget of 50 ms.
- **performance.now().**
  - `privacy.reduceTimerPrecision` = true, with `privacy.resistFingerprinting.reduceTimerPrecision.microseconds` = 1000, so the normal precision is 1 ms (`StaticPrefList.yaml:18761`, `:18858`; `toolkit/components/resistfingerprinting/nsRFPService.cpp:553-559`).
  - Cross-origin-isolated callers get the unconditional 20 µs (`nsRFPService.cpp:121`, `899-901`).
  - Jitter is on (`privacy.resistFingerprinting.reduceTimerPrecision.jitter` = true).

## User agent
- **Tokens.** `rv:` plus `MOZILLA_UAVERSION`, and the `Firefox/<version>` compat token (`netwerk/protocol/http/nsHttpHandler.cpp:446`, `464`).
- **Windows OS token.** `Windows NT 10.0; Win64; x64` (`nsHttpHandler.cpp:1081-1082`).
- **No client hints.** Firefox has no `navigator.userAgentData` and sends no `Sec-CH-UA` (BCD 8.1.14).

## Error messages
- Too few arguments: `{0}: At least {1} argument{2} required, but only {3} passed` (`js/public/friend/ErrorNumbers.msg:54`).
- Wrong `this`: `'{0}' called on an object that does not implement interface {1}.` (`dom/bindings/Errors.msg:38`).
- JSON parse error: `JSON.parse: {0} at line {1} column {2} of the JSON data` (`ErrorNumbers.msg:141`).
- DOMException defaults differ from Blink's and WebKit's (`diff-exc-domexception-defaults`).

## Gaps
- **No live dump.** An `about:config` dump from a fresh profile (R5's input) was not taken on this host. The effective values here are source-derived.
- **ESR and beta not collected.** ESR 153 and beta 163 were not run. The collector takes a tag argument, so they can be added.
