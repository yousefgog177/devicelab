import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveProfile } from '@devicelab/profiles';
import type {
  CaptureInput,
  DatasetRecord,
  DatasetRecordsFile,
  GpuCompareProfile,
  GpuCompareReport,
  GpuFieldMeta,
} from '../src/index.js';
import { baseOf, gpuProfileFromResolved } from '../src/index.js';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const PROFILES_DIR = `${ROOT}profiles`;
export const CAPTURE_DIR = `${ROOT}research/gpu-dataset/pilot/captures/`;
export const REFERENCE_CAPTURE_DIR = `${ROOT}research/gpu-dataset/reference/captures/`;
/** The pilot record file: only the pilot RTX 5070 Ti record, kept as history (Edge .72 x3, Chrome 158, Brave 159, kit 0.1.0). */
export const PILOT_RECORDS_FILE = `${ROOT}research/gpu-dataset/records/nvidia-blackwell-pilot.json`;
/** The reference record file: the measured-reference RTX 5070 Ti record and the 5080/5070/5060 Ti records inferred from it. */
export const REFERENCE_RECORDS_FILE = `${ROOT}research/gpu-dataset/records/nvidia-blackwell-reference.json`;
export const RECORDS_FILES = [PILOT_RECORDS_FILE, REFERENCE_RECORDS_FILE] as const;
export const COMPARE_MJS = `${ROOT}tools/collectors/gpu-dataset/compare.mjs`;
export const AJV_DIR = `${ROOT}tools/collectors/node_modules/ajv`;
/**
 * make-profile.mjs output for the RTX 5070 Ti record, as it was before the project was renamed to devicelab
 * (`envbuildProfile` key); the kit 0.2.1 fixture capture was launched with exactly these bytes, so its SHA-256 matches.
 */
export const EXAMPLE_PROFILE_FILE = `${ROOT}research/gpu-dataset/chromium-patches/legacy/profile.example.envbuild.json`;
/**
 * Kit 0.2.1 capture (run-cdp.mjs --native, Edge 159 headless, --envbuild-profile=<EXAMPLE_PROFILE_FILE bytes>, stock
 * Edge, so the switch has no effect): carries metadata.host.gpu (native) and metadata.profile. Trimmed only of
 * sections compare.mjs never reads (layers.A.webgl2FormatSupport, layers.A.webgpuFormatCaps,
 * layers.B.msaaSamplePositions, layers.B.blendRounding).
 */
export const KIT021_CAPTURE_FILE = fileURLToPath(
  new URL('./fixtures/cap-kit021-edge159-profiled.json', import.meta.url),
);

/**
 * Kit 0.3.0 DOM scene capture (run-cdp.mjs --scenes, Edge 159, RTX 5070 Ti, hardware GPU path, no probe page so
 * browserCapture is null): research/gpu-dataset/reference/captures/cap-2026-12-25-nvidia-2c05-edge159-d3d11-scenes-042414.json
 * cut to 11 of its 78 renders.scenes entries (text-cjk and layout-zoom zoom-90 and svg-basic at 1x, 1.25x and 1.5x,
 * text-emoji@1x, images-scaling@1x), without fonts.probes, screenshot, details, timing, captureRecord, systemInfo and
 * native. Hashes, keys, pages and document fonts are unchanged.
 */
export const KIT030_SCENES_FILE = fileURLToPath(new URL('./fixtures/cap-kit030-edge159-scenes.json', import.meta.url));

export const PILOT_PROFILE = 'example-win11-edge-rtx5070ti-1440p';
/** Pilot record (pilot captures, kit 0.1.0); the example profile file and the kit 0.2.1 fixture name it. */
export const RTX_5070_TI_PILOT_RECORD = 'gpurec-nvidia-rtx-5070-ti-pilot-dev-win11';
/** Measured-reference record (Edge 159.0.4402.78 x3, kit 0.2.2, plus a DOM scenes capture); the profile parts name it. */
export const RTX_5070_TI_REFERENCE_RECORD = 'gpurec-nvidia-rtx-5070-ti-reference-win11';
export const RTX_5080_RECORD = 'gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti';

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

let refCapCache: CaptureInput[] | undefined;
/**
 * The three reference probe captures (RTX 5070 Ti, Edge 159.0.4402.78, kit 0.2.2), unprofiled stock Edge. The Brave
 * reference captures are browser-modified (not GPU facts) and the scenes capture has no probe page, so neither is here.
 */
export function referenceEdgeCaptures(): CaptureInput[] {
  refCapCache ??= readdirSync(REFERENCE_CAPTURE_DIR)
    .filter((f) => /-edge159-d3d11-\d+\.json$/.test(f))
    .sort()
    .map((f) => ({ doc: readJson(`${REFERENCE_CAPTURE_DIR}${f}`), file: `${REFERENCE_CAPTURE_DIR}${f}` }));
  return refCapCache.map((c) => ({ ...c, doc: structuredClone(c.doc) }));
}

