# chromium-patches: devicelab native-tier GPU hooks (draft)

These are draft patches that make the devicelab Chromium build report a profile GPU's identity, capabilities, limits and decode support from inside Chromium, ANGLE and Dawn. Where the browser enforces a value, the patches enforce it too (lower-only).

- Scope: test-emulation fidelity only.
- Design, verified line numbers, risks and per-hook tests are in [PLAN.md](PLAN.md).
- Pins: Chromium 159.0.8154.112 (`320e043c`), ANGLE `a7c66904`, Dawn `0538bada`.

## What is here

| File | Status |
|---|---|
| `0001-chromium-devicelab-gpu-profile-plumbing.patch` | Drafted. Adds the `--devicelab-profile` and `--devicelab-gpu-profile` switches and `gpu::DeviceLabGpuProfile` with a unit test, the browser loader, and the copy to the GPU process through `kSwitchNames`. |
| `0002-chromium-gpuinfo-decisions-webgl-extensions.patch` | Drafted. Profile identity for the blocklist, workaround and feature-status decisions, and for chrome://gpu and SystemInfo. WebGL extensions the profile lacks are hidden. |
| `0003-angle-profile-attribute-and-identity.patch` | Drafted (ANGLE repo). Adds an EGL attribute; `GL_VENDOR` and `GL_RENDERER` come from the profile. |
| `0004-chromium-pass-angle-profile-attribs.patch` | Drafted. `ui/gl` passes the attribute: identity only when the backend matches, caps always. |
| `0005-angle-caps-clamp.patch` | Drafted (ANGLE repo). Lower-only clamp of WebGL caps and sample counts; precision formats reported only. |
| `0006-dawn-adapter-profile-override.patch` | Drafted (Dawn repo). Adds `Adapter::SetProfileOverride`: adapter info, limits clamped after tiering, hidden web features. |
| `0007-chromium-webgpu-adapter-profile.patch` | Drafted. The WebGPU decoder applies the Dawn override before the adapter blocklist. |
| `0008-chromium-media-d3d-decode-table.patch` | Drafted. Windows hardware decode configs are intersected with the profile's `media.hwDecode`. |
| `0009-chromium-hide-profile-extensions-from-workaround-list.patch` | Applied and built. chrome://gpu and SystemInfo.getInfo no longer list a `disabled_webgl_extension_<name>` entry for an extension 0002 hides only because the profile card lacks it, unless the profile's `decisions.driverBugWorkarounds` has that entry. Same rule in `GpuBenchmarking::GetGpuDriverBugWorkarounds`. Requires the regenerated 0001, which forwards `decisions.driverBugWorkarounds`. |
| later | Planned only (PLAN.md §5, numbered 0009–0012 there; renumber when drafted): GPUInfo video and encode lists, Linux VA-API, multi-GPU profiles, WGSL language features. |
| `make-profile.mjs` | Builds the `gpu` slice of a profile file from a dataset record. |
| `profile.example.devicelab.json` | Built from the RTX 5070 Ti pilot record: 109 fields, about 10.9 KB as a switch value. Kept as built before `decisions.driverBugWorkarounds` was added, because the `packages/validate` kit 0.2.1 test fixture pins its SHA-256. `make-profile.mjs` now writes that field too: 110 fields, about 11.3 KB. |

**Status of the drafts:**

- None of the patches is compiled. Every place the author was unsure of is marked `TODO(devicelab)`.
- Each patch was checked with `git apply --check` and `git apply`, in order, against scratch copies of the pinned files, and reproduces the intended sources. It also applies to a CRLF copy and keeps the CRLF line endings, which matches this checkout's `core.autocrlf=true`.
- About 1,460 lines are added in total.

## How to apply and test (after the running build finishes)

Do not touch `C:\src` while `out\Release` is building. Applying these patches dirties widely included headers (`gpu/config`, ANGLE `Display.h`, `DawnNative.h`), so the next build is a large incremental rebuild.

