// Build GPU dataset records (research/schemas/gpu-dataset-record.schema.json) for GPUs of vendors and architectures that
// have no measured card yet: the Intel Iris Xe (Tiger Lake GT2, Gen 12 LP), the Intel Arc Graphics iGPU (Meteor Lake,
// Xe LPG) and the AMD Radeon RX 7600 (Navi 33, RDNA 3).
//   node tools/collectors/gpu-dataset/build-records-xvendor.mjs [--check]   (--check: build and compare, write nothing)
// Outputs, one file per vendor and architecture:
//   research/gpu-dataset/records/intel-gen12lp-inferred.json, intel-xe-lpg-inferred.json, amd-rdna3-inferred.json
// Inputs are local files only (no network): research/hardware/pci-ids.json (pci.ids), research/hardware/webgpu-tiers.json
// (Dawn gpu_info.json vendor/architecture and the Limits.cpp tier tables), research/hardware/angle-strings.json (ANGLE and
// Chromium string formats), research/hardware/gpu-lists.json (Chromium list matches, for the label) and the measured
// RTX 5070 Ti reference record (research/gpu-dataset/records/nvidia-blackwell-reference.json), which is the only
// measured card and therefore the anchor of every cross-vendor rule.
// What is written, per phase0-plan.md section 3:
//  - public: PCI ids and the pci.ids name, Dawn vendor and architecture;
//  - inferred, R-BROWSER-CONST: values the Chromium build fixes for every adapter (masked WebGL strings, WebGL version
//    strings, WGSL language features, preferred canvas format, the adapter-info fields Chromium leaves empty);
//  - inferred, R-RENDERER-TEMPLATE: the unmasked WebGL vendor ("Google Inc. (<ANGLE vendor name>)"), which has no
//    open part;
//  - inferred, R-XVENDOR-D3D11-FL (low confidence): WebGL caps that ANGLE's D3D11 GenerateCaps derives from the feature
//    level alone, with the NVIDIA-only skipVSConstantRegisterZero adjustment undone;
//  - inferred, R-WEBGPU-TIER-INVARIANT (low confidence): WebGPU limits whose value is the same in every non-compat
//    Dawn tier.
// Everything else is left out rather than guessed (see LEFT_OUT); nothing is labelled measured.
// Output is stable JSON (sorted keys); the generated date is fixed so re-runs are byte-identical.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, stableStringify, writeRecords } from '../lib/fetch-cached.mjs';

const CHECK_ONLY = process.argv.includes('--check');
const GEN = '2026-12-26';
const load = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
const ANCHOR_FILE = 'research/gpu-dataset/records/nvidia-blackwell-reference.json';
const anchorDoc = load(ANCHOR_FILE);
const anchor = anchorDoc.records.find((r) => r.recordClass === 'measured-reference');
if (!anchor) throw new Error(`${ANCHOR_FILE}: no measured-reference record`);
const pciIds = load('research/hardware/pci-ids.json');
const tiers = load('research/hardware/webgpu-tiers.json');
const angle = load('research/hardware/angle-strings.json');
const gpuLists = load('research/hardware/gpu-lists.json');

// Cards: the M1 GPU set entries of research/hardware/gpu.json that no measured card covers. name is the pci.ids marketing
// name in brackets with the vendor prefixed; it is checked against pci-ids.json below.
const CARDS = [
  {
    gpu: 'intel-iris-xe-tgl-gt2',
    name: 'Intel Iris Xe Graphics',
    bracket: 'Iris Xe Graphics',
    formFactor: 'integrated',
    family: 'intel-gen-12lp',
    file: 'intel-gen12lp-inferred.json',
    note: 'Tiger Lake GT2 iGPU (Core i7-1165G7 and other 11th Gen Core U/H parts share this device id)',
  },
  {
    gpu: 'intel-arc-graphics-mtl',
    name: 'Intel Arc Graphics',
    bracket: 'Intel Arc Graphics',
    formFactor: 'integrated',
    family: 'intel-xe-lpg',
    file: 'intel-xe-lpg-inferred.json',
    note: 'Meteor Lake-P iGPU (Core Ultra 7 155H and other Core Ultra H parts share this device id)',
  },
  {
    gpu: 'amd-radeon-rx-7600',
    name: 'AMD Radeon RX 7600',
    bracket: 'Radeon RX 7600',
    die: 'Navi 33',
    formFactor: 'desktop',
    family: 'amd-rdna-3',
    file: 'amd-rdna3-inferred.json',
    note: 'pci.ids lists one device id for the RX 7600, RX 7600 XT, RX 7600M XT, RX 7600S, RX 7700S and PRO W7600; the PCI revision that tells them apart is not in pci.ids',
  },
];

