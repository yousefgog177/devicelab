// gpu-lists: extracts Chromium's GPU blocklist (software_rendering_list.json) and driver-bug
// workaround list (gpu_driver_bug_list.json) at the pinned tag, counts entries, and resolves which
// entries match each assumed M1 GPU subject (subjects.json) by vendor id, device id, Intel series or
// generation, OS type/version and ANGLE backend. Conditions that need runtime data (driver version,
// driver vendor, GL strings, machine model, multi-GPU style) make a match "conditional" with the
// open conditions listed, so the harvest probe can settle them.
// Matching is the shared port of gpu/config/gpu_control_list.cc in control-list.mjs (also used by
// tools/collectors/gpu-dataset/gpulist-eval.mjs).
// Usage: node tools/collectors/gpu-lists/index.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';
import { fromTexts, makeDecision, intelGpuSeriesType, buildGpuInfo } from './control-list.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pins = JSON.parse(await readFile(path.join(here, '..', '..', '..', 'research', 'pins.json'), 'utf8'));
const TAG = pins.browsers.chrome.sourceTag;
const REPO = 'chromium/chromium';
const CHECKED = '2026-12-20';
const subjects = JSON.parse(await readFile(path.join(here, 'subjects.json'), 'utf8'));

const files = {
  sw: 'gpu/config/software_rendering_list.json',
  bug: 'gpu/config/gpu_driver_bug_list.json',
  ctl: 'gpu/config/gpu_control_list.cc',
  util: 'gpu/config/gpu_util.cc',
  perf: 'gpu/config/device_perf_info.h',
};
const text = {};
for (const [k, p] of Object.entries(files)) text[k] = await fetchCached('gpu-lists', TAG, raw(REPO, TAG, p), p);

const src = (p, lines) => ({ kind: 'source', repo: 'chromium/src', path: p, revision: TAG, ...(lines ? { lines } : {}), checked: CHECKED });

// --- Matching: the shared GpuControlList port (control-list.mjs) checks its anchors against these sources and
// evaluates each subject. Runtime-only fields (driver version and vendor, GL strings, machine model, D3D11 feature
// level, multi-GPU style) are left unknown, so entries that read them come back conditional with open conditions.
const port = fromTexts(TAG, text);
const anchors = port.anchors;
const subjectInput = (gpu, osT, backend) => ({ vendorId: gpu.vendor, deviceId: gpu.device, os: osT.type, osVersion: osT.version, backend, gpuCount: 1 });

const lists = {
  'software-rendering-list': { file: files.sw, json: JSON.parse(text.sw) },
  'gpu-driver-bug-list': { file: files.bug, json: JSON.parse(text.bug) },
};
const counts = {};
for (const [name, l] of Object.entries(lists)) {
  const entries = l.json.entries;
  const byOs = {};
  for (const e of entries) { const t = e.os?.type ?? 'any'; byOs[t] = (byOs[t] ?? 0) + 1; }
  counts[name] = { entries: entries.length, byOs, maxId: Math.max(...entries.map((e) => e.id)) };
}

const records = [];
for (const gpu of subjects.gpus) {
  for (const osId of gpu.os) {
    const osT = subjects.osTargets[osId];
    for (const backend of osT.backends) {
      const matches = [];
      const { info } = buildGpuInfo(subjectInput(gpu, osT, backend));
      for (const [key, l] of Object.entries(port.lists)) {
        const d = makeDecision(l, info, { featureTypes: port.featureTypes });
        const byId = new Map(l.json.entries.map((e) => [e.id, e]));
        for (const [m, match] of [...d.applied.map((m) => [m, 'definite']), ...d.conditional.map((m) => [m, 'conditional'])]) {
          const e = byId.get(m.id);
          matches.push({
            list: l.name, id: e.id, description: e.description, match,
            ...(m.openConditions?.length ? { openConditions: m.openConditions } : {}),
            ...(m.openExceptions?.length ? { exceptionNotes: m.openExceptions } : {}),
            ...(e.features ? { features: e.features } : {}),
            ...(e.disabled_extensions ? { disabledExtensions: e.disabled_extensions } : {}),
            ...(e.disabled_webgl_extensions ? { disabledWebglExtensions: e.disabled_webgl_extensions } : {}),
            line: m.line,
          });
        }
      }
      matches.sort((a, b) => a.list.localeCompare(b.list) || a.id - b.id);
      const definite = matches.filter((m) => m.match === 'definite');
      const blockedFeatures = [...new Set(definite.filter((m) => m.list === 'software-rendering-list').flatMap((m) => m.features ?? []))].sort();
      records.push({
        subject: { gpu: gpu.id, vendor: gpu.vendor, device: gpu.device, os: osId, backend, intelSeries: intelGpuSeriesType(parseInt(gpu.vendor, 16), parseInt(gpu.device, 16)) },
        matches,
        summary: {
          definite: definite.length,
          conditional: matches.length - definite.length,
          blocklistedFeaturesDefinite: blockedFeatures,
          note: matches.length ? 'Conditional matches depend on driver version/vendor, GL strings or OS build revision; the harvest probe reads chrome://gpu "Driver Bug Workarounds" and "Problems Detected" to settle them.' : 'No entry matches this subject on static criteria.',
        },
        status: matches.some((m) => m.match === 'conditional') ? 'needs-probe' : 'resolved-static',
        sources: [src(files.sw), src(files.bug), src(files.ctl, `${anchors.conditionsContains}-${anchors.entryContains + 20}`), src(files.util, `${anchors.intelSeries}-${anchors.intelGeneration + 60}`)],
        review: 'draft',
      });
    }
  }
}

const out = await writeRecords('hardware/gpu-lists.json', {
  collector: 'gpu-lists', revision: TAG, generated: CHECKED,
  counts,
  method: 'Static evaluation of gpu_control_list.cc matching for single-GPU subjects; see tools/collectors/gpu-lists/index.mjs and control-list.mjs',
  sources: [src(files.sw), src(files.bug)],
}, records);
console.log('wrote', out, JSON.stringify(counts));
for (const r of records) console.log(r.subject.gpu, r.subject.os, r.subject.backend, 'definite', r.summary.definite, 'conditional', r.summary.conditional);
