import { DeviceLabError, type Matrix } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { expandMatrix, pairwise, prunedReport, renderId, resolveMatrix } from '../src/index.js';
import { repo } from './fixtures.js';

const matrix: Matrix = {
  matrix: 'test-matrix',
  base: 'win11-chromium-base',
  axes: {
    'browser.ref': ['browser/chrome', 'browser/edge'],
    'gpu.ref': ['gpu/nvidia-rtx-5070', 'gpu/nvidia-rtx-5070-ti'],
    'display.ref': ['display/1080p-100pct', 'display/1440p-125pct'],
  },
  exclude: [{ 'browser.ref': 'browser/edge', 'display.ref': 'display/1080p-100pct' }],
  include: [
    { 'browser.ref': 'browser/firefox', 'gpu.ref': 'gpu/nvidia-rtx-5070-ti', 'theme.ref': 'theme/windows-11-gecko' },
  ],
  idTemplate: 'm-{browser.ref|basename}-{gpu.ref|basename}-{display.ref|basename}-{network.shaping.preset}',
};

describe('expandMatrix', () => {
  it('generates the product, removes excluded combinations and adds included ones', () => {
    const combos = expandMatrix(matrix);
    expect(combos).toHaveLength(2 * 2 * 2 - 2 + 1);
    expect(combos.filter((c) => c.included)).toHaveLength(1);
    expect(
      combos.some(
        (c) => c.values['browser.ref'] === 'browser/edge' && c.values['display.ref'] === 'display/1080p-100pct',
      ),
    ).toBe(false);
  });

  it('does not add an include entry that duplicates a product combination', () => {
    const dup = {
      ...matrix,
      include: [
        { 'browser.ref': 'browser/chrome', 'gpu.ref': 'gpu/nvidia-rtx-5070', 'display.ref': 'display/1080p-100pct' },
      ],
    };
    expect(expandMatrix(dup)).toHaveLength(6);
  });

  it('refuses axes on file-only keys', () => {
    expect(() => expandMatrix({ ...matrix, axes: { id: ['a-b-c'] } })).toThrow(DeviceLabError);
  });
});

describe('pairwise sampling', () => {
  const axes = ['a', 'b', 'c', 'd'];
  const combos: Record<string, unknown>[] = [];
  for (const a of [1, 2, 3])
    for (const b of [1, 2, 3]) for (const c of [1, 2, 3]) for (const d of [1, 2, 3]) combos.push({ a, b, c, d });

  it('covers every pair with fewer combinations, deterministically per seed', () => {
    const sample = pairwise(combos, axes, 7);
    expect(sample.length).toBeLessThan(combos.length);
    for (let i = 0; i < axes.length; i++) {
      for (let j = i + 1; j < axes.length; j++) {
        for (const x of [1, 2, 3]) {
          for (const y of [1, 2, 3]) {
            const ai = axes[i] as string;
            const aj = axes[j] as string;
            expect(sample.some((s) => s[ai] === x && s[aj] === y)).toBe(true);
          }
        }
      }
    }
    expect(pairwise(combos, axes, 7)).toEqual(sample);
  });

  it('is applied by expandMatrix when sample is set', () => {
    expect(
      expandMatrix({ ...matrix, include: [], exclude: [], sample: { strategy: 'pairwise', seed: 1 } }).length,
    ).toBeLessThanOrEqual(8);
  });
});

describe('renderId', () => {
  it('applies filters, falls back to "none" and sanitises', () => {
    const values: Record<string, unknown> = { 'gpu.ref': 'gpu/nvidia-rtx-5070', zoom: 1.25, name: 'Chrome' };
    expect(renderId('x-{gpu.ref|basename}-{zoom}-{name|lower}-{missing}', (p) => values[p])).toBe(
      'x-nvidia-rtx-5070-1-25-chrome-none',
    );
    expect(() => renderId('{a|upper}', () => 'x')).toThrow(DeviceLabError);
    expect(() => renderId('{a}', () => ({ o: 1 }))).toThrow(DeviceLabError);
    expect(() => renderId('{a}', () => '')).toThrow(DeviceLabError); // too short
  });
});

describe('resolveMatrix', () => {
  it('resolves every combination with the axis values as the matrix layer', async () => {
    const result = await resolveMatrix(matrix, { repository: repo() });
    expect(result.pruned).toEqual([]);
    expect(result.profiles).toHaveLength(7);
    const ff = result.profiles.find((p) => p.value.browser.name === 'firefox');
    // The include entry leaves display.ref out; the base has no display, and network.shaping.preset is absent.
    expect(ff?.id).toBe('m-firefox-nvidia-rtx-5070-ti-none-none');
    const one = result.profiles.find((p) => p.id === 'm-edge-nvidia-rtx-5070-1440p-125pct-none');
    expect(one?.value.gpu?.pci?.device).toBeDefined();
    expect(one?.value.display?.width).toBe(2560);
    expect(one?.provenance('gpu.ref')?.chain[0]).toMatchObject({ layer: 'matrix', source: 'matrix:test-matrix' });
    expect(one?.provenance('id')?.chain[0]?.layer).toBe('matrix');
  });

  it('prunes combinations with error findings and lists them with the rule', async () => {
    const result = await resolveMatrix(matrix, {
      repository: repo(),
      check: (r) =>
        r.value.browser.name === 'edge' && r.value.gpu?.ref === 'gpu/nvidia-rtx-5070'
          ? [{ rule: 'test.no-edge-5070', severity: 'error', message: 'not a real device' }]
          : [{ rule: 'test.info', severity: 'info', message: 'fine' }],
    });
    expect(result.profiles).toHaveLength(6);
    expect(result.pruned).toEqual([
      {
        id: 'm-edge-nvidia-rtx-5070-1440p-125pct-none',
        values: {
          'browser.ref': 'browser/edge',
          'gpu.ref': 'gpu/nvidia-rtx-5070',
          'display.ref': 'display/1440p-125pct',
        },
        findings: [{ rule: 'test.no-edge-5070', severity: 'error', message: 'not a real device' }],
      },
    ]);
    expect(prunedReport(result)).toMatchObject({ matrix: 'test-matrix', generated: 7, kept: 6 });
  });

  it('refuses an idTemplate that does not tell combinations apart', async () => {
    const e = await resolveMatrix({ ...matrix, idTemplate: 'm-{browser.ref|basename}' }, { repository: repo() }).catch(
      (x) => x,
    );
    expect(e).toBeInstanceOf(DeviceLabError);
    expect(e.reason).toBe('MATRIX');
  });

  it('rejects axis values that are not valid profile values', async () => {
    const e = await resolveMatrix(
      { ...matrix, axes: { 'theme.colorScheme': ['purple'] }, include: [], exclude: [] },
      { repository: repo() },
    ).catch((x) => x);
    expect(e.reason).toBe('SCHEMA');
  });
});
