// gpulist-eval: evaluates Chromium's software_rendering_list.json and gpu_driver_bug_list.json (pinned tag) for one
// GPU exactly as GpuControlList::MakeDecision does, using the shared port in tools/collectors/gpu-lists/control-list.mjs.
// Output: applied entry ids, the driver-bug workaround names as chrome://gpu and CDP SystemInfo.getInfo list them,
// the blocklisted (disabled) GPU features, and "conditional" entries whose open conditions the inputs cannot settle.
// Also exports transferDecisions(), the R-GPULIST-EVAL step that carries an anchor card's measured decisions to a
// target card (see phase0-plan.md section 3).
//
// Usage (run from tools/collectors/gpu-dataset/ or anywhere):
//   node gpulist-eval.mjs --vendor 0x10de --device 0x2c05 --driver-vendor NVIDIA --driver-version 32.0.16.2147 \
//        --os win --os-version 10.0.26300 --backend d3d11 --gpu-count 1 [--d3d11-feature-level 12.1] \
//        [--device-name "NVIDIA GeForce RTX 5070 Ti"] [--revision 0xa1] [--gl-renderer "..."] [--secondary 0x1414:0x008c:Microsoft]
//   node gpulist-eval.mjs --report      validation against the pilot record + Blackwell cards + gpu-lists M1 subjects
// Add --json for machine-readable output.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLists, makeDecision, buildGpuInfo, ROOT, LIST_FILES } from '../gpu-lists/control-list.mjs';

const FEATURE_STATUS_WHEN_BLOCKLISTED = {
  // From the Get*FeatureStatus functions in gpu/config/gpu_util.cc (pinned tag), hardware GL path.
  gpu_tile_rasterization: 'blocklisted (unless --enable-gpu-rasterization or --disable-gpu-rasterization)',
  accelerated_webgl: 'blocklisted', accelerated_webgl2: 'blocklisted', accelerated_webgpu: 'software',
  webgpu_on_vk_via_gl_interop: 'disabled', accelerated_2d_canvas: 'software', accelerated_video_decode: 'blocklisted',
  accelerated_video_encode: 'blocklisted', accelerated_gl: 'blocklisted', vulkan: 'blocklisted (native Vulkan only)',
  skia_graphite: 'blocklisted', webnn: 'software (when WebNN is enabled)', direct_rendering_display_compositor: 'disabled',
};
// AdjustGpuFeatureStatusToWorkarounds (gpu_util.cc).
const WORKAROUND_STATUS_EFFECTS = { disable_d3d11: { accelerated_webgl2: 'blocklisted' }, disable_webnn_for_gpu: { webnn: 'software (when no NPU is present)' } };

// D3D11 feature level a capture recorded (kit 0.2.1): metadata.host.gpu (native DXGI, or the CDP device list of an
// unprofiled session or preflight), else CDP SystemInfo auxAttributes.dx11FeatureLevel ("D3D 12.1"). undefined when the
// capture does not record it (kit < 0.2.1: the allow-list asked for "d3d11FeatureLevel", which Chromium never sends).
export function recordedFeatureLevel(c) {
  const h = c?.metadata?.host?.gpu;
  if (h?.d3d11FeatureLevel) return { level: h.d3d11FeatureLevel, source: `metadata.host.gpu (${h.d3d11FeatureLevelSource ?? h.source})` };
  const m = /^D3D (\d+\.\d+)$/.exec(c?.systemInfo?.auxAttributes?.dx11FeatureLevel ?? '');
  return m ? { level: m[1], source: 'CDP SystemInfo auxAttributes.dx11FeatureLevel' } : undefined;
}

let cachedLists;
const lists = () => (cachedLists ??= loadLists());
const sortU = (xs) => [...new Set(xs)].sort();
// content/browser/gpu GetDriverBugWorkarounds(): workaround names, then disabled_extension_<ext> and
// disabled_webgl_extension_<ext>. Sorted here; the pilot capture lists them in this sorted order.
const workaroundNames = (workarounds, ext, webglExt) => sortU([...workarounds, ...ext.map((e) => `disabled_extension_${e}`), ...webglExt.map((e) => `disabled_webgl_extension_${e}`)]);

