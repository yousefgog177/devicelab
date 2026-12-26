import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceLabError } from '@devicelab/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryRepository, openRepository, prunedReport, resolveMatrix, resolveProfile } from '../src/index.js';
import { PROFILES_DIR, parts } from './fixtures.js';

const temps: string[] = [];
function tree(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'devicelab-profiles-'));
  temps.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const reasonOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: DeviceLabError) => e.reason,
  );

describe('the repository profiles/ directory', () => {
  it('indexes the seed parts, profiles and matrix', async () => {
    const r = await openRepository(PROFILES_DIR);
    expect(r.listParts('gpu').sort()).toEqual([
      'gpu/amd-radeon-rx-7600',
      'gpu/intel-arc-graphics-mtl',
      'gpu/intel-iris-xe-tgl-gt2',
      'gpu/nvidia-rtx-5060-ti',
      'gpu/nvidia-rtx-5070',
      'gpu/nvidia-rtx-5070-ti',
      'gpu/nvidia-rtx-5080',
    ]);
    expect(r.listParts()).toEqual(
      expect.arrayContaining(['os/windows-11-26100', 'browser/edge', 'display/1440p-125pct']),
    );
    expect(r.listMatrices()).toEqual(['example-win11-chromium-gpus']);
    for (const ref of r.listParts()) await expect(r.getPart(ref)).resolves.toMatchObject({ ref });
  });

  it('resolves the example profile from disk with file provenance', async () => {
    const p = await resolveProfile('example-win11-edge-rtx5070ti-1440p', { repository: PROFILES_DIR });
    expect(p.value.tags).toEqual(['example', 'windows', 'desktop']);
    expect(p.value.browser).toMatchObject({ name: 'edge', channel: 'stable' });
    expect(p.value.gpu?.pci).toEqual({ vendor: '0x10de', device: '0x2c05' });
    expect(p.value.display).toMatchObject({ width: 2560, scaleFactor: 1.25, orientation: 'landscape-primary' });
    const step = p.provenance('gpu.webgl2.d3d11.MAX_TEXTURE_SIZE')?.chain[0];
    expect(step?.file).toBe('parts/gpu/nvidia-rtx-5070-ti.json');
    expect(step?.entry).toMatchObject({ provenance: 'measured' });
    expect(p.provenance('cpu.hardwareConcurrency')?.chain[0]?.entry).toMatchObject({ record: 'example:hand-written' });
  });

  it('resolves the example matrix from disk', async () => {
    const m = await resolveMatrix('example-win11-chromium-gpus', { repository: PROFILES_DIR });
    expect(m.profiles).toHaveLength(2 * 4 * 2 - 4 + 1);
    expect(m.profiles.map((p) => p.id)).toContain('example-win11-chrome-nvidia-rtx-5080-1440p-125pct-4g');
    expect(prunedReport(m).pruned).toEqual([]);
  });
});

describe('directory errors', () => {
  const os = parts.os;
  it('missing ids are reported with their reason', async () => {
    const r = await openRepository(tree({ 'parts/os/windows-11-26100.json': os }));
    expect(await reasonOf(r.getPart('os/nope-nope'))).toBe('PART_NOT_FOUND');
    expect(await reasonOf(r.getProfile('nope'))).toBe('PROFILE_NOT_FOUND');
    expect(await reasonOf(r.getMatrix('nope'))).toBe('MATRIX_NOT_FOUND');
  });

  it('file name and location must agree with id and kind', async () => {
    const r = await openRepository(
      tree({
        'parts/os/other-name.json': os,
        'parts/display/windows-11-26100.json': os,
        'composed/abc-x.json': { id: 'abc-y' },
      }),
    );
    expect(await reasonOf(r.getPart('os/other-name'))).toBe('FILE_NAME');
    expect(await reasonOf(r.getPart('display/windows-11-26100'))).toBe('FILE_NAME');
    expect(await reasonOf(r.getProfile('abc-x'))).toBe('FILE_NAME');
  });

  it('invalid JSON, invalid parts and unknown part directories', async () => {
    const r = await openRepository(
      tree({
        'composed/broken.json': '{ "id": ',
        'parts/os/bad-os.json': { ...os, id: 'bad-os', data: { name: 'beos' } },
      }),
    );
    const e = await r.getProfile('broken').catch((x) => x);
    expect(e.reason).toBe('PARSE');
    expect(e.file).toBe('composed/broken.json');
    expect(await reasonOf(r.getPart('os/bad-os'))).toBe('SCHEMA');
    await expect(openRepository(tree({ 'parts/printer/x-y-z.json': os }))).rejects.toMatchObject({
      reason: 'FILE_NAME',
    });
  });

  it('the same profile id in two directories is a duplicate', async () => {
    await expect(
      openRepository(tree({ 'composed/a/dup-id.json': { id: 'dup-id' }, 'composed/b/dup-id.json': { id: 'dup-id' } })),
    ).rejects.toMatchObject({ reason: 'DUPLICATE_ID' });
    expect(() => createMemoryRepository({ parts: [os, os] })).toThrow(DeviceLabError);
  });

  it('skips pruned reports in matrices/', async () => {
    const r = await openRepository(tree({ 'matrices/x-matrix.pruned.json': { matrix: 'x' } }));
    expect(r.listMatrices()).toEqual([]);
  });
});
