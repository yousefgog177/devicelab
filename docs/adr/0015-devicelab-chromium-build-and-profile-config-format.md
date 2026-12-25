# ADR 0015: The devicelab Chromium build and its profile config format

- Status: accepted (owner, 2026-12-25; drafted the same day). Open questions inside take their recommended options
- Records: which sources of truth inside Chromium read the profile, how the build is made, and the format of the config file the build reads (plans/02-architecture.md "ADRs", row 15).
- Scope: this ADR covers the device-profile hooks: GPU identity, capabilities, decisions and media decode. The plans/04 §5.2 item about automation indicators is outside this ADR and is neither designed nor evaluated here, consistent with research/gpu-dataset/chromium-patches/PLAN.md "Scope" and §6.

## Context

- **Plan.** plans/04-full-engine.md §5:
  - §5.1: a Chromium build at every Chrome version that reads a profile config and returns each value from its source of truth, in every realm;
  - §5.2: hook architecture: system info, display, GPU info, GPU limits, font, native theme and identity hooks, reading `--devicelab-profile=/session/profile.devicelab.json`;
  - §5.3: build infrastructure: official build, remote execution, six platforms, a rebase bot, artifacts published to the browser cache;
  - §5.5: acceptance: probe matches 100% of hooked fields; WPT results equal to stock; the patch series applies to every new tag within 24 hours.
- **Research.**
  - research/gpu-identity-options.md §5.7 and §8 (the `native` tier) and Part II §12 (option A1: build hooks that enforce lowered limits).
  - research/gpu-dataset/chromium-patches/PLAN.md:
    - pins;
    - §2 architecture and §2.1 plumbing decisions;
    - §2.2 the lower-only rule (ADR 8);
    - §2.3 the dataset fields read;
    - §3 the verified source map;
    - §4 patches 0001–0008;
    - §5 planned patches;
    - §6 what is left out;
    - §7 the test plan;
    - §9 what was verified.
  - research/gpu-dataset/chromium-patches/README.md: patch status, how to apply, open questions.
  - research/gpu-dataset/chromium-patches/make-profile.mjs: builds the `gpu` slice from a dataset record.
  - research/gpu-dataset/chromium-patches/profile.example.devicelab.json: the RTX 5070 Ti pilot, 108 fields, about 10.9 KB as a switch value.
- **Local build facts** (read-only for this draft; nothing under `C:\src` was run or changed):

| Item | Value | Source |
|---|---|---|
| Chromium | 159.0.8154.112, commit `320e043c27115e490236803d38a3bac84239eff5`, at `C:\src\chromium\src` | chromium-patches/PLAN.md pins; `C:\src\scripts\sync.cmd` |
| ANGLE / Dawn | `a7c669049dfa4981aa817c3132148d7e765645e2` / `0538bada48babf48af3401c0a34706536fd46a3d` | chromium-patches/PLAN.md pins |
| Sync | `gclient sync --revision src@320e043c… --no-history --nohooks -D --jobs 8`, then `gclient runhooks`. A guard stops any fetch announcing more than 3,000,000 objects (the single-commit source was one 1.47 GB pack) | `C:\src\scripts\sync.cmd`, `guard.ps1` |
| Environment | `DEPOT_TOOLS_WIN_TOOLCHAIN=0` (local Visual Studio, not Google's packaged toolchain); `GIT_CONFIG_GLOBAL=C:\src\chromium.gitconfig` (the user's git config is untouched); `C:\src\depot_tools` prepended to `PATH` | `C:\src\scripts\env.cmd` |
| Toolchain | Visual Studio 2026 18.13.2 (under `C:\Program Files\Microsoft Visual Studio\18`), Windows SDK 10.0.28000 | build host notes; `C:\src\scripts\vs-status.ps1` |
| GN args | `is_debug=false`, `is_component_build=false`, `is_official_build=false`, `symbol_level=0`, `blink_symbol_level=0`, `v8_symbol_level=0`, `dcheck_always_on=false`, `proprietary_codecs=true`, `ffmpeg_branding="Chrome"`, `target_cpu="x64"`, `use_remoteexec=false`, `use_siso=true`. The file's comment reads "development build; not the official LTO/PGO release config" | `C:\src\chromium\src\out\Release\args.gn` |
| Build | `autoninja -C out\Release -j %BUILD_JOBS% chrome` (default 16 jobs), started at below-normal priority in a minimised window, resumable after a stop (stale Siso locks are removed), logged to `C:\src\logs\build.log`, with progress from `siso ps` | `C:\src\scripts\build.cmd`, `build-start.cmd`, `build-status.ps1` |

