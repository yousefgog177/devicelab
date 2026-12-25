// Builds the "gpu" slice of a profile.devicelab.json from a GPU dataset record,
// in the shape gpu::DeviceLabGpuProfile::FromJson() expects (patch 0001).
//
//   node research/gpu-dataset/chromium-patches/make-profile.mjs \
//     --records research/gpu-dataset/records/nvidia-blackwell-pilot.json \
//     --id gpurec-nvidia-rtx-5070-ti-pilot-dev-win11 \
//     [--min-confidence 0.5] [--out profile.devicelab.json]
//
// Only the keys the hooks read are written (same list as kForwardedPrefixes in
// gpu/config/devicelab_gpu_profile.cc, patch 0001). webgl1.params.* are kept
// only where webgl2.params.* has no value. Values are the records' plain field
// values. Fields below --min-confidence are dropped (the hook then keeps
// the host's value), and the dropped paths are listed on stderr.
//
// decisions.driverBugWorkarounds (measured for the anchor card, inferred via
// R-GPULIST-EVAL for others) is read for reporting only (patch 0009): the
// browser leaves a "disabled_webgl_extension_<name>" entry for an extension
// the profile hides out of chrome://gpu / SystemInfo.getInfo unless this list
// has it. Chromium's own lists still decide which workarounds are applied.
//
// identity.driverVersion (GPUInfo driver_version) is written for every
// profile. It is a dataset field (build-records.mjs): measured for the anchor
// card, inferred (R-DRIVER-ANCHOR: the anchor's driver) for inferred cards.
// Records built before that field existed fall back to the driver version in
// the capture block of the measured decisions.nonWebglRendererString, then to
// that string's " D3D11-<version>" suffix. identity.driverVersion and
// decisions.nonWebglRendererString are kept or dropped together, and the
// string's driver suffix must equal identity.driverVersion; otherwise GPUInfo
// and GL_RENDERER would name different drivers.
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const recordsPath = opt('--records');
const id = opt('--id');
const minConfidence = Number(opt('--min-confidence', '0'));
const out = opt('--out');
if (!recordsPath || !id) {
  console.error('usage: make-profile.mjs --records <file> --id <record id> [--min-confidence n] [--out file]');
  process.exit(2);
}

const file = JSON.parse(readFileSync(recordsPath, 'utf8'));
const record = file.records.find((r) => r.id === id);
if (!record) { console.error(`record ${id} not found`); process.exit(1); }

const PREFIXES = [
  'identity.', 'decisions.nonWebglRendererString', 'decisions.driverBugWorkarounds',
  'webgl1.extensions', 'webgl2.extensions',
  'webgl1.params.', 'webgl2.params.', 'webgl2.precision', 'webgl2.renderbufferSampleCounts',
  'webgpu.adapterInfo.', 'webgpu.limits.', 'webgpu.features', 'media.hwDecode',
];
const SKIP = new Set(['webgpu.adapterInfo.vendorArchitecture.observed', 'identity.webgl.maskedVendorRenderer']);
const fields = {};
const dropped = [];
for (const [path, field] of Object.entries(record.fields)) {
  if (!PREFIXES.some((p) => path.startsWith(p)) || SKIP.has(path)) continue;
  if (path.startsWith('webgl1.params.') && record.fields[path.replace('webgl1.', 'webgl2.')]) continue;
  if ((field.confidence?.score ?? 0) < minConfidence) { dropped.push(path); continue; }
  fields[path] = field.value;
}
const DRIVER = 'identity.driverVersion';
const RENDERER = 'decisions.nonWebglRendererString';
const suffixOf = (s) => / D3D11-([0-9.]+)\)$/.exec(s ?? '')?.[1] ?? null;
let driverSource = 'record field identity.driverVersion';
if (!(DRIVER in record.fields) && !dropped.includes(DRIVER)) {
  const r = record.fields[RENDERER];
  const dv = (r?.provenance === 'measured' ? r.capture?.driverVersion : null) ?? suffixOf(r?.value);
  if (dv && !dropped.includes(RENDERER)) {
    fields[DRIVER] = dv;
    driverSource = r?.provenance === 'measured' && r.capture?.driverVersion ? `capture block of ${RENDERER} (record has no ${DRIVER} field)` : `driver suffix of ${RENDERER} (record has no ${DRIVER} field)`;
  }
}
// keep the pair together
for (const [a, b] of [[DRIVER, RENDERER], [RENDERER, DRIVER]]) {
  if (dropped.includes(a) && b in fields) { delete fields[b]; dropped.push(`${b} (with ${a})`); }
}
if (!(DRIVER in fields)) {
  console.error(`warning: no ${DRIVER} for ${id}${dropped.some((p) => p.startsWith(DRIVER)) ? ' (dropped by --min-confidence)' : ''}; the hook keeps the host driver version`);
} else if (RENDERER in fields) {
  const sfx = suffixOf(fields[RENDERER]);
  if (sfx && sfx !== fields[DRIVER]) { console.error(`error: ${RENDERER} driver suffix ${sfx} differs from ${DRIVER} ${fields[DRIVER]}`); process.exit(1); }
}

// "d3d11 (ANGLE)" -> "d3d11", "d3d12 (Dawn)" -> "d3d12"
const backend = (s) => (s || '').split(/\s/)[0].toLowerCase();
const sortedFields = Object.fromEntries(Object.keys(fields).sort().map((k) => [k, fields[k]]));
const profile = {
  devicelabProfile: 1,
  gpu: {
    record: record.id,
    backends: { webgl: backend(record.context.backends.webgl), webgpu: backend(record.context.backends.webgpu) },
    fields: sortedFields,
  },
};
const text = JSON.stringify(profile, null, 2) + '\n';
if (out) writeFileSync(out, text); else process.stdout.write(text);
if (dropped.length) console.error(`dropped (confidence < ${minConfidence}): ${dropped.join(', ')}`);
const encoded = Buffer.from(JSON.stringify({ backends: profile.gpu.backends, fields })).toString('base64');
console.error(`${Object.keys(fields).length} fields; ${DRIVER in fields ? `${DRIVER} ${fields[DRIVER]} from ${driverSource}` : `no ${DRIVER}`}; --devicelab-gpu-profile value would be ~${encoded.length} chars`);
