// Build GPU dataset records (research/schemas/gpu-dataset-record.schema.json) from captures and public inputs.
//   node tools/collectors/gpu-dataset/build-records.mjs [--captures <dir>] [--reference <dir> | --no-reference] [--out <file>]
// Default outputs (no --out):
//  - research/gpu-dataset/records/nvidia-blackwell-pilot.json: the measured-pilot record for the RTX 5070 Ti
//    (non-reference dev host, 2026-12-20), from research/gpu-dataset/pilot/captures/ plus public spec facts. Kept as
//    history; record id unchanged.
//  - research/gpu-dataset/records/nvidia-blackwell-reference.json: the measured-reference record for the RTX 5070 Ti
//    (owner-approved Blackwell reference host, phase0-plan.md sections 4.2 and 8.1), from the label.reference captures
//    in research/gpu-dataset/reference/captures/, plus the inferred records for other Blackwell desktop cards, derived
//    from it with the rules in phase0-plan.md section 3 (record ids unchanged; anchor = the reference record).
//    Brave captures are excluded from every GPU field of the reference record: Brave "farbling" perturbs some WebGL
//    parameters and randomises canvas readback per run on purpose, so its values are not GPU facts.
// Without reference captures (or with --no-reference) the inferred records are anchored on the pilot record and written
// with it into the pilot file, as before. --captures replaces the pilot capture directory and --reference the reference
// one (tests with synthetic captures kept outside research/); --out writes every record into one file.
// No network access: every input is a local file. Output is sorted and stable.
// Capture kits: 0.1.0 and 0.2.0 captures are read side by side. A field that only one kit measures is built from the
// captures that carry it; values whose definition changed between kits get separate keys (numerics ".perRange",
// scene variants), so captures of different kits are only compared where the measurement is the same.
// Kit 0.3.0 (run-cdp.mjs --scenes) captures add renders.scenes: DOM reference scenes rendered by screenshot. They become
// layer "render" fields keyed render.<scene>[.<variantId>]@<dpr>x[.software]; a capture run with --no-probe
// (browserCapture null) contributes only those fields.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ROOT, writeRecords, stableStringify } from '../lib/fetch-cached.mjs';
import { evaluateGpuLists, transferDecisions, recordedFeatureLevel } from './gpulist-eval.mjs';

const PILOT_GEN = '2026-12-20';
const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const CAPDIR = path.resolve(opt('--captures') ?? path.join(ROOT, 'research', 'gpu-dataset', 'pilot', 'captures'));
const REFDIR = argv.includes('--no-reference') ? null : path.resolve(opt('--reference') ?? path.join(ROOT, 'research', 'gpu-dataset', 'reference', 'captures'));
const OUT = opt('--out');
const PILOT_FILE = 'gpu-dataset/records/nvidia-blackwell-pilot.json';
const REF_FILE = 'gpu-dataset/records/nvidia-blackwell-reference.json';
const pub = JSON.parse(readFileSync(path.join(ROOT, 'research', 'gpu-dataset', 'public-inputs', 'nvidia-blackwell-desktop.json'), 'utf8'));
const S = pub.sourceDefs;
const relOf = (dir) => { const r = path.relative(ROOT, dir).split(path.sep).join('/'); return r.startsWith('..') ? 'research/gpu-dataset/pilot/captures' : r; };
const readCaps = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8'))) : []);
const isV01 = (c) => c.schemaVersion === '0.1.0';
// The capture set the measured-record builders read. useSet() switches it (pilot set, then reference set).
let SET, allCaps, caps, renderCaps, edge, capsV02;
function useSet(set) {
  SET = set; allCaps = set.allCaps;
  caps = allCaps.filter((c) => c.browserCapture); // probe-page captures (every field except the DOM renders)
  renderCaps = allCaps.filter((c) => c.renders?.scenes?.length); // kit 0.3.0 --scenes captures
  edge = caps.filter((c) => isV01(c) && c.metadata.browser.name === 'edge'); // v0.1 perf: Edge runs only (3 runs)
  capsV02 = caps.filter((c) => !isV01(c));
}
const sha = (v) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');
const union = (lists) => [...new Set(lists.flat())].sort();
const json = (v) => JSON.stringify(v);
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const band = (s) => (s >= 0.8 ? 'high' : s >= 0.5 ? 'medium' : 'low');
const conf = (score, basis) => ({ score, band: band(score), basis });
const probeSrc = (cs) => cs.map((c) => ({ kind: 'probe', run: `${SET.rel}/${c.captureId}.json`, host: c.metadata.host.label }));
const get = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
// A capture launched with an devicelab profile reports the profile's identity in metadata.gpu (patch 0002); the real host
// GPU is in metadata.host.gpu (kit 0.2.1). Kit 0.1.0/0.2.0 captures have no profile and no host.gpu.
const profiled = (c) => !!c.metadata.profile || (c.metadata.launch?.switches ?? []).some((s) => /^--(devicelab|envbuild)-(gpu-)?profile/.test(s));
const hostDriverVersion = (c) => c.metadata.host?.gpu?.driverVersion ?? (profiled(c) ? undefined : c.metadata.gpu.driverVersion ?? undefined);
const RENDERER_DRIVER_SUFFIX = / D3D11-([0-9.]+)\)$/;

