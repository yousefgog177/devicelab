import { describe, expect, it } from 'vitest';
import {
  applyCalibration,
  type DatasetRecord,
  type DatasetRecordField,
  type GpuLayer,
  type InferenceFn,
  runHoldOut,
  wilsonInterval,
  Z_90,
} from '../src/index.js';
import { pilotRecords } from './fixtures.js';

// ---------------------------------------------------------------------------------------------------------------
// synthetic family: three measured cards of one architecture, plus a lone card of another
// ---------------------------------------------------------------------------------------------------------------

const measured = (value: unknown, layer: GpuLayer): DatasetRecordField => ({
  value,
  layer,
  provenance: 'measured',
  confidence: { score: 0.9, band: 'high' },
});
const pub = (value: unknown): DatasetRecordField => ({
  value,
  layer: 'meta',
  provenance: 'public',
  confidence: { score: 0.9 },
});

interface CardSpec {
  device: string;
  family?: string;
  tflops: number;
  samples: number;
  extensions: string[];
  fma: number;
  drawCall: number;
  skia: string;
}

function card(s: CardSpec): DatasetRecord {
  const family = s.family ?? 'test-arch';
  return {
    id: `gpurec-test-${s.device}`,
    recordClass: 'measured-pilot',
    label: { text: 'synthetic', reference: false },
    subject: {
      name: `Test ${s.device}`,
      pciVendor: '0x1234',
      pciDevice: s.device,
      family: { id: family, architecture: family },
    },
    context: { browsers: ['edge-159.0.0.0'], backends: { webgl: 'd3d11 (ANGLE)', webgpu: 'd3d12 (Dawn)' } },
    fields: {
      'identity.pci': { ...pub({ vendor: '0x1234', device: s.device }), layer: 'A' },
      'spec.fp32Tflops': pub(s.tflops),
      'webgl2.params.MAX_TEXTURE_SIZE': measured(16384, 'A'),
      'webgl2.params.MAX_SAMPLES': measured(s.samples, 'A'),
      'webgl2.extensions': measured(s.extensions, 'A'),
      'perf.webgpu.fmaChainGflops': measured(s.fma, 'D'),
      'perf.webgl.drawCallUs': measured(s.drawCall, 'D'),
      'decisions.skiaBackend': measured(s.skia, 'C'),
    },
  };
}

const RULE_OF: Record<string, string> = {
  'webgl2.params.MAX_TEXTURE_SIZE': 'R-CAPS',
  'webgl2.params.MAX_SAMPLES': 'R-CAPS',
  'webgl2.extensions': 'R-EXT',
  'perf.webgpu.fmaChainGflops': 'R-PERF-SCALE',
  'perf.webgl.drawCallUs': 'R-PERF-HOST-BOUND',
  'decisions.skiaBackend': 'R-BAD',
  'render.scene': 'R-PIXELS',
};

const seen: string[] = [];
/** Copies from the first anchor (by id); scales FMA throughput by the public FP32 figure, as R-PERF-SCALE does. */
const infer: InferenceFn = (target, anchors) => {
  seen.push(...Object.values(target.publicFields).map((f) => String(f.provenance)));
  const anchor = anchors[0] as DatasetRecord;
  const out: Record<string, DatasetRecordField> = {};
  for (const [path, rule] of Object.entries(RULE_OF)) {
    let value = anchor.fields[path]?.value;
    if (path === 'render.scene') value = { rgbaSha256: 'none' };
    if (rule === 'R-PERF-SCALE') {
      const t = target.publicFields['spec.fp32Tflops']?.value as number;
      const a = anchor.fields['spec.fp32Tflops']?.value as number;
      value = (value as number) * (t / a);
    }
    out[path] = { value, provenance: 'inferred', method: rule, status: 'unverified', confidence: { score: 0.5 } };
  }
  return out;
};

