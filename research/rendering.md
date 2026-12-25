# Rendering pipeline (R4, first pass 2026-12-20)

This file explains how each browser family turns pages into pixels, wherever the output depends on the profile: GPU or software raster, colour handling, image decoders, text rasterizer parameters, and layout arithmetic. It also covers how reference renders are captured. The machine-readable companions are:

- `research/rendering/layout-units.json`: fixed-point layout rules per engine, with test-page observations.
- `research/rendering/rasterizer-params.json`: text rasterizer parameter rules per browser and OS, with a dev-host sample.
- `reference/scenes/manifest.json`: the starter scene list. Captures are empty because every scene is `needs-device`.
- `research/notes/R4-source-anchors.json`: every source line range cited below, re-located by `tools/collectors/rendering-sources` at each run.

## Pins

- **Chromium:** 159.0.8154.112, with Skia 9512aca3e71f from Chromium `DEPS`.
- **Firefox:** FIREFOX_162_0_1_RELEASE.
- **WebKit:** WebKit-7625.2.8.18.3. This is the newest Safari-branch tag on the GitHub mirror. Its Safari version is still unpinned (pins.json leaves that to R2/R5).
- **GNOME mutter:** 46.0, used for Linux display scale.

Citations use the form `repo:path:lines` at these pins.

## 1. Raster and compositing paths

### Chromium (Chrome, Edge, Brave)

- **GPU rasterization default.** `kDefaultEnableGpuRasterization` is enabled on Apple, Windows, ChromeOS and Android, and on builds where `USE_WEBGPU_ON_VULKAN_VIA_GL_INTEROP` is set (chromium/src:gpu/config/gpu_finch_features.cc:212-219). That build flag is `enable_vulkan && is_linux && use_dawn` (chromium/src:ui/gl/BUILD.gn:20), so official Linux builds are expected to have GPU raster on. Confirm per profile from `chrome://gpu`.
- **How GPU raster status is decided.** `GetGpuRasterizationFeatureStatus` checks these in order (chromium/src:gpu/config/gpu_util.cc:160-190):
  1. `--disable-gpu-rasterization` turns it off.
  2. `--enable-gpu-rasterization` turns it on.
  3. A `gpu_tile_rasterization` blocklist entry blocks it, unless SwiftShader is in use.
  4. Vulkan forces it on.
  5. Otherwise the feature default applies.
- **Which GPUs are blocked.** The blocklist matches for each M1 GPU are in `research/hardware/gpu-lists.json` (R3). No M1 subject has a definite `software_rendering_list` match on static criteria; the conditional matches depend on driver versions.
- **Skia backend (Ganesh or Graphite).**
  - `kSkiaGraphite` is enabled on Apple and Windows (gpu_finch_features.cc:376-382), and Graphite is supported by the device on x64 Windows (gpu_finch_features.cc:555-581).
  - On Windows, Intel GPUs are governed by `kSkiaGraphiteWinIntel` (disabled by default, gpu_finch_features.cc:389-390) when `kLateGraphiteFeatureCheck` is on, and it is on by default on Windows (gpu_finch_features.cc:419-425).
  - So, absent a field trial, the NVIDIA and AMD Windows profiles are expected to raster with Graphite (over Dawn on D3D11 ANGLE, gpu_util.cc:307-337), and the Intel Windows laptop profile with Ganesh. The driver-bug entry 506 (`disable_graphite_d3d11_delay_flush` on NVIDIA) is consistent with Graphite running on NVIDIA.
  - Graphite is blocked by a `skia_graphite` blocklist entry (gpu_util.cc:307-337).
  - Linux and Android stay on Ganesh (GL or Vulkan) unless a field trial or switch says otherwise.
  - Status: derived from source; needs-probe (`chrome://gpu` "Skia Backend") per M1 device, because the variations seed can change it (R14).
