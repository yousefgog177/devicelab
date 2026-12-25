// bundle-data: copies the source data @devicelab/graphics needs into src/generated/*.ts.
//
// Sources (read only; nothing under research/ or .cache/ is written):
//   .cache/sources/gpu-lists/<chromium tag>/           Chromium software_rendering_list.json, gpu_driver_bug_list.json,
//                                                      plus gpu_control_list.cc / gpu_util.cc / device_perf_info.h, which
//                                                      are only checked (anchors) so a changed C++ matcher fails loudly.
//   .cache/sources/webgpu-tiers/<dawn rev>/src_dawn_gpu_info.json   Dawn PCI id -> vendor / architecture table.
//   research/hardware/webgpu-tiers.json                Dawn limit tiers (Limits.cpp), already extracted with sources.
//   research/hardware/angle-strings.json               ANGLE / Firefox identity string formats and ANGLE vendor names.
//   .cache/sources/angle-strings/<angle rev>/src_libANGLE_renderer_driver_utils.cpp   Intel device tables (IsSkylake...).
//   .cache/sources/gpu-identity-options/angle-<rev>/FeaturesD3D_autogen.h            ANGLE D3D feature names.
//   .cache/sources/angle-strings/FIREFOX_162_0_1_RELEASE/dom_canvas_SanitizeRenderer.cpp   hashed only (code port).
//
// Usage: node scripts/bundle-data.mjs [--check]
//   --check   exit 1 if a generated file differs from what the sources produce (nothing is written).
// When the .cache sources are missing (fresh clone without the collector cache) and the generated files exist,
// the committed generated files are kept and the script exits 0.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANGLE_CHECKOUT, angleBackends, angleCheckoutAvailable } from './angle-backends.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, '..');
const ROOT = path.resolve(PKG, '..', '..');
const OUT = path.join(PKG, 'src', 'generated');

export const CHROMIUM_TAG = '159.0.8154.112';
export const DAWN_REVISION = '0538bada48babf48af3401c0a34706536fd46a3d';
export const ANGLE_REVISION = 'a7c669049dfa4981aa817c3132148d7e765645e2';
export const FIREFOX_TAG = 'FIREFOX_162_0_1_RELEASE';

const SOURCES = {
  swList: `.cache/sources/gpu-lists/${CHROMIUM_TAG}/gpu_config_software_rendering_list.json`,
  bugList: `.cache/sources/gpu-lists/${CHROMIUM_TAG}/gpu_config_gpu_driver_bug_list.json`,
  controlList: `.cache/sources/gpu-lists/${CHROMIUM_TAG}/gpu_config_gpu_control_list.cc`,
  gpuUtil: `.cache/sources/gpu-lists/${CHROMIUM_TAG}/gpu_config_gpu_util.cc`,
  perfInfo: `.cache/sources/gpu-lists/${CHROMIUM_TAG}/gpu_config_device_perf_info.h`,
  dawnGpuInfo: `.cache/sources/webgpu-tiers/${DAWN_REVISION}/src_dawn_gpu_info.json`,
  webgpuTiers: 'research/hardware/webgpu-tiers.json',
  angleStrings: 'research/hardware/angle-strings.json',
  angleDriverUtils: `.cache/sources/angle-strings/${ANGLE_REVISION}/src_libANGLE_renderer_driver_utils.cpp`,
  angleFeaturesD3D: `.cache/sources/gpu-identity-options/angle-${ANGLE_REVISION.slice(0, 12)}/FeaturesD3D_autogen.h`,
  angleRenderer11Utils: `.cache/sources/gpu-identity-options/angle-${ANGLE_REVISION.slice(0, 12)}/src_libANGLE_renderer_d3d_d3d11_renderer11_utils.cpp`,
  firefoxSanitize: `.cache/sources/angle-strings/${FIREFOX_TAG}/dom_canvas_SanitizeRenderer.cpp`,
};

