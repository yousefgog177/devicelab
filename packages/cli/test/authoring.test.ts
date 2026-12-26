import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASE_PROFILE, PROFILE, run, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

/** A profiles directory with no parts: a base profile and one extending it. */
async function miniRepo(files: Record<string, unknown>): Promise<string> {
  const root = path.join(dir, 'profiles');
  await mkdir(path.join(root, 'composed'), { recursive: true });
  for (const [id, body] of Object.entries(files)) {
    await writeFile(path.join(root, 'composed', `${id}.json`), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return root;
}

const miniBase = {
  id: 'mini-base',
  browser: { name: 'chrome', version: '159' },
  os: { name: 'windows', version: '11' },
  locale: 'en-US',
  timezone: 'Europe/Berlin',
};

describe('devicelab profile lint', () => {
  it('lints a repository profile: rules and file checks, exit 0 on warnings only', async () => {
    const r = await run(['profile', 'lint', PROFILE]);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe(`${PROFILE}  profiles/composed/${PROFILE}.json`);
    expect(r.stdout).toMatch(/✔ \d+ rules passed/);
  });

  it('--all passes on every composed profile in the repository with no lint finding left', async () => {
    const r = await run(['profile', 'lint', '--all', '--json']);
    expect(r.code).toBe(0);
    const out = r.json() as { ok: boolean; profiles: { id: string; ok: boolean; findings: unknown[] }[] };
    expect(out.ok).toBe(true);
    expect(out.profiles.length).toBeGreaterThan(20);
    expect(out.profiles.filter((p) => p.findings.length > 0)).toEqual([]);
  });

  it('reports errors with exit 1 and fixable warnings; --fix rewrites the files, then lint is clean', async () => {
    const root = await miniRepo({
      'mini-base': `${JSON.stringify(Object.fromEntries(Object.entries(miniBase).reverse()), null, 4)}\r\n`,
      'mini-child': {
        id: 'mini-child',
        extends: 'mini-base',
        timezone: 'Europe/Berlin',
        os: { build: '26100' },
        provenance: { 'cpu.threads': { record: 'test:none' } },
      },
    });
    const r = await run(['profile', 'lint', '--all', '--profiles-dir', root]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('⚠ lint.format  CRLF line endings (fixable)');
    expect(r.stdout).toContain('⚠ lint.key-order  top-level keys are not in the canonical order (fixable)');
    expect(r.stdout).toContain('⚠ lint.redundant  timezone: same value as profile mini-base gives (fixable)');
    expect(r.stdout).toContain('⚠ lint.provenance-missing  os.build: hand-written value without a provenance entry');
    expect(r.stdout).toContain('⚠ lint.provenance-orphan  cpu.threads:');
    expect(r.stdout).toMatch(/2 profiles: 0 errors, \d+ warnings \(\d+ fixable with --fix\)/);

    const fixed = await run(['profile', 'lint', '--all', '--fix', '--profiles-dir', root]);
    expect(fixed.code).toBe(0);
    expect(fixed.stdout).toContain('fixed: removed timezone (same value as profile mini-base gives)');
    expect(await readFile(path.join(root, 'composed', 'mini-child.json'), 'utf8')).toBe(
      `${JSON.stringify({ id: 'mini-child', extends: 'mini-base', os: { build: '26100' } }, null, 2)}\n`,
    );
    const base = await readFile(path.join(root, 'composed', 'mini-base.json'), 'utf8');
    expect(base).toBe(`${JSON.stringify(miniBase, null, 2)}\n`);
    const again = await run(['profile', 'lint', '--all', '--json', '--profiles-dir', root]);
    const findings = (again.json() as { profiles: { findings: { check: string }[] }[] }).profiles.flatMap((p) =>
      p.findings.map((f) => f.check),
    );
    expect(findings).toEqual(['lint.provenance-missing']);
  });

  it('exits 1 for unknown keys and schema errors in a file', async () => {
    const file = path.join(dir, 'bad.json');
    await writeFile(file, JSON.stringify({ id: 'bad', extends: BASE_PROFILE, locale: 'x y', gpuu: {} }));
    const r = await run(['profile', 'lint', file]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('✖ lint.unknown-field  gpuu: unknown key "gpuu"');
    expect(r.stdout).toContain('✖ lint.schema  locale:');
    const j = await run(['profile', 'lint', file, '--json']);
    expect((j.json() as { ok: boolean }).ok).toBe(false);
  });

  it('usage errors: both a profile and --all, unknown rule, unknown profile', async () => {
    expect((await run(['profile', 'lint', PROFILE, '--all'])).code).toBe(2);
    expect((await run(['profile', 'lint', PROFILE, '--rules', 'hw.nope'])).code).toBe(2);
    expect((await run(['profile', 'lint', 'no-such-profile'])).code).toBe(2);
    const only = await run(['profile', 'lint', PROFILE, '--rules', 'gpu.backend-for-os', '--json']);
    expect((only.json() as { profiles: { rules: { passed: number } }[] }).profiles[0]?.rules.passed).toBe(1);
  });

  it('--help lists the file checks', async () => {
    const r = await run(['profile', 'lint', '--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('lint.provenance-orphan');
    expect(r.stdout).toContain('--all lints every profile file');
  });
});

describe('devicelab rules list|explain', () => {
  it('lists every rule, filtered by category or severity', async () => {
    const all = await run(['rules', 'list', '--json']);
    const rules = (all.json() as { rules: { id: string; category: string; severity: string; cites: string[] }[] })
      .rules;
    expect(rules.length).toBeGreaterThan(30);
    expect(rules.every((r) => r.cites.length > 0)).toBe(true);
    const display = await run(['rules', 'list', '--category', 'display']);
    expect(display.code).toBe(0);
    expect(display.stdout).toMatch(/^display\.scale-offered\s+error\s+display\s+The scaling factor/m);
    expect(display.stdout).not.toContain('gpu.');
    const warnings = await run(['rules', 'list', '--severity', 'warning', '--json']);
    expect((warnings.json() as { rules: { severity: string }[] }).rules.every((r) => r.severity === 'warning')).toBe(
      true,
    );
    expect((await run(['rules', 'list', '--category', 'nope'])).code).toBe(2);
  });

  it('explains a rule with its citations, and its outcome and fix on a profile', async () => {
    const r = await run(['rules', 'explain', 'gpu.backend-for-os']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('gpu.backend-for-os  (graphics, error)');
    expect(r.stdout).toContain('  cites:\n    research/');
    const file = path.join(dir, 'metal.json');
    await writeFile(file, JSON.stringify({ id: 'metal', extends: PROFILE, gpu: { backend: 'metal' } }));
    const on = await run(['rules', 'explain', 'gpu.backend-for-os', '--profile', file]);
    expect(on.code).toBe(0);
    expect(on.stdout).toContain('on metal: failed');
    expect(on.stdout).toMatch(/fix: gpu\.backend = "d3d11"/);
    const j = await run(['rules', 'explain', 'gpu.backend-for-os', '--profile', PROFILE, '--json']);
    expect(j.json()).toMatchObject({ rule: { id: 'gpu.backend-for-os' }, outcome: { status: 'passed' } });
  });

  it('explains lint checks too, and exits 2 for an unknown rule', async () => {
    expect((await run(['rules', 'explain', 'lint.redundant'])).stdout).toContain('profile lint check, warning');
    expect((await run(['rules', 'explain', 'gpu.backend-for-oss'])).code).toBe(2);
  });
});

describe('devicelab profile new', () => {
  it('composes a profile from parts and values, checks it and writes it', async () => {
    const out = path.join(dir, 'my-device.json');
    const r = await run([
      'profile',
      'new',
      'my-device',
      '--from',
      'gpu/nvidia-rtx-5080,display/1440p-125pct-generated',
      '--extends',
      'win11-26200-chromium-base',
      '--set',
      'gpu.backend=d3d11',
      '--record',
      'profiles/parts/gpu/nvidia-rtx-5080.json#meta.context.backends',
      '--out',
      out,
    ]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('wrote ');
    const written = JSON.parse(await readFile(out, 'utf8'));
    expect(written).toMatchObject({
      id: 'my-device',
      extends: 'win11-26200-chromium-base',
      gpu: { ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11' },
      display: { ref: 'display/1440p-125pct-generated' },
      provenance: { 'gpu.backend': { record: 'profiles/parts/gpu/nvidia-rtx-5080.json#meta.context.backends' } },
    });
    const lint = await run(['profile', 'lint', out, '--json']);
    expect((lint.json() as { profiles: { findings: unknown[] }[] }).profiles[0]?.findings).toEqual([]);
  });

  it('takes part references after the id; --dry-run prints and writes nothing', async () => {
    const r = await run([
      'profile',
      'new',
      'my-device',
      'gpu/nvidia-rtx-5080',
      '--extends',
      'win11-26200-chromium-base',
      '--dry-run',
    ]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ id: 'my-device', gpu: { ref: 'gpu/nvidia-rtx-5080' } });
  });

  it('writes nothing and exits 1 on rule errors', async () => {
    const out = path.join(dir, 'bad-device.json');
    const r = await run([
      'profile',
      'new',
      'bad-device',
      '--from',
      'gpu/nvidia-rtx-5080',
      '--extends',
      'win11-26200-chromium-base',
      '--set',
      'gpu.backend=metal',
      '--out',
      out,
    ]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('✖ gpu.backend-for-os');
    expect(r.stdout).toContain('not written: ');
    await expect(readFile(out, 'utf8')).rejects.toThrow();
  });

  it('usage errors: unknown part or profile, bad id, existing id, two parts of one kind', async () => {
    expect((await run(['profile', 'new', 'x-y-z', '--from', 'gpu/nope-nope'])).code).toBe(2);
    expect((await run(['profile', 'new', 'x-y-z', '--extends', 'nope-nope'])).code).toBe(2);
    expect((await run(['profile', 'new', 'X Y'])).code).toBe(2);
    expect((await run(['profile', 'new', PROFILE, '--extends', BASE_PROFILE])).code).toBe(2);
    expect(
      (await run(['profile', 'new', 'x-y-z', '--from', 'gpu/nvidia-rtx-5080,gpu/nvidia-rtx-5070', '--dry-run'])).code,
    ).toBe(2);
    expect((await run(['profile', 'new'])).code).toBe(2);
  });
});

describe('devicelab profile diff', () => {
  it('prints value differences with the source of each side', async () => {
    const r = await run(['profile', 'diff', 'win11-26200-edge-rtx5080-1440p', 'win11-26200-chrome-rtx5080-1440p']);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('win11-26200-edge-rtx5080-1440p -> win11-26200-chrome-rtx5080-1440p');
    expect(r.stdout).toMatch(
      /browser\.name\s+"edge"\s+->\s+"chrome"\s+part browser\/edge v\d+ -> part browser\/chrome v\d+/,
    );
    expect(r.stdout).toMatch(/browser\.settings\.trackingPrevention\s+"balanced"\s+->\s+\(absent\)/);
    expect(r.stdout).toMatch(/\d+ value differences/);
  });

  it('--only, --provenance and --json', async () => {
    const r = await run([
      'profile',
      'diff',
      'win11-26200-edge-rtx5080-1440p',
      'win11-26200-edge-rtx5070-1440p',
      '--only',
      'gpu.pci',
      '--json',
    ]);
    expect(r.json()).toMatchObject({
      a: 'win11-26200-edge-rtx5080-1440p',
      only: 'gpu.pci',
      differences: [{ path: 'gpu.pci.device', kind: 'changed', a: '0x2c02', b: '0x2f04' }],
    });
    const same = await run(['profile', 'diff', PROFILE, PROFILE]);
    expect(same.stdout).toContain('no differences');
    const prov = await run([
      'profile',
      'diff',
      'win11-26200-edge-rtx5080-1440p',
      'win11-26200-chrome-rtx5080-1440p',
      '--provenance',
    ]);
    expect(prov.stdout).toContain('same value, different source:');
    expect((await run(['profile', 'diff', PROFILE])).code).toBe(2);
  });
});

describe('devicelab profile export', () => {
  it('writes a standalone profile file that resolves to the same values without extends or parts', async () => {
    const out = path.join(dir, 'export.json');
    const r = await run(['profile', 'export', PROFILE, '--provenance', '--out', out]);
    expect(r.code).toBe(0);
    const file = JSON.parse(await readFile(out, 'utf8'));
    expect(file.extends).toBeUndefined();
    expect(file.gpu.ref).toBeUndefined();
    expect(file.provenance['cpu.hardwareConcurrency']).toEqual({
      record: 'example:hand-written',
      note: 'example value; no CPU part yet',
    });
    const diff = await run(['profile', 'diff', PROFILE, out, '--json']);
    const paths = (diff.json() as { differences: { path: string }[] }).differences.map((d) => d.path);
    expect(paths.every((p) => p.endsWith('.ref'))).toBe(true);
  });

  it('prints to stdout without --out, and refuses other formats', async () => {
    const r = await run(['profile', 'export', BASE_PROFILE]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ id: BASE_PROFILE, locale: 'en-US' });
    expect(JSON.parse(r.stdout).provenance).toBeUndefined();
    expect((await run(['profile', 'export', BASE_PROFILE, '--format', 'yaml'])).code).toBe(2);
  });
});

describe('devicelab part new', () => {
  it('writes a draft skeleton with values, their provenance and missing markers', async () => {
    const out = path.join(dir, 'parts', 'display', 'my-display.json');
    const r = await run([
      'part',
      'new',
      'display',
      'my-display',
      '--set',
      'width=1366',
      '--set',
      'data.height=768',
      '--set',
      'scaleFactor=1',
      '--record',
      'research/hardware/display.json#my-display',
      '--missing-status',
      'needs-probe',
      '--out',
      out,
    ]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('display/my-display v1 draft');
    const part = JSON.parse(await readFile(out, 'utf8'));
    expect(part).toMatchObject({
      kind: 'display',
      id: 'my-display',
      version: 1,
      data: { width: 1366, height: 768, scaleFactor: 1 },
      provenance: { 'data.height': { record: 'research/hardware/display.json#my-display' } },
      meta: { status: 'draft', missing: { 'data.refreshRate': { status: 'needs-probe' } } },
    });
    expect(part.meta.missing['data.width']).toBeUndefined();
  });

  it('a skeleton with no values passes the schema and lists every field as missing', async () => {
    const r = await run(['part', 'new', 'network', 'my-net', '--dry-run', '--json']);
    expect(r.code).toBe(0);
    const out = r.json() as { written: boolean; part: { data: object; meta: { missing: Record<string, unknown> } } };
    expect(out.written).toBe(false);
    expect(out.part.data).toEqual({});
    expect(Object.keys(out.part.meta.missing).length).toBeGreaterThan(3);
  });

  it('usage errors: required fields, values without a record, GPU parts, unknown kind, existing part', async () => {
    const cpu = await run(['part', 'new', 'cpu', 'my-cpu', '--dry-run']);
    expect(cpu.code).toBe(2);
    expect(cpu.stderr).toContain('data.vendor');
    expect((await run(['part', 'new', 'camera', 'my-cam', '--set', 'label=Cam', '--dry-run'])).code).toBe(2);
    expect((await run(['part', 'new', 'gpu', 'my-gpu', '--dry-run'])).stderr).toContain('GPU dataset');
    expect((await run(['part', 'new', 'tv', 'my-tv'])).code).toBe(2);
    expect((await run(['part', 'new', 'display', '1440p-125pct'])).code).toBe(2);
  });
});
