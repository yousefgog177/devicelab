import { describe, expect, it } from 'vitest';
import { SourceRecord } from '../src/index.js';

const example = {
  id: 'rec-gpu-0x10de-0x2520-webgl2-d3d11-MAX_TEXTURE_SIZE',
  subject: { kind: 'gpu', id: 'nvidia-rtx-3060-laptop' },
  path: 'webgl2.d3d11.MAX_TEXTURE_SIZE',
  value: 16384,
  sources: [
    {
      kind: 'probe',
      run: 'harvest/2027-01-14/win11-chrome-132/probe-0007.json',
      host: 'pool-win-07',
      browser: 'chrome 132.0.6834.83',
      driver: '566.36',
    },
    {
      kind: 'dataset',
      name: 'gpuinfo.org',
      url: 'https://opengl.gpuinfo.org/displayreport.php?id=1',
      retrieved: '2027-01-10',
    },
  ],
  crossCheck: { verdict: 'agree', by: 'crosscheck-agent', at: '2027-01-15' },
  review: { state: 'approved', by: 'data-owner-gpu', at: '2027-01-15' },
  validFrom: '2027-01-14',
};

describe('SourceRecord', () => {
  it('accepts the plans/03 section 5 example', () => {
    expect(SourceRecord.safeParse(example).success).toBe(true);
  });
  it('accepts labelled records with their evidence', () => {
    const measured = { ...example, provenance: 'measured', confidence: { band: 'high', score: 0.95 } };
    expect(SourceRecord.safeParse(measured).success).toBe(true);
    const inferred = {
      ...example,
      sources: [{ kind: 'dataset', name: 'gpuinfo.org', retrieved: '2027-01-10' }],
      provenance: 'inferred',
      confidence: { band: 'high', score: 0.85 },
      method: 'R-ARCH-INHERIT-D3D11CAPS',
      basis: ['research/gpu-dataset/records/x.json#field'],
      status: 'unverified',
    };
    expect(SourceRecord.safeParse(inferred).success).toBe(true);
  });
  it('rejects labels without their evidence', () => {
    const publicOnly = [{ kind: 'dataset', name: 'gpuinfo.org', retrieved: '2027-01-10' }];
    // measured without a probe source
    expect(
      SourceRecord.safeParse({
        ...example,
        sources: publicOnly,
        provenance: 'measured',
        confidence: { band: 'high', score: 0.9 },
      }).success,
    ).toBe(false);
    // public with a capture
    expect(
      SourceRecord.safeParse({ ...example, provenance: 'public', confidence: { band: 'high', score: 0.9 } }).success,
    ).toBe(false);
    // inferred without method, or above 0.9
    expect(
      SourceRecord.safeParse({
        ...example,
        sources: publicOnly,
        provenance: 'inferred',
        confidence: { band: 'high', score: 0.85 },
        basis: ['x'],
        status: 'unverified',
      }).success,
    ).toBe(false);
    expect(
      SourceRecord.safeParse({
        ...example,
        sources: publicOnly,
        provenance: 'inferred',
        confidence: { band: 'high', score: 0.95 },
        method: 'R-X',
        basis: ['x'],
        status: 'unverified',
      }).success,
    ).toBe(false);
  });
  it('rejects records without sources or with a bad id', () => {
    expect(SourceRecord.safeParse({ ...example, sources: [] }).success).toBe(false);
    expect(SourceRecord.safeParse({ ...example, id: 'gpu-1' }).success).toBe(false);
  });
});
