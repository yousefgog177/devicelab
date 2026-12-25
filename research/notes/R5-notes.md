# R5 notes: Configuration mechanisms (first pass, 2026-12-20)

## What was run

| Collector | Inputs fetched (cache `.cache/sources/<collector>/`) | Output | Cold run |
|---|---|---|---|
| `cdp-protocol` | devtools-protocol npm 0.0.1778351 (local); `browser_protocol.pdl` (+ `domains/*.pdl` for the 11 named domains where split) at CfT latest-per-milestone tags 115, 120, 125, 130, 135, 140, 145, 150, 155, 159.0.8154.112, 161.0.8219.4; `DEPS` and V8 `include/js_protocol.pdl` at the V8 revision 159 uses (googlesource) | `research/emulation/cdp-protocol.json` (59 domains, 682 commands, 232 events), `cdp-protocol-versions.json` (405 items), `cdp-protocol-versions.md` | 35.6 s |
| `chromium-switches` | the 5 plan files plus `media_switches`, `ui_base_switches`, `base_switches`, `display_switches`, `variations_switches`, `embedder_support/switches`, `network_switch_list.h`, 3 feature files, at 159; `gpu_switches.cc` at 64.0.3282.186 and 65.0.3325.181 | `chromium-switches.json` (765 switches, 317 features) | 14.2 s |
| `chromium-policies` | `policies.yaml`, Gitiles recursive listing of `policy_definitions/`, 68 policy YAMLs | `chromium-policies.json` (index of 1424 policies; 68 detailed) | 36.7 s |
| `gecko-policies` | `policies-schema.json`, `Policies.sys.mjs` | `gecko-policies.json` (128 policies + Preferences allow-list) | 0.8 s |
| `bidi-support` | BiDi spec, Permissions, Web Bluetooth, WebAuthn, Generic Sensor and UA-CH specs at pinned commits; Firefox `remote/webdriver-bidi/jar.mn`, 14 root modules, `marionette/driver.sys.mjs`; Chromium `third_party/chromium-bidi` README and `CommandProcessor.ts`; WebKit `Automation.json`, `protocol/Bidi*.json`, `WebDriverService.cpp`, `DerivedSources-input.xcfilelist` | `bidi-support.json` (131 methods; classic extension endpoints; Marionette and WebKit command lists) | 17.6 s |
| `chromium-source-of-truth` | 45 Chromium files at 159 | `chromium-source-of-truth.json` (45 locations, all anchors verified) | 22.5 s |
| `os-controls` | 11 vendor-doc pages, 5 Chromium policy-loader files, Firefox `EnterprisePoliciesParent.sys.mjs` | `resource-controls.json` (11), `policy-scoping.json` (6) | 8.9 s |
| `realm-reach` (probe runner + `records.mjs`) | none; local pages in `tools/collectors/realm-reach/pages/` | `realm-reach.json` (65), `probes/realm-reach-edge-159-win11.json` | probe ~25 s |
| `emulation-support` (generator + `validate.mjs` + `run-r5.mjs`) | 4 Chromium pref-name headers, 9 Gecko files, 2 docs; reads every output above, R2's `research/browsers/gecko-prefs.json` and `edge-policies.json`, and BCD | `research/emulation-support.json`, `research/emulation/emulation-support-table.md` | 3.8 s |

Total cold run time is 140.4 s; warm run time is 2.5 s. A second run produced byte-identical outputs (`research/notes/R5-collector-timing-*.json`). All 11 output files validate against their schemas with ajv (`node tools/collectors/emulation-support/validate.mjs`).

## Pins and revisions used
- Chromium `159.0.8154.112`. CDP samples use Chrome for Testing latest-per-milestone versions, retrieved from `latest-versions-per-milestone.json` on 2026-12-20. V8 is at `ac27cdef9f6b34eb0df0842974001cc4fcca4dbc`, from the 159 `DEPS` file.
- Firefox `FIREFOX_162_0_1_RELEASE`.
- Spec repositories have no release tags. Commits were resolved with `git ls-remote <repo> HEAD` on 2026-12-20 and hard-coded in `bidi-support/index.mjs`:
  - webdriver-bidi `c05410b7…`
  - permissions `46a8959b…`
  - web-bluetooth `7a062454…`
  - webauthn `1069335f…`
  - sensors `a4614786…`
  - ua-client-hints `a7175eef…`
- chromium-bidi: the copy vendored in Chromium 159 (`third_party/chromium-bidi`, version 17.0.2, revision `d3bda5af…`). Using the vendored copy instead of a GitHub release ties the BiDi matrix to the Chromium pin.
- WebKit: `WebKit-7625.2.8.18.3`, the Safari pin R2 added to `pins.json` (Safari 27.2 branch). An earlier draft used WebKit main `b70ba622…`; it was switched to the pin. On WebKit main, `setPageZoomFactorOfBrowsingContext` and a BiDi emulation module (`setScrollbarTypeOverride`) exist. At the pin, neither does.
- Safari 27.3 as current comes from BCD 8.1.14 `browsers.safari.releases` (engine 626.1.17). This agrees with R2.

