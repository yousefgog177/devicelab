# compare.mjs: does a session report what its GPU profile says?

`compare.mjs` checks capture-kit captures against an devicelab GPU profile or a dataset record, field by field. It is the capture-versus-record script that `research/gpu-dataset/chromium-patches/PLAN.md` §7 gap (a) lists as missing. This file also specifies the enforcement probes of gap (b), for a later kit version.

- **Scope:** test-emulation fidelity of device profiles.
- **Report schema:** `research/schemas/gpu-dataset-compare.schema.json` (draft 2020-12). It reuses `common.schema.json` for the date, and the record schema's `layer` and `provenance` definitions.

## Usage

```bash
# profile fields only (what patches 0001-0008 report or enforce)
node tools/collectors/gpu-dataset/compare.mjs --profile p.json --profile-only cap1.json cap2.json --out report.json

# profile fields plus the rest of the profile's record (B, render, D, E, decisions...)
node tools/collectors/gpu-dataset/compare.mjs --profile p.json --records research/gpu-dataset/records/nvidia-blackwell-pilot.json cap.json

# a record directly, no profile
node tools/collectors/gpu-dataset/compare.mjs --records <records.json> --record <record id> cap.json
```

| Option | Meaning |
|---|---|
| `--baseline <capture>` | A run of the same build on the same host with no profile. It confirms host limits (see `lower` below) and names the extensions and features the hiding probes must check. |
| `--host-gpu 0xVVVV:0xDDDD` | The real host card. If this is not given, the host comes from the capture's `metadata.host.gpu` (kit 0.2.1, see below), then from `--baseline` (its `metadata.host.gpu`, else its `metadata.gpu`), then from the capture's native part (`vulkaninfo`, `nvidia-smi`), then from `metadata.gpu`. `metadata.gpu` is used only when no profile switch was recorded, because a profiled session relabels it. The summary and `hostGpu.source` name the source. |
| `--min-confidence n` | Record fields below this confidence are skipped, as `make-profile.mjs` does. |
| `--perf-tolerance x` | The relative error that still counts as a match for a gating layer D value. The default is 0.15. |
| `--json`, `--verbose`, `--no-validate` | `--json` prints the report instead of the summary. `--verbose` includes values for matching fields too. `--no-validate` skips the schema check. |

- **Exit codes:** 0 is pass or pass-host-limited, 1 is fail, 2 is a usage error.
- **Library use:** `compareCaptures({captures, profile, records, recordId, baseline, hostGpu, options})` returns the report. `summarise(report)` returns the text summary.

## Expected values

| `expected.source` | Fields compared |
|---|---|
| `profile` | The `gpu.fields` of the profile (scope `profile`). |
| `record` | Every field of the record (scope `record`). |
| `profile+record` | The profile fields, plus the remaining fields of `gpu.record` from `--records` (scope `record`). |

- **Browser-scoped record keys.** A key such as `media.encodingInfo@edge` is compared only with captures from the browsers it names. For other browsers it is not comparable.
- **DOM scene render keys.** In `render.<scene>[.<variantId>]@<dpr>x[.<gpuPath>]` the `@<dpr>x` part belongs to the key, not to a browser scope. A record's own scope may follow it, for example `render.text-cjk@1.25x@edge`.
- **Kit 0.2.x probe scene keys.** A key without `@`, `render.<scene>.<variantId>`, names the `layers.pixels.scenes` entry with that scene and variantId (scenes of the `kit-v0` implementation keep the plain `render.<scene>` key, as `build-records.mjs` writes them). It is compared by `rgbaSha256`.
- **Per-range numerics.** `numerics.<api>.<fn>.perRange` is read from the capture's function entry when it carries kit 0.2.x `ranges`, and compared by `outputSha256` like `numerics.<api>.<fn>`. A kit 0.1.0 capture has no per-range statistics, so the field is not comparable there (`kit version differs`).
- **Inferred records.** `expected.inferredFields` counts the expected values whose provenance is inferred. A match then shows that the session reports the prediction. It does not show that the prediction is correct.