let capCache: CaptureInput[] | undefined;
/** The five pilot captures (RTX 5070 Ti, Edge x3, Chrome 158, Brave 159), unprofiled stock browsers. */
export function pilotCaptures(): CaptureInput[] {
  capCache ??= readdirSync(CAPTURE_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ doc: readJson(`${CAPTURE_DIR}${f}`), file: `${CAPTURE_DIR}${f}` }));
  return capCache.map((c) => ({ ...c, doc: structuredClone(c.doc) }));
}

let kit021Cache: CaptureInput | undefined;
/** The kit 0.2.1 fixture capture (fresh copy). */
export function kit021Capture(): CaptureInput {
  kit021Cache ??= { doc: readJson(KIT021_CAPTURE_FILE), file: KIT021_CAPTURE_FILE };
  return { ...kit021Cache, doc: structuredClone(kit021Cache.doc) };
}

let kit030Cache: CaptureInput | undefined;
/** The kit 0.3.0 DOM scene fixture capture (fresh copy). */
export function kit030ScenesCapture(): CaptureInput {
  kit030Cache ??= { doc: readJson(KIT030_SCENES_FILE), file: KIT030_SCENES_FILE };
  return { ...kit030Cache, doc: structuredClone(kit030Cache.doc) };
}

/** The example profile file: parsed, and its text (for the SHA-256 the port cannot read itself). */
export function exampleProfile(): { profile: GpuCompareProfile; text: string } {
  const text = readFileSync(EXAMPLE_PROFILE_FILE, 'utf8');
  return { profile: JSON.parse(text) as GpuCompareProfile, text };
}

const recCache = new Map<string, DatasetRecordsFile>();
const recordsFile = (file: string): DatasetRecordsFile => {
  let r = recCache.get(file);
  if (!r) {
    r = readJson<DatasetRecordsFile>(file);
    recCache.set(file, r);
  }
  return r;
};
/** Every records file (pilot, reference). */
export const allRecordsFiles = (): DatasetRecordsFile[] => RECORDS_FILES.map(recordsFile);
/** The records file that holds the record `id`, searched across every records file. */
export function recordsWith(id: string): DatasetRecordsFile {
  const hits = RECORDS_FILES.filter((f) => recordsFile(f).records.some((r) => r.id === id));
  if (hits.length !== 1) throw new Error(`record ${id} is in ${hits.length} records files`);
  return recordsFile(hits[0] as string);
}
/** The record `id`, searched across every records file. */
export const recordById = (id: string): DatasetRecord =>
  recordsWith(id).records.find((r) => r.id === id) as DatasetRecord;
/** The records file of the pilot RTX 5070 Ti record. */
export const pilotRecords = (): DatasetRecordsFile => recordsWith(RTX_5070_TI_PILOT_RECORD);
/** The records file of the reference RTX 5070 Ti record (and the records inferred from it). */
export const referenceRecords = (): DatasetRecordsFile => recordsWith(RTX_5070_TI_REFERENCE_RECORD);

/**
 * The profile `base` (a resolved part) re-pointed at another measured record of the same card: the same field set,
 * each field expanded to the record's per-browser keys (`media.encodingInfo` -> `media.encodingInfo@edge`, ...),
 * with the record's values and provenance. Used to compare the pilot captures with the pilot record, now that the
 * parts carry the reference values.
 */
export function profileForRecord(base: GpuCompareProfile, recordId: string): GpuCompareProfile {
  const rec = recordById(recordId);
  const bases = new Set(Object.keys(base.gpu.fields).map(baseOf));
  const fields: Record<string, unknown> = {};
  const meta: Record<string, GpuFieldMeta> = {};
  for (const [p, f] of Object.entries(rec.fields)) {
    if (!bases.has(baseOf(p))) continue;
    fields[p] = structuredClone(f.value);
    meta[p] = { provenance: f.provenance, ...(f.confidence ? { confidence: f.confidence.score } : {}) } as GpuFieldMeta;
  }
  return { ...base, gpu: { ...base.gpu, record: recordId, fields, meta } } as GpuCompareProfile;
}

/** The example Edge profile with the given GPU part (`gpu/nvidia-rtx-5070-ti`, `gpu/nvidia-rtx-5080`). */
export async function gpuProfileFor(ref: string): Promise<GpuCompareProfile> {
  const res = await resolveProfile(PILOT_PROFILE, { repository: PROFILES_DIR, overrides: { gpu: { ref } } });
  return gpuProfileFromResolved(res);
}

interface CompareMjs {
  compareCaptures: (input: unknown) => GpuCompareReport;
  validateReport: (rep: unknown) => Promise<{ ok: boolean; errors: unknown[] }>;
  summarise: (rep: unknown) => string;
}

/** tools/collectors/gpu-dataset/compare.mjs, the reference implementation (read only), when present. */
export async function loadCompareMjs(): Promise<CompareMjs | null> {
  if (!existsSync(COMPARE_MJS)) return null;
  return (await import(pathToFileURL(COMPARE_MJS).href)) as CompareMjs;
}

/** The report as JSON would carry it (drops undefined members). */
export const asJson = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