```bat
cd /d C:\src\chromium\src
set P=C:\Users\PC\Desktop\tmp\envbuild\research\gpu-dataset\chromium-patches

rem optional: work on branches so the patches can be dropped with one command
git checkout -b envbuild-gpu
git -C third_party/angle checkout -b envbuild-gpu
git -C third_party/dawn checkout -b envbuild-gpu

rem 1. check and apply in order. 0002 and 0005 edit files that 0001 and 0003
rem    create or change, so each check must run after the previous patch is applied.
git apply --check %P%\0001-chromium-devicelab-gpu-profile-plumbing.patch && git apply %P%\0001-chromium-devicelab-gpu-profile-plumbing.patch
git apply --check %P%\0002-chromium-gpuinfo-decisions-webgl-extensions.patch && git apply %P%\0002-chromium-gpuinfo-decisions-webgl-extensions.patch
git -C third_party/angle apply --check %P%\0003-angle-profile-attribute-and-identity.patch && git -C third_party/angle apply %P%\0003-angle-profile-attribute-and-identity.patch
git apply --check %P%\0004-chromium-pass-angle-profile-attribs.patch && git apply %P%\0004-chromium-pass-angle-profile-attribs.patch
git -C third_party/angle apply --check %P%\0005-angle-caps-clamp.patch && git -C third_party/angle apply %P%\0005-angle-caps-clamp.patch
git -C third_party/dawn apply --check %P%\0006-dawn-adapter-profile-override.patch && git -C third_party/dawn apply %P%\0006-dawn-adapter-profile-override.patch
git apply --check %P%\0007-chromium-webgpu-adapter-profile.patch && git apply %P%\0007-chromium-webgpu-adapter-profile.patch
git apply --check %P%\0008-chromium-media-d3d-decode-table.patch && git apply %P%\0008-chromium-media-d3d-decode-table.patch
git apply --check %P%\0009-chromium-hide-profile-extensions-from-workaround-list.patch && git apply %P%\0009-chromium-hide-profile-extensions-from-workaround-list.patch

rem 2. regenerate and build incrementally (args.gn unchanged)
gn gen out\Release
autoninja -C out\Release chrome gpu_unittests
out\Release\gpu_unittests.exe --gtest_filter=DeviceLabGpuProfileTest.*
```

ANGLE and Dawn are separate git repositories under `src`, so their patches use repo-relative paths and are applied with `git -C`. Whether a plain `git apply` from `src` could reach files inside them was not tested.

**To test one step at a time,** apply up to a step, build, test, then continue:

| Step | Patches | Testable alone? |
|---|---|---|
| 1 | 0001 | Yes |
| 2 | 0002 | Yes |
| 3 | 0003 + 0004 | As a pair |
| 4 | 0005 | Yes (after step 3) |
| 5 | 0006 + 0007 | As a pair |
| 6 | 0008 | Yes |

**Capture with the capture kit:**

```bash
cd /c/Users/PC/Desktop/tmp/envbuild
node research/gpu-dataset/chromium-patches/make-profile.mjs \
  --records research/gpu-dataset/records/nvidia-blackwell-pilot.json \
  --id gpurec-nvidia-rtx-5070-ti-pilot-dev-win11 --out "$TEMP/p.json"
# baseline (same build, no profile) and profiled runs
node research/gpu-dataset/capture-kit/run-cdp.mjs --exe C:/src/chromium/src/out/Release/chrome.exe --browser chromium --serve
node research/gpu-dataset/capture-kit/run-cdp.mjs --exe C:/src/chromium/src/out/Release/chrome.exe --browser chromium --serve \
  --switch=--devicelab-profile="$TEMP/p.json" --switch=--enable-logging=stderr --switch=--v=1
```

**What each run shows:**

