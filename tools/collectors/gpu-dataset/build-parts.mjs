// build-parts: generates preview GPU part files (plans/03-profiles-and-data.md section 2 format) from the GPU dataset
// records, one per card: research/gpu-dataset/parts/gpu/<id>.json with kind, id, version, data and a provenance map
// from JSON paths to { record, field, provenance, confidence, method?, status?, validFor? }.
// - Every value in data is one record field (or one element of it); its provenance label is copied from the record
//   field unchanged, so inferred values stay inferred and public values stay public.
// - Carried: pci, identity (unmasked/masked WebGL strings per browser family and backend), webgl and webgl2 per
//   ANGLE backend, webgpu per browser family, decisions per backend, video (per browser where values differ), specs.
//   Not carried (counted in meta.counts.omittedFields): numerics, perf, render, native, raster, and the kit 0.2 format
//   tables webgl2.formatSupport and webgpu.formatCaps (the part schema has no slot for them; they stay in the record).
// - Output is stable JSON (sorted keys); version increments only when content changes, so re-runs are byte-identical.
// - Every part is validated against research/schemas/gpu-dataset-part.schema.json (ajv) plus checks the schema cannot
//   express (path coverage, label preservation). Exit code 1 on any failure.
// Usage (from tools/collectors/gpu-dataset/): node build-parts.mjs [--check]   (--check: validate, write nothing)
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { RESEARCH, ROOT, stableStringify } from '../lib/fetch-cached.mjs';

const CHECK_ONLY = process.argv.includes('--check');
const GENERATOR = 'tools/collectors/gpu-dataset/build-parts.mjs';
const REC_DIR = path.join(RESEARCH, 'gpu-dataset', 'records');
const OUT_DIR = path.join(RESEARCH, 'gpu-dataset', 'parts', 'gpu');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const load = async (p) => JSON.parse(await readFile(p, 'utf8'));

const FAMILY = { chrome: 'chromium', edge: 'chromium', brave: 'chromium', chromium: 'chromium', opera: 'chromium', firefox: 'gecko', safari: 'webkit' };
const BACKENDS = ['d3d11', 'd3d12', 'metal', 'vulkan', 'opengl', 'gles'];
// When two records describe the same card, the part is built from the strongest one.
const CLASS_RANK = { 'measured-reference': 0, 'measured-pilot': 1, 'community-accepted': 2, inferred: 3, 'community-submitted': 4 };

// A card listed in research/hardware/gpu.json (the M1 GPU set) keeps that file's id as its part id, so research and
// profiles name the same part (intel-iris-xe-tgl-gt2, intel-arc-graphics-mtl); other cards are named from the subject.
const HW_GPU_IDS = new Map(
  JSON.parse(await readFile(path.join(RESEARCH, 'hardware', 'gpu.json'), 'utf8')).records.map((r) => [`${r.pciVendor}:${r.pciDevice}`, r.gpu]),
);

