# R3 notes: Hardware and display data (first pass, 2026-12-20)

No sub-agents were used. Midway through, another session relayed a no-sub-agent rule; none had been started.

## What was searched and fetched

Everything was fetched through `fetchCached` into `.cache/sources/<collector>/`: 73 files, about 7 MB in total. The largest are pci.ids (1.7 MB), ANGLE `Context.cpp` and `vk_renderer.cpp`, and Firefox `StaticPrefList.yaml`.

### Chromium 159.0.8154.112

- **GPU lists and matching:** `gpu/config/software_rendering_list.json`, `gpu_driver_bug_list.json`, `gpu_control_list.cc`, `gpu_util.cc`, `device_perf_info.h`.
- **Pinned component revisions:** `DEPS`, giving `angle_revision` a7c669049dfa4981aa817c3132148d7e765645e2 and `dawn_revision` 0538bada48babf48af3401c0a34706536fd46a3d.
- **Renderer strings and backend selection:** Blink `webgl_rendering_context_base.cc`, `gles2_cmd_decoder_passthrough_doers.cc`, `ui/gl/init/gl_display_initializer.cc`, `ui/gl/gl_switches.cc`, `webgpu_decoder_impl.cc`, Blink `gpu_adapter.cc`.
- **Display:** `ui/display/win/screen_win.cc`, `ui/display/display.h/.cc`, Blink `screen.cc`, through the R4 `rendering-sources` collector.

### Other source trees

- **ANGLE:** `Display.cpp`, `Context.cpp`, `Renderer11.cpp`, `vk_renderer.cpp`, `DisplayGL.cpp`, `renderergl_utils.cpp`, `DisplayMtl.mm`, `driver_utils.cpp`, `common/log_utils.h` (FmtHex).
- **Dawn**, from dawn.googlesource.com because the GitHub mirror does not have the pinned commit: `src/dawn/native/Limits.cpp`, `Adapter.cpp`, `src/dawn/gpu_info.json`, `generator/dawn_gpu_info_generator.py`.
- **Firefox FIREFOX_162_0_1_RELEASE:** `dom/canvas/SanitizeRenderer.cpp`, `ClientWebGLContext.cpp`, `StaticPrefList.yaml`.
- **pci.ids:** pciutils/pciids commit 7ee17872000bb86239b3ab1cf980c4399a330907, carrying `Version: 2026.12.19` and `Date: 2026-12-19 03:15:02`.
- **GNOME mutter 46.0:** `src/backends/meta-monitor.c`, `data/org.gnome.mutter.gschema.xml.in`.

### Vendor pages (WebFetch)

- Intel ARK for the Core Ultra 7 155H and Core i7-1165G7.
- Microsoft Learn "DPI-related APIs and registry settings".
- Apple "High Resolution Guidelines for OS X" (archived).
- The AMD Ryzen 5 7600 page timed out.
- An Intel URL I guessed for the i5-13400F redirected to a different SKU, so that model is left undecided.

## Key findings

1. **Blocklist and workaround matches.**
   - Entry counts at the pinned tag:

     | List | Entries | Highest id |
     |---|---|---|
     | `software_rendering_list.json` | 82 | 189 |
     | `gpu_driver_bug_list.json` | 236 | 515 |

   - No M1 subject has a definite blocklist (software-rendering) match on static criteria. All software-rendering matches are conditional on driver version or GL strings.
   - Definite workaround matches on Windows 11 26100 with D3D11:

     | GPU | Definite matches |
     |---|---|
     | Intel Iris Xe or Arc (Meteor Lake) | 15 each |
     | NVIDIA RTX 4060 | 5 |
     | AMD RX 7600 | 12 |

   - Examples: entry 360 caps MSAA at 4 samples on Intel Windows (`max_msaa_sample_count_4`, which matters for WebGL `MAX_SAMPLES`); entry 467 (`disable_sharing_nv12_from_d3d11_to_d3d12`) matches Meteor Lake but not Tiger Lake; entry 431 matches Tiger Lake but not Meteor Lake.
   - Conditional matches list their open conditions, so the probe can settle them by reading `chrome://gpu`.
2. **Chromium unmasked renderer format.** The string is `ANGLE (<vendor>, <backend description>, <version>)`, with commas stripped from each part.
   - WebGL contexts omit the driver version (`generateRendererString(!isWebGL())`).
   - D3D11: `<DXGI description> (0x%08X device id) Direct3D11 vs_5_0 ps_5_0, D3D11`.
   - Vulkan: `Vulkan x.y.z (<"NVIDIA " if NVIDIA><deviceName> (0x%08X)), <driverName>`.
   - Linux default GL: `<GL_VENDOR>, <GL_RENDERER (AMD DRM suffix stripped)>, OpenGL <major.minor>`.
   - Unmasked vendor is `Google Inc. (<vendor>)`. Masked values are `WebKit WebGL` and `WebKit`.
   - All of this was confirmed on the dev host for D3D11, D3D11on12 and Vulkan.
