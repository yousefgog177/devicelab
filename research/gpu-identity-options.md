# GPU identity options for full mode (D-011 follow-up)

Date: 2026-12-20. Pins: Chromium `159.0.8154.112`, ANGLE `a7c669049dfa4981aa817c3132148d7e765645e2`, Dawn `0538bada48babf48af3401c0a34706536fd46a3d`, Firefox `FIREFOX_162_0_1_RELEASE`. Scope: test emulation of device profiles. Consistency gaps are treated only as fidelity and test-correctness issues.

**Two parts.**

- **Part I (sections 1–10)** asks what can change the GPU identity that stock and patched browsers present.
- **Part II (sections 11–21)** is a design study for a *virtual GPU*: a profile's GPU that *behaves* like the target card while running on hardware devicelab owns. It covers capabilities, numerical behaviour, rendering output, driver workarounds, video and performance. Section 21 gives the D-011 replacement text that covers both parts.

Source files fetched for this note are in `.cache/sources/gpu-identity-options/` (Chromium 64 and 159 files, ANGLE and external docs). Files from earlier collectors are cited from their own cache folders. Dev-host probe outputs are in `.cache/sources/gpu-identity-options/probes/`.

**Dev-host caveat.** Every measurement in this note comes from `dev-win11-local`: Edge 159.0.4402.55 (msedge.exe file version; a 159.0.4402.72 update is staged but was not the running binary) on Windows 11 build 26300 with an NVIDIA RTX 5070 Ti, driver 32.0.16.2147. This is not a reference host and not an M1 GPU. Measurements show mechanisms, not M1 values. Chrome and Brave were not installed, so their behaviour is inferred from the shared Chromium source and is **unverified** by probe. Linux was not available, so every Linux claim is source- or doc-based and **unverified** by probe.

---

## 1. Short answer

1. **The old switches never emulated a GPU for web pages.**
   - The `--gpu-testing-*` switches only rewrote the GPUInfo record that feeds blocklist and driver-bug decisions, and through that record chrome://gpu.
   - At M64, WebGL's `UNMASKED_VENDOR/RENDERER_WEBGL`, its parameters and its extensions already came from the real driver. WebGPU did not exist.
   - So "like the old versions" means "blocklist and workaround decisions for a chosen GPU", not "the page sees a different GPU".
2. **The old behaviour can still be had on stock Chromium 159 browsers.**
   - Launching with `--in-process-gpu --gpu-vendor-id=<dec> --gpu-device-id=<dec> --gpu-driver-version=<ver>` makes Edge 159 compute GPUInfo, the workaround list and feature status for a fake GPU. This was measured on the dev host.
   - Separately, per-workaround switches, feature switches and `--enable/disable-angle-features` reproduce individual decisions and some vendor-keyed WebGL caps without changing the process model. This was also measured.
3. **No stock-browser mechanism changes the web-visible identity at its source on Windows.**
   - Nothing native changes the WebGL unmasked strings, the WebGPU adapter info, limits or features, or the media capabilities.
   - No switch, enterprise policy, CDP command or WebDriver BiDi command does it.
   - The only options on stock browsers are:
     - a script-level overlay;
     - OS or driver shims. On Linux these are Mesa driconf and the Khronos Vulkan Profiles layer, which are documented and supported. On Windows the only candidate is DXVK used as a native D3D11/DXGI replacement, which is unsupported and not recommended.
4. **No approach gives stock browsers full-fidelity GPU emulation "without limits or losing anything".**
   - Pixel output, real arithmetic precision, driver bugs, performance and hardware video decode come only from the real GPU and driver.
   - No reference renderer reproduces any vendor's output, so no other path can supply them.
   - The closest combination has three tiers, set out in section 8:
     - a profile-identity layer on any host whose GPU can do at least what the profile reports;
     - the devicelab Chromium build with hooks that also enforce the profile's limits;
     - matching hardware, used only where pixels, performance or video decode are under test, and to validate the other two tiers.

---

## 2. Summary table

Abbreviations:

- **ID**: WebGL unmasked strings and WebGPU vendor and architecture.
- **Caps**: WebGL parameters, extensions and precision formats.
- **WGPU**: WebGPU limits and features.
- **Dec**: blocklist and workaround decisions.
- **Media**: decode capabilities.
- **Px**: rendering output.
- **Stock**: works on unmodified branded Chrome, Edge and Brave.

