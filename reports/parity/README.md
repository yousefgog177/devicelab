# Parity reports: lite mode against full mode

Generated 2026-12-26 by `devicelab report parity`. Score definitions: docs/adr/0006-parity-score-and-parity-bar.md and plans/08 "The parity score", implemented in `packages/validate` (`engineParityReport`, weights `plans/08@draft`).

## What is measured

Each profile is launched twice in full mode and once with `engine: 'lite'`, and the applied reports are compared:

- **Profile values** (weight 0.15): one check per report field that carries a profile value and that at least one engine read back in the page. It passes when both engines observed the same value (exact). Only the window realm is probed, so this is not the multi-realm probe of ADR 6 condition 1. Fields read back by one engine only count as defined but not run (they lower coverage).
- **Developer experience, report parity only** (weight 0.10): one check per report subject in either report. It passes when both engines report the subject with the same `requested` value (ADR 6 §2 "Report parity"; `status`, `mechanism` and `evidence` differ by design and are not compared). For five subjects whose `requested` describes the engine plan (automation protocol, generated User-Agent, WebGPU, GPU decisions, video) only presence is compared. Contract tests, the accessibility tree and DevTools are not covered.
- **Full-mode stability** (ADR 6 §1): a check whose full-mode value differs between the two full-mode runs is excluded and listed.

Not measured (score null, not 0 or 100): platform surface, CSS and layout, rendering, events and timing, networking and storage, media and devices. P(p) therefore stays null for every profile; the partial score is an indicator over the two measured areas only and is never the published score. No parity-bar condition can be evaluated: each is listed as "not measured" with the missing input.

## Reading the results

- "reported by lite mode only" / "reported by full mode only": the subject is in one report only. The two engines do not yet report the same subject set (lite reports its own capability areas such as `area.*` and `surface.*`; full mode reports GPU sub-fields, browser identity and OS build entries), and ADR 6 report parity counts each such subject as a failing check.
- Profile-values coverage is low on GPU profiles because lite mode reads back the WebGL parameters and full mode does not: those keys are defined but not run.
- A failing probe value means the two pages observed different values. On the fake browser, values it does not compute from the overrides (for example the language list) fail for that reason, not because of either engine.

## edge

Full mode on edge 159.0.4402.78 (stock build), headless, a fresh temporary user-data-dir per launch, removed afterwards; lite mode in-process. 14 profiles compared. Generated 2026-12-26.

| Profile | Profile values | Report parity | Partial P (2 of 8 areas) | P(p) | Checks (failed) | Excluded | Parity bar |
|---|---|---|---|---|---|---|---|
| example-win11-edge-rtx5070ti-1440p-full | 100.0% (110/110, coverage 82.1%) | 70.2% (144/205) | 88.10 | null (incomplete) | 315 (61) | 24 | 0/7 met, 7 not measured |
| example-win11-edge-rtx5070ti-1440p | 100.0% (110/110, coverage 80.9%) | 71.6% (146/204) | 88.63 | null (incomplete) | 314 (58) | 26 | 0/7 met, 7 not measured |
| win11-26100-edge-core-i7-1165g7-1080p | 96.1% (99/103, coverage 86.6%) | 67.0% (132/197) | 84.47 | null (incomplete) | 300 (69) | 16 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5060ti-1080p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5060ti-1440p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5070-1440p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5080-1080p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5080-4k | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26200-edge-core-ultra7-155h-1440p | 96.1% (99/103, coverage 86.6%) | 67.0% (132/197) | 84.47 | null (incomplete) | 300 (69) | 16 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5060ti-1080p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5070-1080p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5070-1440p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5070ti-1440p | 100.0% (109/109, coverage 83.9%) | 69.5% (137/197) | 87.82 | null (incomplete) | 306 (60) | 21 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5080-1440p | 100.0% (109/109, coverage 83.9%) | 67.8% (137/202) | 87.13 | null (incomplete) | 311 (65) | 21 | 0/7 met, 7 not measured |

Failing checks, by field (count of profiles):

- `developer-experience area.canvas2d` (14): reported by lite mode only
- `developer-experience area.css` (14): reported by lite mode only
- `developer-experience area.fetch` (14): reported by lite mode only
- `developer-experience area.layout` (14): reported by lite mode only
- `developer-experience area.paint` (14): reported by lite mode only
- `developer-experience area.realm` (14): reported by lite mode only
- `developer-experience area.surface` (14): reported by lite mode only
- `developer-experience area.webgl.rendering` (14): reported by lite mode only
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

Full mode on the test suite's fake browser process (packages/cli/test/fake-browser.ts), which answers the session's CDP commands and computes the read-back probe from the overrides it received: it shows that both engines plan and read back the same values, not what a real browser does. Every Chromium-family composed profile. Generated 2026-12-26.