- Profiling the host's own card, as above, should change nothing visible except the GPUInfo driver and identity fields that are already equal. It is a no-regression check.
- For real effects, use a lowered or cross-vendor synthetic profile (PLAN.md §4 test lines), or an inferred record such as `gpurec-nvidia-rtx-5060-ti-inferred-from-rtx-5070-ti` with `--min-confidence 0.5`.
- Decision checks compare against the stock in-process oracle: `--in-process-gpu --gpu-vendor-id=<dec> --gpu-device-id=<dec> --gpu-driver-version=<ver>`.

## Open questions

1. **Workaround policy across vendors (0002).** With a cross-vendor profile, the host runs the profile vendor's driver-bug workarounds and loses its own. Should the launcher always re-add a curated list of host-vendor workarounds that are needed for stability, through the existing per-workaround switches? If so, who curates the list per milestone?
2. **Dataset fields to add.** `identity.driverVersion` now exists (added 2026-12-25: measured for the anchor, rule `R-DRIVER-ANCHOR` for inferred cards). Still missing: `identity.pci.subSys` and `identity.pci.revision`, `identity.adapterDescription`, and `media.hwDecode` (with maximum sizes, from vendor matrices). Until they exist, the other hooks keep host values.
3. **ANGLE's existing `ANGLE_GL_RENDERER` / `ANGLE_GL_VENDOR` environment overrides** (`Display.cpp:2786-2794`, `Context.cpp:3684-3688`, read in source, not run).
   - If Chrome's GPU process inherits the environment on Windows, stock builds already allow a native override of the unmasked WebGL strings: one string for all contexts, and no caps.
   - That would qualify the identity study's statement that no stock mechanism changes the strings at their source on Windows (§1, item 3).
   - This needs a probe on stock Chrome and Edge 159.
4. **WARP and deterministic-software sessions.** 0004 applies identity strings on WARP (same D3D11 platform type), while 0002 leaves GPUInfo and decisions on the software path. Is that the intended "WARP plus identity" baseline (identity study §5.6, §8), or should identity be suppressed on software devices too?
5. **Sync channel path.** `GpuHostImpl::OnChannelEstablished` gives renderers the GPU process's raw GPUInfo in sync mode (`gpu_host_impl.cc:628-631`). Does any renderer consumer read identity from it in the configurations devicelab uses?
6. **Blocking file read** in the `GpuDataManagerImplPrivate` constructor at 159. If it is disallowed, should the launcher always pass `--devicelab-gpu-profile` directly?
7. **Switch size.** About 10.9 KB for the pilot, with a 16 KiB cap in code. Is a shared-memory handoff worth it now, or only when profiles grow (multi-GPU, media tables)?
8. **Confidence floor.** Which provenance and confidence may feed the native tier? This is phase0-plan §8 question 8; `make-profile.mjs --min-confidence` implements the mechanism, not the policy.
9. **Upstreamability.** The EGL token `0x6AFC` and the Dawn native API are private. Keep them as a permanent patch queue, which is a rebase cost every milestone (PLAN.md §4 hot spots), or propose generic upstream hooks for test emulation?

## Rename to devicelab (2026-12-25)

The project was renamed from envbuild to devicelab. **The browser-side names keep the old prefix.** The owner decided not to rebuild just for the name (2026-12-26). So the patch files are exactly what `C:\src\chromium` was built with, and devicelab passes `--envbuild-profile` / `--envbuild-gpu-profile`.
- **Where the names are set:** `CHROMIUM_PROFILE_SWITCH` and `CHROMIUM_GPU_PROFILE_SWITCH` in `packages/graphics/src/mechanisms.ts`. Rename them together with the patches at the next real rebuild.
- **The profile file's key:** the browser doesn't read it, so new files use `devicelabProfile`. The capture kit, the capture schema, `compare.mjs`, `build-records.mjs` and `@devicelab/validate` accept both names, for the key and for the switches.
- **`legacy/profile.example.envbuild.json`:** holds the exact bytes the kit 0.2.1 captures were launched with, so their recorded SHA-256 still matches.