| # | Mechanism | ID | Caps | WGPU | Dec | Media | Px | Stock | Win | Linux | Privileges | Per-version cost | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Removed `--gpu-testing-*` switches (M≤64) | no | no | n/a | yes | no | no | gone since M65 | – | – | – | – | Historical only |
| 2 | `--gpu-vendor-id` family on the browser command line | no | no | no | no | no | no | yes, no effect | yes | yes | none | – | Measured no-op |
| 3 | `--in-process-gpu` plus `--gpu-vendor-id/--gpu-device-id/--gpu-driver-version` | no | no | no | **yes** | partly (video workarounds) | no | yes (Edge measured) | yes | unverified | none | Medium: internal switch, may disappear | Use as a decision **oracle**, optional session mode |
| 4 | Per-workaround switches, `--disable-gpu-driver-bug-workarounds`, feature switches (`--disable-webgl2`, `--disable-skia-graphite`, ...) | no | rarely | no | **yes**, individually | partly | indirect | yes | yes | yes | none | Low: names come from the lists devicelab already parses | **Use** |
| 5 | `--enable-angle-features` / `--disable-angle-features` | no | **some** vendor-keyed caps | no | ANGLE-level | no | indirect | yes | yes | yes | none | Low–medium: autogen names | **Use** for vendor-keyed caps |
| 6 | `--enable-dawn-features` / `--disable-dawn-features` (Dawn toggles) | no | no | toggles, including `tiered_adapter_limits` | Dawn-level | no | indirect | yes | yes | yes | none | Low–medium | Use for Dawn workarounds |
| 7 | `--use-angle=` backend, `d3d11-warp`, `swiftshader`, `--use-adapter-luid`, `--use-webgpu-adapter` | picks among real or software devices only | follows the device | follows the device | follows the device | no | follows the device | yes | yes | yes | none | Low | Use for adapter choice and deterministic software pixels |
| 8 | Enterprise policies (`HardwareAccelerationModeEnabled`, `Disable3DAPIs`) | no | no | no | on/off only | no | on/off | yes | yes | yes | policy scope | Low | Not an identity mechanism |
| 9 | CDP / DevTools emulation | no | no | no | no | no | no | – | – | – | – | – | Nothing exists (`SystemInfo.getInfo` is read-only) |
| 10 | WebDriver BiDi | no | no | no | no | no | no | – | – | – | – | – | Nothing exists |
| 11 | Script overlay through CDP auto-attach in every realm | **yes** (reported) | **yes** (reported; can lower, not add) | **yes** (reported; can lower, not add) | no | **yes** (reported) | no | yes | yes | yes | none | Low code, per-version data | **Use** as the stock any-host identity layer |
| 12 | Linux Mesa driconf (`force_gl_vendor`, `force_gl_renderer`, `mesa_extension_override`, `force_vk_vendor`) | **yes** on ANGLE-GL; vendor id on Vulkan | partial (extensions, version) | vendor id only | via GL strings | no | no | yes (unverified probe) | no | yes (Mesa only) | none (user drirc or env) | Low (tied to Mesa) | **Probe**, then Linux option |
| 13 | Khronos Vulkan Profiles layer (`VK_LAYER_KHRONOS_profiles`) | yes on ANGLE-Vulkan and Dawn-Vulkan (deviceName and ID override unverified) | lower only | lower only | no | no | no | yes (unverified probe) | yes in principle (Chrome on Windows uses D3D) | yes | none (env vars) | Low | **Probe**, then Linux option |
| 14 | DXVK as native `dxgi.dll`/`d3d11.dll` (`dxgi.customVendorId/DeviceId/DeviceDesc`) | D3D11 string and IDs | follows DXVK caps | not covered (no D3D12) | yes | **lost** (no D3D11 video decode) | Vulkan on the host GPU | maybe (unverified) | yes | n/a | write to the browser directory | High, unsupported on Windows | Not recommended |
| 15 | API hooking (Detours) of `IDXGIAdapter::GetDesc*` or `vkGetPhysicalDeviceProperties*` in the GPU process | yes | no | partial | yes | no | no | fragile | yes | yes | code injection into a sandboxed process | High | Not recommended |
| 16 | VM with a virtual GPU (VMware SVGA, virtio-gpu virgl/venus, Hyper-V basic) | the virtual GPU's own identity | virtual | virtual | virtual | usually none | virtual | yes | yes | yes | hypervisor admin | Low | Not an emulation of a profile GPU |
| 17 | VM with passthrough (VFIO/DDA), GPU-P, or vendor vGPU | real GPU (GPU-P/passthrough); datacenter names for vGPU (unverified) | real | real | real | real | real | yes | yes | yes | hypervisor admin, IOMMU | Low | **Use** to pack hardware, not to emulate |
| 18 | Software renderer (WARP/SwiftShader) plus an overridden identity | via #11 or #19 | WARP ≈ D3D11 hardware; SwiftShader differs | SwiftShader is a fallback adapter | software path | no | WARP or SwiftShader pixels | yes (with #11) | WARP + SwiftShader | SwiftShader / llvmpipe | none | Low | Use for deterministic pixel baselines only |
| 19 | Patched Chromium (devicelab build) | **yes, native** | **yes, native and enforced** (lower only) | **yes, native and enforced** (lower only) | **yes** | **yes** (reported; real decode is still the host's) | host GPU | **no** (Chromium, plus Brave from source; never Edge or branded Chrome) | yes | yes | build infrastructure | Medium–high (estimate below) | **Use** as the highest-fidelity non-hardware tier |
| 20 | Matching real GPU (physical host, multi-GPU host with `--use-adapter-luid`, or #17) | exact | exact | exact | exact | exact | **exact** | yes | yes | yes | host fleet | Hardware cost | **Reference tier** |

---

## 3. What the removed switches did (question 1)

**Removal commit.** Chromium `bc1acbd274248e6a661069e40b2fbb28cad2e8b2`, "Remove GPUInfo testing commandline switches", by Zhenyao Mo, 2018-01-17, crbug 801331, CL https://chromium-review.googlesource.com/868960, commit position 529606.

- The message reads: "Old testing mechanism uses these switches to fake GPUInfo. The new one uses |test_group| to add specific entries that are only triggered in testing."
- The diff is cached at `.cache/sources/gpu-identity-options/gh-commit-bc1acbd27424.json`. Its predecessor, `137211248c61` ("Use GPU list test groups in gpu_process Telemetry tests"), is in `gh-commit-137211248c61.json`.
- The switch list at 64 vs 65 is in `.cache/sources/chromium-switches/{64.0.3282.186,65.0.3325.181}/gpu_config_gpu_switches.cc`.

**What each switch fed.** All of this is read from the removal diff.

| Switch | Read in (M64) | Wrote |
|---|---|---|
| `--gpu-testing-vendor-id`, `--gpu-testing-device-id` | `GpuDataManagerImplPrivate::Initialize()` (browser process) | `gpu_info.gpu.vendor_id/device_id`, marked active, secondary GPUs cleared; also made `UpdateActiveGpu()` ignore the GPU process's real active-GPU report |
| `--gpu-testing-secondary-vendor-ids/-device-ids` | `ParseSecondaryGpuDevicesFromCommandLine` | `gpu_info.secondary_gpus` |
| `--gpu-testing-driver-date` | `GpuDataManagerImplPrivate::Initialize()` | `gpu_info.driver_date` |
| `--gpu-testing-gl-vendor/-gl-renderer/-gl-version` | `CollectGraphicsInfoGL` and Android `CollectDriverInfo` (GPU process; forwarded through `kSwitchNames`) | `gpu_info->gl_vendor/gl_renderer/gl_version`, which drive the GL-string conditions in the blocklist and driver-bug list and `driver_vendor/driver_version` parsing on Linux |
| `--gpu-testing-os-version` | `GpuControlList::MakeDecision` | the OS version used for list matching |

**What web pages saw at M64.**

- **WebGL unmasked strings.** Blink `WebGLRenderingContextBase::getParameter` returned `ContextGL()->GetString(GL_RENDERER/GL_VENDOR)` (`.cache/sources/gpu-identity-options/64.0.3282.186/third_party_WebKit_Source_modules_webgl_WebGLRenderingContextBase.cpp:3152-3163`). The validating decoder answered `GL_RENDERER` and `GL_VENDOR` from the `default:` branch, `api()->glGetStringFn(name)`, which is the real driver or ANGLE (`.../64.0.3282.186/gpu_command_buffer_service_gles2_cmd_decoder.cc:12887-12930`).
- **Extensions.** These came from `feature_info_->extensions()`, the real driver's set filtered by workarounds.
- **Result.** The switches never reached web-visible strings, parameters or extensions. They changed them only indirectly, when a faked GPU caused a blocklist entry to disable WebGL or a workaround to change behaviour.

**What the old switches were used for.** The Telemetry `gpu_process_integration_test.py` at M64 used them only to hit specific blocklist entries, for example "Hit id 34 from kSoftwareRenderingListEntries" (`.../64.0.3282.186/content_test_gpu_gpu_tests_gpu_process_integration_test.py:255-300`). The same file warns: "Faking a vendor and device ID can get the browser into a state where it won't launch."

**Conclusion.** "Like the old versions" meant blocklist and workaround emulation for testing Chromium's own GPU lists. It never meant full GPU emulation.

---

## 4. Where each GPU surface comes from in Chromium 159 (question 2)

| Surface | Path from OS/driver to the page at 159 | Source |
|---|---|---|
| WebGL `UNMASKED_RENDERER/VENDOR_WEBGL` | Blink `getParameter` → `ContextGL()->GetString` → GLES2 command buffer → `GLES2DecoderPassthroughImpl::DoGetString` `default:` → ANGLE `glGetString` → `Context` `mRendererString = mDisplay->generateRendererString(!isWebGL())` → backend description. **D3D11:** `Renderer11::getRendererDescription` = `DXGI_ADAPTER_DESC.Description` + `(0x%08X DeviceId)`, vendor from `GetVendorString(VendorId)`. **Vulkan:** `VkPhysicalDeviceProperties.deviceName/deviceID` + driverName. **GL:** native `GL_VENDOR`/`GL_RENDERER`. Masked `RENDERER`/`VENDOR` are the constants `WebKit WebGL`/`WebKit`. | `.cache/sources/angle-strings/159.0.8154.112/third_party_blink_renderer_modules_webgl_webgl_rendering_context_base.cc:4261,4356-4368`; `.../gpu_command_buffer_service_gles2_cmd_decoder_passthrough_doers.cc:1892-1916`; `.cache/sources/angle-strings/a7c66904.../src_libANGLE_Context.cpp:3677`; `.../src_libANGLE_renderer_d3d_d3d11_Renderer11.cpp:583-592,2360-2383,4377`; formats in `research/notes/R3-notes.md` finding 2 |
| D3D11 adapter selection | `Renderer11` picks the adapter by LUID (`--use-adapter-luid` → `EGL_ANGLE_platform_angle_d3d_luid`) or by vendor/device ID, else the first non-WARP adapter. `d3d11.dll` is loaded with a plain `LoadLibrary(TEXT("d3d11.dll"))`. | `Renderer11.cpp:700-730,866`; `.cache/sources/gpu-identity-options/159.0.8154.112/ui_gl_gl_display.cc:74-78`; `content_browser_gpu_gpu_data_manager_impl_private.cc:1280-1288` |
| WebGL parameters | Blink `GetIntParameter` → `GetIntegerv` → passthrough decoder → ANGLE caps. `Context::initCaps` clamps the backend caps centrally (`ANGLE_LIMIT_CAP`, WebGL texture-size limitation). On D3D11 the backend caps come from `d3d11::GenerateCaps`, which is **feature-level driven** (`GetMaximum2DTextureSize(featureLevel)` and so on). Exceptions: sample counts are resolved per format in `Context::updateCaps`, and vendor-keyed ANGLE features adjust caps; for example `skipVSConstantRegisterZero` (NVIDIA) lowers `MAX_VERTEX_UNIFORM_VECTORS` by one. | `src_libANGLE_Context.cpp:4290-4433`; `.cache/sources/gpu-identity-options/angle-a7c669049dfa/src_libANGLE_renderer_d3d_d3d11_renderer11_utils.cpp:1111-1285,2118-2135` |
| WebGL extensions | Passthrough `DoGetString(GL_EXTENSIONS)` → `feature_info_->extensions()`; WebGL-requestable extensions come from ANGLE's supported set. The blocklist can remove WebGL extensions (`GetDisabledWebGLExtensions`); there is no switch for that. | `gles2_cmd_decoder_passthrough_doers.cc:1904-1907`; `.cache/sources/gpu-lists/159.0.8154.112/gpu_config_gpu_util.cc:760-777` |
| Shader precision | ANGLE caps. D3D11 sets IEEE float for every precision (`setIEEEFloat`). Vulkan and SwiftShader report fp16 for low and medium. | `renderer11_utils.cpp:1170`; dev-host probe (section 6) |
| WebGPU adapter info | Blink `GPU::requestAdapter` → dawn::wire → `WebGPUDecoderImpl` → Dawn native adapter (D3D12 on Windows, Vulkan on Linux) → `GPUAdapter` copies `info.vendor/architecture`. These are derived by Dawn from PCI IDs via `gpu_info.json`. `device` and `description` are exposed only with `WebGPUDeveloperFeatures`. | `.cache/sources/angle-strings/159.0.8154.112/third_party_blink_renderer_modules_webgpu_gpu_adapter.cc:91-150`; `.cache/sources/webgpu-tiers/0538bada.../src_dawn_gpu_info.json` |
| WebGPU limits and features | Dawn adapter limits from the backend. Chromium forces tiered limits unless the `tiered_adapter_limits` toggle is disabled. Toggles come from `--enable/disable-dawn-features` and Finch params. A WebGPU adapter blocklist applies. | `.cache/sources/webgpu-tiers/159.0.8154.112/webgpu_decoder_impl.cc:56,1159-1180,1580-1610`; `research/hardware/webgpu-tiers.json` |
| Blocklist and workaround decisions | GPU process `GpuInit::InitializeAndStartSandbox` → `CollectBasicGraphicsInfo(command_line, &gpu_info_)` (Windows: DXGI plus registry; Linux: `angle::GetSystemInfo`) → `ComputeGpuFeatureInfo` (software rendering list, driver-bug list, command-line workarounds) → `CollectGraphicsInfo` (ANGLE GL strings) → recompute → `EnableSwiftShaderIfNeeded`. The result is sent to the browser for chrome://gpu and `SystemInfo.getInfo`. ANGLE and Dawn also apply their own vendor-keyed features. | `.cache/sources/gpu-identity-options/159.0.8154.112/gpu_ipc_service_gpu_init.cc:440-490,600-660`; `.cache/sources/chromium-source-of-truth/159.0.8154.112/gpu_config_gpu_info_collector.cc:493-590`; `gpu_config_gpu_info_collector_linux.cc:30-37` (fetched copy) |
| Media and video decode | `MediaCapabilities.decodingInfo` → `GpuVideoAcceleratorFactories::IsDecoderConfigSupportedOrUnknown` plus the `VideoDecodePerfHistory` database for `smooth`/`powerEfficient`. On Windows the GPU process enumerates `ID3D11VideoDevice::GetVideoDecoderProfile`. On Linux, `kAcceleratedVideoDecodeLinux` and `kAcceleratedVideoDecodeLinuxGL` (VA-API) are enabled by default at 159. The driver-bug list also carries video workarounds. | `.cache/sources/gpu-identity-options/159.0.8154.112/third_party_blink_renderer_modules_media_capabilities_media_capabilities.cc:763,1534-1583`; `media_gpu_windows_supported_profile_helpers.cc:55-58,308-310`; `.cache/sources/chromium-switches/159.0.8154.112/media_base_media_switches.cc:1502-1510` |
| Canvas, WebGL and page pixels | WebGL: ANGLE translates GLSL to HLSL, SPIR-V or GLSL, the driver compiles it and the hardware executes it. Canvas 2D and tiles: Skia (Graphite or Ganesh, chosen per GPU by feature status and Finch) rasterised in the GPU process. Composited by Viz. Every stage after translation is the driver and the hardware. | `plans/06-graphics.md` A1; dev-host probe (section 6) |

---

## 5. Mechanisms evaluated (questions 3 and 4)

### 5.1 Remaining switches in Chromium 159

**(a) `--gpu-vendor-id`, `--gpu-device-id`, `--gpu-sub-system-id`, `--gpu-revision`, `--gpu-driver-version`**

- **How they are read.** These still exist (`.cache/sources/chromium-switches/159.0.8154.112/gpu_config_gpu_switches.cc:95-113`). Their comments say they pass device info "from browser process to info collection GPU process". `CollectBasicGraphicsInfo(command_line, ...)` returns early with the command-line values if any is set (`gpu_info_collector.cc:493-549`).
- **Not forwarded to the main GPU process.** The browser appends them only for `GPU_PROCESS_KIND_INFO_COLLECTION`, for crash keys. They are not in `kSwitchNames` and not in `kGLSwitchesCopiedFromGpuProcessHost`, so the browser's own command line never reaches the sandboxed GPU process (`.cache/sources/gpu-identity-options/159.0.8154.112/content_browser_gpu_gpu_process_host.cc:1338-1388`; `.cache/sources/chromium-switches/159.0.8154.112/ui_gl_gl_switches.cc:197-219`).
- **Measured.** Passing them normally on Edge 159 changes nothing (`probes/cdp-ids-outproc.json`).

**(b) `--in-process-gpu` plus the switches above**

- **Why it works.** The GPU thread runs in the browser process and reads the browser command line. `GpuInit::InitializeInProcess` calls `CollectBasicGraphicsInfo(command_line, &gpu_info_)` (`gpu_init.cc:1143-1150`).
- **Measured on Edge 159** with Intel `0x9A49` (decimal 32902/39497) and driver `31.0.101.5186`:
  - `SystemInfo.getInfo` reported only that device.
  - The workaround list grew from 7 to 22 Intel-specific entries, including `max_msaa_sample_count_4`, `msaa_is_slow` and several D3D12 video and overlay workarounds.
  - `skia_graphite` changed from `enabled_on` to `disabled_off`.
  - A control run with `--in-process-gpu` alone changed nothing (`probes/cdp-ids-inproc2.json`, `probes/cdp-inproc-only.json`, `probes/cdp-base.json`).
- **Not affected:** WebGL strings, WebGL `MAX_SAMPLES` (still 8), WebGPU adapter info, and the actual hardware.
- **Cost.** GPU work moves into the browser process: no GPU-process isolation or sandbox, and a different crash behaviour. The switches are internal plumbing and can change without notice. Values are decimal (`StringToUint`).
- **Use.** This is the old switches' behaviour, recovered. It is best used as an **oracle** that checks devicelab's decision tables (plan 06 B2) against Chromium's own `GpuControlList` evaluation on any host.
- **Stock browsers.** Edge was measured; Chrome and Brave are inferred from the shared code (unverified). Linux is unverified.

**(c) `--gpu-launcher=<wrapper>`**

- **What it allows.** A wrapper is prepended to the GPU-process command line on every non-Android platform (`gpu_process_host.cc:1306,1414-1415`), so a wrapper could append the switches from (a) to the real GPU process.
- **Linux.** This is a documented debugging hook (unverified for this purpose).
- **Windows.** The wrapper must pass inherited Mojo handles on and runs under the GPU sandbox launch path. Not tried; **unverified**.
- **Assessment.** It gives the same surfaces as (b) without the in-process model.

**(d) Per-workaround switches and feature switches**

- **Workarounds.** Every driver-bug workaround name is accepted as a switch and copied to the GPU process (`gpu_process_host.cc:1398-1400`; `AppendWorkaroundsFromCommandLine` at `gpu_util.cc:779`). `--disable-gpu-driver-bug-workarounds` is copied too. Measured: `--max_msaa_sample_count_4` added that workaround on NVIDIA (`probes/cdp-wa-msaa4.json`), but WebGL `MAX_SAMPLES` stayed 8, because the passthrough decoder takes sample counts from ANGLE, not from Chromium's workaround.
- **Feature switches.** Each can be set individually: `--disable-webgl`, `--disable-webgl2`, `--disable-3d-apis`, `--disable-accelerated-2d-canvas`, `--disable-gpu-compositing`, `--disable-accelerated-video-decode` (`content_switches.cc:68-137`), `--enable/--disable-skia-graphite`, `--disable-gpu-rasterization` and `--ignore-gpu-blocklist` (`gpu_switches.cc`).
- **Gaps.** GPUInfo and chrome://gpu still show the host GPU. Blocklist-only effects that have no switch (`disabled_webgl_extensions`) cannot be reproduced.

**(e) `--enable-angle-features` / `--disable-angle-features`**

- **Measured on Edge 159.** Both are copied to the GPU process (`gpu_process_host.cc:270-272`).
  - `--disable-angle-features=skipVSConstantRegisterZero` raised `MAX_VERTEX_UNIFORM_VECTORS` from 4095 to 4096 on NVIDIA.
  - `--enable-angle-features=skipVSConstantRegisterZero` lowered it from 4096 to 4095 on WARP (`probes/cdp-nv-noskipvs.json`, `probes/cdp-warp-skipvs.json`).
- **Only features of the active backend apply.** `limitMaxMSAASamplesTo4` is a GL-backend feature (`.cache/sources/gpu-identity-options/angle-a7c669049dfa/FeaturesGL_autogen.h:233`) and had no effect on D3D11 (`probes/cdp-angle-msaa4.json`).
- **Use.** This lets a stock browser adopt the profile vendor's ANGLE workarounds where the backend allows it.

**(f) `--enable-dawn-features` / `--disable-dawn-features`**

- These feed Dawn toggles (`webgpu_decoder_impl.cc:1159-1180`), including disabling `tiered_adapter_limits`.
- They can apply the profile vendor's Dawn workarounds. They cannot change adapter identity, limits or features.

**(g) Backend and adapter choice**

- **Switches:** `--use-angle=d3d11|d3d11on12|d3d11-warp|vulkan|gl|swiftshader`, `--use-adapter-luid`, `--use-webgpu-adapter`, `--force-high-performance-gpu` (`ui_gl_gl_switches.cc:44-65,165-172`; `gpu_switches.cc:55-74`).
- **What they do.** They choose among devices that exist; they do not rename them. `--use-adapter-luid` makes a multi-GPU host serve several GPU profiles.
- **WARP.** Measured: WARP sets GPUInfo to `0xffff/0xffff` (the software path, so the blocklist is ignored), and WebGPU falls back to SwiftShader with `isFallbackAdapter: true`. `--use-webgpu-adapter=d3d12-warp` was ignored (`probes/cdp-warp-skipvs.json`, `probes/out-warp2.json`).

**(h) Test groups**

- `--gpu-blocklist-test-group` and `--gpu-driver-bug-list-test-group` only activate the test entries in the lists (`test_group` 1 and 2 at `gpu_config_software_rendering_list.json:1118,1131` and `gpu_config_gpu_driver_bug_list.json:695,964`).
- They are not useful for profiles.

### 5.2 Enterprise policies

- Of 1424 indexed policies, the only GPU-related ones are:
  - `HardwareAccelerationModeEnabled` (on/off);
  - `Disable3DAPIs` (WebGL off);
  - `DeviceHardwareVideoDecodingEnabled` (a ChromeOS device policy);
  - reporting policies.
- None sets an identity, a capability or a workaround (`research/emulation/chromium-policies.json` index).

### 5.3 CDP / DevTools and WebDriver BiDi

- **CDP.** The 159 `Emulation` domain has no GPU, WebGL or WebGPU command (`.cache/sources/cdp-protocol/159.0.8154.112/domains_Emulation.pdl`). `SystemInfo.getInfo` is read-only. `Browser.crashGpuProcess` is the only other GPU command.
- **BiDi.** chromium-bidi 17.0.2 has 14 `emulation.*` commands, none for graphics (`research/emulation/bidi-support.json`).
- **Shared role.** Both protocols serve only as the transport for the script overlay (5.4).

### 5.4 Page-level script overlay (CDP auto-attach, every realm)

**Changes (reported values only).**

- WebGL: `getParameter` (unmasked strings and every limit), `getSupportedExtensions`/`getExtension`, `getShaderPrecisionFormat`, `getContextAttributes`.
- WebGPU: `requestAdapter` → `info`, `limits`, `features`, `isFallbackAdapter`; `wgslLanguageFeatures`; `getPreferredCanvasFormat`.
- `MediaCapabilities.decodingInfo` and `VideoDecoder.isConfigSupported`.

**Realm coverage.** On Edge 159, CDP auto-attach with pause-on-start reaches all 13 realm types, including dedicated, shared and service workers and worklets (`research/emulation/realm-reach.json`, `research/notes/R5-notes.md` finding 5). OOPIF iframes are separate targets and must be attached too. `OffscreenCanvas` in workers is covered only through worker attachment.

**Still real.** Pixels; real limits enforced by ANGLE and Dawn; extension behaviour; actual precision; timing; video decode.

**Test-correctness gaps.**

- **Limits above the host's.** A reported limit higher than the host's lets the page try something the GPU rejects. A reported limit lower than the host's lets the page exceed it without the expected error, unless the overlay also wraps `texImage2D`, `renderbufferStorage`, `requestDevice({requiredLimits})` and similar.
- **Extensions.** An extension in the profile but not on the host cannot be provided. One on the host but not in the profile must be hidden in every entry point.
- **API surface.** Function identity, `toString` and property descriptors differ from native, which matters for tests that inspect the API surface.
- **Media.** `powerEfficient` claims are not matched by the real decode path.

**Rule needed: clamp only.** Run on a host whose GPU is a superset of the profile, and report only values at or below the host's. On Windows D3D11 almost any feature-level 11_1 GPU qualifies for WebGL (section 6). For WebGPU the host must sit at or above every tier and carry every feature.

**Other properties.**

- Works on stock Chrome, Edge and Brave, Windows and Linux, with no privileges.
- Per-version cost is low for code and moderate for data: a harvest per GPU × browser version × backend.
- This is what plans/04 §4.5–4.6 already specify. It is the only stock-browser mechanism that changes the web-visible identity on Windows.

### 5.5 OS- and driver-level shims

**Linux, Mesa driconf** (`.cache/sources/gpu-identity-options/ext/mesa_main_src_util_driconf.h:268-272,319,361-362`)

- **Options.** `force_gl_vendor` and `force_gl_renderer` override the GL strings. `mesa_extension_override` adds or removes GL extensions. `force_vk_vendor` overrides the Vulkan vendor ID, if the driver honours it (unverified per driver).
- **Effect on Chromium.** With ANGLE's default Linux GL backend, the WebGL string is `ANGLE (<GL_VENDOR>, <GL_RENDERER>, OpenGL x.y)` (R3 finding 2). ANGLE derives its vendor ID by substring-matching those strings (`src_libANGLE_renderer_gl_renderergl_utils.cpp:294-320`), so ANGLE's vendor-keyed GL workarounds follow the forced vendor.
- **Not covered.** GPUInfo PCI IDs come from `angle::GetSystemInfo` (`gpu_info_collector_linux.cc:30-37`). Whether that source is libpci or Vulkan in Chrome builds is **unverified**. Pixels come from the host driver or llvmpipe.
- **Blocklist interaction.** Chromium's software-rendering entries for llvmpipe match on the GL renderer string, so forcing the string bypasses them. This must be modelled deliberately.
- **Other properties.** Configured per user (`~/.drirc`) or per environment. Mesa only: not the NVIDIA proprietary driver. Whether the GPU sandbox lets the driver read drirc is **unverified, needs a probe**.

**Linux and Windows, Khronos Vulkan Profiles layer** (`.cache/sources/gpu-identity-options/ext/vulkan-profiles_main_layer_TUTORIAL.md:21,60-120`)

- **What it does.** It "can modify the results of Vulkan PhysicalDevice queries based on a profiles file". It "cannot add emulated capabilities that do not already exist" and "does not enforce" what it simulates.
- **Reach.** It covers ANGLE-Vulkan and Dawn-Vulkan, so the WebGPU limits and features on Linux.
- **Unverified.** Whether this layer revision overrides `deviceName`/`vendorID`/`deviceID` was not confirmed, though its predecessor, the LunarG device-simulation layer, did.
- **Platform.** Chrome on Windows uses D3D11 and D3D12, so the layer only matters there with `--use-angle=vulkan`, which gives the wrong string template for Windows profiles.
- **Unenforced limits.** Lowered limits are reported but not enforced, so the page can exceed them. This is the same gap as the overlay, one level lower.
- **Needs a probe:** whether the GPU process honours the `VK_LOADER_LAYERS_ENABLE` or `VK_INSTANCE_LAYERS` environment variables and `VK_ADD_LAYER_PATH` under the sandbox.

**Windows, DXVK as native `dxgi.dll`/`d3d11.dll`** (`.cache/sources/gpu-identity-options/ext/dxvk_master_dxvk.conf:109-125,223`)

- **Options.** `dxgi.customVendorId`, `dxgi.customDeviceId`, `dxgi.customDeviceDesc` and `d3d11.maxFeatureLevel`.
- **Effect.** ANGLE would build the exact D3D11 string template from the spoofed description and ID, and apply the profile vendor's ANGLE features. Chromium's DXGI-based GPUInfo would also see the spoofed IDs.
- **Costs:**
  - DXVK on native Windows is not a supported configuration.
  - ANGLE loads `d3d11.dll` with a plain `LoadLibrary` (`Renderer11.cpp:866`), but whether Chromium's process mitigations still search the application directory is **unverified**.
  - The driver version and date come from the registry and stay real (unverified).
  - Dawn uses D3D12, which DXVK does not implement.
  - DXVK has no D3D11 video decode, so hardware decode disappears.
  - Pixels become DXVK-over-Vulkan output, which matches neither the host's native output nor the target's.
- **Privileges.** Write access to the browser's install directory (admin for Program Files installs).
- **Verdict.** Not recommended.

**API hooking (Detours or similar) inside the GPU process.** The same surfaces as DXVK, without its translation. It requires code injection into a sandboxed child process of a signed browser and breaks with Windows mitigations and every update. Not recommended.

**Virtual GPUs**

- **What they show.** VMware SVGA, Hyper-V basic display and virtio-gpu (virgl/venus) present their own identity. A Linux guest with Mesa can combine virgl with driconf string overrides.
- **Assessment.** These are a way to get a GPU, not the profile's GPU.

**Passthrough and partitioning**

- **Passthrough (VFIO, Hyper-V DDA) and GPU partitioning (GPU-P).** Expected to show the physical GPU's identity and behaviour, with the vendor driver inside the guest. Consumer-GPU support for GPU-P is **unverified** (vendor docs not fetched this pass).
- **Vendor vGPU (NVIDIA vGPU, AMD MxGPU, Intel SR-IOV).** Expected to present datacenter or virtual-function device names (**unverified**).
- **Assessment.** These pack real hardware densely. They do not emulate a GPU.

### 5.6 Software renderer plus overridden identity

**WARP (Windows), measured.** WARP's D3D11 WebGL surface is almost identical to a hardware D3D11 GPU:

- the same 33 WebGL2 extensions;
- identical precision formats;
- 4 of 47 parameters differ (`MAX_SAMPLES` 16 vs 8, and three vertex-uniform values from the NVIDIA-only `skipVSConstantRegisterZero`).

Its pixels differ, and it gives no WebGPU on D3D12; WebGPU falls back to SwiftShader.

**SwiftShader, measured.** Very different from D3D11 hardware:

- 27 of 47 parameters differ;
- 5 extensions are missing and 3 are added;
- fp16 mediump.

**Fit.** WARP plus identity overlay (or plus the patched build) is a good deterministic baseline for Windows D3D11 profiles. SwiftShader suits Linux Vulkan-style profiles only. Neither yields the target GPU's pixels.

### 5.7 Patching Chromium (the devicelab Chromium build)

**Hook points.** Each hook replaces the value at its source and, where possible, enforces it. Line counts are devicelab estimates, not measured.

| Hook | File / function | What it gives | Est. lines |
|---|---|---|---|
| GPUInfo | `gpu/config/gpu_info_collector.cc` `CollectBasicGraphicsInfo` (plus the Windows `CollectDriverInfoD3D`/DX12/Vulkan info, and Linux `angle::GetSystemInfo` fill) | Native blocklist and workaround evaluation, chrome://gpu, `SystemInfo` | 100–200 |
| ANGLE identity | `third_party/angle/src/libANGLE/Display.cpp` `generateRendererString` / `Renderer11::getRendererDescription`, `getVendorString`, `getAdapterIdentifier` | Unmasked strings in the exact backend template; ANGLE's vendor-keyed features follow the profile (needs care: features are workarounds for real driver bugs) | 80–150 |
| ANGLE caps | `Context::initCaps` (already the central `ANGLE_LIMIT_CAP` clamp point), extension enable set, precision caps | WebGL parameters, extensions and precision, **reported and enforced** together (lower only) | 150–300 |
| Dawn adapter | `third_party/dawn/src/dawn/native/Adapter.cpp` (info, limits before tiering, features) or Chromium `webgpu_decoder_impl.cc` adapter filtering | WebGPU info, limits and features, enforced (lower only) | 150–300 |
| Media | GPU supported-config lists (`media/gpu/windows/supported_profile_helpers.cc`, VA-API equivalents), `media_capabilities.cc` decision inputs | Reported decode support and `powerEfficient`; real decode still uses the host | 150–300 |
| Plumbing | the `--devicelab-profile` parse in the browser, passed to the GPU process via `kSwitchNames` / `GpuPreferences`, and to ANGLE via EGL display attributes | – | 150–300 |

**Size.** Total about 800–1,500 lines across chromium/src, ANGLE and Dawn (three repositories, so three patch queues).

**Maintenance (estimate).**

- `Context.cpp`, `webgpu_decoder_impl.cc`, `gpu_init.cc` and the Dawn adapter change most milestones.
- Expect 0.5–2 engineer-days per milestone for the GPU hooks, plus CI for Windows and Linux, on top of the build infrastructure plans/04 §5.3 already budgets.

**Browsers.**

- Applies to the devicelab Chromium build, and to Brave built from source (brave-core layers over Chromium, so the patches apply beneath it; not verified).
- **Cannot** apply to Edge (closed source) or to Google-branded Chrome.
- A patched Chromium presents Chrome's identity through other hooks, but it is not the stock binary.

**Still real.** Pixels, actual precision, performance and decode hardware. Capabilities the host lacks cannot be added: reporting more than the host has is unbacked, in violation of PLAN principle 4.

---

## 6. Dev-host measurements (Edge 159, RTX 5070 Ti)

Probe: `.cache/sources/gpu-identity-options/probes/probe.html` and `cdp-probe.mjs`. Outputs are alongside.

| Run | Unmasked renderer | WebGL2 params differing from default (of 47) | Extensions vs default (33) | Precision | WebGL pixel hash | Canvas 2D hash | WebGPU |
|---|---|---|---|---|---|---|---|
| default (D3D11) | `ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)` | – | – | IEEE everywhere | `24962489` | `d392784a` | nvidia/blackwell, 25 features |
| d3d11on12 | `... Direct3D11on12 ...` | 0 | same | same | `24962489` | `d392784a` | – |
| vulkan (same GPU) | `ANGLE (NVIDIA, Vulkan 1.4.357 (NVIDIA NVIDIA GeForce RTX 5070 Ti (0x00002C05)), NVIDIA)` | 27 | −3 | fp16 low/medium | `24962489` | `324d7c77` | – |
| d3d11-warp | `ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)` | 4 | same | same | `13ef9436` | `ddb57a7a` | google/swiftshader fallback; 7 fewer and 3 extra features; 18 lower limits |
| swiftshader | `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)` | 27 | −5 / +3 | fp16 low/medium | `75cc0fc0` | `5ff16718` | – |

**Readings.**

- On Windows D3D11, almost the whole WebGL parameter, extension and precision surface is fixed by the feature level. A capable host can carry any Windows D3D11 profile's WebGL caps exactly, either with clamping (patched build) or with a reported overlay plus ANGLE feature switches.
- Pixels follow the hardware and the raster backend: the same GPU gives the same WebGL hash across D3D11 and Vulkan. Canvas 2D output changes with the backend even on the same GPU. Different devices (WARP, SwiftShader) give different hashes.
- Media `smooth` and `powerEfficient` varied between runs on the same host. Treat them as host- and history-dependent.

**Limits of this data.** One host and one GPU. M1 GPUs need the same probe on reference hosts (R3.2).

---

## 7. Can any approach give full fidelity without the hardware? (question 5)

**No.** None can.

**What only the real GPU and driver produce:**

- **Pixels.** WebGL output, GPU-rasterised Canvas 2D, page tiles and video frames. Rasterisation rules, texture filtering, MSAA patterns, transcendental-function accuracy, dithering and the driver's shader compiler all differ by vendor and driver version. WARP and SwiftShader are their own reference implementations. No reference renderer imitates NVIDIA, AMD or Intel output.
- **Actual arithmetic precision and driver bugs,** as opposed to reported precision formats and workaround names.
- **Performance and timing.** Frame times, shader compile time and `timestamp-query` values.
- **Hardware video decode and encode.** Codec and profile support, power efficiency, and output formats.
- **Capabilities above the host's.** A host cannot offer more texture size, more features or more extensions than it has. Every mechanism here, including the Vulkan Profiles layer by its own documentation, can only lower capabilities.

**The closest combination** is the three-tier arrangement in section 8. Its remaining gap is exactly the list above. In the applied report, pixel, timing and video-decode fields carry `approximate`, or a distinct status, unless the session runs on matching hardware.

---

## 8. Recommendation

Adopt three GPU fidelity tiers. Each session declares its tier, and the applied report states it per field.

**1. `identity` tier: stock Chrome, Edge and Brave on any capable host. New default when no matching host is free.**

- **Host selection.** The grid picks any host whose GPU is a superset of the profile: every WebGL cap and extension, and every WebGPU tier and feature, at or above the profile's. On Windows D3D11 almost any feature-level 11_1 GPU, or WARP for WebGL-only runs, satisfies the WebGL side.
- **Decisions.** devicelab's decision tables (plan 06 B2) compute the profile GPU's workarounds and feature status. They are applied with:
  - per-workaround switches plus `--disable-gpu-driver-bug-workarounds`;
  - feature switches;
  - `--enable/--disable-angle-features` for the profile vendor's ANGLE features, which changes vendor-keyed WebGL caps natively;
  - `--enable/--disable-dawn-features`.
- **Oracle for the tables.** `--in-process-gpu` with `--gpu-vendor-id/--gpu-device-id/--gpu-driver-version` is used in CI as an oracle on any host, to check the tables against Chromium's own evaluation for every profile GPU and milestone.
- **Web-visible values.** WebGL strings, parameters, extensions and precision; WebGPU info, limits and features; and media capabilities are reported through the all-realm CDP overlay. It follows a clamp-only rule and wraps the entry points that enforce limits (texture and renderbuffer sizes, `requestDevice` required limits and features, `getExtension`), so reported and enforced values agree.
- **Pixels, timing and decode** are the host's and are reported `approximate`.
- **Linux follow-up.** After a probe, Linux can replace parts of the overlay with native values through Mesa driconf strings and the Vulkan Profiles layer, on Mesa hosts.

**2. `native` tier: the devicelab Chromium build, and Brave built from source.**

- The hooks in 5.7 put identity, caps, WebGPU values and media answers at their source, with ANGLE `initCaps` and the Dawn adapter enforcing the lowered limits. Values are native in every realm and need no script.
- This is the highest fidelity possible without matching hardware.
- Pixels, timing and decode are still the host's.

**3. `hardware` tier: matching GPU and driver. The reference.**

- Required for pixel-comparison suites, the GPU performance calibration (plans/07), video-decode tests, the harvests that feed tiers 1 and 2, and their validation.
- Reduce the host count with:
  - multi-GPU hosts selected with `--use-adapter-luid` and WebGPU adapter selection (Dawn's LUID behaviour is unverified);
  - VMs with passthrough or GPU-P on dense servers.

**Optional `deterministic-software` pixel path.** WARP for Windows profiles and SwiftShader otherwise, combined with tier 1 or 2. Use it for reproducible baselines, labelled as not the target GPU's pixels.

**Why this answers the user's objection.** Host-matching becomes the reference rather than a prerequisite:

- every profile runs on any capable host with the profile's identity, capabilities and decisions;
- the devicelab build makes those values native and enforced;
- the remaining gap (pixels, precision behaviour, performance, decode hardware) is physical, so it is stated, not hidden.

**Plan corrections that follow** (not made; plan files belong to their owners):

- plans/04 §4.2 and §4.6 and the report example (`via: 'switch:--gpu-testing-device-id'`) should drop the `--gpu-testing-*` switches and use the mechanisms above.
- plans/04's Firefox table names `webgl.vendor-string-override` and `webgl.renderer-string-override`. At `FIREFOX_162_0_1_RELEASE` the prefs are `webgl.override-unmasked-renderer` and `webgl.override-unmasked-vendor`, and the renderer value then passes through `SanitizeRenderer` (`.cache/sources/angle-strings/FIREFOX_162_0_1_RELEASE/modules_libpref_init_StaticPrefList.yaml:21181-21199`; `dom_canvas_ClientWebGLContext.cpp:2507-2540`). This is a native, enforced-by-design identity mechanism for stock Firefox.
- plans/06 B2's acceptance ("decisions match chrome://gpu on a real host") can also run on any host through the in-process oracle.

---

## 9. Suggested replacement text for D-011 (Part I only; superseded by section 21)

This text covers only the identity tiers. Section 21 replaces it once the virtual-GPU study (Part II) is accepted.

```markdown
## D-011 (2026-12-20): GPU identity in full mode without matching hardware
- **Finding (R5, follow-up in `research/gpu-identity-options.md`):** `--gpu-testing-*` were removed in M65 (Chromium bc1acbd2, crbug 801331). They only faked GPUInfo for blocklist and driver-bug decisions and chrome://gpu; WebGL strings, parameters and extensions always came from the driver, so they never emulated a GPU for pages. At 159, the same decision-level effect is available on stock browsers through `--in-process-gpu` with the internal `--gpu-vendor-id`, `--gpu-device-id` and `--gpu-driver-version` switches (measured on Edge 159), through per-workaround and feature switches, and through `--enable/--disable-angle-features` and `--enable/--disable-dawn-features`, which also change vendor-keyed WebGL caps. No switch, policy, CDP or BiDi command changes the WebGL unmasked strings, the WebGPU adapter info, limits or features, or the media capabilities. Pixels, real precision, performance and hardware decode come only from the real GPU; no mechanism can report capabilities above the host's.
- **Evidence:** `research/gpu-identity-options.md`, `.cache/sources/gpu-identity-options/` (including dev-host probes), `research/emulation/chromium-switches.json`, `research/notes/R5-notes.md`.
- **Decision (proposed):** three GPU fidelity tiers, recorded per field in the applied report. (1) `identity`: stock browsers on any host whose GPU is a superset of the profile; decisions through workaround, feature, ANGLE and Dawn switches computed from the profile; web-visible GPU values through the all-realm CDP overlay, lower-only and enforced at the wrapped entry points; pixels, timing and decode `approximate`. (2) `native`: the devicelab Chromium build (and Brave from source) with GPUInfo, ANGLE identity and caps, Dawn adapter and media hooks that report and enforce the profile; pixels still the host's. (3) `hardware`: a matching GPU (physical, multi-GPU host via `--use-adapter-luid`, or VM passthrough/GPU-P) for pixel, performance and video tests, harvests and validation. `--in-process-gpu` with the internal ID switches serves as a CI oracle for devicelab's decision tables. Linux may add Mesa driconf and the Vulkan Profiles layer after a probe.
- **Feeds:** ADR 7, plans/04 §4.2, §4.5, §4.6 and §5.2, plans/06 B1–B4 and C1, plans/07 GPU calibration.
```

---

## 10. Unverified items and probes needed

1. Chrome 159 and Brave 1.101 behaviour for every switch result in section 5.1. They are inferred from the shared Chromium source; Brave's `kWebGLBalancedFingerprintingProtection` (`research/browsers/brave-diff.json`) may alter WebGL values and is unmeasured.
2. All Linux behaviour:
   - `--in-process-gpu` with the ID switches;
   - Mesa driconf under the GPU sandbox;
   - whether the Chrome build's `angle::GetSystemInfo` uses libpci or Vulkan;
   - the Vulkan Profiles layer under the sandbox, and its `deviceName`/`vendorID`/`deviceID` overrides;
   - `force_vk_vendor` support per Mesa driver;
   - WebGPU availability on Linux at 159.
3. `--gpu-launcher` wrappers on Windows (handle inheritance under the GPU sandbox).
4. DXVK-native loading in Chromium's GPU process, and its effect on GPUInfo driver version and on Dawn.
5. Consumer-GPU support and the guest-visible identity for Hyper-V GPU-P and vendor vGPU (docs not fetched).
6. Whether Dawn honours `--use-adapter-luid` for WebGPU adapter choice. Which adapter the media decoder uses on multi-GPU hosts.
7. Patch-size and per-milestone maintenance figures in 5.7 are estimates, not measurements.
8. All measurements are from one non-reference dev host. M1 GPUs need the probe on reference hosts.


---
---

# Part II. Design study: a virtual GPU that behaves like the target card

**Goal.** For any profile GPU, without owning that card, make the session's GPU *behave* like the target card on hardware devicelab owns:

- capabilities;
- numerical behaviour;
- rendering output;
- driver workarounds;
- video capabilities;
- performance.

The user has ruled out owning one of every card. The scope rule still applies: this is test-emulation fidelity, and evasion of detection systems is not evaluated.

**Fidelity vocabulary used below:**

- **exact:** bit-identical to the real card for every input in the layer's domain.
- **close on corpus:** matches the real card on a defined probe corpus within stated bounds (bit-exact share, ULP bound, pixel metric), with the bounds measured on held-out validation cards.
- **approximate:** behaves in the target's direction, with no bound that transfers to arbitrary pages.
- **predicted:** comes from a model fitted without a capture of that card. It may not be reported as backed (PLAN principle 4) until validated.

Cost figures marked *(estimate)* are devicelab engineering estimates, not measurements.

## 11. Architecture overview

Candidate architecture: one virtual GPU device, "vgpu", used by the devicelab Chromium build, with a reduced variant for stock browsers on Linux.

```text
 Blink (WebGL / WebGPU / Canvas / media)                        devicelab profile (gpu part):
   | command buffers                                              identity, caps tables, quirk models,
   v                                                              cost model, video tables
 GPU process (devicelab Chromium build)
   |- GPUInfo hook -------------- profile identity --> blocklist + workarounds (layer C, Chromium's own lists)
   |- ANGLE (Vulkan backend) ---- renderer-string hook: profile's backend template (layer A)
   |     '- vendor-keyed ANGLE features chosen from the profile's backend and vendor (layer C)
   |- Dawn (Vulkan backend) ----- adapter info, limits, features from the profile; Dawn toggles (A, C)
   |- media --------------------- supported-config tables per GPU generation (layer E)
   '- Vulkan device, one of:
        (1) vgpu-sw: SwiftShader-fork ICD with profile caps + quirk models (B) + cost clock (D)   full control, slow
        (2) vgpu-hw: host GPU + translator-level quirk injection in ANGLE/Tint (B, partial)       fast, partial
```

**Why Vulkan as the execution API.** The vgpu has to run both ANGLE (WebGL) and Dawn (WebGPU), and Chromium's software path already runs both on a Vulkan ICD:

- ANGLE runs on SwiftShader through `--use-angle=swiftshader`.
- Dawn runs on SwiftShader through `--use-webgpu-adapter=swiftshader` (dev-host probe, section 6).

The *reported* backend template (D3D11 for Windows profiles) is produced by the layer-A string hook, independently of the execution API.

## 12. Layer A: identity and capabilities

**What must match:**

- the WebGL unmasked strings, the 47+ WebGL parameters, the extension list in order, the precision formats and the context-attribute defaults;
- WebGPU `info` (vendor, architecture, subgroup sizes, `isFallbackAdapter`), limits after Chromium's tiering, features, WGSL language features and the preferred canvas format;
- the GPUInfo fields that feed layer C.

**Data sources that need no hardware.**

| Source | What it gives | Evidence | Gaps |
|---|---|---|---|
| vulkan.gpuinfo.org | 52,702 Vulkan reports (count read 2026-12-20), per device and driver version and OS: properties, limits, features, extensions, formats, queue families. `api/v3/getprofile.php?id=<report>` exports a report as a **Vulkan Profiles-schema JSON "for device simulation"** | `.cache/sources/gpu-identity-options/ext/vulkan.gpuinfo.org_api_v3_getprofile.php:22-86`; repo README (AGPL-3.0 back end; data terms **unverified**) | No D3D11/D3D12 data. Coverage of exact driver versions varies. Community-submitted, so needs plausibility checks |
| opengl.gpuinfo.org, opengles.gpuinfo.org | 17,935 GL and 8,392 GLES reports: GL strings, limits, extensions | `getreportcount.php` answers | Same caveats |
| Dawn `src/dawn/gpu_info.json` | Vendor and architecture by PCI vendor and device ID (the WebGPU `info.vendor/architecture` mapping) | `.cache/sources/webgpu-tiers/0538bada.../src_dawn_gpu_info.json`; `research/notes/R3-notes.md` finding 5 | Exact for the mapping only |
| Dawn `Limits.cpp` tiers | Chromium rounds adapter limits down to tiers, so many cards share identical limit sets | `research/hardware/webgpu-tiers.json`; `.cache/sources/webgpu-tiers/0538bada.../src_dawn_native_Limits.cpp` | Raw backend limits are still needed to pick the tier |
| ANGLE D3D11 caps code | On D3D11 most WebGL caps are feature-level constants. The rest come from per-format support and vendor-keyed features (`skipVSConstantRegisterZero` changes `MAX_VERTEX_UNIFORM_VECTORS`) | `.cache/sources/gpu-identity-options/angle-a7c669049dfa/src_libANGLE_renderer_d3d_d3d11_renderer11_utils.cpp:1111-1285,2118-2135`; measured WARP vs NVIDIA (section 6): 4 of 47 parameters differ, same extensions, same precision | `CheckFormatSupport` answers per GPU are not in any public database |
| Vendor video matrices | Layer E (section 16) | – | – |
| Chromium lists | Layer C (section 15) | – | – |

**Technique: replay capability data through the browser's own caps code, rather than hand-writing caps tables.**

- **Linux GL profiles.** Feed a gpuinfo GL report through ANGLE's GL-backend caps code (`renderergl_utils.cpp` `GenerateCaps`) via a mock `FunctionsGL` that answers `glGetString`/`glGetIntegerv` from the report. The output is ANGLE's own WebGL caps for that driver.
- **Vulkan (ANGLE-Vulkan and Dawn-Vulkan).** Feed the gpuinfo Vulkan profile into the vgpu ICD, or into `VK_LAYER_KHRONOS_profiles` on stock Linux. ANGLE and Dawn then compute their caps, tiers and features themselves.
- **Windows D3D11/D3D12 profiles.** No public database exists. Run ANGLE's `GenerateCaps`/`InitializeFeatures` and Dawn's D3D12 adapter code in a harness with a mock device whose answers (feature level, format support, D3D12 options, adapter description) come from a **one-time capture per card** (section 18) or are derived per architecture. Because D3D11 caps are mostly feature-level constants and WebGPU limits are tiered, the per-card data is small. That is an inference from section 6 and the ANGLE source, and needs validation across vendors.

**Where to inject.**

| Option | Surfaces | Raises limits above host? | Stock browser? | Cost |
|---|---|---|---|---|
| A1: devicelab build hooks (Part I §5.7): ANGLE `generateRendererString` and `Context::initCaps`, Dawn adapter, GPUInfo | all, native, enforced | **no** on a hardware device; yes when the device is the vgpu ICD (software implements what it reports) | no | 800–1,500 lines *(estimate)* |
| A2: vgpu ICD (SwiftShader fork) reporting the profile's Vulkan properties | Vulkan-derived caps for ANGLE-Vulkan and Dawn-Vulkan; identity in the Vulkan template | **yes**: SwiftShader limits are compile-time constants (`src/Device/Config.hpp`), and the fork implements the larger values | Linux via `VK_DRIVER_FILES`/`VK_ICD_FILENAMES` with `--use-angle=vulkan` (unverified probe); Windows only by replacing the bundled `vk_swiftshader.dll` (unverified, and the stock GPUInfo then takes the `SwANGLE` software path, `gpu_info_collector.cc:560-578`) | fork maintenance, see section 13 |
| A3: `VK_LAYER_KHRONOS_profiles` over a real or software ICD | as A2, but **lower only**, and not enforced by the layer | no ("cannot add emulated capabilities", tutorial line 21) | Linux stock (probe pending) | low |
| A4: CDP overlay (Part I §5.4) | reported only | no | yes, all three, Windows and Linux | low |

**Template problem.** A Vulkan device yields the Vulkan renderer-string template, and Linux-default profiles use the GL template. Options:

- the A1 string hook in the devicelab build;
- on stock Linux, Mesa Zink (GL over Vulkan) on top of the vgpu ICD, with `force_gl_vendor/renderer` (driconf.h:268-272), which yields the GL template. **Unverified**: Zink adds its own GL-to-Vulkan numeric translation.

**Fidelity ceiling.** **Exact** for every value a page can query, in the devicelab build with A1+A2, for each card whose data is captured or replayed. Validation is section 19. On stock Windows only reported values (A4) are possible. On stock Linux, native values (A2/A3) are possible after the probe.

**Open questions:**

- Per-card D3D11 format-support and D3D12 options capture.
- gpuinfo data licence.
- Whether replayed GL/Vulkan reports from a different driver version than the profile's are acceptable.
- Whether Chrome's GPU sandbox allows a custom ICD or layer on Linux.

## 13. Layer B: numerical behaviour

**What the APIs fix, and what they leave to the vendor.**

| Behaviour | Fixed by spec (same on every conformant card)? | Evidence |
|---|---|---|
| fp32 add/mul/div/sqrt precision | D3D11: 0.5 ULP for the unfused steps; sqrt and rcp 1 ULP. Vulkan: per-instruction ULP table | D3D11.3 functional spec (`.cache/sources/gpu-identity-options/ext/d3d11_3_functionalspec.txt`: "Fused operations ... 0.5 ULP", "sqrt and rcp have 1 ULP tolerance"); `ext/vulkan-docs_main_appendices_spirvenv.adoc:3992-4070` |
| Transcendentals (sin, cos, exp, log, pow, atan) | **No**, only bounds. Vulkan: sin/cos absolute error ≤ 2^-11 in [-π, π]; exp 3+2·\|x\| ULP; atan 4096 ULP. D3D11: `sincos`, `exp` and `log` have their own tolerances | `spirvenv.adoc:4215-4249`; D3D11 spec §22.10 |
| Denormals | D3D11: **fp32 denorms must be flushed** to sign-preserved zero on input and output of float math (data movement excepted). Vulkan: implementation-chosen, with `denormBehaviorIndependence` and the `DenormFlushToZero` execution mode | D3D11 spec text; `spirvenv.adoc:1446-1456` |
| NaN/Inf rules | D3D11 fixes the IEEE results (0/0 = NaN, comparisons with NaN false, ...). The NaN bit pattern may change | D3D11 spec text |
| FMA contraction | **No.** D3D11 allows fused `mad`/`dp*` "no less accurate than the worst serial ordering". Vulkan contracts unless `NoContraction` is set. The choice is the driver compiler's | D3D11 spec text; `spirvenv.adoc:3767,3964-3980` |
| fp16 / mediump | D3D11 path: ANGLE uses fp32 everywhere (precision formats report IEEE). Vulkan/GL: mediump may be fp16 (measured: SwiftShader and NVIDIA-Vulkan report fp16 low/medium) | section 6 |
| Derivatives (coarse vs fine) | **No** for the default `ddx`/`dFdx` | D3D11 spec §22 (deriv_rtx coarse/fine) |
| Texture filtering weights | **Partly.** D3D11 requires at least 8 bits of subtexel precision; vendors may exceed it, and the rounding is vendor-specific | D3D11 spec ("required subtexel precision (8 bits)") |
| Rasterisation | D3D11 **fixes** the top-left rule and the fixed-point snapping, so non-MSAA coverage should match across D3D11 vendors (hypothesis to validate) | D3D11 spec §3.4 |
| MSAA sample positions | D3D11 defines standard patterns, obtained by requesting `D3D11_STANDARD_MULTISAMPLE_PATTERN`. Otherwise driver-defined. Which quality level ANGLE requests is **unverified** | D3D11 spec text |
| Blending precision (unorm8 rounding, sRGB) | **No**, within tolerance | D3D11 spec format-conversion rules |

**Candidates.**

**B1: vgpu-sw, a SwiftShader fork with per-architecture quirk models.**

- **Why SwiftShader.** It is the CPU Vulkan 1.3 implementation Chromium already bundles: Apache-2.0, Reactor JIT on LLVM or Subzero (`ext/swiftshader_master_README.md`, lines 86-125).
- **Where the quirks go.** Its transcendental functions are centralised: `Sin`, `Cos`, `Exp2`, `Log2`, `Pow` and `Atan` take a `relaxedPrecision` flag (`ext/swiftshader_master_src_Pipeline_ShaderCore.cpp:189-474`). Those functions are the natural injection point for vendor models. Other hook points are the sampler (filter weights), the rasteriser (sample positions), the blender (rounding) and a contraction policy in the SPIR-V-to-Reactor lowering.
- **Per-API modes.** A D3D11 mode (flush denormals, fp32 mediump, standard patterns) for Windows profiles, and Vulkan or GL modes for Linux.
- **lavapipe (Mesa, MIT) as an alternative.** It would need the same work. SwiftShader is preferred because Chromium already ships and tests it.

**B2: vgpu-hw, host GPU plus translator-level quirk injection.**

- **How.** ANGLE's translator and Tint already run rewrite passes. They could replace transcendental calls with exact software models of the target's function in IEEE fp32 arithmetic, marked `precise`/`NoContraction`. They could replace hardware filtering with manual fetches plus the target's fixed-point weights (costly), and set sample positions through programmable sample locations (`VK_EXT_sample_locations`, D3D12 programmable sample positions) where the host supports them.
- **Keeps** most of the host's speed.
- **Cannot** control the host compiler's own contraction and scheduling beyond `precise`. Inherits the host's rasterisation and blending.

**How to obtain models from a once-per-card capture.**

- **Unary transcendentals.** The output for all 2^32 fp32 inputs can be captured with a compute shader in seconds per function (an exhaustive sweep) on the real card, through WebGPU in the stock browser.
- **Identifying the hardware algorithm.** Hardware special-function units are deterministic table-plus-interpolation designs, so the exact parameters can often be searched for and checked exhaustively. Prior art on NVIDIA's multifunction interpolator (Oberman and Siu, ARITH 2005) is **not fetched, unverified**.
- **Driver dependence.** What WebGL exposes also depends on the driver compiler, for example range reduction emitted around the hardware instruction. Models are therefore keyed by architecture and driver branch.
- **Texture filtering weights, blend rounding and sample positions** are probed with small synthetic scenes and are expected to be identifiable exactly. That expectation is a hypothesis.

**Fidelity ceiling.**

- **Exact** for spec-fixed behaviour.
- **Exact** for identified deterministic units (transcendentals, filter weights, blend rounding, sample positions) per architecture and driver branch, where identification succeeds. This is research.
- **Close on corpus** for whole shaders, because driver-compiler choices (FMA contraction, reassociation, instruction selection, fast-math) vary per shader and cannot be reproduced without the vendor compiler.
- **Approximate** for arbitrary complex shaders and therefore for complex pixels.

**Cost** *(estimate)*: SwiftShader fork 1–2 engineers for 6–12 months to reach the first two architectures. Each further architecture: capture plus fitting, days to weeks.

**Open questions:**

- Does D3D11 rasterisation coverage match across vendors (the test for "D3D11 fixes it")?
- How stable are models across driver versions?
- How much of GPU-rasterised Canvas 2D and page output can be driven through vgpu, since Skia's GPU path would then also run on it?

## 14. Rendering output (composition of A, B, C)

**Sources of pixels.** Canvas 2D and page tiles are rasterised by Skia on the GPU (Graphite or Ganesh). The Skia backend and its anti-aliasing path are decided per GPU by feature status, Finch and workarounds; for example `msaa_is_slow` appeared in the Intel-faked workaround set (`probes/cdp-ids-inproc2.json`) and steers Skia's anti-aliasing choice. So pixels need:

- layer C decisions, which choose the Skia and ANGLE paths;
- layer B behaviour on the device that executes them.

**Measured.** The same GPU gives the same WebGL hash across D3D11, D3D11on12 and Vulkan, but a different Canvas 2D hash for Vulkan (section 6). Path choice matters as much as hardware.

**Ceiling.**

- **Close on corpus** for the reference scene library (plan 06 D5 and L).
- **Approximate** for arbitrary pages.
- Bit-exact pixels for arbitrary content remain out of reach without the vendor's driver compiler.

## 15. Layer C: driver behaviour

**C1: Chromium's lists, keyed on GPUInfo.**

- **Mechanism.** Supplying the profile's identity to `CollectBasicGraphicsInfo` (devicelab build) makes Chromium's own `GpuControlList` activate exactly the target's blocklist entries and workarounds.
- **Measured.** The in-process oracle on Edge 159 produced 22 workarounds for an Intel identity, including video and overlay workarounds and `skia_graphite: disabled_off` (Part I §5.1).
- **Fidelity: exact.** It is the same code with the same inputs. Conditional entries need the profile's driver version and GL strings (`research/notes/R3-notes.md` finding 1).

**C2: ANGLE and Dawn vendor-keyed features.**

- These are keyed on the adapter vendor and device and the driver version (`renderer11_utils.cpp:2118-2135`). With a vgpu device, ANGLE runs its *Vulkan* backend, so the target's *D3D11* backend features would not be computed.
- **Two classes:**
  - features that change **reported values** (for example `skipVSConstantRegisterZero`) are reproduced through layer A tables;
  - features that change **semantics** (shader rewrites that work around a driver bug) exist because the real driver misbehaves. On the real card the page sees *correct* output with that workaround, so the vgpu should simply be correct there.
- **Fidelity: exact** for reported values. For semantics it is correct by construction, matching the real card's post-workaround behaviour.

**C3: driver bugs Chromium does not work around, and shader-compiler differences.**

- Web-visible, but unknown until found.
- **Sources:** the probe corpus, WebGL CTS and WebGPU CTS results per card (`gpuweb/cts`, BSD-3-Clause), and differential fuzzing (section 20).
- Each found divergence becomes a quirk entry keyed by architecture and driver.
- **Fidelity: approximate**, with coverage limited to what the corpus finds.

**Cost.** C1 is part of the Part I patch. C2 tables are generated by the layer-A harness. C3 is ongoing.

## 16. Layer E: video decode and encode capabilities

**Capability data per GPU generation is public.**

- **NVIDIA:** the NVENC/NVDEC support matrix lists per board the NVENC generation, engine counts and codec support. Example row: "GeForce RTX 4060 Ada Lovelace 8th Gen ... 1 1 ...". Cached at `.cache/sources/gpu-identity-options/ext/nv_matrix.html`.
- **Intel:** `intel/media-driver` README has a per-platform codec matrix (TGLx, MTLx, DG2, BMG, ...), for example AV1 8-bit decode from TGLx and AV1 encode from DG2/MTL (`ext/intel_media-driver_master_README.md:82-140`).
- **AMD:** VCN tables, **not fetched, unverified**.

**What Chromium does with the data.**

- Chromium turns the device's decoder profiles into supported configs: on Windows through `ID3D11VideoDevice::GetVideoDecoderProfile` (`.cache/sources/gpu-identity-options/159.0.8154.112/media_gpu_windows_supported_profile_helpers.cc:55-58,308-310`), on Linux through VA-API.
- Those configs drive `MediaCapabilities.powerEfficient`, together with the perf-history DB (`media_capabilities.cc:1534-1583`).

**Technique (devicelab build).**

- Replace the supported-config enumeration with the profile generation's table, together with the driver-bug video workarounds from C1.
- Decode on the host, by hardware when the host supports the codec, otherwise by Chromium's software decoders.
- **Decoded frame pixels.** H.264, HEVC, VP9 and AV1 decoding is normatively bit-exact, so decoded YUV is the same whichever conformant decoder runs. This is a standards fact; devicelab's colour pipeline must still be validated. Differences arise after decode: YUV-to-RGB conversion, scaling, HDR tone mapping and overlay paths. Those belong to layer B and to the compositor.
- **Encode** (WebCodecs `VideoEncoder`, WebRTC). Hardware-encoder bitstreams and rate control are non-normative and vendor-specific. They are **approximate** at best, unless the session runs on the same encoder generation.

**Ceiling.**

- **Exact** for capabilities and support answers.
- **Exact** for decoded YUV.
- **Close** for presented colour.
- **Approximate** for encode output, decode power and smoothness, which come from layer D.

## 17. Layer D: performance

**What pages observe:**

- `performance.now()` around GPU-synchronising calls (`readPixels`, `finish`, `mapAsync`, `onSubmittedWorkDone`);
- `requestAnimationFrame` cadence and dropped frames;
- `EXT_disjoint_timer_query` and WebGPU `timestamp-query`, which Chromium quantises (`timestamp_quantization` toggle, `webgpu_decoder_impl.cc:1586-1593`);
- video smoothness.

**Cost model.** A per-card roofline model with parameters for draw/dispatch overhead, ALU throughput (fp32/fp16), texture and fill rate, memory bandwidth, and shader-compile time. Parameters come from:

- the card's spec sheet (TechPowerUp GPU database; vendor sheets). The TechPowerUp page returned a bot-check page to the fetcher, so its values are **not captured here**;
- public benchmark sets, such as Blender Open Data (reachable; licence **unverified**). Geekbench's browser returned 403;
- calibration microbenchmarks from the probe corpus, run once per card (section 18).

**Enforcement.**

1. **Pacing in real time (host faster than target).** The devicelab build holds back completion signals (fences, `readPixels` return, `mapAsync` resolution, rAF/BeginFrame, video frame delivery) until the modelled completion time. All clocks stay real, so nothing leaks, but the host GPU must be faster than the target for every operation.
2. **Virtual time.**
   - **What stock CDP virtual time does.** Blink's `AutoAdvancingVirtualTimeDomain` only *jumps* to the next pending wake-up when the main thread is idle. Synchronous work, including blocking GPU calls, consumes **zero** virtual time (`.cache/sources/gpu-identity-options/159.0.8154.112/third_party_blink_renderer_platform_scheduler_common_auto_advancing_virtual_time_domain.cc:47-110`), so page-observed durations would read as zero. Stock CDP virtual time therefore cannot express a cost model.
   - **What would be needed.** A patched build that *advances* the time override by the modelled cost of each GPU wait and frame, extended to every clock: workers, audio (`AudioContext.currentTime` follows the audio device), media playback, event timestamps and timer queries.
   - **Remaining leaks** to wall-clock time:
     - network round trips to real servers;
     - real audio output;
     - user input;
     - worker clocks, if they are not covered. Whether workers follow virtual time is **unverified**.
3. **Host slower than the target.** This is always the case for vgpu-sw on heavy scenes. Pacing cannot speed things up, so only virtual time can present target speed, at the cost of decoupling from real time. Tests needing real-time interplay (live network, WebRTC, audio) need a host GPU at least as fast as the target, which is the vgpu-hw path.

**Ceiling.**

- **Close on corpus** for microbenchmarks. The bound is to be measured. A ±10–20% target is an *estimate*, in line with the ±15% CPU target in PLAN.
- **Approximate** for real workloads: caches, tiling, scheduling, thermals, driver overhead, shader-compile stalls.
- **Exact** only on the card itself.

## 18. Layer F: calibration without a farm

**Probe corpus.** One portable suite, run in a stock browser on the real card. It captures the layers *as pages see them*, which is the level that matters:

- A: full WebGL and WebGPU dumps;
- B: exhaustive unary sweeps, filter, blend and raster scenes;
- C: CTS subsets and fuzz seeds;
- D: microbenchmarks;
- E: MediaCapabilities and WebCodecs `isConfigSupported`.

Native extras (Vulkan dumps, D3D11 format support) are captured when a native agent is allowed. The existing `tools/collectors/angle-strings/probe/` and the probe in `.cache/sources/gpu-identity-options/probes/` are the seeds.

**Sources of cards.**

| Source | Cards available | OS | Fit | Time and cost per card *(estimate)* |
|---|---|---|---|---|
| GPU rental marketplaces (Vast.ai, RunPod) | consumer NVIDIA (RTX 30/40/50), datacenter cards; rarely AMD consumer or Intel iGPU | mostly Linux containers without a display; Windows **unverified** | Linux Vulkan/GL profiles; WebGPU via headless Chrome; numerics per architecture | 2–4 h at about $0.3–1.4 per hour (RunPod pricing page, 2026-12-20, listed RTX 3090/4090/5090-class at roughly these rates): under $10 per card per run, plus about 2 h engineer time |
| Hyperscaler Windows GPU VMs (AWS G4dn/G5/G6, Azure NV) | datacenter siblings (T4, A10G, L4, Radeon Pro V520) | Windows | D3D11/D3D12 behaviour *per architecture* (L4 shares Ada with the RTX 40 series). Assumes the driver branch matches; **unverified** | 2–4 h at a few dollars per hour (pricing not fetched) |
| Partner or volunteer runs of the hosted probe page (informed consent, no personal data) | any consumer card, including Intel iGPUs and AMD | Windows, Linux | the only practical source for Windows consumer cards and iGPUs | free to cheap; 30–60 min per run; quality varies (drivers, thermals, background load), so 3 or more runs per card and outlier rejection |
| Public databases (gpuinfo, vendor matrices, spec sheets) | broad | – | layer A (GL/Vulkan), E, D priors | scraping time only |
| Small owned validation set | 6–10 cards, one per vendor × generation in M1 | Windows + Linux | layer G hold-outs and harvest reference | one-off hardware cost |

**Per-card total** *(estimate)*: about 1 engineer-day plus under $20 in rental, or a volunteer run. Exhaustive numerical sweeps add data volume of about 16 GB per unary function per card at full output; store models, not raw data.

## 19. Layer G: validation and parity score

**Validation set.** A small owned or partner set of real cards, at least one per vendor × architecture in the M1 matrix. Cards used for fitting are kept separate from **held-out** cards used to score.

**Per-profile parity score.** One sub-score per layer on the probe corpus. It extends plan 08's score family.

| Layer | Metric |
|---|---|
| A | share of queried values exactly equal (target 100%) |
| B | share of numeric probes bit-exact; max and mean ULP error on the rest; share of synthetic scenes bit-exact |
| Pixels | plan 06 L2 metric set on the reference scene library |
| C | agreement of the active workaround and feature-status lists (target 100%); CTS pass/fail agreement |
| D | per-microbenchmark ratio error; frame-time distribution distance |
| E | agreement of support answers (target 100%); decoded-frame equality |

**Reporting rule.** A layer may be reported `exact` or `close` for a profile only when its sub-score was measured on a real card of that model, or on a held-out card of the same architecture and driver branch with the transfer rule recorded. Otherwise it is `predicted` (see section 20).

## 20. Layer H: where ML or AI genuinely helps

**H1: fitting quirk-model parameters.**

- Mostly classical: search over table-and-interpolation parameters, checked exhaustively against the sweep. Because the check is exhaustive, a fitted model is verifiable as exact or not.
- ML (symbolic regression, small learned correctors) helps when the algorithm cannot be identified. The result is then *close*, with a measured bound.

**H2: predicting cost models and capabilities for uncaptured cards.**

- Regression from spec sheets and architecture, trained on captured cards. Useful for planning and triage.
- The output is **predicted**: PLAN principle 4 ("every value devicelab reports is backed by whatever actually executes") is violated if it is reported as backed. It needs a validation run on that card, or on the same architecture under a recorded transfer rule, before promotion.
- Capabilities should not be predicted when replayable data exists (gpuinfo, vendor matrices).

**H3: generating and fuzzing the probe corpus.**

- **Prior art:** GraphicsFuzz (`google/graphicsfuzz`, Apache-2.0, archived), "a testing framework for automatically finding and simplifying bugs in graphics shader compilers"; spirv-fuzz in SPIRV-Tools; the WebGL and WebGPU CTS.
- **Differential fuzzing.** Fuzz vgpu against a real validation card to find divergences. Each divergence becomes a probe and a quirk.
- **Generated probes:** probe shaders and scenes for coverage gaps can be generated. Every generated probe is validated by running on real cards; it is never trusted on its own.

**H4: not recommended.** Learned image-to-image "make it look like card X" post-processing. It produces unbacked pixels, breaks determinism and violates principle 4.

## 21. Roadmap, fidelity ceilings and D-011 text

### 21.1 Phased roadmap

| Phase | Duration *(estimate)* | Deliverables | Risk |
|---|---|---|---|
| 0: corpus and data | 4–6 weeks | Probe corpus v1 (A, B sweeps, raster, filter and blend scenes, microbenchmarks, media); capture schema; gpuinfo and vendor-matrix collectors; captures on the dev host, 2–3 rented Linux NVIDIA cards and 1 Windows datacenter VM; parity-score definitions | Low |
| 1: identity, caps, decisions, video capabilities | 2–3 months | Part I tier 1 (stock: switches plus overlay) and tier 2 (devicelab build: GPUInfo, ANGLE and Dawn identity and caps, media tables); the layer-A replay harness; the in-process oracle in CI; validation on 4–6 owned cards | Low–medium: known code paths |
| 2: vgpu-sw device | 3–6 months | SwiftShader fork ICD: profile-driven Vulkan properties and raised limits, D3D11 numeric mode (denorm flush, fp32 mediump, standard MSAA patterns), integrated as the ANGLE-Vulkan and Dawn-Vulkan device of the devicelab build; stock-Linux probe of the ICD and Profiles-layer route; GPU completion pacing for host ≥ target | Medium: fork maintenance against Chromium's SwiftShader roll |
| 3: research | 6–12+ months | Exhaustive-sweep identification of transcendental, filter and blend models for 2 architectures; vgpu-hw translator injection; cost-model virtual clock across all realms and clocks; fuzz-driven quirk discovery; H2 predictors behind the validation gate | **High**: identification may fail for some units, and compiler-level effects are irreducible |
| Ongoing | per milestone / per card | Rebase hooks and the fork; capture each new card (about 1 engineer-day); re-validate when drivers change | – |

### 21.2 Honest fidelity ceiling per layer

| Layer | Best achievable without the card | Condition |
|---|---|---|
| A: identity and capabilities | **Exact** | devicelab build plus captured or replayed data. Stock Windows: reported only |
| B: numerical behaviour | **Exact** for spec-fixed behaviour and for identified hardware units; **close on corpus** for whole shaders; **approximate** for arbitrary shaders | A per-architecture and driver capture; vendor compiler choices are irreducible |
| Rendering output | **Close on corpus** (reference scenes); **approximate** for arbitrary pages | Follows B and C |
| C: driver workarounds and decisions | **Exact** (Chromium, ANGLE and Dawn logic); **approximate** for unknown driver bugs | Identity plus driver version in the profile |
| D: performance | **Close on microbenchmark corpus**; **approximate** for real workloads; real-time mode needs a host faster than the target | Calibration capture; patched clocks for virtual time |
| E: video | **Exact** for capabilities and decoded YUV; **close** for presented colour; **approximate** for encode output | Vendor matrices plus the C1 video workarounds |

**Overall.** A virtual GPU can make a profile GPU's *capabilities and decisions* exact and its *behaviour* close on a measured corpus. It cannot guarantee bit-exact pixels or timing for arbitrary content, because those depend on the vendor's driver compiler and microarchitecture, which no capture fully determines. Every field keeps its status (`exact`, `close`, `approximate`, `predicted`) in the applied report.

### 21.3 Suggested replacement text for D-011 (supersedes section 9)

```markdown
## D-011 (2026-12-20): GPU identity and behaviour without owning every card
- **Finding (R5 follow-up, `research/gpu-identity-options.md`):** `--gpu-testing-*` (removed in M65, Chromium bc1acbd2, crbug 801331) only faked GPUInfo for blocklist and driver-bug decisions; WebGL and WebGPU values always came from the real driver, so they never emulated a GPU for pages. At 159 the decision-level effect is still reachable on stock browsers (`--in-process-gpu` with the internal `--gpu-vendor-id/--gpu-device-id/--gpu-driver-version` switches, measured on Edge 159; per-workaround, feature, ANGLE-feature and Dawn-toggle switches). No switch, policy, CDP or BiDi command changes web-visible GPU identity, capabilities or media answers. Capabilities and decisions can be made exact from public data (gpuinfo.org Vulkan/GL/GLES reports, Dawn `gpu_info.json` and tiers, vendor video matrices) replayed through ANGLE's and Dawn's own code plus a one-time capture per card; numerical behaviour, pixels and performance can be made close on a measured probe corpus but not exact for arbitrary content, because they depend on each vendor's driver compiler and microarchitecture.
- **Evidence:** `research/gpu-identity-options.md` (Parts I and II), `.cache/sources/gpu-identity-options/` (sources and dev-host probes), `research/emulation/chromium-switches.json`, `research/notes/R5-notes.md`.
- **Decision (proposed):** (1) GPU fidelity is reported per field and per layer as `exact`, `close` (with the corpus and bound), `approximate` or `predicted`; `predicted` values are never reported as backed. (2) Stock browsers: identity tier — profile-computed workaround, feature, ANGLE and Dawn switches plus the all-realm CDP overlay (lower-only, enforced at wrapped entry points) on any host whose GPU is a superset of the profile; on Linux, a vgpu ICD or the Vulkan Profiles layer after a probe. (3) devicelab Chromium build: native identity, capabilities, decisions and video tables (GPUInfo, ANGLE, Dawn, media hooks), executing on either the host GPU or "vgpu-sw", a SwiftShader-fork Vulkan device with profile capabilities, per-architecture quirk models calibrated from a probe corpus, and GPU completion pacing. (4) Calibration comes from rented cards, hyperscaler architecture siblings, consented partner or volunteer probe runs and public databases, about one engineer-day per card; a small owned validation set (one card per vendor and architecture in the M1 matrix) scores parity on held-out cards. (5) Matching hardware stays the reference for pixel, performance and encode tests until vgpu parity is measured. Phases: corpus and data (0), identity, capabilities, decisions and video (1), vgpu-sw (2), numerical identification, translator injection and the cost-model clock as research (3).
- **Feeds:** ADR 7 (`GpuBackend`), plans/04 §4.2, §4.5, §4.6 and §5.2, plans/06 Parts B, C and L, plans/07 GPU calibration, plans/08 parity score.
```
