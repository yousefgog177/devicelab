// Composes the R4 machine-readable records from the source anchors (rendering-sources collector) and
// the dev-host probe outputs:
//   research/rendering/layout-units.json      per-engine fixed-point layout arithmetic
//   research/rendering/rasterizer-params.json per-browser, per-OS text rasterizer parameter sets
// Usage: node tools/collectors/rendering-sources/compose-records.mjs   (run index.mjs first)
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeRecords } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const anchorsFile = JSON.parse(await readFile(path.join(root, 'research', 'notes', 'R4-source-anchors.json'), 'utf8'));
const A = (...keys) => keys.map((k) => { const x = anchorsFile.anchors[k]; if (!x) throw new Error(`missing anchor ${k}`); const { text, ...s } = x; return s; });
const C = '2026-12-20';
const probe = (f) => ({ kind: 'probe', run: `research/notes/R4-probes/${f}`, host: 'dev-win11-local' });
const lu = {};
for (const e of ['blink', 'gecko', 'webkit']) lu[e] = JSON.parse(await readFile(path.join(root, 'research', 'notes', 'R4-probes', `layout-units-${e}.json`), 'utf8'));
const pick = (e, spec) => lu[e].result.widths.find((w) => Math.abs(w.specified - spec) < 1e-9)?.rect;
const observed = (e) => ({
  engineBuild: e === 'blink' ? 'Edge 159.0.4402.55 (Blink, pinned major)' : e === 'gecko' ? 'Firefox 157.0 Playwright build (not the pinned 162)' : 'Playwright WebKit build webkit-2370 on Windows (Safari mapping unknown)',
  widths: Object.fromEntries([10.3, 10.01, 0.01, 0.02, 99.99].map((s) => [String(s), pick(e, s)])),
  percent33_3333of100: lu[e].result.percents.find((p) => p.specified === 33.3333).rect,
  nested: lu[e].result.nested,
  analysis: lu[e].result.analysis,
});