function partId(subject) {
  const listed = HW_GPU_IDS.get(`${subject.pciVendor}:${subject.pciDevice}`);
  if (listed) return listed;
  return subject.name.toLowerCase().replace(/\bgeforce\b/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    + (subject.formFactor === 'laptop' ? '-laptop' : '');
}

function familyOf(field, rec, key) {
  const names = field.validFor?.browsers ?? rec.context.browsers;
  const fams = [...new Set(names.map((b) => FAMILY[b.split('-')[0]]))];
  if (fams.length !== 1 || !fams[0]) throw new Error(`${rec.id} ${key}: cannot pick one browser family from ${names}`);
  return fams[0];
}
function backendOf(field, rec, key, api) {
  const b = field.validFor?.backend ?? [rec.context.backends[api]?.split(' ')[0]];
  if (b.length !== 1 || !BACKENDS.includes(b[0])) throw new Error(`${rec.id} ${key}: cannot pick one backend from ${JSON.stringify(b)}`);
  return b[0];
}

// Map one record field to part data paths. Returns [] for fields that parts do not carry.
function mapField(key, field, rec) {
  const v = field.value;
  const [head, ...rest] = key.split('.');
  if (key === 'identity.pci') return [{ path: ['pci'], value: { vendor: v.vendor, device: v.device } }];
  if (head === 'identity' && rest[0] === 'webgl') {
    const base = ['identity', 'webgl', familyOf(field, rec, key), backendOf(field, rec, key, 'webgl')];
    if (rest[1] === 'maskedVendorRenderer') return [{ path: [...base, 'vendor'], value: v[0] }, { path: [...base, 'renderer'], value: v[1] }];
    return [{ path: [...base, rest[1]], value: v }];
  }
  if (key === 'webgl2.formatSupport' || key === 'webgpu.formatCaps') return []; // kit 0.2 format tables: no part-schema slot
  if (head === 'webgl1' || head === 'webgl2') {
    const base = [head === 'webgl1' ? 'webgl' : 'webgl2', backendOf(field, rec, key, 'webgl')];
    if (rest[0] === 'params') return [{ path: [...base, rest[1]], value: v }];
    if (rest[0] === 'version') return [{ path: [...base, 'version'], value: { version: v[0], shadingLanguageVersion: v[1] } }];
    return [{ path: [...base, rest[0]], value: v }];
  }
  if (head === 'webgpu') {
    if (key === 'webgpu.adapterInfo.vendorArchitecture.observed') return []; // diagnostic duplicate of adapterInfo.vendor/architecture
    return [{ path: ['webgpu', familyOf(field, rec, key), ...rest], value: v }];
  }
  if (head === 'decisions') return [{ path: ['decisions', backendOf(field, rec, key, 'webgl'), rest[0]], value: v }];
  if (head === 'media') {
    const [name, browsers] = rest.join('.').split('@');
    if (!browsers) return [{ path: ['video', name], value: v }];
    return browsers.split('+').map((b) => ({ path: ['video', name, b], value: v }));
  }
  if (head === 'spec') return [{ path: ['specs', rest.join('.')], value: v }];
  return [];
}

function setPath(obj, p, value, key) {
  let o = obj;
  for (const k of p.slice(0, -1)) { o[k] ??= {}; if (typeof o[k] !== 'object' || Array.isArray(o[k])) throw new Error(`path conflict at ${p.join('.')} (${key})`); o = o[k]; }
  if (p.at(-1) in o) throw new Error(`duplicate path data.${p.join('.')} (${key})`);
  o[p.at(-1)] = value;
}

function buildPart(rec, recFile, generated) {
  const data = {}, provenance = {}, omitted = {};
  for (const key of Object.keys(rec.fields).sort()) {
    const f = rec.fields[key];
    const mapped = mapField(key, f, rec);
    if (!mapped.length) { const pre = key.split('.')[0]; omitted[pre] = (omitted[pre] ?? 0) + 1; continue; }
    for (const { path: p, value } of mapped) {
      setPath(data, p, value, key);
      provenance[['data', ...p].join('.')] = {
        record: `${recFile}#${rec.id}`, field: key, provenance: f.provenance, confidence: f.confidence,
        ...(f.method ? { method: f.method } : {}), ...(f.status ? { status: f.status } : {}), ...(f.validFor ? { validFor: f.validFor } : {}),
      };
    }
  }
  const counts = { measured: 0, public: 0, inferred: 0 };
  for (const e of Object.values(provenance)) counts[e.provenance]++;
  const contentSha256 = createHash('sha256').update(stableStringify({ data, provenance })).digest('hex');
  return {
    kind: 'gpu', id: partId(rec.subject), data, provenance,
    meta: {
      status: 'preview', generator: GENERATOR, generated, recordFile: recFile, recordId: rec.id, recordClass: rec.recordClass,
      ...(rec.anchor ? { anchor: rec.anchor } : {}), reference: rec.label.reference, label: rec.label.text, name: rec.subject.name,
      ...(rec.subject.pciDeviceAlternates ? { pciDeviceAlternates: rec.subject.pciDeviceAlternates } : {}),
      context: rec.context, counts: { ...counts, omittedFields: omitted }, contentSha256,
      ...(rec.licence ? { licence: rec.licence } : {}), ...(rec.attribution ? { attribution: rec.attribution } : {}),
    },
  };
}

// Checks beyond the schema: provenance keys resolve to data paths, every data leaf is covered by itself or an
// ancestor, labels equal the source field's label, and parts from inferred records carry no measured value.
function extraChecks(part, rec) {
  const errs = [];
  const get = (p) => p.split('.').slice(1).reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), part.data);
  for (const [p, e] of Object.entries(part.provenance)) {
    if (get(p) === undefined) errs.push(`provenance key ${p} has no data`);
    const f = rec.fields[e.field];
    if (!f) errs.push(`${p}: field ${e.field} not in record`);
    else if (f.provenance !== e.provenance) errs.push(`${p}: label ${e.provenance} differs from record field label ${f.provenance}`);
  }
  const walk = (o, p) => {
    if (part.provenance[p]) return;
    if (o && typeof o === 'object' && !Array.isArray(o)) { for (const k of Object.keys(o)) walk(o[k], `${p}.${k}`); return; }
    errs.push(`data path ${p} has no provenance (itself or an ancestor)`);
  };
  walk(part.data, 'data');
  if (rec.recordClass === 'inferred' && part.meta.counts.measured) errs.push('inferred record produced measured provenance entries');
  return errs;
}

