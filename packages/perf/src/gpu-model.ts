/**
 * GPU performance model hook (plans/07-performance.md Part E; research/gpu-dataset/phase0-plan.md section 3.2 rules
 * R-PERF-SCALE and R-PERF-HOST-BOUND). Scales an anchor card's measured layer-D microbenchmarks to a target card by
 * the ratio of public spec figures. Every output is `inferred`, so its fidelity is `predicted` (ADR 0010 section 5,
 * `fidelityOf`) until a hold-out validates the transfer.
 */
import { type Fidelity, fidelityOf } from '@devicelab/schema';

/** Minimal view of a GPU dataset record (research/gpu-dataset/records/*.json). */
export interface GpuDatasetRecord {
  id: string;
  fields: Record<string, { value: unknown; provenance?: string; unit?: string } | undefined>;
}

export type PerfScaleRule = 'R-PERF-SCALE' | 'R-PERF-HOST-BOUND';

export interface PerfMetricRule {
  /** `perf.*` field of the record. */
  field: string;
  rule: PerfScaleRule;
  /** `spec.*` field whose ratio scales the anchor value (R-PERF-SCALE only). */
  spec?: string;
  unit: string;
}

/**
 * phase0-plan section 3.2: FP32 TFLOPS for ALU, memory bandwidth for copy, pixel fill rate for fill
 * (R-PERF-SCALE, confidence 0.45); draw-call overhead and shader compile time unscaled (R-PERF-HOST-BOUND, 0.35).
 */
export const PERF_METRIC_RULES: readonly PerfMetricRule[] = Object.freeze([
  { field: 'perf.webgpu.fmaChainGflops', rule: 'R-PERF-SCALE', spec: 'spec.fp32Tflops', unit: 'GFLOP/s' },
  { field: 'perf.webgpu.copyBandwidthGBs', rule: 'R-PERF-SCALE', spec: 'spec.memoryBandwidthGBs', unit: 'GB/s' },
  { field: 'perf.webgl.blendFillGpixs', rule: 'R-PERF-SCALE', spec: 'spec.pixelFillGpixs', unit: 'Gpix/s' },
  { field: 'perf.webgl.drawCallUs', rule: 'R-PERF-HOST-BOUND', unit: 'us' },
  { field: 'perf.webgl.shaderCompileMs', rule: 'R-PERF-HOST-BOUND', unit: 'ms' },
]);

export const RULE_CONFIDENCE: Readonly<Record<PerfScaleRule, number>> = Object.freeze({
  'R-PERF-SCALE': 0.45,
  'R-PERF-HOST-BOUND': 0.35,
});

export interface PredictedMetric {
  field: string;
  value: number;
  unit: string;
  method: PerfScaleRule;
  /** Target spec / anchor spec (1 for host-bound metrics). */
  factor: number;
  provenance: 'inferred';
  confidence: number;
  fidelity: Fidelity;
  /** `<recordId>#<field>` inputs. */
  basis: string[];
}

function num(rec: GpuDatasetRecord, field: string): number | undefined {
  const v = rec.fields[field]?.value;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

/**
 * Predicts the target card's microbenchmark expectations from an anchor record (its measured `perf.*` and public
 * `spec.*` fields) and the target's public `spec.*` fields: `anchor * (target spec / anchor spec)`. Metrics whose
 * inputs are missing are skipped.
 */
export function predictGpuPerf(anchor: GpuDatasetRecord, target: GpuDatasetRecord): PredictedMetric[] {
  const out: PredictedMetric[] = [];
  for (const m of PERF_METRIC_RULES) {
    const a = num(anchor, m.field);
    if (a === undefined) continue;
    let factor = 1;
    const basis = [`${anchor.id}#${m.field}`];
    if (m.rule === 'R-PERF-SCALE' && m.spec) {
      const as = num(anchor, m.spec);
      const ts = num(target, m.spec);
      if (as === undefined || ts === undefined) continue;
      factor = ts / as;
      basis.push(`${anchor.id}#${m.spec}`, `${target.id}#${m.spec}`);
    }
    out.push({
      field: m.field,
      value: Math.round(a * factor * 1000) / 1000,
      unit: m.unit,
      method: m.rule,
      factor,
      provenance: 'inferred',
      confidence: RULE_CONFIDENCE[m.rule],
      // The model's output is a reported expectation built from inferred data: predicted, never exact.
      fidelity: fidelityOf('reported', 'inferred'),
      basis,
    });
  }
  return out;
}

/**
 * Lite GPU-time rate (plans/07 E2) from throughput expectations: `host / target` for a higher-is-better metric,
 * the same convention as the CPU `rate_c` (plans/07 A2 step 4). Above 1 the host GPU is faster and GPU time on the
 * lite clock is stretched by this factor.
 */
export function gpuRate(hostThroughput: number, targetThroughput: number): number {
  if (!(hostThroughput > 0) || !(targetThroughput > 0)) throw new RangeError('throughputs must be positive');
  return hostThroughput / targetThroughput;
}
