# Research decisions

Each entry: date, decision, evidence, and the ADR it feeds (ADR numbers from `plans/02-architecture.md`). Entries marked **process** record how this research pass was run.

## D-001 (2026-12-20, process): pinned versions for the first pass
- **Decision:** Chrome 159.0.8154.112, Edge 159.0.4402.72, Brave 1.101.67, Firefox 162.0.1 (`FIREFOX_162_0_1_RELEASE`), Playwright 1.66.1, Puppeteer 26.3.0, devtools-protocol 0.0.1778351, BCD 8.1.14, @webref/idl 3.88.3. Safari is resolved by the R2 pass.
- **Evidence:** Chrome for Testing `last-known-good-versions.json`, Mozilla `product-details` `firefox_versions.json`, `edgeupdates.microsoft.com/api/products`, Brave's GitHub latest release, npm registry, all read on 2026-12-20. Recorded in `research/pins.json`.
- **Feeds:** every track; the release watcher compares against these pins.

## D-002 (2026-12-20, process): assumed M1 profile set
- **Decision:** research scope for "M1" follows `plans/03-profiles-and-data.md` section 8 (Windows 11: Chrome, Edge, Brave on an Intel iGPU laptop, NVIDIA mid-range desktop and AMD desktop at 1080p/100%, 1440p/125%, 4K/150%; Ubuntu LTS: Chrome and Firefox on integrated and discrete GPUs). Concrete GPU models are placeholders in `research/pins.json` until the open decision "which devices make up the first 24 profiles" is made.
- **Evidence:** `PLAN.md` open decisions; `plans/03-profiles-and-data.md` section 8.
- **Feeds:** R3, R9, R10, R11, R14 exit checks that are defined over "every M1 browser/OS/GPU".

## D-003 (2026-12-20, process): what this pass can and cannot establish
- **Decision:** this pass covers everything derivable from specifications, browser source at pinned tags, vendor documentation and public datasets, with collectors for every table whose inputs are public. Everything that the plan assigns to probe runs on the reference host pool, the device farm, render-farm GPUs, other host OSes or multi-platform native build spikes is recorded as `needs-probe` / `needs-build` / `needs-device` with the probe or build defined, and the dependent exit checks are reported `blocked`. No probe result is inferred.
- **Evidence:** the only host available is one Windows 11 x64 development machine; no reference hosts, device farm, render farm or CI exist yet.
- **Feeds:** `research/exit-checks.json`.

## D-004 (2026-12-20, process): sub-agent grouping and cross-check
- **Decision:** the plan calls for one research and one cross-check sub-agent per track. This pass ran eight research sub-agents (R1; R2; R3+R4; R5; R8; R6+R7+R9; R10–R13; R14) and grouped cross-check agents that answer a sampled question set per track from independent sources before comparing with the first pass. Every record stays at `review: draft` or `cross-checked`; `approved` is reserved for the human track owner, so the plan's "every record is approved" criterion is open by construction.
- **Evidence:** cost and tool limits of a single session; the human reviewer role in the plan's Roles table.
- **Feeds:** review workflow.

## D-006 (2026-12-20, process): concurrency limit set by the user
- **Decision:** at most five sub-agents run at once, and no sub-agent starts agents of its own. The R6+R7+R9, R10–R13 and R14 agents, started in the first wave of eight, were paused when this rule arrived and resumed with their context once slots freed. Cross-check agents run within the same limit.
- **Evidence:** user instruction during the run.

## D-005 (2026-12-20, process): R14 scope in this pass
- **Decision:** R14 was run as a descriptive fact-gathering pass (framework default switches and their documented effects, protocol attachment, documented automation indicators, documented automated-versus-ordinary differences, variations switches, RFC 9421 and Web Bot Auth). This pass did not design, prototype or test techniques for hiding automation indicators from pages; that work belongs to the later engineering plans and is not research output.
- **Feeds:** ADRs 17, 20, 21.

## D-007 (2026-12-20): Chromium 159 has no policy for TLS version range or post-quantum key agreement
- **Finding (R8, open for decision):** `SSLVersionMin` (supported 66–97), `SSLVersionMax` (58–74) and `PostQuantumKeyAgreementEnabled` (116–146) are all out of support at Chrome 159, and //net refuses versions below TLS 1.2. The profile fields `network.tls.minVersion`, `maxVersion` and `postQuantumKeyAgreement` therefore have no Chromium mechanism at the pinned version; the plan's sample knob record holds only for Chrome 66–97.
- **Evidence:** `research/network/net-knobs.json`, `research/notes/R8-notes.md` (policy YAMLs at 159.0.8154.112).
- **Needs:** a decision in the profile schema (drop, restrict to older versions, or move to the envbuild Chromium build). Feeds ADRs 18 and 19.

