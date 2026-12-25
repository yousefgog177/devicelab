// webgpu-tiers: extracts Dawn's adapter limit tiers (src/dawn/native/Limits.cpp) and the GPU
// architecture table (src/dawn/gpu_info.json) at the dawn_revision in Chromium's DEPS for the pinned
// Chrome tag, plus the Chromium switch that turns tiering on. Resolves each M1 GPU subject to the
// GPUAdapterInfo vendor/architecture strings Dawn would report.
// Output: research/hardware/webgpu-tiers.json
// Usage: node tools/collectors/webgpu-tiers/index.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCached, raw, googlesource, writeRecords } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const pins = JSON.parse(await readFile(path.join(root, 'research', 'pins.json'), 'utf8'));
const subjects = JSON.parse(await readFile(path.join(here, '..', 'gpu-lists', 'subjects.json'), 'utf8'));
const CR = pins.browsers.chrome.sourceTag;
const CHECKED = '2026-12-20';

const deps = await fetchCached('webgpu-tiers', CR, raw('chromium/chromium', CR, 'DEPS'), 'DEPS');
const DAWN = /'dawn_revision':\s*'([0-9a-f]{40})'/.exec(deps)[1];
const depsLine = deps.split('\n').findIndex((l) => l.includes("'dawn_revision'")) + 1;
// The GitHub mirror of Dawn lags; dawn.googlesource.com serves the pinned commit (base64).
const dawn = async (p) => fetchCached('webgpu-tiers', DAWN, googlesource('dawn', DAWN, p).replace('chromium.googlesource.com/dawn/', 'dawn.googlesource.com/dawn/'), p, { base64: true });
const limitsCpp = await dawn('src/dawn/native/Limits.cpp');
const adapterCpp = await dawn('src/dawn/native/Adapter.cpp');
const gpuInfo = JSON.parse(await dawn('src/dawn/gpu_info.json'));
const generator = await dawn('generator/dawn_gpu_info_generator.py');
const decoder = await fetchCached('webgpu-tiers', CR, raw('chromium/chromium', CR, 'gpu/command_buffer/service/webgpu_decoder_impl.cc'), 'webgpu_decoder_impl.cc');

const lineOf = (t, needle) => { const i = t.split('\n').findIndex((l) => l.includes(needle)); if (i < 0) throw new Error(`anchor missing: ${needle}`); return i + 1; };
const dsrc = (p, lines) => ({ kind: 'source', repo: 'dawn', path: p, revision: DAWN, ...(lines ? { lines } : {}), checked: CHECKED });
const csrc = (p, lines) => ({ kind: 'source', repo: 'chromium/src', path: p, revision: CR, ...(lines ? { lines } : {}), checked: CHECKED });

// Parse "#define LIMITS_<GROUP>(X)" blocks and their X(scope, class, name, tier values...) rows.
const MiB = 1024 * 1024, GiB = 1024 * MiB;
const evalExpr = (s) => {
  const t = s.trim().replace(/\bMiB\b/g, String(MiB)).replace(/\bGiB\b/g, String(GiB));
  if (!/^[\d\s*+\-()]+$/.test(t)) return { symbolic: s.trim() };
  return Function(`"use strict";return (${t});`)();
};
const lines = limitsCpp.split('\n');
const groups = {};
let current = null;
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  const d = /^#define (LIMITS_[A-Z_]+)\(X\)/.exec(l);
  if (d && !['LIMITS_EACH_GROUP', 'LIMITS'].includes(d[1])) { current = { group: d[1], line: i + 1, header: null, limits: [] }; groups[d[1]] = current; continue; }
  if (current && /^\s*\/\/\s+compat/.test(lines[i - 1] ?? '') && !current.header) current.header = lines[i - 1].replace(/^\s*\/\//, '').trim().split(/\s+/);
  const x = /^\s*X\(\s*(v1|compat)\s*,\s*(Maximum|Alignment)\s*,\s*(\w+)\s*,(.*)\)\s*\\?\s*$/.exec(l);
  if (current && x) {
    const values = x[4].split(',').map(evalExpr);
    current.limits.push({ scope: x[1], class: x[2], name: x[3], values, line: i + 1 });
  } else if (current && l.trim() && !l.trim().startsWith('//') && !x) current = /\\\s*$/.test(l) ? current : null;
}
// Tier labels: the comment row above each group names compat, tier0, tier1, ...
for (const g of Object.values(groups)) {
  const n = g.limits[0]?.values.length ?? 0;
  g.tierLabels = Array.from({ length: n }, (_, i) => (i === 0 ? 'compat' : `tier${i - 1}`));
  delete g.header;
}
const groupList = Object.values(groups).filter((g) => g.limits.length);
if (groupList.length < 8) throw new Error(`parsed only ${groupList.length} limit groups`);

