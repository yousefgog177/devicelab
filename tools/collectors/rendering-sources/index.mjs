// rendering-sources: fetches the browser source files that research/rendering.md (track R4) cites,
// at the pinned tags, and locates each cited construct (anchor) so every citation carries an exact
// line range. Anchors that are not found are reported (and fail the run with --strict), so a re-run
// at a new browser version shows which claims need re-reading.
// Output: research/notes/R4-source-anchors.json
// Also cites the GNOME mutter and Chromium display code used by research/hardware/display.json (R3).
// Usage: node tools/collectors/rendering-sources/index.mjs [--strict]
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCached, raw, stableStringify } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const pins = JSON.parse(await readFile(path.join(root, 'research', 'pins.json'), 'utf8'));
const CR = pins.browsers.chrome.sourceTag;
const FF = pins.browsers.firefox.sourceTag;
// Safari's stable WebKit tag is not yet pinned (pins.json defers it to R2/R5). The newest Safari-branch
// tag on the WebKit GitHub mirror on 2026-12-20 is used; its Safari version mapping is pending.
const WK = 'WebKit-7625.2.8.18.3';
const CHECKED = '2026-12-20';
const strict = process.argv.includes('--strict');

const SKIA = "9512aca3e71f1f5b9d8148e3936b43e7213d3c91"; // skia_revision in Chromium DEPS at the pinned tag
const MUTTER = "46.0"; // GNOME 46 mutter tag (Ubuntu 24.04 ships GNOME 46; exact Ubuntu package version needs probe)
const R = { cr: ["chromium/chromium", "chromium/src", CR], ff: ["mozilla-firefox/firefox", "mozilla-firefox/firefox", FF], wk: ["WebKit/WebKit", "WebKit/WebKit", WK], sk: ["google/skia", "skia", SKIA], gn: ["GNOME/mutter", "GNOME/mutter", MUTTER] };
const url = (rk, rev, p) => (rk === "gn" ? `https://gitlab.gnome.org/GNOME/mutter/-/raw/${rev}/${p}` : raw(R[rk][0], rev, p));
// [repoKey, path, { anchorId: [needle (string or RegExp), span] }]
const FILES = [
  ["cr", "third_party/blink/renderer/platform/geometry/layout_unit.h", {
    layoutUnitAlias: ["using LayoutUnit = FixedPoint<6, int32_t>;", 3],
    fixedPointDenominator: ["static constexpr int kFixedPointDenominator = 1 << kFractionalBits;", 1],
    ctorFloat: ["constexpr explicit FixedPoint(float value)", 2],
    fromFloatCeil: ["static FixedPoint FromFloatCeil(float value) {", 3],
    fromFloatFloor: ["static FixedPoint FromFloatFloor(float value) {", 3],
    fromFloatRound: ["static FixedPoint FromFloatRound(float value) {", 3],
    ceil: ["Storage Ceil() const {", 9], round: ["ALWAYS_INLINE Storage Round() const {", 4], floor: ["Storage Floor() const {", 7],
    fraction: ["FixedPoint Fraction() const {", 5],
    snapSizeToPixel: ["inline int SnapSizeToPixel(LayoutUnit size, LayoutUnit location) {", 9],
  }],
  ["cr", "ui/gfx/font_render_params.h", { struct: ["struct COMPONENT_EXPORT(GFX) FontRenderParams {", 64] }],
  ["cr", "ui/gfx/font_render_params_win.cc", {
    subpixelGeometry: ["FontRenderParams::SubpixelRendering GetSubpixelRenderingGeometry() {", 29],
    getParams: ["const FontRenderParams& GetParams() {", 38],
  }],
  ["cr", "ui/gfx/font_util_win.cc", { textParameters: ["TextParameters GetTextParameters() {", 27], registryKey: ["base::win::RegKey FontUtilWin::GetTextSettingsRegistryKey(REGSAM access) {", 14], clamp: ["float FontUtilWin::ClampContrast(float value) {", 12] }],
  ["cr", "ui/base/ui_base_features.cc", { gammaContrastRegistry: ["BASE_FEATURE(kUseGammaContrastRegistrySettings,", 2] }],
  ["cr", "skia/BUILD.gn", { gammaDefines: ["# `SK_GAMMA_EXPONENT` and `SK_GAMMA_CONTRAST` are settings for text", 31] }],
  ["sk", "include/core/SkTypes.h", { gammaDefaults: ["#if !defined(SK_GAMMA_EXPONENT)", 10] }],
  ["cr", "ui/gfx/font_render_params_linux.cc", { queryFontconfig: ["bool QueryFontconfig(const FontRenderParamsQuery& query,", 75], finalRules: ["// Start with the delegate's settings, but let Fontconfig have the final say.", 37] }],
  ["cr", "gpu/config/gpu_finch_features.cc", { gpuRasterDefault: ["BASE_FEATURE(kDefaultEnableGpuRasterization,", 8], skiaGraphite: ["BASE_FEATURE(kSkiaGraphite,", 7], skiaGraphiteWinIntel: ["BASE_FEATURE(kSkiaGraphiteWinIntel,", 2], lateGraphiteCheck: ["BASE_FEATURE(kLateGraphiteFeatureCheck,", 7], graphiteSupportedByDevice: ["bool IsSkiaGraphiteSupportedByDevice() {", 27] }],
  ["cr", "ui/gl/BUILD.gn", { interopFlag: ["use_webgpu_on_vulkan_via_gl_interop = enable_vulkan && is_linux && use_dawn", 1] }],
  ["cr", "gpu/config/gpu_util.cc", { gpuRasterStatus: ["GpuFeatureStatus GetGpuRasterizationFeatureStatus(", 31], graphiteStatus: ["GpuFeatureStatus GetSkiaGraphiteFeatureStatus(", 31] }],
  ["cr", "ui/display/util/display_util.cc", { forcedProfiles: ["gfx::ColorSpace ForcedColorProfileStringToColorSpace(const std::string& value) {", 26] }],
  ["cr", "ui/display/display_switches.cc", { forceColorProfile: ["const char kForceDisplayColorProfile[] = \"force-color-profile\";", 1], forceRasterColorProfile: ["const char kForceRasterColorProfile[] = \"force-raster-color-profile\";", 1] }],
  ["cr", "ui/display/display.h", { bitsPerPixel: ["static constexpr int kDefaultBitsPerPixel = 24;", 7] }],
  ["cr", "ui/display/display.cc", { hdrDepth: ["if (color_spaces_->color_spaces().SupportsHDR()) {", 7] }],
  ["cr", "third_party/blink/renderer/core/frame/screen.cc", { colorDepth: ["unsigned Screen::colorDepth() const {", 14], availHeight: ["int Screen::availHeight() const {", 5] }],
  ["cr", "ui/display/win/screen_win.cc", { bounds: ["const gfx::Rect bounds = gfx::ScaleToEnclosingRect(display_info.screen_rect(),", 2], workArea: ["display.set_work_area(gfx::ScaleToEnclosingRect(", 2] }],
  ["cr", "third_party/blink/renderer/platform/image-decoders/image_decoder.cc", { sniffMime: ["String SniffMimeTypeInternal(scoped_refptr<SegmentReader> reader,", 60], createByMime: ["} else if (mime_type == \"image/png\" || mime_type == \"image/x-png\" ||", 40] }],
  ["cr", "third_party/blink/common/features.cc", { jxlFeature: ["BASE_FEATURE(kJXLImageFormat, base::FEATURE_ENABLED_BY_DEFAULT);", 1] }],
  ["cr", "third_party/blink/renderer/config.gni", { jxlBuild: ["enable_jxl_decoder = true", 1] }],
  ["cr", "third_party/blink/renderer/platform/image-decoders/BUILD.gn", { jxlRs: ["//third_party/rust/jxl/v0_8/wrapper:jxl_rs", 1] }],
  ["ff", "gfx/src/AppUnits.h", { perCSSPixel: ["AppUnitsPerCSSPixel() { return 60; }", 1] }],
  ["ff", "gfx/src/nsCoord.h", { nscoordType: ["using nscoord = int32_t;", 3], toCoordRound: ["inline nscoord NSToCoordRound(float aValue) {", 3], toCoordRoundWithClamp: ["inline nscoord NSToCoordRoundWithClamp(float aValue) {", 10], floatPixelsToAppUnits: ["inline nscoord NSFloatPixelsToAppUnits(float aPixels, float aAppUnitsPerPixel) {", 3], appUnitsToIntPixels: ["inline int32_t NSAppUnitsToIntPixels(nscoord aAppUnits,", 4] }],
  ["ff", "gfx/src/nsRect.h", { scaleToNearestPixels: ["inline mozilla::gfx::IntRect nsRect::ScaleToNearestPixels(", 40] }],
  ["ff", "gfx/src/nsDeviceContext.cpp", { apdFromScale: ["return std::max(1, NS_lround(AppUnitsPerCSSPixel() / aScale.scale));", 1], applyFullZoom: ["return std::max(1, NSToIntRound(float(aUnzoomedAppUnits) / aFullZoom));", 1], updateForZoom: ["void nsDeviceContext::UpdateAppUnitsForFullZoom() {", 6] }],
  ["ff", "image/DecoderFactory.cpp", { getDecoderType: ["DecoderType DecoderFactory::GetDecoderType(const char* aMimeType) {", 70] }],
  ["ff", "toolkit/moz.configure", { jxlOption: ["option(\"--disable-jxl\", help=\"Disable jxl image support\")", 12] }],
  ["ff", "gfx/thebes/gfxDWriteFonts.cpp", { clearTypeVars: ["void gfxDWriteFont::UpdateClearTypeVars() {", 90] }],
  ["ff", "gfx/thebes/gfxDWriteCommon.h", { clearTypePrefs: ["#define GFX_CLEARTYPE_PARAMS \"gfx.font_rendering.cleartype_params.\"", 15] }],
  ["ff", "gfx/thebes/gfxWindowsPlatform.cpp", { monitorParams: ["static BOOL CALLBACK AppendClearTypeParams(HMONITOR aMonitor, HDC, LPRECT,", 25] }],
  ["ff", "gfx/2d/ScaledFontFontconfig.cpp", { fcSettings: ["ScaledFontFontconfig::InstanceData::InstanceData(", 90] }],
  ["ff", "gfx/config/gfxConfigManager.cpp", { configureWebRender: ["void gfxConfigManager::ConfigureWebRender() {", 70] }],
  ["ff", "modules/libpref/init/StaticPrefList.yaml", {
    colorMgmtMode: ["- name: gfx.color_management.mode", 4], imageJxl: ["- name: image.jxl.enabled", 4],
    canvasAccelerated: ["- name: gfx.canvas.accelerated", 12], wrSoftware: ["- name: gfx.webrender.software", 4], devPixelsPerPx: ["- name: layout.css.devPixelsPerPx", 4],
    subpixelForceEnabled: ["- name: gfx.text.subpixel-position.force-enabled", 4],
  }],
  ["wk", "Source/WebCore/platform/LayoutUnit.h", {
    fractionalBits: ["inline constexpr int kLayoutUnitFractionalBits = 6;", 2], ctorFloat: ["explicit LayoutUnit(double value)", 3],
    fromFloatCeil: ["static LayoutUnit fromFloatCeil(float value)", 3], fromFloatRound: ["static LayoutUnit fromFloatRound(float value)", 5], round: ["int round() const", 3],
    roundToDevicePixel: ["inline float roundToDevicePixel(LayoutUnit value, float pixelSnappingFactor, bool needsDirectionalRounding = false)", 15],
    floorToDevicePixel: ["inline float floorToDevicePixel(LayoutUnit value, float pixelSnappingFactor)", 4],
  }],
  ["wk", "Source/WebCore/platform/graphics/LayoutRect.h", { snappedIntRect: ["inline IntRect snappedIntRect(const LayoutRect& rect)", 5], snapRectToDevicePixels: ["inline FloatRect snapRectToDevicePixels(const LayoutRect& rect, float pixelSnappingFactor)", 5] }],
  ["wk", "Source/WebCore/platform/image-decoders/ScalableImageDecoder.cpp", { create: ["RefPtr<ScalableImageDecoder> ScalableImageDecoder::create(", 50] }],
  ["gn", "src/backends/meta-monitor.c", { scaleConstants: ["#define SCALE_FACTORS_PER_INTEGER 4", 5], calculateScale: ["calculate_scale (MetaMonitor                *monitor,", 75], closestScale: ["get_closest_scale_factor_for_resolution (float width,", 60], validForSize: ["is_scale_valid_for_size (float width,", 10] }],
  ["gn", "data/org.gnome.mutter.gschema.xml.in", { experimentalFramebuffer: ["• “scale-monitor-framebuffer” — makes mutter default to layout logical", 6] }],
];

