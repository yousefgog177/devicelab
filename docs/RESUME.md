# Project status

Updated 2026-12-26.

**Checks on `main`:**
- `pnpm turbo run build test typecheck`: 50/50 tasks pass (17 packages).
- `pnpm exec biome check .`: clean.
- `node tools/collectors/gpu-dataset/validate.mjs`: every record and capture ok.

## State

| Area | State |
|---|---|
| GPU dataset (`research/gpu-dataset/`) | **RTX 5070 Ti:** measured-reference record, 293 measured + 21 public fields, from 3 identical Edge runs with locked clocks. **RTX 5080 / 5070 / 5060 Ti:** inferred from the reference and labelled as such. **Capture kit:** enforcement probes, canvas2d-text and DOM scenes. **Tools:** checker, compare, list evaluator, part generator |
| Compare | **Edge reference captures vs the reference record: PASS** with nothing missing (A 145/145, C 5/5, E 5/5, B 23/23, render 16/16). A scenes-only capture also passes, with 78/78 DOM render keys |
| Patched Chromium 159 | GPU patches 0001–0009 (`research/gpu-dataset/chromium-patches/`). **With an RTX 5080 profile on an RTX 5070 Ti host:** identity and caps 144/144, decisions 4/4, video 3/3, numerics 23/23, **PASS**. **Enforcement probes: 75/75**, so the browser refuses values above the profile, not only reports them. The browser reads `--envbuild-profile` / `--envbuild-gpu-profile` (set in `packages/graphics/src/mechanisms.ts`) |
| Packages (`packages/`) | schema, surface, profiles, rules, graphics, full, lite, instrumentation, perf, netlab, validate, data-pipeline, submissions, cli, devicelab |
| ADRs (`docs/adr/`) | 0001, 0002, 0003, 0005, 0006, 0008, 0010, 0015 accepted; 0004, 0007, 0009, 0011–0014, 0016, 0018, 0019 proposed |
| CI | `.github/workflows/ci.yml` |

## What works today

- **Profiles:** composed from parts (browser, OS, CPU, GPU, display, fonts, theme), with matrices, provenance on every value, and a rules engine. Cold resolve is about 35% faster after this round's tuning.
- **Full mode (Chromium):**
  - Sessions run on `@devicelab/instrumentation`.
  - Profile commands are applied to pages, out-of-process iframes and workers before they start.
  - The probe runs in an isolated world.
  - The applied report includes per-target init results.
  - The perf plan is part of `launch()`.
- **perf:**
  - Resource plans for cores, memory, CPU throttle and GPU clocks.
  - Frequency-cap planning on Windows and Linux.
  - Predicted performance for inferred GPUs, labelled `predicted`.
  - Bootstrap 95% intervals.
- **netlab:** 10 TLS and HTTP scenarios with a temporary test CA; all 28 expectations pass with Node's client.
- **cli:** `gpu info`, `compare`, `perf plan`, `netlab list` and `netlab run`.
- **Data pipeline and submissions:**
  - Review queue.
  - Submit page with consent and contributor key.
  - Signed submissions.

## In progress (2026-12-26)

Every finished item leaves the repo green, so the work can stop at any moment and resume from this table. **Paused by the owner (2026-12-26).** Nothing is running. To resume, continue with the queued items below (and the J list); the large downloads (Rust toolchain for lite L2, Firefox for WebDriver BiDi) still wait for the owner's OK.

