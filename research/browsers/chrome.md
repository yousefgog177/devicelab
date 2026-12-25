# Chrome (Chromium 159) — R2 browser notes

First pass, 2026-12-20. Review state: draft. Pinned: Chrome stable 159.0.8154.112, beta 161.0.8219.4 (`research/pins.json`). Every claim cites `chromium/src` at a tag, as `path:lines@tag`.

## Data files
| File | What | Records |
|---|---|---|
| `blink-features.json` | Blink runtime-enabled features, with per-platform status, default enablement, origin trials and base::Feature links. Also stable-vs-beta changes. | 1,339 (Win: 723 stable, 317 experimental, 100 test, 199 off) |
| `chromium-features.json` | `BASE_FEATURE` defaults in 12 high-value files, resolved for Win, Linux and macOS | 1,442 (Win: 602 enabled, 603 disabled, 179 not built, 58 unresolved) |
| `ua-ch.json` | Brand-list and GREASE algorithm, plus the brand lists for the profile versions | 7 |
| `exception-messages.json` | Blink `ExceptionMessages` helpers, DOMException defaults and V8 message templates | 564 Chromium records |
| `bcd-diff.json` / `bcd-ranges.json` | BCD support per feature, and the features where support differs | 6,325 / 19,362 |

## User agent and client hints
- **Reduced UA.** `kReduceUserAgentMinorVersion` is a `stable` runtime feature (`third_party/blink/renderer/platform/runtime_enabled_features.json5:5571@159.0.8154.112`). `GetProductAndVersion()` then uses the reduced product version (`components/embedder_support/user_agent_utils.cc:465-470`).
- **Frozen platform tokens.** `Windows NT 10.0; Win64; x64` and `Macintosh; Intel Mac OS X 10_15_7` (`user_agent_utils.cc:298-300`).
- **Brand list.** The list holds `[GREASE, "Chromium", product brand]`, permuted by a fixed table indexed by `major % 3!` (`user_agent_utils.cc:210-256`, `504-533`).
  - The GREASE brand is `Not<c1>A<c2>Brand`, with `c1 = chars[major % 11]` and `c2 = chars[(major+1) % 11]`, over `chars = " (:-./);=?_"`. Its version is `["8","99","24"][major % 3]`, plus `.0.0.0` in the full-version list (`user_agent_utils.cc:535-552`).
  - Serialized as an RFC 8941 list (`third_party/blink/common/user_agent/user_agent_metadata.cc:38-66`).
- **Port.** `tools/collectors/ua-ch/brand-list.mjs` reproduces all 23 brand-list assertions in `user_agent_utils_unittest.cc` at both 159.0.8154.112 and 161.0.8219.4. It also matches the constants parsed from the source.
  - Chrome 159: `"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"`.
  - Chrome 161 (beta): `"Google Chrome";v="161", "Chromium";v="161", "Not;A=Brand";v="24"`.
  - Confirming these against real headers needs the probe (R2.2).
- `UACHOverrideBlank` is disabled by default in Chrome (`third_party/blink/common/features.cc:2305`). Brave enables it; see `brave.md`.

## Defaults with compatibility impact (compile-time, Windows)
| Feature | Default | Citation |
|---|---|---|
| ThirdPartyStoragePartitioning | enabled | `net/base/features.cc:335` |
| ForceThirdPartyCookieBlockingEnabled | disabled | `net/base/features.cc:470-472` |
| AutoupgradeMixedContent | enabled | `third_party/blink/common/features.cc:1536-1538` |
| HttpsUpgrades | enabled | `chrome/common/chrome_features.cc:1245` |
| HttpsFirstBalancedMode | enabled | `chrome/common/chrome_features.cc:1219` |
| SetIntervalWithoutClamp | enabled | `third_party/blink/common/features.cc:2053` |
| IntensiveWakeUpThrottling | enabled | `third_party/blink/common/features.cc:922` |
| LocalNetworkAccessChecks | enabled | `services/network/public/cpp/features.cc:210` |
| ReduceAcceptLanguage | disabled | `services/network/public/cpp/features.cc:193` |

These are compile-time defaults. Field trials (the variations seed, covered by R14), enterprise policy and command-line switches can change them at run time.

## Timers and timing
- **Nesting clamp.** When `nesting_level_ > 6` (Blink counts from 1, so this is the spec's `> 5`), timeouts below 4 ms become 4 ms (`third_party/blink/renderer/core/scheduler/dom_timer.cc:62-63`, `352-354`).
- **setInterval.** The historical 1 ms floor on `setInterval` applies only when `SetIntervalWithoutClamp` is off (`dom_timer.cc:369-371`).
- **performance.now().** Resolution is 100 µs, or 5 µs when cross-origin isolated. Clamping uses a pseudorandom transition threshold per interval (`third_party/blink/renderer/core/timing/time_clamper.h:23-24`).

## Stable vs beta (159 → 161)
- 209 features change their Win or Linux status. 142 are new in 161, and 48 runtime flags are removed (typically flags of shipped features).
- 12 move to `stable`, among them `GlobalPrivacyControlApi`, `CSSCornersShorthand` and `SpecCompliantXmlMimeTypes` (`blink-features.json` `betaChanges`).

## Gaps
- `chromium-features` covers 12 files, not the whole tree; the list is in the collector header.
- Field-trial configurations are not applied.
- Unresolved defaults (null) depend on build flags such as `ENABLE_*` or `USE_*`.
