# Parity reports: lite mode against full mode

Generated 2026-12-26 by `devicelab report parity`. Score definitions: docs/adr/0006-parity-score-and-parity-bar.md and plans/08 "The parity score", implemented in `packages/validate` (`engineParityReport`, weights `plans/08@draft`).

## What is measured

Each profile is launched twice in full mode and once with `engine: 'lite'`, and the applied reports are compared:

- **Profile values** (weight 0.15): one check per report field that carries a profile value and that at least one engine read back in the page. It passes when both engines observed the same value (exact). Only the window realm is probed, so this is not the multi-realm probe of ADR 6 condition 1. Fields read back by one engine only count as defined but not run (they lower coverage).
- **Developer experience, report parity only** (weight 0.10): one check per report subject in either report. It passes when both engines report the subject with the same `requested` value (ADR 6 §2 "Report parity"; `status`, `mechanism` and `evidence` differ by design and are not compared). For five subjects whose `requested` describes the engine plan (automation protocol, generated User-Agent, WebGPU, GPU decisions, video) only presence is compared. Contract tests, the accessibility tree and DevTools are not covered.
- **WPT agreement** (the web-platform-tests report under `reports/wpt/`, ADR 6 §2): for the profile and full-mode browser that report ran on, one check per compared subtest, in the area of its directory. `dom/`, `domparsing/`, `html/syntax/`, `html/dom/`, `webidl/` and `encoding/` are platform surface (weight 0.15); it passes when both engines gave the subtest the same normalised status. The platform-surface probe is not measured, so the area holds WPT only and its coverage is unknown. Other profiles have no WPT input.
- **Full-mode stability** (ADR 6 §1): a check whose full-mode value differs between the two full-mode runs is excluded and listed.

Not measured (score null, not 0 or 100): CSS and layout, rendering, events and timing, networking and storage, media and devices, and platform surface where no WPT report exists. P(p) therefore stays null for every profile; the partial score is 100·Σ v_a·Q_a / Σ v_a over the measured areas (ADR 6 weights) and is an indicator only, never the published score.

## The parity bar

The ten conditions of ADR 6 §3 (1–7 from the plans, 8–10 added by the ADR), each with one of four statuses: **met** or **unmet** on an input that satisfies the ADR 6 definition; **not measurable** when the input exists but falls short of the definition (a suite below its minimum size, realms or retries missing, exclusions that cannot be bounded, fewer than 3 runs), with the measured values shown and never counted as met; **not measured** when there is no input, with the input it needs. A 100% condition with a failing check in its denominator is unmet, since measuring more cannot raise it to 100%. No profile meets the bar.

- **1, probe values**: from the profile-values checks. Unmet where a window-realm value differs; otherwise not measurable: the applied reports carry fewer than 300 keys, in 1 of the 4 realms, and some keys only one engine read back.
- **2, WPT**: from the WPT report, for its profile only. Not measurable: one run with no retries and no full-mode stability baseline (so flake exclusions cannot be bounded against the 2% cap), the scope lacks the CSS and canvas directories of the v1.0 list, and any tests left out of the run (listed under "Web-platform-tests input") make it incomplete. The overall and per-directory agreement against the plans/05 floors are shown.
- **8, coverage**: unmet while any area has no checks (coverage 0); platform surface has unknown coverage where WPT is its only component.
- **10, stability**: "1 of 3 runs": a single run, which cannot show the 3-nightly-run rule.
- **3–7 and 9**: not measured (reference suite, screenshot comparators, event-order suite, network lab, issue tracker, two-engine contract suite).

## Reading the results

- "reported by lite mode only" / "reported by full mode only": the subject is in one report only. The two engines do not yet report the same subject set (lite reports its own capability areas such as `area.*` and `surface.*`; full mode reports GPU sub-fields, browser identity and OS build entries), and ADR 6 report parity counts each such subject as a failing check.
- Profile-values coverage is low on GPU profiles because lite mode reads back the WebGL parameters and full mode does not: those keys are defined but not run.
- A failing probe value means the two pages observed different values. On the fake browser, values it does not compute from the overrides (for example the language list) fail for that reason, not because of either engine.

## Web-platform-tests input