| Profile | Profile values | Report parity | Partial P (2 of 8 areas) | P(p) | Checks (failed) | Excluded | Parity bar |
|---|---|---|---|---|---|---|---|
| example-win11-chromium-base | 83.3% (5/6, coverage 37.5%) | 60.7% (37/61) | 74.26 | null (incomplete) | 67 (25) | 10 | 0/7 met, 7 not measured |
| example-win11-edge-rtx5070ti-1440p-full | 88.9% (8/9, coverage 7.6%) | 70.2% (144/205) | 81.43 | null (incomplete) | 214 (62) | 109 | 0/7 met, 7 not measured |
| example-win11-edge-rtx5070ti-1440p | 88.9% (8/9, coverage 7.5%) | 71.6% (146/204) | 81.96 | null (incomplete) | 213 (59) | 111 | 0/7 met, 7 not measured |
| ubuntu-24-04-chrome-1080p | 77.8% (7/9, coverage 42.9%) | 59.4% (41/69) | 70.43 | null (incomplete) | 78 (30) | 12 | 0/7 met, 7 not measured |
| ubuntu-24-04-chrome-1440p | 77.8% (7/9, coverage 42.9%) | 59.4% (41/69) | 70.43 | null (incomplete) | 78 (30) | 12 | 0/7 met, 7 not measured |
| ubuntu-24-04-chrome-4k | 77.8% (7/9, coverage 42.9%) | 59.4% (41/69) | 70.43 | null (incomplete) | 78 (30) | 12 | 0/7 met, 7 not measured |
| ubuntu-24-04-chromium-base | 71.4% (5/7, coverage 43.8%) | 58.7% (37/63) | 66.35 | null (incomplete) | 70 (28) | 9 | 0/7 met, 7 not measured |
| win11-26100-chrome-core-ultra7-155h-1080p | 88.9% (8/9, coverage 8.2%) | 66.8% (131/196) | 80.07 | null (incomplete) | 205 (66) | 101 | 0/7 met, 7 not measured |
| win11-26100-chrome-rtx5060ti-1440p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-chrome-rtx5070-1080p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-chrome-rtx5070ti-1080p | 87.5% (7/8, coverage 6.9%) | 69.4% (136/196) | 80.26 | null (incomplete) | 204 (61) | 108 | 0/7 met, 7 not measured |
| win11-26100-chrome-rtx5080-1080p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-chrome-rtx5080-1440p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-chromium-base | 83.3% (5/6, coverage 37.5%) | 57.8% (37/64) | 73.13 | null (incomplete) | 70 (28) | 10 | 0/7 met, 7 not measured |
| win11-26100-edge-core-i7-1165g7-1080p | 88.9% (8/9, coverage 8.2%) | 67.0% (132/197) | 80.14 | null (incomplete) | 206 (66) | 101 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5060ti-1080p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5060ti-1440p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5070-1440p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5080-1080p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26100-edge-rtx5080-4k | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-brave-rtx5070ti-1440p | 87.5% (7/8, coverage 6.9%) | 69.5% (137/197) | 80.32 | null (incomplete) | 205 (61) | 108 | 0/7 met, 7 not measured |
| win11-26200-brave-rtx5080-1080p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-chrome-core-i7-1165g7-1080p | 88.9% (8/9, coverage 8.2%) | 66.8% (131/196) | 80.07 | null (incomplete) | 205 (66) | 101 | 0/7 met, 7 not measured |
| win11-26200-chrome-rtx5060ti-1080p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-chrome-rtx5060ti-1440p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-chrome-rtx5070-1440p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-chrome-rtx5070ti-4k | 87.5% (7/8, coverage 6.9%) | 69.4% (136/196) | 80.26 | null (incomplete) | 204 (61) | 108 | 0/7 met, 7 not measured |
| win11-26200-chrome-rtx5080-1440p | 87.5% (7/8, coverage 6.9%) | 67.7% (136/201) | 79.56 | null (incomplete) | 209 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-chromium-base | 83.3% (5/6, coverage 37.5%) | 57.8% (37/64) | 73.13 | null (incomplete) | 70 (28) | 10 | 0/7 met, 7 not measured |
| win11-26200-edge-core-ultra7-155h-1440p | 88.9% (8/9, coverage 8.2%) | 67.0% (132/197) | 80.14 | null (incomplete) | 206 (66) | 101 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5060ti-1080p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5070-1080p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5070-1440p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5070ti-1440p | 87.5% (7/8, coverage 6.9%) | 69.5% (137/197) | 80.32 | null (incomplete) | 205 (61) | 108 | 0/7 met, 7 not measured |
| win11-26200-edge-rtx5080-1440p | 87.5% (7/8, coverage 6.9%) | 67.8% (137/202) | 79.63 | null (incomplete) | 210 (66) | 108 | 0/7 met, 7 not measured |

Failing checks, by field (count of profiles):

- `developer-experience area.canvas2d` (35): reported by lite mode only
- `developer-experience area.css` (35): reported by lite mode only
- `developer-experience area.fetch` (35): reported by lite mode only
- `developer-experience area.layout` (35): reported by lite mode only
- `developer-experience area.paint` (35): reported by lite mode only
- `developer-experience area.realm` (35): reported by lite mode only
- `developer-experience area.surface` (35): reported by lite mode only
- `developer-experience area.webgl.rendering` (28): reported by lite mode only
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

One JSON file per profile under each run directory: area scores, coverage, Wilson intervals, the parity-bar conditions with the reason each is not measured, every check with both values, and the exclusions.
