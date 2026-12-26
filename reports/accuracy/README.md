# Accuracy reports: profiles and devicelab sessions against real hardware

Generated 2026-12-26 by `devicelab report accuracy`. Score definitions: docs/adr/0005-accuracy-score-definition.md and plans/08 "The accuracy score", implemented in `packages/validate` (`accuracyReport`, weights `plans/08@draft`).

## What is measured

The only real-hardware evidence is the GPU dataset captures in research/gpu-dataset: one card model, the NVIDIA GeForce RTX 5070 Ti, on one non-reference development host. A capture counts for a profile only when it ran on a card of the profile's GPU model. Each capture is compared with the profile's GPU values and the GPU part's dataset record (`compareCaptures`), and its gating fields become checks (`accuracyChecksFromGpuCompare`): layers A, C and E under `apis`, B and render under `graphics`, D under `performance`. Fields whose expected value is inferred are left out (ADR 5 A1). One check per capture x field (ADR 5 §8 #12, the amendment to one check per field is not applied).

Two evaluations:

- **profile-vs-device**: the profile's own browser, unmodified, on the card. It shows whether the profile's GPU values are what the real device shows.
- **devicelab-chromium-session**: devicelab's Chromium build with the GPU profile patches, presenting the card through a profile, on the same card model. It shows whether a devicelab session shows what the real device shows. These captures (kit 0.2.1) were launched with the pilot record's profile and are compared with the current part's values; layer D is not comparable with the record's kit 0.2.2 workloads.

Not measured (score null): layout, text, network and consistency. A(p, e) therefore stays null (incomplete) for every profile; the partial score covers `apis`, `graphics` and, where a reference measurement gates it, `performance`, and is an indicator only. The host card is the card the profiles present, so none of this shows that devicelab can make one card look like another.

## Scored profiles

| Profile | Evaluation | Captures | apis | graphics | performance | Partial A (measured areas) | A(p, e) | Checks (failed) |
|---|---|---|---|---|---|---|---|---|
| example-win11-edge-rtx5070ti-1440p | profile-vs-device | 4 (edge 159.0.4402.78) | 100.0% (473/473) | 100.0% (195/195) | 100.0% (15/15) | 100.00 | null (incomplete) | 683 (0) |
| example-win11-edge-rtx5070ti-1440p | devicelab-chromium-session | 2 (chromium 159.0.8154.112) | 97.7% (303/310) | 100.0% (78/78) | not measured | 98.71 | null (incomplete) | 388 (7) |
| example-win11-edge-rtx5070ti-1440p-full | profile-vs-device | 4 (edge 159.0.4402.78) | 100.0% (473/473) | 100.0% (195/195) | 100.0% (15/15) | 100.00 | null (incomplete) | 683 (0) |
| example-win11-edge-rtx5070ti-1440p-full | devicelab-chromium-session | 2 (chromium 159.0.8154.112) | 97.7% (303/310) | 100.0% (78/78) | not measured | 98.71 | null (incomplete) | 388 (7) |
| win11-26100-chrome-rtx5070ti-1080p | devicelab-chromium-session | 2 (chromium 159.0.8154.112) | 97.7% (303/310) | 100.0% (78/78) | not measured | 98.71 | null (incomplete) | 388 (7) |
| win11-26200-brave-rtx5070ti-1440p | profile-vs-device | 3 (brave 159.0.8154.113) | 95.3% (443/465) | 87.2% (102/117) | 66.7% (10/15) | 86.22 | null (incomplete) | 597 (42) |
| win11-26200-brave-rtx5070ti-1440p | devicelab-chromium-session | 2 (chromium 159.0.8154.112) | 97.7% (303/310) | 100.0% (78/78) | not measured | 98.71 | null (incomplete) | 388 (7) |
| win11-26200-chrome-rtx5070ti-4k | devicelab-chromium-session | 2 (chromium 159.0.8154.112) | 97.7% (303/310) | 100.0% (78/78) | not measured | 98.71 | null (incomplete) | 388 (7) |
| win11-26200-edge-rtx5070ti-1440p | profile-vs-device | 4 (edge 159.0.4402.78) | 100.0% (473/473) | 100.0% (195/195) | 100.0% (15/15) | 100.00 | null (incomplete) | 683 (0) |
| win11-26200-edge-rtx5070ti-1440p | devicelab-chromium-session | 2 (chromium 159.0.8154.112) | 97.7% (303/310) | 100.0% (78/78) | not measured | 98.71 | null (incomplete) | 388 (7) |

