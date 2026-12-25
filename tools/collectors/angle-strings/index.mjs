// angle-strings: derives the WebGL renderer/vendor string formats per backend and browser family from
// ANGLE (pinned to the angle_revision in Chromium's DEPS at the pinned Chrome tag), Blink, Chromium's
// GL display selection, and Firefox's renderer sanitiser. Every format component cites the line it
// comes from; anchors are re-located on each run so a moved or changed implementation fails loudly.
// Output: research/hardware/angle-strings.json (formats + per-subject templates, status needs-probe
// for the driver-provided parts).
// Usage: node tools/collectors/angle-strings/index.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const pins = JSON.parse(await readFile(path.join(root, 'research', 'pins.json'), 'utf8'));
const subjects = JSON.parse(await readFile(path.join(here, '..', 'gpu-lists', 'subjects.json'), 'utf8'));
const CR = pins.browsers.chrome.sourceTag;
const FF = pins.browsers.firefox.sourceTag;
const CHECKED = '2026-12-20';

const deps = await fetchCached('angle-strings', CR, raw('chromium/chromium', CR, 'DEPS'), 'DEPS');
const ANGLE = /'angle_revision':\s*'([0-9a-f]{40})'/.exec(deps)[1];
const depsLine = deps.split('\n').findIndex((l) => l.includes("'angle_revision'")) + 1;

const FILES = {
  'angle:Display.cpp': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/Display.cpp'],
  'angle:Context.cpp': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/Context.cpp'],
  'angle:Renderer11.cpp': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/renderer/d3d/d3d11/Renderer11.cpp'],
  'angle:vk_renderer.cpp': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/renderer/vulkan/vk_renderer.cpp'],
  'angle:DisplayGL.cpp': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/renderer/gl/DisplayGL.cpp'],
  'angle:renderergl_utils.cpp': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/renderer/gl/renderergl_utils.cpp'],
  'angle:DisplayMtl.mm': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/renderer/metal/DisplayMtl.mm'],
  'angle:driver_utils.cpp': ['google/angle', 'angle/angle', ANGLE, 'src/libANGLE/renderer/driver_utils.cpp'],
  'angle:log_utils.h': ['google/angle', 'angle/angle', ANGLE, 'src/common/log_utils.h'],
  'cr:webgl_rendering_context_base.cc': ['chromium/chromium', 'chromium/src', CR, 'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc'],
  'cr:gles2_cmd_decoder_passthrough_doers.cc': ['chromium/chromium', 'chromium/src', CR, 'gpu/command_buffer/service/gles2_cmd_decoder_passthrough_doers.cc'],
  'cr:gl_display_initializer.cc': ['chromium/chromium', 'chromium/src', CR, 'ui/gl/init/gl_display_initializer.cc'],
  'cr:gl_switches.cc': ['chromium/chromium', 'chromium/src', CR, 'ui/gl/gl_switches.cc'],
  'cr:gpu_adapter.cc': ['chromium/chromium', 'chromium/src', CR, 'third_party/blink/renderer/modules/webgpu/gpu_adapter.cc'],
  'ff:SanitizeRenderer.cpp': ['mozilla-firefox/firefox', 'mozilla-firefox/firefox', FF, 'dom/canvas/SanitizeRenderer.cpp'],
  'ff:ClientWebGLContext.cpp': ['mozilla-firefox/firefox', 'mozilla-firefox/firefox', FF, 'dom/canvas/ClientWebGLContext.cpp'],
  'ff:StaticPrefList.yaml': ['mozilla-firefox/firefox', 'mozilla-firefox/firefox', FF, 'modules/libpref/init/StaticPrefList.yaml'],
};
const text = {};
for (const [k, [ghRepo, , rev, p]] of Object.entries(FILES)) text[k] = await fetchCached('angle-strings', rev, raw(ghRepo, rev, p), p);

