import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASE_PROFILE, MATRIX_FILE, PROFILE, run, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

/** A profile file extending the example profile, with extra values. */
async function profileFile(id: string, extra: Record<string, unknown>): Promise<string> {
  const file = path.join(dir, `${id}.json`);
  await writeFile(file, JSON.stringify({ id, extends: PROFILE, ...extra }));
  return file;
}

describe('devicelab profile show', () => {
  it('prints the resolved profile with extends, parts and rule counts, objects collapsed at depth 3', async () => {
    const r = await run(['profile', 'show', PROFILE]);
    expect(r.code).toBe(0);
    const lines = r.stdout.split('\n');
    expect(lines[0]).toBe(PROFILE);
    expect(r.stdout).toContain(`  extends  ${BASE_PROFILE}`);
    expect(r.stdout).toMatch(/parts {4}browser\/edge v\d+, os\/windows-11-26100 v\d+, gpu\/nvidia-rtx-5070-ti v\d+/);
    expect(r.stdout).toMatch(/rules {4}0 errors, \d+ warnings?/);
    expect(r.stdout).toMatch(/cpu\.hardwareConcurrency\s+16\n/);
    expect(r.stdout).toMatch(/gpu\.webgl2\.d3d11\s+\{\d+ keys\}/);
    expect(r.stderr).toContain('use --only <path>');
  });

  it('--sources adds the layer that supplied each value, with dataset labels', async () => {
    const r = await run(['profile', 'show', PROFILE, '--sources']);
    expect(r.stdout).toMatch(/cpu\.hardwareConcurrency\s+16\s+profile example-win11-edge-rtx5070ti-1440p/);
    expect(r.stdout).toMatch(/locale\s+"en-US"\s+profile example-win11-chromium-base/);
    expect(r.stdout).toMatch(/gpu\.pci\.vendor\s+"0x10de"\s+part gpu\/nvidia-rtx-5070-ti v\d+, public 0\.\d+/);
    expect(r.stdout).toMatch(/theme\.contrast\s+"no-preference"\s+devicelab defaults/);
  });

  it('--only expands one subtree fully', async () => {
    const r = await run(['profile', 'show', PROFILE, '--only', 'gpu.webgl2.d3d11']);
    expect(r.stdout).toMatch(/gpu\.webgl2\.d3d11\.MAX_SAMPLES\s+8/);
    expect(r.stdout).not.toContain('cpu.hardwareConcurrency');
    expect((await run(['profile', 'show', PROFILE, '--only', 'nope.nothing'])).code).toBe(2);
  });

  it('--json gives the value, findings and (with --sources) provenance chains', async () => {
    const r = await run(['profile', 'show', PROFILE, '--json', '--sources', '--only', 'cpu']);
    const out = r.json() as { id: string; value: Record<string, unknown>; sources: Record<string, unknown> };
    expect(out.id).toBe(PROFILE);
    expect(out.value).toEqual({ cpu: { hardwareConcurrency: 16, enforceCores: 16 } });
    expect(out.sources['cpu.hardwareConcurrency']).toMatchObject({
      chain: [{ layer: 'profile', entry: { record: 'example:hand-written' } }],
    });
  });

  it('exits 2 with a suggestion for an unknown id, and resolves profile files', async () => {
    const r = await run(['profile', 'show', 'example-win11-edge-rtx5070ti-1080p']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`did you mean ${PROFILE}`);
    const file = await profileFile('tokyo-test', { timezone: 'Asia/Tokyo' });
    const f = await run(['profile', 'show', file, '--only', 'timezone']);
    expect(f.code).toBe(0);
    expect(f.stdout).toMatch(/timezone\s+"Asia\/Tokyo"/);
  });
});

describe('devicelab profile resolve', () => {
  it('prints the resolved value as JSON, or the whole resolution with --provenance', async () => {
    const value = (await run(['profile', 'resolve', PROFILE])).json() as Record<string, unknown>;
    expect(value).toMatchObject({ id: PROFILE, browser: { name: 'edge' }, gpu: { ref: 'gpu/nvidia-rtx-5070-ti' } });
    const full = (await run(['profile', 'resolve', PROFILE, '--provenance'])).json() as Record<string, unknown>;
    expect(Object.keys(full)).toEqual(
      expect.arrayContaining(['value', 'provenance', 'sources', 'parts', 'layers', 'partFiles', 'findings']),
    );
  });
});

