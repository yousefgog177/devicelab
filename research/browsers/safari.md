# Safari 27.3 (WebKit) — R2 browser notes

First pass, 2026-12-20. Review state: draft.

## Which Safari, which WebKit tag
- **Current stable.** Safari stable is **27.3**, released 2026-12-14 with engine version 626.1.17. This comes from `@mdn/browser-compat-data` 8.1.14, `browsers.safari.releases["27.3"]`, status "current". Apple's Safari release-notes index (https://developer.apple.com/documentation/safari-release-notes) lists "Safari 27.3 Release Notes" and "Safari 27.4 Beta Release Notes".
- **Tag mapping.** In WebKit's GitHub tags, Safari engine versions appear as `WebKit-7<engine_version>`. For example, Safari 18.2 is engine 620.1.16 and has tag `WebKit-7620.1.16`; Safari 26 (622.1.22) has the `WebKit-7622.1.22.*` series. The older `releases/Apple/Safari-*` tags stop at 18.3.1.
- **No 27.3 tag yet.** No `WebKit-7626.*` tag was published on 2026-12-20. `git ls-remote --tags` showed none, and a raw fetch of `WebKit-7626.1.17` returned 404.
- **Tag used.** This pass therefore uses **`WebKit-7625.2.8.18.3`**, the newest tag on the Safari 27.2 branch (engine 625.2.8, Safari 27.2 per BCD). It is recorded as `tagMatch: "unverified"` in `webkit-prefs.json` and `exception-messages.json`.
- **Action.** Re-run `webkit-prefs`, `exception-messages` and `r2-differences` once the 7626.1.17 tag appears. `pins.json` (not editable by R2) should record Safari 27.3 with this tag note.

## Data files
| File | What | Records |
|---|---|---|
| `webkit-prefs.json` | UnifiedWebPreferences.yaml: type, status, category, per-frontend defaults with platform conditions, and the status-implied default (from the file's header comment) | 726 prefs |
| `exception-messages.json` | DOMException table, JSDOMExceptionHandling templates and JSC ExceptionHelpers | 55 WebKit records |
| `bcd-diff.json` | BCD support where Safari 27.3 differs from the other browsers | — |

### webkit-prefs.json
- Prefs by status: embedder 258, internal 156, stable 116, testable 73, mature 40, unstable 35, preview 24, developer 16.
- 8 more prefs use a status macro (for example `Webgpu_feature_status`) that is defined outside the file. Those are left unresolved.

### bcd-diff.json
- 570 features are supported in Safari 27.3 but not in Chrome 159.
- 3,857 are supported in Chrome 159 but not in Safari.

## Preferences with compatibility impact (`WebKit-7625.2.8.18.3`)
All in `Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml`.

| Pref | Status | WebKit default | Lines |
|---|---|---|---|
| StorageBlockingPolicy | embedder | `WebCore::StorageBlockingPolicy::BlockThirdParty` | 8161-8174 |
| OptInPartitionedCookiesEnabled | stable | true | 6137-6150 |
| IsThirdPartyCookieBlockingDisabled | developer | false | 4458-4472 |
| StorageAccessAPIEnabled | embedder | true | 8132-8144 |
| UpgradeKnownHostsToHTTPSEnabled | internal | true | 8771-8781 |
| HTTPSByDefaultEnabled | testable | false | 3625-3638 |
| CookieStoreAPIEnabled | stable | `defaultCookieStoreAPIEnabled()` | 2091-2105 |
| WebGPUEnabled | status macro | `ENABLE(WEBGPU_BY_DEFAULT)` → true, else false | 9723-9741 |
| HiddenPageDOMTimerThrottlingEnabled | embedder | conditional, false by default | 3680-3693 |

`ENABLE_WEBGPU_BY_DEFAULT` is 1 for macOS ≥ 26.0, iOS and visionOS (`Source/WTF/wtf/PlatformEnable.h:646-647` at the 7625.2.8 tag).

## Timers and timing
- **Timer clamps** (`Source/WebCore/page/DOMTimer.cpp:57-61`, `418-434`).
  - One-shot timers have no minimum and are clamped only from nesting level 10.
  - Repeating timers have a 1 ms minimum and are clamped from nesting level 5.
  - The clamp value is `ScriptExecutionContext::minimumDOMTimerInterval()`, which is not in the collected files (needs-probe).
- **performance.now().** Resolution is 1 ms by default (`Source/WebCore/page/Performance.cpp:73`). It becomes 20 µs after `allowHighPrecisionTime()` (`Source/WTF/wtf/Seconds.h:104-106`).

## User agent
- **macOS UA.** The UA starts `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)`, followed by the application suffix (`Source/WebCore/platform/mac/UserAgentMac.mm:39`).
- **No client hints.** Safari has no UA-CH (BCD).

## Error messages
- Wrong `this`: `Can only call {Interface}.{function} on instances of {Interface}` (`Source/WebCore/bindings/js/JSDOMExceptionHandling.cpp:312`).
- Wrong argument type: `Argument N ('name') to Interface.fn must be ...` (`JSDOMExceptionHandling.cpp:234-237`).
- JSC adds ` (evaluating '<source>')` to its TypeErrors (`Source/JavaScriptCore/runtime/ExceptionHelpers.cpp:100-109`).
- DOMException defaults carry legacy codes (`Source/WebCore/dom/DOMException.cpp:39+`).

## Gaps
- The tag is not the 27.3 tag.
- Safari's Develop-menu settings, ITP behaviour and iOS differences need probes on macOS or iOS hardware, which this Windows host cannot run.
- JSC messages for "not enough arguments" and "undefined is not an object" are produced in generated bindings and JSCJSValue. They were not collected.