const anchors = {};
const missing = [];
const files = [];
for (const [rk, p, wanted] of FILES) {
  const [, repo, rev] = R[rk];
  let text;
  try { text = await fetchCached('rendering-sources', rev, url(rk, rev, p), p); }
  catch (e) { missing.push({ file: `${repo}/${p}`, error: String(e.message ?? e) }); continue; }
  const lines = text.split('\n');
  files.push({ repo, path: p, revision: rev, lines: lines.length });
  for (const [id, [needle, span]] of Object.entries(wanted)) {
    const i = lines.findIndex((l) => (typeof needle === 'string' ? l.includes(needle) : needle.test(l)));
    if (i < 0) { missing.push({ anchor: `${rk}:${id}`, file: `${repo}/${p}` }); continue; }
    anchors[`${rk}:${p.split('/').pop()}:${id}`] = {
      kind: 'source', repo, path: p, revision: rev, lines: span > 1 ? `${i + 1}-${Math.min(i + span, lines.length)}` : `${i + 1}`, checked: CHECKED,
      text: lines.slice(i, i + Math.min(span, 3)).map((l) => l.trim()).join(' ').slice(0, 240),
    };
  }
}
const out = path.join(root, 'research', 'notes', 'R4-source-anchors.json');
await writeFile(out, stableStringify({ collector: 'rendering-sources', revision: { chromium: CR, firefox: FF, webkit: WK }, generated: CHECKED, files, anchors, missing }));
console.log('wrote', out, 'anchors', Object.keys(anchors).length, 'missing', missing.length);
for (const m of missing) console.log('  missing', JSON.stringify(m));
if (strict && missing.length) process.exit(1);