// ---------------- sources ----------------
const ANGLE_REV = 'a7c669049dfa4981aa817c3132148d7e765645e2';
const CHROMIUM_REV = '159.0.8154.112';
const DAWN_REV = '0538bada48babf48af3401c0a34706536fd46a3d';
const SRC = {
  generateCaps: {
    kind: 'source',
    repo: 'angle/angle',
    path: 'src/libANGLE/renderer/d3d/d3d11/renderer11_utils.cpp',
    revision: ANGLE_REV,
    lines: '1111-1285',
    checked: '2026-12-20',
  },
  angleFeatures: {
    kind: 'source',
    repo: 'angle/angle',
    path: 'src/libANGLE/renderer/d3d/d3d11/renderer11_utils.cpp',
    revision: ANGLE_REV,
    lines: '2118-2235',
    checked: '2026-12-20',
  },
  identityStudyWarp: {
    kind: 'article',
    url: 'research/gpu-identity-options.md#6 (WARP vs NVIDIA on D3D11: 4 of 47 parameters differ, same extensions and precision)',
    retrieved: '2026-12-20',
  },
  unmaskedVendor: {
    kind: 'source',
    repo: 'angle/angle',
    path: 'src/libANGLE/Display.cpp',
    revision: ANGLE_REV,
    lines: '2760-2765',
    checked: '2026-12-20',
  },
  masked: {
    kind: 'source',
    repo: 'chromium/src',
    path: 'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc',
    revision: CHROMIUM_REV,
    lines: '4262',
    checked: '2026-12-20',
  },
  gpuAdapter: {
    kind: 'source',
    repo: 'chromium/src',
    path: 'third_party/blink/renderer/modules/webgpu/gpu_adapter.cc',
    revision: CHROMIUM_REV,
    lines: '98-150',
    checked: '2026-12-20',
  },
  limitsTiers: {
    kind: 'source',
    repo: 'dawn',
    path: 'src/dawn/native/Limits.cpp',
    revision: DAWN_REV,
    checked: '2026-12-20',
  },
  gpuInfo: (lines) => ({
    kind: 'source',
    repo: 'dawn',
    path: 'src/dawn/gpu_info.json',
    revision: DAWN_REV,
    lines,
    checked: '2026-12-20',
  }),
  anchor: {
    kind: 'dataset',
    name: `devicelab GPU dataset record ${anchor.id}`,
    url: ANCHOR_FILE,
    version: anchorDoc.generated,
    retrieved: anchorDoc.generated,
  },
};
const GPU_INFO_LINES = { '0x8086': '193-212', '0x1002': '91-108' };

// ---------------- rules ----------------
// Default confidences. R-BROWSER-CONST and R-RENDERER-TEMPLATE are the phase0-plan.md section 3.2 defaults; the two
// cross-vendor rules are new and start in the low band (below 0.5): no card of the target vendor and architecture has
// been measured, so nothing has validated the transfer.
const RULE = {
  'R-BROWSER-CONST': [
    0.9,
    'value fixed by the Chromium build for every hardware adapter, independent of vendor and card',
  ],
  'R-RENDERER-TEMPLATE': [
    0.75,
    'ANGLE/Chromium string format with no open part: "Google Inc. (<ANGLE vendor name for the PCI vendor>)" (research/hardware/angle-strings.json chromium-unmasked-vendor)',
  ],
  'R-XVENDOR-D3D11-FL': [
    0.4,
    'cross-vendor transfer from the only measured card (NVIDIA Blackwell): ANGLE d3d11::GenerateCaps derives this value from the D3D feature level alone (renderer11_utils.cpp 1111-1285; identical for feature levels 11_1 to 12_1), and no Intel or AMD ANGLE D3D11 feature in renderer11_utils.cpp 2118-2235 changes it; feature level 11_1 or higher is assumed (not recorded for this GPU); no capture of this vendor and architecture validates the transfer',
  ],
  'R-WEBGPU-TIER-INVARIANT': [
    0.45,
    'Chromium reports tiered limits only, and this limit has the same value in every non-compat Dawn tier (research/hardware/webgpu-tiers.json), so any core (non-compat) adapter reports it; assumes the adapter meets tier0 of the group; no capture of this vendor and architecture validates it',
  ],
};
const band = (s) => (s >= 0.8 ? 'high' : s >= 0.5 ? 'medium' : 'low');
const conf = (score, basis) => ({ score, band: band(score), basis });
const VALID = {
  webgl: { browsers: ['chrome-159', 'edge-159'], os: ['windows-11'], backend: ['d3d11'] },
  webgpu: { browsers: ['chrome-159', 'edge-159'], os: ['windows-11'], backend: ['d3d12'] },
};
const BROWSER_NOTE =
  'Chrome 159 is assumed to equal the Edge 159 anchor (shared Chromium code); only Edge was captured on the anchor host';

