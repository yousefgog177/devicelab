// Composes the normalised GPU records (research/hardware/gpu.json) from the outputs of the pci-ids,
// gpu-lists, angle-strings and webgpu-tiers collectors. Run those four first.
// Values that need a real GPU (driver strings, WebGL parameters, the WebGPU tier per limit group)
// are recorded as { "status": "needs-probe", "probe": ... } and never guessed.
// Usage: node tools/collectors/gpu-lists/compose-gpu-records.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeRecords } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hw = path.join(here, '..', '..', '..', 'research', 'hardware');
const load = async (f) => JSON.parse(await readFile(path.join(hw, f), 'utf8'));
const [pci, lists, strings, tiers] = await Promise.all(['pci-ids.json', 'gpu-lists.json', 'angle-strings.json', 'webgpu-tiers.json'].map(load));
const subjects = JSON.parse(await readFile(path.join(here, 'subjects.json'), 'utf8'));
const CHECKED = '2026-12-20';
const devProbe = { kind: 'probe', run: 'research/notes/R3-probes/dev-host-edge159-angle-backends.json', host: 'dev-win11-local' };
const harvest = 'Harvest probe (tools/collectors/angle-strings/probe/probe.html extended with the full WebGL 1/2 parameter, extension and shader-precision dump and GPUSupportedLimits/features) on a reference host with this GPU, per M1 browser and backend';

const records = subjects.gpus.map((g) => {
  const p = pci.records.find((r) => r.subject === g.id);
  const s = strings.records.find((r) => r.kind === 'subject-strings' && r.gpu === g.id);
  const t = tiers.records.find((r) => r.kind === 'adapter-info' && r.gpu === g.id);
  const l = lists.records.filter((r) => r.subject.gpu === g.id);
  const gpuLists = Object.fromEntries(l.map((r) => [`${r.subject.os}/${r.subject.backend}`, {
    definite: r.matches.filter((m) => m.match === 'definite').map((m) => `${m.list}#${m.id}`),
    conditional: r.matches.filter((m) => m.match === 'conditional').map((m) => `${m.list}#${m.id}`),
    blocklistedFeaturesDefinite: r.summary.blocklistedFeaturesDefinite,
  }]));
  return {
    kind: 'gpu', gpu: g.id, role: g.role, assumed: true,
    pciVendor: g.vendor, pciDevice: g.device, pciName: p.name, vendorName: p.vendorName,
    intelSeries: l[0]?.subject.intelSeries === 'unknown' ? null : l[0]?.subject.intelSeries,
    os: g.os,
    unmasked: s.strings,
    webgpu: { adapterInfo: t.adapterInfo, dawnArchitecture: t.dawnArchitecture, limits: { status: 'needs-probe', note: 'Chromium reports tier values only (see webgpu-tiers.json); the tier per limit group depends on the adapter and backend', probe: harvest } },
    webgl: { status: 'needs-probe', probe: harvest, note: 'Backend matters: on the dev host (RTX 5070 Ti, Edge 159) MAX_TEXTURE_SIZE was 16384 on D3D11 and 32768 on Vulkan, so parameters are recorded per backend' },
    driver: { status: 'needs-probe', probe: 'Record the driver version and date from chrome://gpu and the OS (Windows: DXGI/WMI; Linux: GL_VERSION / Mesa version) on the reference host' },
    gpuLists,
    sources: [
      ...p.sources,
      ...(l[0]?.sources ?? []).slice(0, 2),
      ...s.sources.filter((x) => x.kind === 'source').slice(0, 2),
      ...t.sources.slice(0, 1),
      devProbe,
    ],
    review: 'draft',
  };
});
const out = await writeRecords('hardware/gpu.json', { collector: 'gpu-lists/compose-gpu-records', revision: `${lists.revision}; pci.ids ${pci.pciIdsVersion}; angle ${strings.angleRevision}; dawn ${tiers.dawnRevision}`, generated: CHECKED }, records);
console.log('wrote', out, records.length);
