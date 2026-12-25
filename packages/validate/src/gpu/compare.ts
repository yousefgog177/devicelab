/**
 * Capture-versus-profile comparison for the GPU layers, ported from tools/collectors/gpu-dataset/compare.mjs
 * (tool 0.1.0, with kit 0.2.1 capture support: host GPU from `metadata.host.gpu`, `metadata.profile` in the
 * profile-switch precondition) as a library. Same classification, gating and verdict semantics; the report validates against
 * research/schemas/gpu-dataset-compare.schema.json.
 *
 * Differences from compare.mjs (all additive or I/O-related):
 * - No file reads. File names are passed through (made relative to `rootDir` when it is given), and the profile's
 *   sha256 (`expected.profile.sha256` and the kit 0.2.1 `metadata.profile` check of the profile-switch precondition)
 *   is computed from `profileText` when the caller passes the file's text. compare.mjs computes both only when it
 *   is given a profile file name; the port needs `profileText` instead (`profileFile` alone gives no sha256).
 * - `profile.gpu.meta` (label and confidence per field, from the profile's own provenance) is used when no record
 *   field supplies them. compare.mjs ignores that key, so profile-only reports gain `provenance`/`confidence` and a
 *   correct `expected.inferredFields`.
 * - Layer D kit check: compare.mjs's CLI reads the kit version of the records' source captures; here the caller
 *   passes them as `sourceCaptureKits` (capture id -> kit version). Without it the check is skipped, as in the
 *   compare.mjs library.
 * - Scoring formulas (phase0-plan §3.4, identity study §19, COMPARE.md "Metrics and gating") are unchanged.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { byString, compact, display, lc, round, same, sha256 } from '../util.js';
import { evaluateEnforcement, planEnforcement } from './enforcement.js';
import { baseOf, compareValue, extract, IDENTITY_TEMPLATED, layerOf, scopeOf } from './fields.js';
import {
  type CaptureDoc,
  type CaptureHostGpu,
  type CaptureResult,
  type DatasetRecord,
  type DatasetRecordField,
  type DatasetRecordsFile,
  FIELD_STATUSES,
  type FieldResult,
  type FieldStatus,
  GPU_LAYERS,
  type GpuCompareProfile,
  type GpuCompareReport,
  type GpuId,
  type GpuLayer,
  type LayerScore,
  type LayerScores,
  type Precondition,
  type ProvenanceLabel,
  type StatusCounts,
  type Verdict,
} from './types.js';

/** compare.mjs version this port follows. */
export const COMPARE_TOOL_VERSION = '0.1.0';
export const DEFAULT_PERF_TOLERANCE = 0.15;

// ---------------------------------------------------------------------------------------------------------------
// expected set
// ---------------------------------------------------------------------------------------------------------------

export interface ExpectedField {
  value: unknown;
  scope: 'profile' | 'record';
  layer: GpuLayer;
  provenance?: ProvenanceLabel;
  confidence?: number;
  recordField?: DatasetRecordField;
  profileDiffersFromRecord?: boolean;
}

export interface ExpectedSet {
  fields: Map<string, ExpectedField>;
  record: DatasetRecord | null;
  recordIdRequested: string | null;
  dropped: string[];
}

export interface BuildExpectedInput {
  profile?: GpuCompareProfile | undefined;
  records?: DatasetRecordsFile | undefined;
  recordId?: string | undefined;
  profileOnly?: boolean;
  minConfidence?: number;
}

/** The expected value set: the profile's fields (scope `profile`), plus the remaining fields of its record. */
export function buildExpected({
  profile,
  records,
  recordId,
  profileOnly = false,
  minConfidence = 0,
}: BuildExpectedInput): ExpectedSet {
  const fields = new Map<string, ExpectedField>();
  const dropped: string[] = [];
  const recId = recordId ?? profile?.gpu?.record ?? undefined;
  const record = recId && records ? (records.records.find((r) => r.id === recId) ?? null) : null;
  if (recordId && !record) throw new Error(`record ${recordId} not found in records file`);
  if (profile) {
    for (const [p, v] of Object.entries(profile.gpu?.fields ?? {})) {
      const rf = record?.fields?.[p];
      const pm = profile.gpu.meta?.[p];
      fields.set(p, {
        value: v,
        scope: 'profile' as const,
        layer: rf?.layer ?? layerOf(p),
        ...compact({
          provenance: rf ? rf.provenance : pm?.provenance,
          confidence: rf ? rf.confidence?.score : pm?.confidence,
          recordField: rf,
          profileDiffersFromRecord: rf ? !same(rf.value, v) : undefined,
        }),
      });
    }
  }
  if (record && !(profile && profileOnly)) {
    for (const [p, f] of Object.entries(record.fields)) {
      if (fields.has(p)) continue;
      if ((f.confidence?.score ?? 0) < minConfidence) {
        dropped.push(p);
        continue;
      }
      fields.set(p, {
        value: f.value,
        scope: 'record' as const,
        layer: f.layer ?? layerOf(p),
        recordField: f,
        ...compact({ provenance: f.provenance, confidence: f.confidence?.score }),
      });
    }
  }
  return { fields, record, recordIdRequested: recId ?? null, dropped: dropped.sort() };
}