// GPUAdapterInfo strings: architecture names go through Name.js_enum_case() in the generator.
const jsEnumCase = (name) => { const ch = name.split(' '); let r = ch[0].toLowerCase(); for (const c of ch.slice(1)) { if (!/\d$/.test(r)) r += '-'; r += c.toLowerCase(); } return r; };
if (!generator.includes('def js_enum_case(self):')) throw new Error('js_enum_case moved');
function archFor(vendorHex, deviceHex) {
  const vendorName = Object.keys(gpuInfo.vendors).find((k) => gpuInfo.vendors[k].id?.toLowerCase() === vendorHex.toLowerCase());
  const v = gpuInfo.vendors[vendorName];
  const dev = parseInt(deviceHex, 16);
  for (const set of v.devices ?? []) {
    const mask = parseInt(set.mask, 16);
    for (const [arch, ids] of Object.entries(set.architecture ?? {})) if (ids.some((id) => (dev & mask) === (parseInt(id, 16) & mask) && parseInt(id, 16) === (parseInt(id, 16) & mask))) return { vendorName, architecture: arch };
  }
  return { vendorName, architecture: null };
}

const records = [];
for (const g of groupList) {
  records.push({
    kind: 'limit-group', group: g.group, tiers: g.tierLabels,
    limits: g.limits.map((l) => ({ name: l.name, scope: l.scope, class: l.class, values: Object.fromEntries(g.tierLabels.map((t, i) => [t, l.values[i]])) })),
    sources: [dsrc('src/dawn/native/Limits.cpp', `${g.line}-${g.limits.at(-1).line}`)], review: 'draft',
  });
}
const applyLine = lineOf(limitsCpp, 'void ApplyLimitTiers(CombinedLimits* limits) {');
const updLine = lineOf(adapterCpp, 'void AdapterBase::UpdateLimits() {');
const decLine = lineOf(decoder, 'tiered_adapter_limits_ = !std::ranges::contains(require_disabled_toggles_,');
records.push({
  kind: 'tiering-rule',
  rule: 'For each limit group, Dawn walks tiers from the highest down and picks the highest tier whose every value the adapter meets or beats (Maximum: >=, Alignment: <=); every limit in the group is then clamped to that tier value. NormalizeLimits runs afterwards (for example keeping maxStorageBufferBindingSize <= maxBufferSize). Chromium enables tiering for every adapter unless the "tiered_adapter_limits" toggle is explicitly disabled (enable-dawn-features / disable-dawn-features switches).',
  consequence: 'Web-exposed GPUSupportedLimits in Chromium take only the tier values listed in the limit-group records, so a profile\'s WebGPU limits are fully determined by which tier each group lands in for the GPU and backend; the harvest probe records the tier per group.',
  sources: [dsrc('src/dawn/native/Limits.cpp', `${applyLine}-${applyLine + 40}`), dsrc('src/dawn/native/Adapter.cpp', `${updLine}-${updLine + 13}`), csrc('gpu/command_buffer/service/webgpu_decoder_impl.cc', `${decLine - 2}-${decLine + 1}`), { kind: 'probe', run: 'research/notes/R3-probes/dev-host-edge159-angle-backends.json', host: 'dev-win11-local' }],
  review: 'draft',
});
for (const s of subjects.gpus) {
  const { vendorName, architecture } = archFor(s.vendor, s.device);
  const vendor = gpuInfo.vendors[vendorName];
  records.push({
    kind: 'adapter-info', gpu: s.id, vendor: s.vendor, device: s.device,
    dawnVendor: vendorName, dawnArchitecture: architecture,
    adapterInfo: { vendor: jsEnumCase(vendor.name_override ?? vendorName), architecture: architecture ? jsEnumCase(architecture) : '', device: '', description: '' },
    status: 'needs-probe', statusNote: 'vendor/architecture derived from gpu_info.json and the generator\'s js_enum_case; empty device/description observed on the dev host (Edge 159, ordinary session) and to be confirmed per GPU. Tier per limit group needs the harvest probe.',
    sources: [dsrc('src/dawn/gpu_info.json'), dsrc('generator/dawn_gpu_info_generator.py', `${lineOf(generator, 'def js_enum_case(self):')}-${lineOf(generator, 'def js_enum_case(self):') + 6}`)],
    review: 'draft',
  });
}
const out = await writeRecords('hardware/webgpu-tiers.json', {
  collector: 'webgpu-tiers', revision: `chromium ${CR}; dawn ${DAWN}`, generated: CHECKED, dawnRevision: DAWN,
  dawnRevisionSource: csrc('DEPS', String(depsLine)),
}, records);
console.log('wrote', out, 'groups', groupList.length);
for (const r of records.filter((r) => r.kind === 'adapter-info')) console.log(r.gpu, JSON.stringify(r.adapterInfo));
