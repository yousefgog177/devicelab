import { readFileSync } from 'node:fs';
import { REASON_CODES } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { type GpuDatasetRecord, gpuRate, planGpuClocks, predictGpuPerf } from '../src/index.js';

const recordsPath = new URL('../../../research/gpu-dataset/records/nvidia-blackwell-reference.json', import.meta.url);
const dataset = JSON.parse(readFileSync(recordsPath, 'utf8')) as { records: GpuDatasetRecord[] };
const byId = (id: string): GpuDatasetRecord => {
  const r = dataset.records.find((x) => x.id === id);
  if (!r) throw new Error(`missing record ${id}`);
  return r;
};
const anchor = byId('gpurec-nvidia-rtx-5070-ti-reference-win11');

describe('GPU perf model (R-PERF-SCALE, phase0-plan section 3.2)', () => {
  it('reproduces the dataset inferred perf.* values for every inferred card', () => {
    const inferred = dataset.records.filter((r) => r.id !== anchor.id);
    expect(inferred.length).toBe(3);
    for (const target of inferred) {
      const predicted = predictGpuPerf(anchor, target);
      expect(predicted).toHaveLength(5);
      for (const p of predicted) {
        const stored = target.fields[p.field]?.value as number;
        expect(p.value, `${target.id} ${p.field}`).toBeCloseTo(stored, 2);
      }
    }
  });
  it('labels outputs inferred and predicted with the rule confidence', () => {
    const p = predictGpuPerf(anchor, byId('gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti'));
    const fma = p.find((x) => x.field === 'perf.webgpu.fmaChainGflops');
    expect(fma).toMatchObject({
      method: 'R-PERF-SCALE',
      provenance: 'inferred',
      fidelity: 'predicted',
      confidence: 0.45,
    });
    expect(fma?.factor).toBeCloseTo(56.3 / 43.9);
    expect(fma?.basis).toContain('gpurec-nvidia-rtx-5080-inferred-from-rtx-5070-ti#spec.fp32Tflops');
    const draw = p.find((x) => x.field === 'perf.webgl.drawCallUs');
    expect(draw).toMatchObject({ method: 'R-PERF-HOST-BOUND', factor: 1, confidence: 0.35, fidelity: 'predicted' });
  });
  it('skips metrics with missing spec inputs', () => {
    const p = predictGpuPerf(anchor, { id: 'x', fields: { 'spec.fp32Tflops': { value: 10 } } });
    expect(p.map((x) => x.field)).toEqual([
      'perf.webgpu.fmaChainGflops',
      'perf.webgl.drawCallUs',
      'perf.webgl.shaderCompileMs',
    ]);
  });
  it('gpuRate follows the rate_c convention', () => {
    expect(gpuRate(8353.661, 5250)).toBeCloseTo(1.591, 3);
    expect(() => gpuRate(0, 1)).toThrow(RangeError);
  });
});

describe('GPU clock locks (plans/07 E1, plans/04 section 11.5)', () => {
  const target = {
    vendor: 'nvidia' as const,
    model: 'RTX 3060 Laptop',
    gpuClockMHz: [210, 1425] as [number, number],
    memoryClockMHz: [405, 7001] as [number, number],
    powerLimitW: 80,
  };
  const host = { vendor: 'nvidia' as const, model: 'RTX 3060 Laptop', index: 1, admin: true };

  it('plans nvidia-smi commands that need admin, unexecuted', () => {
    const p = planGpuClocks(target, host);
    expect(p.commands.map((c) => c.argv)).toEqual([
      ['nvidia-smi', '-i', '1', '--persistence-mode=1'],
      ['nvidia-smi', '-i', '1', '--lock-gpu-clocks=210,1425'],
      ['nvidia-smi', '-i', '1', '--lock-memory-clocks=405,7001'],
      ['nvidia-smi', '-i', '1', '--power-limit=80'],
    ]);
    expect(p.commands.every((c) => c.requiresAdmin && c.executed === false)).toBe(true);
    expect(p.commands[1]?.undo).toEqual(['nvidia-smi', '-i', '1', '--reset-gpu-clocks']);
    expect(p.entry).toMatchObject({ expected: 'close', mechanism: 'host', field: 'performance.gpu.clocks' });
    expect(p.entry.reason).toBeUndefined();
  });
  it('status follows elevation', () => {
    const noAdmin = planGpuClocks(target, { ...host, admin: false });
    expect(noAdmin.entry).toMatchObject({ expected: 'unsupported', reason: { code: 'host-limited' } });
    expect(noAdmin.commands.length).toBeGreaterThan(0);
    const { admin: _, ...unchecked } = host;
    expect(planGpuClocks(target, unchecked).entry.reason?.code).toBe('unknown-input');
  });
  it('wrong host GPU, missing clocks, AMD, Intel', () => {
    const wrong = planGpuClocks(target, { ...host, model: 'RTX 4090' });
    expect(wrong.entry.reason?.code).toBe('host-limited');
    expect(wrong.commands).toHaveLength(0);
    const { gpuClockMHz: _, ...noClocks } = target;
    expect(planGpuClocks(noClocks, host).entry.reason?.code).toBe('unknown-input');
    const amd = planGpuClocks(
      { vendor: 'amd', model: 'RX 7600M', gpuClockMHz: [500, 2000], powerLimitW: 90 },
      { vendor: 'amd', model: 'RX 7600M', admin: true },
    );
    expect(amd.commands[0]?.argv).toEqual(['rocm-smi', '-d', '0', '--setperfdeterminism', '2000']);
    expect(amd.entry.expected).toBe('close');
    const intel = planGpuClocks({ vendor: 'intel', model: 'Iris Xe' }, { vendor: 'intel', model: 'Iris Xe' });
    expect(intel.commands).toHaveLength(0);
    expect(intel.entry.expected).toBe('close');
    for (const e of [wrong.entry, amd.entry, intel.entry]) {
      if (e.reason) expect(REASON_CODES).toContain(e.reason.code);
    }
  });
});
