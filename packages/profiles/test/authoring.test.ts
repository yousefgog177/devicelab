import { describe, expect, it } from 'vitest';
import {
  canonicalKeyOrder,
  createMemoryRepository,
  diffResolutions,
  exportProfile,
  formatProfileFile,
  keyOrderIssues,
  LINT_CHECKS,
  lintProfile,
  needsProvenance,
  newProfile,
  ownValuePaths,
  parsePart,
  partSkeleton,
  resolveProfile,
} from '../src/index.js';
import { base, parts, repo } from './fixtures.js';

const text = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
const checks = (r: { findings: { check: string }[] }) => r.findings.map((f) => f.check);

const device = {
  id: 'win11-chrome-rtx5070-1080p',
  extends: 'win11-chromium-base',
  gpu: { ref: 'gpu/nvidia-rtx-5070', backend: 'd3d11' },
  display: { ref: 'display/1080p-100pct' },
  provenance: { 'gpu.backend': { record: 'test:backend' } },
};

describe('canonical profile file form', () => {
  it('orders file keys, sections and provenance, ref first in a section, unknown keys last', () => {
    expect(canonicalKeyOrder(['provenance', 'locale', 'theme', 'zzz', 'id', '$schema', 'gpu'])).toEqual([
      '$schema',
      'id',
      'gpu',
      'theme',
      'locale',
      'provenance',
      'zzz',
    ]);
    const out = formatProfileFile({ gpu: { backend: 'd3d11', ref: 'gpu/x-yz' }, id: 'abc' });
    expect(out).toBe('{\n  "id": "abc",\n  "gpu": {\n    "ref": "gpu/x-yz",\n    "backend": "d3d11"\n  }\n}\n');
    expect(keyOrderIssues({ gpu: { backend: 'd3d11', ref: 'gpu/x-yz' }, id: 'abc' })).toEqual(['(root)', 'gpu']);
    expect(keyOrderIssues(JSON.parse(out))).toEqual([]);
  });

  it('lists the values a file writes, with directives as leaves, and which need provenance', () => {
    expect(ownValuePaths({ id: 'x', tags: { $append: ['a'] }, gpu: { ref: 'gpu/a', backend: 'd3d11' } })).toEqual([
      ['tags'],
      ['gpu', 'ref'],
      ['gpu', 'backend'],
    ]);
    expect(needsProvenance(['gpu', 'backend'])).toBe(true);
    expect(needsProvenance(['memory', 'deviceMemoryGB'])).toBe(true);
    expect(needsProvenance(['gpu', 'ref'])).toBe(false);
    expect(needsProvenance(['browser', 'settings', 'zoom'])).toBe(false);
    expect(needsProvenance(['theme', 'colorScheme'])).toBe(false);
    expect(needsProvenance(['locale'])).toBe(false);
    expect(needsProvenance(['os', 'version'])).toBe(false);
    expect(needsProvenance(['os', 'build'])).toBe(true);
  });
});