- **Code in this repository.**
  - `@devicelab/schema` and `@devicelab/rules` accept `browser.name: "devicelab-chromium"` (`packages/schema/src/sections.ts`, `packages/rules/src/types.ts`).
  - `@devicelab/full` does not: `BrowserName` in `packages/full/src/types.ts` has no `devicelab-chromium`, and `packages/full/src/session/config-writer.ts` writes Preferences, Local State and policies but no profile config.

## Decision

### 1. Sources of truth: the hook replaces the platform query at its origin
Each hook changes the place Chromium itself reads a value from, so every consumer, realm, worker and the browser UI see the same value, and enforcement follows from Chromium's own validation (ADR 8 §3). The drafted series (chromium-patches/PLAN.md §4) covers the GPU and media rows:

| Surface | Source of truth hooked | Patch | Reports / enforces |
|---|---|---|---|
| Profile plumbing | Browser process: `GpuDataManagerImplPrivate` constructor. Forwarded to the GPU process through `kSwitchNames` | 0001 | – |
| GPUInfo identity and Chromium decisions | A **copy** of `GPUInfo` inside `ComputeGpuFeatureInfo`, so the software rendering list, the driver-bug list and the feature status are evaluated with the profile's identity. The browser's `GPUInfo` is relabelled for chrome://gpu, `SystemInfo` and renderers. LUIDs and the GPU process's own `gpu_info_` stay real | 0002 | Decisions: native evaluation. WebGL extensions: hidden and enforced |
| WebGL identity strings | ANGLE `Display` vendor and renderer strings, through a private EGL attribute (`0x6AFC`) | 0003 + 0004 | Reports. Applied only when the profile backend equals the running ANGLE backend |
| WebGL caps | ANGLE `Context::initCaps` / `updateCaps`, lower-only | 0005 | Reports and enforces. Precision formats are reported only |
| WebGPU adapter | Dawn `AdapterBase`, through `Adapter::SetProfileOverride`: info, limits after tiering, hidden web features. Applied before the WebGPU adapter blocklist | 0006 + 0007 | Reports and enforces limits and features. Identity is reported |
| Hardware video decode (Windows) | `D3DVideoDecoder::GetSupportedVideoDecoderConfigs`, intersected with the profile | 0008 | Reports and enforces (removed codecs fall back to software decode) |

**Not designed yet:**
- plans/04 §5.2's system-info hook (`base::SysInfo`), display hook (`display::Screen`), font hook (Skia font manager), native-theme hook (`ui::NativeTheme`) and the user-agent / client-hints defaults hook;
- chromium-patches/PLAN.md §5: 0009 GPUInfo video lists and encode, 0010 Linux VA-API, 0011 multi-GPU, 0012 WGSL language features.

Each one gets a row in this table when it is drafted, with the same rule: hook at the origin, enforce where Chromium enforces, never report above what executes.

### 2. The config format (`profile.devicelab.json`, version 1)

```json
{
  "devicelabProfile": 1,
  "gpu": {
    "record": "gpurec-nvidia-rtx-5070-ti-pilot-dev-win11",
    "backends": { "webgl": "d3d11", "webgpu": "d3d12" },
    "fields": {
      "identity.pci": { "vendor": "0x10de", "device": "0x2c05" },
      "identity.webgl.unmaskedRenderer": "ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "webgl2.params.MAX_TEXTURE_SIZE": 16384,
      "webgpu.limits.maxBufferSize": 4294967296,
      "webgpu.features": ["texture-compression-bc", "…"]
    }
  }
}
```

- **Top level.** `devicelabProfile` is an integer format version. A build rejects a version it does not know. Every hook group gets one optional top-level section. `gpu` is the only one defined, and the other names are reserved for the hooks in §1 as they are designed.
- **The `gpu` section.**
  - `record` names the GPU dataset record the values came from, for traceability.
  - `backends` names the ANGLE and Dawn backends the values were captured on. Backend-templated strings apply only when they match the running backend (chromium-patches/PLAN.md §2.2).
  - `fields` is a flat map from **GPU dataset field path** to the record's plain value. Only the prefixes the hooks read are allowed: `identity.`, `decisions.nonWebglRendererString`, `webgl1.extensions`, `webgl2.extensions`, `webgl1.params.`, `webgl2.params.`, `webgl2.precision`, `webgl2.renderbufferSampleCounts`, `webgpu.adapterInfo.`, `webgpu.limits.`, `webgpu.features` and `media.hwDecode`. This is `kForwardedPrefixes` in patch 0001 and `PREFIXES` in `make-profile.mjs`.
  - `webgl1.params.*` appears only where `webgl2.params.*` has no value.
  - A key that is absent keeps the host's value.
