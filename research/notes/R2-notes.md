# R2 notes: Browser differences (first pass, 2026-12-20)

## How this pass ran
- **Single agent.** One agent did all the work. Three helper sub-agents were started early, for (a) gecko-prefs and webkit-prefs, (b) brave-diff and edge-policies, and (c) exception-messages. A coordinating agent then relayed a "no sub-agents" rule, and all three were stopped before they reported. Their downloads under `.cache/sources/` were reused.
  - One partial file survives: `tools/collectors/gecko-prefs/index.mjs` with `preprocess.mjs`. It was reviewed, run and spot-checked against the raw source before use.
  - Every other collector was written in this session after they stopped.
- **Determinism.** Every collector writes sorted, stable output. Re-running `ua-ch`, `chromium-features`, `brave-diff`, `exception-messages` and `r2-differences` gave byte-identical files (md5 checked).
- **Validation.** All 11 JSON outputs validate against their schemas with ajv (draft 2020-12, `common.schema.json` added). Every record has `review: "draft"`.

## Collectors: what each searched and found
| Collector | Inputs (pinned) | Result |
|---|---|---|
| `ua-ch` | chromium/src `components/embedder_support/user_agent_utils.cc`, `user_agent_utils_unittest.cc`, `third_party/blink/common/user_agent/user_agent_metadata.cc` at 159.0.8154.112 and 161.0.8219.4; brave-core `chromium_src/components/embedder_support/user_agent_utils.cc` and the matching patch at v1.101.67; Edge UA guidance page | The port passes 23 of 23 brand-list assertions at both tags (8 skipped). The constants parsed from the source match the port. Microsoft's v120 sample `Sec-CH-UA` is reproduced exactly. |
| `blink-features` | `runtime_enabled_features.json5` at stable and beta | 1,339 features; 209 Win/Linux status changes 159 → 161 |
| `chromium-features` | 12 files (list in the output header) | 1,442 features. Defaults resolved for Chrome-branded x64 Win, Linux and Mac; 58-59 per OS left null because they depend on non-OS build flags |
| `gecko-prefs` | StaticPrefList.yaml, all.js, firefox.js | 5,836 prefs, 0 parse problems |
| `webkit-prefs` | UnifiedWebPreferences.yaml at WebKit-7625.2.8.18.3 | 726 prefs |
| `exception-messages` | Gecko domerr.msg, ErrorNumbers.msg, Errors.msg; Blink exception_messages.cc, dom_exception.cc; V8 message-template.h at `ac27cdef9f6b34eb0df0842974001cc4fcca4dbc` (from Chromium DEPS); WebKit DOMException.cpp, JSDOMExceptionHandling.cpp, JSC ExceptionHelpers.cpp | 1,581 records |
| `bcd-diff` | @mdn/browser-compat-data 8.1.14 (current: Chrome 159, Edge 159, Firefox 162, Safari 27.3) | 19,362 features with ranges; 6,325 whose state differs among the current stables |
| `brave-diff` | 18 brave-core files | 274 records: 184 feature overrides, 56 Brave features, 15 Shields defaults, 15 farbling facts, 3 UA facts, 1 Shields-logic fact |
| `edge-policies` | learn.microsoft.com policy index (docs commit `f3861ca0…`, updated 2026-12-09) and 17 policy pages; Chromium `policies.yaml` | 807 Edge policies, 379 Edge-only, 428 shared |
| `r2-differences` | Outputs above plus 10 timer, UA and performance source files | 77 records: 50 sourced, 27 needs-probe |

## Key findings
- **Brand list.** The UA-CH brand list is fully determined by the major version. It is GREASE plus Chromium plus the product brand, permuted by `major % 6`. The GREASE brand is `Not<c1>A<c2>Brand`, with its version from `{8, 99, 24}`.
  - Chrome 159: `"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"`.
  - Brave uses the same algorithm with brand "Brave" and `<major>.0.0.0` full versions. It switches to "Google Chrome" for sites on `brave-checks.txt`.
- **Brave farbling.** A random per-site 128-bit token, persisted in Shields metadata, is XORed with a per-session random token (kBraveFarblingTokenReset is on) and, in the renderer, with the StorageKey nonce hash. The resulting token seeds a randen PRNG and an LFSR. The per-API rules are in `brave.md`.
- **Timer clamping differs per engine.**
  - Chromium and Gecko clamp to 4 ms after nesting level 5.
  - WebKit clamps one-shot timers only from nesting level 10, and repeating timers from level 5 with a 1 ms floor.
  - `performance.now()` resolution: Chromium 100 µs (5 µs when isolated); Gecko 1 ms (20 µs when isolated); WebKit 1 ms (20 µs when high precision is allowed).
