import { describe, expect, it } from 'vitest';
import { basisAt, basisInfoAt, formatChain, provenanceAt, type ResolveOptions, resolveProfile } from '../src/index.js';
import { gpuPart, repo } from './fixtures.js';

const withGpu = (id: string, extra: Record<string, unknown> = {}, options: ResolveOptions = {}) =>
  resolveProfile(
    { id: 'gpu-prov', extends: 'win11-chromium-base', gpu: { ref: `gpu/${id}`, backend: 'd3d11' }, ...extra },
    { repository: repo(), ...options },
  );

describe('provenance inheritance', () => {
  it('a part value takes the entry of its exact path in the part provenance map', async () => {
    const r = await withGpu('nvidia-rtx-5070-ti');
    const info = r.provenance('gpu.webgl2.d3d11.MAX_SAMPLES');
    expect(info?.recordedAt).toBe('gpu');
    expect(info?.inherited).toBe(true);
    const step = info?.chain[0];
    expect(step).toMatchObject({
      layer: 'part',
      source: 'part:gpu/nvidia-rtx-5070-ti',
      path: 'data.webgl2.d3d11.MAX_SAMPLES',
    });
    expect(step?.file).toBeUndefined(); // memory repository
    expect(step?.entryPath).toBe('data.webgl2.d3d11.MAX_SAMPLES');
    // 0.9 on the non-reference pilot, 0.95-1.0 on a reference record (phase0-plan.md section 3.3)
    expect(step?.entry).toMatchObject({ provenance: 'measured', confidence: { band: 'high' } });
    expect((step?.entry as { confidence?: { score?: number } } | undefined)?.confidence?.score).toBeGreaterThanOrEqual(
      0.9,
    );
  });

  it('a path without an entry inherits its nearest ancestor (keys with dots included)', async () => {
    const r = await withGpu('nvidia-rtx-5070-ti');
    // The map has data.webgl.d3d11.precision but nothing below it.
    const info = r.provenance('gpu.webgl.d3d11.precision["FRAGMENT_SHADER.HIGH_FLOAT"]');
    expect(info?.chain[0]?.entryPath).toBe('data.webgl.d3d11.precision');
    expect(info?.chain[0]?.path).toBe('data.webgl.d3d11.precision["FRAGMENT_SHADER.HIGH_FLOAT"]');
    // data.pci has an entry; pci.vendor has none, so it inherits data.pci.
    expect(r.provenance('gpu.pci.vendor')?.chain[0]?.entryPath).toBe('data.pci');
    expect(r.provenance('gpu.pci.vendor')?.chain[0]?.entry).toMatchObject({ provenance: 'public' });
  });

  it('labels are carried unchanged: an inferred part stays inferred, with its rule', async () => {
    const r = await withGpu('nvidia-rtx-5070');
    const part = gpuPart('nvidia-rtx-5070') as { provenance: Record<string, unknown> };
    const entry = r.provenance('gpu.webgl2.d3d11.MAX_TEXTURE_SIZE')?.chain[0]?.entry;
    expect(entry).toEqual(part.provenance['data.webgl2.d3d11.MAX_TEXTURE_SIZE']);
    expect(entry).toMatchObject({ provenance: 'inferred', status: 'unverified' });
    expect((entry as { method: string }).method).toMatch(/^R-/);
    // No inferred-part value ever surfaces as measured.
    for (const key of Object.keys(part.provenance)) {
      const path = `gpu${key.slice('data'.length)}`;
      expect(r.provenance(path)?.chain[0]?.entry).not.toMatchObject({ provenance: 'measured' });
    }
  });

  it('an override keeps the overridden value in the chain', async () => {
    const override = { gpu: { ref: 'gpu/nvidia-rtx-5070-ti', webgl2: { d3d11: { MAX_SAMPLES: 4 } } } };
    // The default rules check rejects a WebGL limit the GPU part does not back.
    await expect(withGpu('nvidia-rtx-5070-ti', override)).rejects.toMatchObject({ code: 'EB_RULE_VIOLATION' });
    const r = await withGpu('nvidia-rtx-5070-ti', override, { throwOnRuleErrors: false });
    expect(r.rules.findings).toContainEqual(
      expect.objectContaining({ rule: 'gpu.webgl-limits-match', path: 'gpu.webgl2.d3d11.MAX_SAMPLES' }),
    );
    expect(r.value.gpu?.webgl2?.d3d11?.MAX_SAMPLES).toBe(4);
    const chain = r.provenance('gpu.webgl2.d3d11.MAX_SAMPLES')?.chain ?? [];
    expect(chain.map((s) => s.layer)).toEqual(['profile', 'part']);
    expect(chain[1]?.entry).toMatchObject({ provenance: 'measured' });
    expect(chain[0]?.entry).toBeUndefined();
    // The part version bumps whenever the generated part content changes, so match any version.
    expect(formatChain(r.provenance('gpu.webgl2.d3d11.MAX_SAMPLES') as never)).toMatch(
      /<- part gpu\/nvidia-rtx-5070-ti v\d+ /,
    );
  });

  it('a value a layer introduces has no history from the part below it', async () => {
    const r = await withGpu('nvidia-rtx-5070-ti');
    expect(r.provenance('gpu.backend')?.chain.map((s) => s.layer)).toEqual(['profile']);
  });

  it('values written in a profile take the profile provenance map, also by inheritance', async () => {
    const r = await resolveProfile(
      {
        id: 'profile-prov',
        extends: 'win11-chromium-base',
        memory: { deviceMemoryGB: 8, enforceGB: 16 },
        provenance: {
          memory: {
            record: 'sources/2027-01-ram.json',
            provenance: 'public',
            confidence: { band: 'high', score: 0.9 },
          },
        },
      },
      { repository: repo() },
    );
    const step = r.provenance('memory.deviceMemoryGB')?.chain[0];
    expect(step?.entryPath).toBe('memory');
    expect(step?.entry).toMatchObject({ record: 'sources/2027-01-ram.json', provenance: 'public' });
  });

  it('nested part entries win over the part root entry', async () => {
    const r = await resolveProfile('win11-chromium-base', { repository: repo() });
    expect(r.provenance('os.build')?.chain[0]?.entry).toMatchObject({ record: 'test:os-build' });
    expect(r.provenance('os.name')?.chain[0]?.entry).toMatchObject({ record: 'test:os' });
  });

  it('a derived value continues with the chain of its input', async () => {
    const r = await resolveProfile(
      { id: 'derived-prov', extends: 'win11-chromium-base', cpu: { ref: 'cpu/test-cpu-8c16t' } },
      { repository: repo() },
    );
    const chain = r.provenance('cpu.hardwareConcurrency')?.chain ?? [];
    expect(chain[0]).toMatchObject({ layer: 'derived', op: 'derive', from: ['cpu.threads'] });
    expect(chain[1]).toMatchObject({ layer: 'part', path: 'data.threads', entry: { record: 'test:cpu-threads' } });
    // Two derivation steps deep.
    expect(r.provenance('cpu.enforceCores')?.chain.map((s) => s.layer)).toEqual(['derived', 'derived', 'part']);
  });

  it('works on the serialised result alone', async () => {
    const r = await withGpu('nvidia-rtx-5070-ti');
    const json = JSON.parse(JSON.stringify(r));
    expect(provenanceAt(json, 'gpu.webgl2.d3d11.MAX_SAMPLES')).toEqual(r.provenance('gpu.webgl2.d3d11.MAX_SAMPLES'));
    expect(provenanceAt(json, 'nothing.here')).toBeUndefined();
  });
});

describe('basisAt (ADR 0010 section 5)', () => {
  it('gives the applying label, the weakest label of a subtree, authored for unlabelled values and none for unset paths', async () => {
    const measured = await withGpu('nvidia-rtx-5070-ti');
    expect(basisAt(measured.resolved, 'gpu.webgl2.d3d11.MAX_SAMPLES')).toBe('measured');
    expect(basisAt(measured.resolved, 'gpu.pci.vendor')).toBe('public');
    expect(basisInfoAt(measured.resolved, 'gpu.webgl2.d3d11.MAX_SAMPLES').source).toMatch(/nvidia-rtx-5070-ti/);
    const inferred = await withGpu('nvidia-rtx-5070');
    expect(basisAt(inferred.resolved, 'gpu.webgl2.d3d11.MAX_SAMPLES')).toBe('inferred');
    expect(basisAt(inferred.resolved, 'gpu.webgl2')).toBe('inferred');
    expect(basisAt(measured.resolved, 'gpu.backend')).toBe('authored');
    expect(basisAt(measured.resolved, 'devices.nfc')).toBe('none');
  });
});
