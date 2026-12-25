# Brave 1.101.67 (Chromium 159) — R2 browser notes

First pass, 2026-12-20. Review state: draft. Pinned: `brave/brave-core@v1.101.67` (`research/pins.json`). Paths are relative to brave-core unless marked `chromium/src`. Line numbers are located at run time by the `brave-diff` collector (`brave-diff.json`, 274 records).

## Shields defaults
Each Shields type is registered with a default `ContentSetting` (`chromium_src/components/content_settings/core/browser/content_settings_registry.cc`):

| Shields type | Registered default | Line |
|---|---|---|
| BRAVE_SHIELDS | ALLOW (Shields up) | 137 |
| BRAVE_ADS, BRAVE_TRACKERS | BLOCK | 55, 66 |
| BRAVE_HTTP_UPGRADABLE_RESOURCES | BLOCK | 88 |
| BRAVE_REFERRERS | BLOCK | 98 |
| BRAVE_FINGERPRINTING_V2 | ASK, which maps to ControlType::DEFAULT, then farbling BALANCED ("standard") | 125 |
| BRAVE_HTTPS_UPGRADE | ASK, which maps to ControlType::BLOCK_THIRD_PARTY | 77 |
| BRAVE_COOKIES | ALLOW (placeholder; the real default comes from Chromium's COOKIES setting) | 108-123 |

- **HTTPS upgrade.** `GetHttpsUpgradeControlType` maps ALLOW to "disabled", BLOCK to "HTTPS only", ASK to `BLOCK_THIRD_PARTY`, and anything else to "upgrade when available" (`components/brave_shields/core/browser/brave_shields_utils.cc:657-679`). The code comment on the ASK branch reads "HTTPS Only (prefer https)". Which UI label the default ASK corresponds to is recorded as-is and left for the probe.
- **Third-party cookies.** Brave's default third-party cookie mode was not found in the fetched files, so it is not stated here (needs-probe; `diff-third-party-cookies-default`).
- **Fingerprinting level** (`brave_shields_utils.cc:785-807`, `588-605`).
  - Shields down, or the `kBraveFarbling` feature off, gives OFF.
  - The fingerprinting control maps ALLOW to OFF, DEFAULT to BALANCED, and BLOCK to MAXIMUM.
  - BLOCK counts as strict only while `kBraveShowStrictFingerprintingMode` is enabled. It is disabled by default (`components/brave_shields/core/common/features.cc:87-88`), so a stored BLOCK otherwise behaves as DEFAULT.

## Farbling algorithm
1. **Token per site.** `BraveShieldsSettingsService::GetFarblingToken` (`components/brave_shields/core/browser/brave_shields_settings_service.cc:411-453`) works as follows:
   - Only http(s) URLs get a token.
   - The token is a random 128-bit `base::Token` (`CreateFarblingToken`, lines 61-71), created on first use. It is stored in the site's Shields metadata under `farbling_token`, keyed by the host pattern from `content_settings::CreateHostPattern(url)` (`brave_shields_utils.cc:151-153`).
   - **Containers.** A container's storage partition XORs in a hash of the container id (lines 434-440).
   - **Session reset.** With `kBraveFarblingTokenReset`, which is enabled (`components/brave_shields/core/common/features.cc:64`), the token is XORed with a random profile-level token created once per browser session (lines 442-451). Farbled values therefore change across browser restarts and stay stable within a session.
2. **Renderer adjustment.** `BraveSessionCache` (`third_party/blink/renderer/core/farbling/brave_session_cache.cc:252-279`) receives the token through `ShieldsSettings`. When the frame's StorageKey has a nonce (first-party ephemeral storage, anonymous iframes), both halves are XORed with `base::FastHash(nonce)`.
3. **PRNG.** `FarblingPRNG` is `absl::random_internal::randen_engine<uint64_t>` (`components/brave_shields/core/common/farbling_prng.h:15`), seeded with `token.high ^ token.low ^ FarbleKey` (`brave_session_cache.cc:475-481`). Canvas, string and audio paths also use a 64-bit LFSR, `v >> 1 | ((v << 62) ^ (v << 61)) & mask` (`brave_session_cache.cc:55-57`).
4. **Per-API perturbation.** Each API has its own webcompat content setting, which can turn farbling off for that API on a site:

| API | BALANCED (default) | MAXIMUM (strict) | Citation |
|---|---|---|---|
| Canvas readback | HMAC-SHA256(token, pixels), then 32 bytes × 16 iterations flipping the low bit of channel `v%3` of pixel `v%n` (512 flips per readback) | same | `brave_session_cache.cc:362-396` |
| Web Audio | every sample × `0.999 + (token.high/2^64)/1000` | LFSR noise `(v/2^64)/10` seeded by token.low | `brave_session_cache.cc:327-345`; `third_party/blink/renderer/platform/brave_audio_farbling_helper.cc:32-44` |
| navigator.hardwareConcurrency | `4 + prng % (true+1-4)`; true value if below 4 | the same with true replaced by 8 | `chromium_src/third_party/blink/renderer/core/execution_context/navigator_base.cc:21-55` |
| navigator.deviceMemory | uniform over {4..true} of {2,4,8,16,32} | any of the five | `chromium_src/third_party/blink/renderer/core/frame/navigator_device_memory.cc:19-66` |
| navigator.languages | first language only | `["en-US","en"]` | `chromium_src/third_party/blink/renderer/core/frame/navigator_language.cc:28-43` |
| navigator.userAgent | unchanged | real UA + 0-4 trailing spaces | `navigator_base.cc:71-82`; `brave_session_cache.cc:415-425` |
| Local fonts | default-language fonts allowed; other eligible fonts visible with p = 1/20 per family | same | `brave_session_cache.cc:444-473` |
| Pointer screenX/Y | `client × zoom + [0,8]`, with `kBraveBlockScreenFingerprinting` (desktop default on) | same | `brave_session_cache.cc:200-250`; `chromium_src/third_party/blink/common/features.cc:23-29` |

5. **No farbling** for `file:`, `chrome-extension:`, `chrome-untrusted:` or display-isolated schemes (`brave_session_cache.cc:118-126`).

## User agent and client hints
- **Brand.** The UA-CH brand is hard-coded "Brave", and every non-GREASE brand in the full-version list carries `<major>.0.0.0` (`chromium_src/components/embedder_support/user_agent_utils.cc:13`, `34-35`; patch `patches/components-embedder_support-user_agent_utils.cc.patch`).
  - The GREASE brand and the order are Chromium's. For 159: `"Brave";v="159", "Not/A)Brand";v="8", "Chromium";v="159"` (`ua-ch.json`).
- **Hidden brand on listed sites.** For sites on the component-delivered `brave-checks.txt`, "Brave" becomes "Google Chrome" in both `navigator.userAgentData` and the `Sec-CH-UA` / `Sec-CH-UA-Full-Version-List` headers (`components/brave_user_agent/browser/brave_user_agent_exceptions.cc:20,84`; `browser/net/brave_user_agent_network_delegate_helper.cc:20-23`; `brave_session_cache.cc:214-228`).
- **Device model.** `BuildModelInfo()` returns "" (`chromium_src/components/embedder_support/user_agent_utils.cc:20-22`).

## Chromium features Brave flips
- `app/feature_defaults_unittest.cc` asserts 184 overrides: 167 disabled, 17 enabled.
- **Web-visible changes.**
  - **Disabled:** Prerender2, FencedFrames, Topics (`network::features::kBrowsingTopics`), Privacy Sandbox ads APIs, the built-in AI APIs (Prompt, Summarizer, Writer, Rewriter, Proofreader, Translator, LanguageDetector), DigitalGoods, WebIdentity digital credentials, PervasiveSharedDictionaries and HttpsFirstBalancedMode.
  - **Enabled:** ReduceUserAgentMinorVersion, UACHOverrideBlank, MixedContentAutoupgrade, ReducedReferrerGranularity, PartitionConnectionsByNetworkIsolationKey and LocalNetworkAccessChecksWebSockets.
- **Brave's own features** (56 records), including:
  - kFileSystemAccessAPI, kNavigatorConnectionAttribute and kBraveWebBluetoothAPI: disabled.
  - kPartitionBlinkMemoryCache, kRestrictWebSocketsPool and kRestrictEventSourcePool (desktop): enabled.
  - kBraveGlobalPrivacyControl, kBraveHttpsByDefault and kBraveFirstPartyEphemeralStorage: enabled.
  - kBraveRoundTimeStamps and kWebGLBalancedFingerprintingProtection: disabled.

## Gaps
- The WebGL, WebGPU, speech-voices, plugins, screen and enumerateDevices farbling paths were not collected; only their webcompat setting names are known (`content_settings_registry.cc:29-50`).
- The default third-party cookie mode needs a probe.
- The canvas and audio algorithms are described from source and have not been checked against outputs.