- **Firefox cookies.** Firefox 162 ships `network.cookie.cookieBehavior = 5` (partition foreign) and keeps `network.cookie.sameSite.laxByDefault = false`.
- **Safari.** Safari's WebKit sets `StorageBlockingPolicy = BlockThirdParty` and `OptInPartitionedCookiesEnabled = true`.
- **Edge history.** Edge reduced its UA from 119 (policy doc) and upgrades HTTP navigations since 120 (policy doc). Its tracking prevention defaults to Balanced.

## Assumptions
- **Gecko build defines.** `effective` values in gecko-prefs use assumed release-build defines (`RELEASE_OR_BETA`, `MOZILLA_OFFICIAL`, `XP_WIN`, …), not the real build configuration.
- **Chromium defaults.** `chromium-features` resolves defaults for Google Chrome-branded x64 desktop builds. Field trials, policy and command-line overrides are not applied.
- **Blink enabledByDefault.** `blink-features.enabledByDefault` follows the header comment of runtime_enabled_features.json5: `stable` means on, and an enabled base::Feature with `copied_from_base_feature_if: enabled_or_overridden` also means on. Finch is not modelled.
- **BCD states.** "≤N" is treated as N. A support statement with flags, a prefix or an alternative name counts as not fully supported. Edge is reported separately from Chrome only where they differ.
- **BCD-to-area mapping.** The mapping of BCD features to lite feature areas (prefix rules in `tools/collectors/r2-differences/index.mjs`) is a heuristic. It is an API-presence difference list, not a behaviour list.
- **Edge brand model.** Edge's brand list is modelled as the upstream algorithm with brand "Microsoft Edge". This is supported by Microsoft's v120 sample, but the pinned versions still need the probe.
- **Field name.** `differences.json` records cite in `sources`, per the research conventions. The plan's sample calls this field `evidence`. Consumers should read `sources`.

## Blocked or not done
- **R2.2 confirmation.** Confirming the ported brand lists against real `Sec-CH-UA` headers needs the difference probe: real Chrome, Edge and Brave on reference hosts sending requests to the network lab. Not run.
- **R2.1 probe items.**
  - 14 event-order micro-tests (`diff-probe-*`) and the needs-probe behaviour records (timers in WebKit, third-party cookies, storage partitioning, mixed content, HTTPS upgrades, composed exception messages) need the probe.
  - Safari needs macOS or iOS hosts.
  - The extensions area has no BCD data in this collector's areas, so it has only a pending-probe record.
- **Safari 27.3 tag.** Not published. Re-run `webkit-prefs`, `exception-messages` and `r2-differences` when `WebKit-7626.1.17` appears. `pins.json` (owned outside R2) still says "to be resolved"; proposed values are Safari 27.3 and `WebKit-7626.1.17` once it is published, with `WebKit-7625.2.8.18.3` as the interim tag.
- **Edge sources.** Edge ADMX templates and docs source: `MicrosoftDocs/Edge-Enterprise` was not reachable ("Repository not found"). The GitHub REST API was rate-limited (403) for this IP during the pass.
- **Brave gaps.** Brave's default third-party cookie mode was not found in the fetched files. The WebGL, WebGPU, speech, plugins, screen and enumerateDevices farbling paths were not collected.
- **WebKit gaps.** WebKit `minimumDOMTimerInterval` default value; JSC "not enough arguments" and "undefined is not an object" text (generated bindings and JSCJSValue).
- **Not collected yet.** Firefox ESR and beta, Edge beta policy diffs, and older Chromium tags for full per-version history.

## Left for the living-track re-runs
- Re-run every collector at each new stable and beta: the collectors take tag arguments, and `blink-features` diffs stable against beta automatically.
- Extend `chromium-features` beyond 12 files once R14 says which feature files the field-trial analysis needs.
- Add the `about:config` dump (R5) and the difference-probe harness outputs as `probe` sources. Flip the `needs-probe` records to `probed`.
- Add history records for older versions by running `ua-ch`, `blink-features` and `chromium-features` at older tags. Only versions confirmed in fetched sources were recorded in this pass.