const S = path.join(RESEARCH, 'schemas');
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
ajv.addSchema(await load(path.join(S, 'common.schema.json')), 'common.schema.json');
ajv.addSchema(await load(path.join(S, 'gpu-dataset-record.schema.json')));
const partSchema = await load(path.join(S, 'gpu-dataset-part.schema.json'));
ajv.addSchema(partSchema);
const validatePart = ajv.getSchema(partSchema.$id);

// Pick one record per card.
const chosen = new Map();
for (const f of (await readdir(REC_DIR)).filter((x) => x.endsWith('.json')).sort()) {
  const doc = await load(path.join(REC_DIR, f));
  for (const rec of doc.records) {
    const id = partId(rec.subject);
    const prev = chosen.get(id);
    if (!prev || CLASS_RANK[rec.recordClass] < CLASS_RANK[prev.rec.recordClass]) chosen.set(id, { rec, recFile: rel(path.join(REC_DIR, f)), generated: doc.generated });
  }
}

let bad = 0;
if (!CHECK_ONLY) await mkdir(OUT_DIR, { recursive: true });
for (const [id, { rec, recFile, generated }] of [...chosen.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const built = buildPart(rec, recFile, generated);
  const out = path.join(OUT_DIR, `${id}.json`);
  const prev = existsSync(out) ? await load(out) : null;
  const same = prev && stableStringify({ ...prev, version: 0 }) === stableStringify({ ...built, version: 0 });
  const part = { ...built, version: prev ? (same ? prev.version : prev.version + 1) : 1 };
  const errs = [];
  if (!validatePart(part)) errs.push(...validatePart.errors.slice(0, 8).map((e) => `${e.instancePath} ${e.message} ${JSON.stringify(e.params)}`));
  errs.push(...extraChecks(part, rec));
  if (errs.length) { bad++; console.log(`FAIL ${id}\n  ${errs.join('\n  ')}`); continue; }
  const c = part.meta.counts;
  if (!CHECK_ONLY && !same) await writeFile(out, stableStringify(part));
  console.log(`${CHECK_ONLY ? 'ok  ' : same ? 'same' : 'wrote'} ${rel(out)} v${part.version} (${rec.recordClass}; measured ${c.measured}, public ${c.public}, inferred ${c.inferred}; omitted ${Object.entries(c.omittedFields).map(([k, n]) => `${k} ${n}`).join(', ')})`);
}
process.exit(bad ? 1 : 0);
