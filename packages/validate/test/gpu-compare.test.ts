import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  baseOf,
  type CaptureDoc,
  type CaptureInput,
  type CompareInput,
  compareCaptures,
  compareValue,
  type DatasetRecord,
  type DatasetRecordField,
  type DatasetRecordsFile,
  type DomRenderCapture,
  domRenderKey,
  domRenderValue,
  type FieldResult,
  type GpuCompareProfile,
  type GpuCompareReport,
  gpuLayerSubScores,
  gpuSectionToFields,
  layerOf,
  limitClass,
  scopeOf,
  summarise,
} from '../src/index.js';
import {
  AJV_DIR,
  allRecordsFiles,
  asJson,
  COMPARE_MJS,
  EXAMPLE_PROFILE_FILE,
  exampleProfile,
  gpuProfileFor,
  kit021Capture,
  kit030ScenesCapture,
  loadCompareMjs,
  pilotCaptures,
  pilotRecords,
  profileForRecord,
  REFERENCE_CAPTURE_DIR,
  ROOT,
  RTX_5070_TI_PILOT_RECORD,
  RTX_5070_TI_REFERENCE_RECORD,
  RTX_5080_RECORD,
  recordById,
  recordsWith,
  referenceEdgeCaptures,
  referenceRecords,
} from './fixtures.js';

const DETERMINISTIC = ['A', 'C', 'E'] as const;
const IDENTITY_MISMATCHES = ['decisions.nonWebglRendererString', 'identity.pci', 'identity.webgl.unmaskedRenderer'];

const gatingIssues = (fields: readonly FieldResult[]) =>
  fields
    .filter((f) => f.gating && f.status !== 'match')
    .map((f) => f.path)
    .sort();

/** The RTX 5070 Ti part: reference record values. */
let p5070: GpuCompareProfile;
/** The same field set with the pilot record's values: what the part carried before the reference record. */
let pPilot: GpuCompareProfile;
let p5080: GpuCompareProfile;
beforeAll(async () => {
  p5070 = await gpuProfileFor('gpu/nvidia-rtx-5070-ti');
  pPilot = profileForRecord(p5070, RTX_5070_TI_PILOT_RECORD);
  p5080 = await gpuProfileFor('gpu/nvidia-rtx-5080');
});

describe('profile from a resolved @devicelab/profiles profile', () => {
  it('maps the RTX 5070 Ti part back to dataset field paths', () => {
    const f = p5070.gpu.fields;
    expect(p5070.gpu.record).toBe(RTX_5070_TI_REFERENCE_RECORD);
    expect(p5070.gpu.backends).toEqual({ webgl: 'd3d11', webgpu: 'd3d12' });
    expect(f['identity.pci']).toMatchObject({ vendor: '0x10de', device: '0x2c05' });
    expect(f['identity.webgl.maskedVendorRenderer']).toEqual(['WebKit', 'WebKit WebGL']);
    expect(f['webgl2.version']).toEqual([
      'WebGL 2.0 (OpenGL ES 3.0 Chromium)',
      'WebGL GLSL ES 3.00 (OpenGL ES GLSL ES 3.0 Chromium)',
    ]);
    expect(f['webgl2.params.MAX_SAMPLES']).toBe(8);
    expect(f['webgpu.limits.maxBufferSize']).toBeTypeOf('number');
    // the reference record is Edge only, so its media values carry no browser key
    expect(Object.keys(f).filter((k) => k.startsWith('media.encodingInfo'))).toEqual(['media.encodingInfo']);
    // every part value is one reference record field (numerics, perf, render, native and identity.driverVersion
    // are not in parts)
    const rec = recordById(RTX_5070_TI_REFERENCE_RECORD);
    expect(Object.keys(f).length).toBe(171);
    expect(Object.keys(f).every((k) => rec.fields[k] !== undefined)).toBe(true);
    const ms = rec.fields['webgl2.params.MAX_SAMPLES'];
    expect(p5070.gpu.meta?.['webgl2.params.MAX_SAMPLES']).toEqual({
      provenance: 'measured',
      confidence: ms?.confidence?.score,
    });
  });

  it('re-points the part at the pilot record: the pilot field set, values and per-browser media keys', () => {
    const f = pPilot.gpu.fields;
    expect(pPilot.gpu.record).toBe(RTX_5070_TI_PILOT_RECORD);
    expect(Object.keys(f).filter((k) => k.startsWith('media.encodingInfo'))).toEqual([
      'media.encodingInfo@brave+chrome',
      'media.encodingInfo@edge',
    ]);
    // 173 of the pilot record's 214 fields, as the part carried before the reference record
    const rec = recordById(RTX_5070_TI_PILOT_RECORD);
    expect(Object.keys(f).length).toBe(173);
    for (const [k, v] of Object.entries(f)) expect(v, k).toEqual(rec.fields[k]?.value);
    expect(pPilot.gpu.meta?.['webgl2.params.MAX_SAMPLES']).toEqual({ provenance: 'measured', confidence: 0.9 });
  });

  it('loads records by id across both records files', () => {
    expect(allRecordsFiles()).toHaveLength(2);
    expect(recordsWith(RTX_5070_TI_PILOT_RECORD).records.map((r) => r.id)).toEqual([RTX_5070_TI_PILOT_RECORD]);
    expect(recordsWith(RTX_5080_RECORD)).toBe(referenceRecords());
    expect(recordById(RTX_5070_TI_REFERENCE_RECORD).fields['webgl2.params.MAX_SAMPLES']?.provenance).toBe('measured');
  });

  it('carries inferred labels and the 5080 record from the 5080 part', () => {
    expect(p5080.gpu.record).toBe(RTX_5080_RECORD);
    expect(p5080.gpu.fields['identity.pci']).toEqual({ vendor: '0x10de', device: '0x2c02' });
    expect(p5080.gpu.meta?.['webgl2.params.MAX_SAMPLES']).toMatchObject({
      provenance: 'inferred',
      method: 'R-ARCH-INHERIT-D3D11CAPS',
    });
  });

  it('gpuSectionToFields keeps codec keys and splits browser keys', () => {
    const fields = gpuSectionToFields(
      {
        pci: { vendor: '0x10de', device: '0x2c05' },
        webgl: {
          d3d11: { MAX_TEXTURE_SIZE: 16384, extensions: ['A'], version: { version: 'v', shadingLanguageVersion: 's' } },
        },
        webgl2: { d3d12: { MAX_TEXTURE_SIZE: 1 } },
        video: {
          decodingInfo: { 'h264@1080p30': { supported: true } },
          encodingInfo: { edge: { x: 1 }, chrome: { x: 2 } },
        },
        specs: { memoryGB: 16 },
      },
      { backend: 'd3d11', family: 'chromium', browser: 'edge', mediaBrowsers: 'profile' },
    );
    expect(Object.fromEntries(fields.map((d) => [d.field, d.value]))).toEqual({
      'identity.pci': { vendor: '0x10de', device: '0x2c05' },
      'webgl1.extensions': ['A'],
      'webgl1.params.MAX_TEXTURE_SIZE': 16384,
      'webgl1.version': ['v', 's'],
      'media.decodingInfo': { 'h264@1080p30': { supported: true } },
      'media.encodingInfo@edge': { x: 1 },
      'spec.memoryGB': 16,
    });
  });
});

