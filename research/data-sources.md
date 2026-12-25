# Data sources for hardware and display parts (R3, first pass 2026-12-20)

This file rates every source that feeds the `cpu`, `gpu` and `display` parts (`plans/03-profiles-and-data.md` sections 1.4-1.6 and 2) and maps each part field to its sources. Records live in `research/hardware/*.json`; collectors in `tools/collectors/{gpu-lists,pci-ids,angle-strings,webgpu-tiers,display-records}/`.

## Rating scale

Each source gets four ratings from 1 (poor) to 5 (excellent):

- **Coverage**: how much of the field space for the M1 devices it answers.
- **Licence**: how freely devicelab can store and redistribute the extracted facts (5 = BSD/MIT/own data; 3 = vendor terms, facts only; 1 = no reuse).
- **Freshness**: how quickly it tracks new releases and devices.
- **Reliability**: how authoritative it is for what the browser actually exposes.

**Overall** is the rounded mean. R3.1 asks for at least one source rated 3 or higher per field. "Consulted" means data was fetched and used in this pass. "Provisional" means the rating is a planning judgement, because the source was not read in this pass, and the next pass has to confirm it.

## Sources

| # | Source | Pinned at | Consulted | Coverage | Licence | Freshness | Reliability | Overall | Feeds |
|---|---|---|---|---|---|---|---|---|---|
| S1 | Chromium `gpu/config/software_rendering_list.json` and `gpu_driver_bug_list.json` (with the matching logic in `gpu_control_list.cc` and `gpu_util.cc`) | chromium 159.0.8154.112 | yes (collector `gpu-lists`) | 4 | 5 (BSD) | 5 | 5 | 5 | blocklist and workaround entries; which path a GPU takes |
| S2 | ANGLE renderer-string code (`Display.cpp`, `Renderer11.cpp`, `vk_renderer.cpp`, `DisplayGL.cpp`, `DisplayMtl.mm`, `driver_utils.cpp`) | angle a7c669049dfa (from Chromium DEPS) | yes (`angle-strings`) | 3 (format only; the driver-supplied adapter name needs a probe) | 5 (BSD) | 5 | 5 | 5 | unmasked renderer/vendor format per backend |
| S3 | Blink WebGL and command-buffer code (`webgl_rendering_context_base.cc`, `gles2_cmd_decoder_passthrough_doers.cc`), Chromium GL display selection (`gl_display_initializer.cc`, `gl_switches.cc`) | chromium 159.0.8154.112 | yes (`angle-strings`) | 4 | 5 | 5 | 5 | 5 | masked strings; default ANGLE backend per OS |
| S4 | Firefox `dom/canvas/SanitizeRenderer.cpp`, `ClientWebGLContext.cpp`, `StaticPrefList.yaml` | FIREFOX_162_0_1_RELEASE | yes (`angle-strings`) | 4 | 5 (MPL-2.0) | 5 | 5 | 5 | Firefox renderer buckets |
| S5 | Dawn `src/dawn/native/Limits.cpp`, `Adapter.cpp`, `src/dawn/gpu_info.json`, the GPU info generator; Chromium `webgpu_decoder_impl.cc` | dawn 0538bada48ba (from DEPS) | yes (`webgpu-tiers`) | 5 (tiers), 4 (architecture) | 5 (BSD) | 5 | 5 | 5 | WebGPU limit tiers; adapter vendor/architecture |
| S6 | PCI ID Repository `pci.ids` | pciutils/pciids 7ee17872 (Version 2026.12.19) | yes (`pci-ids`) | 4 | 4 (GPL-2.0+ or BSD-3) | 5 (daily) | 4 (community-maintained; some names are bracketed families) | 4 | PCI vendor/device ids and names |
| S7 | Harvest probe on reference hosts (planned; `tools/collectors/angle-strings/probe/probe.html` is its WebGL/WebGPU seed) | per browser version | no, needs reference hosts | 5 | 5 (own data) | 4 | 5 | 5 | every value a browser exposes: strings, limits, extensions, screen values |
| S8 | Dev-host probe (`dev-win11-local`: Edge 159, RTX 5070 Ti, 2560x1440 at 125%) | 2026-12-20 | yes | 1 (one non-M1 GPU and display) | 5 | 3 | 3 (not a reference host) | 3 | format confirmation only; taskbar size sample |
| S9 | gpuinfo.org (Vulkan, OpenGL, OpenGL ES, Metal databases) | per report | no | 4 | 3 | 5 | 3 (user-submitted reports) | 4 (provisional) | device limits and extensions per driver, cross-check for S7 |
| S10 | Intel product specifications (ARK) | pages retrieved 2026-12-20 | yes (2 SKUs) | 5 for Intel CPUs | 3 (vendor terms; facts) | 4 | 5 | 4 | `cpu` parts (cores, threads, clocks, cache, ISA, iGPU device id) |
| S11 | AMD processor specifications pages | not yet | no (site did not answer in 30 s) | 5 for AMD CPUs | 3 | 4 | 5 | 4 (provisional) | `cpu` parts |
| S12 | DeviceLab's own benchmark runs (Speedometer 3, JetStream, MotionMark) on device-farm hardware | per device | no, needs devices | 5 | 5 | 4 | 5 | 5 | calibration targets |
| S13 | Published Speedometer/JetStream/MotionMark results (vendor and press) | n/a | no | 2 | 2 | 3 | 2 | 2 (provisional) | rough calibration cross-check only |
| S14 | Microsoft Learn: "DPI-related APIs and registry settings" | retrieved 2026-12-20 (page updated 2021-01-18) | yes | 3 (scale tables; no taskbar size) | 3 | 2 | 4 | 3 | Windows scale factors and DPI |
| S15 | Chromium display code (`ui/display/win/screen_win.cc`, `ui/display/display.h/.cc`, `ui/display/util/display_util.cc`, Blink `screen.cc`) | chromium 159.0.8154.112 | yes (`rendering-sources` anchors) | 4 | 5 | 5 | 5 | 5 | CSS screen size, avail area, colour depth, forced colour profiles |
| S16 | GNOME mutter (`src/backends/meta-monitor.c`, `org.gnome.mutter.gschema.xml.in`) | mutter 46.0 | yes | 4 (scale rules; not the shell panel height) | 4 (GPL-2.0+, facts) | 5 | 5 | 5 | Linux scale factors and logical sizes |
| S17 | Apple "High Resolution Guidelines for OS X" (archived) | retrieved 2026-12-20 | yes | 2 | 3 | 1 | 4 | 3 | macOS backing scale (later families) |
| S18 | StatCounter, Steam Hardware Survey | monthly | no | 3 | 2 | 5 | 3 | 3 (provisional) | usage share for choosing profiles |

