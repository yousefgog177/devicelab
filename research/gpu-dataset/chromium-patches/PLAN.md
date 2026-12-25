# devicelab Chromium build: native-tier GPU hooks, patch plan

Date: 2026-12-25. Status: draft for the owner. Nothing here has been applied or compiled.

**Pins.**

| Repository | Revision | Checked-out path |
|---|---|---|
| chromium/src | `320e043c27115e490236803d38a3bac84239eff5` (159.0.8154.112, `chrome/VERSION` checked) | `C:\src\chromium\src` |
| ANGLE | `a7c669049dfa4981aa817c3132148d7e765645e2` | `third_party/angle` |
| Dawn | `0538bada48babf48af3401c0a34706536fd46a3d` | `third_party/dawn` |

**Scope.** These hooks give test-emulation fidelity for device profiles. They make the devicelab Chromium build report a profile's GPU identity, capabilities, limits and decode support from the places Chromium itself gets them. Where the browser enforces a value, the hook enforces it too. The series contains no hook whose only purpose is to hide automation or to defeat bot, fraud or fingerprinting detection.

- plans/04 §5.2 also describes removing `navigator.webdriver` and the automation infobar. That item is out of scope here and is neither designed nor evaluated.
- Some hooks are left out because they would report values the host GPU cannot back, which breaks PLAN principle 4, not because of scope. They are listed in §6.

**Inputs read.**

- `research/gpu-identity-options.md` Part I §4, §5.7 and §8, and Part II §11, §12, §15 and §16.
- `plans/04-full-engine.md` §5 and `plans/06-graphics.md` Part B.
- `research/gpu-dataset/phase0-plan.md`.
- `research/schemas/gpu-dataset-record.schema.json`.
- `research/gpu-dataset/records/nvidia-blackwell-pilot.json`.

**Verification labels.**

- **verified**: read at this checkout. Line numbers are those of the unpatched tree.
- **unverified**: inferred, not read, or needs a run. Every patch is unverified as code: none has been compiled. Each one does apply cleanly with `git apply` to copies of the pinned files (§9).

---

## 1. Summary

| # | Patch file | Repo | Layer | Reports / enforces | Added lines |
|---|---|---|---|---|---|
| 0001 | `0001-chromium-devicelab-gpu-profile-plumbing.patch` | src | plumbing | – | 367 (incl. 60 test) |
| 0002 | `0002-chromium-gpuinfo-decisions-webgl-extensions.patch` | src | C, A | decisions: native evaluation; WebGL extensions: hidden and enforced | 216 |
| 0003 | `0003-angle-profile-attribute-and-identity.patch` | ANGLE | A | reports (identity strings) | 53 |
| 0004 | `0004-chromium-pass-angle-profile-attribs.patch` | src | plumbing (A) | – | 279 |
| 0005 | `0005-angle-caps-clamp.patch` | ANGLE | A | reports **and enforces** (lower only); precision reported only | 198 |
| 0006 | `0006-dawn-adapter-profile-override.patch` | Dawn | A, C | reports **and enforces** limits and features (lower only); identity reported | 148 |
| 0007 | `0007-chromium-webgpu-adapter-profile.patch` | src | plumbing (A, C) | – | 118 |
| 0008 | `0008-chromium-media-d3d-decode-table.patch` | src | E | reports **and enforces** (the hardware decoder is not used for removed codecs) | 80 |
| 0009+ | planned only (§5) | src | E, C | – | est. 200–400 |

- **Total drafted:** about 1,460 added lines, including comments and one unit test. This is inside the 800–1,500 estimate of identity study §5.7; the estimate does not include the planned hooks.
- **Order.** Every patch builds on the ones before it. Each pair of a backend patch and its embedder patch (0003+0004, 0006+0007) can be tested on its own.
  - 0003 and 0006 change nothing until their embedder patch (0004, 0007) passes data.
  - 0005 needs 0003 (it reads `DisplayState::devicelabProfile`). It gets its data from 0004, which already forwards the caps keys.

---

## 2. Architecture

```text
 devicelab launcher
   profile.devicelab.json   {"gpu": {"record", "backends", "fields": {<dataset path>: <value>}}}
   built from a dataset record by make-profile.mjs (this folder)
        |  --devicelab-profile=<path>   (or --devicelab-gpu-profile=<base64> directly)
        v
 browser process
   GpuDataManagerImplPrivate ctor (before threads)            [0001]
     gpu::DeviceLabGpuProfile::LoadIntoCommandLine()
       read + parse + keep only hook keys -> --devicelab-gpu-profile=<base64 JSON>
   GpuDataManagerImplPrivate::UpdateGpuInfo()                 [0002]
     ApplyIdentityToGPUInfo(&gpu_info_)  -> chrome://gpu, SystemInfo.getInfo, renderer channel GPUInfo
        |  kSwitchNames (gpu_process_host.cc)                 [0001]
        v
 GPU process (also an in-process GPU thread, which reads the browser command line)
   DeviceLabGpuProfile::GetForCurrentProcess()  (parsed once)
   ComputeGpuFeatureInfo(): lists evaluated on a relabelled copy   [0002]  layer C
     + disabled_webgl_extensions (WebGL names not in the profile)  [0002]  layer A
   ui/gl GetPlatformANGLEDisplay(): EGL_PLATFORM_ANGLE_DEVICELAB_PROFILE_ANGLEX
     = {"vendor=..", "renderer.webgl=..", "renderer.full=..", "cap.X=n",
        "samples.0x8058=8,4,2,1", "precision.VERTEX_SHADER.HIGH_FLOAT=127,127,23", nullptr} [0004]
       ANGLE Display: identity strings                                   [0003]  layer A
       ANGLE Context::initCaps / updateCaps: clamp (lower only)          [0005]  layer A
   WebGPUDecoderImpl::RequestAdapterImpl(): Adapter::SetProfileOverride  [0007]
       Dawn AdapterBase: info, limits after tiering, hidden features     [0006]  layers A, C
   D3DVideoDecoder::GetSupportedVideoDecoderConfigs(): decode table      [0008]  layer E
```

### 2.1 Plumbing decisions