describe('five pilot captures vs the pilot RTX 5070 Ti record', () => {
  it('profile only: every deterministic layer scores 100% and every capture passes', () => {
    const rep = compareCaptures({ captures: pilotCaptures(), profile: pPilot, options: { profileOnly: true } });
    expect(rep.expected.source).toBe('profile');
    expect(rep.expected.profile?.record).toBe(RTX_5070_TI_PILOT_RECORD);
    expect(rep.captures).toHaveLength(5);
    for (const c of rep.captures) {
      expect(c.verdict).toBe('pass');
      expect(c.sameModel).toBe(true);
      for (const L of DETERMINISTIC) {
        expect(c.scores[L]?.exactMatchRate, `${c.captureId} ${L}`).toBe(1);
        expect(c.scores[L]?.gating).toBe(true);
      }
      expect(gatingIssues(c.fields)).toEqual([]);
    }
    expect(rep.aggregate.verdict).toBe('pass');
    expect(rep.aggregate.failingFields).toEqual([]);
    expect(rep.expected.inferredFields).toBe(0);
  });

  it('profile + record: A, C, E exact, B and render hashes all equal, D informational', () => {
    const rep = compareCaptures({ captures: pilotCaptures(), profile: pPilot, records: pilotRecords() });
    expect(rep.expected.source).toBe('profile+record');
    expect(rep.expected.record?.id).toBe(RTX_5070_TI_PILOT_RECORD);
    expect(rep.expected.fields).toBe(214);
    for (const c of rep.captures) {
      expect(c.verdict).toBe('pass');
      for (const L of DETERMINISTIC) expect(c.scores[L]?.exactMatchRate).toBe(1);
      expect(c.scores.B).toMatchObject({ hashFields: 23, hashEqualRate: 1, gating: true });
      expect(c.scores.render).toMatchObject({ hashFields: 5, hashEqualRate: 1, gating: true });
      // pilot perf is a non-reference median: reported, never gating (COMPARE.md: MAPE 0.1%-17.1%)
      expect(c.scores.D?.gating).toBe(false);
      expect(c.scores.D?.mape).toBeLessThan(0.18);
    }
    const worst = Math.max(...rep.captures.map((c) => c.scores.D?.mape ?? 0));
    expect(worst).toBeCloseTo(0.1706, 4);
  });

  it('gives the §19 support levels: exact on the same model', () => {
    const rep = compareCaptures({ captures: pilotCaptures(), profile: pPilot, records: pilotRecords() });
    const subs = gpuLayerSubScores(rep, rep.captures[0]);
    const level = Object.fromEntries(subs.map((s) => [s.layer, s.level]));
    expect(level).toMatchObject({ A: 'exact', B: 'exact', render: 'exact', C: 'exact', E: 'exact' });
  });
});

describe('five pilot captures vs the RTX 5080 record (inferred from the pilot-era data)', () => {
  it('fails on exactly the three identity fields when the 5080 values are re-pointed at the pilot record', () => {
    // The 5080 part is now anchored on the reference record; its pilot-era meaning (pilot values with the 5080
    // identity) is the pilot profile with the three templated identity fields of the 5080 part.
    const fields = { ...pPilot.gpu.fields };
    for (const p of IDENTITY_MISMATCHES) fields[p] = p5080.gpu.fields[p];
    const profile = { ...pPilot, gpu: { ...pPilot.gpu, fields } };
    const rep = compareCaptures({ captures: pilotCaptures(), profile, options: { profileOnly: true } });
    for (const c of rep.captures) {
      expect(c.verdict).toBe('fail');
      expect(gatingIssues(c.fields)).toEqual(IDENTITY_MISMATCHES);
      const pci = c.fields.find((f) => f.path === 'identity.pci');
      expect(pci).toMatchObject({ status: 'mismatch', differingKeys: ['device'] });
    }
    expect(rep.aggregate.failingFields).toHaveLength(15);
  });
});

describe('three Edge reference captures vs the reference RTX 5070 Ti record', () => {
  it('profile only: PASS, every deterministic layer 100%', () => {
    const rep = compareCaptures({ captures: referenceEdgeCaptures(), profile: p5070, options: { profileOnly: true } });
    expect(rep.expected.source).toBe('profile');
    expect(rep.captures).toHaveLength(3);
    for (const c of rep.captures) {
      expect(c.verdict).toBe('pass');
      expect(c.sameModel).toBe(true);
      for (const L of DETERMINISTIC) {
        expect(c.scores[L]?.exactMatchRate, `${c.captureId} ${L}`).toBe(1);
        expect(c.scores[L]?.gating).toBe(true);
      }
      expect(gatingIssues(c.fields)).toEqual([]);
    }
    expect(rep.aggregate.verdict).toBe('pass');
    expect(rep.aggregate.failingFields).toEqual([]);
    expect(rep.expected.inferredFields).toBe(0);
  });

  it('profile + record (loaded by id): PASS, A, C, E 100%, every B and render hash equal (kit 0.2.x perRange and variant scenes)', () => {
    const records = recordsWith(p5070.gpu.record as string);
    expect(records).toBe(referenceRecords());
    for (const input of [
      { profile: p5070, records },
      { records, recordId: RTX_5070_TI_REFERENCE_RECORD },
    ] as const) {
      const rep = compareCaptures({ captures: referenceEdgeCaptures(), ...input });
      expect(rep.expected.record?.id).toBe(RTX_5070_TI_REFERENCE_RECORD);
      expect(rep.expected.fields).toBe(314);
      for (const c of rep.captures) {
        expect(c.verdict).toBe('pass');
        for (const L of DETERMINISTIC) expect(c.scores[L]?.exactMatchRate, `${c.captureId} ${L}`).toBe(1);
        expect(c.scores.B).toMatchObject({ hashEqualRate: 1, gating: true });
        expect(c.scores.render).toMatchObject({ hashEqualRate: 1, gating: true });
        expect(c.scores.D?.mape).toBeLessThan(0.05);
        expect(gatingIssues(c.fields)).toEqual([]);
        expect(c.fields.filter((f) => f.status === 'missing').map((f) => f.path)).toEqual([]);
        // kit 0.2.x per-range numerics (20) and variant probe scenes (12) are read and compared by hash
        const perRange = c.fields.filter((f) => /^numerics\.(webgl|webgpu)\.\w+\.perRange$/.test(f.path));
        expect(perRange).toHaveLength(20);
        for (const f of perRange)
          expect(f).toMatchObject({ status: 'match', metric: 'hash', layer: 'B', gating: true });
        const variants = c.fields.filter((f) => /^render\.[^@.]+\.[^@]+$/.test(f.path));
        expect(variants).toHaveLength(12);
        for (const f of variants)
          expect(f).toMatchObject({ status: 'match', metric: 'hash', layer: 'render', gating: true });
      }
      expect(rep.aggregate.verdict).toBe('pass');
      expect(rep.aggregate.failingFields).toEqual([]);
    }
  });

  it('scenes-only capture (no probe sections): probe fields not comparable, not missing; every render key equal', async () => {
    const file = `${REFERENCE_CAPTURE_DIR}cap-2026-12-25-nvidia-2c05-edge159-d3d11-scenes-042414.json`;
    const input = {
      captures: [{ doc: JSON.parse(readFileSync(file, 'utf8')) as CaptureDoc, file }],
      records: referenceRecords(),
      recordId: RTX_5070_TI_REFERENCE_RECORD,
    };
    const rep = compareCaptures(input);
    const c = rep.captures[0] as GpuCompareReport['captures'][number];
    expect(c.fields.filter((f) => f.status === 'missing').map((f) => f.path)).toEqual([]);
    expect(c.verdict).toBe('pass');
    expect(rep.aggregate.failingFields).toEqual([]);
    const noProbes = c.fields.filter((f) => f.reason?.startsWith('capture has no probe sections (scenes-only)'));
    expect(noProbes.length).toBeGreaterThan(0);
    for (const f of noProbes) {
      expect(['A', 'B', 'D', 'E', 'render']).toContain(f.layer);
      expect(f).toMatchObject({ status: 'not-comparable', gating: false });
    }
    // the kit 0.3.0 DOM scene renders are still compared by hash, all equal
    const dom = c.fields.filter((f) => f.layer === 'render' && domRenderKey(f.path));
    expect(dom).toHaveLength(78);
    for (const f of dom) expect(f).toMatchObject({ status: 'match', metric: 'hash', gating: true });
    expect(c.scores.render).toMatchObject({ hashEqualRate: 1, gating: true });
    // metadata and systemInfo fields are still compared
    expect(c.fields.filter((f) => f.status === 'match' && f.layer !== 'render').length).toBeGreaterThan(0);

    // probe-only captures (no renders section): the DOM render keys are not comparable, not missing
    for (const pc of referenceEdgeCaptures().map((x) => compareCaptures({ ...input, captures: [x] }).captures[0])) {
      const r = pc?.fields.filter((f) => f.layer === 'render' && domRenderKey(f.path)) ?? [];
      expect(r).toHaveLength(78);
      for (const f of r) {
        expect(f.status).toBe('not-comparable');
        expect(f.reason).toMatch(/^no DOM scene renders in capture/);
      }
    }

    if (existsSync(COMPARE_MJS)) {
      const ref = (await loadCompareMjs()) as NonNullable<Awaited<ReturnType<typeof loadCompareMjs>>>;
      const mine = asJson(compareCaptures({ ...input, rootDir: ROOT } as CompareInput));
      const theirs = asJson(ref.compareCaptures(input));
      expect(mine).toEqual(theirs);
      expect(summarise(mine)).toBe(ref.summarise(theirs));
    }
  });
});