## Classification (per field)

| Status | When |
|---|---|
| `match` | Equal. Sets are compared as sets, and an order difference is noted. |
| `mismatch` | Different, and not explained by a host limit. The result has `expected`/`actual`, or `missingItems`/`extraItems`, or the two hashes. |
| `lower` | The session reports less than the profile, in the field's capability direction. This is allowed only when the host cannot back the profile value, so it is always flagged. With `--baseline`, `hostLimit.confirmed` is true when the host itself shows that value. If the value is lower than both the profile and the host, the field is a mismatch. |
| `missing` | The profile has a value; the capture has none (for example, no WebGPU adapter). |
| `not-comparable` | The field cannot be judged from a capture. See the list below. |

**Capability direction:**

- **Limits** (`limitClass`):
  - `max`: larger is more capable. This covers the `DeviceLabLowerMax` list of patch 0005 and every `webgpu.limits.max*`.
  - `min`: `MIN_PROGRAM_TEXEL_OFFSET`.
  - `alignment`: `UNIFORM_BUFFER_OFFSET_ALIGNMENT` and `webgpu.limits.min*`. A larger reported alignment is lower.
- **Sets:** WebGL extensions, WebGPU features and per-format renderbuffer sample counts are `lower` when the session's set is a strict subset. Extra items are a `mismatch`: hiding failed.
- **Precision triples:** `lower` when every component is less than or equal to the profile value.
- **Driver-bug workarounds and WGSL language features:** any difference is a `mismatch`.

**Not comparable:**