/** Kit version of a capture (compare.mjs `kitOf`). */
const kitOf = (c: CaptureDoc | undefined): string | null => c?.browserCapture?.kitVersion ?? c?.kit?.version ?? null;

/**
 * Kit versions of the captures an expected layer D value was measured from: the record field's `capture.captureIds`,
 * or for an inferred field the same for each `perf.*` entry of its basis (`<record id>#<path>`). null when any is
 * unknown (compare.mjs `expectedKits`).
 */
export function expectedKits(
  recordField: DatasetRecordField | undefined,
  records: DatasetRecordsFile | undefined,
  sourceCaptureKits: Readonly<Record<string, string>> | undefined,
  depth = 0,
): string[] | null {
  if (!recordField || !sourceCaptureKits || depth > 4) return null;
  const ids = recordField.capture?.captureIds;
  if (Array.isArray(ids) && ids.length) {
    const kits = ids.map((id) => sourceCaptureKits[id]);
    return kits.every((k): k is string => typeof k === 'string') ? [...new Set(kits)].sort() : null;
  }
  const refs = (recordField.basis ?? []).map((x) => String(x).split('#')).filter(([, p]) => p?.startsWith('perf.')) as [
    string,
    string,
  ][];
  if (!refs.length) return null;
  const out = new Set<string>();
  for (const [rid, p] of refs) {
    const kits = expectedKits(
      records?.records?.find((r) => r.id === rid)?.fields?.[p],
      records,
      sourceCaptureKits,
      depth + 1,
    );
    if (!kits) return null;
    for (const k of kits) out.add(k);
  }
  return [...out].sort();
}

// ---------------------------------------------------------------------------------------------------------------
// GPU identity of profile and host
// ---------------------------------------------------------------------------------------------------------------

export function parseGpuArg(s: string | undefined): { vendor: string; device: string } | null {
  const m = /^(0x[0-9a-f]{4}):(0x[0-9a-f]{4})$/i.exec(s ?? '');
  return m?.[1] && m[2] ? { vendor: m[1].toLowerCase(), device: m[2].toLowerCase() } : null;
}