## D-008 (2026-12-20): Cronet's native C API is absent at the pinned Chromium tag
- **Finding (R8, open for decision):** `components/cronet/native` exists at 145.0.7632.159 but not at 159.0.8154.112, where Cronet builds for Android only. PLAN.md's open decision "lite-mode transport for Chromium profiles: Cronet, confirmed through R8" is not confirmed, and exit check R8.4 cannot pass as written.
- **Evidence:** `research/network.md`, `research/notes/R8-notes.md`.
- **Needs:** an ADR choosing between pinning the last native-API milestone, maintaining a fork of the removed native layer, or embedding //net another way. Feeds ADR 9.

## D-009 (2026-12-20): `navigator.deviceMemory` range depends on browser version
- **Finding (R1, open for decision):** at Chromium 159, `approximated_device_memory.cc` (lines 59–79) clamps to 2–32 GiB on desktop and 1–8 GiB on Android; BCD records the change from Chrome 147 (values 2, 4, 8, 16, 32). `plans/03-profiles-and-data.md` section 1.7 and the plan's R1 sample record still state 0.25–8 with "Chromium caps at 8".
- **Evidence:** `research/specs/value-rules.curated.json`, `research/notes/R1-notes.md`.
- **Needs:** the profile schema and `@envbuild/rules` to make the allowed set version- and platform-dependent.

## D-010 (2026-12-20): Safari source pin
- **Decision:** Safari 27.3 is current stable; its WebKit tag was not yet published, so research pins `WebKit-7625.2.8.18.3` (27.2 branch) and marks WebKit-source claims unverified for 27.3. Re-pin when the 27.3 tag appears (release watcher job).
- **Evidence:** `research/notes/R2-notes.md`; `research/pins.json`.

## D-011 (2026-12-20): Chromium's GPU testing switches no longer exist
- **Finding (R5, open for decision):** `--gpu-testing-vendor-id`, `--gpu-testing-device-id` and their siblings exist at 64.0.3282.186 and are absent from 65 onward, including 159.0.8154.112. Sub-plan 01 R5 and the full-engine plan name them as the mechanism that drives GPU blocklist and workaround decisions.
- **Evidence:** `research/emulation/chromium-switches.json`, `research/notes/R5-notes.md`.
- **Needs:** GPU identity in full mode comes from the host GPU (grid scheduling onto a matching host) or from the envbuild Chromium build's GPU info collector. Feeds ADR 7 and the full-engine plan.

## D-012 (2026-12-20): Firefox and WebKit automation coverage gaps at the pinned versions
- **Finding (R5):** Firefox 162 lacks BiDi touch, scripting, scrollbar, forced-colors and viewport-meta emulation, `setBypassCSP`, the Bluetooth module and the client-hints override that chromium-bidi 17.0.2 provides; WebAuthn, permissions and GPC are available through Marionette commands. Firefox's `Preferences` policy accepts only a fixed list of `security.*` prefs, so TLS prefs go through the session profile's `user.js` or the dedicated `SSLVersionMin`/`SSLVersionMax` policies. At `WebKit-7625.2.8.18.3` there is no page-zoom automation command and no BiDi emulation module.
- **Evidence:** `research/emulation/bidi-support.json`, `research/emulation/gecko-policies.json`, `research/emulation-support.json`.
- **Feeds:** ADR 17 (instrumentation), the per-family mechanism table.

## D-013 (2026-12-20): corrections to the R6 prior-art table and lite-component binaries
- **Finding (R6/R7):** webidl-conversions is BSD-2-Clause (not MIT); the Android Emulator source is GPL-2.0 (QEMU-based), so it runs as a separate tool only; Chromium's Python test server is gone at 159 (`EmbeddedTestServer` replaces it); wptrunner's `setup.py` says MPL 2.0 while the repository licence is BSD-3-Clause. Prebuilt rusty_v8 v158.1.0 carries V8 15.8.62.23 while Chrome 159 ships V8 15.9.128.73, and prebuilt mozjs tracks Firefox ESR 153.9, so envbuild builds both itself to pin per browser version. Firefox 162 vendors Skia m149 against Chromium 159's m159.
- **Evidence:** `research/prior-art.md`, `research/components/*.json`, `research/notes/R6-notes.md`, `research/notes/R7-notes.md`.
- **Feeds:** ADRs 1, 4, 7, 11; `third_party/` build scripts.