From `reports/wpt/wpt-report.json` (generated 2026-12-26; WPT `c154e12b61df783fb65da501f1b414c4a35db3bb`): profile `example-win11-edge-rtx5070ti-1440p`; lite: lite L1 (jsdom 31.3.0, node v24.16.0) presenting edge 159.0.4402.72; full: edge (Edg/159.0.4402.78) presenting edge 159.0.4402.72. 1 run per engine, 0 retries, no full-mode stability baseline. 1158 of 1436 test files compared (278 skipped by the runner in both engines, 0 not run in lite, 0 not run in full). Left out of the run: tests whose id contains `parsing/html5lib_`, `parsing/adoption-agency-remove-steps.html` (the 173 html5lib tree-construction variants take about 35 s each in lite, which does not fit this run, and plans/05 measures the html5lib-tests suite on its own; adoption-agency-remove-steps.html never returns in lite (a synchronous loop in jsdom that no timeout can stop) and would end the run).

Used for: `edge/example-win11-edge-rtx5070ti-1440p` (the runs whose full-mode browser and profile match the WPT run). Overall agreement 85.5% (127453 of 149055 subtests).

| Included directory | Area | Floor (ADR 6 condition 2) | Subtests | Agreement | At the floor |
|---|---|---|---|---|---|
| `dom/` | platform-surface | 99% (ADR 6 platform-surface row; plans/05 DOM ≥ 99%) | 64855 | 97.9% | no |
| `domparsing/` | platform-surface | 99% (plans/05 DOM paragraph (dom/, shadow-dom/, custom-elements/, domparsing/ ≥ 99%)) | 3408 | 17.3% | no |
| `encoding/` | platform-surface | 97% (nearest ADR 6 row (platform surface: the Encoding API interfaces); no plans/05 number, so 97%) | 11568 | 66.1% | no |
| `html/dom/` | platform-surface | 97% (nearest ADR 6 row (platform surface: interfaces and members); no plans/05 number, so 97%) | 65452 | 79.6% | no |
| `html/syntax/` | platform-surface | 99% (ADR 6 platform-surface row; plans/05 parser ≥ 99%) | 3267 | 98.0% | no |
| `webidl/` | platform-surface | 97% (ADR 6 platform-surface row; no plans/05 number, so 97%) | 505 | 85.9% | no |

## edge

Full mode on edge 159.0.4402.78 (stock build), headless, a fresh temporary user-data-dir per launch, removed afterwards; lite mode in-process. 14 profiles compared. Generated 2026-12-26.

| Profile | Platform surface (WPT) | Profile values | Report parity | Partial P (measured areas) | P(p) | Checks (failed) | Excluded | Parity bar |
|---|---|---|---|---|---|---|---|---|
| example-win11-edge-rtx5070ti-1440p-full | not measured | 100.0% (114/114, coverage 84.4%) | 69.6% (144/207) | 87.83 (2 of 8) | null (incomplete) | 321 (63) | 21 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| example-win11-edge-rtx5070ti-1440p | 85.5% (127453/149055) | 100.0% (114/114, coverage 83.2%) | 70.9% (146/206) | 87.28 (3 of 8) | null (incomplete) | 320 (60) | 23 | 0/10 met; 1 unmet, 3 not measurable, 6 not measured |
| win11-26100-edge-core-i7-1165g7-1080p | not measured | 96.2% (101/105, coverage 87.5%) | 66.3% (132/199) | 84.25 (2 of 8) | null (incomplete) | 304 (71) | 15 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-edge-rtx5060ti-1080p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26100-edge-rtx5060ti-1440p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26100-edge-rtx5070-1440p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26100-edge-rtx5080-1080p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26100-edge-rtx5080-4k | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26200-edge-core-ultra7-155h-1440p | not measured | 96.2% (101/105, coverage 87.5%) | 66.3% (132/199) | 84.25 (2 of 8) | null (incomplete) | 304 (71) | 15 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-edge-rtx5060ti-1080p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26200-edge-rtx5070-1080p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26200-edge-rtx5070-1440p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26200-edge-rtx5070ti-1440p | not measured | 100.0% (111/111, coverage 84.7%) | 68.8% (137/199) | 87.54 (2 of 8) | null (incomplete) | 310 (62) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |
| win11-26200-edge-rtx5080-1440p | not measured | 100.0% (111/111, coverage 84.7%) | 67.2% (137/204) | 86.86 (2 of 8) | null (incomplete) | 315 (67) | 20 | 0/10 met; 1 unmet, 2 not measurable, 7 not measured |