// Anchor: [file key, needle, number of lines the cited span covers]
const ANCHORS = {
  frontendFormat: ['angle:Display.cpp', 'frontendRendererString << "ANGLE (" << vendorString', 2],
  commaRemoval: ['angle:Display.cpp', "// Commas are used as a separator in ANGLE's renderer string", 9],
  displayVendor: ['angle:Display.cpp', 'mVendorString                = "Google Inc.";', 6],
  webglNoFullVersion: ['angle:Context.cpp', 'mRendererString = makeStaticString(mDisplay->generateRendererString(!isWebGL()));', 1],
  d3d11Description: ['angle:Renderer11.cpp', 'std::string Renderer11::getRendererDescription() const', 15],
  d3d11Version: ['angle:Renderer11.cpp', 'std::string Renderer11::getVersionString(bool includeFullVersion) const', 10],
  d3d11ShaderModel: ['angle:Renderer11.cpp', 'int Renderer11::getMajorShaderModel() const', 12],
  vkDescription: ['angle:vk_renderer.cpp', 'std::string Renderer::getRendererDescription() const', 28],
  vkVersion: ['angle:vk_renderer.cpp', 'std::string Renderer::getVersionString(bool includeFullVersion) const', 14],
  glDescription: ['angle:DisplayGL.cpp', 'std::string DisplayGL::getRendererDescription()', 22],
  glSanitizeRenderer: ['angle:DisplayGL.cpp', 'std::string SanitizeRendererString(std::string rendererString)', 16],
  glSanitizeVersion: ['angle:DisplayGL.cpp', 'std::string SanitizeVersionString(std::string versionString, bool isES, bool includeFullVersion)', 27],
  glAmdSanitizeCondition: ['angle:renderergl_utils.cpp', 'ANGLE_FEATURE_CONDITION(features, sanitizeAMDGPURendererString, IsLinux() && hasAMD);', 1],
  metalDescription: ['angle:DisplayMtl.mm', 'std::string DisplayMtl::getRendererDescription()', 26],
  vendorNames: ['angle:driver_utils.cpp', 'std::string GetVendorString(uint32_t vendorId)', 44],
  fmtHex: ['angle:log_utils.h', 'stream << std::hex << std::uppercase << std::setw(N) << std::setfill(zero) << value;', 1],
  fmtHexWidth: ['angle:log_utils.h', 'constexpr int N = sizeof(T) * 2;', 1],
  blinkMaskedRenderer: ['cr:webgl_rendering_context_base.cc', 'return WebGLAny(script_state, String("WebKit WebGL"));', 1],
  blinkUnmasked: ['cr:webgl_rendering_context_base.cc', 'case WebGLDebugRendererInfo::kUnmaskedRendererWebgl:', 18],
  passthroughGetString: ['cr:gles2_cmd_decoder_passthrough_doers.cc', 'error::Error GLES2DecoderPassthroughImpl::DoGetString(GLenum name,', 25],
  defaultDisplayOrder: ['cr:gl_display_initializer.cc', 'if (supports_angle_vulkan && use_angle_default && default_angle_vulkan) {', 60],
  defaultAngleVulkanFeature: ['cr:gl_switches.cc', 'BASE_FEATURE(kDefaultANGLEVulkan,', 2],
  webgpuAdapterInfo: ['cr:gpu_adapter.cc', 'vendor_ = String::FromUtf8(info.vendor);', 9],
  ffSanitize: ['ff:SanitizeRenderer.cpp', 'std::string SanitizeRenderer(const std::string& raw_renderer) {', 80],
  ffChooseDevice: ['ff:SanitizeRenderer.cpp', 'static std::optional<std::string> ChooseDeviceReplacement(', 200],
  ffGetParameter: ['ff:ClientWebGLContext.cpp', 'case dom::WEBGL_debug_renderer_info_Binding::UNMASKED_RENDERER_WEBGL:', 16],
  ffMaskedRenderer: ['ff:ClientWebGLContext.cpp', 'case LOCAL_GL_RENDERER: {', 18],
  ffPrefSanitize: ['ff:StaticPrefList.yaml', '- name: webgl.sanitize-unmasked-renderer', 4],
  ffPrefRendererQuery: ['ff:StaticPrefList.yaml', '- name: webgl.enable-renderer-query', 4],
};
const cite = {};
for (const [id, [key, needle, span]] of Object.entries(ANCHORS)) {
  const lines = text[key].split('\n');
  const i = lines.findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`anchor ${id} not found in ${key}`);
  const [, repo, rev, p] = FILES[key];
  cite[id] = { kind: 'source', repo, path: p, revision: rev, lines: span > 1 ? `${i + 1}-${i + span}` : `${i + 1}`, checked: CHECKED };
}
const C = (...ids) => ids.map((id) => cite[id]);
const depsCite = { kind: 'source', repo: 'chromium/src', path: 'DEPS', revision: CR, lines: String(depsLine), checked: CHECKED };
const devProbe = { kind: 'probe', run: 'research/notes/R3-probes/dev-host-edge159-angle-backends.json', host: 'dev-win11-local' };