| Question | Choice | Why | Alternatives |
|---|---|---|---|
| Where the file is read | Browser process, once, in the `GpuDataManagerImplPrivate` constructor (`content/browser/gpu/gpu_data_manager_impl_private.cc:436-465`, verified) | That constructor already appends GPU switches to the browser's own command line before threads exist (comment at `content/browser/browser_main_loop.cc:886-891`, verified). The sandboxed GPU process may not be able to open files. | `ContentMainRunnerImpl`; launcher passes `--devicelab-gpu-profile` directly (supported, and needs no file I/O in the browser) |
| How it reaches the GPU process | New switch `--devicelab-gpu-profile` added to `kSwitchNames` (`content/browser/gpu/gpu_process_host.cc:252`, verified; copied at `:1384`) | Smallest rebase surface. In-process GPU reads the same browser command line. | A `GpuPreferences` field. That would need `gpu/config/gpu_preferences.h`, `gpu/ipc/common/gpu_preferences.mojom`, mojom traits and their unit test, and touches the file the GPU process deserialises at `gpu_data_manager_impl_private.cc:1252`. Rejected for rebase cost; reconsider if the switch gets too long (below). |
| Encoding | base64 of compact JSON with only the hook keys (`kForwardedPrefixes`). `--devicelab-gpu-profile` is declared in `ui/gl/gl_switches.h` so `ui/gl` can read it without depending on `gpu/config`. | The pilot record gives 108 keys and about 10,900 base64 characters (measured with `make-profile.mjs`). The hard cap is 16 KiB. | A read-only shared memory region passed at GPU launch (`ChildProcessLauncherFileData`), or gzip (`third_party/zlib/google/compression_utils.h`), if profiles grow |
| ANGLE | EGL display attribute `EGL_PLATFORM_ANGLE_DEVICELAB_PROFILE_ANGLEX` (0x6AFC): a pointer to a `nullptr`-terminated `key=value` array, the same encoding as `EGL_FEATURE_OVERRIDES_ENABLED_ANGLE` | ANGLE already copies pointer-valued attributes into `DisplayState` during `eglGetPlatformDisplay` (`Display.cpp:1523-1529`, verified). Unknown attributes pass validation (`validationEGL.cpp:933-934`, `default: break`, verified). | ANGLE's existing environment overrides `ANGLE_GL_RENDERER` (`Display.cpp:2786-2794`) and `ANGLE_GL_VENDOR` (`Context.cpp:3684-3688`), verified in source. They override the renderer for every context with a single string, so the WebGL and non-WebGL forms can't differ, and they carry no caps. See open question 3. |
| Dawn | New native C++ API `dawn::native::Adapter::SetProfileOverride(const AdapterProfileOverride&)`, next to `SetUseTieredLimits` (`include/dawn/native/DawnNative.h:95`, verified) | Dawn toggles are booleans and cannot carry values. A chained `RequestAdapterOptions` struct would need `dawn.json` codegen. Chromium already calls a per-adapter native setter at `webgpu_decoder_impl.cc:1909`. | A chained struct in `dawn.json` (heavier), or filtering in Chromium only (cannot enforce `requiredLimits`) |
| Where identity applies in the GPU process | On a **copy** of `GPUInfo` inside `ComputeGpuFeatureInfo` (`gpu/config/gpu_util.cc:615`, verified). The GPU process's own `gpu_info_` stays real. | `GpuServiceImpl` picks the Vulkan device by `gpu_info_` vendor/device (`components/viz/service/gl/gpu_service_impl.cc:248-258`, verified). ANGLE adapter selection uses LUIDs from `gpu_info_` (`gpu_init.cc:294-358`). Relabelling in place would misdirect both. One hook inside `ComputeGpuFeatureInfo` covers `GpuInitLegacy`, `GpuInit2` (`gpu_init_2.cc:730,869`) and the in-process path. | Rewriting `gpu_info_` after `CollectBasicGraphicsInfo` (`gpu_init.cc:456`). Rejected for the reasons given. |

### 2.2 Lower-only rule (how each value class is clamped)

| Value class | Rule | Where |
|---|---|---|
| Identity strings and IDs (renderer, vendor, PCI IDs, driver version, WebGPU vendor/architecture) | Replaced. They name the device and grant no capability. Backend-templated strings are applied only when the profile's backend equals the running ANGLE backend. | 0002, 0003+0004, 0006+0007 |
| "Larger is better" limits (texture sizes, uniform vectors, `maxBufferSize`, ...) | `min(host, profile)` | ANGLE `DeviceLabLowerMax`; Dawn `LowerLimitToProfile<Maximum>` |
| "Smaller is better" limits (`MIN_PROGRAM_TEXEL_OFFSET`) | `max(host, profile)`, only if the profile value ≤ 0 | ANGLE |
| Alignments (`UNIFORM_BUFFER_OFFSET_ALIGNMENT`, `min*BufferOffsetAlignment`) | Raised to the profile value only if it is a power of two and a multiple of the host value. Otherwise the host value stays. | ANGLE, Dawn |
| Sets (WebGL extensions, WebGPU features, per-format sample counts, decode profiles) | Intersection: hide what the profile lacks, never add what the host lacks | 0002, 0005, 0006, 0008 |
| Shader precision formats | Lowered only, **reported only**. D3D11 computes in fp32 regardless. | 0005 |
| Not overridden: `subgroupMinSize/MaxSize`, `isFallbackAdapter`, non-limit WebGL parameters (`RED_BITS`, `SUBPIXEL_BITS`, `IMPLEMENTATION_COLOR_READ_*`) | Host value stays. A mismatch is reported by the capture-kit diff as host-limited. | – |

### 2.3 Dataset fields the hooks read

Keys are dataset field paths and values are the record's plain `value`. Which fields enter a profile, and at what confidence floor, is the launcher's choice (`make-profile.mjs --min-confidence`, phase0-plan §8 question 8).