function inferred(fields, key, value, rule, layer, basis, { sources, validFor, notes } = {}) {
  const [score, why] = RULE[rule];
  fields[key] = {
    value,
    provenance: 'inferred',
    confidence: conf(score, `${rule} default: ${why}`),
    layer,
    sources: sources ?? [SRC.anchor],
    method: rule,
    basis,
    validFor: validFor ?? VALID.webgl,
    status: 'unverified',
    ...(notes ? { notes } : {}),
  };
}
function publicField(fields, key, value, sources, layer, notes) {
  fields[key] = {
    value,
    provenance: 'public',
    confidence: conf(0.9, 'source code or curated dataset (phase0-plan.md section 3.3)'),
    layer,
    sources,
    ...(notes ? { notes } : {}),
  };
}
const af = anchor.fields;
const anchorValue = (k) => {
  const f = af[k];
  if (f?.provenance !== 'measured') throw new Error(`anchor ${anchor.id} has no measured ${k}`);
  return f.value;
};
const aBasis = (k) => `${anchor.id}#${k}`;

// WebGL values ANGLE takes from per-format driver answers (CheckMultisampleQualityLevels, CheckFormatSupport), not from
// the feature level: left out.
const PER_FORMAT = new Set(['SAMPLES', 'SAMPLE_BUFFERS', 'MAX_SAMPLES']);
// skipVSConstantRegisterZero is enabled for NVIDIA only (renderer11_utils.cpp 2171) and lowers maxVertexUniformVectors
// by one (1191-1194); the components follow (x4), and the combined count adds them (blocks x block size / 4 + components).
// Measured on the anchor with the feature on; WARP (feature off) reports the feature-level values (gpu-identity-options.md
// section 5.1 e: 4095 -> 4096 when the feature is disabled on NVIDIA, 4096 -> 4095 when enabled on WARP).
const SKIP_VS = {
  MAX_VERTEX_UNIFORM_VECTORS: 1,
  MAX_VERTEX_UNIFORM_COMPONENTS: 4,
  MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS: 4,
};

// Left out of every record, with the reason (also summarised in the record label).
const LEFT_OUT = [
  "identity.webgl.unmaskedRenderer and decisions.nonWebglRendererString: the driver's DXGI adapter description is not in any repository source (needs a capture)",
  'identity.driverVersion: no driver version source',
  "decisions.*: Chromium's lists need the driver version (conditional entries stay open); they are evaluated from the PCI ids at run time",
  'WebGL MAX_SAMPLES, SAMPLES, SAMPLE_BUFFERS, renderbuffer sample counts and the texture format table: per-format driver answers',
  'WebGPU features, subgroup sizes, limits whose value differs between tiers, compatibility adapter, power-preference behaviour and format capabilities: no tier or source data decides them',
  'media.*: no Windows decode/encode table for this GPU in the repository',
  'numerics, raster, render and perf: no rule transfers layer B, D or pixels across vendors',
];