Failing fields (number of profiles). `mismatch`: a different value; `lower`: the capture shows a value below the expected one, which fails the check (ADR 8); `missing`: the capture has no value.

- devicelab-chromium-session: C decisions.driverBugWorkarounds (mismatch) (6)
- devicelab-chromium-session: C decisions.featureStatus (mismatch) (6)
- devicelab-chromium-session: E media.encodingInfo (mismatch) (6)
- devicelab-chromium-session: E media.videoEncoderConfig (mismatch) (6)
- profile-vs-device: A webgl2.params.MAX_COMBINED_UNIFORM_BLOCKS (lower) (1)
- profile-vs-device: A webgl2.params.MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS (lower) (1)
- profile-vs-device: A webgl2.params.MAX_FRAGMENT_INPUT_COMPONENTS (lower) (1)
- profile-vs-device: A webgl2.params.MAX_FRAGMENT_UNIFORM_COMPONENTS (lower) (1)
- profile-vs-device: A webgl2.params.MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS (lower) (1)
- profile-vs-device: A webgl2.params.MAX_VARYING_COMPONENTS (lower) (1)
- profile-vs-device: A webgl2.params.MAX_VERTEX_OUTPUT_COMPONENTS (lower) (1)
- profile-vs-device: A webgl2.params.MAX_VERTEX_UNIFORM_COMPONENTS (lower) (1)
- profile-vs-device: D perf.webgl.drawCallUs (mismatch) (1)
- profile-vs-device: D perf.webgl.shaderCompileMs (mismatch) (1)
- profile-vs-device: D perf.webgpu.copyBandwidthGBs (mismatch) (1)
- profile-vs-device: E media.encodingInfo (mismatch) (1)
- profile-vs-device: E media.videoEncoderConfig (mismatch) (1)
- profile-vs-device: render render.canvas2d-images-filters.smoothing-and-filters (mismatch) (1)
- profile-vs-device: render render.canvas2d-p3.p3-swatches (mismatch) (1)
- profile-vs-device: render render.canvas2d-paths (mismatch) (1)
- profile-vs-device: render render.color-gradients-banding.canvas2d-gradients (mismatch) (1)
- profile-vs-device: render render.compositing-blend-modes.canvas2d-composite-ops (mismatch) (1)

Captures not used, with the reason and the number of profiles it applies to:

- cap-2026-12-20-nvidia-2c05-brave159-d3d11-011929: kit 0.1.0 predates the records' scene and numerics workloads (kit 0.2.0 or later needed); its missing scenes would count as failures (6)
- cap-2026-12-20-nvidia-2c05-chrome158-d3d11-011921: kit 0.1.0 predates the records' scene and numerics workloads (kit 0.2.0 or later needed); its missing scenes would count as failures (6)
- cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859: kit 0.1.0 predates the records' scene and numerics workloads (kit 0.2.0 or later needed); its missing scenes would count as failures (6)
- cap-2026-12-20-nvidia-2c05-edge159-d3d11-011906: kit 0.1.0 predates the records' scene and numerics workloads (kit 0.2.0 or later needed); its missing scenes would count as failures (6)
- cap-2026-12-20-nvidia-2c05-edge159-d3d11-011914: kit 0.1.0 predates the records' scene and numerics workloads (kit 0.2.0 or later needed); its missing scenes would count as failures (6)
- cap-2026-12-25-nvidia-2c02-chromium159-d3d11-033630: presents another card (0x2c02) (6); devicelab Chromium presented this card on a host with another card (0x2c05): no real device of this model was measured (7)
- cap-2026-12-25-nvidia-2c02-chromium159-d3d11-034922: presents another card (0x2c02) (6); devicelab Chromium presented this card on a host with another card (0x2c05): no real device of this model was measured (7)
- cap-2026-12-25-nvidia-2c05-brave159-d3d11-042205: captured with brave, not the profile's browser (edge) (3); captured with brave, not the profile's browser (chrome) (2)
- cap-2026-12-25-nvidia-2c05-brave159-d3d11-042219: captured with brave, not the profile's browser (edge) (3); captured with brave, not the profile's browser (chrome) (2)
- cap-2026-12-25-nvidia-2c05-brave159-d3d11-042236: captured with brave, not the profile's browser (edge) (3); captured with brave, not the profile's browser (chrome) (2)
- cap-2026-12-25-nvidia-2c05-chromium159-d3d11-033623: no profile switch: shows the build on the host, not a session presenting a profile (6)
- cap-2026-12-25-nvidia-2c05-edge159-d3d11-042113: captured with edge, not the profile's browser (chrome) (2); captured with edge, not the profile's browser (brave) (1)
- cap-2026-12-25-nvidia-2c05-edge159-d3d11-042136: captured with edge, not the profile's browser (chrome) (2); captured with edge, not the profile's browser (brave) (1)
- cap-2026-12-25-nvidia-2c05-edge159-d3d11-042151: captured with edge, not the profile's browser (chrome) (2); captured with edge, not the profile's browser (brave) (1)
- cap-2026-12-25-nvidia-2c05-edge159-d3d11-scenes-042414: captured with edge, not the profile's browser (chrome) (2); captured with edge, not the profile's browser (brave) (1)

## No evidence

These profiles are not scored: there is no real-hardware capture for them.