// Vendor short names from ANGLE GetVendorString (parsed, not hand-copied).
const vendorMap = {};
for (const m of text['angle:driver_utils.cpp'].matchAll(/case VENDOR_ID_(\w+):\s*(?:case VENDOR_ID_\w+:\s*)?return "([^"]+)";/g)) vendorMap[m[1]] = m[2];
const VENDOR_BY_ID = { '0x8086': vendorMap.INTEL, '0x10de': vendorMap.NVIDIA, '0x1002': vendorMap.AMD };
if (!VENDOR_BY_ID['0x8086'] || !VENDOR_BY_ID['0x10de'] || !VENDOR_BY_ID['0x1002']) throw new Error('vendor names not parsed');
const hex8 = (id) => '0x' + parseInt(id, 16).toString(16).toUpperCase().padStart(8, '0');

const formats = [
  {
    id: 'chromium-angle-frontend', family: 'chromium', applies: 'All ANGLE backends: UNMASKED_RENDERER_WEBGL in Chrome, Edge and Brave (Blink returns ANGLE GL_RENDERER unchanged through the passthrough command decoder)',
    template: 'ANGLE ({backendVendor}, {backendRendererDescription}, {backendVersion})',
    rules: [
      'Commas are removed from each of the three elements before joining (so commas only appear as the two separators).',
      'WebGL contexts call generateRendererString(includeFullVersion = !isWebGL()), so the driver version is omitted from {backendVersion} for WebGL.',
      'The ANGLE_GL_RENDERER environment variable overrides the whole string.',
    ],
    sources: C('frontendFormat', 'commaRemoval', 'webglNoFullVersion', 'blinkUnmasked', 'passthroughGetString'),
  },
  {
    id: 'chromium-unmasked-vendor', family: 'chromium', applies: 'UNMASKED_VENDOR_WEBGL',
    template: 'Google Inc. ({backendVendor})', rules: ['{backendVendor} is the backend getVendorString(); for D3D11, Vulkan and Metal this is ANGLE GetVendorString(PCI vendor id): ' + JSON.stringify(vendorMap)],
    sources: [...C('displayVendor', 'vendorNames'), devProbe], confirmedOnDevHost: 'Google Inc. (NVIDIA)',
  },
  {
    id: 'chromium-masked', family: 'chromium', applies: 'gl.RENDERER and gl.VENDOR without the debug extension',
    template: 'RENDERER = "WebKit WebGL"; VENDOR = "WebKit"', rules: [], sources: [...C('blinkMaskedRenderer'), devProbe],
  },
  {
    id: 'angle-d3d11', family: 'chromium', backend: 'd3d11', os: 'windows',
    template: 'ANGLE ({vendorShort}, {dxgiAdapterDescription} ({deviceId:0x%08X}) Direct3D11 vs_{sm} ps_{sm}, D3D11)',
    rules: [
      '{dxgiAdapterDescription} is DXGI_ADAPTER_DESC.Description from the driver (needs probe per GPU and driver).',
      '{deviceId} is printed by gl::FmtHex: "0x" then 8 upper-case hex digits, zero padded.',
      '"Direct3D11on12" replaces "Direct3D11" when ANGLE runs D3D11 on 12 (--use-angle=d3d11on12).',
      '{sm} is 5_0 for feature levels 11_0 to 12_1, 4_1 for 10_1, 4_0 for 10_0.',
      'Version element is "D3D11" for WebGL; non-WebGL contexts append "-<driver version>".',
    ],
    sources: [...C('d3d11Description', 'd3d11ShaderModel', 'd3d11Version', 'fmtHex', 'fmtHexWidth', 'vendorNames'), devProbe],
    confirmedOnDevHost: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  },
  {
    id: 'angle-vulkan', family: 'chromium', backend: 'vulkan', os: 'windows, linux',
    template: 'ANGLE ({vendorShort}, Vulkan {apiMajor}.{apiMinor}.{apiPatch} ({"NVIDIA " if NVIDIA}{VkPhysicalDeviceProperties.deviceName} ({deviceID:0x%08X})), {VkPhysicalDeviceDriverProperties.driverName or vendorShort})',
    rules: ['The Vulkan API version is the device apiVersion (driver dependent: needs probe).', 'For WebGL the version element is the driver name only; non-WebGL appends "-<decoded driver version>".'],
    sources: [...C('vkDescription', 'vkVersion', 'fmtHex'), devProbe],
    confirmedOnDevHost: 'ANGLE (NVIDIA, Vulkan 1.4.357 (NVIDIA NVIDIA GeForce RTX 5070 Ti (0x00002C05)), NVIDIA)',
  },
  {
    id: 'angle-opengl', family: 'chromium', backend: 'opengl', os: 'linux',
    template: 'ANGLE ({GL_VENDOR}, {GL_RENDERER (AMD: DRM/kernel suffix stripped)}, OpenGL {first token of GL_VERSION})',
    rules: [
      'Vendor and renderer are the native driver GL_VENDOR and GL_RENDERER strings (commas removed).',
      'On Linux with AMD, sanitizeAMDGPURendererString cuts the renderer at ", DRM " (adding ")") or at " (DRM ".',
      'For WebGL the version is "OpenGL " plus the GL_VERSION text up to the first space (e.g. a "4.6 (Core Profile) Mesa ..." version yields "OpenGL 4.6").',
      'This is the default Linux backend: GetEGLInitDisplays adds ANGLE_OPENGL then ANGLE_OPENGLES when ANGLE D3D is unavailable, and ANGLE Vulkan only when kDefaultANGLEVulkan (disabled by default) is on and Skia uses Vulkan. A field-trial seed can change this, so the harvest probe must confirm it.',
    ],
    sources: C('glDescription', 'glSanitizeRenderer', 'glSanitizeVersion', 'glAmdSanitizeCondition', 'defaultDisplayOrder', 'defaultAngleVulkanFeature'),
  },
  {
    id: 'angle-metal', family: 'chromium', backend: 'metal', os: 'macos', mOneScope: false,
    template: 'ANGLE ({vendorShort}, ANGLE Metal Renderer: {MTLDevice.name}, Unspecified Version)',
    rules: ['For WebGL the version element is the literal "Unspecified Version".'],
    sources: C('metalDescription'),
  },
  {
    id: 'firefox-webgl', family: 'gecko', os: 'all',
    template: 'UNMASKED_RENDERER_WEBGL = SanitizeRenderer(raw GL_RENDERER) when webgl.sanitize-unmasked-renderer (default true); RENDERER = the same sanitised string when webgl.enable-renderer-query (default true), else "Mozilla"; VENDOR = "Mozilla"; UNMASKED_VENDOR_WEBGL = raw GL vendor unless a fingerprinting-protection target applies',
    rules: [
      'SanitizeRenderer maps the device name to a representative bucket (for example any GeForce with model number 900-7999 -> "GeForce GTX 980", prefixed "NVIDIA " when the string starts with NVIDIA; Radeon RX/R5/R7/R9 -> "Radeon R9 200 Series"; Intel "...Graphics NNN" with NNN < 1000 -> "Intel(R) HD Graphics 400"; Intel "...Graphics" with no number -> "Intel(R) HD Graphics") and appends ", or similar".',
      'ANGLE D3D strings keep the vendor and the " Direct3D11 vs_5_0 ps_5_0" suffix: "ANGLE (<vendor>, <bucket> Direct3D11 vs_5_0 ps_5_0), or similar".',
      'Native GL strings: "<name> OpenGL Engine", "<name>/PCIe/SSE2" and "<name> (<anything>)" are reduced to <name> before bucketing.',
      'Resist-fingerprinting targets (WebGLRenderInfo, WebGLRendererConstant) replace both with "Mozilla".',
    ],
    sources: C('ffSanitize', 'ffChooseDevice', 'ffGetParameter', 'ffMaskedRenderer', 'ffPrefSanitize', 'ffPrefRendererQuery'),
  },
  {
    id: 'chromium-webgpu-adapter-info', family: 'chromium', applies: 'GPUAdapterInfo',
    template: 'vendor = Dawn vendor name (lower case, e.g. "nvidia"); architecture = Dawn architecture name (e.g. "blackwell"); device = ""; description = "" in ordinary sessions',
    rules: ['Blink copies wgpu AdapterInfo vendor/architecture/device/description; the dev-host probe shows device and description empty in an ordinary session. The masking point is in Dawn/Chromium adapter-info handling and is to be cited by the next pass.'],
    status: 'partial', sources: [...C('webgpuAdapterInfo'), devProbe],
  },
];