const layout = [
  {
    kind: 'layout-units', engine: 'blink', browsers: ['chrome', 'edge', 'brave'], unit: '1/64 px', denominator: 64, storage: 'int32 (LayoutUnit = FixedPoint<6, int32_t>); inline layout uses FixedPoint<16, int32/int64> (1/65536 px)',
    rules: {
      fromFloat: { rule: 'The float constructor multiplies by 64 and saturates to int32, truncating toward zero (comment: "truncated to a multiple of Epsilon() near 0"); CSS lengths reach layout this way, so 10.3px stores 659/64 = 10.296875', sources: A('cr:layout_unit.h:ctorFloat', 'cr:layout_unit.h:fixedPointDenominator', 'cr:layout_unit.h:layoutUnitAlias') },
      fromFloatRoundCeilFloor: { rule: 'FromFloatRound/Ceil/Floor apply roundf/ceilf/floorf to value*64 and clamp', sources: A('cr:layout_unit.h:fromFloatRound', 'cr:layout_unit.h:fromFloatCeil', 'cr:layout_unit.h:fromFloatFloor') },
      round: { rule: 'Round() = ToInt() + ((Fraction().raw + 32) >> 6), with Fraction keeping the sign: halves round toward +infinity (2.5 -> 3, -2.5 -> -2)', sources: A('cr:layout_unit.h:round', 'cr:layout_unit.h:fraction') },
      floorCeil: { rule: 'Floor() is an arithmetic shift of the raw value; Ceil() rounds positive values up and truncates negative ones', sources: A('cr:layout_unit.h:floor', 'cr:layout_unit.h:ceil') },
      pixelSnapping: { rule: 'SnapSizeToPixel(size, location) = Round(Fraction(location) + size) - Round(Fraction(location)); a non-zero result is forced when |size| > 4/64 px, so thin boxes never snap to 0', sources: A('cr:layout_unit.h:snapSizeToPixel') },
    },
    observed: observed('blink'), sources: [...A('cr:layout_unit.h:layoutUnitAlias'), probe('layout-units-blink.json')], review: 'draft',
  },
  {
    kind: 'layout-units', engine: 'webkit', browsers: ['safari'], unit: '1/64 px', denominator: 64, storage: 'int (kLayoutUnitFractionalBits = 6)',
    rules: {
      fromFloat: { rule: 'LayoutUnit(float/double) stores clampTo<int>(value*64): truncation toward zero, as in Blink', sources: A('wk:LayoutUnit.h:ctorFloat', 'wk:LayoutUnit.h:fractionalBits') },
      fromFloatRound: { rule: 'fromFloatRound adds (positive) or subtracts (negative) epsilon/2 (1/128 px) and then truncates: halves round away from zero, matching Blink FromFloatRound (roundf on value*64) up to float precision', sources: A('wk:LayoutUnit.h:fromFloatRound', 'wk:LayoutUnit.h:fromFloatCeil') },
      round: { rule: 'round() = toInt() + ((fraction().raw + 32) >> 6): same formula as Blink', sources: A('wk:LayoutUnit.h:round') },
      pixelSnapping: { rule: 'Painting snaps to device pixels, not CSS pixels: roundToDevicePixel(value, deviceScaleFactor) rounds value*dsf (negative halves translated so they round the same direction as positive), floor/ceilToDevicePixel use raw*dsf/64; snappedIntRect and snapRectToDevicePixels apply these to rects', sources: A('wk:LayoutUnit.h:roundToDevicePixel', 'wk:LayoutUnit.h:floorToDevicePixel', 'wk:LayoutRect.h:snappedIntRect', 'wk:LayoutRect.h:snapRectToDevicePixels') },
    },
    observed: observed('webkit'), sources: [...A('wk:LayoutUnit.h:fractionalBits'), probe('layout-units-webkit.json')], review: 'draft',
  },
  {
    kind: 'layout-units', engine: 'gecko', browsers: ['firefox'], unit: '1/60 px (app unit)', denominator: 60, storage: 'nscoord = int32, limited to +/-((1 << 30) - 1)',
    rules: {
      fromFloat: { rule: 'CSS pixel values convert with NSToCoordRoundWithClamp(px * 60) = floor(x + 0.5): round half toward +infinity (10.01px -> 601/60; 0.01px -> 1/60)', sources: A('ff:AppUnits.h:perCSSPixel', 'ff:nsCoord.h:floatPixelsToAppUnits', 'ff:nsCoord.h:toCoordRound', 'ff:nsCoord.h:toCoordRoundWithClamp', 'ff:nsCoord.h:nscoordType') },
      devicePixels: { rule: 'App units per device pixel = max(1, lround(60 / devicePixelsPerCSSPixel)); full zoom re-rounds: APD = max(1, round(APD_unzoomed / zoom)) and the effective zoom becomes APD_unzoomed / APD, so devicePixelRatio is always 60/integer (1.25 -> 48, 1.5 -> 40; 110% zoom at 1x -> 55, i.e. 1.0909)', sources: A('ff:nsDeviceContext.cpp:apdFromScale', 'ff:nsDeviceContext.cpp:applyFullZoom', 'ff:nsDeviceContext.cpp:updateForZoom') },
      pixelSnapping: { rule: 'Rect snapping rounds each edge independently: ScaleToNearestPixels computes floor(edge / APD * scale + 0.5) for x, y, xMost and yMost, so width = round(xMost) - round(x)', sources: A('ff:nsRect.h:scaleToNearestPixels', 'ff:nsCoord.h:appUnitsToIntPixels') },
    },
    observed: observed('gecko'), sources: [...A('ff:AppUnits.h:perCSSPixel'), probe('layout-units-gecko.json')], review: 'draft',
  },
];