// Where each source comes from upstream (for the provenance table in src/generated/sources.ts).
const UPSTREAM = {
  swList: { repo: 'chromium/src', path: 'gpu/config/software_rendering_list.json', revision: CHROMIUM_TAG },
  bugList: { repo: 'chromium/src', path: 'gpu/config/gpu_driver_bug_list.json', revision: CHROMIUM_TAG },
  controlList: { repo: 'chromium/src', path: 'gpu/config/gpu_control_list.cc', revision: CHROMIUM_TAG },
  gpuUtil: { repo: 'chromium/src', path: 'gpu/config/gpu_util.cc', revision: CHROMIUM_TAG },
  perfInfo: { repo: 'chromium/src', path: 'gpu/config/device_perf_info.h', revision: CHROMIUM_TAG },
  dawnGpuInfo: { repo: 'dawn', path: 'src/dawn/gpu_info.json', revision: DAWN_REVISION },
  webgpuTiers: { repo: 'devicelab', path: 'research/hardware/webgpu-tiers.json', revision: `dawn ${DAWN_REVISION}` },
  angleStrings: {
    repo: 'devicelab',
    path: 'research/hardware/angle-strings.json',
    revision: `angle ${ANGLE_REVISION}`,
  },
  angleDriverUtils: { repo: 'angle/angle', path: 'src/libANGLE/renderer/driver_utils.cpp', revision: ANGLE_REVISION },
  angleFeaturesD3D: {
    repo: 'angle/angle',
    path: 'include/platform/autogen/FeaturesD3D_autogen.h',
    revision: ANGLE_REVISION,
  },
  angleRenderer11Utils: {
    repo: 'angle/angle',
    path: 'src/libANGLE/renderer/d3d/d3d11/renderer11_utils.cpp',
    revision: ANGLE_REVISION,
  },
  firefoxSanitize: { repo: 'mozilla/gecko', path: 'dom/canvas/SanitizeRenderer.cpp', revision: FIREFOX_TAG },
};

const OUTPUTS = ['chromium-gpu-lists.ts', 'dawn-gpu-info.ts', 'angle.ts', 'webgpu-tiers.ts', 'sources.ts'];

const read = (k) => readFileSync(path.join(ROOT, SOURCES[k]), 'utf8').replace(/\r\n/g, '\n');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const lineOf = (text, needle) => text.split('\n').findIndex((l) => l.includes(needle)) + 1;

// ---------------------------------------------------------------------------------------------------------------
// Chromium GPU control lists.

// Condition keys the TypeScript port (src/control-list.ts) understands. A key outside these sets means Chromium
// added a matcher the port does not know: fail instead of silently ignoring it.
const CONDITION_KEYS = new Set([
  'os',
  'vendor_id',
  'device_id',
  'device_revision',
  'multi_gpu_category',
  'multi_gpu_style',
  'driver_vendor',
  'driver_version',
  'gl_type',
  'gl_version',
  'gl_version_string',
  'gl_vendor',
  'gl_renderer',
  'gl_extensions',
  'gl_reset_notification_strategy',
  'direct_rendering_version',
  'in_process_gpu',
  'pixel_shader_version',
  'intel_gpu_series',
  'intel_gpu_generation',
  'd3d11_feature_level',
  'gpu_count',
  'subpixel_font_rendering',
  'machine_model_name',
  'machine_model_version',
  'comment',
]);
const ENTRY_KEYS = new Set([
  ...CONDITION_KEYS,
  'id',
  'description',
  'cr_bugs',
  'webkit_bugs',
  'features',
  'exceptions',
  'test_group',
  'driver_update_url',
  'disabled_extensions',
  'disabled_webgl_extensions',
]);
const VERSION_KEYS = new Set(['op', 'value', 'value2', 'style', 'schema', 'comment', 'comment2']);
const OS_KEYS = new Set(['type', 'version', 'comment']);
const VERSION_FIELDS = [
  'driver_version',
  'gl_version',
  'direct_rendering_version',
  'pixel_shader_version',
  'intel_gpu_generation',
  'd3d11_feature_level',
  'gpu_count',
  'machine_model_version',
];