- **WebGL and the ANGLE backend.** WebGL goes through ANGLE:
  - Windows defaults to D3D11.
  - Linux defaults to ANGLE OpenGL, then OpenGL ES. ANGLE Vulkan is used only when `kDefaultANGLEVulkan` (disabled by default) is on and Skia itself uses Vulkan (chromium/src:ui/gl/init/gl_display_initializer.cc, `GetEGLInitDisplays`; chromium/src:ui/gl/gl_switches.cc `kDefaultANGLEVulkan`).
  - Details and string formats: `research/hardware/angle-strings.json`.
  - On the dev host, `--use-angle=gl` on Windows fell back to SwiftShader (`research/notes/R3-probes/dev-host-edge159-angle-backends.json`).

### Firefox

- **WebRender.** WebRender is the compositor and renderer. `gfxConfigManager::ConfigureWebRender` decides between hardware WebRender, software WebRender and their fallbacks (mozilla-firefox/firefox:gfx/config/gfxConfigManager.cpp:141-210).
- **Forcing software WebRender.** `gfx.webrender.software` (default false, modules/libpref/init/StaticPrefList.yaml:9068-9071) is the user force-switch to software WebRender, and gfxConfigManager handles it as "User force-enabled software WR".
- **Canvas 2D.** Canvas 2D acceleration (`gfx.canvas.accelerated`) defaults to true on macOS, Linux (non-Android), Android and Windows (StaticPrefList.yaml:7499-7510).

### Safari / WebKit

Core Graphics and Core Animation drawing in Safari was not read in this pass. The only WebKit sources read are layout arithmetic and the non-Cocoa image decoders (sections 3 and 5). This is left for the next pass, together with a macOS probe. Safari is not in the M1 set.

## 2. Colour management

- **Chromium switches.**
  - `--force-color-profile` (chromium/src:ui/display/display_switches.cc:26) treats every monitor as having the given profile.
  - `--force-raster-color-profile` (line 30) forces the raster colour space.
- **Accepted values** (chromium/src:ui/display/util/display_util.cc:272-297):

  | Value | Meaning |
  |---|---|
  | `srgb` | sRGB |
  | `display-p3-d65` | Display P3 |
  | `rec2020` | BT.2020 primaries, BT2020_10 transfer |
  | `scrgb-linear` | linear sRGB |
  | `hdr10` | HDR10 |
  | `extended-srgb` | extended sRGB |
  | `generic-rgb` | Apple Generic RGB, gamma 1.8 |
  | `color-spin-gamma24` | test profile |

  Any other value logs an error and falls back to sRGB. The switch comment itself still lists only three values (display_switches.cc:23-25), so the parser is the authority.
- **Screen colour depth.** `screen.colorDepth` is 24 by default and 30 when the display colour spaces support HDR (chromium/src:ui/display/display.h:281-287, display.cc:345-351). Blink returns 24 when the depth is unknown (third_party/blink/renderer/core/frame/screen.cc:102-115). The profile's `hdr` field therefore changes `colorDepth` and `pixelDepth`.
- **Firefox.** `gfx.color_management.mode` defaults to 2, "tagged images only" (StaticPrefList.yaml:7754-7757). Untagged images are not colour-managed by default.
- **Switch sweeps.** The plan's sweeps (`--force-color-profile=srgb|display-p3-d65`, `--disable-gpu-rasterization`, `--use-angle=<backend>`) are attached to the colour, canvas, WebGL and compositing scenes in `reference/scenes/manifest.json`. The pixel deltas need devices.

## 3. Image decoders per browser

| Format | Chromium 159 | Firefox 162 | WebKit, non-Cocoa ports (Safari uses ImageIO, not read) |
|---|---|---|---|
| PNG / APNG | yes | yes | yes (PNG) |
| JPEG | yes | yes | yes |
| GIF | yes | yes | yes |
| WebP | yes | yes | yes |
| BMP, ICO | yes | yes | yes |
| AVIF | yes, when built with `ENABLE_DAV1D_DECODER` | yes | when `USE(AVIF)` |
| JPEG XL | yes: built with `enable_jxl_decoder = true` using jxl-rs v0.8, and `kJXLImageFormat` is enabled by default | yes: `MOZ_JXL` is on unless `--disable-jxl`, and `image.jxl.enabled` defaults to true | when `USE(JPEGXL)` |

Sources:

- **Chromium.** chromium/src:third_party/blink/renderer/platform/image-decoders/image_decoder.cc:173-232 (sniffing) and 330-369 (decoder creation); third_party/blink/common/features.cc:954; third_party/blink/renderer/config.gni:20; image-decoders/BUILD.gn:99.
- **Firefox.** mozilla-firefox/firefox:image/DecoderFactory.cpp:35-104; toolkit/moz.configure:979-990; StaticPrefList.yaml:9546-9549.
- **WebKit.** WebKit:Source/WebCore/platform/image-decoders/ScalableImageDecoder.cpp:133-182.

**Not settled in this pass:**

- The third-party library behind each decoder (libpng, libjpeg-turbo, libwebp, libavif with dav1d). R7's `deps-map` should record these.
- Progressive decoding behaviour.
- The release-build values of the build flags. The `images-formats` scene confirms support per browser.
- The JPEG XL rows come from source defaults only and are worth an early probe in the released builds.

## 4. Text rasterizers per OS

Full rules with citations are in `research/rendering/rasterizer-params.json`. Summary:

### Chromium on Windows (DirectWrite through Skia)

- **Antialiasing** follows `SPI_GETFONTSMOOTHING`.
- **Subpixel positioning** is on whenever antialiasing is on.
- **Hinting** is always medium.
- **Subpixel (LCD) order** applies only with ClearType. It comes from `PixelStructure` under `HKCU\SOFTWARE\Microsoft\Avalon.Graphics\<primary DISPLAYn>`, otherwise from `SPI_GETFONTSMOOTHINGORIENTATION` (chromium/src:ui/gfx/font_render_params_win.cc:31-59, 73-110).
- **Contrast and gamma.** With `kUseGammaContrastRegistrySettings` (enabled by default, ui/base/ui_base_features.cc:428-429), DirectWrite's `IDWriteRenderingParams` enhanced contrast and gamma are used only when that Avalon.Graphics key exists. Otherwise Skia's build defaults apply: contrast 1.0 and the sRGB gamma curve (skia/BUILD.gn:118-148 sets `SK_GAMMA_SRGB` and `SK_GAMMA_CONTRAST=1.0` on Windows; skia:include/core/SkTypes.h:84-93 makes `SK_GAMMA_EXPONENT` 0.0, meaning sRGB). Values are clamped to SkSurfaceProps' ranges (ui/gfx/font_util_win.cc:25-84).
- **Dev-host sample** (`research/notes/R4-probes/dev-host-text-display.json`; not a reference host):
  - Settings read: smoothing on, ClearType, RGB orientation, `SPI_GETFONTSMOOTHINGCONTRAST` 1200, no Avalon.Graphics keys.
  - Applying the rules above gives antialiasing on, subpixel positioning on, hinting medium, RGB subpixel rendering, contrast 1.0 and sRGB gamma.
  - Chromium's text gamma therefore does not depend on the user's ClearType contrast slider unless the ClearType Text Tuner wrote the Avalon keys.

### Chromium on Linux (FreeType through Skia)

- **Starting point.** Parameters start from the GTK/LinuxUi defaults, and then the fontconfig match for the family and size decides antialias, hinting/hintstyle, rgba, autohint and embedded bitmaps.
- **No antialiasing.** If antialiasing is off, hinting is full and there is no subpixel rendering or positioning.
- **Subpixel positioning** is used only when the device scale factor is above 1, and then hinting is forced to none (chromium/src:ui/gfx/font_render_params_linux.cc:128-202, 238-274). For the M1 Linux profiles this means 1080p at 100% uses hinted glyphs on integer positions, while 125% and 150% use unhinted, subpixel-positioned glyphs.
- **Gamma and contrast.** Skia gamma 1.2 and contrast 0.2 (skia/BUILD.gn:118-148).

### Firefox on Linux (FreeType, `ScaledFontFontconfig`)

- **Per-font settings from the fontconfig pattern:** `FC_HINTING`/`FC_HINT_STYLE` (slight → light, medium → normal, full → full), `FC_ANTIALIAS`, `FC_RGBA`, `FC_AUTOHINT` and `FC_EMBOLDEN`. The LCD filter defaults to legacy (mozilla-firefox/firefox:gfx/2d/ScaledFontFontconfig.cpp:121-210).
- **Subpixel positioning** can be forced with `gfx.text.subpixel-position.force-enabled` or `force-disabled` (StaticPrefList.yaml:8333-8336).