describe('three Edge reference captures vs the RTX 5080 inferred record', () => {
  it('fails on exactly the three identity fields in every capture', () => {
    for (const records of [undefined, recordsWith(RTX_5080_RECORD)]) {
      const rep = compareCaptures({
        captures: referenceEdgeCaptures(),
        profile: p5080,
        ...(records ? { records } : {}),
      });
      for (const c of rep.captures) {
        expect(c.verdict).toBe('fail');
        expect(gatingIssues(c.fields)).toEqual(IDENTITY_MISMATCHES);
        expect(c.sameModel).toBe(false);
        // the host architecture comes from the records file (compare.mjs does the same)
        expect(c.sameArchitecture).toBe(records ? true : null);
        const pci = c.fields.find((f) => f.path === 'identity.pci');
        expect(pci).toMatchObject({ status: 'mismatch', differingKeys: ['device'] });
      }
      if (!records) expect(rep.aggregate.failingFields).toHaveLength(9);
      if (records) {
        const c = rep.captures[0] as GpuCompareReport['captures'][number];
        expect(c.scores.render?.gating ?? false).toBe(false); // different model
        expect(c.scores.D?.gating ?? false).toBe(false);
        expect(rep.expected.inferredFields).toBeGreaterThan(0);
      }
    }
    // record mode, by id: the same three identity fields
    const rec = compareCaptures({
      captures: referenceEdgeCaptures(),
      records: recordsWith(RTX_5080_RECORD),
      recordId: RTX_5080_RECORD,
    });
    for (const c of rec.captures) {
      expect(gatingIssues(c.fields)).toEqual(IDENTITY_MISMATCHES);
    }
  });

  it('reports inferred layers as predicted (phase0-plan §3.3)', () => {
    const rep = compareCaptures({ captures: referenceEdgeCaptures(), profile: p5080 });
    const subs = gpuLayerSubScores(rep, rep.captures[0], { basis: { kind: 'same-model' } });
    expect(subs.find((s) => s.layer === 'A')?.level).toBe('predicted');
  });
});