function checkConditionKeys(where, c) {
  for (const k of Object.keys(c))
    if (!(where === 'exception' ? CONDITION_KEYS : ENTRY_KEYS).has(k)) fail(`${where} key ${k}`);
  if (c.os) for (const k of Object.keys(c.os)) if (!OS_KEYS.has(k)) fail(`${where}.os key ${k}`);
  if (c.os?.version)
    for (const k of Object.keys(c.os.version)) if (!VERSION_KEYS.has(k)) fail(`${where}.os.version key ${k}`);
  for (const f of VERSION_FIELDS)
    if (c[f]) for (const k of Object.keys(c[f])) if (!VERSION_KEYS.has(k)) fail(`${where}.${f} key ${k}`);
}
function fail(what) {
  throw new Error(`bundle-data: the GpuControlList port in src/control-list.ts does not know ${what}; port it first`);
}

// Anchors from tools/collectors/gpu-lists/control-list.mjs checkPort(): the C++ this package ports must not have moved.
function checkPort(ctl, util, perf) {
  const anchors = {
    conditionsContains: lineOf(ctl, 'bool GpuControlList::Conditions::Contains('),
    entryContains: lineOf(ctl, 'bool GpuControlList::Entry::Contains('),
    versionContains: lineOf(ctl, 'bool GpuControlList::Version::Contains('),
    makeDecision: lineOf(ctl, 'std::set<int32_t> GpuControlList::MakeDecision('),
    needsMoreInfo: lineOf(ctl, 'bool GpuControlList::Conditions::NeedsMoreInfo('),
    processAngle: lineOf(ctl, 'GpuControlList::GLType GpuControlList::ProcessANGLEGLRenderer('),
    intelSeries: lineOf(util, 'IntelGpuSeriesType GetIntelGpuSeriesType('),
    intelGeneration: lineOf(util, 'IntelGpuGeneration GetIntelGpuGeneration(uint32_t vendor_id'),
    computeFeatureInfo: lineOf(util, 'GpuFeatureInfo ComputeGpuFeatureInfo(const GPUInfo& gpu_info,'),
    adjustToWorkarounds: lineOf(util, 'void AdjustGpuFeatureStatusToWorkarounds('),
    generationEnum: lineOf(perf, 'enum class IntelGpuGeneration'),
  };
  for (const [k, v] of Object.entries(anchors)) if (!v) throw new Error(`bundle-data: anchor not found: ${k}`);
  for (const needle of [
    'RE2::FullMatch(gl_renderer, "ANGLE \\\\((.*), (.*), (.*)\\\\)"',
    'if (base::StartsWith(parts[2], "OpenGL ES ", base::CompareCase::SENSITIVE)) {',
    '} else if (schema == kVersionSchemaNvidiaDriver) {',
    'if (i > 0 && version_style == kVersionStyleLexical)',
    'if (exception.Contains(target_os_type, target_os_version, gpu_info) &&\n        !exception.NeedsMoreInfo(gpu_info)) {',
    'if (input.empty() || pattern.empty())',
  ])
    if (!ctl.includes(needle)) throw new Error(`bundle-data: gpu_control_list.cc changed: ${needle.split('\n')[0]}`);
  for (const needle of [
    'case 0xE200:',
    'return IntelGpuSeriesType::kBattlemage;',
    'case 0xB000:',
    'return IntelGpuSeriesType::kPantherlake;',
    'return IntelGpuGeneration::kXe3;',
    'driver_bug_disabled_extensions = list->GetDisabledExtensions();',
    'gpu::GpuDriverBugList::AppendWorkaroundsFromCommandLine(',
    'if (gpu_feature_info->IsWorkaroundEnabled(DISABLE_D3D11)) {',
    'if (gpu_feature_info->IsWorkaroundEnabled(DISABLE_WEBNN_FOR_GPU) &&',
  ])
    if (!util.includes(needle)) throw new Error(`bundle-data: gpu_util.cc changed: ${needle}`);
  if (!/kXe = 12,\s*kXe2 = 13,\s*kXe3 = 14,/.test(perf))
    throw new Error('bundle-data: IntelGpuGeneration values changed');
  return anchors;
}