- **Delivery.**
  - The launcher writes the file into the session root and passes `--devicelab-profile=<path>`.
  - The browser process reads it once and forwards only the hook keys to the GPU process as `--devicelab-gpu-profile=<base64 of compact JSON>`.
  - The launcher may pass `--devicelab-gpu-profile` directly. That is the fallback if a blocking file read is not allowed in the constructor (chromium-patches/README.md open question 6).
  - The encoded switch is capped at 16 KiB in code; the pilot uses about 10.9 KB.
- **Producer.**
  - Today: `make-profile.mjs`, from a dataset record (a research tool).
  - Target: `@devicelab/full`'s config writer, from the **resolved profile** (ADR 2), with this mapping:

| Resolved profile path | Config `fields` key |
|---|---|
| `gpu.pci` | `identity.pci` |
| `gpu.identity.webgl.chromium.<backend>.unmaskedVendor` / `.unmaskedRenderer` | `identity.webgl.unmaskedVendor` / `.unmaskedRenderer` |
| `gpu.decisions.<backend>.nonWebglRendererString` | `decisions.nonWebglRendererString` |
| `gpu.webgl.<backend>.<GL_ENUM>`, `.extensions` | `webgl1.params.<GL_ENUM>`, `webgl1.extensions` |
| `gpu.webgl2.<backend>.<GL_ENUM>`, `.extensions`, `.precision`, `.renderbufferSampleCounts` | `webgl2.params.<GL_ENUM>`, `webgl2.extensions`, `webgl2.precision`, `webgl2.renderbufferSampleCounts` |
| `gpu.webgpu.chromium.adapterInfo.*`, `.limits.*`, `.features` | `webgpu.adapterInfo.*`, `webgpu.limits.*`, `webgpu.features` |
| (none yet) | `identity.driverVersion`, `identity.pci.subSys`, `identity.pci.revision`, `identity.adapterDescription`, `media.hwDecode`: proposed dataset fields (chromium-patches/README.md open question 2) |

  - `<backend>` is the profile's `gpu.backend`, which must equal `backends.webgl`.
- **Schema ownership.** The JSON Schema of this file lives in `@devicelab/schema`, exported like the profile schema (ADR 1). Patch 0001's unit test parses the example file, so the C++ parser and the schema cannot drift silently.

### 3. How the build is made, now and later
- **Now (development).** One Windows x64 build on the dev host, from the pins and GN args above. It is not an official build: no LTO or PGO, no remote execution. Patches are applied by hand, in order, with `git apply` in `src` and `git -C third_party/angle|dawn apply` in the two sub-repositories (chromium-patches/README.md).
- **Later (plans/04 §5.3).** The patch series moves to `packages/chromium/patches/`, with one subdirectory per repository (`src`, `angle`, `dawn`). It is built with the official configuration, and a bot rebases it onto every stable tag.
- **Until then, this ADR records the deviations:**
  - `is_official_build=false` (plan: true);
  - `use_remoteexec=false` (plan: true);
  - no `chrome_pgo_phase` (plan: 2);
  - Windows x64 only (plan: six platforms);
  - no rebase bot.

### 4. Identity of the build in devicelab
- **Browser name and version.** The build is the browser `devicelab-chromium`, versioned by its Chromium tag (`159.0.8154.112`).
- **Cache.** It enters the browser cache (ADR 3) with **build provenance** in place of a vendor digest: the source commit, the ANGLE and Dawn revisions, the SHA-256 of each patch, the SHA-256 of `args.gn`, and the toolchain versions. The archive SHA-256 is recorded in the lockfile on first registration.
- **Report.** It reports `engine.browser.build: "devicelab-chromium"`. Hooked values use `mechanism: native-hook`, `mechanismDetail: "devicelab-chromium:<hook>"` (ADR 10).
- **Branding.** `is_chrome_branded` is not set, so this is a Chromium-branded build. Features that exist only in Chrome-branded builds are absent (for example the PlayReady path noted in research/decisions.md D-014), and their report entries are `unsupported`.

