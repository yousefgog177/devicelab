# R4 notes: Rendering pipeline (first pass, 2026-12-20)

No sub-agents were used.

## What was searched and fetched

The collector `rendering-sources` fetched 37 files and located 82 anchors with none missing. The list is in `research/notes/R4-source-anchors.json`.

- **Chromium 159.0.8154.112:**
  - `third_party/blink/renderer/platform/geometry/layout_unit.h`
  - `ui/gfx/font_render_params{.h,_win.cc,_linux.cc}`, `ui/gfx/font_util_win.cc`, `ui/gfx/win/direct_write.cc`
  - `ui/base/ui_base_features.cc`, `skia/BUILD.gn`
  - `gpu/config/gpu_finch_features.cc`, `gpu/config/gpu_util.cc`, `ui/gl/BUILD.gn`
  - `ui/display/*`, Blink `screen.cc`
  - Blink image decoders (`image_decoder.cc`, `BUILD.gn`), `third_party/blink/common/features.cc`, `third_party/blink/renderer/config.gni`
- **Skia 9512aca3e71f:** `include/core/SkTypes.h`.
- **Firefox FIREFOX_162_0_1_RELEASE:**
  - `gfx/src/{AppUnits.h,nsCoord.h,nsRect.h,nsDeviceContext.cpp}`
  - `image/DecoderFactory.cpp`, `toolkit/moz.configure`
  - `gfx/thebes/{gfxDWriteFonts.cpp,gfxDWriteCommon.h,gfxWindowsPlatform.cpp}`
  - `gfx/2d/ScaledFontFontconfig.cpp`, `gfx/config/gfxConfigManager.cpp`
  - `modules/libpref/init/StaticPrefList.yaml`
- **WebKit WebKit-7625.2.8.18.3:** `Source/WebCore/platform/LayoutUnit.h`, `platform/graphics/LayoutRect.h`, `platform/image-decoders/ScalableImageDecoder.cpp`.
- **GNOME mutter 46.0**, for R3 display records.

## Key findings

1. **Layout units.**
   - Blink and WebKit store 1/64 px in int32 and convert floats by truncation. In all three engines' tests, 10.3px reads back as 10.296875 in Blink and WebKit, and 0.01px as 0.
   - Gecko stores 1/60 px with round-half-up, so 10.01px reads back as 601/60 and 0.01px as 1/60. Gecko's device pixel ratio is always 60/n, because app units per device pixel are rounded, and zoom is re-rounded.
   - Test pages in Blink (Edge 159), Gecko (Playwright Firefox 157) and WebKit (Playwright WebKit build) confirmed that every measured width and percentage is a multiple of the engine's unit.
2. **Chromium Windows text.**
   - Antialiasing comes from SPI. Subpixel positioning follows antialiasing. Hinting is always medium. The subpixel order comes from the Avalon.Graphics PixelStructure or the SPI orientation.
   - Contrast and gamma come from DirectWrite only when the Avalon.Graphics key exists. Otherwise Skia's Windows defaults apply: contrast 1.0 and sRGB gamma.
3. **Chromium Linux text.**
   - fontconfig has the final say.
   - Subpixel positioning is used only above DSF 1, and then hinting is none.
   - Gamma is 1.2 and contrast 0.2.
4. **Graphite and GPU raster.**
   - Graphite is on by default on Windows, except on Intel GPUs: `kSkiaGraphiteWinIntel` is disabled and `kLateGraphiteFeatureCheck` is on. The Intel M1 laptop is therefore expected to use Ganesh, and NVIDIA and AMD to use Graphite.
   - GPU raster is on by default on Windows. On Linux it is on via the `USE_WEBGPU_ON_VULKAN_VIA_GL_INTEROP` build flag.
   - All of this is derived from source and needs a probe, because field trials can override it.
5. **`--force-color-profile` values.** The switch accepts 8 values (srgb, display-p3-d65, rec2020, scrgb-linear, hdr10, extended-srgb, generic-rgb, color-spin-gamma24). Anything else falls back to sRGB.
6. **Firefox defaults.** `gfx.color_management.mode` is 2 (tagged images only). Canvas 2D acceleration is on for Windows, macOS and Linux. Software WebRender is opt-in.
7. **JPEG XL.** It is enabled by source defaults in both Chromium 159 (jxl-rs v0.8, `kJXLImageFormat` on) and Firefox 162 (`MOZ_JXL` on, `image.jxl.enabled` true). A probe should confirm this in release builds.

## Assumptions

- **WebKit pin.** The WebKit tag WebKit-7625.2.8.18.3 (the newest Safari-branch tag on the mirror) stands in for the Safari pin. Its Safari version is unknown. Request: pins.json should pin the Safari/WebKit tag (owner: R2/R5 or the plan owner).
- **Probe engine builds.** The Gecko and WebKit test pages ran in Playwright's bundled builds: Firefox 157.0 (BuildID 20261002120333) and webkit-2370 on Windows. These are not the pinned Firefox 162 or a Safari build. The arithmetic is engine-level and unlikely to differ, but it is recorded as dev-host evidence only.
- **Dev-host text sample.** The resolved values come from applying the source rules to the captured host inputs. They were not read back from the browser.

## Blocked or left for later

- **R4.1.** Glyph-corpus renders on each M1 OS and device need the device farm. The Ubuntu 24.04 default fontconfig and GNOME font settings need a Linux reference host. Safari and Core Text, Firefox WebRender glyph gamma, and macOS Chromium smoothing were not read.
- **R4.2.** Tests have run only on the dev host, at DPR 1, with unpinned Gecko and WebKit builds. They still need Firefox 162, a known Safari, and DPR 1.25 and 1.5 plus zoom on reference hosts.
- **R4.3.** Reference captures need M1 devices. The manifest defines 32 of the 100 scenes the exit check asks for.
- **Not read in this pass:**
  - Chromium `cc/` layer promotion and LCD-text eligibility.
  - The full-software compositing switches.
  - Decoder library versions (R7 deps-map).
  - Progressive decoding.
  - Safari ImageIO formats.

## Dev-host probes (labelled `dev-win11-local`, not reference hosts)

- `research/notes/R4-probes/dev-host-text-display.json`, from `tools/collectors/rendering-sources/probe/host-text-display.ps1`. It is read-only: SystemParametersInfo plus HKCU registry reads.
- `research/notes/R4-probes/layout-units-{blink,gecko,webkit}.json`, from `run-layout-units.mjs`. Each browser ran headless with a fresh temporary profile and a 127.0.0.1 server.