// GPU feature types, from ComputeGpuFeatureInfo's status_values assignments (gpu_util.cc).
function featureTypesFrom(util) {
  const start = util.indexOf('GpuFeatureInfo ComputeGpuFeatureInfo(const GPUInfo& gpu_info,');
  const end = util.indexOf('gfx::ExtensionSet all_disabled_extensions;', start);
  const body = util.slice(start, end);
  const names = [
    ...new Set(
      [...body.matchAll(/status_values\[GPU_FEATURE_TYPE_([A-Z0-9_]+)\]\s*=/g)].map((m) => m[1].toLowerCase()),
    ),
  ];
  if (names.length < 10) throw new Error('bundle-data: could not read GPU feature types from gpu_util.cc');
  return names.sort();
}

function bundleList(text, featureTypes) {
  const json = JSON.parse(text);
  const lines = text.split('\n');
  const entryLines = {};
  for (const e of json.entries) {
    checkConditionKeys('entry', e);
    for (const x of e.exceptions ?? []) checkConditionKeys('exception', x);
    for (const f of e.features ?? [])
      if (typeof f === 'object' && Object.keys(f).some((k) => k !== 'exceptions'))
        fail(`feature object ${JSON.stringify(f)}`);
    entryLines[e.id] = lines.findIndex((ln) => new RegExp(`"id":\\s*${e.id},`).test(ln)) + 1;
  }
  return { name: json.name, entries: json.entries, entryLines, featureTypes };
}

function chromiumLists() {
  const ctl = read('controlList');
  const util = read('gpuUtil');
  const perf = read('perfInfo');
  const anchors = checkPort(ctl, util, perf);
  const featureTypes = featureTypesFrom(util);
  const sw = bundleList(read('swList'), featureTypes);
  const bug = bundleList(read('bugList'), featureTypes);
  for (const e of sw.entries)
    for (const f of e.features ?? [])
      if (typeof f === 'string' && f !== 'all' && !featureTypes.includes(f))
        throw new Error(`unknown GPU feature ${f}`);
  const workaroundNames = [
    ...new Set(bug.entries.flatMap((e) => (e.features ?? []).filter((f) => typeof f === 'string'))),
  ].sort();
  return {
    tag: CHROMIUM_TAG,
    featureTypes,
    workaroundNames,
    anchors,
    softwareRenderingList: {
      name: sw.name,
      file: UPSTREAM.swList.path,
      entries: sw.entries,
      entryLines: sw.entryLines,
    },
    gpuDriverBugList: { name: bug.name, file: UPSTREAM.bugList.path, entries: bug.entries, entryLines: bug.entryLines },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Dawn gpu_info.json: drop "_" comment keys (the generator skips them too).
function stripComments(v) {
  if (Array.isArray(v)) return v.map(stripComments);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!k.startsWith('_')) o[k] = stripComments(x);
    return o;
  }
  return v;
}
function dawnGpuInfo() {
  const j = JSON.parse(read('dawnGpuInfo'));
  const vendors = [];
  for (const [name, data] of Object.entries(j.vendors)) {
    if (name.startsWith('_')) continue;
    const d = stripComments(data);
    vendors.push({
      name,
      ...(d.name_override ? { nameOverride: d.name_override } : {}),
      id: d.id,
      deviceSets: (d.devices ?? []).map((s) => ({
        ...(s.mask !== undefined ? { mask: s.mask } : {}),
        ...(s.internal ? { internal: true } : {}),
        architectures: Object.entries(s.architecture ?? {}).map(([arch, ids]) => ({ name: arch, deviceIds: ids })),
      })),
    });
  }
  return { revision: DAWN_REVISION, vendors };
}