describe('lintProfile', () => {
  const repository = repo({ profiles: [device] });

  it('passes a clean file (the rules run too) and documents every check', async () => {
    const r = await lintProfile(text(device), { repository, file: `x/${device.id}.json` });
    expect(r.findings).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.id).toBe(device.id);
    expect(r.rules?.passed).toBeGreaterThan(0);
    expect(r.changes).toEqual([]);
    expect(r.fixed).toBeUndefined();
    expect(LINT_CHECKS.map((c) => c.id)).toContain('lint.redundant');
  });

  it('reports JSON, unknown keys and schema errors as errors', async () => {
    expect(checks(await lintProfile('{', { repository }))).toEqual(['lint.json']);
    expect(checks(await lintProfile('[]', { repository }))).toEqual(['lint.json']);
    const r = await lintProfile(text({ ...device, gpuu: {}, display: { ref: 'display/1080p-100pct', scren: 1 } }), {
      repository,
    });
    expect(r.ok).toBe(false);
    expect(
      r.findings
        .filter((f) => f.check === 'lint.unknown-field')
        .map((f) => f.path)
        .sort(),
    ).toEqual(['display.scren', 'gpuu']);
    const bad = await lintProfile(text({ ...device, locale: 'not a tag!' }), { repository });
    expect(bad.findings).toContainEqual(expect.objectContaining({ check: 'lint.schema', path: 'locale' }));
    expect(bad.rules).toBeUndefined();
  });

  it('reports a profile that does not resolve', async () => {
    const r = await lintProfile(text({ ...device, display: { ref: 'display/none-such' } }), { repository });
    expect(checks(r)).toEqual(['lint.resolve']);
    expect(r.ok).toBe(false);
  });

  it('finds format, key order, file name, redundant values and provenance problems as warnings', async () => {
    const messy = {
      display: { ref: 'display/1080p-100pct' },
      id: device.id,
      extends: device.extends,
      gpu: { backend: 'd3d11', ref: 'gpu/nvidia-rtx-5070' },
      theme: { colorScheme: 'light' },
      memory: { deviceMemoryGB: 8 },
      provenance: { 'gpu.backend': { record: 'test:backend' }, 'cpu.threads': { record: 'test:nothing' } },
    };
    const r = await lintProfile(JSON.stringify(messy, null, 4).replace(/\n/g, '\r\n'), {
      repository,
      file: 'elsewhere.json',
    });
    expect(r.ok).toBe(true);
    expect(r.findings.every((f) => f.severity === 'warning')).toBe(true);
    expect(r.findings.map((f) => [f.check, f.path ?? ''])).toEqual(
      expect.arrayContaining([
        ['lint.file-name', ''],
        ['lint.format', ''],
        ['lint.key-order', ''],
        ['lint.key-order', 'gpu'],
        ['lint.provenance-orphan', 'cpu.threads'],
        ['lint.provenance-missing', 'memory.deviceMemoryGB'],
        // colorScheme "light" is what the base profile already sets.
        ['lint.redundant', 'theme.colorScheme'],
      ]),
    );
    expect(r.findings.find((f) => f.check === 'lint.format')?.message).toContain('CRLF');
    expect(r.findings.find((f) => f.check === 'lint.redundant')?.message).toContain('profile win11-chromium-base');
  });

  it('does not call a value redundant when only a built-in default gives the same', async () => {
    const r = await lintProfile(text({ ...device, theme: { contrast: 'no-preference' } }), { repository });
    expect(checks(r)).not.toContain('lint.redundant');
  });

  it('--fix rewrites deterministically: order, format, redundant values, orphan entries; idempotent', async () => {
    const messy = {
      display: { ref: 'display/1080p-100pct' },
      id: device.id,
      extends: device.extends,
      gpu: { backend: 'd3d11', ref: 'gpu/nvidia-rtx-5070' },
      theme: { colorScheme: 'light' },
      provenance: { 'gpu.backend': { record: 'test:backend' }, 'cpu.threads': { record: 'test:nothing' } },
    };
    const r = await lintProfile(JSON.stringify(messy, null, 4), { repository, fix: true });
    expect(r.fixed).toBe(text(device));
    expect(r.findings).toEqual([]);
    expect(r.changes).toEqual(
      expect.arrayContaining([
        'reformatted (2-space JSON, LF)',
        'reordered keys',
        'removed theme.colorScheme (same value as profile win11-chromium-base gives)',
        'removed provenance entry cpu.threads (no value at that path in this file)',
      ]),
    );
    const again = await lintProfile(r.fixed as string, { repository, fix: true });
    expect(again.fixed).toBeUndefined();
    expect(again.changes).toEqual([]);
  });

  it('--fix applies a rule fix with a provenance entry naming the rule', async () => {
    const profile = { ...device, gpu: { ...device.gpu, backend: 'metal' } };
    const before = await lintProfile(text(profile), { repository });
    expect(before.rules?.violations.map((v) => v.rule)).toContain('gpu.backend-for-os');
    const r = await lintProfile(text(profile), { repository, fix: true });
    const fixed = JSON.parse(r.fixed as string);
    expect(fixed.gpu.backend).not.toBe('metal');
    expect(fixed.provenance['gpu.backend'].note).toContain('rule gpu.backend-for-os');
    expect(r.rules?.violations.map((v) => v.rule)).not.toContain('gpu.backend-for-os');
    expect(r.changes.some((c) => c.startsWith('set gpu.backend = '))).toBe(true);
  });
});