// Firefox SanitizeRenderer port (only the NVIDIA / AMD / Intel branches the M1 subjects need) so the
// bucket a subject lands in can be predicted from its device name. The raw string itself needs probe.
function ffChoose(str) {
  let m;
  if (/REMBRANDT|RENOIR|Vega|VII|Fury/.test(str)) return 'Radeon R9 200 Series';
  if ((m = /Radeon.*?((R[579X]|HD) )?([0-9][0-9][0-9]+)/.exec(str))) {
    if (m[2] === 'HD') return Number(m[3]) >= 5000 ? 'Radeon HD 5850' : 'Radeon HD 3200 Graphics';
    return 'Radeon R9 200 Series';
  }
  if (/NVIDIA|GeForce|Quadro/.test(str)) {
    let ret = 'GeForce 8800 GTX';
    if ((m = /GeForce.*?([0-9][0-9][0-9]+)/.exec(str))) { const n = Number(m[1]); ret = n >= 8000 ? 'GeForce 8800 GTX' : n >= 900 ? 'GeForce GTX 980' : n >= 400 ? 'GeForce GTX 480' : 'GeForce 8800 GTX'; }
    return str.startsWith('NVIDIA') ? 'NVIDIA ' + ret : ret;
  }
  if (/Intel/.test(str)) {
    if (str.includes('Intel(R) Arc(TM)')) return 'Intel(R) Arc(TM) A750 Graphics';
    if ((m = /Intel.*Graphics( P?([0-9][0-9][0-9]+))?/.exec(str))) {
      if (!m[1]) return 'Intel(R) HD Graphics';
      const n = Number(m[2]); return n >= 5000 ? 'Intel(R) HD Graphics 400' : n >= 1000 ? 'Intel(R) HD Graphics' : 'Intel(R) HD Graphics 400';
    }
    return 'Intel 945GM';
  }
  return null;
}
function ffSanitize(rawR) {
  let m;
  if ((m = /^ANGLE [(]([^,]*), ([^,]*)( Direct3D[^,]*), .*[)]$/.exec(rawR))) return `ANGLE (${m[1]}, ${ffChoose(m[2]) ?? 'Generic Renderer'}${m[3]}), or similar`;
  if ((m = /^(.*) OpenGL Engine$/.exec(rawR)) || (m = /^(.*)(\/PCIe?\/SSE2)$/.exec(rawR)) || (m = /^(.*)( [(].*[)])$/.exec(rawR))) return (ffChoose(m[1]) ?? 'Generic Renderer') + ', or similar';
  return (ffChoose(rawR) ?? 'Generic Renderer') + ', or similar';
}
// Self-test of the port against the sanitiser's own documented example (file comment: "GeForce RTX 3090" => "GeForce GTX 980").
if (ffChoose('GeForce RTX 3090') !== 'GeForce GTX 980') throw new Error('Firefox sanitiser port self-test failed');