## Field coverage (R3.1)

| Part field | Sources (best first) | Best rating | Value in this pass |
|---|---|---|---|
| cpu.vendor, model, architecture | S10, S11 | 4 | 2 Intel laptop CPUs; desktop and Linux CPUs need a decision on the model |
| cpu.cores, threads, hybrid split | S10, S11 | 4 | Intel laptop CPUs only |
| cpu.base/boost clocks, cache | S10, S11 | 4 | Intel laptop CPUs only |
| cpu.instruction-set extensions | S10, S11 | 4 | Intel laptop CPUs only |
| cpu.hardwareConcurrency | S7, S10 (threads) | 5 | derived = threads; needs-probe |
| cpu.benchmark scores | S12, S13 | 5 (S12 planned) | none; needs devices |
| gpu.pci vendor/device | S6, S7 | 5 | all 5 assumed subjects |
| gpu.driver versions | S7, S9 | 5 | needs-probe |
| gpu.unmasked vendor/renderer per browser and backend | S2, S3, S4, S7, S8 | 5 | format and fixed parts from source; adapter name needs-probe |
| gpu.WebGL 1/2 parameters, extensions, precision formats | S7, S9 | 5 | needs-probe (S8 shows MAX_TEXTURE_SIZE differs by backend) |
| gpu.WebGPU adapter info | S5, S7 | 5 | vendor and architecture derived; device and description are empty in an ordinary session (S8) |
| gpu.WebGPU limits (tiered) | S5, S7 | 5 | tier tables complete; tier per GPU needs-probe |
| gpu.WebGPU features, preferred canvas format | S7, S9 | 5 | needs-probe |
| gpu.blocklist and workaround entries | S1, S7 | 5 | resolved per subject (definite and conditional) |
| gpu.hardware decode/encode | S7 (R10 codec probe) | 5 | needs-probe (R10) |
| gpu.MSAA sample counts | S7, S9 | 5 | needs-probe |
| gpu.backend default per OS | S3 | 5 | Windows: D3D11; Linux: ANGLE OpenGL unless a field trial enables DefaultANGLEVulkan |
| display.resolution, scaling factor | S14, S16, S15 | 5 | 3 M1 displays |
| display.css size | S15 | 5 | derived for all 3 |
| display.available area | S15, S8, S7 | 5 (S7 planned) | Windows: derived with a 48 DIP taskbar seen on the dev host; Linux: needs-probe |
| display.colour depth | S15 | 5 | 24 (30 with HDR) |
| display.gamut, HDR, refresh rate | S7 | 5 (planned) | assumed sRGB / SDR / 60 Hz; needs-probe |
| display.orientation | S15 | 5 | landscape-primary |
| display.multi-screen layouts | S7 | 5 (planned) | none in this pass |
| usage share (profile choice) | S18 | 3 (provisional) | none in this pass |

Every field has a source rated 3 or higher, but several are rated only on plan: S7, S11, S12 and S18 were not read or run in this pass. The fields marked needs-probe have no value until the harvest probe runs on reference hosts, so R3.1 is reported as partial in `research/notes/R3-exit-checks.json`.