describe('diffResolutions', () => {
  it('lists changed, added and removed values with the source of each side', async () => {
    const repository = repo({
      profiles: [device, { ...device, id: 'win11-chrome-rtx5070-1440p', display: { ref: 'display/1440p-125pct' } }],
    });
    const a = await resolveProfile(device.id, { repository, check: false });
    const b = await resolveProfile('win11-chrome-rtx5070-1440p', { repository, check: false });
    const d = diffResolutions(a, b);
    expect(d).toContainEqual(
      expect.objectContaining({
        path: 'display.width',
        kind: 'changed',
        a: 1920,
        b: 2560,
        sourceA: 'part display/1080p-100pct v1',
        sourceB: 'part display/1440p-125pct v1',
      }),
    );
    expect(d.map((e) => e.path)).not.toContain('id');
    // display values, and the refresh rate the resolver derives from the display
    expect(d.map((e) => e.path)).toEqual([
      'display.ref',
      'display.width',
      'display.height',
      'display.scaleFactor',
      'display.refreshRate',
      'performance.refreshRate',
    ]);
    expect(diffResolutions(a, a)).toEqual([]);
    expect(diffResolutions(a, b, { only: 'gpu' })).toEqual([]);

    const noGpu = await resolveProfile(base.id, { repository, check: false });
    const removed = diffResolutions(a, noGpu, { only: 'gpu' });
    expect(removed).toEqual([expect.objectContaining({ path: 'gpu', kind: 'removed' })]);
    expect(diffResolutions(noGpu, a, { only: 'gpu' })[0]?.kind).toBe('added');
  });

  it('with provenance, also lists equal values from different sources', async () => {
    const repository = repo({ profiles: [device, { ...device, id: 'other-device', locale: 'en-US' }] });
    const a = await resolveProfile(device.id, { repository, check: false });
    const b = await resolveProfile('other-device', { repository, check: false });
    expect(diffResolutions(a, b)).toEqual([]);
    const sources = diffResolutions(a, b, { provenance: true });
    expect(sources.every((e) => e.kind === 'source')).toBe(true);
    expect(sources).toContainEqual({
      path: 'locale',
      kind: 'source',
      sourceA: 'profile win11-chromium-base',
      sourceB: 'profile other-device',
    });
    expect(sources.map((e) => e.path)).not.toContain('timezone');
  });
});

describe('exportProfile', () => {
  it('writes a standalone file that resolves to the same value without the repository', async () => {
    const repository = repo({ profiles: [device] });
    const res = await resolveProfile(device.id, { repository, check: false });
    for (const provenance of [false, true]) {
      const file = exportProfile(res, { provenance });
      expect(file.extends).toBeUndefined();
      expect((file.gpu as Record<string, unknown>).ref).toBeUndefined();
      expect(Object.keys(file)[0]).toBe('id');
      const again = await resolveProfile(JSON.parse(JSON.stringify(file)), {
        repository: createMemoryRepository({}),
        check: false,
      });
      const want = structuredClone(res.value) as unknown as Record<string, Record<string, unknown>>;
      for (const s of ['browser', 'os', 'gpu', 'display', 'theme']) delete want[s]?.ref;
      expect(again.value).toEqual(want);
      expect(file.provenance === undefined).toBe(!provenance);
    }
  });

  it('keeps dataset labels, drops entries an ancestor gives and names the layer of unlabelled values', async () => {
    const repository = repo({ profiles: [device] });
    const res = await resolveProfile(device.id, { repository, check: false });
    const prov = exportProfile(res, { provenance: true }).provenance as Record<string, Record<string, unknown>>;
    expect(prov['gpu.backend']).toEqual({ record: 'test:backend' });
    const labelled = Object.entries(prov).find(([k]) => k.startsWith('gpu.webgl.'))?.[1];
    expect(labelled?.provenance).toMatch(/^(measured|public|inferred)$/);
    // the os part has one entry for all its data and its own entry for build
    expect(prov.os).toEqual({ record: 'test:os' });
    expect(prov['os.build']).toEqual({ record: 'test:os-build', note: 'build record' });
    expect(prov['os.name']).toBeUndefined();
    // gpu.powerPreference is a built-in default under a section with entries
    const again = await resolveProfile(exportProfile(res, { provenance: true }) as never, {
      repository: createMemoryRepository({}),
      check: false,
    });
    expect(again.provenance('os.build')?.chain[0]?.entry).toEqual({ record: 'test:os-build', note: 'build record' });
  });
});