describe('devicelab profile check', () => {
  it('runs every rule and prints the lint lines (warnings do not fail)', async () => {
    const r = await run(['profile', 'check', PROFILE]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`^${PROFILE}: ok\\n  ✔ \\d+ rules passed`));
    const j = (await run(['profile', 'check', PROFILE, '--json'])).json() as Record<string, unknown>;
    expect(j).toMatchObject({ profile: PROFILE, ok: true, errors: 0 });
    expect(j.rulesRun).toBeGreaterThan(5);
  });

  it('exits 1 for rule errors and for schema errors', async () => {
    const bad = await profileFile('metal-on-windows', { gpu: { backend: 'metal' } });
    const r = await run(['profile', 'check', bad]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('metal-on-windows: failed');
    expect(r.stdout).toContain('✖ gpu.backend-for-os');
    const schema = await profileFile('bad-schema', { cpu: { hardwareConcurrency: 'many' } });
    const s = await run(['profile', 'check', schema]);
    expect(s.code).toBe(1);
    expect(s.stderr).toContain('EB_PROFILE_INVALID');
  });

  it('--rules runs only the named rules; an unknown rule id is a usage error', async () => {
    const j = (await run(['profile', 'check', PROFILE, '--rules', 'gpu.backend-for-os', '--json'])).json() as {
      rulesRun: number;
    };
    expect(j.rulesRun).toBe(1);
    expect((await run(['profile', 'check', PROFILE, '--rules', 'no.such-rule'])).code).toBe(2);
  });
});

describe('devicelab profile matrix', () => {
  it('generates the product minus excludes plus includes, pruned by the rules, without writing', async () => {
    const r = await run(['profile', 'matrix', MATRIX_FILE]);
    expect(r.code).toBe(0);
    // 2 browsers x 4 GPUs x 2 displays = 16, minus 4 excluded (Edge at 1080p), plus 1 include
    expect(r.stdout).toMatch(/^matrix example-win11-chromium-gpus \(base example-win11-chromium-base\): 13 generated/);
    expect(r.stdout).toContain('example-win11-chrome-nvidia-rtx-5080-1440p-125pct-4g');
    expect(r.stdout).toContain('nothing written');
    const byName = await run(['profile', 'matrix', 'example-win11-chromium-gpus', '--json']);
    expect(byName.json()).toMatchObject({ matrix: 'example-win11-chromium-gpus', generated: 13, written: [] });
  });

  it('--sample pairwise keeps a deterministic subset covering every pair', async () => {
    const a = (await run(['profile', 'matrix', MATRIX_FILE, '--sample', 'pairwise', '--dry-run', '--json'])).json() as {
      generated: number;
      sample: unknown;
      profiles: { id: string }[];
    };
    const b = (await run(['profile', 'matrix', MATRIX_FILE, '--sample', 'pairwise', '--dry-run', '--json'])).json();
    expect(a).toEqual(b);
    expect(a.sample).toEqual({ strategy: 'pairwise', seed: 1 });
    expect(a.generated).toBeLessThan(13);
    expect((await run(['profile', 'matrix', MATRIX_FILE, '--sample', 'random'])).code).toBe(2);
  });

  it('--out writes each kept profile and the pruned report; --dry-run writes nothing', async () => {
    const out = path.join(dir, 'generated');
    const dry = await run(['profile', 'matrix', MATRIX_FILE, '--out', out, '--dry-run']);
    expect(dry.stdout).toContain('dry run: would write 14 files');
    await expect(readdir(out)).rejects.toThrow();

    const r = await run(['profile', 'matrix', MATRIX_FILE, '--out', out]);
    expect(r.code).toBe(0);
    const files = (await readdir(out)).sort();
    expect(files).toHaveLength(14);
    expect(files).toContain('example-win11-chromium-gpus.pruned.json');
    const gen = JSON.parse(
      await readFile(path.join(out, 'example-win11-edge-nvidia-rtx-5080-1440p-125pct-none.json'), 'utf8'),
    );
    expect(gen).toMatchObject({
      id: 'example-win11-edge-nvidia-rtx-5080-1440p-125pct-none',
      extends: BASE_PROFILE,
      browser: { ref: 'browser/edge' },
      gpu: { ref: 'gpu/nvidia-rtx-5080' },
      display: { ref: 'display/1440p-125pct' },
    });
    // A written profile resolves against the repository
    const show = await run([
      'profile',
      'show',
      path.join(out, 'example-win11-edge-nvidia-rtx-5080-1440p-125pct-none.json'),
    ]);
    expect(show.code).toBe(0);
  });

  it('exits 2 for an unknown matrix', async () => {
    const r = await run(['profile', 'matrix', 'no-such-matrix']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('unknown matrix');
  });
});