Checks (failed) and Excluded count the profile-value and report checks; WPT rows are in the platform-surface column.

Parity bar over the profiles of this run (ADR 6 §3):

| # | Condition | Status (profiles) | Values | Note |
|---|---|---|---|---|
| 1 | 100% of probe values match (every probe key x realm, at least 300 keys) | unmet (2), not measurable (12) | 100.0%; 96.2% | not measurable: 135 keys, fewer than 300; realms not probed: same-origin-iframe, cross-origin-iframe, worker; 21 defined pairs not compared (and 3 other notes) |
| 2 | ≥ 99% WPT agreement with full mode, every included directory at or above its floor | not measurable (1), not measured (13) | -; 85.5% | not measured: the WPT report (reports/wpt/wpt-report.json) ran profile example-win11-edge-rtx5070ti-1440p only / not measurable: scope lacks 7 of the 8 v1.0 directories; tests left out of the scope (ids containing parsing/html5lib_, parsing/adoption-agency-remove-steps.html); 0 retries (needs 2); flake exclusions cannot be bounded without a full-mode stability baseline; on this run overall 85.5%, dom 97.9%, domparsing 17.3%, encoding 66.1%, html/dom 79.6%, html/syntax 98.0%, webidl 85.9% are below the threshold |
| 3 | geometry within 1 CSS px on ≥ 99.5% of reference elements, no page below 95% | not measured (14) | - | not measured: no reference suite (needs at least 300 applicable pages with capture.elements geometry) |
| 4 | viewport and full-page screenshots within threshold on ≥ 98% of reference pages | not measured (14) | - | not measured: no reference suite or screenshot comparators (pixelmatch, SSIM, FLIP) |
| 5 | identical event-order logs on 100% of the interaction suite | not measured (14) | - | not measured: no event-order suite (120 interaction scripts) or interaction step files |
| 6 | identical outcomes on every network lab scenario | not measured (14) | - | not measured: no network lab scenarios run on both engines on the profile family's transport |
| 7 | no open high-severity parity bug | not measured (14) | - | not measured: no issue tracker with parity severity labels |
| 8 | every parity area has coverage C_a ≥ 0.9 | unmet (14) | 1 of 8 areas | coverage below 0.9 (0 for an area with no checks): platform-surface, profile-values, css-layout, rendering, events-timing, networking-storage, media-devices / coverage below 0.9 (0 for an area with no checks): profile-values, css-layout, rendering, events-timing, networking-storage, media-devices |
| 9 | 100% of contract tests pass on both engines | not measured (14) | - | not measured: no shared contract suite runs on both engines (full-mode tests exist per package) |
| 10 | conditions 1–9 hold in each of the last 3 nightly runs before a release | not measurable (14) | 1 of 3 runs | not measurable: 1 of 3 runs; conditions 1–9 are not all met in this run |

Failing checks, by field (count of profiles):

