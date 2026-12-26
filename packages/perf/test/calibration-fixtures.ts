import { mulberry32 } from '../src/bootstrap.js';
import type { CpuCategory } from '../src/calibration.js';
import { buildCalibrationRecord, type CalibrationRecord, type RecordInput } from '../src/calibration-record.js';
import { CPU_SUITE_WORKLOADS, type WorkloadSample } from '../src/cpu-suite.js';

/** Synthetic suite passes: each workload takes `baseMs * speed[category]^-1` with seeded relative noise `noise`. */
export function syntheticPasses(
  count: number,
  opts: { noise?: number; speed?: Partial<Record<CpuCategory, number>>; seed?: number; scale?: number } = {},
): WorkloadSample[][] {
  const rand = mulberry32(opts.seed ?? 7);
  const noise = opts.noise ?? 0.01;
  const scale = opts.scale ?? 1;
  const passes: WorkloadSample[][] = [];
  for (let p = 0; p < count; p++) {
    passes.push(
      CPU_SUITE_WORKLOADS.map((w, i) => {
        const units = Math.max(1, Math.round(scale * w.unitsPerScale));
        const base = (20 + i * 3) * scale;
        const speed = opts.speed?.[w.category] ?? 1;
        return { id: w.id, units, ms: (base / speed) * (1 + noise * (2 * rand() - 1)), checksum: 1000 + i };
      }),
    );
  }
  return passes;
}

export const HOST = {
  cpu: '12th Gen Intel(R) Core(TM) i9-12900KF',
  logicalProcessors: 24,
  arch: 'x64',
  os: 'windows-10.0.26300',
  memoryGB: 32,
} as const;

export const BROWSER = {
  name: 'edge',
  version: '159.0.4402.78',
  product: 'Edg/159.0.4402.78',
  headless: true,
} as const;

export function syntheticRecord(
  over: Partial<RecordInput> = {},
  passOpts: Parameters<typeof syntheticPasses>[1] = {},
): CalibrationRecord {
  return buildCalibrationRecord({
    host: { ...HOST },
    browser: { ...BROWSER },
    scale: 1,
    passes: syntheticPasses(9, passOpts),
    load: { busyBefore: 0.05, busyAfter: 0.04 },
    durationMs: 7000,
    createdAt: '2026-12-26T10:00:00Z',
    bootstrap: { resamples: 500 },
    ...over,
  });
}