### Firefox on Windows (later families)

- **Defaults:** ClearType level 1.0, enhanced contrast 1.0, gamma 2.2, RGB, default rendering mode.
- **System values** come from `CreateRenderingParams`; enhanced contrast is taken only if `Avalon.Graphics\DISPLAY1\EnhancedContrastLevel` exists.
- **Preference overrides:** `gfx.font_rendering.cleartype_params.{cleartype_level, enhanced_contrast, gamma, pixel_structure, rendering_mode}` override when ClearType is on (gfx/thebes/gfxDWriteFonts.cpp:174-263; gfx/thebes/gfxDWriteCommon.h).

### Chromium on macOS (later families)

Contrast is 0.0 with sRGB gamma (skia/BUILD.gn). Font smoothing on macOS has not been read yet.

### Safari / Core Text

Not read in this pass.

### Still open for R4.1

- Glyph-corpus renders on each M1 OS and device.
- The Ubuntu 24.04 default fontconfig and GNOME font settings (`fc-match -v`, `gsettings get org.gnome.desktop.interface font-antialiasing|font-hinting|font-rgba-order`).

## 5. Layout arithmetic

Full rules: `research/rendering/layout-units.json`.

### Blink

- **Storage.** `LayoutUnit` is `FixedPoint<6, int32_t>`: 1/64 px (chromium/src:third_party/blink/renderer/platform/geometry/layout_unit.h:473-475, 91). Inline layout uses `FixedPoint<16, …>`.
- **Converting from float.** The float constructor multiplies by 64 and saturates, which truncates toward zero (layout_unit.h:127-128). `FromFloatRound`, `FromFloatCeil` and `FromFloatFloor` apply roundf, ceilf and floorf to value×64 (134-148).
- **Rounding.** `Round()` is `ToInt() + ((Fraction + 32) >> 6)` with a signed fraction, so halves round toward +∞ (294-297, 329-333).
- **Pixel snapping.** `SnapSizeToPixel(size, location)` rounds the far edge relative to the location's fraction and never returns 0 for a size larger than 4/64 px (805-813).

### WebKit

- **Storage.** The same 1/64 px fixed point (`kLayoutUnitFractionalBits = 6`, WebKit:Source/WebCore/platform/LayoutUnit.h:63-64).
- **Converting from float.** Truncation (83-85).
- **Rounding.** `round()` is the same formula as Blink (155-157). `fromFloatRound` adds or subtracts half an epsilon before truncating (103-107).
- **Pixel snapping.** Painting snaps to device pixels: `roundToDevicePixel`, `floorToDevicePixel` and `ceilToDevicePixel` take the device scale factor (636-662), and `snapRectToDevicePixels` and `snappedIntRect` apply them to rects (LayoutRect.h:266-289).

### Gecko

- **Storage.** `nscoord` is int32 app units, 60 per CSS px (mozilla-firefox/firefox:gfx/src/AppUnits.h:11; gfx/src/nsCoord.h:27-29).
- **Converting from CSS pixels.** `NSToCoordRoundWithClamp(px*60)` = `floor(x+0.5)` (nsCoord.h:99-116, 307-309).
- **Device pixels.** App units per device pixel = `max(1, lround(60/scale))`. Full zoom re-rounds and then adjusts the effective zoom to `APD₀/APD` (gfx/src/nsDeviceContext.cpp:54, 62, 411-416). So `devicePixelRatio` is always 60/n: 1.25 → 48 app units, 1.5 → 40, and 110% zoom at 1× → 55, which is a ratio of 1.0909….
- **Pixel snapping.** Each rect edge is rounded independently (`ScaleToNearestPixels`, gfx/src/nsRect.h:227-266).

### Test pages (R4.2)

`tools/collectors/rendering-sources/probe/layout-units.html` (runner `run-layout-units.mjs`) sets fractional widths, offsets, percentages, nested percentages and a transform, and reads back `getBoundingClientRect`. It ran on the dev host in all three engines: Edge 159 (Blink), the Playwright Firefox 157 build (Gecko) and the Playwright WebKit build. Raw output is in `research/notes/R4-probes/layout-units-{blink,gecko,webkit}.json`.