- `developer-experience area.canvas2d` (14): reported by lite mode only
- `developer-experience area.css` (14): reported by lite mode only
- `developer-experience area.fetch` (14): reported by lite mode only
- `developer-experience area.frames` (14): reported by lite mode only
- `developer-experience area.layout` (14): reported by lite mode only
- `developer-experience area.paint` (14): reported by lite mode only
- `developer-experience area.realm` (14): reported by lite mode only
- `developer-experience area.surface` (14): reported by lite mode only
- `developer-experience area.webgl.rendering` (14): reported by lite mode only
- `developer-experience area.windows` (14): reported by lite mode only
- `developer-experience area.workers` (14): reported by lite mode only
- `developer-experience automation.agentSignature` (14): reported by lite mode only
- `developer-experience browser.name` (14): reported by full mode only
- `developer-experience browser.version` (14): reported by full mode only
- `developer-experience css.media` (14): reported by lite mode only
- `developer-experience display.availableArea` (13): reported by lite mode only
- `developer-experience display.hdr` (1): reported by lite mode only
- `developer-experience display.refreshRate` (1): reported by lite mode only
- `developer-experience display.viewport` (14): reported by lite mode only
- `developer-experience fonts` (13): reported by lite mode only
- `developer-experience fonts.ref` (13): reported by full mode only
- `developer-experience gpu.backend` (14): reported by full mode only
- `developer-experience gpu.decisions` (12): reported by lite mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_2d_canvas` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_gl` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_video_decode` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_video_encode` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_webgl` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_webgl2` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_webgpu` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.direct_rendering_display_compositor` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.gpu_tile_rasterization` (14): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.skia_graphite` (14): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.vulkan` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.webgpu_on_vk_via_gl_interop` (2): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.webnn` (2): reported by full mode only
- `developer-experience gpu.decisions.workarounds` (14): reported by full mode only
- `developer-experience gpu.gpuInfo` (14): reported by full mode only
- `developer-experience gpu.powerPreference` (12): reported by lite mode only
- `developer-experience gpu.ref` (14): reported by full mode only
- `developer-experience gpu.render.pixels` (14): reported by full mode only
- `developer-experience gpu.render.precision` (14): reported by full mode only
- `developer-experience gpu.render.timing` (14): reported by full mode only
- `developer-experience gpu.video` (12): reported by lite mode only
- `developer-experience gpu.video.decodingInfo` (12): reported by full mode only
- `developer-experience gpu.video.encodingInfo` (12): reported by full mode only
- `developer-experience gpu.video.hardwareDecode` (14): reported by full mode only
- `developer-experience gpu.video.systemInfoVideoDecoding` (12): reported by full mode only
- `developer-experience gpu.video.videoDecoderConfig` (12): reported by full mode only
- `developer-experience gpu.video.videoEncoderConfig` (12): reported by full mode only
- `developer-experience gpu.webgl.unmaskedRenderer` (2): requested values differ
- `developer-experience gpu.webgpu` (14): reported by lite mode only
- `developer-experience gpu.webgpu.adapterInfo.architecture` (14): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.description` (14): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.device` (14): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.isFallbackAdapter` (14): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.subgroupMaxSize` (12): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.subgroupMinSize` (12): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.vendor` (14): reported by full mode only
- `developer-experience gpu.webgpu.features` (12): reported by full mode only
- `developer-experience gpu.webgpu.limits` (14): reported by full mode only
- `developer-experience gpu.webgpu.preferredCanvasFormat` (14): reported by full mode only
- `developer-experience gpu.webgpu.wgslLanguageFeatures` (14): reported by full mode only
- `developer-experience input.pen` (14): reported by lite mode only
- `developer-experience network.dns.map` (14): reported by lite mode only
- `developer-experience network.protocols.forceQuicOn` (14): reported by lite mode only
- `developer-experience network.trust.clientCertificates` (14): reported by lite mode only
- `developer-experience network.trust.extraRoots` (14): reported by lite mode only
- `developer-experience network.trust.treatAsSecure` (14): reported by lite mode only
- `developer-experience os.arch` (3): reported by full mode only
- `developer-experience os.build` (14): reported by full mode only
- `developer-experience os.version` (14): reported by full mode only
- `developer-experience performance.cores` (4): reported by full mode only
- `developer-experience performance.gpu.predicted` (2): reported by full mode only
- `developer-experience performance.gpu.predicted.webgl.blendFillGpixs` (9): reported by full mode only
- `developer-experience performance.gpu.predicted.webgl.drawCallUs` (9): reported by full mode only
- `developer-experience performance.gpu.predicted.webgl.shaderCompileMs` (9): reported by full mode only
- `developer-experience performance.gpu.predicted.webgpu.copyBandwidthGBs` (9): reported by full mode only
- `developer-experience performance.gpu.predicted.webgpu.fmaChainGflops` (9): reported by full mode only
- `developer-experience surface.builtins` (14): reported by lite mode only
- `developer-experience surface.css` (14): reported by lite mode only
- `developer-experience surface.interfaces` (14): reported by lite mode only
- `developer-experience surface.secureContext` (14): reported by lite mode only
- `developer-experience theme.ref` (13): reported by full mode only
- `profile-values gpu.webgl.params.MAX_VERTEX_UNIFORM_VECTORS@window` (2): values differ
- `profile-values gpu.webgl2.params.MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS@window` (2): values differ
- `profile-values gpu.webgl2.params.MAX_VERTEX_UNIFORM_COMPONENTS@window` (2): values differ
- `profile-values gpu.webgl2.params.MAX_VERTEX_UNIFORM_VECTORS@window` (2): values differ

## fake-browser

Full mode on the test suite's fake browser process (packages/cli/test/fake-browser.ts), which answers the session's CDP commands and computes the read-back probe from the overrides it received: it shows that both engines plan and read back the same values, not what a real browser does. Every Chromium-family composed profile. The WPT report is not used for this run (its full mode ran on a real browser). Generated 2026-12-26.

| Profile | Platform surface (WPT) | Profile values | Report parity | Partial P (measured areas) | P(p) | Checks (failed) | Excluded | Parity bar |
|---|---|---|---|---|---|---|---|---|
| example-win11-chromium-base | not measured | 83.3% (5/6, coverage 33.3%) | 58.7% (37/63) | 73.49 (2 of 8) | null (incomplete) | 69 (27) | 12 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| example-win11-edge-rtx5070ti-1440p-full | not measured | 88.9% (8/9, coverage 7.4%) | 69.6% (144/207) | 81.16 (2 of 8) | null (incomplete) | 216 (64) | 113 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| example-win11-edge-rtx5070ti-1440p | not measured | 88.9% (8/9, coverage 7.3%) | 70.9% (146/206) | 81.68 (2 of 8) | null (incomplete) | 215 (61) | 115 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| ubuntu-24-04-chrome-1080p | not measured | 77.8% (7/9, coverage 39.1%) | 57.8% (41/71) | 69.77 (2 of 8) | null (incomplete) | 80 (32) | 14 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| ubuntu-24-04-chrome-1440p | not measured | 77.8% (7/9, coverage 39.1%) | 57.8% (41/71) | 69.77 (2 of 8) | null (incomplete) | 80 (32) | 14 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| ubuntu-24-04-chrome-4k | not measured | 77.8% (7/9, coverage 39.1%) | 57.8% (41/71) | 69.77 (2 of 8) | null (incomplete) | 80 (32) | 14 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| ubuntu-24-04-chromium-base | not measured | 71.4% (5/7, coverage 38.9%) | 56.9% (37/65) | 65.63 (2 of 8) | null (incomplete) | 72 (30) | 11 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-chrome-core-ultra7-155h-1080p | not measured | 88.9% (8/9, coverage 8.0%) | 66.2% (131/198) | 79.80 (2 of 8) | null (incomplete) | 207 (68) | 103 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-chrome-rtx5060ti-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-chrome-rtx5070-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-chrome-rtx5070ti-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 68.7% (136/198) | 79.97 (2 of 8) | null (incomplete) | 206 (63) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-chrome-rtx5080-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-chrome-rtx5080-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-chromium-base | not measured | 83.3% (5/6, coverage 33.3%) | 56.1% (37/66) | 72.42 (2 of 8) | null (incomplete) | 72 (30) | 12 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-edge-core-i7-1165g7-1080p | not measured | 88.9% (8/9, coverage 8.0%) | 66.3% (132/199) | 79.87 (2 of 8) | null (incomplete) | 208 (68) | 103 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-edge-rtx5060ti-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-edge-rtx5060ti-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-edge-rtx5070-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-edge-rtx5080-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26100-edge-rtx5080-4k | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-brave-rtx5070ti-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 68.8% (137/199) | 80.04 (2 of 8) | null (incomplete) | 207 (63) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-brave-rtx5080-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-chrome-core-i7-1165g7-1080p | not measured | 88.9% (8/9, coverage 8.0%) | 66.2% (131/198) | 79.80 (2 of 8) | null (incomplete) | 207 (68) | 103 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-chrome-rtx5060ti-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-chrome-rtx5060ti-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-chrome-rtx5070-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-chrome-rtx5070ti-4k | not measured | 87.5% (7/8, coverage 6.8%) | 68.7% (136/198) | 79.97 (2 of 8) | null (incomplete) | 206 (63) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-chrome-rtx5080-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.0% (136/203) | 79.30 (2 of 8) | null (incomplete) | 211 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-chromium-base | not measured | 83.3% (5/6, coverage 33.3%) | 56.1% (37/66) | 72.42 (2 of 8) | null (incomplete) | 72 (30) | 12 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-edge-core-ultra7-155h-1440p | not measured | 88.9% (8/9, coverage 8.0%) | 66.3% (132/199) | 79.87 (2 of 8) | null (incomplete) | 208 (68) | 103 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-edge-rtx5060ti-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-edge-rtx5070-1080p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-edge-rtx5070-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-edge-rtx5070ti-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 68.8% (137/199) | 80.04 (2 of 8) | null (incomplete) | 207 (63) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |
| win11-26200-edge-rtx5080-1440p | not measured | 87.5% (7/8, coverage 6.8%) | 67.2% (137/204) | 79.36 (2 of 8) | null (incomplete) | 212 (68) | 110 | 0/10 met; 2 unmet, 1 not measurable, 7 not measured |

Checks (failed) and Excluded count the profile-value and report checks; WPT rows are in the platform-surface column.

Parity bar over the profiles of this run (ADR 6 §3):

| # | Condition | Status (profiles) | Values | Note |
|---|---|---|---|---|
| 1 | 100% of probe values match (every probe key x realm, at least 300 keys) | unmet (35) | 83.3%; 88.9%; 77.8%; 71.4%; ... | 1 of 6 compared pairs differ; each is in the condition's denominator, so 100% cannot be reached by measuring more (and 4 other notes) |
| 2 | ≥ 99% WPT agreement with full mode, every included directory at or above its floor | not measured (35) | - | not measured: WPT input not used for this run (--without-wpt) |
| 3 | geometry within 1 CSS px on ≥ 99.5% of reference elements, no page below 95% | not measured (35) | - | not measured: no reference suite (needs at least 300 applicable pages with capture.elements geometry) |
| 4 | viewport and full-page screenshots within threshold on ≥ 98% of reference pages | not measured (35) | - | not measured: no reference suite or screenshot comparators (pixelmatch, SSIM, FLIP) |
| 5 | identical event-order logs on 100% of the interaction suite | not measured (35) | - | not measured: no event-order suite (120 interaction scripts) or interaction step files |
| 6 | identical outcomes on every network lab scenario | not measured (35) | - | not measured: no network lab scenarios run on both engines on the profile family's transport |
| 7 | no open high-severity parity bug | not measured (35) | - | not measured: no issue tracker with parity severity labels |
| 8 | every parity area has coverage C_a ≥ 0.9 | unmet (35) | 1 of 8 areas | coverage below 0.9 (0 for an area with no checks): platform-surface, profile-values, css-layout, rendering, events-timing, networking-storage, media-devices |
| 9 | 100% of contract tests pass on both engines | not measured (35) | - | not measured: no shared contract suite runs on both engines (full-mode tests exist per package) |
| 10 | conditions 1–9 hold in each of the last 3 nightly runs before a release | not measurable (35) | 1 of 3 runs | not measurable: 1 of 3 runs; conditions 1–9 are not all met in this run |

Failing checks, by field (count of profiles):

- `developer-experience area.canvas2d` (35): reported by lite mode only
- `developer-experience area.css` (35): reported by lite mode only
- `developer-experience area.fetch` (35): reported by lite mode only
- `developer-experience area.frames` (35): reported by lite mode only
- `developer-experience area.layout` (35): reported by lite mode only
- `developer-experience area.paint` (35): reported by lite mode only
- `developer-experience area.realm` (35): reported by lite mode only
- `developer-experience area.surface` (35): reported by lite mode only
- `developer-experience area.webgl.rendering` (28): reported by lite mode only
- `developer-experience area.windows` (35): reported by lite mode only
- `developer-experience area.workers` (35): reported by lite mode only
- `developer-experience automation.agentSignature` (35): reported by lite mode only
- `developer-experience browser.name` (35): reported by full mode only
- `developer-experience browser.version` (35): reported by full mode only
- `developer-experience css.media` (35): reported by lite mode only
- `developer-experience display.availableArea` (30): reported by lite mode only
- `developer-experience display.hdr` (1): reported by lite mode only
- `developer-experience display.refreshRate` (1): reported by lite mode only
- `developer-experience display.viewport` (31): reported by lite mode only
- `developer-experience fonts` (33): reported by lite mode only
- `developer-experience fonts.ref` (33): reported by full mode only
- `developer-experience gpu.backend` (28): reported by full mode only
- `developer-experience gpu.decisions` (24): reported by lite mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_2d_canvas` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_gl` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_video_decode` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_video_encode` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_webgl` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_webgl2` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.accelerated_webgpu` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.direct_rendering_display_compositor` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.gpu_tile_rasterization` (28): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.skia_graphite` (28): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.vulkan` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.webgpu_on_vk_via_gl_interop` (4): reported by full mode only
- `developer-experience gpu.decisions.featureStatus.webnn` (4): reported by full mode only
- `developer-experience gpu.decisions.workarounds` (28): reported by full mode only
- `developer-experience gpu.gpuInfo` (28): reported by full mode only
- `developer-experience gpu.powerPreference` (26): reported by lite mode only
- `developer-experience gpu.ref` (28): reported by full mode only
- `developer-experience gpu.render.pixels` (28): reported by full mode only
- `developer-experience gpu.render.precision` (28): reported by full mode only
- `developer-experience gpu.render.timing` (28): reported by full mode only
- `developer-experience gpu.video` (24): reported by lite mode only
- `developer-experience gpu.video.decodingInfo` (24): reported by full mode only
- `developer-experience gpu.video.encodingInfo` (24): reported by full mode only
- `developer-experience gpu.video.hardwareDecode` (28): reported by full mode only
- `developer-experience gpu.video.systemInfoVideoDecoding` (24): reported by full mode only
- `developer-experience gpu.video.videoDecoderConfig` (24): reported by full mode only
- `developer-experience gpu.video.videoEncoderConfig` (24): reported by full mode only
- `developer-experience gpu.webgl.unmaskedRenderer` (4): requested values differ
- `developer-experience gpu.webgpu` (28): reported by lite mode only
- `developer-experience gpu.webgpu.adapterInfo.architecture` (28): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.description` (28): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.device` (28): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.isFallbackAdapter` (28): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.subgroupMaxSize` (24): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.subgroupMinSize` (24): reported by full mode only
- `developer-experience gpu.webgpu.adapterInfo.vendor` (28): reported by full mode only
- `developer-experience gpu.webgpu.features` (24): reported by full mode only
- `developer-experience gpu.webgpu.limits` (28): reported by full mode only
- `developer-experience gpu.webgpu.preferredCanvasFormat` (28): reported by full mode only
- `developer-experience gpu.webgpu.wgslLanguageFeatures` (28): reported by full mode only
- `developer-experience input.pen` (35): reported by lite mode only
- `developer-experience network.dns.map` (35): reported by lite mode only
- `developer-experience network.protocols.forceQuicOn` (35): reported by lite mode only
- `developer-experience network.trust.clientCertificates` (35): reported by lite mode only
- `developer-experience network.trust.extraRoots` (35): reported by lite mode only
- `developer-experience network.trust.treatAsSecure` (35): reported by lite mode only
- `developer-experience os.arch` (5): reported by full mode only
- `developer-experience os.build` (31): reported by full mode only
- `developer-experience os.version` (35): reported by full mode only
- `developer-experience performance.cores` (6): reported by full mode only
- `developer-experience performance.gpu.predicted` (4): reported by full mode only
- `developer-experience performance.gpu.predicted.webgl.blendFillGpixs` (18): reported by full mode only
- `developer-experience performance.gpu.predicted.webgl.drawCallUs` (18): reported by full mode only
- `developer-experience performance.gpu.predicted.webgl.shaderCompileMs` (18): reported by full mode only
- `developer-experience performance.gpu.predicted.webgpu.copyBandwidthGBs` (18): reported by full mode only
- `developer-experience performance.gpu.predicted.webgpu.fmaChainGflops` (18): reported by full mode only
- `developer-experience surface.builtins` (35): reported by lite mode only
- `developer-experience surface.css` (35): reported by lite mode only
- `developer-experience surface.interfaces` (35): reported by lite mode only
- `developer-experience surface.secureContext` (35): reported by lite mode only
- `developer-experience theme.ref` (33): reported by full mode only
- `profile-values browser.settings.languages@window` (35): values differ; full mode read back a value other than the profile value
- `profile-values browser.userAgent@window` (4): values differ

## Files

One JSON file per profile under each run directory: area scores, coverage, Wilson intervals, the WPT input (per included directory, with its area and floor) where there is one, the ten parity-bar conditions with their status, the parts of each ADR 6 definition that were checked and their values, every profile-value and report check with both values, and the exclusions.