describe('parity with tools/collectors/gpu-dataset/compare.mjs', () => {
  it.skipIf(!existsSync(COMPARE_MJS))('produces the same report as compare.mjs for the pilot inputs', async () => {
    const ref = (await loadCompareMjs()) as NonNullable<Awaited<ReturnType<typeof loadCompareMjs>>>;
    // each profile with the records file that holds its record, over the pilot and the reference captures
    for (const profile of [pPilot, p5070, p5080]) {
      const records = recordsWith(profile.gpu.record as string);
      // compare.mjs has no profile.gpu.meta, so compare the reports without it
      const plain: GpuCompareProfile = { ...profile, gpu: { ...profile.gpu } };
      delete plain.gpu.meta;
      for (const captures of [pilotCaptures, referenceEdgeCaptures]) {
        for (const extra of [
          { options: { profileOnly: true } },
          { records },
          { records, options: { verbose: true } },
        ]) {
          const input = { captures: captures(), profile: plain, ...extra };
          const mine = asJson(compareCaptures({ ...input, rootDir: ROOT }));
          const theirs = asJson(ref.compareCaptures(input));
          expect(mine, `${plain.gpu.record} / ${captures.name}`).toEqual(theirs);
          expect(summarise(mine)).toBe(ref.summarise(theirs));
        }
      }
    }
    // record mode for every record of both records files
    for (const records of allRecordsFiles()) {
      for (const { id } of records.records) {
        const recordMode = {
          captures: [...pilotCaptures(), ...referenceEdgeCaptures()],
          records,
          recordId: id,
          options: { minConfidence: 0.5 },
        };
        const mine = asJson(compareCaptures({ ...recordMode, rootDir: ROOT }));
        const theirs = asJson(ref.compareCaptures(recordMode));
        expect(mine, id).toEqual(theirs);
        expect(summarise(mine), id).toBe(ref.summarise(theirs));
      }
    }
  });

  it.skipIf(!existsSync(COMPARE_MJS))(
    'produces the same report and summary as compare.mjs for kit 0.2.1 captures in every configuration',
    async () => {
      const ref = (await loadCompareMjs()) as NonNullable<Awaited<ReturnType<typeof loadCompareMjs>>>;
      const records = pilotRecords();
      const { profile: example, text: exampleText } = exampleProfile();
      const plain5080: GpuCompareProfile = { ...p5080, gpu: { ...p5080.gpu } };
      delete plain5080.gpu.meta;
      // compare.mjs hashes profile files it reads itself, so the mismatching profiles are real files too
      const dir = mkdtempSync(join(tmpdir(), 'devicelab-validate-'));
      try {
        const editedFile = join(dir, 'p-edited.json'); // same record, different bytes
        const editedText = `${exampleText} `;
        writeFileSync(editedFile, editedText);
        const otherFile = join(dir, 'p-5080.json'); // other record, other bytes
        const otherText = `${JSON.stringify({ devicelabProfile: 1, ...plain5080 }, null, 2)}\n`;
        writeFileSync(otherFile, otherText);

        const variant = (edit?: (d: CaptureDoc) => void): CaptureInput => {
          const c = kit021Capture();
          edit?.(c.doc);
          return c;
        };
        const host = (d: CaptureDoc) => d.metadata?.host as NonNullable<NonNullable<CaptureDoc['metadata']>['host']>;
        const meta = (d: CaptureDoc) => d.metadata as NonNullable<CaptureDoc['metadata']>;
        const captureSets: Record<string, CaptureInput[]> = {
          kit021: [variant()],
          'kit021 + pilot': [variant(), ...pilotCaptures()],
          'kit021 + reference Edge': [variant(), ...referenceEdgeCaptures()],
          'host unavailable': [
            variant((d) => {
              host(d).gpu = { source: 'unavailable', pciVendor: null, pciDevice: null, driverVersion: null };
            }),
          ],
          'no host, no native': [
            variant((d) => {
              delete host(d).gpu;
              delete d.native;
            }),
          ],
          'metadata.profile only (no launch switch)': [
            variant((d) => {
              meta(d).launch = { switches: ['--headless=new'] };
            }),
          ],
          'profile switch, no metadata.profile (kit < 0.2.1)': [
            variant((d) => {
              delete meta(d).profile;
            }),
          ],
          'profile read error': [
            variant((d) => {
              meta(d).profile = { switch: '--devicelab-profile', recordId: null, sha256: null, error: 'ENOENT' };
            }),
          ],
          'gpu-profile switch value': [
            variant((d) => {
              meta(d).profile = {
                switch: '--devicelab-gpu-profile',
                recordId: null,
                sha256: 'a'.repeat(64),
                sha256Of: 'switch value',
              };
            }),
          ],
        };
        type Case = { input: Omit<CompareInput, 'captures' | 'profileText' | 'rootDir'>; profileText?: string };
        const cases: Record<string, Case> = {
          'example profile file': {
            input: { profile: example, profileFile: EXAMPLE_PROFILE_FILE },
            profileText: exampleText,
          },
          'example profile file + records, verbose': {
            input: { profile: example, profileFile: EXAMPLE_PROFILE_FILE, records, options: { verbose: true } },
            profileText: exampleText,
          },
          'example profile, no file': { input: { profile: example, records } },
          'edited profile file': {
            input: { profile: example, profileFile: editedFile, records },
            profileText: editedText,
          },
          '5080 profile file': {
            input: { profile: plain5080, profileFile: otherFile, records: recordsWith(RTX_5080_RECORD) },
            profileText: otherText,
          },
          'record mode': { input: { records, recordId: RTX_5070_TI_PILOT_RECORD } },
          'record mode, reference record': {
            input: { records: referenceRecords(), recordId: RTX_5070_TI_REFERENCE_RECORD },
          },
          'host-gpu argument': {
            input: { profile: example, profileFile: EXAMPLE_PROFILE_FILE, hostGpu: '0x10de:0x2c02' },
            profileText: exampleText,
          },
        };
        for (const [capName, caps] of Object.entries(captureSets)) {
          for (const [caseName, { input, profileText }] of Object.entries(cases)) {
            const full = { captures: caps, ...input };
            const mine = asJson(
              compareCaptures({ ...full, ...(profileText !== undefined ? { profileText } : {}), rootDir: ROOT }),
            );
            const theirs = asJson(ref.compareCaptures(full));
            expect(mine, `${capName} / ${caseName}`).toEqual(theirs);
            expect(summarise(mine), `${capName} / ${caseName}`).toBe(ref.summarise(theirs));
          }
        }
        // baseline with metadata.host.gpu: the host of captures without their own record comes from it
        const baselineCase = {
          captures: pilotCaptures().map((c) => {
            delete c.doc.native;
            return c;
          }),
          profile: example,
          records,
          baseline: kit021Capture(),
        };
        const mine = asJson(compareCaptures({ ...baselineCase, rootDir: ROOT }));
        expect(mine).toEqual(asJson(ref.compareCaptures(baselineCase)));
        expect(mine.captures[0]?.hostGpu.source).toBe('baseline capture metadata.host.gpu [native]');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!existsSync(COMPARE_MJS))(
    'marks layer D not comparable across kit versions and featureStatus browser differences, as compare.mjs does',
    async () => {
      const ref = (await loadCompareMjs()) as NonNullable<Awaited<ReturnType<typeof loadCompareMjs>>> & {
        sourceCaptureKitsFor: (records: unknown, rootDir?: string) => Record<string, string>;
      };
      const records = pilotRecords();
      const { profile: example } = exampleProfile();
      // the pilot perf values come from three kit 0.1.0 Edge captures; compare.mjs reads their kit from the files
      const pilotKits = ref.sourceCaptureKitsFor(records, ROOT);
      expect(Object.values(pilotKits)).toEqual(['0.1.0', '0.1.0', '0.1.0']);
      // the reference perf values (and so the 5080's, inferred from them) come from kit 0.2.2 Edge captures
      const referenceKits = ref.sourceCaptureKitsFor(referenceRecords(), ROOT);
      expect(new Set(Object.values(referenceKits)).has('0.2.2')).toBe(true);
      const perf = (rep: GpuCompareReport, i = 0) => (rep.captures[i]?.fields ?? []).filter((f) => f.layer === 'D');

      const both = (input: CompareInput) => {
        const mine = asJson(compareCaptures({ ...input, rootDir: ROOT }));
        const theirs = asJson(ref.compareCaptures(input));
        expect(mine).toEqual(theirs);
        expect(summarise(mine)).toBe(ref.summarise(theirs));
        return mine;
      };
      for (const { recordInput, sourceCaptureKits, kit, sameKitCaptures } of [
        {
          recordInput: { profile: example, records },
          sourceCaptureKits: pilotKits,
          kit: '0.1.0',
          sameKitCaptures: pilotCaptures,
        },
        {
          // inferred: kit of the anchor field named in basis (the reference record)
          recordInput: { records: recordsWith(RTX_5080_RECORD), recordId: RTX_5080_RECORD },
          sourceCaptureKits: referenceKits,
          kit: '0.2.2',
          sameKitCaptures: referenceEdgeCaptures,
        },
      ]) {
        const newer = both({ captures: [kit021Capture()], ...recordInput, sourceCaptureKits });
        expect(perf(newer)).toHaveLength(5);
        for (const f of perf(newer)) {
          expect(f).toMatchObject({ metric: 'relative-error', status: 'not-comparable', gating: false });
          expect(f.relativeError).toBeUndefined();
          expect(f.reason).toContain(`kit ${kit}, this capture is kit 0.2.1`);
          expect(f.reason).toMatch(/^kit version differs: /);
        }
        expect(newer.captures[0]?.scores.D?.mape).toBeUndefined();
        expect(summarise(newer)).toContain('5 kit version');
        // same kit as the source captures: compared as before
        const same = both({ captures: sameKitCaptures(), ...recordInput, sourceCaptureKits });
        for (const f of perf(same)) expect(typeof f.relativeError).toBe('number');
        // without the map the check is skipped
        for (const f of perf(both({ captures: [kit021Capture()], ...recordInput }))) {
          expect(typeof f.relativeError).toBe('number');
        }
      }

      // featureStatus: a key the unprofiled baseline already reports differently from the record is a browser
      // difference; other differing keys still fail
      const withStatus = (edit: Record<string, string>): CaptureInput => {
        const c = kit021Capture();
        const sys = c.doc.systemInfo as { featureStatus: Record<string, string> };
        Object.assign(sys.featureStatus, edit);
        return c;
      };
      const fs = (rep: GpuCompareReport) => rep.captures[0]?.fields.find((f) => f.path === 'decisions.featureStatus');
      const input = { profile: example, records };
      const browserOnly = both({
        captures: [withStatus({ trees_in_viz: 'enabled_on' })],
        ...input,
        baseline: withStatus({ trees_in_viz: 'enabled_on' }),
      });
      expect(fs(browserOnly)).toMatchObject({
        status: 'not-comparable',
        gating: false,
        differingKeys: ['trees_in_viz'],
      });
      expect(fs(browserOnly)?.reason).toMatch(/^browser difference: the baseline capture without a profile/);
      expect(browserOnly.captures[0]?.verdict).toBe('pass');
      expect(summarise(browserOnly)).toContain('1 browser difference');
      const partial = both({
        captures: [withStatus({ trees_in_viz: 'enabled_on', webgpu: 'disabled_off' })],
        ...input,
        baseline: withStatus({ trees_in_viz: 'enabled_on' }),
      });
      expect(fs(partial)).toMatchObject({ status: 'mismatch', gating: true, differingKeys: ['webgpu'] });
      expect(fs(partial)?.reason).toMatch(/still differing: webgpu$/);
      // the baseline agrees with the record: the difference comes from the profiled session, so it fails
      const notBrowser = both({
        captures: [withStatus({ trees_in_viz: 'enabled_on' })],
        ...input,
        baseline: kit021Capture(),
      });
      expect(fs(notBrowser)).toMatchObject({ status: 'mismatch', differingKeys: ['trees_in_viz'] });
      expect(fs(notBrowser)?.reason).toBeUndefined();
      // no baseline: unchanged
      expect(fs(both({ captures: [withStatus({ trees_in_viz: 'enabled_on' })], ...input }))?.status).toBe('mismatch');
    },
  );

  // compare.mjs validates with ajv from tools/collectors/node_modules (not a workspace dependency)
  it.skipIf(!existsSync(COMPARE_MJS) || !existsSync(AJV_DIR))(
    'validates against research/schemas/gpu-dataset-compare.schema.json',
    async () => {
      const ref = (await loadCompareMjs()) as NonNullable<Awaited<ReturnType<typeof loadCompareMjs>>>;
      for (const [profile, captures] of [
        [pPilot, pilotCaptures],
        [p5070, referenceEdgeCaptures],
        [p5080, referenceEdgeCaptures],
      ] as const) {
        const records = recordsWith(profile.gpu.record as string);
        const rep = compareCaptures({ captures: captures(), profile, records, rootDir: ROOT });
        const v = await ref.validateReport(asJson(rep));
        expect(v.errors).toEqual([]);
        expect(v.ok).toBe(true);
      }
    },
  );
});

describe('kit 0.2.1 capture (metadata.host.gpu, metadata.profile)', () => {
  const switchCheck = (rep: GpuCompareReport) =>
    rep.captures[0]?.preconditions.find((p) => p.check === 'profile-switch');

  it('takes the host from metadata.host.gpu and confirms the exact profile file', () => {
    const { profile, text } = exampleProfile();
    const rep = compareCaptures({
      captures: [kit021Capture()],
      profile,
      profileFile: EXAMPLE_PROFILE_FILE,
      profileText: text,
      records: pilotRecords(),
      rootDir: ROOT,
    });
    const c = rep.captures[0] as GpuCompareReport['captures'][number];
    expect(c.kitVersion).toBe('0.2.1');
    expect(c.file).toBe('packages/validate/test/fixtures/cap-kit021-edge159-profiled.json');
    expect(c.hostGpu).toEqual({
      vendor: '0x10de',
      device: '0x2c05',
      name: 'NVIDIA GeForce RTX 5070 Ti',
      architecture: 'blackwell',
      source: 'capture metadata.host.gpu [native], D3D11 FL 12.1',
    });
    expect(c.sameModel).toBe(true);
    const sha = rep.expected.profile?.sha256;
    expect(sha).toBe('62b5f843fefa8e39f3c35e3cccc118a181efff0eb66f573af8090f1b247f406a');
    expect(switchCheck(rep)).toEqual({
      check: 'profile-switch',
      ok: true,
      expected: `--devicelab-profile or --devicelab-gpu-profile: record ${RTX_5070_TI_PILOT_RECORD}, sha256 ${sha}`,
      actual: `--envbuild-profile: record ${RTX_5070_TI_PILOT_RECORD}, sha256 ${sha}`,
      note: 'capture was launched with this exact profile file (record id and SHA-256 match)',
    });
    // the new dataset field: measured driver of the anchor, reported by the (stock) session
    expect(c.fields.find((f) => f.path === 'identity.driverVersion')).toMatchObject({
      scope: 'profile',
      status: 'match',
      gating: true,
    });
    expect(c.verdict).toBe('pass');
    for (const L of DETERMINISTIC) expect(c.scores[L]?.exactMatchRate).toBe(1);
    expect(summarise(rep)).toContain(
      `  profile --envbuild-profile: record ${RTX_5070_TI_PILOT_RECORD}, sha256 ${sha} (capture`,
    );
  });

  it('fails the profile-switch check on a record id or SHA-256 mismatch, without changing the verdict', () => {
    const { profile, text } = exampleProfile();
    const sha = (r: GpuCompareReport) => switchCheck(r);
    const edited = compareCaptures({ captures: [kit021Capture()], profile, profileText: `${text} ` });
    expect(sha(edited)).toMatchObject({
      ok: false,
      note: 'the profile file used for the capture differs from the --profile file (SHA-256)',
    });
    expect(edited.captures[0]?.verdict).toBe('pass'); // preconditions are reported, not classified

    const other = compareCaptures({ captures: [kit021Capture()], profile: p5080, profileText: JSON.stringify(p5080) });
    expect(sha(other)?.ok).toBe(false);
    expect(sha(other)?.note).toBe(
      `capture was launched with a profile of record ${RTX_5070_TI_PILOT_RECORD}, compared with record ${RTX_5080_RECORD}; ` +
        'the profile file used for the capture differs from the --profile file (SHA-256)',
    );
    expect(gatingIssues(other.captures[0]?.fields ?? [])).toEqual(IDENTITY_MISMATCHES);

    // record id alone when the profile text is not given
    const noText = compareCaptures({ captures: [kit021Capture()], profile });
    expect(sha(noText)).toMatchObject({ ok: true, note: 'record id matches; SHA-256 not comparable' });
    expect(noText.expected.profile?.sha256).toBeNull();
    const wrongRecord = compareCaptures({ captures: [kit021Capture()], profile: p5080 });
    expect(sha(wrongRecord)).toMatchObject({ ok: false });
  });

  it('reports runner errors, older captures and records without metadata.profile', () => {
    const { profile } = exampleProfile();
    const err = kit021Capture();
    (err.doc.metadata as NonNullable<CaptureDoc['metadata']>).profile = {
      switch: '--devicelab-profile',
      recordId: null,
      sha256: null,
      error: 'ENOENT',
    };
    expect(switchCheck(compareCaptures({ captures: [err], profile }))).toMatchObject({
      ok: false,
      actual: '--devicelab-profile: record ?, sha256 ?',
      note: 'the runner could not read the profile: ENOENT',
    });
    const old = kit021Capture();
    delete old.doc.metadata?.profile;
    expect(switchCheck(compareCaptures({ captures: [old], profile }))).toMatchObject({
      ok: true,
      actual: '--envbuild-profile=…',
    });
    // record mode (no profile): any recorded profile is accepted and reported
    const rec = compareCaptures({
      captures: [kit021Capture()],
      records: pilotRecords(),
      recordId: RTX_5070_TI_PILOT_RECORD,
    });
    expect(switchCheck(rec)).toMatchObject({ ok: true, note: 'capture was launched with the recorded profile' });
  });

  it('falls back from an unavailable metadata.host.gpu to the native part', () => {
    const c = kit021Capture();
    const host = c.doc.metadata?.host as { gpu?: unknown };
    host.gpu = { source: 'unavailable', pciVendor: null, pciDevice: null, driverVersion: null };
    const rep = compareCaptures({ captures: [c], profile: exampleProfile().profile });
    expect(rep.captures[0]?.hostGpu.source).toBe('capture native.vulkaninfo (not relabelled by the browser)');
    delete c.doc.native;
    delete host.gpu;
    // a profiled capture without a recorded host: metadata.gpu is relabelled, so the host is unknown
    const unknown = compareCaptures({ captures: [c], profile: exampleProfile().profile });
    expect(unknown.captures[0]?.hostGpu.device).toBeNull();
    expect(unknown.captures[0]?.sameModel).toBeNull();
  });
});

describe('classification', () => {
  it('knows layers and capability directions', () => {
    expect(layerOf('media.encodingInfo@edge')).toBe('E');
    expect(layerOf('spec.memoryGB')).toBe('meta');
    expect(limitClass('webgl2.params.MAX_TEXTURE_SIZE')).toBe('max');
    expect(limitClass('webgl2.params.MIN_PROGRAM_TEXEL_OFFSET')).toBe('min');
    expect(limitClass('webgl2.params.UNIFORM_BUFFER_OFFSET_ALIGNMENT')).toBe('alignment');
    expect(limitClass('webgpu.limits.minUniformBufferOffsetAlignment')).toBe('alignment');
    expect(limitClass('webgl2.params.RED_BITS')).toBe('host');
    expect(limitClass('identity.pci')).toBeNull();
  });

  it('classifies limits, sets, precision and host-kept values', () => {
    expect(compareValue('webgl2.params.MAX_TEXTURE_SIZE', 32768, 16384).status).toBe('lower');
    expect(compareValue('webgl2.params.MAX_TEXTURE_SIZE', 8192, 16384).status).toBe('mismatch');
    expect(compareValue('webgpu.limits.minStorageBufferOffsetAlignment', 32, 256).status).toBe('lower');
    expect(compareValue('webgl2.params.MAX_VIEWPORT_DIMS', [32768, 32768], [32767, 32767]).status).toBe('lower');
    expect(compareValue('webgl2.extensions', ['A', 'B'], ['A'])).toMatchObject({
      status: 'lower',
      missingItems: ['B'],
      jaccard: 0.5,
    });
    expect(compareValue('webgl2.extensions', ['A'], ['A', 'B'])).toMatchObject({
      status: 'mismatch',
      extraItems: ['B'],
    });
    expect(compareValue('webgl2.extensions', ['A', 'B'], ['B', 'A'])).toMatchObject({
      status: 'match',
      orderDiffers: true,
    });
    expect(compareValue('decisions.driverBugWorkarounds', ['a', 'b'], ['a']).status).toBe('mismatch');
    expect(compareValue('webgl2.params.RED_BITS', 10, 8)).toMatchObject({ status: 'not-comparable', hostKept: true });
    expect(
      compareValue('webgl1.precision', { 'V.HIGH_FLOAT': [127, 127, 23] }, { 'V.HIGH_FLOAT': [15, 15, 10] }).status,
    ).toBe('lower');
    expect(
      compareValue(
        'identity.pci',
        { vendor: '0x10de', device: '0x2c05', alternates: ['0x2c99'] },
        { vendor: '0x10DE', device: '0x2c99' },
      ).status,
    ).toBe('match');
    expect(compareValue('perf.webgl.drawCallUs', 0.2, 0.25)).toEqual({ metric: 'relative-error', relativeError: 0.25 });
    expect(
      compareValue(
        'media.decodingInfo',
        { a: { supported: true, smooth: true } },
        { a: { supported: true, smooth: false } },
      ),
    ).toEqual({ metric: 'exact', status: 'match', details: { hostDependentDiffs: ['a'] } });
  });

  it('confirms host limits with a baseline capture and rejects values below the host', () => {
    const base = pilotCaptures()[2]?.doc as CaptureDoc;
    const above: GpuCompareProfile = {
      gpu: {
        backends: { webgl: 'd3d11', webgpu: 'd3d12' },
        fields: {
          'webgl2.params.MAX_TEXTURE_SIZE': 32768,
          'webgl2.extensions': [
            ...((base.browserCapture?.layers?.A?.webgl2?.extensions as string[]) ?? []),
            'EXT_imaginary',
          ],
          'webgl2.params.UNIFORM_BUFFER_OFFSET_ALIGNMENT': 64,
          'webgl2.params.RED_BITS': 10,
          'webgpu.limits.maxBufferSize': 1,
        },
      },
    };
    const rep = compareCaptures({ captures: [{ doc: base }], profile: above, baseline: { doc: base } });
    const by = Object.fromEntries((rep.captures[0]?.fields ?? []).map((f) => [f.path, f]));
    expect(by['webgl2.params.MAX_TEXTURE_SIZE']).toMatchObject({ status: 'lower', hostLimit: { confirmed: true } });
    expect(by['webgl2.extensions']).toMatchObject({ status: 'lower', missingItems: ['EXT_imaginary'] });
    expect(by['webgl2.params.UNIFORM_BUFFER_OFFSET_ALIGNMENT']).toMatchObject({ status: 'lower' });
    expect(by['webgl2.params.RED_BITS']).toMatchObject({ status: 'not-comparable', hostKept: true, gating: false });
    expect(by['webgpu.limits.maxBufferSize']).toMatchObject({ status: 'mismatch' });
    expect(rep.captures[0]?.verdict).toBe('fail');
    expect(rep.aggregate.hostLimitedFields).toHaveLength(3);

    const lowerOnly: GpuCompareProfile = { gpu: { ...above.gpu, fields: { 'webgl2.params.MAX_TEXTURE_SIZE': 32768 } } };
    const limited = compareCaptures({ captures: [{ doc: base }], profile: lowerOnly });
    expect(limited.aggregate.verdict).toBe('pass-host-limited');
    expect(limited.captures[0]?.fields[0]?.hostLimit).toEqual({ confirmed: false });
  });

  it('marks ANGLE identity strings not comparable on another backend, and missing contexts as missing', () => {
    const doc = pilotCaptures()[0]?.doc as CaptureDoc;
    const prof: GpuCompareProfile = {
      gpu: {
        backends: { webgl: 'vulkan' },
        fields: { 'identity.webgl.unmaskedRenderer': 'x', 'webgl2.params.MAX_SAMPLES': 8 },
      },
    };
    if (doc.browserCapture?.layers?.A?.webgl2) doc.browserCapture.layers.A.webgl2.available = false;
    const rep = compareCaptures({ captures: [{ doc }], profile: prof });
    const by = Object.fromEntries((rep.captures[0]?.fields ?? []).map((f) => [f.path, f]));
    expect(by['identity.webgl.unmaskedRenderer']?.status).toBe('not-comparable');
    expect(by['webgl2.params.MAX_SAMPLES']).toMatchObject({ status: 'missing', gating: true });
    expect(rep.captures[0]?.preconditions.find((p) => p.check === 'webgl-backend')?.ok).toBe(false);
  });

  it('is deterministic and summarises', () => {
    const records = recordsWith(RTX_5080_RECORD);
    const a = compareCaptures({ captures: pilotCaptures(), profile: p5080, records });
    const b = compareCaptures({ captures: pilotCaptures().reverse(), profile: p5080, records });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const text = summarise(a);
    expect(text).toContain('MISMATCH identity.pci');
    expect(text).toContain('verdict FAIL');
  });

  it('plans enforcement probes from the profile and evaluates kit results', () => {
    const doc = pilotCaptures()[0]?.doc as CaptureDoc;
    const max = p5070.gpu.fields['webgl2.params.MAX_TEXTURE_SIZE'] as number;
    (doc.browserCapture as NonNullable<CaptureDoc['browserCapture']>).layers = {
      ...doc.browserCapture?.layers,
      enforcement: {
        probes: [
          {
            id: 'webgl2.tex2d-over-max',
            outcome: { kind: 'gl-error', value: 'INVALID_VALUE' },
            control: { kind: 'gl-error', value: 'NO_ERROR' },
          },
          {
            id: 'webgl2.renderbuffer-over-max',
            outcome: { kind: 'gl-error', value: 'NO_ERROR' },
            control: { kind: 'gl-error', value: 'NO_ERROR' },
          },
        ],
      },
    };
    const rep = compareCaptures({ captures: [{ doc }], profile: p5070, options: { profileOnly: true } });
    const tex = rep.enforcement.probes.find((p) => p.id === 'webgl2.tex2d-over-max');
    expect(tex?.params).toEqual({ width: max + 1 });
    const e = rep.captures[0]?.enforcement;
    expect(e).toMatchObject({ captured: true, pass: 1, fail: 1, notApplicable: 2 });
    expect(rep.enforcement.planned).toBe(e?.planned);
  });
});

describe('kit 0.3.0 DOM scene renders (render.<scene>[.<variantId>]@<dpr>x[.software])', () => {
  const scenesCap = kit030ScenesCapture;
  const sceneOf = (key: string): DomRenderCapture => {
    const s = scenesCap().doc.renders?.scenes?.find((x) => x.key === key);
    if (!s) throw new Error(`fixture has no ${key}`);
    return s;
  };
  const field = (value: unknown, notes?: string): DatasetRecordField =>
    ({
      value,
      provenance: 'measured',
      layer: 'render',
      confidence: { score: 0.95 },
      ...(notes ? { notes } : {}),
    }) as DatasetRecordField;
  const domFields = (): Record<string, DatasetRecordField> => ({
    'render.text-cjk@1x': field(domRenderValue(sceneOf('render.text-cjk@1x'))),
    'render.text-cjk@1.25x': field(domRenderValue(sceneOf('render.text-cjk@1.25x'))),
    'render.layout-zoom.zoom-90@1.5x': field(domRenderValue(sceneOf('render.layout-zoom.zoom-90@1.5x'))),
    // browser-scoped record keys after the DPR part
    'render.svg-basic@1x@edge': field(domRenderValue(sceneOf('render.svg-basic@1x'))),
    'render.svg-basic@1.25x@brave': field(domRenderValue(sceneOf('render.svg-basic@1.25x'))),
    // another GPU path, a DPR the capture did not render, a page version the capture did not render
    'render.svg-basic@1x.software': field(domRenderValue(sceneOf('render.svg-basic@1x'))),
    'render.svg-basic@2x': field(domRenderValue(sceneOf('render.svg-basic@1x'))),
    'render.images-scaling@1x': field({
      ...domRenderValue(sceneOf('render.images-scaling@1x')),
      pageSha256: 'f'.repeat(64),
    }),
    // a different render on other fonts
    'render.text-emoji@1x': field({
      ...domRenderValue(sceneOf('render.text-emoji@1x')),
      rgbaSha256: '0'.repeat(64),
      fonts: ['SegoeUIEmoji', 'SomeOtherFont'],
    }),
    'render.text-indic@1x': field(domRenderValue(sceneOf('render.text-cjk@1x'))),
  });
  const record = (id: string, name: string, device: string): DatasetRecord => ({
    id,
    recordClass: 'measured-reference',
    label: { text: `${name} DOM scene test record` },
    subject: { name, pciVendor: '0x10de', pciDevice: device, family: { architecture: 'blackwell' } },
    context: { browsers: ['edge-159.0.4402.78'], backends: { webgl: 'd3d11', webgpu: 'd3d12' } },
    fields: domFields(),
  });
  const records = (): DatasetRecordsFile => ({
    records: [
      record('gpurec-test-rtx-5070-ti-dom', 'NVIDIA GeForce RTX 5070 Ti', '0x2c05'),
      record('gpurec-test-rtx-5080-dom', 'NVIDIA GeForce RTX 5080', '0x2c02'),
    ],
  });
  const byPath = (rep: GpuCompareReport) => new Map((rep.captures[0]?.fields ?? []).map((f) => [f.path, f]));

  it('reads the DPR and GPU path as part of the key, not as a browser scope', () => {
    expect(domRenderKey('render.layout-zoom.zoom-90@1.25x.software@edge+brave')).toEqual({
      key: 'render.layout-zoom.zoom-90@1.25x.software',
      scene: 'layout-zoom',
      variantId: 'zoom-90',
      dpr: 1.25,
      gpuPath: 'software',
      scope: 'edge+brave',
    });
    expect(domRenderKey('render.text-cjk@1x')).toMatchObject({
      variantId: null,
      dpr: 1,
      gpuPath: 'hardware',
      scope: null,
    });
    for (const p of [
      'render.canvas2d-paths',
      'render.webgl-precision@edge',
      'render.webgpu-basic@run-011859',
      'media.encodingInfo@edge',
    ])
      expect(domRenderKey(p)).toBeNull();
    expect(baseOf('render.text-cjk@1.5x@edge')).toBe('render.text-cjk@1.5x');
    expect(scopeOf('render.text-cjk@1.5x@edge')).toBe('edge');
    expect(scopeOf('render.text-cjk@1.5x.software')).toBeNull();
    expect(baseOf('render.webgl-precision@edge')).toBe('render.webgl-precision');
    expect(scopeOf('render.webgl-precision@run-011859')).toBe('run-011859');
    expect(layerOf('render.text-cjk@1x.software')).toBe('render');
  });

  it('compares renders.scenes by scene, variant, DPR and GPU path; gating on the same card model', () => {
    const rep = compareCaptures({
      captures: [scenesCap()],
      records: records(),
      recordId: 'gpurec-test-rtx-5070-ti-dom',
    });
    const f = byPath(rep);
    expect(rep.captures[0]?.sameModel).toBe(true);
    expect(rep.captures[0]?.kitVersion).toBe('0.3.0');
    for (const p of [
      'render.text-cjk@1x',
      'render.text-cjk@1.25x',
      'render.layout-zoom.zoom-90@1.5x',
      'render.svg-basic@1x@edge',
    ])
      expect(f.get(p)).toMatchObject({ layer: 'render', metric: 'hash', status: 'match', gating: true });
    expect(f.get('render.svg-basic@1.25x@brave')).toMatchObject({
      status: 'not-comparable',
      reason: 'record value scoped to brave; capture is edge',
    });
    expect(f.get('render.svg-basic@1x.software')?.reason).toMatch(
      /^not rendered in this capture: GPU path differs \(expected software/,
    );
    expect(f.get('render.svg-basic@2x')?.reason).toMatch(/^not rendered in this capture: scene svg-basic has only /);
    expect(f.get('render.text-indic@1x')?.reason).toMatch(
      /^not rendered in this capture: scene text-indic not selected/,
    );
    expect(f.get('render.images-scaling@1x')?.reason).toMatch(/^scene page differs/);
    expect(f.get('render.text-emoji@1x')).toMatchObject({
      status: 'mismatch',
      gating: true,
      metric: 'hash',
      differingKeys: ['fonts'],
      expectedHash: '0'.repeat(64),
      actualHash: sceneOf('render.text-emoji@1x').rgbaSha256,
      reason: 'platform fonts differ: text pixels follow the host fonts',
    });
    expect(rep.captures[0]?.scores.render).toMatchObject({ hashFields: 5, hashEqualRate: 0.8, gating: true });
    expect(rep.captures[0]?.verdict).toBe('fail');
    expect(summarise(rep)).toContain('not comparable: 3 not rendered, 1 other browser, 1 scene page');
  });

  it('is informational on another card model, and not comparable without renders or on a failed render', () => {
    const other = compareCaptures({
      captures: [scenesCap()],
      records: records(),
      recordId: 'gpurec-test-rtx-5080-dom',
    });
    expect(other.captures[0]?.sameModel).toBe(false);
    const emoji = byPath(other).get('render.text-emoji@1x');
    expect(emoji).toMatchObject({ status: 'mismatch', gating: false });
    expect(emoji?.informational).toMatch(/pixels are not emulated/);
    expect(other.captures[0]?.verdict).toBe('pass');

    const noRenders = compareCaptures({
      captures: [kit021Capture()],
      records: records(),
      recordId: 'gpurec-test-rtx-5070-ti-dom',
    });
    for (const r of noRenders.captures[0]?.fields ?? [])
      if (r.path !== 'render.svg-basic@1.25x@brave') expect(r.reason).toMatch(/^no DOM scene renders in capture/);

    const failed = scenesCap();
    const R = failed.doc.renders as NonNullable<CaptureDoc['renders']>;
    R.scenes = R.scenes?.filter((x) => x.key !== 'render.text-cjk@1x');
    R.errors = [{ key: 'render.text-cjk@1x', scene: 'text-cjk', error: 'not rendered: the tab stopped answering' }];
    const rep = compareCaptures({ captures: [failed], records: records(), recordId: 'gpurec-test-rtx-5070-ti-dom' });
    expect(byPath(rep).get('render.text-cjk@1x')).toMatchObject({
      status: 'missing',
      gating: true,
      reason: 'render failed in capture: not rendered: the tab stopped answering',
    });
  });

  it.skipIf(!existsSync(COMPARE_MJS))('produces the same reports and summaries as compare.mjs', async () => {
    const ref = (await loadCompareMjs()) as NonNullable<Awaited<ReturnType<typeof loadCompareMjs>>>;
    const recs = records();
    const failed = scenesCap();
    const R = failed.doc.renders as NonNullable<CaptureDoc['renders']>;
    R.errors = [{ key: 'render.svg-basic@2x', scene: 'svg-basic', error: 'synthetic failure' }];
    const profile: GpuCompareProfile = {
      gpu: {
        record: 'gpurec-test-rtx-5070-ti-dom',
        backends: { webgl: 'd3d11', webgpu: 'd3d12' },
        fields: Object.fromEntries(Object.entries(domFields()).map(([k, v]) => [k, v.value])),
      },
    } as GpuCompareProfile;
    const inputs = [
      { captures: [scenesCap()], records: recs, recordId: 'gpurec-test-rtx-5070-ti-dom' },
      {
        captures: [scenesCap(), failed, kit021Capture()],
        records: recs,
        recordId: 'gpurec-test-rtx-5080-dom',
        options: { verbose: true },
      },
      { captures: [scenesCap()], profile, records: recs, options: { profileOnly: true } },
    ];
    for (const input of inputs) {
      const mine = asJson(compareCaptures({ ...input, rootDir: ROOT } as CompareInput));
      const theirs = asJson(ref.compareCaptures(input));
      expect(mine).toEqual(theirs);
      expect(summarise(mine)).toBe(ref.summarise(theirs));
      if (existsSync(AJV_DIR)) expect((await ref.validateReport(mine)).errors).toEqual([]);
    }
  });
});