| Specified | Blink (Edge 159) | WebKit (Playwright) | Gecko (Firefox 157) |
|---|---|---|---|
| width 10.3px | 10.296875 (659/64, truncated) | 10.296875 | 10.300003 (618/60, float32 readback) |
| width 10.01px | 10 (640/64) | 10 | 10.016663 (601/60, rounded) |
| width 0.01px | 0 | 0 | 0.016663 (1/60) |
| width 99.99px | 99.984375 (6399/64) | 99.984375 | 99.983337 (5999/60) |
| 33.3333% of 100px | 33.328125 (2133/64) | 33.328125 | 33.316666 (1999/60) |
| every width and percentage is a multiple of | 1/64 | 1/64 | 1/60 |

The observations agree with the source rules: truncation to 1/64 in Blink and WebKit, round-half-up to 1/60 in Gecko. Gecko's DOMRect values pass through float32, so comparisons need a tolerance of about 1e-3 app units.

Still open:

- Firefox 162 (the pinned version) and a Safari build of known version.
- DPR 1.25 and 1.5 runs.
- Reference hosts.

## 6. What changes the output

| Factor | Mechanism | Where recorded |
|---|---|---|
| GPU model and driver | Blocklist and workaround entries; ANGLE backend; Graphite or Ganesh; MSAA limits | `research/hardware/gpu-lists.json`, `gpu.json` |
| ANGLE backend | `--use-angle`; per-backend WebGL limits (dev host: MAX_TEXTURE_SIZE 16384 on D3D11 vs 32768 on Vulkan) | `angle-strings.json`, R3 probe |
| GPU or software raster | `--disable-gpu-rasterization`, blocklist, Vulkan | section 1 |
| OS text settings | ClearType/DirectWrite registry and SPI values; fontconfig/GTK | `rasterizer-params.json` |
| Device scale factor | Linux subpixel positioning switch-over at DSF > 1; Gecko 60/n ratios; device-pixel snapping in WebKit | sections 4-5 |
| Colour profile and HDR | `--force-color-profile`, `gfx.color_management.mode`, colorDepth 24/30 | section 2 |
| Fonts | font set per OS (R9) | R9 |
| Zoom | Gecko APD re-rounding; Blink zoom applies to layout before LayoutUnit conversion (to confirm by the `layout-zoom` scene) | section 5 |
| Image format support | build flags and prefs | section 3 |

## 7. Reference capture

`reference/scenes/manifest.json` defines 32 starter scenes:

| Category | Scenes |
|---|---|
| Text | 8 |
| Layout | 4 |
| Canvas 2D (plus one colour scene that uses a canvas) | 4 |
| WebGL | 3 |
| WebGPU | 1 |
| Colour | 2 |
| Images | 4 |
| Compositing | 3 |
| SVG | 1 |
| Native theme | 2 |

Each scene has a viewport of 800×600, DPRs of 1, 1.25 and 1.5, both GPU paths, the factors it exercises, and the switch sweeps that apply. Captures are empty (`needs-device`).

A capture record stores the device, OS, browser, GPU, driver, GPU path, DPR, colour profile, switches, PNG path and sha256. The software path is:

- **Chromium:** `--disable-gpu-rasterization`. The full-software compositing switch set still has to be confirmed from source.
- **Firefox:** `gfx.webrender.software=true`.

R4.3 asks for 100 scenes captured on every M1 device on both GPU paths, which needs the device farm.

## 8. Gaps for the next pass

- Safari: Core Graphics/Core Animation, Core Text parameters, and ImageIO formats.
- Firefox WebRender glyph gamma and contrast.
- macOS Chromium font smoothing.
- Chromium compositing and layer promotion rules (`cc/`) and LCD-text eligibility. Only the scene was defined; the source was not read.
- Decoder libraries and versions (with R7).
- The full software-rendering switch set for Chromium.
- Probes: glyph corpus renders, Ubuntu font settings, LayoutUnit pages at DPR 1.25/1.5 and with zoom, on reference hosts with the pinned browser versions.