const devText = JSON.parse(await readFile(path.join(root, 'research', 'notes', 'R4-probes', 'dev-host-text-display.json'), 'utf8'));
const spi = devText.systemParametersInfo;
const raster = [
  {
    kind: 'rasterizer-params', browser: 'chromium', os: 'windows', rasterizer: 'Skia DirectWrite scaler context (fonts via DirectWrite; glyph masks blitted by Skia)',
    parameters: {
      antialiasing: { rule: 'SystemParametersInfo(SPI_GETFONTSMOOTHING)', sources: A('cr:font_render_params_win.cc:getParams') },
      subpixelPositioning: { rule: 'true when antialiasing is on, else false', sources: A('cr:font_render_params_win.cc:getParams') },
      hinting: { value: 'medium', rule: 'always HINTING_MEDIUM on Windows', sources: A('cr:font_render_params_win.cc:getParams') },
      subpixelRendering: { rule: 'Only when SPI_GETFONTSMOOTHINGTYPE == FE_FONTSMOOTHINGCLEARTYPE: PixelStructure from HKCU\\SOFTWARE\\Microsoft\\Avalon.Graphics\\<primary DISPLAYn> (0 none, 1 RGB, 2 BGR, other none); if that key is absent, SPI_GETFONTSMOOTHINGORIENTATION (RGB/BGR); otherwise none', sources: A('cr:font_render_params_win.cc:subpixelGeometry', 'cr:font_util_win.cc:registryKey') },
      contrast: { default: 1.0, rule: 'kUseGammaContrastRegistrySettings (enabled by default): if the Avalon.Graphics key of the primary display exists, IDWriteRenderingParams::GetEnhancedContrast() clamped to SkSurfaceProps contrast range; otherwise SK_GAMMA_CONTRAST, which skia/BUILD.gn sets to 1.0 on Windows', sources: A('cr:ui_base_features.cc:gammaContrastRegistry', 'cr:font_util_win.cc:textParameters', 'cr:font_util_win.cc:clamp', 'cr:BUILD.gn:gammaDefines') },
      gamma: { default: 'sRGB transfer (SK_GAMMA_SRGB; SK_GAMMA_EXPONENT defaults to 0.0 = sRGB)', rule: 'With the Avalon key: IDWriteRenderingParams::GetGamma() clamped below SkSurfaceProps max; otherwise SK_GAMMA_EXPONENT', sources: A('cr:font_util_win.cc:textParameters', 'cr:BUILD.gn:gammaDefines', 'sk:SkTypes.h:gammaDefaults') },
    },
    hostInputs: ['SPI_GETFONTSMOOTHING', 'SPI_GETFONTSMOOTHINGTYPE', 'SPI_GETFONTSMOOTHINGORIENTATION', 'HKCU\\SOFTWARE\\Microsoft\\Avalon.Graphics\\DISPLAYn: PixelStructure, EnhancedContrastLevel, GammaLevel (via IDWriteRenderingParams)'],
    devHostSample: {
      label: 'dev-win11-local, NOT a reference host',
      inputs: { ...spi, avalonGraphicsKeys: devText.registryAvalonGraphics.length },
      resolved: { antialiasing: spi.SPI_GETFONTSMOOTHING === 1, subpixelPositioning: spi.SPI_GETFONTSMOOTHING === 1, hinting: 'medium', subpixelRendering: spi.SPI_GETFONTSMOOTHINGTYPE === 2 ? (spi.SPI_GETFONTSMOOTHINGORIENTATION === 1 ? 'rgb' : spi.SPI_GETFONTSMOOTHINGORIENTATION === 0 ? 'bgr' : 'none') : 'none', contrast: 1.0, gamma: 'sRGB' },
      note: 'Resolved by applying the cited source rules to the captured inputs; not read back from the browser',
      sources: [probe('dev-host-text-display.json')],
    },
    status: 'partial', statusNote: 'Rules from source; renders of the glyph corpus on each M1 Windows device are needs-device. Whether Blink uses LCD (subpixel) text for a given layer also depends on compositing (opaque background, no transforms), recorded by the reference renders.',
    sources: A('cr:font_render_params_win.cc:getParams', 'cr:BUILD.gn:gammaDefines'), review: 'draft',
  },
  {
    kind: 'rasterizer-params', browser: 'chromium', os: 'linux', rasterizer: 'Skia FreeType scaler context with fontconfig settings',
    parameters: {
      baseline: { rule: 'Start from the GTK/LinuxUi default FontRenderParams, then let the fontconfig match for the family/size have the final say (antialias, hinting/hintstyle, rgba, autohint, embeddedbitmap)', sources: A('cr:font_render_params_linux.cc:finalRules', 'cr:font_render_params_linux.cc:queryFontconfig') },
      antialiasingOff: { rule: 'If antialiasing is off: full hinting, no subpixel rendering, no subpixel positioning', sources: A('cr:font_render_params_linux.cc:finalRules') },
      subpixelPositioning: { rule: 'On desktop Linux: enabled only when the device scale factor > 1 (unless --disable-font-subpixel-positioning); when enabled, hinting is forced to none', sources: A('cr:font_render_params_linux.cc:finalRules') },
      contrast: { value: 0.2, sources: A('cr:BUILD.gn:gammaDefines') },
      gamma: { value: 1.2, sources: A('cr:BUILD.gn:gammaDefines') },
    },
    hostInputs: ['fontconfig configuration (/etc/fonts, ~/.config/fontconfig) as matched per family and size', 'GTK/GNOME font settings (antialiasing, hinting, rgba) through LinuxUi', 'device scale factor'],
    status: 'partial', statusNote: 'Ubuntu 24.04 default fontconfig/GNOME values need a probe (fc-match -v and gsettings org.gnome.desktop.interface font-antialiasing/font-hinting/font-rgba-order) plus glyph-corpus renders on each M1 Linux device',
    sources: A('cr:font_render_params_linux.cc:finalRules', 'cr:BUILD.gn:gammaDefines'), review: 'draft',
  },
  {
    kind: 'rasterizer-params', browser: 'chromium', os: 'macos', rasterizer: 'Skia Core Text scaler context', mOneScope: false,
    parameters: { contrast: { value: 0.0, sources: A('cr:BUILD.gn:gammaDefines') }, gamma: { value: 'sRGB (SK_GAMMA_SRGB)', sources: A('cr:BUILD.gn:gammaDefines', 'sk:SkTypes.h:gammaDefaults') } },
    status: 'partial', statusNote: 'Font smoothing and subpixel positioning on macOS are not yet read from source; later families', sources: A('cr:BUILD.gn:gammaDefines'), review: 'draft',
  },
  {
    kind: 'rasterizer-params', browser: 'firefox', os: 'windows', rasterizer: 'DirectWrite (gfxDWriteFont) with WebRender glyph rasterization', mOneScope: false,
    parameters: {
      defaults: { value: { clearTypeLevel: 1.0, enhancedContrast: 1.0, gamma: 2.2, pixelGeometry: 'RGB', renderingMode: 'DWRITE_RENDERING_MODE_DEFAULT' }, rule: 'Hard-coded defaults, then IDWriteFactory::CreateRenderingParams values (enhanced contrast only if HKCU\\Software\\Microsoft\\Avalon.Graphics\\DISPLAY1\\EnhancedContrastLevel exists)', sources: A('ff:gfxDWriteFonts.cpp:clearTypeVars', 'ff:gfxDWriteCommon.h:clearTypePrefs') },
      prefOverrides: { rule: 'When system text quality is ClearType, prefs gfx.font_rendering.cleartype_params.cleartype_level (0-100), .enhanced_contrast (0-1000, /100), .gamma (1000-2200, /1000), .pixel_structure (0-2) and .rendering_mode (0-5) override; a valid rendering_mode also disables forced GDI-classic', sources: A('ff:gfxDWriteFonts.cpp:clearTypeVars', 'ff:gfxDWriteCommon.h:clearTypePrefs') },
      perMonitor: { rule: 'Per-monitor rendering params are also enumerated (CreateMonitorRenderingParams) for about:support', sources: A('ff:gfxWindowsPlatform.cpp:monitorParams') },
    },
    status: 'partial', statusNote: 'Firefox on Windows is not in the M1 set; recorded for later families', sources: A('ff:gfxDWriteFonts.cpp:clearTypeVars'), review: 'draft',
  },
  {
    kind: 'rasterizer-params', browser: 'firefox', os: 'linux', rasterizer: 'FreeType via ScaledFontFontconfig (WebRender glyph rasterizer)',
    parameters: {
      fromFontconfig: { rule: 'Per-font instance flags from the fontconfig pattern: FC_AUTOHINT -> autohint, FC_EMBOLDEN, FC_HINTING + FC_HINT_STYLE (slight -> light, medium -> normal, full -> full, none), FC_ANTIALIAS (off keeps embedded bitmaps), FC_RGBA -> subpixel order, LCD filter default FT_LCD_FILTER_LEGACY', sources: A('ff:ScaledFontFontconfig.cpp:fcSettings') },
      subpixelPositioning: { rule: 'Prefs gfx.text.subpixel-position.force-enabled / force-disabled override the platform choice', sources: A('ff:StaticPrefList.yaml:subpixelForceEnabled') },
    },
    status: 'partial', statusNote: 'Gamma/contrast handling in WebRender\'s glyph rasterizer not yet read; Ubuntu defaults and glyph renders need probe/device',
    sources: A('ff:ScaledFontFontconfig.cpp:fcSettings'), review: 'draft',
  },
  {
    kind: 'rasterizer-params', browser: 'safari', os: 'macos', rasterizer: 'Core Text / Core Graphics', mOneScope: false,
    parameters: {}, status: 'partial', statusNote: 'Not read in this pass (Safari is not in M1); needs WebKit FontCascade/Core Text source reading and a macOS probe (defaults read -g AppleFontSmoothing)',
    sources: A('wk:LayoutUnit.h:fractionalBits'), review: 'draft',
  },
];

await writeRecords('rendering/layout-units.json', { collector: 'rendering-sources/compose-records', revision: JSON.stringify(anchorsFile.revision), generated: C }, layout);
await writeRecords('rendering/rasterizer-params.json', { collector: 'rendering-sources/compose-records', revision: JSON.stringify(anchorsFile.revision), generated: C }, raster);
console.log('wrote rendering/layout-units.json and rendering/rasterizer-params.json');