## Alternatives considered
- **A `GpuPreferences` mojom field instead of a switch.** It is typed and has no size limit, but it touches `gpu_preferences.h`, the mojom, its traits and their test. Rejected for rebase cost (chromium-patches/PLAN.md §2.1); reconsider if the config grows past the switch cap.
- **A read-only shared-memory region, or gzip, for delivery.** Kept for later (README.md open question 7). The pilot fits under the cap.
- **ANGLE's existing `ANGLE_GL_RENDERER` / `ANGLE_GL_VENDOR` environment overrides.** These set one string for every context, cannot separate the WebGL and non-WebGL forms, and carry no caps (PLAN.md §2.1). They are not a substitute for 0003 to 0005.
- **Profile-schema paths as config keys.** The C++ hooks would track the profile schema's backend-keyed layout (`gpu.webgl2.d3d11.*`) as it changes. Dataset paths are already the keys the capture kit diffs and the hooks test against, and the launcher does the mapping in TypeScript, where it is cheap to change.
- **The official build configuration now.** It needs the release PGO profiles and LTO links, which are long on a single 16-job machine; plans/04 §5.3 assumes about 1,000 remote cores. Deferred. The development build is enough to verify the hooks' reported and enforced values (§5.5, first criterion).

## Consequences
- **Performance.** Performance measurements on the development build do not represent official Chrome, because PGO and LTO are missing. The build must not feed GPU or CPU performance calibration (plans/07) until it is built with the official configuration.
- **`@devicelab/full` work needed:**
  - add `devicelab-chromium` to `BrowserName`, with a cache source of kind `devicelab-build`;
  - write `profile.devicelab.json` in the config writer, using the §2 mapping;
  - pass `--devicelab-profile`;
  - plan GPU entries for this browser as `native-hook`, expected `exact` where profile ≤ host and `approximate` / `host-limited` otherwise.
- **Rebase cost.** Every milestone pays it at the hot spots listed per patch (chromium-patches/PLAN.md §4): `ComputeGpuFeatureInfo`, ANGLE `initCaps` and `Display.cpp`, Dawn `Adapter.cpp`, and `RequestAdapterImpl`. The 24-hour rebase target of plans/04 §5.5 needs the bot of §3.
- **Rebuild cost.** Applying the series dirties widely included headers (`gpu/config`, ANGLE `Display.h`, `DawnNative.h`), so the first build after applying it is a large incremental rebuild (README.md).
- **Unverified as code.** The drafts have not been compiled. Until a build with the series runs the capture kit, every hooked field stays expected-only in reports.

## Open questions
1. **Official configuration.** When to move to the official configuration (`is_official_build=true`, PGO, LTO), and on what infrastructure: a remote-execution cluster as in plans/04, rented build machines, or accept the development build for functional tests only?
2. **Platforms.** Which platforms after Windows x64, and in what order? The Linux notes in chromium-patches/PLAN.md §8 say 0002 to 0007 are mostly platform-neutral, but 0008's media hook is Windows-only (0010 covers VA-API).
3. **Patch home.** Move the series from `research/gpu-dataset/chromium-patches/` to `packages/chromium/patches/` now, or after the first successful compile?
4. **Applied-keys feedback.** How does the launcher learn which config keys a build actually applied? A log line exists today ("GPU profile loaded, 108 fields"). A structured answer, such as an output file or a field in `SystemInfo.getInfo`, would let the report mark unapplied keys `not-applied` rather than guess.
5. **Next hook group.** System info, display, fonts, native theme or UA defaults? Each needs a dataset or harvest source before its config section can be defined.
6. **Codec redistribution.** `proprietary_codecs=true` with `ffmpeg_branding="Chrome"` builds the H.264 and other patent-encumbered decoders into FFmpeg. Before any artifact leaves the dev host, the owner needs a licensing decision on distributing it, or a codec-free variant.
7. **Artifact signing.** Should built artifacts be code-signed (Authenticode), so ADR 3's signature check can pass, or is build provenance plus the digest enough?
8. **Carried over from chromium-patches/README.md:** the cross-vendor workaround policy (1), the new dataset fields (2), WARP plus identity (4), the sync channel path (5), the blocking file read (6), the switch size (7), the confidence floor (8), and upstreaming the private EGL token and Dawn API versus keeping a permanent patch queue (9).