export function evaluateGpuLists(input, opts = {}) {
  const L = opts.lists ?? lists();
  const { info, assumptions } = buildGpuInfo(input);
  const cl = input.commandLine ?? {};
  const decisionOpts = { featureTypes: L.featureTypes, testGroup: input.testGroup ?? 0, ignoredEntries: input.ignoredEntries ?? [] };
  const sw = cl.ignoreGpuBlocklist ? null : makeDecision(L.lists.sw, info, decisionOpts);
  const bug = cl.disableGpuDriverBugWorkarounds ? null : makeDecision(L.lists.bug, info, decisionOpts);
  const empty = { applied: [], conditional: [], heldBack: [], features: [], disabledExtensions: [], disabledWebglExtensions: [], conditionalFeatures: [], conditionalDisabledExtensions: [], conditionalDisabledWebglExtensions: [] };
  const s = sw ?? { ...empty, list: L.lists.sw.name }, b = bug ?? { ...empty, list: L.lists.bug.name };
  // Sources other than the lists (ComputeGpuFeatureInfo): command-line workaround switches, --disable-gl-extensions,
  // and the Android-desktop timer-query insert.
  const extra = [...(cl.workarounds ?? [])];
  if (info.os.type === 'android' && input.androidDesktop) extra.push('enable_webgl_timer_query_extensions');
  const workarounds = sortU([...b.features, ...extra]);
  const disabledExtensions = sortU([...b.disabledExtensions, ...(cl.disabledGlExtensions ?? [])]);
  const names = workaroundNames(workarounds, disabledExtensions, b.disabledWebglExtensions);
  const conditionalNames = workaroundNames(b.conditionalFeatures, b.conditionalDisabledExtensions, b.conditionalDisabledWebglExtensions).filter((n) => !names.includes(n));
  const statusEffects = {};
  for (const f of s.features) statusEffects[f] = FEATURE_STATUS_WHEN_BLOCKLISTED[f] ?? 'blocklisted';
  for (const w of workarounds) for (const [f, st] of Object.entries(WORKAROUND_STATUS_EFFECTS[w] ?? {})) statusEffects[f] = `${st} (workaround ${w})`;
  const vendorPaths = [];
  const active = info.gpu.active || !info.secondaryGpus.length ? info.gpu : info.secondaryGpus.find((g) => g.active) ?? info.gpu;
  if (info.os.type === 'win') vendorPaths.push(active.vendorId === 0x8086 ? 'skia_graphite: Windows Intel path (features::IsSkiaGraphiteWinIntelEnabled)' : 'skia_graphite: generic path (features::IsSkiaGraphiteEnabled)');
  return {
    chromium: L.tag,
    input: { ...input },
    assumptions,
    softwareRenderingList: { applied: s.applied.map((e) => e.id), conditional: s.conditional, heldBack: s.heldBack, disabledFeatures: s.features, conditionalDisabledFeatures: s.conditionalFeatures, entries: s.applied },
    gpuDriverBugList: { applied: b.applied.map((e) => e.id), conditional: b.conditional, heldBack: b.heldBack, workarounds: b.features, disabledExtensions: b.disabledExtensions, disabledWebglExtensions: b.disabledWebglExtensions, conditionalWorkarounds: b.conditionalFeatures, entries: b.applied },
    driverBugWorkarounds: names,
    conditionalDriverBugWorkarounds: conditionalNames,
    disabledFeatures: s.features,
    conditionalDisabledFeatures: s.conditionalFeatures,
    featureStatusEffects: statusEffects,
    vendorDependentPaths: vendorPaths,
    nonListSources: { commandLineWorkarounds: cl.workarounds ?? [], commandLineDisabledGlExtensions: cl.disabledGlExtensions ?? [], androidDesktopTimerQuery: info.os.type === 'android' && !!input.androidDesktop, blocklistIgnored: !!cl.ignoreGpuBlocklist, driverBugListDisabled: !!cl.disableGpuDriverBugWorkarounds },
    settled: !s.conditional.length && !b.conditional.length,
    sources: [LIST_FILES.sw, LIST_FILES.bug, LIST_FILES.ctl, LIST_FILES.util].map((p) => ({ kind: 'source', repo: 'chromium/src', path: p, revision: L.tag, checked: '2026-12-20' })),
  };
}