// ---------------------------------------------------------------------------------------------------------------
// WebGPU tiers.
function webgpuTiers() {
  const j = JSON.parse(read('webgpuTiers'));
  if (j.dawnRevision !== DAWN_REVISION) throw new Error(`webgpu-tiers.json is for Dawn ${j.dawnRevision}`);
  const groups = j.records
    .filter((r) => r.kind === 'limit-group')
    .map((r) => ({
      group: r.group,
      tiers: r.tiers,
      limits: r.limits.map((l) => ({ name: l.name, class: l.class, scope: l.scope, values: l.values })),
      sourceLines: r.sources.find((s) => s.path === 'src/dawn/native/Limits.cpp')?.lines ?? '',
    }));
  const rule = j.records.find((r) => r.kind === 'tiering-rule')?.rule ?? '';
  return { revision: DAWN_REVISION, groups, rule };
}

// ---------------------------------------------------------------------------------------------------------------
// ANGLE / Firefox identity formats, Intel device tables, D3D feature names.
function angle() {
  const j = JSON.parse(read('angleStrings'));
  if (j.angleRevision !== ANGLE_REVISION) throw new Error(`angle-strings.json is for ANGLE ${j.angleRevision}`);
  const formats = j.records
    .filter((r) => r.kind === 'format')
    .map((r) => ({
      id: r.id,
      family: r.family,
      ...(r.backend ? { backend: r.backend } : {}),
      ...(r.os ? { os: r.os } : {}),
      ...(r.applies ? { applies: r.applies } : {}),
      template: r.template,
      rules: r.rules,
      ...(r.confirmedOnDevHost ? { confirmedOnDevHost: r.confirmedOnDevHost } : {}),
      ...(r.status ? { status: r.status } : {}),
      review: r.review,
    }));
  const du = read('angleDriverUtils');
  const intelDeviceTables = {};
  for (const m of du.matchAll(/const uint16_t (\w+)\[\] = \{([^}]*)\};/g)) {
    const ids = [...m[2].replace(/\/\/[^\n]*/g, '').matchAll(/0x[0-9A-Fa-f]+/g)].map((x) => x[0].toLowerCase());
    intelDeviceTables[m[1]] = ids;
  }
  for (const t of ['IvyBridge', 'Haswell', 'Broadwell', 'Skylake'])
    if (!intelDeviceTables[t]?.length) throw new Error(`driver_utils.cpp: table ${t} not found`);
  const fd = read('angleFeaturesD3D');
  const d3dFeatureNames = [...fd.matchAll(/FeatureInfo (\w+) = \{\s*"(\w+)"/g)].map((m) => m[2]).sort();
  if (d3dFeatureNames.length < 10) throw new Error('FeaturesD3D_autogen.h: feature names not found');
  const r11 = read('angleRenderer11Utils');
  if (!r11.includes('ANGLE_FEATURE_CONDITION(features, skipVSConstantRegisterZero, isNvidia);'))
    throw new Error('renderer11_utils.cpp InitializeFeatures changed; re-port src/angle-features.ts');
  return {
    revision: ANGLE_REVISION,
    vendorNames: j.vendorNames,
    formats,
    intelDeviceTables,
    d3dFeatureNames,
    initializeFeaturesLine: lineOf(r11, 'void InitializeFeatures(const Renderer11DeviceCaps &deviceCaps,'),
  };
}

// ---------------------------------------------------------------------------------------------------------------
function header(what) {
  return `// GENERATED by packages/graphics/scripts/bundle-data.mjs from ${what}. Do not edit; run \`pnpm --filter @devicelab/graphics bundle-data\`.\n`;
}
function tsModule(typeName, constName, data, what) {
  return `${header(what)}import type { ${typeName.replace('[]', '')} } from '../data-types.js';\n\nconst data: unknown = ${JSON.stringify(data, null, 2)};\n\nexport const ${constName} = data as ${typeName};\n`;
}