- **Values the patches keep from the host by design** (PLAN §2.2), when they differ from the profile: `hostKept: true`. These are non-limit WebGL parameters (`*_BITS`, `SAMPLES`, `IMPLEMENTATION_COLOR_READ_*`, `QUERY_COUNTER_BITS_*`, wait timeouts), `subgroupMin/MaxSize` and `isFallbackAdapter`. When they are equal, they count as matches.
- **`spec.*` and `native.*`:** spec-sheet facts and host-native measurements.
- **`media.hwDecode`:** the page cannot see it directly. It needs the media probes below.
- **The two ANGLE identity strings** when the profile backend differs from the capture backend (patch 0004 applies them only on a matching backend).
- **Render scenes whose kit variant text differs** from the one recorded. Kit v0.2 keeps the v0.1 variant text only where a scene's code did not change.
- **Layer D values measured with another kit version** than the capture's: the benchmark workloads changed between kit versions (the pilot perf values come from kit 0.1.0 captures; kit 0.2.x runs different workloads). The kit version of an expected value comes from the record field's `capture.captureIds`, or, for an inferred field, from the `perf.*` fields its `basis` names. The CLI reads the kit version of each source capture from the record's `sources[].run` files. Library callers pass `sourceCaptureKits` (`{captureId: kitVersion}`); without it this check is skipped. The reason starts with `kit version differs`, and no `relativeError` is reported, so MAPE leaves these fields out.
- **`decisions.featureStatus` keys that differ because of the browser build** (needs `--baseline`): a key where the unprofiled baseline of the same build already differs from the record, and the profiled capture shows the baseline's value. For example, Chromium 159 reports `trees_in_viz: enabled_on`, while the record, measured with Edge, Chrome 158 and Brave, says `disabled_off`. If every differing key is like that, the field is not comparable, and the reason starts with `browser difference`. If other keys also differ, the field stays a mismatch: `differingKeys` lists only the other keys, and the reason names both groups.
- **Probe fields of a capture with no probe sections** (a `--scenes`-only capture: `browserCapture.layers` absent or empty, detected from the capture's structure): the WebGL, WebGPU, numerics, kit 0.2.x pixel scene, perf and media capability fields are not comparable, never missing, with the reason `capture has no probe sections (scenes-only)`; metadata, systemInfo and `renders` fields are still compared. A probe-only capture with no `renders` section gets the same treatment for its DOM render keys (`no DOM scene renders in capture`).
- **Paths with no mapping in `extract()`.** These are listed, so new profile keys are not silently ignored.

## Kit 0.3.0 DOM scene renders

`run-cdp.mjs --scenes` captures carry a top-level `renders` section. `build-records.mjs` records each entry of `renders.scenes` as a layer `render` field. The field key is the entry's `key`, `render.<scene>[.<variantId>]@<dpr>x[.<gpuPath>]` (`scenes.mjs` `sceneKey()`). Hardware-path keys have no GPU path suffix; software-path keys end in `.software`.

`compare.mjs` looks up the capture entry with the same key, so scene, variant, DPR and GPU path must all agree:

| Case | Status |
|---|---|
| Same `rgbaSha256` | `match` |
| Different `rgbaSha256` | `mismatch`. `differingKeys` lists those of `dpr`, `fonts`, `gpuPath`, `height` and `width` that differ too. When the platform fonts differ, the reason says so: text pixels follow the host fonts. |
| The capture has no `renders.scenes` (a probe-page capture) | `not-comparable`, reason `no DOM scene renders in capture` |
| The key is not in the capture: the capture rendered the other GPU path, other DPRs (`--dpr`), or a scene selection without this scene | `not-comparable`, reason starts with `not rendered in this capture` |
| The expected `variant` text or `pageSha256` differs from the capture entry (another kit implementation or page version) | `not-comparable` (`kit variant differs` or `scene page differs`) |
| The key is listed in `renders.errors` | `missing` |

- **Gating:** as for the other render fields, only when the host is the same card model as the profile. On another model the result is informational.
- **TypeScript port:** `@devicelab/validate` (`packages/validate/src/gpu/fields.ts`) has the same logic. `domRenderKey()` parses a key and `domRenderValue()` builds the record value from a capture entry. The parity tests compare both implementations on `packages/validate/test/fixtures/cap-kit030-edge159-scenes.json`, which holds 11 of the 78 renders of the 2026-12-25 Edge 159 scene capture.
- **Limitation:** a `--scenes --no-probe` capture has `browserCapture: null`. Against a full record, its probe-page fields (layers A, B, D and E) are `missing`, so the verdict is `fail`. To judge only the renders, compare such a capture against a profile with the render fields alone (`--profile-only`), or read the render scores.

## Metrics and gating (phase0-plan §3.4, identity study §19)

| Layer | Metric in `scores` | Gating |
|---|---|---|
| A, C, E | `exactMatchRate`, `matchOrLowerRate`; `jaccardMean`/`jaccardMin` over list fields | Always. For E, only `supported` (or the thrown error) decides. `smooth` and `powerEfficient` go to `details.hostDependentDiffs`. |
| B | `hashEqualRate` (function `outputSha256`; `special` and `filterWeights` as canonical JSON on the expected keys) | Only when the host is the same architecture as the profile card. |
| render | `hashEqualRate` (`rgbaSha256`; no pixel diff yet) | Only when the host is the same model. This includes the kit 0.3.0 DOM scene fields (see below). |
| D | `mape`, `worstRelativeError`, `worstField` | Only when the host is the same model **and** the expected value is a reference measurement (`capture.reference: true`). The pilot record is non-reference, so pilot D is informational. |

- **Verdict:** `fail` if any gating field is a mismatch or missing. Otherwise `pass-host-limited` if any gating field is `lower`, else `pass`.
- **Preconditions:** each capture also carries preconditions (backends, profile switch present, browser in the record context, host GPU known). They are reported but do not change any classification.
- **Which profile ran.** For kit 0.2.1 captures the `profile-switch` precondition reports `metadata.profile` (switch, record id, SHA-256 of the profile file) in `actual`. With `--profile`, it is `ok` only if the record id and the SHA-256 equal those of the `--profile` file; the note says which differs. Older captures only show that a profile switch was present.

## Host GPU, profile and feature level in captures (kit 0.2.1)

Captures of kit 0.1.0 and 0.2.0 did not record which profile a session ran, did not record the real host GPU separately from the (relabelled) session report, and did not record the D3D11 feature level or the OS update revision. Kit 0.2.1 (`run-cdp.mjs`, capture schemaVersion 0.2.1; page measurements identical to 0.2.0) adds:

| Field | Content | Source |
|---|---|---|
| `metadata.host.gpu` | PCI vendor/device, subsystem, revision, driver version (GPUInfo format), name, D3D11 feature level, DXGI adapter list, cross-checks | `--native` on Windows: DXGI adapter enumeration (first non-software adapter) plus the display-class registry entry with the same PCI ids (`DriverVersion`; only the ids of `MatchingDeviceId` are kept), cross-checked with `vulkaninfo` and `nvidia-smi`. Without `--native`: CDP `SystemInfo.getInfo` of the session when it has no profile switch (`cdp-systeminfo-unprofiled`), or of a short preflight launch of the same browser without the profile switches (`cdp-systeminfo-preflight`). `source` says which. |
| `metadata.host.gpu.d3d11FeatureLevel` | e.g. `"12.1"` | Native: `D3D11CreateDevice` on the DXGI adapter with Chromium's level list (12_1..9_1, `CollectD3D11FeatureInfo`), from a PowerShell `Add-Type` P/Invoke (about 1.5 s; no registry value or built-in cmdlet holds the level, `dxdiag /t` is slow). CDP: `auxAttributes.dx11FeatureLevel` ("D3D 12.1"). Chromium 159 enumerates GPUInfo `d3d11_feature_level` under that key (`gpu/config/gpu_info.cc:366`); the kit 0.2.0 allow-list asked for `d3d11FeatureLevel`, which is why the pilot captures lack it. Kit 0.2.1 keeps `dx11FeatureLevel` in `systemInfo.auxAttributes`. In the 2026-12-25 run of Edge 159 (headless) it was `"Not supported"` (GPUInfo had no level when `SystemInfo.getInfo` answered), so the CDP value is a fallback only: use `--native` when the feature level matters. |
| `metadata.host.os.patch` | build, UBR, `full` (10.0.build.UBR), DisplayVersion | `--native` on Windows: `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion` |
| `metadata.profile` | switch name, `recordId` (`gpu.record`), SHA-256 of the profile file bytes (or of the `--devicelab-gpu-profile` value), format version, field count, backends | the `--switch=--devicelab-profile=<file>` argument. The path is never recorded, and the switch value in `metadata.launch.switches` becomes `<redacted: see metadata.profile>`. The schema rejects an unredacted profile switch. |

**Consumers:**

- `compare.mjs` takes the host from `metadata.host.gpu` and reports `metadata.profile` (above).
- `build-records.mjs` (R-GPULIST-EVAL) and `gpulist-eval.mjs --report` use a recorded feature level for the anchor when the anchor capture has one. Otherwise they fall back to the 12.1 architecture assumption and say so in the notes and the report header.
- `build-records.mjs` takes `identity.driverVersion` from `metadata.host.gpu`, else from `metadata.gpu` of an unprofiled capture.

**Profiles and the driver version:**

- `identity.driverVersion` is a dataset field. It is measured for the anchor record, and inferred for inferred records with rule `R-DRIVER-ANCHOR` (the anchor's driver, which every other inferred field already assumes).
- `make-profile.mjs` therefore writes it into every profile.
- The inferred `decisions.nonWebglRendererString` is built from the template with the suffix ` D3D11-<identity.driverVersion>`, not copied from the anchor string. `make-profile.mjs` rejects a profile whose string suffix differs from `identity.driverVersion`, and keeps or drops the two together under `--min-confidence`.
- Before this, inferred profiles had no driver version, so GPUInfo kept the host driver while the profile string carried the anchor's.

**Still open:**

- The feature level of a non-default adapter that Chromium might select.
- D3D12 options.
- The CheckFormatSupport table.
- A feature level for an inferred card that is not assumed equal to the anchor's.

## Test results (2026-12-25, no browser run; rerun after the kit 0.2.1 / identity.driverVersion changes, and with the reference record: rows 1r, 2r, 1p; 1r and 2r rerun after the kit 0.2.x perRange / variant-scene fix)

| Test | Input | Result |
|---|---|---|
| 1 | 5 pilot captures vs `make-profile.mjs` profile of `gpurec-nvidia-rtx-5070-ti-pilot-dev-win11`, profile only | 109/109 fields match in every capture (A 108, C 1; `identity.driverVersion` is the new field). PASS. |
| 1 | same, profile+record (214 fields) | A 145/145, C 5/5, E 5/5, B 23/23, render 5/5 in every capture. D informational: MAPE 0.1%–17.1%. The worst is `drawCallUs`, 60.7% on Edge run 011859, against a median of three runs. PASS. |
| 2 | 5 pilot captures vs profile of `gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti` | Exactly 3 gating mismatches per capture: `identity.pci` (device 0x2c02 vs 0x2c05), `identity.webgl.unmaskedRenderer` and `decisions.nonWebglRendererString`. Every other gating field matches, including the inferred `identity.driverVersion` (186 of the 207 expected values are inferred). Render is informational (different model), B is gating (same architecture), D is informational. FAIL, as expected for an unpatched browser. |
| 3 | synthetic capture: Edge 011859 with the identity fields set to the 5080 profile values and a profile switch added | A 144/144, C 5/5, E 5/5, B 23/23. PASS. The host is still detected as the RTX 5070 Ti through `native.vulkaninfo`. |
| 3b | same synthetic as kit 0.2.1: native part removed, `metadata.host.gpu` (5070 Ti) and `metadata.profile` (record and SHA-256 of the 5080 profile) added | Host detected from `metadata.host.gpu [native], D3D11 FL 12.1`; `profile-switch` reports "launched with this exact profile file". PASS. Against the 5070 Ti profile with a wrong SHA-256: `profile-switch` not met, with both reasons in the note. |
| e2e | one `run-cdp.mjs` run (kit 0.2.1): installed Edge 159.0.4402.72, headless, `--native`, `--switch=--devicelab-profile=<scratch>/p.json` (the 5070 Ti profile; stock Edge ignores the switch) | `metadata.host.gpu` native: 0x10de:0x2c05, subsystem 0x89f41043, revision 161, driver 32.0.16.2147, D3D11 FL 12.1 (vulkaninfo and nvidia-smi agree); `metadata.host.os.patch` 10.0.26300.10251 (26H2); `metadata.profile` record `gpurec-nvidia-rtx-5070-ti-pilot-dev-win11`, SHA-256 equal to the file, switch value redacted, no path in the capture. `check-capture` PASS. Compare vs the profile+record: host from `metadata.host.gpu`, `profile-switch` matched, A 145/145, C 5/5, E 5/5, B 23/23, render 4/4. PASS. |
| 1r | 3 Edge reference captures (159.0.4402.78, kit 0.2.2: `…-042113`, `-042136`, `-042151`) vs the `gpu/nvidia-rtx-5070-ti` part, now built from `gpurec-nvidia-rtx-5070-ti-reference-win11` (`nvidia-blackwell-reference.json`), profile only (171 fields) | A 143/143, C 5/5, E 5/5 in every capture, no gating issue. PASS. |
| 1r | same, profile+record or record mode (314 fields) | A 145/145, C 5/5, E 5/5; B 23/23 and render 16/16 hashes equal (gating, same model); D gating (reference), MAPE under 5%; no gating field missing. PASS. The 20 `numerics.{webgl,webgpu}.<fn>.perRange` fields are read from the kit 0.2.x function entries that carry `ranges` (compared by `outputSha256`, like the other numerics), and the 12 probe scenes `render.<scene>.<variantId>` are matched to the `layers.pixels.scenes` entry with that scene and variantId (the key `build-records.mjs` writes). `compare.mjs` and the TS port agree. |
| 2r | 3 Edge reference captures vs the `gpu/nvidia-rtx-5080` part (`gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti`, now inferred from the reference record) | Profile only, profile+record and record mode: exactly the 3 identity mismatches per capture (`identity.pci`, `identity.webgl.unmaskedRenderer`, `decisions.nonWebglRendererString`); B 23/23 hashes equal (gating, same architecture), render 16/16 informational. FAIL, as expected. |
| 1p | 5 pilot captures vs the part re-pointed at the pilot record (the part's field set with the pilot values and per-browser media keys, 173 fields; tests) | Unchanged from test 1: profile only and profile+record (214 fields) PASS. Through `devicelab compare --records nvidia-blackwell-pilot.json --record gpurec-nvidia-rtx-5070-ti-pilot-dev-win11` (part values win): Edge x3 PASS; Chrome 158 and Brave 159 fail only `media.encodingInfo` and `media.videoEncoderConfig`, because the part now carries the Edge-only reference media answers. |
| extra | profile above the host (MAX_TEXTURE_SIZE 32768, extra extension, 16x samples, alignment 64) | `lower` for each. With `--baseline`, `hostLimit.confirmed: true`. `RED_BITS` is `not-comparable` (host-kept). |
| DOM | record `gpurec-nvidia-rtx-5070-ti-reference-win11` (`nvidia-blackwell-reference.json`, 78 DOM render fields) vs the 7 reference captures (2026-12-25) | Scene capture `…-scenes-042414`: render 78/78 hashes equal and gating (same model). The six probe captures report the 78 DOM fields as `not-comparable` (`no DOM renders`). Against the pilot inputs, every non-DOM field result is byte-identical to the previous `compare.mjs`. |
| extra | profile below the host vs an unpatched capture | `mismatch` for MAX_TEXTURE_SIZE, the extension list (extra item) and `maxBufferSize`. |

The reports are deterministic: two runs give byte-identical output.

## Enforcement probes (specification for the kit; not implemented)

Comparing reported values cannot show that a limit is *enforced*. Each probe goes one step past a profile value and expects the browser to refuse it. Where useful, a positive control at the profile value must succeed, so that a refusal is not just general breakage.

- **Where the plan lives.** `compare.mjs` derives the plan from the expected fields (`planEnforcement()`) and writes it to `report.enforcement.probes`. It has 77 probes for the pilot profile.
- **What the kit needs.** A later kit (v0.3) runs the plan it is given, for example from `--probe-plan report.json` in the runner. It writes the results to `browserCapture.layers.enforcement`. `compare.mjs` already evaluates that section when present: each capture gets `enforcement.results[]` with `pass`, `fail`, `not-captured` or `not-applicable`.

**Probe format (`$defs/probe`):** `{id, layer, patch, api, call, params, expect, control?, derivedFrom, applicable?, reason?}`. `params` are computed from the profile.

**Capture result format (kit side):**

```json
"enforcement": { "probes": [
  { "id": "webgl2.tex2d-over-max", "outcome": { "kind": "gl-error", "value": "INVALID_VALUE" }, "control": { "kind": "gl-error", "value": "NO_ERROR" } },
  { "id": "webgpu.request-device-over-limit:maxBufferSize", "outcome": { "kind": "reject", "value": "OperationError" }, "control": { "kind": "resolve" } }
] }
```

**Observed outcome kinds:**

| Kind | Value |
|---|---|
| `gl-error` | `getError()` name |
| `compile-or-link-fails`, `links` | – |
| `value` | Array read back |
| `exposed` | Names still visible; empty means the probe passed |
| `reject` | `DOMException` or `TypeError` name |
| `resolve` | – |
| `validation-error`, `no-error` | From `pushErrorScope("validation")` |
| `hardware-refused`, `hardware-refused-software-works` | – |

**Matching:** `value-at-most` compares element-wise. `none-exposed` needs an empty `exposed` list. Every other kind must match exactly.

| Probe id (`:` suffix = one per item) | Patch | Action (params from the profile) | Expect | Control |
|---|---|---|---|---|
| `webgl2.tex2d-over-max` | 0005 | `texImage2D` with width `MAX_TEXTURE_SIZE+1`, height 1 | `INVALID_VALUE` | width = max |
| `webgl2.cubemap-over-max` | 0005 | cube face of `MAX_CUBE_MAP_TEXTURE_SIZE+1` square | `INVALID_VALUE` | none (a control at the profile value would allocate GiBs) |
| `webgl2.tex3d-over-max`, `webgl2.array-layers-over-max` | 0005 | `texImage3D` one past `MAX_3D_TEXTURE_SIZE` / `MAX_ARRAY_TEXTURE_LAYERS` | `INVALID_VALUE` | at max |
| `webgl2.renderbuffer-over-max` | 0005 | `renderbufferStorage(RGBA8, MAX_RENDERBUFFER_SIZE+1, 1)` | `INVALID_VALUE` | at max |
| `webgl2.renderbuffer-samples-over-max:<FORMAT>` | 0005 | `renderbufferStorageMultisample` with max(profile counts)+1 (1 for an empty list) | `INVALID_OPERATION` | at the profile max |
| `webgl2.draw-buffers-over-max`, `webgl2.color-attachment-over-max`, `webgl2.vertex-attrib-over-max` | 0005 | `drawBuffers` length max+1; `COLOR_ATTACHMENT0+max`; `vertexAttribPointer(max)` | `INVALID_VALUE` / `INVALID_ENUM` / `INVALID_VALUE` | max−1 or max |
| `webgl2.{vertex,fragment}-uniform-vectors-over-max`, `webgl2.varying-vectors-over-max`, `webgl2.texture-units-over-max`, `webgl2.uniform-block-size-over-max` | 0005 (ANGLE translator reads the clamped caps) | shader that declares one past the limit, used dynamically | `compile-or-link-fails` | half the limit (packing-safe), or the limit for samplers |
| `webgl2.viewport-clamped` | 0005 | `viewport` 1024 past `MAX_VIEWPORT_DIMS`, read `VIEWPORT` | `value-at-most` profile dims | – |
| `webgl1.extensions-hidden`, `webgl2.extensions-hidden` | 0002 | for each hidden name: `getExtension` returns `null`, not listed in `getSupportedExtensions` | `none-exposed` | – |
| `webgpu.request-device-over-limit:<limit>` | 0006+0007 | `requestDevice({requiredLimits: {limit: profile+1}})`; for `min*` alignments, profile/2 | `reject OperationError` | `requiredLimits` = profile value resolves |
| `webgpu.features-hidden` | 0006+0007 | for each hidden name: `adapter.features.has` is false, and `requestDevice({requiredFeatures:[name]})` rejects with `TypeError` | `none-exposed` | – |
| `webgpu.texture-2d-over-max`, `webgpu.texture-3d-over-max` | 0006+0007 | device at the profile limit, `createTexture` one texel past it | `validation-error` | at the limit |
| `webgpu.buffer-over-max` | 0006+0007 | `createBuffer(maxBufferSize+4)` (nothing is allocated) | `validation-error` | none |
| `webgpu.bind-groups-over-max`, `webgpu.workgroup-size-x-over-max`, `webgpu.workgroup-invocations-over-max` | 0006+0007 | pipeline layout or compute pipeline one past the limit | `validation-error` | at the limit |
| `media.hwdecode-removed-codec` | 0008 | for each codec the host decodes in hardware but `media.hwDecode` lacks: `isConfigSupported` is false with `prefer-hardware` and true with `prefer-software`, and a synthetic clip still decodes | `hardware-refused-software-works` | – |
| `media.hwdecode-over-max-size` | 0008 | coded size 16 px past `maxWidth`/`maxHeight` with `prefer-hardware` | `hardware-refused` | – |

**Kit notes:**

- **Hidden names.** Without a baseline, the kit computes them as its own name table (Blink's WebGL extension names; every `GPUFeatureName`) minus the profile list.
- **Unenforced values.** Shader precision formats and identity strings are reported only, so they have no probe. The media probes stay `not-applicable` until profiles carry `media.hwDecode`.
- **Checking the probes.** Run every probe on stock Chrome first: each expectation is the standard browser behaviour at the host's own limits.