| Item | Work | State |
|---|---|---|
| B | `launch()` end to end on real Edge and on the patched Chromium (RTX 5080 profile), with opt-in real-browser tests | **done**: on Edge, every `exact` entry is verified by read-back; the patched build reports the RTX 5080 (0x2C02), marked `exact`. Run: `DEVICELAB_E2E=1 pnpm --filter devicelab exec vitest run test/e2e-real-browsers.test.ts` |
| C | Lite engine phase L1: `@devicelab/lite` on jsdom, with profile-driven navigator, screen, `matchMedia`, time zone and WebGL values, an applied report and a basic `Page` API | **done**: probed values match the resolved profile, full mode's read-back probe and a real Edge 159 capture. Warm session start 3–5 ms. Gaps: Date offsets, no virtual clock, WPT agreement not measured, not wired into `launch()` |
| E | More validated profiles toward M1's 20 Windows + 4 Linux | **done**: 24 new Windows device profiles (4 on the measured RTX 5070 Ti, the rest on inferred GPUs or Intel laptops without a GPU part) and 3 Ubuntu Chrome profiles, all passing the rules with no errors (`packages/profiles/test/composed-all.test.ts`). The 4th Linux profile needs a Firefox browser part. Missing parts are tagged (`gpu-missing`, `cpu-missing`) |
| D | Windows Job Object limits applied to the launched browser (cores, memory, CPU rate) | **done**: opt-in `launch(…, { perf: { apply: true } })`; affinity, job memory and CPU rate cap read back `exact` on real Edge, no admin rights needed |
| G | The network lab scenarios run against real Edge | **done**: 20/20 browser expectations pass (`devicelab netlab run --browser <path>`). Not verifiable without system changes: date and name errors with a trusted CA, and mutual TLS with a client certificate (needs Windows store and policy) |
| F | Device and settings emulation in full mode (location, sensors, media devices, permissions, colour scheme) | **done**: geolocation, permissions, sensors and settings read back `exact` on real Edge; fake media devices opt-in and `simulated` |
| H1 | Lite L1 gaps: feature gating from compatibility data, Date offsets in the profile's time zone, virtual clock, stylesheet `@media`, client-hint headers | **done**: built-ins, interface members and `CSS.supports()` gated per browser version from the compatibility data; Date follows the profile's zone with DST (`timezone` now `exact`); `session.clock`; `@media` in style sheets; `Sec-CH-UA` headers. Still missing: WPT runs, gaps in Node's V8 versus Chrome 159, iframes and workers |
| H2 | Brave in full mode | **done**: `launch()` on real Brave 1.101 headless and headed; Brave's randomised values (core count, languages, screen size on sites, canvas) are `approximate` / `browser-modified`, never `exact`; Brave browser part, 2 profiles, 5 new rules |
| H3 | `launch({ engine: 'lite' })` and a shared package for helpers both engines use | **done**: `launch(profile, { engine: 'lite' })` returns the same environment members and report format as full mode; shared helpers moved to `@devicelab/surface`, so lite no longer depends on full. Lite runs only through the launch option for now (the CLI shows full plans only) |
| H4 | First parity (lite vs full) and accuracy (full vs real hardware) reports | **done**: `reports/parity` and `reports/accuracy` with `devicelab report parity|accuracy`. Partial scores only; most areas aren't measured yet, and the summaries say so |
| H5 | CPU calibration runner | **done**: 14-workload suite (dom, js, graphics) in Edge with bootstrap intervals; `devicelab perf calibrate` and `perf plan --calibration`; this host's combined score is steady within about ±4%. The repo's CPU parts have no benchmark scores, so their throttle stays `unsupported` / `no-evidence` |
| H6 | Capability matrix generator | **done**: `reports/capability-matrix/` with `devicelab report matrix`; planned, real-Edge and lite columns. It shows the real-session gap fixed by H15 |
| H7 | validate adopts schema `Basis`/`Fidelity`; per-efficiency-class CPU frequency caps | **done**: validate's types derive from the schema; hybrid hosts get `PROCFREQMAX1` / `PROCTHROTTLEMAX1` too |
| H8 | Firefox browser part from the research data, plus the 4th Linux profile (Ubuntu + Firefox) | **done**: Firefox part (no client hints, unknowns listed), `ubuntu-24-04-firefox-1080p` (M1 Linux: 4 of 4), a Windows Firefox profile without a theme part, 3 new browser-coherence rules, a Firefox planner fix |
| H9 | Harvest probe through `launch()`: the capture kit's probe page run in a full-mode session, compared against the profile | **done**: `env.capture()` and `devicelab launch --capture`; the comparison is attached to the report as evidence. Patched build: `gpu.webgl`, `webgl2` and `webgpu` become `exact` |
| H10 | Evidence store (ADR 10): evidence records kept with reports, plus `stale-evidence` | **done**: `@devicelab/evidence` (content-addressed file store, current/stale rule, status upgrade and downgrade). Not yet wired into `launch()` |
| H11 | Lite engine L2 spike, day 0: Rust toolchain and the vendored crates (downloads, pausable), then the ADR 4 spike steps | waiting for the owner's OK on the download (a few hundred MB) |
| H12 | Firefox over WebDriver BiDi in full mode (needs a Firefox download, about 100 MB) | waiting for the owner's OK on the download |
| H13 | Wire the evidence store into `launch()` (store session evidence, reuse current evidence, mark stale) | **done**: opt-in `evidence: { store, reuse }` (also `DEVICELAB_EVIDENCE_STORE`, `--evidence-store`); sessions store their read-back and capture evidence, later sessions reuse current records and mark stale ones; `devicelab evidence show|list` |
| H14 | CI on Linux and packaging checks (release engineering groundwork, J10) | **done**: CI on Ubuntu and Windows (OpenSSL 3.4+ step for the netlab certificates, LF via `.gitattributes`), `pnpm run pack:check` (16/16), package metadata and READMEs. The devicelab tests that assumed Windows paths are fixed |
| H16 | Harvest probe for OS appearance and fonts on this host (Windows 11 build 26300 theme part, measured) | **done**: harvest page and runner (`research/os/harvest/`), measured theme part `windows-11-26300-chromium` (system colours light/dark, controls, scrollbar, focus, fonts per script); found that Edge's `AccentColor` is not the OS accent, and the pipeline now records it that way |
| H17 | Lite engine selectable from the CLI, environment and config file (`devicelab launch --engine lite`) | **done**: every config layer can pick lite; `devicelab launch --engine lite` prints lite's plan and report; full-only flags are refused with a clear message; `auto` stays full until the parity bar is met |
| H18 | Media capabilities in real sessions (video decode and encode answers from the GPU part, currently `delegate-missing`) | **done**: `decodingInfo`, `encodingInfo` and `Video{De,En}coder.isConfigSupported` answer from the GPU part for the measured configurations, lowering only; all four page-visible media fields `reported` on real Edge, and the session capture matches the part on every media field |
| H20 | Network profiles in full mode: TLS limits, HTTP/2 and QUIC, DNS, proxy and shaping from the profile, verified with the network lab | **done**: TLS bounds, HTTP/2 off, `--disable-quic`, DNS map, proxy, treat-as-secure and shaping presets applied; `env.verifyNetwork()` checks them against netlab servers (all `exact` on real Edge except shaping, `approximate` by design). DoH, ECH and TLS 1.0/1.1 need policies or are refused by Chromium |
| H19 | Web-platform-tests runner on a small sparse subset (dom, webidl), agreement in both engines; download capped at a few tens of MB | **done**: `@devicelab/wpt` and `devicelab report wpt` (6.5 MiB download); lite and real Edge agree on 85.7% of 15,855 subtests (93.0% without one file); lite gaps: cross-document `compareDocumentPosition`, processing-instruction attributes, `moveBefore`, `fetch`, `window.open`, workers |
| H21 | Lite fixes from the WPT findings: cross-document `compareDocumentPosition`, processing-instruction attributes, `moveBefore`, `fetch` for test resources, `window.open`; rerun the WPT report | **done**: agreement 94.7% (98.3% on the original 467 tests); cross-document `compareDocumentPosition`, processing-instruction attributes (Chromium 150+), `moveBefore` (Chromium 133+) and a scoped `fetch` added before version gating; `window.open` and CSS animations still missing |
| H22 | Patched build: plan the video-answers script on the native tier; `trees_in_viz` feature status from the profile if a supported switch allows | **done**: the patched-build capture now passes (153 match, 0 mismatch); `TreesInViz` is set with a standard feature switch, so no rebuild is needed for it |
| H41 | Static HTML dashboard from the reports (`reports/dashboard/`), history of headline numbers, `devicelab report dashboard` | **done**: overview plus a page per profile (parity, parity bar, accuracy, WPT, capability matrix), every number linked to its JSON; `reports/history.json` keeps one line per regeneration |
| H40 | Lite fixes for the weakest WPT areas: `domparsing` and `encoding` | **done**: encoding/ 66.8% → 99.7%, encoding/streams 6.6% → 86.9%, overall 85.5% → 88.1%; domparsing/ stays at 17.6% (Sanitizer API, Trusted Types and streaming HTML methods aren't in lite) |
| H39 | Release groundwork: version script, generated CHANGELOG, `release:check`, release workflow that stops before publishing | **done**: lockstep code versions and date versions for data packages (`release:version`), `CHANGELOG.md` (`release:changelog`), `release:check` with 12 gates, `release.yml` stopping before publish; the local checkout path removed from 6 tracked files |
| H38 | `devicelab doctor`: read-only host self-check (browsers vs pins, patched build, GPU, resource-limit capability, OpenSSL, caches), feeding `perf plan` | **done**: 20 checks with fixes (this PC: 14 ok, 6 warn, 0 fail); `perf plan --doctor <file>` replaces the "not checked" reasons; `--cap-mhz` added |
| H37 | Draft ADRs 11–14, 16, 18, 19 from plans/02 and the current code (17, 20, 21 stay out of scope) | **done**: seven proposed ADRs (lite CDP endpoint, harvest pipeline, render farm, grid, snapshots and replay, TLS libraries, HTTP stacks); index now 8 accepted, 10 proposed |
| H36 | Harvest Intl and encoding data from real Edge 159; unblock the rules that need it; lite answers `Intl.supportedValuesOf` from it | **done**: `research/intl/edge-159/` (418 time zones, 470 formatting locales, 228 encoding labels, …); rules `locale.supported-by-icu`, `locale.zone-in-tzdata`, `settings.encoding-label` (75 rules); lite answers supported values and locales from it (formatting still uses Node's ICU) |
| H35 | Parity bar evaluated where inputs exist (WPT agreement, probe and report parity); wider WPT subset (download capped at about 20 MB) | **done**: all 10 parity-bar conditions evaluated or naming their missing input (none met yet); WPT subset widened by about 1 MB to dom/, domparsing/, encoding/, html/dom/, html/syntax/, webidl/: 85.5% agreement over 149,055 subtests; weakest: domparsing 17%, encoding 66%, html/dom 80%, dom/events 66% |
| H34 | Lite: geolocation, permissions, sensors, battery, gamepads, network information, keyboard layout map and settings from the profile | **done**: all supplied in every window and frame, gated per version, with `env.update()` events; offline makes lite's requests fail; shared data moved to `@devicelab/surface`; lite matrix: exact 305 → 342, unsupported 1,389 → 1,287 |
| H33 | Error-codes page (`docs/errors.md`, links fixed), `clock` option comment, installed-browser fallback for patch-level version differences | **done**: `docs/errors.md` generated (`pnpm docs:errors`), error links point to it; `clock` documented per engine; `launch()` falls back to an installed build on the same release line (Brave 1.101.68 for the pinned .67), marked `version-mismatch` |
| H32 | Linux resource limits: start the browser in a systemd user scope (cgroup v2), read back, honest fallback | **done (untested on real Linux)**: `systemd-run --user --scope` (or a writable child cgroup), read back from `/proc` and the cgroup files, processes outside the scope named; precise fallback reasons. The real-scope test skips where user systemd is missing (likely on hosted CI) |
| H31 | Resolve browser channel aliases (`stable`, …) to pinned versions in the resolver; `browser.alias-resolved` rule | **done**: Chrome and Edge profiles resolve to 159.0.8154.112 / 159.0.4402.72 with provenance to `research/pins.json`; unpinned aliases stay with a warning; 72 rules |
| H30 | Simulated device APIs in full mode (plans/12): battery, gamepads and the others plans/12 specifies, with read-back and `env.update()` | **done**: battery (`navigator.getBattery()`, events on `env.update()`) and gamepads (`getGamepads()`, connect event, vibration) from the profile, gated per version, `reported` with read-back; USB, serial and HID need OS drivers (`delegate-missing`), XR has no mechanism on stock builds |
| H29 | More consistency rules toward plans/03's M1 set (about 80), with a coverage map in `packages/rules/RULES.md` | **done**: 71 rules (from 42); of the plan's 93 named rules, 53 implemented, 29 blocked on missing data (listed in RULES.md), the rest handled by the resolver or schema or out of scope |
| H28 | Runtime changes: `env.update(patch)` for both engines, validated against the runtime rules and read back | **done**: `env.update()` on full environments, contexts and lite; refuses fields that need a relaunch; full re-plans and sends only changed commands to every target, lite updates every window with browser events; `runtimeUpdates` history in the report; offline now really blocks requests (`Network.enable` first) |
| H27 | plans/03 CLI commands: `profile lint` (`--fix`, `--all`), `rules list|explain`, `profile new|diff|export`, `part new` | **done**: all seven commands, logic in `@devicelab/profiles` and `@devicelab/rules`; `profile lint --all` gives 0 errors on the 39 profiles |
| H26 | Browser contexts in full mode (plans/13 §5): several isolated sessions with their own profiles in one browser | **done**: `env.newContext()` with per-context profiles; per-process differences marked `approximate` (or refused with `browserWide: 'refuse'`); `isolation: 'browser'` for one browser per context; two contexts in one real Edge read back their own values with isolated cookies and storage |
| H25 | Keyboard layouts in full mode: `getLayoutMap()` and typed key events follow the profile's layout | **done**: `getLayoutMap()` answers from the profile's layout (Chromium's rules), `page.keyboard.type()` / `press()` send the layout's key, code and keyCode (Shift, AltGr, dead keys); Linux tables only, so Windows layouts are `approximate` / `mechanism-limited` until harvested |
| H24 | Lite: iframe windows get the full install, `window.open` and `opener`, worker status; rerun WPT | **done**: every frame window gets the install (shared clock, scoped fetch, client hints) and the read-back also checks a same-origin iframe; `window.open`/`opener`/`close` with a stable handle across lite navigations; workers still reported missing; WPT 94.7% with nothing left unrun |
| H23 | Start the browser inside the Windows job object from the beginning (the perf e2e test is flaky because a child can start before assignment) | **done**: the helper creates the browser suspended inside the job (job-list attribute), keeps the pipe transport and watches the tree; Edge's `identity_helper.exe` is started outside any job by Windows, and the report then marks the limits `approximate`, naming it |
| H15 | Real sessions: load the GPU values component so WebGL and WebGPU fields stop being `delegate-missing` on stock browsers, with honest statuses; plan `--force-high-performance-gpu` only when needed | **done**: on real Edge the page reads the profile's WebGL, WebGL 2 and WebGPU values, clamped to the host (`host-limited` where lower); in the capability matrix, `delegate-missing` in sessions fell from 1,572 to 144; the power switch is planned only on multi-GPU hosts |

After H12 the work continues toward v1.0, in this order :

| Item | Work |
|---|---|
| J1 | Lite L2 after the spike: CSS cascade on Stylo through the native core, computed values against Chrome's `getComputedStyle` |
| J2 | Lite L2 layout: block, flex and grid on Taffy, then inline and text with the profile's fonts; geometry checked against full mode |
| J3 | Network lab v2: HTTP/3 and QUIC, ECH, fault injection, socket shaping | **done (faults, shaping, packs)**: 12 new scenarios, 7 packs (`devicelab netlab run --pack faults`), 44/44 browser expectations in real Edge. **Blocked:** HTTP/3 and QUIC (this Node build has no QUIC), ECH (needs BoringSSL and a DoH server); see `packages/netlab/README.md` |
| J4 | Spec test runners: web-platform-tests subsets (dom, html/syntax, webidl, css) in both engines, with agreement scores |
| J5 | More GPU parts from public data: Intel integrated GPUs for the laptop profiles, AMD; Vulkan and GL backend data for Linux profiles | **done (Windows D3D11)**: inferred records and parts for Intel Iris Xe, Intel Arc (Meteor Lake) and AMD RX 7600 from PCI IDs, ANGLE and Dawn data; low-confidence caps labelled as such; the 4 Intel laptop profiles now have a GPU. Linux backends still open |
| J6 | Community submission service: server code, hosted kit page, review flow (hosting, key and consent text are owner items) | **done (local)**: runs end to end on 127.0.0.1 (`node packages/submissions/dist/cli.js serve --dir .local-data`); privacy checks on values, key revocation, reviewer commands, export with a 3-submission minimum, daily retention. Owner items: hosting, the real signing key, legal review of `consent/v1.md` |
| J7 | Lite L3: painting with Skia, screenshots, Canvas 2D; then WebGL and WebGPU on SwiftShader with the profile's limits |
| J8 | WebKit (Playwright's build) in full mode |
| J9 | Dashboard and docs: capability matrix pages, parity and accuracy per profile, getting-started guide. **Docs done:** `docs/README.md` index, `getting-started.md`, `profiles.md` (with a worked example), `reports.md`, generated `cli.md` (`pnpm docs:cli`). Dashboard pages beyond `reports/` still open |
| J10 | Release engineering for v1.0: packaging, versioning, CI on Linux, prebuilt native binaries |

The README progress figures get updated after these land.

## Next

1. Owner questions 12–17 in `docs/OWNER-QUESTIONS.md`. Blank answers mean the defaults.
2. Lite engine phase L2 (CSS cascade and layout): the ADR 4 spike, which needs the Rust toolchain.
3. Community submission service: hosting, signing key, consent text.

## Follow-ups

- **Lite gaps from the wider WPT run:** `domparsing` (17%), `encoding` (66%, streams 7%), `html/dom` (80%), `dom/events` (66%); the html5lib tree-construction variants are excluded (about 35 s each in lite) and `adoption-agency-remove-steps.html` loops jsdom forever.

- **Timing collector:** `tools/collectors/timing-records/index.mjs` regenerates `research/timing/` with review states reset to `draft`; the committed files carry later review updates, so don't rerun it without carrying those over.

- **From the docs review:** 71 rules against about 80 planned for M1 (29 blocked on data, see `packages/rules/RULES.md`); no `env.update()` for runtime changes; nothing produces `close` yet; the `clock` option comment in `devicelab` says only `real` exists (lite accepts `virtual`);.

- **Contrast themes:** measuring them needs the OS switched to each contrast theme (a manual step on the reference machine).

- **Patched Chromium, next rebuild:** CDP SystemInfo `deviceString` is still the host card's name, and the build itself still answers HEVC hardware encode as supported (pages get the part's answer through the video script, but `canPlayType`, `MediaSource.isTypeSupported` and the encoders are the build's). Fix them in the patches when a rebuild happens anyway.

- **Windows:** map DXGI driver versions to the Vulkan driver version.
- **Profile resolve speed:** final validation re-checks the 180 KB GPU section, and `@devicelab/schema` takes about 170 ms to load.
- **full:** pass a per-version list of available CDP commands to `planInit` once one is generated.
- Image fixture scenes and the evidence store (ADR 10).

## Useful commands

```bash
corepack enable && pnpm install
pnpm turbo run build test typecheck          # whole repo
pnpm exec biome check .                      # lint and format
node packages/cli/dist/bin.js gpu info example-win11-edge-rtx5070ti-1440p
node packages/cli/dist/bin.js compare research/gpu-dataset/reference/captures --profile example-win11-edge-rtx5070ti-1440p
node packages/cli/dist/bin.js perf plan example-win11-edge-rtx5070ti-1440p-full
node packages/cli/dist/bin.js netlab list
```

Building the patched Chromium is covered in `research/gpu-dataset/chromium-patches/README.md`.
