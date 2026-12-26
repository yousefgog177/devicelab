import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASE_PROFILE, PROFILE, RTX_HOST_GPU, repoRoot, run } from './helpers.js';

describe('devicelab part show', () => {
  it('prints a GPU part with its name, label counts and per-value provenance', async () => {
    const r = await run(['part', 'show', 'gpu/nvidia-rtx-5070-ti']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^gpu\/nvidia-rtx-5070-ti {2}v\d+ {2}parts\/gpu\/nvidia-rtx-5070-ti\.json/);
    expect(r.stdout).toMatch(/name\s+NVIDIA GeForce RTX 5070 Ti/);
    expect(r.stdout).toMatch(/provenance\s+.*\d+ measured/);
    expect(r.stdout).toMatch(/pci\.vendor\s+"0x10de"\s+public 0\.\d+/);
    expect(r.stdout).toMatch(/webgl2\.d3d11\s+\{\d+ keys\}\s+measured/);
  });

  it('--only expands a subtree; --json gives the part file', async () => {
    const r = await run(['part', 'show', 'gpu/nvidia-rtx-5070-ti', '--only', 'webgl2.d3d11']);
    expect(r.stdout).toMatch(/webgl2\.d3d11\.MAX_SAMPLES\s+8\s+measured 0\.\d+/);
    const j = (await run(['part', 'show', 'display/1440p-125pct', '--json'])).json() as Record<string, unknown>;
    expect(j).toMatchObject({
      ref: 'display/1440p-125pct',
      file: 'parts/display/1440p-125pct.json',
      part: { kind: 'display', data: { width: 2560, scaleFactor: 1.25 } },
    });
  });

  it('exits 2 with suggestions for an unknown part', async () => {
    const r = await run(['part', 'show', 'gpu/nvidia-rtx-5070ti']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('did you mean gpu/nvidia-rtx-5070-ti');
  });
});

describe('devicelab part where-used', () => {
  it('lists direct users and matrix axes', async () => {
    const j = (await run(['part', 'where-used', 'gpu/nvidia-rtx-5070-ti', '--json'])).json() as {
      ref: string;
      profiles: { profile: string; via: string }[];
      matrices: unknown[];
    };
    expect(j.ref).toBe('gpu/nvidia-rtx-5070-ti');
    // direct users (the example, and any other composed profile on this card), plus profiles that extend them
    expect(j.profiles).toContainEqual({
      profile: PROFILE,
      file: `composed/${PROFILE}.json`,
      at: ['gpu.ref'],
      via: 'direct',
    });
    expect(j.profiles).toContainEqual({
      profile: `${PROFILE}-full`,
      file: `composed/${PROFILE}-full.json`,
      at: ['gpu'],
      via: 'extends',
    });
    expect(j.matrices).toEqual([{ matrix: 'example-win11-chromium-gpus', at: ['axis gpu.ref'] }]);
  });

  it('finds users through extends, and matrices through their base profile', async () => {
    const j = (await run(['part', 'where-used', 'os/windows-11-26100', '--json'])).json() as {
      profiles: { profile: string; via: string }[];
      matrices: { matrix: string; at: string[] }[];
    };
    expect(j.profiles).toEqual([
      expect.objectContaining({ profile: BASE_PROFILE, via: 'direct' }),
      expect.objectContaining({ profile: PROFILE, via: 'extends' }),
    ]);
    expect(j.matrices).toEqual([{ matrix: 'example-win11-chromium-gpus', at: [`base profile ${BASE_PROFILE}`] }]);
    const chrome = await run(['part', 'where-used', 'browser/chrome']);
    expect(chrome.stdout).toContain('axis browser.ref, include[0] browser.ref, base profile');
  });

  it('reports parts nothing uses', async () => {
    // A repository holding only the part, so the answer doesn't depend on which profiles the real repository has.
    const dir = await mkdtemp(path.join(tmpdir(), 'devicelab-where-used-'));
    try {
      await mkdir(path.join(dir, 'parts', 'display'), { recursive: true });
      await mkdir(path.join(dir, 'composed'));
      await mkdir(path.join(dir, 'matrices'));
      await copyFile(
        path.join(repoRoot, 'profiles', 'parts', 'display', '4k-150pct.json'),
        path.join(dir, 'parts', 'display', '4k-150pct.json'),
      );
      const r = await run(['part', 'where-used', 'display/4k-150pct', '--profiles-dir', dir]);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('profiles: none');
      expect(r.stdout).toContain('matrices: none');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('devicelab gpu info', () => {
  it('prints identity, limits, decisions, workarounds and the hardware tier on a matching host', async () => {
    const r = await run(['gpu', 'info', PROFILE, '--host-gpu', RTX_HOST_GPU, '--host-os', 'windows']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(
      /^example-win11-edge-rtx5070ti-1440p: gpu\/nvidia-rtx-5070-ti \(NVIDIA GeForce RTX 5070 Ti\) 0x10de:0x2c05, backend d3d11, edge \(chromium\)/,
    );
    expect(r.stdout).toMatch(/unmasked vendor\s+Google Inc\. \(NVIDIA\)/);
    expect(r.stdout).toMatch(
      /unmasked renderer\s+ANGLE \(NVIDIA, NVIDIA GeForce RTX 5070 Ti \(0x00002C05\) Direct3D11/,
    );
    expect(r.stdout).toMatch(/webgl2\s+MAX_TEXTURE_SIZE\s+16384/);
    expect(r.stdout).toMatch(/webgpu\s+maxBufferSize\s+\d+/);
    expect(r.stdout).toMatch(/decisions \(chromium@\d+\.\d+\.\d+\.\d+, (settled|not settled)\)/);
    expect(r.stdout).toMatch(/workarounds \(\d+\)\n {2}disable_d3d11_vp9_ksvc_decoding/);
    expect(r.stdout).toContain("matches the part's recorded workarounds");
    expect(r.stdout).toMatch(/launch tier: hardware \(host windows x64, gpu 0x10de:0x2c05 driver 32\.0\.16\.2147\)/);
  });

  it('--json carries every limit, the decisions and the planned GPU entries; identity tier without a host GPU', async () => {
    const j = (await run(['gpu', 'info', PROFILE, '--json', '--host-os', 'windows'])).json() as {
      gpu: Record<string, unknown>;
      identity: Record<string, unknown>;
      limits: { webgl2: Record<string, unknown>; webgpu: Record<string, unknown> };
      decisions: { workarounds: string[]; recorded: { matches: boolean }; summary: Record<string, string> };
      mechanisms: { tier: string; entries: { field: string }[] };
    };
    expect(j.gpu).toEqual({
      ref: 'gpu/nvidia-rtx-5070-ti',
      name: 'NVIDIA GeForce RTX 5070 Ti',
      pci: { vendor: '0x10de', device: '0x2c05' },
      backend: 'd3d11',
      family: 'chromium',
    });
    expect(j.identity).toMatchObject({ vendor: 'WebKit', renderer: 'WebKit WebGL', provenance: 'data' });
    expect(j.limits.webgl2.MAX_SAMPLES).toBe(8);
    expect(Object.keys(j.limits.webgpu).length).toBeGreaterThan(20);
    expect(j.decisions.recorded.matches).toBe(true);
    expect(j.decisions.summary.webgl2).toBe('enabled');
    expect(j.mechanisms.tier).toBe('identity');
    expect(j.mechanisms.entries.some((e) => e.field === 'gpu.ref')).toBe(true);
  });

  it('--all prints every limit', async () => {
    const r = await run(['gpu', 'info', PROFILE, '--all']);
    expect(r.stdout).toMatch(/webgl2\s+MAX_UNIFORM_BLOCK_SIZE/);
    expect(r.stdout).not.toContain('--all or --json for every limit');
  });

  it('exits 1 for a profile without a GPU part and 2 for a malformed --host-gpu', async () => {
    const r = await run(['gpu', 'info', BASE_PROFILE]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('has no GPU part');
    expect((await run(['gpu', 'info', PROFILE, '--host-gpu', 'nvidia'])).code).toBe(2);
  });
});