describe('newProfile', () => {
  it('composes part references, extends, values and provenance in canonical order', () => {
    const p = newProfile({
      id: 'my-device',
      from: ['display/1080p-100pct', 'gpu/nvidia-rtx-5070', 'camera/integrated-hd'],
      extends: ['win11-chromium-base'],
      description: 'A device',
      tags: ['desktop'],
      values: { gpu: { backend: 'd3d11' }, locale: 'de-DE' },
      provenance: { record: 'test:new' },
      schema: '../schema.json',
    });
    expect(p).toEqual({
      $schema: '../schema.json',
      id: 'my-device',
      extends: 'win11-chromium-base',
      description: 'A device',
      tags: ['desktop'],
      gpu: { ref: 'gpu/nvidia-rtx-5070', backend: 'd3d11' },
      display: { ref: 'display/1080p-100pct' },
      locale: 'de-DE',
      devices: { cameras: ['camera/integrated-hd'] },
      provenance: { 'gpu.backend': { record: 'test:new' }, locale: { record: 'test:new' } },
    });
    expect(Object.keys(p)).toEqual(Object.keys(JSON.parse(formatProfileFile(p))));
  });

  it('refuses malformed references, two parts of one kind and usb/hid parts', () => {
    expect(() => newProfile({ id: 'x-y', from: ['nothing'] })).toThrow(/not a part reference/);
    expect(() => newProfile({ id: 'x-y', from: ['gpu/aaa', 'gpu/bbb'] })).toThrow(/two gpu parts/);
    expect(() => newProfile({ id: 'x-y', from: ['usb/some-key'] })).toThrow(/not referenced from profiles/);
  });
});

describe('partSkeleton', () => {
  it('builds a schema-valid draft part with a missing marker for every unset field', () => {
    const p = partSkeleton({ kind: 'theme', id: 'my-theme' }) as unknown as Record<string, Record<string, unknown>>;
    expect(p.version).toBe(1);
    expect(p.data).toEqual({});
    expect(p.provenance).toBeUndefined();
    expect(p.meta?.status).toBe('draft');
    const missing = p.meta?.missing as Record<string, { status: string }>;
    expect(Object.keys(missing)).toContain('data.colorSchemes');
    expect(Object.values(missing).every((m) => m.status === 'not-in-research')).toBe(true);
    expect(() => parsePart(p)).not.toThrow();
  });

  it('requires the fields the schema requires, and a record for values', () => {
    expect(() => partSkeleton({ kind: 'cpu', id: 'my-cpu' })).toThrow(
      /cpu parts need data\.vendor, data\.model, data\.cores, data\.threads/,
    );
    expect(() => partSkeleton({ kind: 'camera', id: 'my-cam', values: { label: 'Cam' } })).toThrow(/record/);
    const cpu = partSkeleton({
      kind: 'cpu',
      id: 'my-cpu',
      values: { vendor: 'Intel', model: 'X', cores: 4, threads: 8 },
      record: 'research/hardware/cpu.json#my-cpu',
      missingStatus: 'needs-probe',
      schema: '../../x.json',
    }) as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(cpu)[0]).toBe('$schema');
    expect(cpu.provenance?.['data.cores']).toEqual({ record: 'research/hardware/cpu.json#my-cpu' });
    const missing = cpu.meta?.missing as Record<string, { status: string }>;
    expect(missing['data.cores']).toBeUndefined();
    expect(missing['data.arch']?.status).toBe('needs-probe');
    expect(() => parsePart(cpu)).not.toThrow();
  });

  it('refuses GPU parts, which come from the GPU dataset', () => {
    expect(() => partSkeleton({ kind: 'gpu', id: 'my-gpu' })).toThrow(/GPU dataset/);
  });

  it('device parts need a label', () => {
    expect(() => partSkeleton({ kind: 'camera', id: 'my-cam' })).toThrow(/data\.label/);
    expect(parts.camera.kind).toBe('camera');
  });
});