const diff = (a, b) => a.filter((x) => !b.includes(x));

// R-GPULIST-EVAL transfer. anchor: { input, workarounds (measured list), featureStatus (measured map) }; target: input.
// The target's predicted workaround list = the target's list evaluation plus the anchor's residual (measured names
// the anchor's own list evaluation does not explain: command-line or feature-driven sources, which do not depend on
// the GPU). Feature status is copied only when blocklist effects and vendor-dependent code paths are identical.
export function transferDecisions({ anchor, target }, opts = {}) {
  const a = evaluateGpuLists(anchor.input, opts), t = evaluateGpuLists(target, opts);
  const predictedAnchor = a.driverBugWorkarounds;
  const residual = diff(anchor.workarounds, predictedAnchor);
  const unexplained = diff(predictedAnchor, anchor.workarounds);
  const reproduced = !residual.length && !unexplained.length && a.settled;
  const workarounds = sortU([...t.driverBugWorkarounds, ...residual]);
  const sameStatus = JSON.stringify(a.featureStatusEffects) === JSON.stringify(t.featureStatusEffects) && JSON.stringify(a.vendorDependentPaths) === JSON.stringify(t.vendorDependentPaths);
  const settled = t.settled && a.settled;
  const status = !reproduced ? 'anchor-not-reproduced' : settled ? 'settled' : 'conditional';
  const score = status === 'settled' ? 0.9 : status === 'conditional' ? 0.6 : 0.45;
  return {
    status,
    workarounds,
    workaroundsEqualAnchor: JSON.stringify(workarounds) === JSON.stringify(anchor.workarounds),
    added: diff(workarounds, anchor.workarounds),
    removed: diff(anchor.workarounds, workarounds),
    conditionalWorkarounds: t.conditionalDriverBugWorkarounds,
    featureStatus: sameStatus && t.settled && !t.conditionalDisabledFeatures.length ? { value: anchor.featureStatus, copied: true } : { value: null, copied: false, effects: t.featureStatusEffects, conditionalDisabledFeatures: t.conditionalDisabledFeatures, vendorDependentPaths: t.vendorDependentPaths },
    anchorCheck: { reproduced, residual, unexplained, anchorConditional: [...a.softwareRenderingList.conditional, ...a.gpuDriverBugList.conditional].map((e) => e.id) },
    target: { applied: { softwareRenderingList: t.softwareRenderingList.applied, gpuDriverBugList: t.gpuDriverBugList.applied }, conditional: { softwareRenderingList: t.softwareRenderingList.conditional.map((e) => e.id), gpuDriverBugList: t.gpuDriverBugList.conditional.map((e) => e.id) } },
    confidence: { score, band: score >= 0.8 ? 'high' : score >= 0.5 ? 'medium' : 'low', basis: `R-GPULIST-EVAL (${status}): Chromium ${t.chromium} lists evaluated for the target with the GpuControlList port; anchor ${reproduced ? 'reproduced exactly' : 'NOT reproduced'}` },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Report: validation against the pilot record, the Blackwell cards and the gpu-lists M1 subjects.
const here = path.dirname(fileURLToPath(import.meta.url));
const RTX = { vendorId: '0x10de', driverVendor: 'NVIDIA', driverVersion: '32.0.16.2147', os: 'win', osVersion: '10.0.26300', backend: 'd3d11', gpuCount: 1 };
// Blackwell D3D11 devices report D3D_FEATURE_LEVEL_12_1 (the D3D11 maximum). The measured featureStatus of the pilot
// (rasterization enabled, skia_graphite enabled_on) is consistent only with a level >= 12.0 (entries 122 and 188).
// Used when the anchor capture does not record the feature level (kit < 0.2.1); report() prefers a recorded level.
const FL_ASSUMED = '12.1';

export function report() {
  const pilot = JSON.parse(readFileSync(path.join(ROOT, 'research', 'gpu-dataset', 'records', 'nvidia-blackwell-pilot.json'), 'utf8'));
  const anchorRec = pilot.records.find((r) => r.recordClass === 'measured-pilot');
  const measured = anchorRec.fields['decisions.driverBugWorkarounds'].value;
  const nameOf = (r) => r.subject.name;
  // anchor feature level and driver: from the capture the measured workaround list came from, when it records them
  const capId = anchorRec.fields['decisions.driverBugWorkarounds'].capture?.captureIds?.[0];
  const capFile = capId && path.join(ROOT, 'research', 'gpu-dataset', 'pilot', 'captures', `${capId}.json`);
  let cap = null; try { cap = capFile ? JSON.parse(readFileSync(capFile, 'utf8')) : null; } catch { cap = null; }
  const rfl = recordedFeatureLevel(cap);
  const FL = rfl?.level ?? FL_ASSUMED;
  const out = { chromium: lists().tag, featureLevel: { level: FL, source: rfl ? `${rfl.source}, capture ${capId}` : `assumed ${FL_ASSUMED} (architecture assumption; capture ${capId ?? '?'} does not record the feature level)` }, validation: [], cards: [], subjects: [] };
  const pilotBase = { ...RTX, deviceId: anchorRec.subject.pciDevice, revision: '0xa1', deviceName: nameOf(anchorRec) };
  const variants = [
    ['inputs as specified (no D3D11 feature level)', { ...pilotBase, deviceName: undefined, revision: undefined }],
    [`+ D3D11 feature level ${FL}`, { ...pilotBase, d3d11FeatureLevel: FL }],
    ['+ capture GPUInfo: Microsoft Basic Render Driver secondary, GPU count 2, GL_RENDERER from the capture', { ...pilotBase, d3d11FeatureLevel: FL, gpuCount: 2, secondaryGpus: [{ vendorId: '0x1414', deviceId: '0x008c', driverVendor: 'Microsoft', driverVersion: '10.0.26100.10248' }], optimus: false, amdSwitchable: false, glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11-32.0.16.2147)', glVendor: 'Google Inc. (NVIDIA)', glVersion: 'OpenGL ES 3.0 (ANGLE 2.1.49393 git hash: f009ba7e446e)' }],
  ];
  for (const [label, input] of variants) {
    const e = evaluateGpuLists(input);
    out.validation.push({ label, match: JSON.stringify(e.driverBugWorkarounds) === JSON.stringify(measured), missing: diff(measured, e.driverBugWorkarounds), extra: diff(e.driverBugWorkarounds, measured), eval: e });
  }
  const anchor = { input: { ...pilotBase, d3d11FeatureLevel: FL }, workarounds: measured, featureStatus: anchorRec.fields['decisions.featureStatus'].value };
  for (const r of pilot.records.filter((x) => x.recordClass === 'inferred')) {
    for (const dev of [r.subject.pciDevice, ...(r.subject.pciDeviceAlternates ?? [])]) {
      const target = { ...RTX, deviceId: dev, deviceName: nameOf(r), d3d11FeatureLevel: FL };
      out.cards.push({ record: r.id, name: nameOf(r), device: dev, eval: evaluateGpuLists(target), transfer: transferDecisions({ anchor, target }), noFl: evaluateGpuLists({ ...target, d3d11FeatureLevel: undefined }) });
    }
  }
  const subjects = JSON.parse(readFileSync(path.join(ROOT, 'tools', 'collectors', 'gpu-lists', 'subjects.json'), 'utf8'));
  for (const g of subjects.gpus) for (const osId of g.os) {
    const o = subjects.osTargets[osId];
    for (const backend of o.backends) {
      const input = { vendorId: g.vendor, deviceId: g.device, os: o.type, osVersion: o.version, backend, gpuCount: 1 };
      out.subjects.push({ gpu: g.id, os: osId, backend, eval: evaluateGpuLists(input) });
    }
  }
  return out;
}

function printEval(e, indent = '  ') {
  const c = (l) => l.conditional.map((x) => `#${x.id}${x.features ? `[${x.features.join(',')}]` : ''}${x.disabledExtensions ? `[ext:${x.disabledExtensions.join(',')}]` : ''}: ${[...(x.openConditions ?? []), ...(x.openExceptions ?? [])].join('; ')}`);
  console.log(`${indent}software_rendering_list applied: [${e.softwareRenderingList.applied.join(', ')}] disabled features: [${e.disabledFeatures.join(', ')}]`);
  for (const l of c(e.softwareRenderingList)) console.log(`${indent}  conditional ${l}`);
  console.log(`${indent}gpu_driver_bug_list applied: [${e.gpuDriverBugList.applied.join(', ')}]`);
  for (const l of c(e.gpuDriverBugList)) console.log(`${indent}  conditional ${l}`);
  console.log(`${indent}workarounds (${e.driverBugWorkarounds.length}): ${e.driverBugWorkarounds.join(', ')}`);
  if (e.conditionalDriverBugWorkarounds.length) console.log(`${indent}conditional workarounds: ${e.conditionalDriverBugWorkarounds.join(', ')}`);
}

function parseArgs(argv) {
  const a = {}, map = { vendor: 'vendorId', device: 'deviceId', 'driver-vendor': 'driverVendor', 'driver-version': 'driverVersion', os: 'os', 'os-version': 'osVersion', backend: 'backend', 'gpu-count': 'gpuCount', 'd3d11-feature-level': 'd3d11FeatureLevel', 'device-name': 'deviceName', revision: 'revision', 'gl-renderer': 'glRenderer', 'gl-vendor': 'glVendor', 'gl-version': 'glVersion', 'gl-extensions': 'glExtensions', 'machine-model': 'machineModelName', 'test-group': 'testGroup' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (k === 'json' || k === 'report') { a[k] = true; continue; }
    const v = argv[++i];
    if (k === 'secondary') { const [vendorId, deviceId, driverVendor = '', driverVersion] = v.split(':'); (a.secondaryGpus ??= []).push({ vendorId, deviceId, driverVendor, driverVersion }); continue; }
    if (k === 'workaround') { ((a.commandLine ??= {}).workarounds ??= []).push(v); continue; }
    if (!map[k]) throw new Error(`unknown option --${k}`);
    a[map[k]] = k === 'test-group' ? Number(v) : v;
  }
  return a;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const json = args.json; delete args.json;
  if (args.report) {
    const r = report();
    if (json) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
    console.log(`Chromium ${r.chromium} lists\nD3D11 feature level ${r.featureLevel.level}: ${r.featureLevel.source}\n\n== Validation: RTX 5070 Ti (pilot record decisions.driverBugWorkarounds)`);
    for (const v of r.validation) { console.log(`- ${v.label}: ${v.match ? 'MATCH' : 'MISMATCH'}${v.missing.length ? ` missing ${v.missing}` : ''}${v.extra.length ? ` extra ${v.extra}` : ''}`); printEval(v.eval, '    '); }
    console.log(`\n== Blackwell inferred cards (same driver, OS, backend; D3D11 FL ${r.featureLevel.level})`);
    for (const c of r.cards) {
      console.log(`- ${c.name} ${c.device} transfer=${c.transfer.status} equalAnchor=${c.transfer.workaroundsEqualAnchor} featureStatusCopied=${c.transfer.featureStatus.copied}`);
      printEval(c.eval, '    ');
      console.log(`    without FL: sw conditional [${c.noFl.softwareRenderingList.conditional.map((x) => x.id)}], bug conditional [${c.noFl.gpuDriverBugList.conditional.map((x) => x.id)}]`);
    }
    console.log('\n== gpu-lists M1 subjects (static inputs only: vendor, device, OS, backend)');
    for (const s of r.subjects) { console.log(`- ${s.gpu} ${s.os} ${s.backend}`); printEval(s.eval, '    '); }
    process.exit(0);
  }
  const e = evaluateGpuLists(args);
  if (json) console.log(JSON.stringify(e, null, 2));
  else { printEval(e); if (e.assumptions.length) console.log(`  assumptions: ${e.assumptions.join(' | ')}`); }
}