// ---------------- measured record ----------------
function captureMeta(cs, backend, agreement) {
  const b = [...new Set(cs.map((c) => c.metadata.browser.name))];
  return {
    captureIds: cs.map((c) => c.captureId), browser: b.join('+'), browserVersion: [...new Set(cs.map((c) => c.metadata.browser.version))].join('+'),
    os: cs[0].metadata.host.os.name, osVersion: cs[0].metadata.host.os.version, driverVersion: cs[0].metadata.gpu.driverVersion,
    backend, date: cs[0].metadata.capturedAt.slice(0, 10), reference: SET.reference && cs.every((c) => c.label?.reference === true), agreement,
  };
}
// Reference host (phase0-plan.md section 3.3): a deterministic value seen identically in at least 3 reference captures
// scores 0.95 (the bottom of the 0.95-1.0 band; more captures or a second reference host would raise it). Fewer than 3
// identical captures stay at the non-reference 0.9; values that differ run to run on the reference host are not
// deterministic (0.7); host-dependent fields keep their lower default score.
function refConf(score, n, runSplit, agreement) {
  if (runSplit) return conf(0.7, `${agreement}; values differ run to run on the reference host, so not deterministic`);
  if (score < 0.9) return conf(score, `${agreement}; host-dependent value, default score ${score} kept on the reference host`);
  if (n >= 3) return conf(0.95, `deterministic value, ${agreement} on the reference host (phase0-plan.md section 3.3: at least 3 identical reference captures, 0.95-1.0)`);
  return conf(0.9, `deterministic value, ${agreement} on the reference host; fewer than 3 reference captures, so below the 0.95-1.0 reference band`);
}
// A value is recorded once for the browsers whose captures agree. If browsers disagree, one field per browser.
function measuredField(fields, key, layer, backend, pick, { score = 0.9, unit, notes, pool = caps } = {}) {
  const groups = new Map(); let skipped = 0;
  for (const c of pool) { const v = pick(c); if (v === undefined) { skipped++; continue; } const k = json(v); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
  if (!groups.size) return;
  const byBrowser = new Map();
  for (const c of pool) { const v = pick(c); if (v === undefined) continue; byBrowser.set(c.metadata.browser.name, (byBrowser.get(c.metadata.browser.name) ?? new Set()).add(json(v))); }
  const consistentPerBrowser = [...byBrowser.values()].every((s) => s.size === 1);
  const emit = (k, cs, suffix) => {
    const agreement = `${cs.length}/${cs.length} captures identical${groups.size > 1 ? `; differs from other browsers` : ''}${skipped ? `; ${skipped} other capture(s) do not measure this field` : ''}`;
    fields[key + suffix] = {
      value: JSON.parse(k), ...(unit ? { unit } : {}), provenance: 'measured',
      confidence: SET.reference ? refConf(score, cs.length, groups.size > 1 && !consistentPerBrowser, agreement) : conf(score, `deterministic value, ${agreement}; non-reference pilot host caps the score at ${score}`), layer, sources: probeSrc(cs),
      capture: captureMeta(cs, backend, agreement), validFor: { browsers: [...new Set(cs.map((c) => `${c.metadata.browser.name}-${c.metadata.browser.version}`))], os: ['windows-11-26300'], backend: [backend], driverBranch: 'r620 (621.47)' },
      ...(notes ? { notes } : {}),
    };
  };
  if (groups.size === 1) emit([...groups.keys()][0], [...groups.values()][0], '');
  else if (consistentPerBrowser) for (const [k, cs] of groups) emit(k, cs, '@' + [...new Set(cs.map((c) => c.metadata.browser.name))].join('+'));
  else for (const [k, cs] of groups) emit(k, cs, '@run-' + cs.map((c) => c.captureId.slice(-6)).join('-')); // run-to-run variation is itself a finding
}
function measuredPerf(fields, key, pick, unit, notes) {
  const vals = edge.map(pick).filter((v) => typeof v === 'number');
  if (!vals.length) return;
  const m = median(vals); const spread = (Math.max(...vals) - Math.min(...vals)) / m;
  fields[key] = {
    value: +m.toFixed(3), unit, provenance: 'measured', confidence: conf(0.55, `median of ${vals.length} Edge runs, spread ${(spread * 100).toFixed(1)}%; unlocked clocks and an in-use desktop, so not a reference figure`), layer: 'D',
    sources: probeSrc(edge), capture: captureMeta(edge, key.includes('webgpu') ? 'd3d12' : 'd3d11', `median of ${vals.length}, values ${vals.map((v) => +v.toFixed(3)).join(', ')}`),
    validFor: { browsers: [`edge-${edge[0].metadata.browser.version}`], os: ['windows-11-26300'], backend: [key.includes('webgpu') ? 'd3d12' : 'd3d11'] }, notes,
  };
}
// Kit 0.2.0 layer D: every capture carries its own repetition statistics (calibrated work size, warm-up, median and a
// distribution-free 95% interval for the median). Workloads and timing differ from kit 0.1.0, so the two are never
// mixed: when any 0.2.0 capture has layer D, only 0.2.0 captures are used. One browser is used, like kit 0.1.0
// (Edge when present, otherwise the browser with most captures, ties alphabetical); perf-mode captures win over quick.
// The field value is the median (median of the per-capture medians when there are several); the interval, quartiles
// and per-capture figures go into a sibling "<key>.distribution" field.
function perfCapturesV02() {
  let cs = capsV02.filter((c) => c.browserCapture?.layers?.D?.protocol);
  if (!cs.length) return [];
  if (cs.some((c) => c.browserCapture.layers.D.protocol.mode === 'perf')) cs = cs.filter((c) => c.browserCapture.layers.D.protocol.mode === 'perf');
  const n = new Map(); for (const c of cs) n.set(c.metadata.browser.name, (n.get(c.metadata.browser.name) ?? 0) + 1);
  const pick = n.has('edge') ? 'edge' : [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
  return cs.filter((c) => c.metadata.browser.name === pick);
}
const r3 = (v) => (typeof v === 'number' ? +v.toFixed(3) : null);
// value: the benchmark's median figure; st: its sample-time statistics (ms); ci: the kit's 95% interval for the figure;
// kind: 'rate' when the figure is work / time (quartiles flip), 'time' when it is proportional to time.
function perCaptureDist(c, m) {
  const st = m.st, v = m.value, q = (t) => (m.kind === 'rate' ? (v * st.median) / t : (v * t) / st.median);
  const iqr = st && st.p25 > 0 && st.p75 > 0 ? (m.kind === 'rate' ? [q(st.p75), q(st.p25)] : [q(st.p25), q(st.p75)]).map(r3) : null;
  const ci = m.ci ?? (st?.ci95Median ? (m.kind === 'rate' ? [q(st.ci95Median[1]), q(st.ci95Median[0])] : st.ci95Median.map(q)) : null);
  return { captureId: c.captureId, median: r3(v), ci95: ci ? ci.map(r3) : null, ciCoverage: st?.ciCoverage ?? null, iqr, n: st?.n ?? null, cvOfSampleTimes: st?.cv ?? null, timer: m.timer };
}
function measuredPerfV02(fields, key, cs, pick, unit, notes) {
  const per = cs.map((c) => { const m = pick(c.browserCapture.layers.D); return m && typeof m.value === 'number' ? perCaptureDist(c, m) : null; }).filter(Boolean);
  if (!per.length) return;
  const used = cs.filter((c) => per.some((p) => p.captureId === c.captureId));
  const value = r3(median(per.map((p) => p.median)));
  const cis = per.map((p) => p.ci95).filter(Boolean);
  const ci95 = cis.length === per.length ? [Math.min(...cis.map((x) => x[0])), Math.max(...cis.map((x) => x[1]))] : null;
  const p = used[0].browserCapture.layers.D.protocol;
  const proto = `kit ${SET.reference ? used[0].kit.version : '0.2.0'} ${p.mode} mode: ${p.warmup} warm-up + ${p.reps} timed samples per capture, work size calibrated to about ${p.targetMs} ms per sample, timer resolution ${p.timerResolutionMs} ms, crossOriginIsolated ${p.crossOriginIsolated}`;
  const ciText = ci95 ? `95% CI of the median [${ci95.join(', ')}] ${unit}${per.length > 1 ? ' (envelope of the per-capture intervals)' : ''}` : 'no 95% CI (too few samples)';
  const agreement = per.length === 1 ? `median of ${per[0].n} samples; ${ciText}` : `median of ${per.length} capture medians (${per.map((x) => x.median).join(', ')}); ${ciText}`;
  const backend = key.includes('webgpu') ? 'd3d12' : 'd3d11';
  const common = { provenance: 'measured', layer: 'D', sources: probeSrc(used), capture: captureMeta(used, backend, agreement), validFor: { browsers: [...new Set(used.map((c) => `${c.metadata.browser.name}-${c.metadata.browser.version}`))], os: ['windows-11-26300'], backend: [backend] } };
  let basis = `${agreement}; non-reference host (unlocked clocks, desktop in use), so not a reference figure`; let score = 0.55;
  if (SET.reference) {
    // Reference host (clock lock, idle, headed): the phase0-plan.md section 6 step 0.4 target is a spread below 3% across
    // 3 runs. Meeting it scores 0.8; missing it 0.65. Section 3.3 has no reference-performance row; these are this
    // builder's choice, above the 0.55 of a non-reference host.
    const meds = per.map((x) => x.median); const spread = meds.length > 1 ? (Math.max(...meds) - Math.min(...meds)) / value : null;
    const ok = per.length >= 3 && spread !== null && spread < 0.03;
    score = ok ? 0.8 : 0.65;
    basis = `${agreement}; reference host (GPU clocks locked, idle, headed); spread of the capture medians ${spread === null ? 'n/a (one capture)' : `${(spread * 100).toFixed(1)}%`} ${ok ? 'meets' : 'misses'} the 3%-across-3-runs target (phase0-plan.md section 6 step 0.4)`;
  }
  fields[key] = { value, unit, ...common, confidence: conf(score, basis), notes: `${notes}. ${proto}. ${ciText}; quartiles and per-capture figures in ${key}.distribution` };
  fields[`${key}.distribution`] = { value: { median: value, ci95, iqr: per.length === 1 ? per[0].iqr : null, captures: per.length, perCapture: per }, unit, ...common, confidence: conf(score, basis),
    notes: `Distribution of ${key}: ci95 is the distribution-free 95% interval for the median (binomial order statistics), iqr the sample quartiles converted to ${unit}, cvOfSampleTimes the coefficient of variation of the raw sample times. ${proto}` };
}
function publicField(fields, key, value, srcIds, layer = 'meta', unit, notes) {
  const src = srcIds.map((id) => S[id]);
  const vendor = srcIds.some((id) => S[id].kind === 'vendor-doc' || S[id].kind === 'source' || S[id].kind === 'dataset');
  fields[key] = { value, ...(unit ? { unit } : {}), provenance: 'public', confidence: conf(vendor ? 0.9 : 0.75, vendor ? 'vendor, dataset or source-code statement' : 'secondary source (Wikipedia, CC BY-SA 4.0); cross-checked by computation where possible'), layer, sources: src, ...(notes ? { notes } : {}) };
}
const SPEC_UNITS = { cudaCores: null, boostClockGHz: 'GHz', baseClockGHz: 'GHz', memoryGB: 'GB', memoryType: null, busWidthBits: 'bit', memoryBandwidthGBs: 'GB/s', fp32Tflops: 'TFLOP/s', pixelFillGpixs: 'Gpixel/s', textureFillGtexs: 'Gtexel/s', rops: null, tmus: null, tgpW: 'W', nvenc: null, nvdec: null, nvencGen: null, nvdecGen: null, die: null };
function addPublicSpecs(fields, card) {
  for (const [k, unit] of Object.entries(SPEC_UNITS)) if (card[k] !== undefined) publicField(fields, `spec.${k}`, card[k], pub.fieldSources[k], k.startsWith('nv') ? 'E' : 'meta', unit ?? undefined);
  publicField(fields, 'identity.pci', { vendor: '0x10de', device: card.pciDevice, ...(card.pciDeviceAlternates ? { alternates: card.pciDeviceAlternates } : {}) }, ['pci-ids'], 'A', undefined, card.pciSource);
  publicField(fields, 'webgpu.adapterInfo.vendor', 'nvidia', ['dawn-gpu-info'], 'A', undefined, 'Dawn maps PCI vendor 0x10DE to "nvidia" (js_enum_case of the vendor name)');
  publicField(fields, 'webgpu.adapterInfo.architecture', 'blackwell', ['dawn-gpu-info'], 'A', undefined, `Dawn maps device ${card.pciDevice} & 0xFFFFFF00 = ${'0x' + (parseInt(card.pciDevice, 16) & 0xff00).toString(16)} to Blackwell`);
}

function buildMeasured() {
  const f = {}; const card = pub.cards['rtx-5070-ti'];
  addPublicSpecs(f, card);
  const A = (c) => c.browserCapture.layers.A;
  measuredField(f, 'identity.driverVersion', 'A', 'd3d11', hostDriverVersion, { notes: 'GPUInfo driver_version of the active GPU (Windows display driver version, as CDP SystemInfo and the gpu_driver_bug_list / software_rendering_list driver_version conditions see it); taken from metadata.host.gpu when the capture has it, else from metadata.gpu of a capture launched without a profile. It is the driver suffix of decisions.nonWebglRendererString' });
  measuredField(f, 'identity.webgl.unmaskedVendor', 'A', 'd3d11', (c) => A(c).webgl2.unmaskedVendor);
  measuredField(f, 'identity.webgl.unmaskedRenderer', 'A', 'd3d11', (c) => A(c).webgl2.unmaskedRenderer);
  measuredField(f, 'identity.webgl.maskedVendorRenderer', 'A', 'd3d11', (c) => [A(c).webgl2.vendor, A(c).webgl2.renderer]);
  for (const t of ['webgl2', 'webgl1']) {
    measuredField(f, `${t}.version`, 'A', 'd3d11', (c) => [A(c)[t].version, A(c)[t].shadingLanguageVersion]);
    measuredField(f, `${t}.extensions`, 'A', 'd3d11', (c) => A(c)[t].extensions);
    measuredField(f, `${t}.precision`, 'A', 'd3d11', (c) => A(c)[t].precision);
    measuredField(f, `${t}.contextAttributes`, 'A', 'd3d11', (c) => A(c)[t].contextAttributes);
    for (const p of union(caps.map((c) => Object.keys(A(c)[t]?.params ?? {})))) measuredField(f, `${t}.params.${p}`, 'A', 'd3d11', (c) => A(c)[t]?.params?.[p]);
  }
  measuredField(f, 'webgl2.renderbufferSampleCounts', 'A', 'd3d11', (c) => A(c).webgl2.renderbufferSampleCounts);
  // kit 0.2.0: per-format support tables (one field per table; per-format detail stays in the captures)
  measuredField(f, 'webgl2.formatSupport', 'A', 'd3d11', (c) => { const t = A(c).webgl2FormatSupport; if (!t) return undefined; return t.available ? { extensionsEnabled: t.extensionsEnabled, compressedExtensions: t.compressedExtensions, compressedTextureFormats: t.compressedTextureFormats, formats: t.formats } : { available: false }; },
    { notes: 'kit 0.2.0 WebGL 2 texture-format probe: texStorage2D allocation, texSubImage2D upload, framebuffer completeness (colour or depth renderable), LINEAR sample at u=0.5 (filterable when R is in [96, 160]; linearMidpointR is the raw value) and a blended draw (blendable), after enabling the listed format extensions' });
  measuredField(f, 'webgpu.formatCaps', 'A', 'd3d12', (c) => { const t = A(c).webgpuFormatCaps; if (!t) return undefined; return t.available ? { featuresEnabled: t.featuresEnabled, sampleCountsTested: t.sampleCountsTested, formats: t.formats } : { available: false }; },
    { notes: 'kit 0.2.0 WebGPU texture-format probe on a device with the listed format features enabled: validation error scopes for sampled, render-attachment, storage (write-only, read-only, read-write), filterable, blendable, 4x multisample and resolve use; createThrows means the browser rejected the format name or its feature is not enabled' });
  const W = (c) => A(c).webgpu;
  for (const k of ['subgroupMinSize', 'subgroupMaxSize', 'isFallbackAdapter', 'device', 'description']) measuredField(f, `webgpu.adapterInfo.${k}`, 'A', 'd3d12', (c) => W(c).default.info[k]);
  // vendor/architecture were also measured; record the measurement under a separate key so the public mapping stays visible
  measuredField(f, 'webgpu.adapterInfo.vendorArchitecture.observed', 'A', 'd3d12', (c) => [W(c).default.info.vendor, W(c).default.info.architecture]);
  measuredField(f, 'webgpu.features', 'A', 'd3d12', (c) => W(c).default.features, { notes: 'Default launch (no --enable-unsafe-webgpu). The earlier probe in research/gpu-identity-options.md section 6 counted 25 features with that switch.' });
  for (const k of union(caps.map((c) => Object.keys(W(c).default?.limits ?? {})))) measuredField(f, `webgpu.limits.${k}`, 'A', 'd3d12', (c) => W(c).default?.limits?.[k]);
  measuredField(f, 'webgpu.wgslLanguageFeatures', 'A', 'd3d12', (c) => W(c).wgslLanguageFeatures);
  measuredField(f, 'webgpu.preferredCanvasFormat', 'A', 'd3d12', (c) => W(c).preferredCanvasFormat);
  measuredField(f, 'webgpu.compatibilityAdapter', 'A', 'd3d12', (c) => ({ available: W(c).compatibility?.available, features: W(c).compatibility?.features?.length }));
  measuredField(f, 'webgpu.powerPreferenceSameAdapter', 'A', 'd3d12', (c) => json(W(c).lowPower?.info) === json(W(c).highPerformance?.info));
  // Layer B
  const B = (c) => c.browserCapture.layers.B;
  const fnOf = (c, api, fn) => B(c)[api]?.functions?.find((x) => x.function === fn);
  for (const api of ['webgpu', 'webgl']) {
    const first = caps.find((c) => B(c)[api]) ? B(caps.find((c) => B(c)[api]))[api] : null;
    if (!first) continue;
    for (const fn of union(caps.map((c) => (B(c)[api]?.functions ?? []).map((x) => x.function)))) {
      // kit 0.1.0 global statistics (ULP or absolute error over the whole domain); kit 0.2.0 functions carry ranges instead
      measuredField(f, `numerics.${api}.${fn}`, 'B', api === 'webgpu' ? 'd3d12' : 'd3d11', (c) => { const r = fnOf(c, api, fn); if (!r || r.ranges) return undefined; return { outputSha256: r.outputSha256, bitExactVsCorrectlyRounded: r.bitExactVsCorrectlyRounded, inDomain: r.inDomain, maxUlp: r.maxUlp, meanUlp: r.meanUlp, maxAbsError: r.maxAbsError, denormalInputsActingAsZero: `${r.denormalInputsActingAsZero}/${r.denormalInputs}` }; },
        { notes: `${first.stage} stage; 65,536 fp32 inputs (kit v0.1.0 corpus, sha256 ${first.inputsSha256?.slice(0, 16) ?? 'n/a'}); error is versus the correctly rounded fp32 of the JavaScript double result` });
      // kit 0.2.0 per-range statistics over the same corpus; outputSha256 has the same meaning in both kits
      measuredField(f, `numerics.${api}.${fn}.perRange`, 'B', api === 'webgpu' ? 'd3d12' : 'd3d11', (c) => { const r = fnOf(c, api, fn); if (!r?.ranges) return undefined; return { outputSha256: r.outputSha256, bitExactVsCorrectlyRounded: r.bitExactVsCorrectlyRounded, inDomain: r.inDomain, nanInDomain: r.nanInDomain, denormalInputsActingAsZero: `${r.denormalInputsActingAsZero}/${r.denormalInputs}`, notSummarised: r.notSummarised, ranges: r.ranges }; },
        { notes: `${first.stage} stage; the kit 0.1.0 corpus of 65,536 fp32 inputs (sha256 ${first.inputsSha256?.slice(0, 16) ?? 'n/a'}), so outputSha256 is comparable with numerics.${api}.${fn}. Kit 0.2.0 per-range statistics: absolute error where the Vulkan SPIR-V environment appendix and the D3D11.3 spec bound absolute error, ULP elsewhere, both for tiny tan/atan arguments; specChecks count values outside those instruction-level bounds (a finding, not a conformance verdict)` });
    }
    measuredField(f, `numerics.${api}.special`, 'B', api === 'webgpu' ? 'd3d12' : 'd3d11', (c) => B(c)[api]?.special);
  }
  measuredField(f, 'numerics.webgpu.filterWeights', 'B', 'd3d12', (c) => { const w = B(c).webgpuFilterWeights; return w && { distinctWeights: w.distinctWeights, impliedSubtexelBits: w.impliedSubtexelBits, weights: w.weights }; },
    { notes: 'r8unorm 2x1 texture, linear filter, 257 sub-texel positions, read through a compute shader' });
  // kit 0.2.0 rasteriser and output-merger probes (layer B)
  const posValue = (p) => p && { samples: p.samples, convention: p.convention, xCoords: p.xCoords, yCoords: p.yCoords, monotonic: p.monotonic, pairing: { solutions: p.pairing?.solutions ?? null, positions: p.pairing?.positions ?? null }, d3dStandardPattern: p.d3dStandardPattern ?? null, ...(p.perSample ? { perSample: p.perSample } : {}), rowCountsSha256: p.rowCounts ? sha(p.rowCounts) : null };
  const posNotes = 'kit 0.2.0 sample-position probe: half-plane sweeps (x, y, x+y, x-y, x+2y) at 1/64-pixel steps; coordinates are coverage-step midpoints (1/64 pixel resolution), pairing solves x/y assignment from the diagonal sweeps, d3dStandardPattern compares with the D3D11.3 standard pattern; rowCountsSha256 hashes the raw per-step coverage counts';
  for (const n of union(caps.map((c) => (B(c).msaaSamplePositions?.webgl?.sampleCounts ?? []).map((x) => x.requestedSamples))).map(Number).sort((a, b) => a - b))
    measuredField(f, `raster.webgl.samplePositions.${n}x`, 'B', 'd3d11', (c) => posValue(B(c).msaaSamplePositions?.webgl?.sampleCounts?.find((x) => x.requestedSamples === n)), { notes: `${posNotes}. WebGL 2 RGBA8 multisample renderbuffer requesting ${n} samples, resolved by blitFramebuffer, so only per-pixel coverage counts are visible` });
  measuredField(f, 'raster.webgpu.samplePositions.4x', 'B', 'd3d12', (c) => posValue(B(c).msaaSamplePositions?.webgpu ?? undefined), { notes: `${posNotes}. WebGPU rgba8unorm 4x multisampled texture read per sample index (perSample gives each sample's position)` });
  for (const target of union(caps.map((c) => (B(c).blendRounding?.webgl ?? []).map((x) => x.target))))
    measuredField(f, `raster.webgl.blendRounding.${target}`, 'B', 'd3d11', (c) => { const b = B(c).blendRounding?.webgl?.find((x) => x.target === target); if (!b) return undefined; if (!b.available) return { available: false };
      return { available: true, width: b.width, conversion: b.conversion.map((x) => ({ offset: x.offset, counts: x.counts, exactTies: x.exactTies, maxAbsDeviation: x.maxAbsDeviation, rowSha256: x.rowSha256 })), blend: b.blend.map((x) => ({ src: x.src, alpha: x.alpha, counts: x.counts, deviationFromNearest: x.deviationFromNearest, maxAbsDeviation: x.maxAbsDeviation, rowSha256: x.rowSha256 })), rRowsSha256: b.rRowsSha256 }; },
    { notes: `kit 0.2.0 ${target} ramps: rows of fp32 (x + offset) / 255 written without blending (float to unorm8${target === 'SRGB8_ALPHA8' ? ' with sRGB encode' : ''} conversion), then SRC_ALPHA / ONE_MINUS_SRC_ALPHA blends of constant colours over a known destination; counts say which rounding rule each byte matches (one byte can match several); rRowsSha256 hashes every read-back row` });
  // Render. Keyed by scene + variantId. The base variant is the kit-v0 implementation: kit 0.1.0 scenes (no variantId)
  // and kit 0.2.0 scenes marked implementation "kit-v0" (same code and variant text, so hashes stay comparable).
  const isBaseScene = (s) => !s.variantId || s.implementation === 'kit-v0';
  const sceneKey = (s) => (isBaseScene(s) ? `render.${s.scene}` : `render.${s.scene}.${s.variantId}`);
  const sceneOf = (c, key) => c.browserCapture.layers.pixels?.scenes?.find((y) => sceneKey(y) === key);
  for (const key of union(caps.map((c) => (c.browserCapture.layers.pixels?.scenes ?? []).map(sceneKey)))) {
    const ex = caps.map((c) => sceneOf(c, key)).find(Boolean); const base = isBaseScene(ex);
    const v02Ids = [...new Set(capsV02.map((c) => sceneOf(c, key)?.variantId).filter(Boolean))].sort();
    measuredField(f, key, 'render', ex.scene.startsWith('webgpu') ? 'd3d12' : 'd3d11', (c) => { const x = sceneOf(c, key); return x && { rgbaSha256: x.rgbaSha256, width: x.width, height: x.height, variant: x.variant, ...(base ? {} : { variantId: x.variantId, implementation: x.implementation, ...(x.details ? { details: x.details } : {}) }) }; },
      { notes: base ? `Kit v0 implementation of the manifest scene id, not the final reference scene. PNG files sit beside each capture${v02Ids.length ? `. Kit 0.2.0 captures report this implementation as variantId ${v02Ids.join(', ')}` : ''}` : `${ex.implementation} variant "${ex.variantId}" of the manifest scene id (field key = scene + variantId), not the final reference scene. PNG files sit beside each capture` });
  }
  // Render, kit 0.3.0 DOM scenes (renders.scenes): one field per scene, variant, DPR and GPU path (the key the runner
  // wrote). The value carries the page hash, so renders of different page versions never merge; the platform fonts are
  // part of the value because text pixels follow them. Backend: the ANGLE backend of the session, + software-raster on
  // the software path (--disable-gpu-rasterization).
  const domKeys = union(renderCaps.map((c) => c.renders.scenes.map((x) => x.key)));
  for (const key of domKeys) {
    const ex = renderCaps.map((c) => c.renders.scenes.find((x) => x.key === key)).find(Boolean);
    const cap0 = renderCaps.find((c) => c.renders.scenes.some((x) => x.key === key));
    const backend = `${cap0.metadata.backend.angle}${ex.gpuPath === 'software' ? '+software-raster' : ''}`;
    measuredField(f, key, 'render', backend, (c) => { const x = c.renders?.scenes?.find((y) => y.key === key); if (!x) return undefined;
      return { rgbaSha256: x.rgbaSha256, width: x.width, height: x.height, dpr: x.dpr, gpuPath: x.gpuPath, ...(x.variantId ? { variantId: x.variantId } : {}), variant: x.variant, page: x.page, pageSha256: x.pageSha256,
        fonts: [...new Set((x.fonts?.document ?? []).map((ff) => ff.postScriptName ?? ff.familyName))].sort() }; },
    { pool: renderCaps, notes: `Kit 0.3.0 DOM reference scene ${ex.scene} (${ex.page}), rendered by runner screenshot at DPR ${ex.dpr}${ex.zoom ? ` and emulated page zoom ${ex.zoom}` : ''} on the ${ex.gpuPath} GPU path; rgbaSha256 hashes the decoded screenshot. Depends on host fonts, OS text rasteriser, native theme and DPR as well as the GPU raster path; PNG files sit beside each capture under <captureId>/render/` });
  }
  // Layer C
  measuredField(f, 'decisions.driverBugWorkarounds', 'C', 'd3d11', (c) => c.systemInfo.driverBugWorkarounds);
  measuredField(f, 'decisions.featureStatus', 'C', 'd3d11', (c) => c.systemInfo.featureStatus);
  measuredField(f, 'decisions.skiaBackend', 'C', 'd3d11', (c) => c.metadata.backend.skiaBackendType);
  measuredField(f, 'decisions.glImplementationParts', 'C', 'd3d11', (c) => c.metadata.backend.glImplementationParts);
  measuredField(f, 'decisions.nonWebglRendererString', 'C', 'd3d11', (c) => c.systemInfo.auxAttributes.glRenderer, { notes: 'GL_RENDERER of a non-WebGL ANGLE context: carries the driver version suffix that WebGL strings omit' });
  for (const k of Object.keys(f).filter((x) => x.startsWith('decisions.nonWebglRendererString'))) {
    const sfx = RENDERER_DRIVER_SUFFIX.exec(f[k].value ?? '')?.[1]; const dv = f['identity.driverVersion']?.value;
    if (sfx && dv && sfx !== dv) throw new Error(`${k} driver suffix ${sfx} differs from identity.driverVersion ${dv}`);
  }
  // Layer D
  const D = (c) => c.browserCapture.layers.D;
  const perfV02 = perfCapturesV02();
  if (perfV02.length) {
    measuredPerfV02(f, 'perf.webgpu.fmaChainGflops', perfV02, (d) => { const x = d.webgpu?.fmaThroughput; if (!x) return null; const ts = typeof x.gflopsTimestamp === 'number'; return { value: ts ? x.gflopsTimestamp : x.gflopsWall, ci: ts ? x.gflopsTimestampCi95 : x.gflopsWallCi95, st: ts ? x.timestampStats : x.stats, kind: 'rate', timer: ts ? 'timestamp-query' : 'wall clock' }; }, 'GFLOP/s',
      '4 dependent FMA chains per invocation, 4,194,304 invocations, iteration count calibrated per run; timestamp-query when available (quantised by Chromium), else wall clock around onSubmittedWorkDone. A latency-bound microbenchmark, not peak FP32');
    measuredPerfV02(f, 'perf.webgpu.copyBandwidthGBs', perfV02, (d) => { const x = d.webgpu?.copyBandwidth; return x && { value: x.gbps, ci: x.gbpsCi95, st: x.stats, kind: 'rate', timer: 'wall clock' }; }, 'GB/s', 'k x 64 MiB copyBufferToBuffer per submit (k calibrated), bytes read + written, wall clock around onSubmittedWorkDone');
    measuredPerfV02(f, 'perf.webgl.blendFillGpixs', perfV02, (d) => { const x = d.webgl?.blendFillRate; return x && { value: x.gpixps, ci: x.gpixpsCi95, st: x.stats, kind: 'rate', timer: 'wall clock' }; }, 'Gpixel/s', 'q blended full-screen quads into a 2048x2048 RGBA8 texture (q calibrated), wall clock to readPixels');
    measuredPerfV02(f, 'perf.webgl.drawCallUs', perfV02, (d) => { const x = d.webgl?.drawCallOverhead; return x && { value: x.usPerDraw, ci: x.usPerDrawCi95, st: x.stats, kind: 'time', timer: 'wall clock' }; }, 'us/draw', 'd one-pixel draws with a uniform change each (d calibrated); mostly CPU and command-buffer cost');
    measuredPerfV02(f, 'perf.webgl.shaderCompileMs', perfV02, (d) => { const x = d.webgl?.shaderCompileLink; return x && { value: x.medianMs, ci: x.stats?.ci95Median ?? null, st: x.stats, kind: 'time', timer: 'wall clock' }; }, 'ms', 'compile + link + first draw of distinct medium fragment shaders, one program per sample (HLSL via ANGLE, then the driver)');
  } else {
  measuredPerf(f, 'perf.webgpu.fmaChainGflops', (c) => D(c).webgpu.fmaThroughput.gflopsTimestamp ?? D(c).webgpu.fmaThroughput.gflopsWall, 'GFLOP/s', '4 dependent FMA chains per invocation, 4,194,304 invocations x 8,192 iterations, timed with timestamp-query (quantised by Chromium). A latency-bound microbenchmark, not peak FP32');
  measuredPerf(f, 'perf.webgpu.copyBandwidthGBs', (c) => D(c).webgpu.copyBandwidth.gbps, 'GB/s', '24 x 128 MiB copyBufferToBuffer, bytes read + written, wall clock around onSubmittedWorkDone (100 us timer)');
  measuredPerf(f, 'perf.webgl.blendFillGpixs', (c) => D(c).webgl.blendFillRate.gpixps, 'Gpixel/s', '512 blended full-screen quads into a 2048x2048 RGBA8 texture, wall clock to readPixels');
  measuredPerf(f, 'perf.webgl.drawCallUs', (c) => D(c).webgl.drawCallOverhead.usPerDraw, 'us/draw', '20,000 one-pixel draws with a uniform change each; mostly CPU and command-buffer cost');
  measuredPerf(f, 'perf.webgl.shaderCompileMs', (c) => D(c).webgl.shaderCompileLink.medianMs, 'ms', 'compile + link + first draw of 12 distinct medium fragment shaders (HLSL via ANGLE, then the driver)');
  }
  // Layer E
  const E = (c) => c.browserCapture.layers.E;
  measuredField(f, 'media.decodingInfo', 'E', 'd3d11', (c) => E(c).decodingInfo, { score: 0.7, notes: 'smooth and powerEfficient also depend on the media perf-history database (research/gpu-identity-options.md section 6)' });
  measuredField(f, 'media.encodingInfo', 'E', 'd3d11', (c) => E(c).encodingInfo, { score: 0.7, notes: 'type "record" is rejected as an invalid MediaEncodingType enum value in these Chromium builds' });
  measuredField(f, 'media.videoDecoderConfig', 'E', 'd3d11', (c) => E(c).videoDecoderConfig);
  measuredField(f, 'media.videoEncoderConfig', 'E', 'd3d11', (c) => E(c).videoEncoderConfig);
  measuredField(f, 'media.systemInfoVideoDecoding', 'E', 'd3d11', (c) => c.systemInfo.videoDecoding, { notes: 'SystemInfo.getInfo returned an empty list in headless mode; the GPU process decode profile table is not visible this way' });
  // native part
  const N = (c) => c.native?.tools;
  measuredField(f, 'native.memoryTotalMiB', 'meta', 'nvidia-smi', (c) => N(c)?.nvidiaSmi?.memoryTotalMiB, { unit: 'MiB' });
  measuredField(f, 'native.maxClocksMHz', 'meta', 'nvidia-smi', (c) => ({ graphics: N(c)?.nvidiaSmi?.maxGraphicsClockMHz, memory: N(c)?.nvidiaSmi?.maxMemoryClockMHz }), { unit: 'MHz', notes: 'Board-partner card (subsystem 0x89f41043); factory clocks can exceed the reference boost clock' });
  measuredField(f, 'native.powerLimitW', 'meta', 'nvidia-smi', (c) => N(c)?.nvidiaSmi?.powerLimitW, { unit: 'W' });
  measuredField(f, 'native.pcie', 'meta', 'nvidia-smi', (c) => ({ genMax: N(c)?.nvidiaSmi?.pcieGenMax, widthMax: N(c)?.nvidiaSmi?.pcieWidthMax }));
  measuredField(f, 'native.vulkan', 'meta', 'vulkan', (c) => { const d = N(c)?.vulkaninfo?.devices?.[0]; return d && { apiVersion: d.apiVersion, driverVersion: d.driverVersion, driverName: d.driverName, conformanceVersion: d.conformanceVersion }; });
  measuredField(f, 'native.nvidiaDriverVersion', 'meta', 'nvidia-smi', (c) => N(c)?.nvidiaSmi?.driverVersion, { notes: 'NVIDIA release number; Windows reports the same driver as 32.0.16.2147' });
  const srcs = [S['pci-ids'], S['dawn-gpu-info'], S['nvidia-compare'], S['wikipedia-rtx50'], S['nv-codec-matrix']];
  if (SET.reference) return record({ id: REF_ID, card, recordClass: 'measured-reference', label: { reference: true, text: referenceLabelText() }, fields: f, sources: [...probeSrc(allCaps), ...srcs] });
  return record({
    id: PILOT_ID, card, recordClass: 'measured-pilot',
    label: { reference: false, text: 'NON-REFERENCE pilot: one owned card on the development host (Windows 11 26300, driver 32.0.16.2147, Edge 159.0.4402.72 x3, Chrome 158.0.8127.109, Brave 159.1.101.67, all headless, ANGLE D3D11, WebGPU D3D12). Not a reference capture.' + v02LabelText() + (SET.supersededBy ? ` Kept as history: superseded as the Blackwell anchor by the measured-reference record ${SET.supersededBy} (research/${REF_FILE}).` : '') },
    fields: f, sources: [...probeSrc(allCaps), ...srcs],
  });
}
const PILOT_ID = 'gpurec-nvidia-rtx-5070-ti-pilot-dev-win11';
const REF_ID = 'gpurec-nvidia-rtx-5070-ti-reference-win11';
// Reference label: built from the capture metadata, including every deviation from the reference procedure
// (phase0-plan.md section 4.2) that the captures record, and the excluded Brave captures.
function referenceLabelText() {
  const by = new Map(); for (const c of allCaps) { const k = `${c.metadata.browser.name} ${c.metadata.browser.version} (kit ${c.kit.version}${c.browserCapture?.layers?.D?.protocol ? `, ${c.browserCapture.layers.D.protocol.mode} mode` : ''}${c.renders?.scenes?.length ? ', DOM scenes' : ''})`; by.set(k, (by.get(k) ?? 0) + 1); }
  const g = allCaps[0].metadata; const notes = allCaps.map((c) => c.label?.note ?? '');
  const clock = /locked by the owner to ([0-9]+ MHz)/.exec(notes[0])?.[1];
  const busy = allCaps.filter((c) => /GPU NOT idle/.test(c.label?.note ?? '')).map((c) => `${c.captureId} (${/NOT idle before the run \(([^)]*)\)/.exec(c.label.note)?.[1] ?? 'not idle'})`);
  const pinned = /differs from research\/pins.json \(([^)]+)\)/.exec(notes.find((n) => /pins.json/.test(n)) ?? '')?.[1];
  return [
    `REFERENCE: RTX 5070 Ti on the owner-approved Blackwell reference host (phase0-plan.md sections 4.2 and 8.1): Windows 11 ${g.host.os.version.split('.').pop()}, driver ${g.gpu.driverVersion}, ${clock ? `GPU clocks locked to ${clock}, ` : ''}idle host, headed browser, page on 127.0.0.1 with COOP/COEP, ANGLE D3D11, WebGPU D3D12.`,
    `Captures: ${[...by].sort().map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(', ')}.`,
    SET.excluded.length ? `Excluded from every GPU field: ${SET.excluded.length} Brave reference capture(s) (${SET.excluded.map((c) => c.captureId).join(', ')}): Brave "farbling" perturbs some WebGL parameters (off by one) and randomises canvas readback per run on purpose, so Brave values are not GPU facts.` : '',
    `Deviations recorded by the captures: ${[pinned ? `browser version differs from the pinned ${pinned} (the installed browser updated after the pins were set)` : '', busy.length ? `GPU not idle before ${busy.join(', ')}` : ''].filter(Boolean).join('; ') || 'none'}.`,
  ].filter(Boolean).join(' ');
}

function v02LabelText() {
  if (!capsV02.length) return '';
  const by = new Map(); for (const c of capsV02) { const k = `${c.metadata.browser.name} ${c.metadata.browser.version}`; by.set(k, (by.get(k) ?? 0) + 1); }
  return ` Kit 0.2.0 captures: ${[...by].sort().map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(', ')}.`;
}

// ---------------- inference ----------------
const RULE = {
  'R-ARCH-INHERIT-D3D11CAPS': [0.85, 'D3D11 WebGL caps are feature-level constants plus vendor-keyed ANGLE features (research/gpu-identity-options.md sections 4 and 6); same vendor, architecture, driver branch and backend as the anchor'],
  'R-ARCH-INHERIT-WEBGPU': [0.8, 'Dawn D3D12 features and tiered limits are architecture- and driver-determined; same architecture and driver branch as the anchor'],
  'R-ARCH-INHERIT-WEBGPU-MEMLIMIT': [0.65, 'memory-sized limit: tier inherited from the anchor, but the raw backend value can depend on VRAM size (unverified for smaller cards)'],
  'R-BROWSER-CONST': [0.9, 'value fixed by the browser build, independent of the card'],
  'R-DRIVER-ANCHOR': [0.75, 'inferred cards are modelled on the anchor host\'s driver install: every inferred field assumes the anchor\'s driver branch and build, and the NVIDIA Windows display driver package of this branch covers every Blackwell desktop card. A modelling choice that keeps the profile consistent, not a prediction of the driver an owner of this card runs'],
  'R-RENDERER-TEMPLATE': [0.75, 'ANGLE D3D11 template (research/hardware/angle-strings.json angle-d3d11) filled with the PCI device id and the pci.ids marketing name; the driver-supplied DXGI description is unverified for this card'],
  'R-ARCH-INHERIT': [0.85, 'architecture-level constant observed on the anchor'],
  'R-ARCH-INHERIT-NUMERIC': [0.7, 'same SM generation and driver branch as the anchor; transfer of special-function results across Blackwell dies is a hypothesis until a held-out card is captured'],
  'R-ARCH-INHERIT-PIXELS': [0.6, 'pixels follow layer B and layer C; same architecture, driver and decisions as the anchor; unvalidated across dies'],
  'R-GPULIST-EVAL': [0.85, 'no device-specific entry for this device id in Chromium 159 software_rendering_list.json or gpu_driver_bug_list.json, so the vendor-level decisions equal the anchor for the same driver version and OS'],
  'R-PERF-SCALE': [0.45, 'anchor measurement scaled by the ratio of public spec figures; unvalidated'],
  'R-PERF-HOST-BOUND': [0.35, 'CPU, driver and command-buffer bound microbenchmark: anchor value carried over unscaled; depends on the host CPU more than the card'],
  'R-VIDEO-GEN': [0.8, 'same NVDEC/NVENC generation as the anchor (NVIDIA support matrix); browser answers follow the codec generation'],
  'R-VIDEO-HOSTDEP': [0.5, 'smooth/powerEfficient answers also depend on the perf-history database and host; carried over from the anchor'],
};
const anchorSource = (anchorId) => ({ kind: 'dataset', name: `devicelab GPU dataset record ${anchorId}`, url: `research/${SET.file}`, version: SET.gen, retrieved: SET.gen });
function inferredField(fields, key, value, rule, layer, basisKeys, anchorId, extra = {}) {
  const [score, why] = RULE[rule];
  fields[key] = { value, ...(extra.unit ? { unit: extra.unit } : {}), provenance: 'inferred', confidence: extra.confidence ?? conf(score, `${rule} default: ${why}`), layer, sources: extra.sources ?? [anchorSource(anchorId)], method: rule, basis: basisKeys.map((k) => `${anchorId}#${k}`), validFor: extra.validFor ?? { browsers: ['edge-159', 'chrome-158', 'brave-159'], os: ['windows-11'], backend: [extra.backend ?? 'd3d11'], driverBranch: 'r620' }, status: extra.status ?? 'unverified', ...(extra.notes ? { notes: extra.notes } : {}) };
}
// R-GPULIST-EVAL: Chromium's software_rendering_list and gpu_driver_bug_list are evaluated for the anchor and the target
// with the GpuControlList port (gpulist-eval.mjs transferDecisions). Anchor inputs: PCI ids and name from the record
// subject; revision, driver, OS and ANGLE backend from the metadata of the capture the measured list came from.
const D3D11_FL_ASSUMED = '12.1'; // Blackwell architecture assumption, used when the anchor capture does not record the D3D11 feature level (kit < 0.2.1)
function gpuListTransfer(anchor, card, sfx) {
  const af = anchor.fields;
  const wk = af[`decisions.driverBugWorkarounds${sfx}`] ?? af['decisions.driverBugWorkarounds'];
  const fk = af[`decisions.featureStatus${sfx}`] ?? af['decisions.featureStatus'];
  const cap = caps.find((c) => c.captureId === wk.capture.captureIds[0]); const g = cap.metadata.gpu;
  const input = { vendorId: anchor.subject.pciVendor, deviceId: anchor.subject.pciDevice, deviceName: anchor.subject.name, revision: g.revision ?? undefined, driverVendor: g.driverVendor ?? undefined, driverVersion: g.driverVersion ?? undefined,
    os: cap.metadata.host.os.name, osVersion: cap.metadata.host.os.version, backend: cap.metadata.backend.angle, gpuCount: 1, d3d11FeatureLevel: recordedFeatureLevel(cap)?.level ?? D3D11_FL_ASSUMED };
  const fl = recordedFeatureLevel(cap); // metadata.host.gpu or CDP auxAttributes.dx11FeatureLevel (kit 0.2.1)
  const flNote = fl ? `D3D11 feature level ${fl.level} recorded for the anchor (${fl.source}); the target is assumed to have the same level (same architecture)` : `assumption: D3D11 feature level ${D3D11_FL_ASSUMED} for anchor and target (architecture assumption, the captures do not record the feature level yet)`;
  const runs = [card.pciDevice, ...(card.pciDeviceAlternates ?? [])].map((dev) => ({ dev, t: transferDecisions({ anchor: { input, workarounds: wk.value, featureStatus: fk?.value }, target: { ...input, deviceId: dev, deviceName: card.name, revision: undefined } }) }));
  const t = runs[0].t; const sources = evaluateGpuLists(input).sources;
  const ids = (o) => `software_rendering_list [${o.softwareRenderingList.join(', ')}], gpu_driver_bug_list [${o.gpuDriverBugList.join(', ')}]`;
  const alt = runs.slice(1).map(({ dev, t: u }) => (JSON.stringify(u.workarounds) === JSON.stringify(t.workarounds) && u.featureStatus.copied === t.featureStatus.copied ? `alternate ${dev} agrees` : `alternate ${dev} DIFFERS (workarounds ${u.workarounds.join(', ')}; feature status copied ${u.featureStatus.copied})`));
  const notes = [
    `Chromium ${sources[0].revision} lists evaluated for ${card.pciDevice} (${card.name}) with the GpuControlList port, tools/collectors/gpu-dataset/gpulist-eval.mjs transferDecisions: status ${t.status}`,
    `applied: ${ids(t.target.applied)}`, `conditional (open conditions): ${ids(t.target.conditional)}`,
    `anchor's measured list ${t.anchorCheck.reproduced ? 'reproduced exactly' : `NOT reproduced (residual ${t.anchorCheck.residual.join(', ') || 'none'}; unexplained ${t.anchorCheck.unexplained.join(', ') || 'none'})`}`,
    ...alt,
    `inputs: driver ${input.driverVendor} ${input.driverVersion}, ${input.os} ${input.osVersion}, ANGLE ${input.backend}, GPU count 1 (capture ${cap.captureId}); ${flNote}`,
  ].join('; ');
  return { t, runs, sources, notes, copied: runs.every(({ t: u }) => u.featureStatus.copied) };
}
function buildInferred(anchor, cardKey) {
  const card = pub.cards[cardKey]; const anc = pub.cards['rtx-5070-ti']; const f = {}; const aid = anchor.id;
  addPublicSpecs(f, card);
  const af = anchor.fields; const base = (k) => k.replace(/@.*$/, ''); const lt = {};
  // Kit 0.3.0 DOM scene renders (render.<scene>@<dpr>x...) are not inferred: their pixels follow the host's fonts, OS
  // text rasteriser, native theme and DPR more than the card, and no rule in phase0-plan.md section 3 covers them
  // (R-ARCH-INHERIT-PIXELS is for the in-page GPU scenes, whose pixels follow layers B and C).
  const isDomRender = (k) => /^render\.[^@]+@[0-9.]+x/.test(k);
  const domRenderCount = Object.keys(af).filter(isDomRender).length;
  for (const [k, v] of Object.entries(af)) {
    if (v.provenance !== 'measured') continue;
    if (isDomRender(k)) continue; // not inferred, see above
    const b = base(k); const extra = { backend: v.capture.backend, validFor: { browsers: v.validFor.browsers, os: ['windows-11'], backend: [v.capture.backend], driverBranch: 'r620' } };
    if (b === 'identity.webgl.unmaskedRenderer') {
      const devHex = '0x' + parseInt(card.pciDevice, 16).toString(16).toUpperCase().padStart(8, '0');
      inferredField(f, k, `ANGLE (NVIDIA, ${card.name} (${devHex}) Direct3D11 vs_5_0 ps_5_0, D3D11)`, 'R-RENDERER-TEMPLATE', 'A', [k, 'identity.pci'], aid, { ...extra, sources: [{ kind: 'source', repo: 'angle/angle', path: 'src/libANGLE/renderer/d3d/d3d11/Renderer11.cpp', revision: 'a7c669049dfa4981aa817c3132148d7e765645e2', lines: '2360-2374', checked: PILOT_GEN }, S['pci-ids']] });
    } else if (b === 'identity.driverVersion') {
      inferredField(f, k, v.value, 'R-DRIVER-ANCHOR', 'A', [k], aid, { ...extra, notes: 'GPUInfo driver_version for a profile of this card: the anchor\'s driver, which every other inferred field of this record also assumes. decisions.nonWebglRendererString carries it as its driver suffix' });
    } else if (b === 'decisions.nonWebglRendererString') {
      // ANGLE D3D11 non-WebGL GL_RENDERER: the WebGL template plus " D3D11-<driver version>". The suffix is this record's
      // identity.driverVersion (the anchor's driver, R-DRIVER-ANCHOR), so a profile built from the record is consistent.
      const devHex = '0x' + parseInt(card.pciDevice, 16).toString(16).toUpperCase().padStart(8, '0');
      const dv = af[`identity.driverVersion${k.slice(b.length)}`]?.value ?? af['identity.driverVersion']?.value;
      if (!dv || !RENDERER_DRIVER_SUFFIX.test(v.value)) throw new Error(`${aid} ${k}: no driver version or no D3D11 driver suffix to template`);
      inferredField(f, k, `ANGLE (NVIDIA, ${card.name} (${devHex}) Direct3D11 vs_5_0 ps_5_0, D3D11-${dv})`, 'R-RENDERER-TEMPLATE', 'C', [k, 'identity.driverVersion', 'identity.pci'], aid, { ...extra, notes: `ANGLE D3D11 GL_RENDERER template for a non-WebGL context, filled with the pci.ids marketing name, the PCI device id and the driver suffix D3D11-${dv} (this record's identity.driverVersion)` });
    } else if (/^(webgl[12]\.|identity\.webgl\.)/.test(b)) inferredField(f, k, v.value, 'R-ARCH-INHERIT-D3D11CAPS', 'A', [k], aid, extra);
    else if (/^webgpu\.(wgslLanguageFeatures|preferredCanvasFormat)$/.test(b)) inferredField(f, k, v.value, 'R-BROWSER-CONST', 'A', [k], aid, extra);
    else if (/^webgpu\.limits\.(maxBufferSize|maxStorageBufferBindingSize)$/.test(b)) inferredField(f, k, v.value, 'R-ARCH-INHERIT-WEBGPU-MEMLIMIT', 'A', [k], aid, extra);
    else if (/^webgpu\.(limits|features|compatibilityAdapter|powerPreference|formatCaps)/.test(b)) inferredField(f, k, v.value, 'R-ARCH-INHERIT-WEBGPU', 'A', [k], aid, extra);
    else if (b === 'webgpu.adapterInfo.vendorArchitecture.observed') continue; // public mapping already present
    else if (b.startsWith('webgpu.adapterInfo.')) inferredField(f, k, v.value, 'R-ARCH-INHERIT', 'A', [k], aid, extra);
    else if (b.startsWith('numerics.')) inferredField(f, k, v.value, 'R-ARCH-INHERIT-NUMERIC', 'B', [k], aid, extra);
    else if (b.startsWith('raster.')) inferredField(f, k, v.value, 'R-ARCH-INHERIT-NUMERIC', 'B', [k], aid, { ...extra, notes: 'layer B rasteriser / output-merger probe (MSAA sample positions, blend and conversion rounding): fixed-function behaviour of the same architecture, driver branch and backend as the anchor' });
    else if (b.startsWith('render.')) inferredField(f, k, v.value, 'R-ARCH-INHERIT-PIXELS', 'render', [k], aid, extra);
    else if (b.startsWith('decisions.')) {
      const sfx = k.slice(b.length); const x = (lt[sfx] ??= gpuListTransfer(anchor, card, sfx));
      const common = { ...extra, sources: x.sources, confidence: x.t.confidence };
      if (b === 'decisions.driverBugWorkarounds') inferredField(f, k, x.t.workarounds, 'R-GPULIST-EVAL', 'C', [k], aid, { ...common, notes: x.notes });
      // feature status, Skia backend and GL implementation follow the blocklist effects and vendor-dependent code paths:
      // copied from the anchor only when those are identical for the target
      else if (x.copied) inferredField(f, k, v.value, 'R-GPULIST-EVAL', 'C', [k], aid, { ...common, notes: `copied from the anchor: blocklist effects and vendor-dependent code paths are identical for the target. ${x.notes}` });
      else inferredField(f, k, null, 'R-GPULIST-EVAL', 'C', [k], aid, { ...common, status: 'needs-probe', notes: `not copied: the target's blocklist effects or vendor-dependent code paths differ from the anchor's or are conditional (${JSON.stringify(x.t.featureStatus.effects ?? {})}). ${x.notes}` });
    } else if (/^perf\..*\.distribution$/.test(b)) continue; // the anchor's measurement statistics say nothing about the target card
    else if (b.startsWith('perf.')) {
      const ci = af[`${k}.distribution`]?.value?.ci95; const ciNote = ci ? `anchor 95% CI of the median [${ci.join(', ')}] ${v.unit} is the anchor's measurement interval, not a prediction interval for this card` : '';
      const ratio = { 'perf.webgpu.fmaChainGflops': ['fp32Tflops'], 'perf.webgpu.copyBandwidthGBs': ['memoryBandwidthGBs'], 'perf.webgl.blendFillGpixs': ['pixelFillGpixs'] }[b];
      if (ratio) { const r = card[ratio[0]] / anc[ratio[0]]; inferredField(f, k, +(v.value * r).toFixed(3), 'R-PERF-SCALE', 'D', [k, `spec.${ratio[0]}`], aid, { ...extra, unit: v.unit, notes: `anchor ${v.value} ${v.unit} x (${card[ratio[0]]} / ${anc[ratio[0]]}) = x${r.toFixed(3)}; spec figure from ${pub.fieldSources[ratio[0]].join(', ')}${ciNote ? `; ${ciNote}` : ''}` }); }
      else inferredField(f, k, v.value, 'R-PERF-HOST-BOUND', 'D', [k], aid, { ...extra, unit: v.unit, ...(ciNote ? { notes: ciNote } : {}) });
    } else if (b === 'media.decodingInfo' || b === 'media.encodingInfo') inferredField(f, k, v.value, 'R-VIDEO-HOSTDEP', 'E', [k, 'spec.nvdecGen', 'spec.nvencGen'], aid, extra);
    else if (b.startsWith('media.')) inferredField(f, k, v.value, 'R-VIDEO-GEN', 'E', [k, 'spec.nvdecGen', 'spec.nvencGen'], aid, extra);
    // native.* measurements are host-specific and are not inferred
  }
  return record({
    id: `gpurec-nvidia-${cardKey}-inferred-from-rtx-5070-ti`, card, recordClass: 'inferred', anchor: aid,
    label: { reference: false, text: `INFERRED, not measured: ${card.name} values derived from the ${anc.name} ${anchor.recordClass === 'measured-reference' ? 'measured-reference' : 'pilot'} record ${aid} and public data (convergent inference, phase0-plan.md section 3). No capture of this card exists.${domRenderCount ? ` The anchor's ${domRenderCount} DOM scene render fields (render.<scene>@<dpr>x) are not inferred: no inference rule covers host-font and native-theme dependent pixels.` : ''}` },
    fields: f, sources: [anchorSource(aid), S['pci-ids'], S['dawn-gpu-info'], S['nvidia-compare'], S['wikipedia-rtx50'], S['nv-codec-matrix']],
  });
}
function record({ id, card, recordClass, anchor, label, fields, sources }) {
  const sorted = Object.fromEntries(Object.keys(fields).sort().map((k) => [k, fields[k]]));
  const summary = { measured: 0, public: 0, inferred: 0, byLayer: {} };
  for (const v of Object.values(sorted)) { summary[v.provenance]++; summary.byLayer[v.layer] = summary.byLayer[v.layer] ?? { measured: 0, public: 0, inferred: 0 }; summary.byLayer[v.layer][v.provenance]++; }
  return {
    kind: 'gpu-dataset-record', id,
    subject: { name: card.name, pciVendor: '0x10de', pciDevice: card.pciDevice, ...(card.pciDeviceAlternates ? { pciDeviceAlternates: card.pciDeviceAlternates } : {}), die: card.die, family: { id: 'nvidia-blackwell', vendor: 'nvidia', architecture: 'blackwell' }, formFactor: 'desktop' },
    recordClass, label, ...(anchor ? { anchor } : {}),
    context: { browsers: SET.contextBrowsers, os: ['windows-11-26300'], backends: { webgl: 'd3d11 (ANGLE)', webgpu: 'd3d12 (Dawn)' }, driverBranch: 'r620 (621.47 = 32.0.16.2147)' },
    fields: sorted, summary,
    licence: 'devicelab dataset licence (owner decision: CC0-1.0 or CDLA-Permissive-2.0); spec facts cite NVIDIA and Wikipedia (CC BY-SA 4.0) pages',
    attribution: ['PCI ID Repository (GPL-2.0-or-later OR BSD-3-Clause)', 'Dawn gpu_info.json (BSD-3-Clause)', 'Wikipedia "GeForce RTX 50 series" (CC BY-SA 4.0)'],
    sources, review: 'draft',
  };
}

// Pilot context; browsers of kit 0.2.0 captures are appended when they are not already listed.
const pilotBrowsers = (cs) => [...new Set(['edge-159.0.4402.72', 'chrome-158.0.8127.109', 'brave-159.1.101.67', ...cs.filter((c) => !isV01(c) || !c.browserCapture).map((c) => `${c.metadata.browser.name}-${c.metadata.browser.version}`).sort()])];
const kitRev = (cs, gen) => `kit-${[...new Set(cs.map((c) => c.kit.version))].sort().join('+')}+captures-${gen}`;
const header = (cs, gen) => ({ $schema: '../../schemas/gpu-dataset-record.schema.json', collector: 'gpu-dataset/build-records', revision: kitRev(cs, gen), generated: gen, inferenceRules: 'research/gpu-dataset/phase0-plan.md#3-inference-rules' });

// Reference set: label.reference captures only, Brave excluded (farbling, see the header comment).
const refAll = REFDIR ? readCaps(REFDIR).filter((c) => c.label?.reference === true) : [];
const refSet = refAll.some((c) => c.metadata.browser.name !== 'brave' && c.browserCapture) ? (() => {
  const used = refAll.filter((c) => c.metadata.browser.name !== 'brave');
  const gen = used.map((c) => c.metadata.capturedAt.slice(0, 10)).sort().at(-1);
  return { reference: true, allCaps: used, excluded: refAll.filter((c) => c.metadata.browser.name === 'brave'), rel: relOf(REFDIR), file: REF_FILE, gen,
    contextBrowsers: [...new Set(used.map((c) => `${c.metadata.browser.name}-${c.metadata.browser.version}`))].sort() };
})() : null;
const pilotAll = readCaps(CAPDIR);
const pilotSet = { reference: false, allCaps: pilotAll, excluded: [], rel: relOf(CAPDIR), file: PILOT_FILE, gen: PILOT_GEN, contextBrowsers: pilotBrowsers(pilotAll), supersededBy: refSet ? REF_ID : undefined };

useSet(pilotSet);
const pilot = buildMeasured();
const files = []; // [relPath, header, records]
if (refSet) {
  useSet(refSet);
  const ref = buildMeasured();
  const inferred = ['rtx-5080', 'rtx-5070', 'rtx-5060-ti'].map((k) => buildInferred(ref, k));
  files.push([PILOT_FILE, header(pilotAll, PILOT_GEN), [pilot]], [REF_FILE, header(refSet.allCaps, refSet.gen), [ref, ...inferred]]);
} else {
  const inferred = ['rtx-5080', 'rtx-5070', 'rtx-5060-ti'].map((k) => buildInferred(pilot, k));
  files.push([PILOT_FILE, header(pilotAll, PILOT_GEN), [pilot, ...inferred]]);
}
if (OUT) {
  const out = path.resolve(OUT); const recs = files.flatMap((x) => x[2]);
  writeFileSync(out, stableStringify({ ...files.at(-1)[1], records: recs })); console.log('wrote', out);
} else for (const [rel, h, recs] of files) console.log('wrote', await writeRecords(rel, h, recs));
for (const r of files.flatMap((x) => x[2])) console.log(r.id, r.recordClass, JSON.stringify({ measured: r.summary.measured, public: r.summary.public, inferred: r.summary.inferred }));