3. **Default ANGLE backend on Linux** is OpenGL (then OpenGL ES). Vulkan is used only if `kDefaultANGLEVulkan` (disabled by default) is on and Skia uses Vulkan. On the Windows dev host, `--use-angle=gl` fell back to SwiftShader.
4. **Firefox renderer strings** are reduced by `SanitizeRenderer` to representative buckets with ", or similar" appended (`webgl.sanitize-unmasked-renderer` defaults to true). Predicted buckets from the model names:

   | GPU | Predicted bucket |
   |---|---|
   | RTX 4060 on Linux (proprietary driver string) | "NVIDIA GeForce GTX 980, or similar" |
   | UHD 770 under Mesa | "Intel(R) HD Graphics 400, or similar" |
   | RX 7600 | "Radeon R9 200 Series, or similar" |

   These come from a JS port of the C++ regexes, which is checked against the sanitiser's own documented example. The raw driver strings still need a probe.
5. **WebGPU limits in Chromium are tiered.** Dawn defines 11 limit groups with 2 to 7 tiers each (for example maxStorageBufferBindingSize 128 MiB to 4 GiB-4). Chromium enables tiering unless the `tiered_adapter_limits` toggle is disabled.
   - The dev host's reported limits are exactly tier values, which confirms the rule.
   - Adapter vendor and architecture come from Dawn's `gpu_info.json` through `js_enum_case`:

     | GPU | Vendor/architecture |
     |---|---|
     | Iris Xe, UHD 770 | intel/gen-12lp |
     | Arc (Meteor Lake) | intel/xe-lpg |
     | RTX 4060 | nvidia/lovelace |
     | RX 7600 | amd/rdna-3 |

   - `device` and `description` were empty on the dev host.
6. **Displays.** Windows CSS screen and work area are `ScaleToEnclosingRect(physical/scale)`. On the dev host (2560x1440 at 125%, build 26300), the default taskbar is 60 px, which is 48 DIP, so availHeight is 1104. GNOME's 1.25 and 1.5 scales give exact logical sizes for 2560x1440 and 3840x2160, but fractional layout is an experimental mutter feature in GNOME 46.
7. **Colour depth** is 24, or 30 when the display supports HDR (Chromium).

## Assumptions

- **M1 GPU and CPU models.** `research/pins.json` and PLAN.md leave the device models open. GPU subjects were chosen as one concrete device id per described class, with two alternatives for the Intel laptop. The CPUs that pair with the Intel iGPUs (i7-1165G7 for 0x9a49, Core Ultra 7 155H for Arc 0x7d55) are assumed. Desktop and Linux CPUs are `needs-decision`.
- **Linux OS version.** It is taken as kernel 6.8.0 (Chromium uses the kernel release); this only matters for entries with `os.version < 5.0`, which do not match either way.
- **Windows OS version.** It is taken as 10.0.<build>. Entries comparing the update build revision (for example `< 10.0.26100.4061`) are reported as conditional.
- **Single-GPU systems.** Subjects are treated as such, so entries keyed on secondary GPUs or Optimus/AMD-switchable never match. Dual-GPU laptops need separate subjects.
- **Intel series and generation.** The collector ports only the series the subjects need, with an anchor check against `gpu_util.cc`. Other Intel device ids resolve to "unknown" rather than to a wrong series.
- **Assumed display values.** Gamut is sRGB, HDR is off and refresh rate is 60 Hz for the M1 displays. None of these is fixed by the plan.
- **Ubuntu 24.04 and mutter.** Ubuntu 24.04 is assumed to use mutter 46.x.

## Blocked or left for later

- **R3.2 harvested strings.** These need reference hosts with each M1 GPU, for Chrome, Edge and Brave on D3D11 (Windows), and Chrome and Firefox on Linux. The probe page exists (`tools/collectors/angle-strings/probe/probe.html`). It needs extending with the full WebGL parameter, extension and precision dump and with WebGPU features, and needs running per browser and backend.
- **Brave.** Brave may alter WebGL strings (farbling); this is unverified and left to R2 `brave-diff`.
- **Data still to collect:**
  - gpuinfo.org cross-checks.
  - The AMD CPU page.
  - Benchmark scores (device farm).
  - StatCounter and Steam usage share.
  - Multi-screen layouts.
  - The Linux avail area (GNOME top bar and dock).
  - Windows taskbar height on the pinned builds at 100% and 150%.
- **Chromium WebGPU adapter-info masking.** The exact code that leaves `device` and `description` empty was not located; Blink copies whatever Dawn/wire supplies.
- **Requests for files owned by others:** none. pins.json could pin a WebKit tag for Safari (see the R4 notes) and the pciutils/pciids commit used here.

## Dev-host probes run (labelled `dev-win11-local`, not reference hosts)

- `research/notes/R3-probes/dev-host-edge159-angle-backends.json`: Edge 159.0.4402.55 headless with each `--use-angle` backend on an NVIDIA RTX 5070 Ti (0x2C05), driver 32.0.16.2147.
- `research/notes/R4-probes/dev-host-text-display.json`: display geometry, DPI and text settings, read-only.

## Re-run

All collectors re-ran and produced byte-identical output (checked with md5).