const FAMILY = [
  card({ device: '0x0001', tflops: 10, samples: 8, extensions: ['a', 'b'], fma: 1000, drawCall: 0.1, skia: 'X' }),
  card({ device: '0x0002', tflops: 20, samples: 8, extensions: ['a', 'b'], fma: 2000, drawCall: 0.3, skia: 'Y' }),
  card({ device: '0x0003', tflops: 30, samples: 16, extensions: ['a', 'b', 'c'], fma: 3300, drawCall: 0.1, skia: 'Z' }),
  card({
    device: '0x0009',
    family: 'other-arch',
    tflops: 5,
    samples: 4,
    extensions: [],
    fma: 1,
    drawCall: 1,
    skia: 'Q',
  }),
];

describe('leave-one-card-out hold-out (phase0-plan §3.4)', () => {
  const rep = runHoldOut(FAMILY, infer, {
    defaultConfidence: { 'R-CAPS': 0.85, 'R-PERF-SCALE': 0.45 },
    includeComparisons: true,
  });
  const rule = (r: string) => rep.rules.find((x) => x.rule === r && x.family === 'test-arch');

  it('holds out every card of a family with at least two cards, and skips lone cards', () => {
    expect(rep.families).toEqual([
      expect.objectContaining({ family: 'other-arch', measuredCards: 1, heldOut: false }),
      expect.objectContaining({ family: 'test-arch', measuredCards: 3, heldOut: true }),
    ]);
    expect(rep.folds.map((f) => [f.heldOutRecord, f.anchors])).toEqual([
      ['gpurec-test-0x0001', ['gpurec-test-0x0002', 'gpurec-test-0x0003']],
      ['gpurec-test-0x0002', ['gpurec-test-0x0001', 'gpurec-test-0x0003']],
      ['gpurec-test-0x0003', ['gpurec-test-0x0001', 'gpurec-test-0x0002']],
    ]);
    // render.scene has no measured value in the held-out records
    expect(rep.folds.every((f) => f.unmatched === 1)).toBe(true);
    // the inference function only ever saw public fields of the held-out card
    expect(new Set(seen)).toEqual(new Set(['public']));
  });

  it('computes the exact-match rate per rule with the 90% Wilson lower bound under 20 cards', () => {
    const caps = rule('R-CAPS');
    // 2 fields x 3 cards; MAX_SAMPLES of card 3 (16) is predicted as 8
    expect(caps).toMatchObject({
      kind: 'discrete',
      n: 6,
      cards: 3,
      exactMatches: 5,
      exactRate: 0.8333,
      defaultConfidence: 0.85,
    });
    const lower = wilsonInterval(5 / 6, 3, Z_90).lower;
    expect(caps?.wilsonLower90).toBeCloseTo(lower, 4);
    expect(caps?.calibratedConfidence).toBeCloseTo(lower, 4);
    expect(caps?.band).toBe(lower >= 0.5 ? 'medium' : 'low');
    expect(caps?.demoted).toBe(false);

    const ext = rule('R-EXT');
    expect(ext).toMatchObject({ n: 3, exactMatches: 2, exactRate: 0.6667, jaccardMean: 0.8889 });
  });

  it('computes MAPE and the worst case for performance rules, with confidence 1 − MAPE/0.5 clipped to [0.1, 0.9]', () => {
    const scale = rule('R-PERF-SCALE');
    // predictions 1000 (exact), 2000 (exact), 3000 vs 3300 (APE 0.0909)
    expect(scale).toMatchObject({ kind: 'performance', n: 3, mape: 0.0303, worstApe: 0.0909, withinToleranceRate: 1 });
    expect(scale?.worstField).toBe('gpurec-test-0x0003#perf.webgpu.fmaChainGflops');
    expect(scale?.calibratedConfidence).toBe(0.9); // 1 − 0.0303/0.5 = 0.939, clipped
    expect(scale?.reportAs).toBe('predicted');

    const host = rule('R-PERF-HOST-BOUND');
    // APE 2.0, 0.667, 0 -> MAPE 0.8889 -> 1 − 1.78 clipped to 0.1; within tolerance 1/3 -> demoted
    expect(host).toMatchObject({
      mape: 0.8889,
      worstApe: 2,
      calibratedConfidence: 0.1,
      demoted: true,
      band: 'low',
      reportAs: 'predicted, low',
    });
  });

  it('demotes a discrete rule whose hold-out rate is below 0.5', () => {
    expect(rule('R-BAD')).toMatchObject({
      exactRate: 0,
      demoted: true,
      band: 'low',
      calibratedConfidence: 0,
      reportAs: 'predicted, low',
    });
  });

  it('pools rules over families and keeps per-field comparisons on request', () => {
    expect(rep.byRule.map((r) => r.rule)).toEqual(['R-BAD', 'R-CAPS', 'R-EXT', 'R-PERF-HOST-BOUND', 'R-PERF-SCALE']);
    expect(rep.byRule.every((r) => r.family === '*')).toBe(true);
    const wrong = rep.comparisons?.find((c) => c.path === 'webgl2.params.MAX_SAMPLES' && !c.exact);
    expect(wrong).toMatchObject({ heldOutRecord: 'gpurec-test-0x0003', predicted: 8, measured: 16 });
  });

  it('counts comparisons instead of cards when asked', () => {
    const alt = runHoldOut(FAMILY, infer, { wilsonUnit: 'comparison' });
    const caps = alt.rules.find((r) => r.rule === 'R-CAPS');
    expect(caps?.wilsonLower90).toBeCloseTo(wilsonInterval(5 / 6, 6, Z_90).lower, 4);
    expect(caps?.calibratedConfidence).toBeGreaterThan(rule('R-CAPS')?.calibratedConfidence ?? 1);
  });

  it('uses the observed rate, capped at 0.9, from 20 held-out cards on', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      card({
        device: `0x${(i + 16).toString(16).padStart(4, '0')}`,
        tflops: 10,
        samples: 8,
        extensions: ['a'],
        fma: 1,
        drawCall: 1,
        skia: 'S',
      }),
    );
    const r = runHoldOut(many, infer).rules.find((x) => x.rule === 'R-CAPS');
    expect(r).toMatchObject({ cards: 20, exactRate: 1, calibratedConfidence: 0.9, band: 'high' });
    expect(r?.wilsonLower90).toBeUndefined();
  });

  it('applies calibrated confidences to an inferred record', () => {
    const target: DatasetRecord = {
      ...(FAMILY[0] as DatasetRecord),
      id: 'gpurec-test-inferred',
      recordClass: 'inferred',
      fields: {
        'webgl2.params.MAX_SAMPLES': {
          value: 8,
          provenance: 'inferred',
          method: 'R-CAPS',
          status: 'unverified',
          confidence: { score: 0.85 },
        },
        'perf.webgl.drawCallUs': {
          value: 0.1,
          provenance: 'inferred',
          method: 'R-PERF-HOST-BOUND',
          confidence: { score: 0.35 },
        },
        'webgl2.params.X': { value: 1, provenance: 'inferred', method: 'R-UNVALIDATED', confidence: { score: 0.7 } },
        'spec.fp32Tflops': pub(10),
      },
    };
    const out = applyCalibration(target, rep);
    expect(out.fields['webgl2.params.MAX_SAMPLES']?.confidence?.score).toBe(rule('R-CAPS')?.calibratedConfidence);
    expect(out.fields['perf.webgl.drawCallUs']?.confidence).toMatchObject({ score: 0.1, band: 'low' });
    expect(out.fields['perf.webgl.drawCallUs']?.confidence?.basis).toContain('demoted');
    expect(out.fields['webgl2.params.X']?.confidence?.score).toBe(0.7);
    expect(out.fields['spec.fp32Tflops']).toBe(target.fields['spec.fp32Tflops']);
  });
});

describe('hold-out on the real dataset', () => {
  it('has nothing to hold out with one measured Blackwell card', () => {
    const rep = runHoldOut(pilotRecords().records, () => ({}));
    expect(rep.families).toEqual([
      expect.objectContaining({ family: 'nvidia-blackwell', measuredCards: 1, measuredRecords: 1, heldOut: false }),
    ]);
    expect(rep.folds).toEqual([]);
    expect(rep.rules).toEqual([]);
  });
});