const pciRecs = JSON.parse(await readFile(path.join(root, 'research', 'hardware', 'pci-ids.json'), 'utf8')).records;
const records = [];
for (const g of subjects.gpus) {
  const vendorShort = VENDOR_BY_ID[g.vendor];
  const pciName = pciRecs.find((r) => r.subject === g.id)?.name;
  const strings = {};
  for (const osId of g.os) {
    const osT = subjects.osTargets[osId];
    if (osT.type === 'win') {
      strings['windows:chromium/d3d11'] = {
        template: `ANGLE (${vendorShort}, {dxgiAdapterDescription} (${hex8(g.device)}) Direct3D11 vs_5_0 ps_5_0, D3D11)`,
        fixedParts: { vendorShort, deviceId: hex8(g.device), shaderModel: '5_0 (assumes D3D feature level >= 11_0)', version: 'D3D11' },
        open: ['dxgiAdapterDescription'], appliesTo: ['chrome-159', 'edge-159', 'brave-1.101 (unverified: Brave farbling may alter, see R2 brave-diff)'], status: 'needs-probe', format: 'angle-d3d11',
      };
      strings['windows:chromium/vendor'] = { value: `Google Inc. (${vendorShort})`, status: 'derived-from-source', format: 'chromium-unmasked-vendor' };
    } else {
      strings['linux:chromium/opengl'] = {
        template: 'ANGLE ({GL_VENDOR}, {GL_RENDERER}, OpenGL {glVersionMajorMinor})', open: ['GL_VENDOR', 'GL_RENDERER', 'glVersionMajorMinor'],
        appliesTo: ['chrome-159'], status: 'needs-probe', format: 'angle-opengl',
      };
      strings['linux:chromium/vendor'] = { template: 'Google Inc. ({GL_VENDOR})', open: ['GL_VENDOR'], status: 'needs-probe', format: 'chromium-unmasked-vendor' };
      // Firefox bucket prediction from the marketing name in pci.ids (bracketed part).
      const marketing = /\[([^\]]+)\]/.exec(pciName ?? '')?.[1]?.split('/')[0];
      const hypothetical = g.vendor === '0x10de' ? `NVIDIA GeForce ${marketing.replace(/^GeForce /, '')}/PCIe/SSE2` : g.vendor === '0x8086' ? `Mesa Intel(R) ${marketing} (driver codename)` : `AMD Radeon ${marketing.replace(/^Radeon /, '')} (radeonsi ...)`;
      strings['linux:firefox/unmaskedRenderer'] = {
        predicted: ffSanitize(hypothetical), predictedFrom: `hypothetical raw GL_RENDERER "${hypothetical}" built from the pci.ids marketing name; only the model-number tokens affect the bucket`,
        appliesTo: ['firefox-162'], status: 'needs-probe', format: 'firefox-webgl',
      };
    }
  }
  records.push({
    kind: 'subject-strings', gpu: g.id, vendor: g.vendor, device: g.device, pciName, strings,
    probe: 'Harvest probe on a reference host with this GPU: read UNMASKED_RENDERER_WEBGL/UNMASKED_VENDOR_WEBGL, RENDERER/VENDOR and GPUAdapterInfo in each M1 browser and backend (tools/collectors/angle-strings/probe/probe.html).',
    sources: [...C('frontendFormat', 'd3d11Description', 'vkDescription', 'glDescription', 'ffSanitize'), { kind: 'dataset', name: 'pci.ids (PCI ID Repository)', url: 'research/hardware/pci-ids.json', retrieved: CHECKED }],
    review: 'draft',
  });
}
for (const f of formats) records.push({ kind: 'format', ...f, review: 'draft' });
records.sort((a, b) => (a.kind + (a.id ?? a.gpu)).localeCompare(b.kind + (b.id ?? b.gpu)));
const out = await writeRecords('hardware/angle-strings.json', {
  collector: 'angle-strings', revision: `chromium ${CR}; angle ${ANGLE}; firefox ${FF}`, generated: CHECKED,
  angleRevision: ANGLE, angleRevisionSource: depsCite, vendorNames: vendorMap,
}, records);
console.log('wrote', out, 'angle', ANGLE);
for (const r of records.filter((r) => r.kind === 'subject-strings')) console.log(r.gpu, JSON.stringify(Object.fromEntries(Object.entries(r.strings).map(([k, v]) => [k, v.template ?? v.value ?? v.predicted]))));