export function generate() {
  const lists = chromiumLists();
  const sources = Object.entries(SOURCES).map(([key, p]) => ({
    key,
    cachePath: p,
    ...UPSTREAM[key],
    sha256: sha256(read(key)),
  }));
  return {
    'chromium-gpu-lists.ts': tsModule(
      'ChromiumGpuListBundle',
      'CHROMIUM_GPU_LISTS_159',
      lists,
      `Chromium ${CHROMIUM_TAG} gpu/config lists`,
    ),
    'dawn-gpu-info.ts': tsModule(
      'DawnGpuInfoBundle',
      'DAWN_GPU_INFO',
      dawnGpuInfo(),
      `Dawn ${DAWN_REVISION} gpu_info.json`,
    ),
    'angle.ts': tsModule(
      'AngleBundle',
      'ANGLE_DATA',
      angle(),
      `research/hardware/angle-strings.json and ANGLE ${ANGLE_REVISION}`,
    ),
    'webgpu-tiers.ts': tsModule(
      'WebGpuTierBundle',
      'WEBGPU_TIERS',
      webgpuTiers(),
      'research/hardware/webgpu-tiers.json',
    ),
    'sources.ts': tsModule('BundledSource[]', 'BUNDLED_SOURCES', sources, 'the source list in bundle-data.mjs'),
  };
}

// ANGLE Vulkan / GL feature conditions, from the local ANGLE checkout (independent of the .cache sources).
function angleBackendsFile() {
  const name = 'angle-backends.ts';
  if (!angleCheckoutAvailable()) {
    if (existsSync(path.join(OUT, name))) {
      console.warn(`bundle-data: ANGLE checkout ${ANGLE_CHECKOUT} missing; keeping the committed ${name}`);
      return null;
    }
    throw new Error(`bundle-data: ANGLE checkout ${ANGLE_CHECKOUT} missing and no ${name}; set ANGLE_CHECKOUT`);
  }
  return [
    name,
    tsModule('AngleBackendBundle', 'ANGLE_BACKENDS', angleBackends(ANGLE_REVISION), `ANGLE ${ANGLE_REVISION} checkout`),
  ];
}

function writeOrCheck(name, content, check) {
  const p = path.join(OUT, name);
  const old = existsSync(p) ? readFileSync(p, 'utf8') : null;
  if (old === content) return 0;
  if (check) {
    console.error(`bundle-data: ${name} is stale`);
    return 1;
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(p, content);
  console.log(`bundle-data: wrote src/generated/${name}`);
  return 0;
}

function main() {
  const check = process.argv.includes('--check');
  const ab = angleBackendsFile();
  const abStale = ab ? writeOrCheck(ab[0], ab[1], check) : 0;
  const r = mainCache(check);
  return r || abStale;
}

function mainCache(check) {
  const missing = Object.values(SOURCES).filter((p) => !existsSync(path.join(ROOT, p)));
  if (missing.length) {
    const have = OUTPUTS.every((f) => existsSync(path.join(OUT, f)));
    const msg = `bundle-data: sources missing (${missing.join(', ')})`;
    if (have) {
      console.warn(`${msg}; keeping the committed generated data`);
      return 0;
    }
    console.error(`${msg} and no generated data exists; run the gpu-lists and webgpu-tiers collectors first`);
    return 1;
  }
  const files = generate();
  let stale = 0;
  if (!check) mkdirSync(OUT, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const p = path.join(OUT, name);
    const old = existsSync(p) ? readFileSync(p, 'utf8') : null;
    if (old === content) continue;
    if (check) {
      console.error(`bundle-data: ${name} is stale`);
      stale++;
    } else {
      writeFileSync(p, content);
      console.log(`bundle-data: wrote src/generated/${name}`);
    }
  }
  return stale ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