## Findings (details in `research/emulation-support.md`)
1. The GPU testing switches were removed in Chromium 65. They are present at 64.0.3282.186 and absent at 65.0.3325.181, 66, 68, 70, 72, 75, 80, 100, 120 and 140 (checked by hand with curl), and at 159 (checked by the collector). The plan text in 01 R5 and the GPU plans needs correcting (see "Plan changes needed").
2. SSLVersionMin (66–97), SSLVersionMax (58–74), PostQuantumKeyAgreementEnabled (116–146) and ChromeRootStoreEnabled are not supported at 159. DisableSpdy is also unsupported (8–53). There is no `Http2Enabled` policy.
3. The Firefox Preferences policy allows `security.*` prefs only from a fixed list (25 prefs).
4. Firefox BiDi is missing several emulation commands that chromium-bidi has (list in the prose). Firefox reports `session.new` and `session.status` as absent from the root modules because WebDriverBiDiConnection handles them. That is a collector limitation, not missing support.
5. On Edge 159, CDP auto-attach reaches all 13 realm types, including worklets, which appear as `worklet` targets.
6. Chromium's native-theme OS reads moved behind `OsSettingsProvider`. The plan's "native theme" read point is now `ui/native_theme/os_settings_provider_{win,mac}`.
7. `content/common/user_agent.cc` no longer exists. `BuildOSCpuInfo`, `GetCpuArchitecture` and `GetCpuBitness` are in `components/embedder_support/user_agent_utils.cc`.
8. Recent Chromium keeps `chrome_switches` header-only (`inline constexpr`). `chrome/common/chrome_switches.cc` returns 404 at 159.

## Assumptions
- Policy scope: `per_profile: true` means profile scope and `false` means browser-wide. Machine vs user hive scope is a property of the platform loader (policy-scoping.json), not of the policy YAML.
- `live` for a Gecko pref comes from its StaticPrefList `mirror` value (`once` means startup only). Prefs defined only in `all.js` or `firefox.js` have `live: null`.
- Chromium Preferences-file keys (`partition.default_zoom_level`, `webkit.webprefs.*`, `intl.accept_languages`, `enable_do_not_track`, `spellcheck.dictionaries`, `performance_tuning.*`) are written before launch, so they are recorded as `live: false`.
- `scope: "target"` for CDP Emulation commands means the override must be sent to every auto-attached target, worker targets included. This was confirmed for the preload in the realm-reach probe. It was not confirmed for each emulation command.
- In the Firefox BiDi matrix, "partial" means the method body throws `UnsupportedOperationError` for some arguments (comment lines are excluded). It does not mean the whole command is missing.
- Chromium BiDi event names come from the chromium-bidi protocol enums, not from the places that emit them.
- readBack expressions are standard Web APIs chosen for each field. They are probe designs, not cited claims.

## Plan changes needed (not made; other tracks' or plan files)
- `plans/01-research.md` R5 and `plans/06-graphics.md`: drop the `--gpu-testing-*` switches, because they were removed in M65. GPU identity has to come from the host GPU or from an devicelab-build patch in `gpu_info_collector*`.
- `plans/03-profiles-and-data.md` 1.11: the Chromium mechanisms for `tls.minVersion`, `tls.maxVersion` and `tls.postQuantumKeyAgreement` no longer exist at 159. The Firefox `dom.securecontext.allowlist` mechanism for `trust.treatAsSecure` was not found (only `dom.securecontext.allowlist_onions`). The Firefox default-zoom "content preference" was not verified. Firefox `ui.systemUsesDarkTheme` is a LookAndFeel override pref listed in `nsXPLookAndFeel.cpp`, which exists. Safari automation does not provide BiDi emulation at the pinned tag.
- `plans/03` 1.9: Firefox touch emulation has no BiDi command. The available routes are the `dom.maxtouchpoints.testing.value` and `dom.w3c_touch_events.enabled` prefs.
- `research/pins.json`: no change requested. R2's Safari pin is used.

## Blocked or deferred (living-track list)
- **Realm reach.** Still needed:
  - Chrome 159 and Brave 1.101, with the same runner on a host where they are installed. Only Edge 159 is installed on this host.
  - Firefox 162, which needs a BiDi runner (a WebSocket client that calls `session.new`, then `script.addPreloadScript`, then `browsingContext.navigate`) against the same pages.
  - Safari on macOS.
  - Headful runs and Linux runs.
- **Scope tests.** Apply each policy and pref at its scope and read it back from a second session (all `policy-scoping.json` records are needs-probe).
- **Switch readers.** Finding the code paths that call `HasSwitch` needs a full-tree code search, which was not done.
- **Version ranges at earlier tags.** Switch, pref and BiDi version ranges have not been collected for other tags. The collectors accept a tag argument (Chromium collectors), but ESR 153 and beta 161 / 163b6 were not run.
- **Policy detail.** Only 68 of 1424 Chromium policies have full YAML. The index lists all of them with their groups.
- **WebKit pin gap.** `WebKit-7626.1.17` (Safari 27.3) was not published on 2026-12-20. WebKit records use the 27.2-branch tag.
- **Unidentified settings:**
  - Brave Shields pref names (brave-core not fetched).
  - The Chrome 159 GPC setting.
  - Chromium cipher-suite and post-quantum controls (feature flags).
  - A Firefox energy-saver setting.
- **Media-feature emulation.** Whether `Emulation.setEmulatedMedia` accepts `pointer`, `hover`, `prefers-reduced-transparency` and `inverted-colors` needs a probe.

## Housekeeping
- Schema names written: `emulation-support`, `cdp-protocol`, `cdp-protocol-versions`, `chromium-switch`, `chromium-policy`, `gecko-policy`, `bidi-support`, `chromium-source-of-truth`, `resource-control`, `policy-scoping`, `realm-reach`. They are written in the shared `research/schemas/` directory. No other file referenced these names when they were written. R2's `edge-policy`, `gecko-pref` and `webkit-pref` schemas were not touched.
- `fetchCached` does not retry on connection resets (ECONNRESET). `os-controls` wraps it in its own retry loop. Suggestion for `tools/collectors/lib/`: retry on `fetch failed` as well.
- The realm-reach probe launched Edge with a temporary profile and `--headless=new`, and deleted the profile afterwards. It made no changes to the host.
