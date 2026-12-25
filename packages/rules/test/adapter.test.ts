// The ResolvedProfile adapter: a schema ResolvedProfile (as @devicelab/profiles produces it) becomes the rules' view,
// and violations become schema RuleFindings. The resolution is built by hand here (rules does not depend on profiles).

import type { GpuPart, PartFile, ResolvedProfile } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { checkResolved, createRuleCheck, flattenProvenance, toRulesProfile } from '../src/index.js';
import { readResearch } from './fixtures.js';

const gpuPart = readResearch<GpuPart>('research/gpu-dataset/parts/gpu/nvidia-rtx-5070-ti.json');

const displayPart: PartFile = {
  kind: 'display',
  id: '1440p-125pct',
  version: 1,
  data: {
    width: 2560,
    height: 1440,
    scaleFactor: 1.25,
    avail: { left: 0, top: 0, width: 2048, height: 1104 },
    colorDepth: 24,
    hdr: false,
  },
  provenance: { data: { record: 'example:hand-written' } },
};

function resolved(gpuOverride: Record<string, unknown> = {}, display: Record<string, unknown> = {}): ResolvedProfile {
  const profileSource = 'profile:adapter-test';
  return {
    schemaVersion: 1,
    id: 'adapter-test',
    value: {
      id: 'adapter-test',
      schemaVersion: 1,
      tags: [],
      sources: [],
      locale: 'en-US',
      timezone: 'UTC',
      browser: { name: 'edge', version: '159.0.4402.72', settings: { zoom: 1 } },
      os: { name: 'windows', version: '11', build: '26300' },
      gpu: { ...gpuPart.data, ref: 'gpu/nvidia-rtx-5070-ti', backend: 'd3d11', ...gpuOverride },
      display: { ...displayPart.data, ref: 'display/1440p-125pct', ...display } as never,
      memory: { deviceMemoryGB: 16 },
    },
    provenance: {
      gpu: [{ layer: 'part', source: 'part:gpu/nvidia-rtx-5070-ti', path: 'data', op: 'set' }],
      'gpu.backend': [{ layer: 'profile', source: profileSource, path: 'gpu.backend', op: 'set' }],
      ...(Object.keys(gpuOverride).includes('webgl2')
        ? {
            'gpu.webgl2.d3d11.MAX_SAMPLES': [
              {
                layer: 'profile' as const,
                source: profileSource,
                path: 'gpu.webgl2.d3d11.MAX_SAMPLES',
                op: 'set' as const,
              },
              {
                layer: 'part' as const,
                source: 'part:gpu/nvidia-rtx-5070-ti',
                path: 'data.webgl2.d3d11.MAX_SAMPLES',
                op: 'set' as const,
              },
            ],
          }
        : {}),
      display: [{ layer: 'part', source: 'part:display/1440p-125pct', path: 'data', op: 'set' }],
    },
    sources: {
      'part:gpu/nvidia-rtx-5070-ti': {
        layer: 'part',
        label: 'part gpu/nvidia-rtx-5070-ti v1',
        kind: 'gpu',
        id: 'nvidia-rtx-5070-ti',
        version: 1,
        provenance: gpuPart.provenance,
      },
      'part:display/1440p-125pct': {
        layer: 'part',
        label: 'part display/1440p-125pct v1',
        kind: 'display',
        id: '1440p-125pct',
        version: 1,
        provenance: displayPart.provenance ?? {},
      },
      [profileSource]: { layer: 'profile', label: 'profile adapter-test' },
    },
    parts: [
      { ref: 'gpu/nvidia-rtx-5070-ti', kind: 'gpu', id: 'nvidia-rtx-5070-ti', version: 1, usedAt: 'gpu' },
      { ref: 'display/1440p-125pct', kind: 'display', id: '1440p-125pct', version: 1, usedAt: 'display' },
    ],
    layers: [],
    partFiles: { 'gpu/nvidia-rtx-5070-ti': gpuPart, 'display/1440p-125pct': displayPart },
  };
}

describe('toRulesProfile', () => {
  it('maps the display to the rules view (physical, avail as a size)', () => {
    const p = toRulesProfile(resolved());
    expect(p.display).toMatchObject({
      ref: 'display/1440p-125pct',
      physical: { width: 2560, height: 1440 },
      scaleFactor: 1.25,
      avail: { width: 2048, height: 1104 },
    });
    expect(p.display?.css).toBeUndefined();
  });

  it('flattens provenance to the entry each value takes from its source', () => {
    const flat = flattenProvenance(resolved());
    expect(flat['gpu.webgl.d3d11.MAX_TEXTURE_SIZE']).toMatchObject({ provenance: 'measured' });
    expect(flat['gpu.pci']).toMatchObject({ provenance: 'public' });
    expect(flat.display).toMatchObject({ record: 'example:hand-written' });
    // A value the profile overwrote no longer carries the part's label.
    expect(flattenProvenance(resolved({ webgl2: { d3d11: { MAX_SAMPLES: 4 } } }))['gpu.webgl2.d3d11.MAX_SAMPLES']).toBe(
      undefined,
    );
  });
});

describe('checkResolved and createRuleCheck', () => {
  it('passes the consistent resolution and reads parts from partFiles', () => {
    const result = checkResolved(resolved());
    expect(result.errors).toBe(0);
    expect(result.outcomes.find((o) => o.rule === 'gpu.webgl-limits-match')?.status).toBe('passed');
  });

  it('returns schema RuleFindings for the resolver hook', () => {
    const check = createRuleCheck();
    const bad = resolved({}, { css: { width: 2560, height: 1440 } });
    const findings = check(bad);
    expect(findings).toContainEqual(
      expect.objectContaining({ rule: 'display.size-matches-scale', severity: 'error', path: 'display.css' }),
    );
    expect(findings.every((f) => Array.isArray(f.cites) && f.cites.length > 0)).toBe(true);
  });
});