function buildRecord(card) {
  const f = {};
  // ---- public ----
  const pci = pciIds.records.find((r) => r.kind === 'device' && r.subject === card.gpu);
  if (!pci) throw new Error(`pci-ids.json has no subject ${card.gpu}`);
  if (!pci.name.includes(`[${card.bracket}`))
    throw new Error(`${card.gpu}: pci.ids name "${pci.name}" lacks [${card.bracket}`);
  const pciSrc = pci.sources;
  publicField(
    f,
    'identity.pci',
    { vendor: pci.vendor, device: pci.device },
    pciSrc,
    'A',
    `pci.ids: ${pci.vendorName}, ${pci.device} "${pci.name}". ${card.note}`,
  );
  publicField(f, 'spec.pciName', pci.name, pciSrc, 'meta', 'pci.ids device name (marketing name in brackets)');
  const dawnInfo = tiers.records.find((r) => r.kind === 'adapter-info' && r.gpu === card.gpu);
  if (!dawnInfo || dawnInfo.vendor !== pci.vendor || dawnInfo.device !== pci.device)
    throw new Error(`webgpu-tiers.json adapter-info for ${card.gpu} missing or inconsistent`);
  const dawnSrc = [SRC.gpuInfo(GPU_INFO_LINES[pci.vendor])];
  const masked = `0x${(parseInt(pci.device, 16) & 0xff00).toString(16).padStart(4, '0')}`;
  publicField(
    f,
    'webgpu.adapterInfo.vendor',
    dawnInfo.adapterInfo.vendor,
    dawnSrc,
    'A',
    `Dawn maps PCI vendor ${pci.vendor} to "${dawnInfo.dawnVendor}", reported as "${dawnInfo.adapterInfo.vendor}" (js_enum_case of the name)`,
  );
  publicField(
    f,
    'webgpu.adapterInfo.architecture',
    dawnInfo.adapterInfo.architecture,
    dawnSrc,
    'A',
    `Dawn maps device ${pci.device} (${pci.vendor === '0x8086' ? `& 0xFF00 = ${masked}` : `& 0xFFF0 = 0x${(parseInt(pci.device, 16) & 0xfff0).toString(16)}`}) to "${dawnInfo.dawnArchitecture}", reported as "${dawnInfo.adapterInfo.architecture}"`,
  );

  // ---- R-BROWSER-CONST ----
  const vendorShort = angle.vendorNames[{ '0x8086': 'INTEL', '0x1002': 'AMD' }[pci.vendor]];
  inferred(
    f,
    'identity.webgl.maskedVendorRenderer',
    anchorValue('identity.webgl.maskedVendorRenderer'),
    'R-BROWSER-CONST',
    'A',
    [aBasis('identity.webgl.maskedVendorRenderer')],
    {
      sources: [SRC.masked, SRC.anchor],
      notes: `VENDOR and RENDERER without WEBGL_debug_renderer_info are the constants "WebKit" and "WebKit WebGL" in Chromium. ${BROWSER_NOTE}`,
    },
  );
  for (const t of ['webgl1', 'webgl2'])
    inferred(f, `${t}.version`, anchorValue(`${t}.version`), 'R-BROWSER-CONST', 'A', [aBasis(`${t}.version`)], {
      notes: `VERSION and SHADING_LANGUAGE_VERSION are Chromium constants. ${BROWSER_NOTE}`,
    });
  inferred(
    f,
    'webgpu.wgslLanguageFeatures',
    anchorValue('webgpu.wgslLanguageFeatures'),
    'R-BROWSER-CONST',
    'A',
    [aBasis('webgpu.wgslLanguageFeatures')],
    {
      validFor: VALID.webgpu,
      notes: `navigator.gpu.wgslLanguageFeatures is instance-level (read before any adapter is requested). ${BROWSER_NOTE}`,
    },
  );
  inferred(
    f,
    'webgpu.preferredCanvasFormat',
    anchorValue('webgpu.preferredCanvasFormat'),
    'R-BROWSER-CONST',
    'A',
    [aBasis('webgpu.preferredCanvasFormat')],
    { validFor: VALID.webgpu, notes: `getPreferredCanvasFormat() is a platform constant on Windows. ${BROWSER_NOTE}` },
  );
  for (const k of ['device', 'description', 'isFallbackAdapter'])
    inferred(
      f,
      `webgpu.adapterInfo.${k}`,
      anchorValue(`webgpu.adapterInfo.${k}`),
      'R-BROWSER-CONST',
      'A',
      [aBasis(`webgpu.adapterInfo.${k}`)],
      {
        sources: [SRC.gpuAdapter, SRC.anchor],
        validFor: VALID.webgpu,
        notes:
          k === 'isFallbackAdapter'
            ? 'Chromium sets isFallbackAdapter only for a CPU adapter (gpu_adapter.cc CreateAdapterInfoForAdapter); a hardware GPU reports false'
            : `Chromium fills device and description only when WebGPU developer features are enabled (gpu_adapter.cc CreateAdapterInfoForAdapter); a default launch reports "". ${BROWSER_NOTE}`,
      },
    );

  // ---- R-RENDERER-TEMPLATE ----
  inferred(
    f,
    'identity.webgl.unmaskedVendor',
    `Google Inc. (${vendorShort})`,
    'R-RENDERER-TEMPLATE',
    'A',
    [aBasis('identity.webgl.unmaskedVendor'), `${card.gpu}#identity.pci`],
    {
      sources: [SRC.unmaskedVendor, pciSrc[0]],
      notes: `research/hardware/angle-strings.json chromium-unmasked-vendor format "Google Inc. ({backendVendor})" with ANGLE's vendor name "${vendorShort}" for PCI vendor ${pci.vendor} (vendorNames). The unmasked renderer is left out: its {dxgiAdapterDescription} comes from the driver and is in no repository source`,
    },
  );

  // ---- R-XVENDOR-D3D11-FL ----
  const xsrc = [SRC.generateCaps, SRC.angleFeatures, SRC.identityStudyWarp, SRC.anchor];
  for (const t of ['webgl1', 'webgl2']) {
    for (const k of Object.keys(af)
      .filter((x) => x.startsWith(`${t}.params.`))
      .sort()) {
      const p = k.slice(`${t}.params.`.length);
      if (PER_FORMAT.has(p)) continue;
      let v = anchorValue(k);
      let notes = `feature-level constant copied from the anchor (${BROWSER_NOTE})`;
      if (SKIP_VS[p]) {
        const a = v;
        v = a + SKIP_VS[p];
        notes = `anchor ${a} + ${SKIP_VS[p]}: the anchor runs with skipVSConstantRegisterZero (enabled for NVIDIA only, renderer11_utils.cpp 2171), which removes one vertex uniform vector (1191-1194); without it the feature-level value applies, as measured on WARP (research/gpu-identity-options.md section 5.1 e)`;
      }
      inferred(f, k, v, 'R-XVENDOR-D3D11-FL', 'A', [aBasis(k)], { sources: xsrc, notes });
    }
    for (const k of ['extensions', 'precision', 'contextAttributes']) {
      const notes = {
        extensions: `copied from the anchor: on D3D11 the extension set follows the feature level and format support; WARP and NVIDIA expose the same set (research/gpu-identity-options.md section 6). Chromium's definite list entries for this GPU on Windows D3D11 disable no WebGL extension the anchor exposes (research/hardware/gpu-lists.json; entry 206 is shared, 256 enables the timer-query extensions on both); entries conditional on old drivers that block WebGL as a whole are not modelled`,
        precision:
          "GenerateCaps sets IEEE float and 32-bit two's-complement int precision for every shader stage and precision on D3D11 (renderer11_utils.cpp 1170-1183)",
        contextAttributes: `default context attributes the browser grants; antialias needs 4x MSAA, which every feature level 11_x device supports. ${BROWSER_NOTE}`,
      }[k];
      inferred(f, `${t}.${k}`, anchorValue(`${t}.${k}`), 'R-XVENDOR-D3D11-FL', 'A', [aBasis(`${t}.${k}`)], {
        sources: xsrc,
        notes,
      });
    }
  }

  // ---- R-WEBGPU-TIER-INVARIANT ----
  const tierSrc = [SRC.limitsTiers, SRC.anchor];
  for (const g of tiers.records.filter((r) => r.kind === 'limit-group')) {
    for (const l of g.limits) {
      const vals = Object.entries(l.values)
        .filter(([t]) => t !== 'compat')
        .map(([, v]) => v);
      if (!vals.length || vals.some((v) => typeof v !== 'number' || v !== vals[0])) continue;
      const k = `webgpu.limits.${l.name}`;
      if (af[k] && af[k].value !== vals[0])
        throw new Error(`${k}: tier-invariant value ${vals[0]} differs from the anchor's ${af[k].value}`);
      inferred(
        f,
        k,
        vals[0],
        'R-WEBGPU-TIER-INVARIANT',
        'A',
        [`research/hardware/webgpu-tiers.json#${g.group}.${l.name}`, ...(af[k] ? [aBasis(k)] : [])],
        {
          sources: tierSrc,
          validFor: VALID.webgpu,
          notes: `${g.group}: ${Object.entries(l.values)
            .map(([t, v]) => `${t}=${v}`)
            .join(
              ', ',
            )}; every non-compat tier gives ${vals[0]}${af[k] ? ' (the anchor measured the same value)' : ''}`,
        },
      );
    }
  }

  // ---- record ----
  const sorted = Object.fromEntries(
    Object.keys(f)
      .sort()
      .map((k) => [k, f[k]]),
  );
  const summary = { measured: 0, public: 0, inferred: 0, byLayer: {} };
  for (const v of Object.values(sorted)) {
    summary[v.provenance]++;
    summary.byLayer[v.layer] ??= { measured: 0, public: 0, inferred: 0 };
    summary.byLayer[v.layer][v.provenance]++;
  }
  const lists = gpuLists.records.find(
    (r) => r.subject?.gpu === card.gpu && r.subject.os === 'windows-11-26100' && r.subject.backend === 'd3d11',
  );
  const listNote = lists
    ? ` Chromium ${CHROMIUM_REV} lists on Windows 11 26100 / D3D11 (research/hardware/gpu-lists.json): ${lists.summary.definite} definite and ${lists.summary.conditional} conditional entries; the conditional ones need the driver version.`
    : '';
  return {
    kind: 'gpu-dataset-record',
    id: `gpurec-${card.gpu}-inferred-win11`,
    subject: {
      name: card.name,
      pciVendor: pci.vendor,
      pciDevice: pci.device,
      ...(card.die ? { die: card.die } : {}),
      family: { id: card.family, vendor: dawnInfo.adapterInfo.vendor, architecture: dawnInfo.adapterInfo.architecture },
      formFactor: card.formFactor,
    },
    recordClass: 'inferred',
    anchor: anchor.id,
    label: {
      reference: false,
      text: [
        `INFERRED and PUBLIC only, not measured: no capture of any ${dawnInfo.dawnVendor} ${dawnInfo.dawnArchitecture} GPU exists.`,
        `Public: PCI ids and name (pci.ids), WebGPU vendor and architecture (Dawn gpu_info.json).`,
        `Inferred: Chromium-build constants (R-BROWSER-CONST), the unmasked WebGL vendor (R-RENDERER-TEMPLATE), and, at low confidence, D3D11 feature-level WebGL caps (R-XVENDOR-D3D11-FL) and tier-invariant WebGPU limits (R-WEBGPU-TIER-INVARIANT), taken across vendors from the measured NVIDIA RTX 5070 Ti reference record ${anchor.id}, the only measured card (the anchor is not of this vendor or architecture).`,
        `Left out: ${LEFT_OUT.join('; ')}.${listNote}`,
      ].join(' '),
    },
    context: {
      browsers: VALID.webgl.browsers,
      os: ['windows-11'],
      backends: { webgl: 'd3d11 (ANGLE)', webgpu: 'd3d12 (Dawn)' },
    },
    fields: sorted,
    summary,
    licence:
      'devicelab dataset licence (owner decision: CC0-1.0 or CDLA-Permissive-2.0); facts from pci.ids (GPL-2.0-or-later OR BSD-3-Clause) and Chromium, ANGLE and Dawn source (BSD-3-Clause)',
    attribution: [
      'PCI ID Repository (GPL-2.0-or-later OR BSD-3-Clause)',
      'Dawn gpu_info.json and Limits.cpp (BSD-3-Clause)',
      'ANGLE renderer11_utils.cpp and Display.cpp (BSD-3-Clause)',
      'Chromium gpu_adapter.cc and webgl_rendering_context_base.cc (BSD-3-Clause)',
    ],
    sources: [
      ...pciSrc,
      ...dawnSrc,
      SRC.generateCaps,
      SRC.angleFeatures,
      SRC.unmaskedVendor,
      SRC.masked,
      SRC.gpuAdapter,
      SRC.limitsTiers,
      SRC.anchor,
    ],
    review: 'draft',
  };
}

const header = {
  $schema: '../../schemas/gpu-dataset-record.schema.json',
  collector: 'gpu-dataset/build-records-xvendor',
  revision: `xvendor-1+anchor-${anchorDoc.revision}`,
  generated: GEN,
  inferenceRules: 'research/gpu-dataset/phase0-plan.md#3-inference-rules',
};
let stale = 0;
for (const card of CARDS) {
  const rec = buildRecord(card);
  const rel = `gpu-dataset/records/${card.file}`;
  const out = path.join(ROOT, 'research', rel);
  const text = stableStringify({ ...header, records: [rec] });
  const same = existsSync(out) && readFileSync(out, 'utf8') === text;
  if (CHECK_ONLY) {
    if (!same) stale++;
    console.log(`${same ? 'same ' : 'STALE'} research/${rel}`);
  } else if (!same) console.log('wrote', await writeRecords(rel, header, [rec]));
  else console.log('same ', `research/${rel}`);
  console.log(
    `  ${rec.id} ${rec.recordClass} ${JSON.stringify({ public: rec.summary.public, inferred: rec.summary.inferred, measured: rec.summary.measured })}`,
  );
}
process.exit(stale ? 1 : 0);