function lookupRecordBy(
  records: DatasetRecordsFile | undefined,
  { device, name }: { device?: string | null | undefined; name?: string | undefined },
): DatasetRecord | null {
  return (
    records?.records?.find(
      (r) =>
        (device &&
          (lc(r.subject.pciDevice) === device || (r.subject.pciDeviceAlternates ?? []).map(lc).includes(device))) ||
        (name && r.subject.name === name),
    ) ?? null
  );
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const pciOf = (v: unknown): { vendor?: string; device?: string; alternates?: string[] } => {
  if (typeof v !== 'object' || v === null) return {};
  const o = v as Record<string, unknown>;
  return compact({
    vendor: str(o.vendor),
    device: str(o.device),
    alternates: Array.isArray(o.alternates)
      ? o.alternates.filter((x): x is string => typeof x === 'string')
      : undefined,
  });
};

interface ProfileGpu extends GpuId {
  alternates: string[];
}

function profileGpu(
  exp: ExpectedSet,
  profile: GpuCompareProfile | undefined,
  records?: DatasetRecordsFile,
): ProfileGpu {
  const r = exp.record;
  const pci = pciOf(profile?.gpu?.fields?.['identity.pci']);
  const vendor = lc(r?.subject?.pciVendor ?? pci.vendor);
  const device = lc(r?.subject?.pciDevice ?? pci.device);
  const arch =
    r?.subject?.family?.architecture ??
    str(profile?.gpu?.fields?.['webgpu.adapterInfo.architecture']) ??
    lookupRecordBy(records, { device })?.subject?.family?.architecture;
  return {
    vendor: vendor ?? null,
    device: device ?? null,
    name: r?.subject?.name ?? null,
    architecture: arch ?? null,
    alternates: (r?.subject?.pciDeviceAlternates ?? pci.alternates ?? []).map(lc),
    source: r ? `record ${r.id} subject` : 'profile identity.pci',
  };
}

const profileSwitchOf = (c: CaptureDoc): string | null =>
  (c.metadata?.launch?.switches ?? []).find((s) => /^--(devicelab|envbuild)-(gpu-)?profile/.test(s)) ??
  (c.metadata?.profile ? `${c.metadata.profile.switch}=…` : null);

/**
 * `metadata.host.gpu` (kit 0.2.1): the real host GPU from a source the profile cannot relabel (native registry/DXGI,
 * the unprofiled session, or a preflight launch without the profile), with its source recorded by the runner.
 */
const recordedHost = (c: CaptureDoc | undefined): CaptureHostGpu | null => {
  const h = c?.metadata?.host?.gpu;
  return h && h.source !== 'unavailable' && h.pciDevice ? h : null;
};

function hostGpu(
  c: CaptureDoc,
  {
    hostGpuArg,
    baseline,
    records,
  }: {
    hostGpuArg: { vendor: string; device: string } | null;
    baseline?: CaptureDoc | undefined;
    records?: DatasetRecordsFile | undefined;
  },
): GpuId {
  let h: { vendor: string | null; device: string | null; name?: string; source: string };
  const rh = recordedHost(c);
  const bh = recordedHost(baseline);
  const vk = c.native?.tools?.vulkaninfo?.devices?.[0];
  const smi = c.native?.tools?.nvidiaSmi?.name;
  if (hostGpuArg) h = { ...hostGpuArg, source: '--host-gpu' };
  else if (rh)
    h = compact({
      vendor: lc(rh.pciVendor) ?? null,
      device: lc(rh.pciDevice) ?? null,
      name: rh.name ?? undefined,
      source: `capture metadata.host.gpu [${rh.source}]${rh.d3d11FeatureLevel ? `, D3D11 FL ${rh.d3d11FeatureLevel}` : ''}`,
    });
  else if (bh)
    h = compact({
      vendor: lc(bh.pciVendor) ?? null,
      device: lc(bh.pciDevice) ?? null,
      name: bh.name ?? undefined,
      source: `baseline capture metadata.host.gpu [${bh.source}]`,
    });
  else if (baseline?.metadata?.gpu?.pciDevice)
    h = {
      vendor: lc(baseline.metadata.gpu.pciVendor) ?? null,
      device: lc(baseline.metadata.gpu.pciDevice),
      source: 'baseline capture metadata.gpu',
    };
  else if (vk?.deviceID)
    h = compact({
      vendor: lc(vk.vendorID) ?? null,
      device: lc(vk.deviceID),
      name: vk.deviceName,
      source: 'capture native.vulkaninfo (not relabelled by the browser)',
    });
  else if (smi) {
    const r = lookupRecordBy(records, { name: smi });
    h = {
      vendor: '0x10de',
      device: lc(r?.subject?.pciDevice) ?? null,
      name: smi,
      source: 'capture native.nvidiaSmi name',
    };
  } else if (!profileSwitchOf(c) && c.metadata?.gpu?.pciDevice)
    h = {
      vendor: lc(c.metadata.gpu.pciVendor) ?? null,
      device: lc(c.metadata.gpu.pciDevice),
      source: 'capture metadata.gpu (no profile switch recorded, so not relabelled)',
    };
  else
    h = {
      vendor: null,
      device: null,
      source: 'unknown: a profiled capture relabels metadata.gpu; pass --host-gpu or --baseline',
    };
  const r = h.device ? lookupRecordBy(records, { device: h.device }) : null;
  return {
    vendor: h.vendor ?? null,
    device: h.device ?? null,
    name: h.name ?? r?.subject?.name ?? null,
    architecture: r?.subject?.family?.architecture ?? null,
    source: h.source,
  };
}

/**
 * profile-switch precondition. Kit 0.2.1 captures carry `metadata.profile` (record id and SHA-256 of the profile the
 * session was launched with, never its path): when the comparison has a profile, both must match it.
 * `profileSha` is the SHA-256 of the profile file bytes, when known.
 */
function profilePrecondition(
  c: CaptureDoc,
  sw: string | null,
  profile: GpuCompareProfile | undefined,
  profileSha: string | null,
): Precondition {
  const mp = c.metadata?.profile;
  const expected = profile
    ? `--devicelab-profile or --devicelab-gpu-profile: record ${profile.gpu?.record ?? '?'}${profileSha ? `, sha256 ${profileSha}` : ''}`
    : '--devicelab-profile or --devicelab-gpu-profile';
  if (!sw)
    return {
      check: 'profile-switch',
      ok: false,
      expected,
      actual: null,
      note: 'no profile switch recorded: the capture shows the stock browser on the host, not the patches',
    };
  if (!mp)
    return {
      check: 'profile-switch',
      ok: true,
      expected,
      actual: sw.replace(/=.*/, '=…'),
      note: 'capture was launched with a profile; the capture predates metadata.profile (kit < 0.2.1), so which profile is not recorded',
    };
  const actual = `${mp.switch}: record ${mp.recordId ?? '?'}, sha256 ${mp.sha256 ?? '?'}${mp.sha256Of === 'switch value' ? ' (of the switch value)' : ''}`;
  if (mp.error)
    return {
      check: 'profile-switch',
      ok: false,
      expected,
      actual,
      note: `the runner could not read the profile: ${mp.error}`,
    };
  if (!profile)
    return {
      check: 'profile-switch',
      ok: true,
      expected,
      actual,
      note: 'capture was launched with the recorded profile',
    };
  const rec = profile.gpu?.record;
  const recOk = !mp.recordId || !rec || mp.recordId === rec;
  const shaOk = !(mp.sha256Of === 'profile file bytes' && profileSha) || mp.sha256 === profileSha;
  const notes: string[] = [];
  if (!recOk) notes.push(`capture was launched with a profile of record ${mp.recordId}, compared with record ${rec}`);
  if (!shaOk) notes.push('the profile file used for the capture differs from the --profile file (SHA-256)');
  if (recOk && shaOk)
    notes.push(
      mp.sha256Of === 'profile file bytes' && profileSha
        ? 'capture was launched with this exact profile file (record id and SHA-256 match)'
        : 'record id matches; SHA-256 not comparable',
    );
  return { check: 'profile-switch', ok: recOk && shaOk, expected, actual, note: notes.join('; ') };
}

// ---------------------------------------------------------------------------------------------------------------
// scores (phase0-plan §3.4; identity study §19; COMPARE.md "Metrics and gating")
// ---------------------------------------------------------------------------------------------------------------

export function statusCounts(results: readonly { status: FieldStatus }[]): StatusCounts {
  return Object.fromEntries(
    FIELD_STATUSES.map((s) => [s, results.filter((r) => r.status === s).length]),
  ) as StatusCounts;
}

/**
 * Per-layer scores over field results:
 * - `exactMatchRate` = match / compared and `matchOrLowerRate` = (match + lower) / compared, where compared excludes
 *   not-comparable fields and layer D (relative-error) fields (layers A, C, E; phase0-plan §3.4 "exact-match rate");
 * - `jaccardMean`, `jaccardMin` over list fields (phase0-plan §3.4 "for lists, also Jaccard similarity");
 * - `hashEqualRate` = equal hashes / comparable hash fields (layers B and render; "share of identical hashes");
 * - `mape` = mean relative error, plus the worst field (layer D; "MAPE and the worst case").
 */
export function layerScores(results: readonly FieldResult[]): LayerScores {
  const out: LayerScores = {};
  for (const L of GPU_LAYERS) {
    const rs = results.filter((r) => r.layer === L);
    if (!rs.length) continue;
    const counts = statusCounts(rs);
    const comp = rs.filter((r) => r.status !== 'not-comparable' && r.metric !== 'relative-error');
    const s: LayerScore = { fields: rs.length, gating: rs.some((r) => r.gating), counts };
    if (comp.length) {
      s.compared = comp.length;
      s.exactMatchRate = round(counts.match / comp.length);
      s.matchOrLowerRate = round((counts.match + counts.lower) / comp.length);
    }
    const lists = rs.filter((r): r is FieldResult & { jaccard: number } => typeof r.jaccard === 'number');
    if (lists.length) {
      s.listFields = lists.length;
      s.jaccardMean = round(lists.reduce((x, r) => x + r.jaccard, 0) / lists.length);
      s.jaccardMin = round(Math.min(...lists.map((r) => r.jaccard)));
    }
    const hashes = rs.filter((r) => r.metric === 'hash' && r.status !== 'not-comparable');
    if (hashes.length) {
      s.hashFields = hashes.length;
      s.hashEqualRate = round(hashes.filter((r) => r.status === 'match').length / hashes.length);
    }
    const perf = rs.filter((r): r is FieldResult & { relativeError: number } => typeof r.relativeError === 'number');
    if (perf.length) {
      const worst = perf.reduce((w, r) => (r.relativeError > w.relativeError ? r : w));
      s.perfFields = perf.length;
      s.mape = round(perf.reduce((x, r) => x + r.relativeError, 0) / perf.length);
      s.worstRelativeError = worst.relativeError;
      s.worstField = worst.path;
    }
    out[L] = s;
  }
  return out;
}

/** `fail` if a gating field is mismatch or missing; else `pass-host-limited` if one is lower; else `pass`. */
export function verdictOf(results: readonly FieldResult[]): Verdict {
  const g = results.filter((r) => r.gating);
  if (g.some((r) => r.status === 'mismatch' || r.status === 'missing')) return 'fail';
  if (g.some((r) => r.status === 'lower')) return 'pass-host-limited';
  return 'pass';
}

const VERDICT_ORDER: readonly Verdict[] = ['pass', 'pass-host-limited', 'fail'];
export const worstVerdict = (vs: readonly Verdict[]): Verdict =>
  vs.reduce<Verdict>((w, v) => (VERDICT_ORDER.indexOf(v) > VERDICT_ORDER.indexOf(w) ? v : w), 'pass');

// ---------------------------------------------------------------------------------------------------------------
// main entry
// ---------------------------------------------------------------------------------------------------------------

export interface CaptureInput {
  doc: CaptureDoc;
  file?: string;
}

export interface CompareOptions {
  /** With a profile and records: compare only the profile's fields, not the rest of the record. */
  profileOnly?: boolean;
  /** Record mode: skip record fields below this confidence. */
  minConfidence?: number;
  /** Relative error at or below which a gating layer D value matches (default 0.15). */
  perfTolerance?: number;
  /** Include expected and actual values for matching fields too. */
  verbose?: boolean;
}

export interface CompareInput {
  captures: readonly CaptureInput[];
  profile?: GpuCompareProfile;
  profileFile?: string;
  /**
   * Text of the profile file (compare.mjs reads the file): gives `expected.profile.sha256`, and lets the
   * profile-switch precondition check the SHA-256 a kit 0.2.1 capture recorded in `metadata.profile`.
   */
  profileText?: string;
  records?: DatasetRecordsFile;
  recordsFile?: string;
  recordId?: string;
  /** Capture of the same build on the same host without a profile: confirms host limits. */
  baseline?: CaptureInput;
  /** Real host GPU, `0xVVVV:0xDDDD`. */
  hostGpu?: string;
  /**
   * Kit version of each source capture the records name (capture id -> kit version). Layer D values measured with
   * other kit versions than the capture's are not comparable (different benchmark workloads). Without it the check is
   * skipped. compare.mjs's CLI fills it from the source capture files (`sourceCaptureKitsFor`).
   */
  sourceCaptureKits?: Readonly<Record<string, string>>;
  options?: CompareOptions;
  /** When given, file names in the report are made relative to this directory (forward slashes). */
  rootDir?: string;
}

function relPath(p: string | undefined, rootDir: string | undefined): string | null {
  if (!p) return null;
  if (!rootDir) return p.split(sep).join('/');
  const r = relative(rootDir, resolve(p));
  return (r.startsWith('..') || isAbsolute(r) ? resolve(p) : r).split(sep).join('/');
}

/** Compares captures with a GPU profile and/or a dataset record (compare.mjs `compareCaptures`). */
export function compareCaptures(input: CompareInput): GpuCompareReport {
  const {
    captures,
    profile,
    profileFile,
    profileText,
    records,
    recordsFile,
    recordId,
    baseline,
    rootDir,
    sourceCaptureKits,
  } = input;
  const options = input.options ?? {};
  const opt = {
    profileOnly: !!options.profileOnly,
    minConfidence: options.minConfidence ?? 0,
    perfTolerance: options.perfTolerance ?? DEFAULT_PERF_TOLERANCE,
    verbose: !!options.verbose,
  };
  if (!profile && !(records && recordId)) throw new Error('need a profile, or a records file and a record id');
  if (!captures?.length) throw new Error('need at least one capture');
  const exp = buildExpected({
    profile,
    records,
    recordId,
    profileOnly: opt.profileOnly,
    minConfidence: opt.minConfidence,
  });
  const pg = profileGpu(exp, profile, records);
  const hostGpuArg = input.hostGpu ? parseGpuArg(input.hostGpu) : null;
  if (input.hostGpu && !hostGpuArg) throw new Error(`hostGpu must look like 0x10de:0x2c05, got ${input.hostGpu}`);
  const plan = planEnforcement(exp.fields, baseline?.doc);
  const firstWord = (s: string | undefined) => (s || '').split(/\s/)[0]?.toLowerCase() ?? '';
  const backends: Record<string, string> | null =
    profile?.gpu?.backends ??
    (exp.record
      ? { webgl: firstWord(exp.record.context.backends.webgl), webgpu: firstWord(exp.record.context.backends.webgpu) }
      : null);
  const paths = [...exp.fields.keys()].sort();
  // compare.mjs hashes the file bytes; the UTF-8 encoding of the file text gives the same digest
  const profileSha = profileText !== undefined ? sha256(profileText) : null;

  const capReports: CaptureResult[] = [...captures]
    .sort((a, b) => byString(a.doc.captureId, b.doc.captureId))
    .map(({ doc: c, file }) => {
      const host = hostGpu(c, { hostGpuArg, baseline: baseline?.doc, records });
      const sameModel =
        host.device && pg.device
          ? host.vendor === pg.vendor && (host.device === pg.device || pg.alternates.includes(host.device))
          : null;
      const sameArchitecture = sameModel
        ? true
        : host.architecture && pg.architecture
          ? host.architecture === pg.architecture && host.vendor === pg.vendor
          : null;
      const browser = c.metadata?.browser?.name;
      const bver = c.metadata?.browser?.version;
      const sw = profileSwitchOf(c);
      const angle = c.metadata?.backend?.angle;
      const pre: Precondition[] = [];
      if (backends) {
        pre.push({
          check: 'webgl-backend',
          ok: backends.webgl === angle,
          expected: backends.webgl ?? null,
          actual: angle ?? null,
          note: 'ANGLE identity strings apply only when the profile backend equals the running backend (patch 0004)',
        });
        pre.push({
          check: 'webgpu-backend',
          ok: backends.webgpu === c.metadata?.backend?.webgpu,
          expected: backends.webgpu ?? null,
          actual: c.metadata?.backend?.webgpu ?? null,
        });
      }
      pre.push(profilePrecondition(c, sw, profile, profileSha));
      if (exp.record) {
        // exact version, or same browser and major version (Brave records carry the Brave product version,
        // captures the Chromium version)
        const exact = exp.record.context.browsers.includes(`${browser}-${bver}`);
        const major = exp.record.context.browsers.some((x) =>
          x.startsWith(`${browser}-${String(bver).split('.')[0]}.`),
        );
        pre.push({
          check: 'browser-in-record-context',
          ok: exact || major,
          expected: exp.record.context.browsers.join(', '),
          actual: `${browser}-${bver}`,
          ...(exact ? {} : major ? { note: 'same browser and major version; exact version differs' } : {}),
        });
      }
      pre.push({
        check: 'host-gpu-known',
        ok: !!host.device,
        expected: null,
        actual: host.device ? `${host.vendor}:${host.device}` : null,
        note: host.source,
      });
      const webglBackendOk = !backends || backends.webgl === angle;

      const results = paths.map((p): FieldResult => {
        const e = exp.fields.get(p) as ExpectedField;
        const b = baseOf(p);
        const sc = scopeOf(p);
        const r: FieldResult = {
          path: p,
          layer: e.layer,
          scope: e.scope,
          metric: 'none',
          status: 'not-comparable',
          gating: false,
        };
        if (e.provenance) r.provenance = e.provenance;
        if (typeof e.confidence === 'number') r.confidence = e.confidence;
        if (e.profileDiffersFromRecord) r.profileDiffersFromRecord = true;
        const fin = (extra: Partial<FieldResult>) => Object.assign(r, extra);
        if (sc) {
          if (sc.startsWith('run-'))
            return fin({ reason: 'record value split by run; run-to-run variation, not a browser value' });
          if (!sc.split('+').includes(browser as string))
            return fin({ reason: `record value scoped to ${sc}; capture is ${browser}` });
        }
        if (IDENTITY_TEMPLATED.has(b) && !webglBackendOk)
          return fin({
            reason: `profile backend ${backends?.webgl} differs from capture backend ${angle}; the template does not apply`,
          });
        const x = extract(c, b, e.value);
        if ('notComparable' in x) return fin({ reason: x.notComparable });
        if ('missing' in x) {
          Object.assign(r, {
            metric: b.startsWith('perf.') ? 'relative-error' : 'exact',
            status: 'missing',
            reason: x.missing,
          });
        } else {
          const cv = compareValue(b, e.value, x.value);
          Object.assign(r, cv);
          if (r.metric === 'relative-error' && cv.status === undefined)
            r.status = (r.relativeError as number) <= opt.perfTolerance ? 'match' : 'mismatch';
          if (x.conflict && r.status === 'match') {
            r.status = 'mismatch';
            r.reason = `contexts disagree: ${x.conflict}`;
          }
        }
        // layer D: a benchmark of another kit version measures a different workload
        if (r.layer === 'D') {
          const kits = expectedKits(e.recordField, records, sourceCaptureKits);
          const ck = kitOf(c);
          if (kits && ck && !kits.includes(ck)) {
            delete r.relativeError;
            Object.assign(r, {
              metric: 'relative-error',
              status: 'not-comparable',
              reason: `kit version differs: the expected value was measured with capture kit ${kits.join(', ')}, this capture is kit ${ck}; the benchmark workloads differ between kit versions, so the values are not comparable`,
            });
          }
        }
        // featureStatus keys that the unprofiled baseline of this build already reports differently from the record,
        // with the same value as this capture, are a difference between browser builds, not a profile value
        if (b === 'decisions.featureStatus' && r.status === 'mismatch' && baseline && r.differingKeys?.length) {
          const bx = extract(baseline.doc, b, e.value);
          if ('value' in bx && bx.value && typeof bx.value === 'object') {
            const bv = bx.value as Record<string, unknown>;
            const ev = e.value as Record<string, unknown> | null | undefined;
            const xv = ('value' in x ? x.value : undefined) as Record<string, unknown> | null | undefined;
            const browserKeys = r.differingKeys.filter((k) => !same(ev?.[k], bv[k]) && same(bv[k], xv?.[k]));
            if (browserKeys.length) {
              const rest = r.differingKeys.filter((k) => !browserKeys.includes(k));
              const rb = e.recordField?.capture?.browser;
              const from = rb ? ` (record measured with ${String(rb)})` : '';
              const bm = baseline.doc.metadata?.browser;
              const note = `browser difference: the baseline capture without a profile (${baseline.doc.captureId}, ${bm?.name ?? '?'} ${bm?.version ?? '?'}) already reports ${browserKeys.join(', ')} with this value${from}`;
              if (rest.length)
                Object.assign(r, { differingKeys: rest, reason: `${note}; still differing: ${rest.join(', ')}` });
              else Object.assign(r, { status: 'not-comparable', differingKeys: browserKeys, reason: note });
            }
          }
        }
        // host-limit confirmation from a baseline capture of the same host without the profile
        if (r.status === 'lower') {
          const bx = baseline ? extract(baseline.doc, b, e.value) : null;
          if (bx && 'value' in bx) {
            const xv = 'value' in x ? x.value : undefined;
            if (same(bx.value, xv)) r.hostLimit = { confirmed: true, hostValue: display(bx.value) };
            else {
              r.status = 'mismatch';
              r.reason = 'lower than the profile, but not the host value from the baseline capture';
              r.hostLimit = { confirmed: false, hostValue: display(bx.value) };
            }
          } else r.hostLimit = { confirmed: false };
        }
        // gating: D, render and B describe the card that really runs; patches do not emulate them
        r.gating = r.status !== 'not-comparable';
        if (r.gating && r.layer === 'D') {
          const ref = e.recordField?.capture?.reference === true;
          if (!(sameModel && ref)) {
            r.gating = false;
            r.informational = sameModel
              ? 'expected value is not from a reference host (pilot perf is median of unlocked runs); reported, not gating'
              : 'host card differs from the profile card (or is unknown); performance is not emulated';
          }
        } else if (r.gating && r.layer === 'render' && !sameModel) {
          r.gating = false;
          r.informational = 'host card differs from the profile card (or is unknown); pixels are not emulated';
        } else if (r.gating && r.layer === 'B' && !sameArchitecture) {
          r.gating = false;
          r.informational = 'host architecture differs from the profile (or is unknown); numerics are not emulated';
        } else if (r.gating && r.layer === 'meta') r.gating = false;
        // set results carry missingItems/extraItems; hash results carry the two hashes; full values only when verbose
        if (
          opt.verbose ||
          (r.status !== 'match' && r.metric !== 'set' && (r.metric !== 'hash' || r.expectedHash === undefined))
        ) {
          const ev = display(e.value);
          if (ev !== undefined) r.expected = ev;
          if ('value' in x) {
            const av = display(x.value);
            if (av !== undefined) r.actual = av;
          }
        }
        return r;
      });
      return {
        captureId: c.captureId,
        file: relPath(file, rootDir),
        kitVersion: c.browserCapture?.kitVersion ?? c.kit?.version ?? null,
        browser: { name: browser ?? null, version: bver ?? null },
        backend: { angle: angle ?? null, webgpu: c.metadata?.backend?.webgpu ?? null },
        reportedGpu: {
          vendor: lc(c.metadata?.gpu?.pciVendor) ?? null,
          device: lc(c.metadata?.gpu?.pciDevice) ?? null,
          driverVersion: c.metadata?.gpu?.driverVersion ?? null,
        },
        hostGpu: host,
        sameModel,
        sameArchitecture,
        preconditions: pre,
        counts: statusCounts(results),
        scores: layerScores(results),
        verdict: verdictOf(results),
        enforcement: evaluateEnforcement(c, plan),
        fields: results,
      };
    });

  const all = capReports.flatMap((c) => c.fields);
  const tagged = (pred: (r: FieldResult) => boolean) =>
    capReports.flatMap((c) => c.fields.filter((r) => r.gating && pred(r)).map((r) => `${c.captureId}#${r.path}`));
  const dates = captures
    .map((c) => c.doc.metadata?.capturedAt?.slice(0, 10))
    .filter((d): d is string => !!d)
    .sort();
  const er = exp.record;
  const report: GpuCompareReport = {
    $schema: '../../schemas/gpu-dataset-compare.schema.json',
    kind: 'gpu-dataset-compare',
    tool: 'gpu-dataset/compare',
    toolVersion: COMPARE_TOOL_VERSION,
    generated: dates.length ? (dates[dates.length - 1] as string) : '1970-01-01',
    expected: {
      source: profile ? (er && !opt.profileOnly ? 'profile+record' : 'profile') : 'record',
      ...(profile
        ? {
            profile: {
              file: relPath(profileFile, rootDir),
              sha256: profileText ? sha256(profileText) : null,
              record: profile.gpu?.record ?? null,
              backends: profile.gpu?.backends ?? null,
              fields: Object.keys(profile.gpu?.fields ?? {}).length,
            },
          }
        : {}),
      ...(er
        ? {
            record: {
              file: relPath(recordsFile, rootDir),
              id: er.id,
              recordClass: er.recordClass,
              label: er.label.text,
              subject: {
                name: er.subject.name,
                pciVendor: er.subject.pciVendor,
                pciDevice: er.subject.pciDevice,
                architecture: er.subject.family.architecture,
              },
            },
          }
        : {}),
      profileGpu: {
        vendor: pg.vendor,
        device: pg.device,
        name: pg.name,
        architecture: pg.architecture,
        source: pg.source,
      },
      fields: paths.length,
      byScope: {
        profile: paths.filter((p) => exp.fields.get(p)?.scope === 'profile').length,
        record: paths.filter((p) => exp.fields.get(p)?.scope === 'record').length,
      },
      inferredFields: paths.filter((p) => exp.fields.get(p)?.provenance === 'inferred').length,
      droppedLowConfidence: exp.dropped,
    },
    options: {
      profileOnly: opt.profileOnly,
      minConfidence: opt.minConfidence,
      perfTolerance: opt.perfTolerance,
      baseline: baseline ? (relPath(baseline.file, rootDir) ?? baseline.doc.captureId) : null,
      hostGpu: input.hostGpu ?? null,
    },
    captures: capReports,
    aggregate: {
      captures: capReports.length,
      counts: statusCounts(all),
      scores: layerScores(all),
      verdict: worstVerdict(capReports.map((c) => c.verdict)),
      failingFields: tagged((r) => r.status === 'mismatch' || r.status === 'missing'),
      hostLimitedFields: tagged((r) => r.status === 'lower'),
    },
    enforcement: {
      planned: plan.length,
      capturedIn: capReports.filter((c) => c.enforcement.captured).length,
      probes: plan,
    },
  };
  return report;
}

// ---------------------------------------------------------------------------------------------------------------
// human-readable summary (compare.mjs `summarise`)
// ---------------------------------------------------------------------------------------------------------------

const pct = (x: number | undefined | null) => (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const short = (v: unknown) => {
  const s = v === undefined ? 'undefined' : JSON.stringify(v);
  return s.length > 110 ? `${s.slice(0, 107)}...` : s;
};

export function summarise(rep: GpuCompareReport, { maxLines = 12 }: { maxLines?: number } = {}): string {
  const out: string[] = [];
  const e = rep.expected;
  out.push(
    `expected: ${e.source}${e.profile ? ` (profile ${e.profile.file ?? '?'}, record ${e.profile.record ?? '?'}, ${e.profile.fields} profile fields)` : ''}${e.record ? `; record ${e.record.id} [${e.record.recordClass}]` : ''}; ${e.fields} fields (${e.byScope.profile} profile, ${e.byScope.record} record-only, ${e.inferredFields} inferred)`,
  );
  out.push(
    `profile GPU: ${e.profileGpu.name ?? '?'} ${e.profileGpu.vendor}:${e.profileGpu.device} (${e.profileGpu.architecture ?? '?'})`,
  );
  for (const c of rep.captures) {
    out.push('');
    out.push(
      `${c.captureId}  ${c.browser.name} ${c.browser.version}, kit ${c.kitVersion}, ${c.backend.angle}/${c.backend.webgpu}`,
    );
    out.push(
      `  host GPU ${c.hostGpu.name ?? '?'} ${c.hostGpu.vendor}:${c.hostGpu.device} [${c.hostGpu.source}] -> ${c.sameModel ? 'same model as the profile' : c.sameArchitecture ? 'different model, same architecture' : 'different or unknown card'}`,
    );
    const ps = c.preconditions.find((p) => p.check === 'profile-switch');
    if (ps?.actual) out.push(`  profile ${ps.actual}${ps.note ? ` (${ps.note})` : ''}`);
    const bad = c.preconditions.filter((p) => !p.ok).map((p) => p.check);
    if (bad.length) out.push(`  preconditions not met: ${bad.join(', ')}`);
    const parts: string[] = [];
    for (const L of ['A', 'C', 'E', 'B', 'render', 'D'] as const) {
      const s = c.scores[L];
      if (!s) continue;
      const tag = s.gating ? '' : ' (info)';
      if (L === 'D') parts.push(`D MAPE ${pct(s.mape)} worst ${pct(s.worstRelativeError)}${tag}`);
      else if (L === 'B' || L === 'render')
        parts.push(`${L} ${s.counts.match}/${s.hashFields ?? s.compared ?? 0} hashes equal${tag}`);
      else
        parts.push(
          `${L} ${s.counts.match}/${s.compared ?? 0} exact (${pct(s.exactMatchRate)})${s.counts.lower ? `, ${s.counts.lower} lower` : ''}${s.jaccardMin != null && s.jaccardMin < 1 ? `, Jaccard min ${s.jaccardMin}` : ''}${tag}`,
        );
    }
    out.push(`  ${parts.join(' | ')}`);
    const ncReasons: Record<string, number> = {};
    for (const r of c.fields.filter((x) => x.status === 'not-comparable')) {
      const k = r.hostKept
        ? 'host value kept'
        : r.layer === 'meta'
          ? 'meta'
          : r.reason?.startsWith('public spec')
            ? 'spec sheet'
            : r.reason?.startsWith('record value scoped')
              ? 'other browser'
              : r.reason?.startsWith('kit variant')
                ? 'kit variant'
                : r.reason?.startsWith('kit version differs')
                  ? 'kit version'
                  : r.reason?.startsWith('browser difference')
                    ? 'browser difference'
                    : r.reason?.startsWith('no DOM scene renders')
                      ? 'no DOM renders'
                      : r.reason?.startsWith('not rendered in this capture')
                        ? 'not rendered'
                        : r.reason?.startsWith('scene page differs')
                          ? 'scene page'
                          : 'other';
      ncReasons[k] = (ncReasons[k] ?? 0) + 1;
    }
    if (Object.keys(ncReasons).length)
      out.push(
        `  not comparable: ${Object.entries(ncReasons)
          .sort()
          .map(([k, n]) => `${n} ${k}`)
          .join(', ')}`,
      );
    const issues = c.fields.filter((r) => r.gating && r.status !== 'match');
    for (const r of issues.slice(0, maxLines)) {
      const detail =
        r.missingItems || r.extraItems
          ? `missing ${short(r.missingItems ?? [])} extra ${short(r.extraItems ?? [])}`
          : r.expectedHash
            ? `expected ${r.expectedHash.slice(0, 16)} actual ${String(r.actualHash).slice(0, 16)}`
            : `expected ${short(r.expected)} actual ${short(r.actual)}${r.differingKeys ? ` (keys ${r.differingKeys.join(', ')})` : ''}`;
      out.push(`  ${r.status.toUpperCase()} ${r.path}: ${detail}${r.reason ? ` (${r.reason})` : ''}`);
    }
    if (issues.length > maxLines) out.push(`  ... ${issues.length - maxLines} more in the JSON report`);
    const info = c.fields.filter((r) => !r.gating && r.informational && r.status !== 'match').length;
    if (info) out.push(`  informational differences (not gating): ${info}`);
    out.push(
      `  verdict: ${c.verdict.toUpperCase()}${c.enforcement.captured ? `; enforcement ${c.enforcement.pass} pass, ${c.enforcement.fail} fail` : ''}`,
    );
  }
  out.push('');
  out.push(
    `aggregate over ${rep.aggregate.captures} capture(s): ${FIELD_STATUSES.map((s) => `${s} ${rep.aggregate.counts[s]}`).join(', ')}; verdict ${rep.aggregate.verdict.toUpperCase()}`,
  );
  out.push(
    `enforcement: ${rep.enforcement.planned} probes planned from the profile; captured in ${rep.enforcement.capturedIn} of ${rep.aggregate.captures} capture(s) (layers.enforcement, written by kit 0.2.3 and later; spec in COMPARE.md)`,
  );
  return out.join('\n');
}