| Profile | GPU | Reason |
|---|---|---|
| example-win11-chromium-base | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| ubuntu-24-04-chrome-1080p | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| ubuntu-24-04-chrome-1440p | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| ubuntu-24-04-chrome-4k | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| ubuntu-24-04-chromium-base | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| ubuntu-24-04-firefox-1080p | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| ubuntu-24-04-gecko-base | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| win11-26100-chrome-core-ultra7-155h-1080p | Intel Arc Graphics | no capture on a Intel Arc Graphics (0x7d55) host; the gpurec-intel-arc-graphics-mtl-inferred-win11 record is inferred |
| win11-26100-chrome-rtx5060ti-1440p | NVIDIA GeForce RTX 5060 Ti | no capture on a NVIDIA GeForce RTX 5060 Ti (0x2d04) host; the gpurec-nvidia-rtx-5060-ti-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-chrome-rtx5070-1080p | NVIDIA GeForce RTX 5070 | no capture on a NVIDIA GeForce RTX 5070 (0x2f04) host; the gpurec-nvidia-rtx-5070-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-chrome-rtx5080-1080p | NVIDIA GeForce RTX 5080 | no usable capture on a NVIDIA GeForce RTX 5080 host (2 capture(s) not used, listed with the reason); the gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-chrome-rtx5080-1440p | NVIDIA GeForce RTX 5080 | no usable capture on a NVIDIA GeForce RTX 5080 host (2 capture(s) not used, listed with the reason); the gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-chromium-base | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| win11-26100-edge-core-i7-1165g7-1080p | Intel Iris Xe Graphics | no capture on a Intel Iris Xe Graphics (0x9a49) host; the gpurec-intel-iris-xe-tgl-gt2-inferred-win11 record is inferred |
| win11-26100-edge-rtx5060ti-1080p | NVIDIA GeForce RTX 5060 Ti | no capture on a NVIDIA GeForce RTX 5060 Ti (0x2d04) host; the gpurec-nvidia-rtx-5060-ti-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-edge-rtx5060ti-1440p | NVIDIA GeForce RTX 5060 Ti | no capture on a NVIDIA GeForce RTX 5060 Ti (0x2d04) host; the gpurec-nvidia-rtx-5060-ti-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-edge-rtx5070-1440p | NVIDIA GeForce RTX 5070 | no capture on a NVIDIA GeForce RTX 5070 (0x2f04) host; the gpurec-nvidia-rtx-5070-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-edge-rtx5080-1080p | NVIDIA GeForce RTX 5080 | no usable capture on a NVIDIA GeForce RTX 5080 host (2 capture(s) not used, listed with the reason); the gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti record is inferred |
| win11-26100-edge-rtx5080-4k | NVIDIA GeForce RTX 5080 | no usable capture on a NVIDIA GeForce RTX 5080 host (2 capture(s) not used, listed with the reason); the gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-brave-rtx5080-1080p | NVIDIA GeForce RTX 5080 | no usable capture on a NVIDIA GeForce RTX 5080 host (2 capture(s) not used, listed with the reason); the gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-chrome-core-i7-1165g7-1080p | Intel Iris Xe Graphics | no capture on a Intel Iris Xe Graphics (0x9a49) host; the gpurec-intel-iris-xe-tgl-gt2-inferred-win11 record is inferred |
| win11-26200-chrome-rtx5060ti-1080p | NVIDIA GeForce RTX 5060 Ti | no capture on a NVIDIA GeForce RTX 5060 Ti (0x2d04) host; the gpurec-nvidia-rtx-5060-ti-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-chrome-rtx5060ti-1440p | NVIDIA GeForce RTX 5060 Ti | no capture on a NVIDIA GeForce RTX 5060 Ti (0x2d04) host; the gpurec-nvidia-rtx-5060-ti-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-chrome-rtx5070-1440p | NVIDIA GeForce RTX 5070 | no capture on a NVIDIA GeForce RTX 5070 (0x2f04) host; the gpurec-nvidia-rtx-5070-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-chrome-rtx5080-1440p | NVIDIA GeForce RTX 5080 | no usable capture on a NVIDIA GeForce RTX 5080 host (2 capture(s) not used, listed with the reason); the gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-chromium-base | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| win11-26200-edge-core-ultra7-155h-1440p | Intel Arc Graphics | no capture on a Intel Arc Graphics (0x7d55) host; the gpurec-intel-arc-graphics-mtl-inferred-win11 record is inferred |
| win11-26200-edge-rtx5060ti-1080p | NVIDIA GeForce RTX 5060 Ti | no capture on a NVIDIA GeForce RTX 5060 Ti (0x2d04) host; the gpurec-nvidia-rtx-5060-ti-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-edge-rtx5070-1080p | NVIDIA GeForce RTX 5070 | no capture on a NVIDIA GeForce RTX 5070 (0x2f04) host; the gpurec-nvidia-rtx-5070-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-edge-rtx5070-1440p | NVIDIA GeForce RTX 5070 | no capture on a NVIDIA GeForce RTX 5070 (0x2f04) host; the gpurec-nvidia-rtx-5070-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-edge-rtx5080-1440p | NVIDIA GeForce RTX 5080 | no usable capture on a NVIDIA GeForce RTX 5080 host (2 capture(s) not used, listed with the reason); the gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti record is inferred |
| win11-26200-firefox-1080p | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |
| win11-26200-gecko-base | none | no GPU part; the only real-hardware captures are GPU dataset captures, and none exist for its other parts |

## Files

One JSON file per profile: each evaluation with its captures, area scores, Wilson intervals, the GPU per-layer sub-scores and support levels, the fields left out (inferred, informational, not comparable) and every failing check with both values.