| Field path | Hook | Patch |
|---|---|---|
| `identity.pci` `{vendor, device}` (hex) | GPUInfo vendor/device ID; Dawn `vendorID/deviceID` (WebGPU blocklist input) | 0002, 0007 |
| `identity.pci.subSys`, `identity.pci.revision` (**proposed**) | GPUInfo `sub_sys_id`, `revision` (Windows) | 0002 |
| `identity.driverVersion` (dataset field since 2026-12-25; measured for the anchor, `R-DRIVER-ANCHOR` for inferred cards) | GPUInfo `driver_version` (driver-bug and blocklist version conditions) | 0002 |
| `identity.adapterDescription` (**proposed**: the DXGI description) | GPUInfo `device_string` (chrome://gpu) | 0002 |
| `identity.webgl.unmaskedVendor` | ANGLE `vendor=`; GPUInfo `gl_vendor` | 0002, 0004 |
| `identity.webgl.unmaskedRenderer` | ANGLE `renderer.webgl=` | 0004 |
| `decisions.nonWebglRendererString` | ANGLE `renderer.full=`; GPUInfo `gl_renderer` (GL-string conditions of the lists) | 0002, 0004 |
| `webgl1.extensions`, `webgl2.extensions` | Complement → `disabled_webgl_extensions` | 0002 |
| `webgl2.params.*` (falls back to `webgl1.params.*`) | ANGLE `cap.<NAME>=` | 0004, 0005 |
| `webgl2.renderbufferSampleCounts` | ANGLE `samples.0x<format>=` | 0004, 0005 |
| `webgl2.precision` | ANGLE `precision.<SHADER>.<P>_<T>=` | 0004, 0005 |
| `webgpu.adapterInfo.vendor/architecture/device/description` | Dawn `AdapterInfo` strings (empty keeps the real value) | 0006, 0007 |
| `webgpu.limits.*` | Dawn `ApplyLimitProfile` | 0006, 0007 |
| `webgpu.features` | Complement over the 25 web features → `hiddenFeatures` | 0006, 0007 |
| `media.hwDecode` (**proposed**: `[{codec, maxWidth, maxHeight}]`, derived from vendor matrices plus `media.decodingInfo` and `media.videoDecoderConfig`) | `D3DVideoDecoder` supported configs | 0008 |
| `decisions.driverBugWorkarounds`, `decisions.featureStatus`, `decisions.skiaBackend` | **Not inputs.** They are what Chromium's own lists must reproduce from the identity, and are used only in tests. | tests |

---

## 3. Chromium source map (verified at this checkout)

| Surface | File:line | Role in the plan |
|---|---|---|
| `CollectGraphicsDeviceInfoFromCommandLine` / `CollectBasicGraphicsInfo(cmdline)` | `gpu/config/gpu_info_collector.cc:493-539`, `:541-589` (early return at `:546`) | Not hooked. The early return leaves LUIDs at 0, so it cannot be reused. |
| `CollectGraphicsInfoFromANGLEDisplay` (EGL vendor and `EGL_RENDERER_STRING_ANGLE` → `gl_vendor`, `gl_renderer`) | `gpu/config/gpu_info_collector.cc:591-651` | Receives profile strings once 0003+0004 are in |
| `IdentifyActiveGPU` (GL-string vendor match, used on Linux multi-GPU) | `gpu/config/gpu_info_collector.cc:741-801` | Runs on real info |
| Windows `CollectDriverInfoD3D` (DXGI enumeration, LUIDs, UMD version) | `gpu/config/gpu_info_collector_win.cc:452-525` | Source of the real identity; LUIDs kept |
| Windows `CollectContextGraphicsInfo`, `CollectBasicGraphicsInfo`, `IdentifyActiveGPUWithLuid` | `gpu_info_collector_win.cc:762-821`, `:823-828`, `:830-854` | LUID-based active GPU, unaffected |
| Linux `CollectBasicGraphicsInfo` → `angle::GetSystemInfo` | `gpu/config/gpu_info_collector_linux.cc:30-37` | Same hook, platform-agnostic |
| `ComputeGpuFeatureInfo` (blocklist `MakeDecision` `:662`, driver-bug list `:751`, `disabled_webgl_extensions` `:771-777`, command-line workarounds `:779`) | `gpu/config/gpu_util.cc:615-797` | **0002 hook** |
| `GpuInitLegacy::InitializeAndStartSandbox` (`CollectBasicGraphicsInfo` `:456`, `ComputeGpuFeatureInfo` `:479`, `SetupGLDisplayManagerEGL` `:483`, recompute after GL `:634-644`) | `gpu/ipc/service/gpu_init.cc:434` | Covered through `ComputeGpuFeatureInfo` |
| `SetupGLDisplayManagerEGL` (selects by LUID or `system_device_id`) | `gpu/ipc/service/gpu_init.cc:294-358` | Reason not to relabel in place |
| `GpuInitLegacy::InitializeInProcess` | `gpu/ipc/service/gpu_init.cc:1086`, `:1143-1158` | Covered |
| `GpuInit2` (`kGpuInitOptimization`, disabled by default at `gpu/config/gpu_finch_features.cc:249`) | `gpu/ipc/service/gpu_init_2.cc:702,730,863,869` | Covered |
| `GpuServiceImpl` constructor (Vulkan device matched by `gpu_info_`) | `components/viz/service/gl/gpu_service_impl.cc:210-258`; `DidInitialize` `:514`; `DidUpdateGPUInfo` `:411,484` | Stays real |
| `GpuHostImpl::OnChannelEstablished` (renderers get the browser's GPUInfo; **sync mode gets the GPU process's raw GPUInfo** at `:628-631`) | `components/viz/host/gpu_host_impl.cc:582-637` | Open question 5 |
| `GpuDataManagerImplPrivate::UpdateGpuInfo` | `content/browser/gpu/gpu_data_manager_impl_private.cc:911` | **0002 hook** (browser) |
| `GpuDataManagerImplPrivate` constructor; `AppendGpuCommandLine` `:1242-1291`; `UpdateGpuPreferences` `:1293` | `content/browser/gpu/gpu_data_manager_impl_private.cc:436-465` | **0001 loader** |
| `kSwitchNames`; `LaunchGpuProcess` `:1301`; info-collection ID switches `:1347-1372`; `CopySwitchesFrom` `:1384` | `content/browser/gpu/gpu_process_host.cc:252` | **0001** |
| `GetPlatformANGLEDisplay` (LUID from command line `:72-94`, feature overrides `:99-114`, `EGL_NONE` `:121`) | `ui/gl/gl_display.cc:60-128` | **0004 hook** |
| Blink hides `disabled_webgl_extensions` in `getSupportedExtensions` and `getExtension` | `third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc:1498-1505`, `:3989-3999` | Consumer of 0002 |
| `WebGPUDecoderImpl` toggles and tiering (`:1159-1180`), adapter options and LUID chain (`:1727-1765`), `CanUseAdapter` with blocklist (`:1817-1902`, `:1823`), enumeration (`:1905-1917`), fallback (`:1924-1935`) | `gpu/command_buffer/service/webgpu_decoder_impl.cc` | **0007 hook** at `:1909` |
| Blink `GPUAdapter` copies info (`:98-113`); `requestDevice` checks `requiredFeatures` against adapter features (`:277-283`) | `third_party/blink/renderer/modules/webgpu/gpu_adapter.cc` | Consumer of 0006 |
| `D3DVideoDecoder::GetSupportedVideoDecoderConfigs` | `media/gpu/windows/d3d_video_decoder.cc:1015-1020` | **0008 hook** |
| `D3D11VideoDecoderBackend::GetSupportedVideoDecoderConfigs`; `GetSupportedD3DVideoDecoderResolutions` | `media/gpu/windows/d3d11_video_decoder_backend.cc:51-121`; `media/gpu/windows/supported_profile_helpers.cc:356-532` (D3D11 `:536-547`, D3D12 `:549-560`) | Real enumeration, below the hook |
| `MediaCapabilities::GetGpuFactoriesSupport` / `OnGpuFactoriesSupport` (powerEfficient ← GPU factories) | `third_party/blink/renderer/modules/media_capabilities/media_capabilities.cc:1466-1534`, `:1624` | Consumer of 0008 |
| VA-API `GetSupportedDecodeProfiles`; `VaapiVideoDecoder::GetSupportedConfigs` | `media/gpu/vaapi/vaapi_wrapper.cc:2036`; `media/gpu/vaapi/vaapi_video_decoder.cc:117` | Planned Linux hook (0010) |

**ANGLE (`third_party/angle`).**

| Surface | File:line |
|---|---|
| `Display::GetDisplayFromNativeDisplay` (display cache key `:1362-1365`) | `src/libANGLE/Display.cpp:1332-1386` |
| Attribute copy into `DisplayState` (feature overrides `:1514-1521`; UUIDs copied by value `:1523-1529`) | `src/libANGLE/Display.cpp:1495-1532` |
| `Display::initVendorString` | `src/libANGLE/Display.cpp:2758-2766` |
| `Display::generateRendererString` (env override `:2786-2794`, comma stripping `:2801-2806`) | `src/libANGLE/Display.cpp:2784-2812` |
| `Context::initRendererString` (`!isWebGL()` selects the full form) | `src/libANGLE/Context.cpp:3675-3678` |
| `Context::initVendorString` (`ANGLE_GL_VENDOR`) | `src/libANGLE/Context.cpp:3680-3700` |
| `Context::isExtensionRequestable` (checks `mSupportedExtensions`) | `src/libANGLE/Context.cpp:3834-3841` |
| `Context::initCaps` (`ANGLE_LIMIT_CAP` `:4374-4382`, WebGL texture limit `:4421-4428`, capture-limits clamp precedent `:4557-4688`, `updateCaps()` `:4743`) | `src/libANGLE/Context.cpp:4290-4744` |
| `Context::updateCaps` (per-format sample counts → `MAX_SAMPLES` `:4777-4832`) | `src/libANGLE/Context.cpp:4746` |
| `Renderer11` `GetDesc` `:583`, description `:591-592`, `getRendererDescription` `:2360-2374`, `getAdapterIdentifier` `:2376-2387`, `generateCaps` `:4117-4126`, `initializeFeatures` (keyed on the real `mAdapterDescription`) `:4128-4135`, `getVendorString` `:4375-4378`, `getVersionString` `:4380-4389` | `src/libANGLE/renderer/d3d/d3d11/Renderer11.cpp` |
| `ValidateGetPlatformDisplayCommon` (unknown attributes accepted at `:933-934`) | `src/libANGLE/validationEGL.cpp:638` |
| `EGL_PLATFORM_ANGLE_PLATFORM_METHODS_ANGLEX 0x6AFB` (private-token precedent) | `include/platform/PlatformMethods.h:16` |

**Dawn (`third_party/dawn`).**

| Surface | File:line |
|---|---|
| `AdapterBase` constructor (features cached `:68`, `UpdateLimits` `:71`) | `src/dawn/native/Adapter.cpp:54-72` |
| `SetUseTieredLimits` `:76-79`; `UpdateLimits` (tiers then GL clamp) `:100-112`; `APIGetLimits` `:118-123`; `APIGetInfo` `:125-164`; `APIHasFeature` `:215`; `APIGetFeatures` `:223-225` | `src/dawn/native/Adapter.cpp` |
| `CreateDeviceInternal`: required features are validated against the **physical device** (`:294-299`), required limits against `GetLimits()` (`:307`) | `src/dawn/native/Adapter.cpp:271-335` |
| Members (`mLimits`, `mSupportedFeatures`) | `src/dawn/native/Adapter.h:117-134` |
| Vendor and architecture from `gpu_info.json` | `src/dawn/native/PhysicalDevice.cpp:87-88` |
| `LIMITS(X)` macro groups; `ApplyLimitTiers` | `src/dawn/native/Limits.cpp:144-168`, `:285` |
| `Adapter::SetUseTieredLimits` (native API) | `include/dawn/native/DawnNative.h:95`; `src/dawn/native/DawnNative.cpp:107-109` |
| Web feature names: values 1–25 of `"feature name"` without tags | `src/dawn/dawn.json` |

---

## 4. Patch series (drafted)

### 0001: profile plumbing (chromium/src)

- **Files:**
  - new: `gpu/config/devicelab_gpu_profile.{h,cc}` and `gpu/config/devicelab_gpu_profile_unittest.cc`;
  - edited: `gpu/config/BUILD.gn`, `gpu/BUILD.gn` (`gpu_unittests`), `gpu/config/gpu_switches.{h,cc}` (`kDeviceLabProfile`), `ui/gl/gl_switches.{h,cc}` (`kDeviceLabGpuProfile`), `content/browser/gpu/gpu_data_manager_impl_private.cc` (constructor, before `:457`) and `content/browser/gpu/gpu_process_host.cc` (`kSwitchNames`).
- **What it does.** `gpu::DeviceLabGpuProfile` holds the GPU slice as a flat `base::DictValue` keyed by dataset paths, plus the capture backends.
  - `LoadIntoCommandLine()` turns `--devicelab-profile=<path>` into `--devicelab-gpu-profile=<base64>`. A switch passed directly by the launcher is validated instead.
  - `GetForCurrentProcess()` parses the switch once per process.
  - Nothing reads the profile yet.
- **Layer:** plumbing. **Enforces:** nothing.
- **Risks:**
  - Blocking file I/O in the constructor may be disallowed at 159 (TODO in the code). The fallback is for the launcher to pass the switch.
  - Windows command-line length. 16 KiB cap; the pilot needs about 10.9 KB.
  - If any code calls `GetForCurrentProcess()` in the browser **before** the constructor runs, the static caches "no profile". No such caller exists in this series.
- **Rebase hot spots.** `kSwitchNames` (trivial conflicts), the `GpuDataManagerImplPrivate` constructor, and `base::DictValue`/`ListValue` naming (the Value API was renamed recently).
- **Test:**
  1. `gpu_unittests --gtest_filter=DeviceLabGpuProfileTest.*`.
  2. Launch with `--devicelab-profile=profile.example.devicelab.json --enable-logging=stderr --v=1`. The GPU process logs `devicelab: GPU profile loaded, 108 fields`.
  3. A capture-kit run with the profile must equal a run without it on every field, because 0001 changes no behaviour.

### 0002: GPUInfo, blocklist and workaround decisions, WebGL extension hiding (chromium/src)

- **Files:**
  - `gpu/config/devicelab_gpu_profile.{h,cc}` (`ApplyIdentityToGPUInfo`, `GetWebGLExtensionsToDisable`);
  - `gpu/config/gpu_util.cc` (`ComputeGpuFeatureInfo`, `:615`, `:777-779`);
  - `content/browser/gpu/gpu_data_manager_impl_private.cc` (`UpdateGpuInfo`, `:922`).
- **What it changes:**
  - **Layer C.** `ComputeGpuFeatureInfo` evaluates the software rendering list, the driver-bug list and the feature-status helpers (including `GetSkiaGraphiteFeatureStatus`, which takes `gpu_info`) against a copy of `GPUInfo`. The copy carries the profile's vendor and device ID, subsystem and revision (Windows), driver version and, once GL strings exist, `gl_vendor` and `gl_renderer`. This is identity study §15 C1: Chromium's own code with the profile's inputs.
  - **Reporting.** The browser's `GPUInfo` gets the same identity. chrome://gpu, `SystemInfo.getInfo` and the GPUInfo given to renderers then show the profile GPU. LUIDs and `system_device_id` stay real.
  - **Layer A.** WebGL extension names Blink knows (56 at 159, in a table) minus the profile's `webgl1.extensions ∪ webgl2.extensions` are added to `disabled_webgl_extensions`. Blink hides them in both `getSupportedExtensions` and `getExtension`. Because Blink never requests them from ANGLE, their entry points stay invalid, so hiding them also enforces.
- **Lower-only.** Identity is replaced, not clamped. Extensions are hidden only, never added.
- **Not applied:** to software renderers (`GPUDevice::IsSoftwareRenderer()`: WARP, `0xffff`, VMware, unknown), and on the `ComputeGpuFeatureInfoForSoftwareGL` early return (`gpu_util.cc:633-636`).
- **Risks:**
  - The real host GPU now runs with the **profile's** workaround set. Workarounds are written for the profile vendor's driver bugs. Most are conservative (they disable a path or clamp a limit), but a workaround the real driver needs can disappear: for example, an NVIDIA host running an Intel profile loses NVIDIA-only workarounds. That changes stability, not reported values. Mitigation: the devicelab launcher may re-add the host vendor's safety-critical workarounds through the existing per-workaround switches (`gpu_process_host.cc:1399-1401`). Policy is open question 4.
  - Entries keyed on subsystem ID or revision use host values until the dataset has those fields.
  - The info-collection GPU process receives the browser's (now profile) IDs for crash keys only (`gpu_process_host.cc:1352-1371`). Whether DX12/Vulkan info collection selects an adapter by those IDs is unverified (TODO in code).
  - Sync-mode channel establishment hands renderers the GPU process's raw GPUInfo (`gpu_host_impl.cc:628-631`).
- **Rebase hot spots.** The `ComputeGpuFeatureInfo` body (moderate), the WebGL extension table (regenerate from `webgl_extension_name.h` each milestone), and `UpdateGpuInfo`.
- **Test:**
  - Capture-kit layer C: `decisions.driverBugWorkarounds`, `decisions.featureStatus` and the `SystemInfo.getInfo` device list (vendor and device ID, driver version).
  - Compare against two references: the profile record's `decisions.*`, and the in-process oracle on the same build without the profile: `chrome --in-process-gpu --gpu-vendor-id=<dec> --gpu-device-id=<dec> --gpu-driver-version=<v>` (identity study §5.1b).
  - Cross-vendor case: an Intel `0x8086:0x9A49` / `31.0.101.5186` profile on the RTX 5070 Ti host. The oracle measurement predicts 22 workarounds and `skia_graphite: disabled_off`.
  - Extensions: drop one extension (for example `WEBGL_compressed_texture_s3tc_srgb`) from a profile. Expect it to be missing from `webgl1.extensions`/`webgl2.extensions` and `getExtension()` to return `null`.

### 0003: ANGLE profile attribute and identity strings (ANGLE)

- **Files:**
  - `include/platform/PlatformMethods.h` (token `0x6AFC`, beside `:16`);
  - `src/libANGLE/Display.h` (`DisplayState::devicelabProfile`);
  - `src/libANGLE/Display.cpp`: the attribute copy after `:1529`, `initVendorString` `:2758`, and `generateRendererString` after the env override at `:2794`.
- **What it changes (layer A):**
  - `GL_VENDOR`/`EGL_VENDOR` = profile `identity.webgl.unmaskedVendor`.
  - `GL_RENDERER` = `renderer.webgl` for WebGL contexts and `renderer.full` for other contexts and `EGL_RENDERER_STRING_ANGLE`. This mirrors `generateRendererString(!isWebGL())`.
  - Strings are taken whole from the dataset, already in the backend template, so the D3D11 template and comma stripping are reproduced exactly as captured. The established template is `ANGLE (<vendor>, <DXGI description> (0x%08X) Direct3D11 vs_5_0 ps_5_0, D3D11)`.
  - Through `CollectGraphicsInfoFromANGLEDisplay`, GPUInfo `gl_renderer` and `gl_vendor` receive the same strings without the 0002 replacement.
- **Deliberately not changed:**
  - `Renderer11::initializeFeatures` stays keyed on the real `mAdapterDescription` (`Renderer11.cpp:4128-4135`). ANGLE features work around bugs of the driver that actually runs.
  - Vendor-keyed **reported** caps, such as NVIDIA `skipVSConstantRegisterZero` → `MAX_VERTEX_UNIFORM_VECTORS` 4095, are handled by the 0005 clamp when the profile value is lower.
  - When the profile value is higher (an Intel profile with 4096 on an NVIDIA host), the value is host-limited. Turning the workaround off with `--disable-angle-features` would expose the NVIDIA driver bug it guards against, so this is **not** recommended. Prefer a host where profile ≤ host.
- **Reports only.** Identity strings grant no capability.
- **Risks:**
  - Token collision on future ANGLE rolls.
  - The display cache key (`Display.cpp:1362-1365`) ignores the new attribute. Fine while Chromium creates one display per type per process; a second display with a different profile would reuse the first.
- **Rebase hot spots.** `Display.cpp` attribute handling (moderate churn) and `generateRendererString`.
- **Test:** together with 0004.

### 0004: pass the ANGLE attribute from Chromium (chromium/src)

- **Files:**
  - new: `ui/gl/devicelab_angle_profile.{h,cc}`;
  - edited: `ui/gl/BUILD.gn`, and `ui/gl/gl_display.cc` (`GetPlatformANGLEDisplay`, before `EGL_PLATFORM_ANGLE_DEBUG_LAYERS_ENABLED_ANGLE` at `:117`).
- **What it changes.** It reads `--devicelab-gpu-profile` and builds the `key=value` array:
  - identity keys, only when the profile backend (`d3d11`, `d3d11on12`, `gl`, `gles`, `vulkan`) equals the backend being initialised. D3D11on12 is detected from the `EGL_PLATFORM_ANGLE_D3D11ON12_ANGLE` attribute.
  - `cap.*` from `webgl2.params.*`, filled from `webgl1.params.*` where WebGL 2 has no value; for `*_RANGE` the max is used, for `MAX_VIEWPORT_DIMS` the first value;
  - `samples.0x<format>` from `webgl2.renderbufferSampleCounts` (16 format names mapped to GL enums);
  - `precision.*` from `webgl2.precision`.
- **Fallback chains.** Each attempt (D3D11 → D3D11on12 / GL ...) gets a matching variant, so a fallback never carries a wrong-template string.
- **Risks.** Static initialisation order if another thread creates an ANGLE display first (TODO). The WARP case: identity is applied, because WARP is the D3D11 platform type, while 0002 skips software GPUs. See open question 6.
- **Rebase hot spot.** `GetPlatformANGLEDisplay`.
- **Test (0003+0004):**
  - The capture kit's `identity.webgl.unmaskedRenderer` and `identity.webgl.unmaskedVendor` equal the profile byte for byte.
  - `decisions.nonWebglRendererString` (from `SystemInfo`) equals the profile's full string.
  - A worker and an iframe capture give the same values.
  - Negative case: `--use-angle=d3d11on12` keeps the real `...Direct3D11on12...` string and logs the backend warning.

### 0005: ANGLE caps clamp (ANGLE)

- **File:** `src/libANGLE/Context.cpp`.
  - Helpers `ApplyDeviceLabCaps` and `ApplyDeviceLabSampleCounts` sit at the end of the anonymous namespace (`:624`).
  - The call in `initCaps` comes after the capture-limits block (`:4688`) and before the program-binary and PLS sections. PLS caps derive from the clamped `maxDrawBuffers`.
  - The call in `updateCaps` comes before `MAX_SAMPLES` is derived from the required formats (`:4777`).
- **What it changes (layer A, enforced):**
  - 41 WebGL parameters are clamped: 39 "larger is better" keys become `min(host, profile)`; `MIN_PROGRAM_TEXEL_OFFSET` and `UNIFORM_BUFFER_OFFSET_ALIGNMENT` follow the rules of §2.2.
  - Per-format sample counts become host ∩ profile, so `MAX_SAMPLES` and `getInternalformatParameter(GL_SAMPLES)` agree.
  - Precision formats are lowered (report only).
  - ANGLE validation and the shader translator read the same `Caps`, so these limits are enforced: texture and renderbuffer sizes, uniform, varying and attribute counts at compile and link time, and sample counts. This uses the clamp point §5.7 named, next to the existing `ANGLE_LIMIT_CAP` and capture-limits code.
  - `updateCaps` also runs when extensions are enabled later, so the sample-count clamp is reapplied.
- **Risks:**
  - `ASSERT(formatMaxSamples >= 4)` for required ES3 formats (`:4798`) fires in debug builds if a profile gives fewer than 4 samples for a required format.
  - Caps for ES2 (WebGL 1) contexts use the same keys. A clamp that is valid for WebGL 2 is never higher than the WebGL 1 host value, so it is harmless.
  - The cap table must track the capture kit's parameter list.
- **Rebase hot spots.** `initCaps`/`updateCaps` change most milestones (identity study §5.7), and `Caps` member names.
- **Test:**
  - Every `webgl1.params.*` and `webgl2.params.*` value in the capture kit equals the profile wherever profile ≤ host.
  - Use a synthetic lowered profile (`MAX_TEXTURE_SIZE` 8192, `MAX_SAMPLES` 4, sample counts `[4,2,1]`) on the 16384 / 8 host. Expect `texImage2D` at 8193 to fail with `INVALID_VALUE`, and `renderbufferStorageMultisample(8)` to fail with `INVALID_OPERATION`. These enforcement probes are not yet in the capture kit; §7 lists them.

### 0006: Dawn adapter profile override (Dawn)

- **Files:**
  - `include/dawn/native/DawnNative.h` (`AdapterProfileOverride`, `Adapter::SetProfileOverride`);
  - `src/dawn/native/DawnNative.cpp`;
  - `src/dawn/native/Adapter.{h,cc}`: `SetProfileOverride`, `UpdateLimits` (`:100-112`), `APIGetInfo` (`:144-153`), `CreateDeviceInternal` (`:294-299`);
  - `src/dawn/native/Limits.{h,cc}` (`ApplyLimitProfile`, built on the `LIMITS(X)` macro).
- **What it changes (layers A and C):**
  - **Info.** `vendor`, `architecture`, `device`, `description`, `vendorID` and `deviceID` come from the profile where it sets them.
  - **Limits.** Applied after tiering and the GL clamp, stricter only.
  - **Features.** Web features the profile does not list are removed from `mSupportedFeatures` and rejected in `requiredFeatures`. The second check is needed because Dawn validates required features against the physical device, not the adapter set (`Adapter.cpp:294-299`). Blink checks adapter features first (`gpu_adapter.cc:277-283`).
  - Required limits are already validated against the clamped `GetLimits()` (`:307`). So `requestDevice` and every resource created on the device are enforced at the profile's limits.
- **Not overridden:** subgroup sizes, `isFallbackAdapter`, toggles (Dawn toggles stay keyed on the real device; the `tiered_adapter_limits` behaviour is unchanged).
- **Risks:**
  - `FeaturesSet::featuresBitSet` is reset directly; there is no `DisableFeature` API.
  - The limit names come from `#limitName` in the macro, so new limits are picked up automatically and renamed limits stop matching silently. A warning is logged for unknown names.
- **Rebase hot spots.** `Adapter.cpp` (moderate), `Limits.cpp` macro groups and the `FeaturesSet` API.
- **Test:** with 0007. Planned: a `dawn_unittests` case (`AdapterProfileOverrideTests`) that checks clamping, alignment and feature rejection.

### 0007: WebGPU decoder applies the Dawn profile (chromium/src)

- **File:** `gpu/command_buffer/service/webgpu_decoder_impl.cc`: the 25-name feature table and `GetDeviceLabAdapterProfile()` in the anonymous namespace (`:84`), and the call after `SetUseTieredLimits` in the primary enumeration loop (`:1909`).
- **What it changes.** It builds `AdapterProfileOverride` once per process from `webgpu.adapterInfo.*`, `identity.pci`, `webgpu.limits.*` and `webgpu.features`.
  - The override is applied **before** `CanUseAdapter()`, so `IsWebGPUAdapterBlocklisted` (`:1823`) evaluates the profile GPU (layer C), consistent with 0002.
  - It is not applied to the fallback adapter (`:1924-1935`).
- **Risks:**
  - The feature table must follow `dawn.json`.
  - No check yet that the profile's `webgpu` backend matches the adapter's `backendType` (TODO).
  - Internal Dawn features are never hidden, by construction: the list is a complement over web features only.
- **Rebase hot spot.** `RequestAdapterImpl` changes often.
- **Test (0006+0007):**
  - Capture kit: `webgpu.adapterInfo.*`, all 36 `webgpu.limits.*` and `webgpu.features` equal the profile. `webgpu.compatibilityAdapter` and `wgslLanguageFeatures` stay the host's.
  - Synthetic profile with `maxTextureDimension2D` 8192 and no `shader-f16`: `requestDevice({requiredLimits:{maxTextureDimension2D:16384}})` is rejected, and `requiredFeatures:['shader-f16']` throws a `TypeError` in Blink.

### 0008: media decode table, Windows (chromium/src)

- **File:** `media/gpu/windows/d3d_video_decoder.cc` (`GetSupportedVideoDecoderConfigs`, `:1015-1020`), which covers both the D3D11 and the D3D12 decoder backends.
- **What it changes (layer E, enforced).** Host configs are intersected with `media.hwDecode`, and the maximum coded size is clamped. Removed codecs fall back to Chromium's software decoders, so playback works.
  - `MediaCapabilities.decodingInfo` reports `powerEfficient: false` through `GetGpuFactoriesSupport`.
  - `VideoDecoder.isConfigSupported({hardwareAcceleration:'prefer-hardware'})` reports unsupported.
  - Real decode of the remaining codecs is the host's (identity study §16).
- **Risks:**
  - `media.hwDecode` is not a dataset field yet, and maximum sizes need vendor matrices.
  - Portrait entries are clamped with the landscape maximum (TODO).
  - `D3DVideoDecoder::Initialize` does not re-check the list (TODO).
  - `smooth` comes from `VideoDecodePerfHistory` and stays host- and history-dependent.
- **Test.** Use a profile without `av1-main` on the RTX 5070 Ti.
  - `media.decodingInfo["av1-main-8bit@1080p30"]` reads `supported: true, powerEfficient: false`, and `media.videoDecoderConfig["av1:prefer-hardware"]` reads `false`.
  - The other codecs are unchanged.
  - chrome://media-internals shows a software decoder for AV1.

---

## 5. Planned, not drafted

| # | Hook | Files (verified unless noted) | Layer | Notes |
|---|---|---|---|---|
| 0009 | GPUInfo video decode/encode profile lists (chrome://gpu, `SystemInfo.videoDecoding`) and hardware **encode** support | Where `GPUInfo::video_decode_accelerator_supported_profiles` is filled (not located this pass, unverified); Media Foundation encoder `GetSupportedProfiles` under `media/gpu/windows/` (unverified) | E | The pilot shows Edge differs from Chrome and Brave in HEVC hardware encode (`media.encodingInfo@edge`). That is a browser difference, not a GPU one, so the profile needs a per-browser value. |
| 0010 | Linux VA-API decode table | `media/gpu/vaapi/vaapi_video_decoder.cc:117` (`GetSupportedConfigs`), `vaapi_wrapper.cc:2036` | E | Move `ApplyDeviceLabDecodeTable` from 0008 into a shared `media/gpu/devicelab_decode_table.{h,cc}` |
| 0011 | Multi-GPU profiles (`gpu.secondary`, `powerPreference`) | `GPUInfo::secondary_gpus`, `SetupGLDisplayManagerEGL` (`gpu_init.cc:294-358`), the low-power WebGPU adapter path | A, C | Needs one profile slice per GPU; the host must have two GPUs (plans/06 B3) |
| 0012 | WGSL language features and preferred canvas format | Blink `GPU` (instance-level; not read this pass) | A | Lower-only hiding is possible for language features. The preferred format is a real swap-chain property, so report-only at most. |
| – | ANGLE features and Dawn toggles of the profile vendor | **No patch.** Existing `--enable/--disable-angle-features` (copied at `gpu_process_host.cc:270-272`) and `--enable/--disable-dawn-features` (`webgpu_decoder_impl.cc:1159-1180`), computed by the plan 06 B2 decision tables | C | Only for features that change reported values, and only when the real driver does not need the workaround |

---

## 6. Left out on purpose

| Candidate | Why left out |
|---|---|
| Raising any cap, limit, extension, feature or decode profile above the host's | Unbacked (PLAN principle 4). Host selection must pick a superset host (identity study §8). |
| Overriding `subgroupMinSize/MaxSize`, `isFallbackAdapter`, or non-limit WebGL parameters | They describe how the device really executes. A different value is unbacked. Reported as host-limited. |
| Relabelling ANGLE's or Dawn's feature and toggle selection with the profile vendor | Removes workarounds for the driver that actually runs (stability risk). Use the switch-based decision tables, opt-in. |
| `navigator.webdriver`, automation infobar, automation scheduling (plans/04 §5.2) | Out of scope for this series (the hide-automation exclusion). Not designed or evaluated. |

---

## 7. Test plan (capture kit)

The capture kit (`research/gpu-dataset/capture-kit/run-cdp.mjs`, v0.2.0) already accepts `--switch=<browser switch>` and `--serve`. Per patch:

1. Build a profile:

   ```bash
   node research/gpu-dataset/chromium-patches/make-profile.mjs --records <records.json> --id <record id> --out <dir>/p.json
   ```

2. Capture:

   ```bash
   node research/gpu-dataset/capture-kit/run-cdp.mjs --exe C:/src/chromium/src/out/Release/chrome.exe --browser chromium --switch=--devicelab-profile=<dir>/p.json --serve --out <dir>
   ```

3. Diff the capture against the record for the fields in the patch's test line (§4). Fields the hooks don't touch (numerics, render, perf) must equal a run of the same build without the profile.

**Gaps:**

- (a) A field-by-field `compare-capture.mjs` that reads capture and record and prints `equal / host-limited / mismatch` does not exist yet.
- (b) Enforcement probes are missing from the kit: over-limit `texImage2D` and `renderbufferStorageMultisample`, hidden `getExtension`, over-limit `requestDevice`, hidden `requiredFeatures`, and a software-decode check for removed codecs. They are about 150 lines for kit v0.3 *(estimate)*.
- (c) The in-process oracle run is listed for the kit runner in phase0-plan §4.2 but not built.

Acceptance follows plans/04 §5.5: 100% of hooked fields match the profile wherever profile ≤ host. Every host-limited field is reported as such, never silently.

---

## 8. Linux notes (cheap, unverified by build or run)

- **0002** is platform-agnostic.
  - Linux `CollectBasicGraphicsInfo` uses `angle::GetSystemInfo` (`gpu_info_collector_linux.cc:30-37`).
  - Multi-GPU `IdentifyActiveGPU` matches GL strings against vendor IDs (`gpu_info_collector.cc:741-801`) on the real copy, so it is unaffected.
  - Vulkan device selection keeps the real IDs (`gpu_service_impl.cc:248-258`), which is why identity is applied to a copy.
- **0003–0005** are frontend-only in ANGLE, so they cover the GL and Vulkan backends. The profile must have been captured on the same backend, because the templates differ:
  - GL: `ANGLE (<GL_VENDOR>, <GL_RENDERER>, OpenGL ES x.y ...)`;
  - Vulkan: `ANGLE (<vendor>, Vulkan x.y.z (<device> (0x...)), <driver>)`.
  Shader precision on GL and Vulkan may be fp16 for mediump. The clamp then only lowers what the host reports.
- **0006–0007** cover Dawn-Vulkan. WebGPU on Linux at 159 is enabled only with Vulkan compositing, the GL interop or Graphite-Dawn-Vulkan; otherwise the backend list is `{Null}` (`webgpu_decoder_impl.cc:1798-1806`).
- **Media** on Linux is 0010 (VA-API).

---

## 9. What was verified, and how

- **Every file, function and line number in §3** was read at the pinned checkout with targeted Grep/Read calls. Nothing under `C:\src` was modified: the files were copied out to a scratch folder and the diffs generated there.
- **Patch application.**
  - Each patch applies with `git apply --check` / `git apply`, in series order, to scratch copies of the pinned files, and reproduces the intended edited files exactly (compared with `diff -r`).
  - `git apply` was also checked against a CRLF copy, which is how this Windows checkout stores files (`core.autocrlf=true`). It applies and keeps CRLF.
- **API spellings checked in headers:**
  - `base::Base64Decode`/`Base64Encode`, `base::JSONReader::ReadDict`, `base::WriteJson`, `base::DictValue`/`ListValue`, `HexStringToUInt` and `ReadFileToStringWithMaxSize`;
  - `base::Value::GetIfDouble`, which accepts INT (`base/values.h:804-806`), and `gfx::Size::SetToMin`;
  - `gfx::ExtensionSet` is `flat_set<std::string_view>`, so the 0002 code keeps the backing strings alive;
  - all 25 `wgpu::FeatureName` names, in the generated `out/Release/gen/third_party/dawn/include/dawn/webgpu_cpp.h:326-351` (read only);
  - `gl::isPow2` (`src/common/mathutil.h:41`; 0005 includes the header explicitly).
- **Not verified:**
  - compilation and include-what-you-use;
  - GN `deps` (assumed present: `//gpu/config` in `gpu/command_buffer/service` and `media/gpu`, `//ui/gl` in `gpu/config`, which is verified at `gpu/config/BUILD.gn:156`);
  - runtime behaviour.