## D-014 (2026-12-20): proprietary CDMs in lite mode
- **Finding (R10, open for decision):** Widevine and FairPlay CDMs are licensed to browser vendors and cannot be embedded in lite mode; PlayReady in Chrome is built only into Chrome-branded Windows builds, hardware-secure only, and is dropped in incognito; Firefox release blocks PlayReady on most sites by default. Lite mode can implement Clear Key fully; for the proprietary key systems it can only report the profile's `requestMediaKeySystemAccess` answers, which conflicts with principle 4 ("every value envbuild reports is backed by whatever actually executes").
- **Evidence:** `research/media/key-systems.json`, `research/media.md`, `research/notes/R10-notes.md`.
- **Needs:** an ADR on proprietary key systems in lite mode (route to full mode, or report as unsupported). Brave's `proprietary_codecs` build flag is unverified.

## D-015 (2026-12-20): automation facts that change sub-plan 13 assumptions
- **Finding (R14):** Playwright dropped `--enable-automation` in 1.60.0 but always launches with `--remote-debugging-pipe`, which at Chromium 159 still sets `navigator.webdriver`; a fixed `--remote-debugging-port` does not. `Emulation.setAutomationOverride` can only enable the flag. The property exists only on Window `navigator` in all three engines, so worker realms read `undefined`. Firefox 162 sets the flag when Marionette or the Remote Agent starts listening, not at WebDriver session start as the spec describes. Chrome for Testing uses the built-in field-trial testing config and never fetches a variations seed. For Web Bot Auth, IETF draft -01 requires `Signature-Agent` as a structured dictionary while Cloudflare's verifier implements the older string form.
- **Evidence:** `research/automation.md`, `research/automation/indicator-matrix.json`, `research/automation/source-excerpts.json`, `research/notes/R14-notes.md`.
- **Feeds:** ADRs 17, 20, 21; the R14.2 indicator matrix's worker cells and sub-plan 13's realm list; the signer must target a specific draft revision per verifier.

## D-016 (2026-12-20, process): cross-check conflicts are left for the reviewer
- **Decision:** conflicts found by cross-check agents stay in `research/pending/` with both sides and sources. The coordinator does not edit collectors or records to resolve them; the human reviewer approves the correction. First conflicts: Apple NSURLError SSL codes off by one in `apple-errors.json` (R8-X8.3), Firefox `network.http.max-connections` taken from the Android branch in `net-knobs.json` (R8-X8.7-knob), plus R6-X6.1 and R10-X10.3b.

## D-017 (2026-12-20, process): cross-check outcome of the first pass
- **Result:** 210 claims cross-checked across all 14 tracks from independent sources: 191 agree, 11 conflict, 7 not covered, 1 unsure. Verdicts in `research/crosscheck/R<n>-verdicts.json`; every conflict is held in `research/pending/` with both sides and sources. About 60 hand-written records were moved to `review: cross-checked`; agreements on collector-generated records are listed in the verdict files only (collector output is regenerated).
- **Conflicts awaiting the reviewer:** R5-X5.1 and R12-X12.15 and R14-X14.10b (CDP parameters taken from devtools-protocol 0.0.1778351 that Chromium 159's own `.pdl` files lack); R6-X6.1 (jsdom `LICENSE.txt` also carries W3C and Unicode notices); R8-X8.3 (Apple NSURLError SSL codes off by one); R8-X8.7-knob (Firefox `network.http.max-connections` from the Android branch: desktop is 900); R9-X9.9 (keyboard maps modelled on xkeyboard-config 2.49, Ubuntu 24.04 ships 2.41); R10-X10.3b (Brave does build with `proprietary_codecs = true`, `build/args/blink_platform_defaults.gni` lines 12–23 at v1.101.67, which also resolves the open point in D-014); R13-X13.3 (USB/IP attach needs uid 0 or CAP_DAC_OVERRIDE, not CAP_SYS_ADMIN); R13-X13.7 (only `MFVirtualCameraAccess_AllUsers` needs administrator rights); R14-X14.3b (two Puppeteer disabled features are conditional on an environment variable).
- **Systemic fix needed:** three of the conflicts share one cause. Collectors that read the npm `devtools-protocol` package must compare parameters and enum values, not just command names, against the `.pdl` files at the pinned Chromium tag, or read the `.pdl` files directly.
- **Not covered, for the living-track re-runs:** `window.screen` record (R1), Chrome UA-reduction phase versions 101/107/110/113 (R2), Firefox WebGL backend per OS and Windows custom scaling range (R3), the 19 CSS system-colour keywords (R9), Firefox MSE eviction limits 150/20 MiB (R10), Puppeteer `aria/` selector via `Accessibility.queryAXTree` (R12).
