import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GpuPart, PartFile } from '../src/index.js';

// biome-ignore lint/suspicious/noExplicitAny: tests mutate raw JSON fixtures freely
type Raw = any;

const dir = fileURLToPath(new URL('../../../research/gpu-dataset/parts/gpu/', import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
const load = (f: string) => JSON.parse(readFileSync(dir + f, 'utf8'));
const inferred = () => load('nvidia-rtx-5070.json');
const measured = () => load('nvidia-rtx-5070-ti.json');

/** First provenance key whose entry has the given label. */
function keyWith(part: { provenance: Record<string, { provenance: string }> }, label: string): string {
  const key = Object.keys(part.provenance).find((k) => part.provenance[k]?.provenance === label);
  if (!key) throw new Error(`no ${label} entry`);
  return key;
}

describe('GpuPart accepts the generated dataset parts as they are', () => {
  it('finds the generated parts', () => {
    expect(files.sort()).toEqual([
      'amd-radeon-rx-7600.json',
      'intel-arc-graphics-mtl.json',
      'intel-iris-xe-tgl-gt2.json',
      'nvidia-rtx-5060-ti.json',
      'nvidia-rtx-5070-ti.json',
      'nvidia-rtx-5070.json',
      'nvidia-rtx-5080.json',
    ]);
  });
  it.each(files)('%s', (f) => {
    const raw = load(f);
    const parsed = GpuPart.parse(raw);
    expect(parsed).toEqual(raw); // nothing stripped or added
    expect(PartFile.parse(raw).kind).toBe('gpu');
  });
});

describe('GpuPart rejects broken parts', () => {
  it('an inferred value relabelled measured (method left in place)', () => {
    const p = inferred();
    p.provenance[keyWith(p, 'inferred')].provenance = 'measured';
    const r = GpuPart.safeParse(p);
    expect(r.success).toBe(false);
  });

  it('an inferred value relabelled measured, with method and status removed (record class rule)', () => {
    const p = inferred();
    const entry = p.provenance[keyWith(p, 'inferred')];
    entry.provenance = 'measured';
    delete entry.method;
    delete entry.status;
    const r = GpuPart.safeParse(p);
    expect(r.success).toBe(false);
    expect(r.error?.issues.some((i) => i.message.includes('carries no measured value'))).toBe(true);
  });

  it('a public value relabelled measured in an inferred part', () => {
    const p = inferred();
    p.provenance[keyWith(p, 'public')].provenance = 'measured';
    expect(GpuPart.safeParse(p).success).toBe(false);
  });

  it('a measured value that carries an inference method', () => {
    const p = measured();
    p.provenance[keyWith(p, 'measured')].method = 'R-ARCH-INHERIT';
    expect(GpuPart.safeParse(p).success).toBe(false);
  });

  it('an inferred value with confidence above 0.9', () => {
    const p = inferred();
    p.provenance[keyWith(p, 'inferred')].confidence = { band: 'high', score: 0.95 };
    expect(GpuPart.safeParse(p).success).toBe(false);
  });

  it('a confidence band that disagrees with its score', () => {
    const p = measured();
    p.provenance[keyWith(p, 'measured')].confidence = { band: 'high', score: 0.6 };
    expect(GpuPart.safeParse(p).success).toBe(false);
  });

  it('an inferred part labelled reference', () => {
    const p = inferred();
    p.meta.reference = true;
    expect(GpuPart.safeParse(p).success).toBe(false);
  });

  it.each([
    ['kind', (p: Raw) => delete p.kind],
    ['id', (p: Raw) => delete p.id],
    ['version', (p: Raw) => delete p.version],
    ['data', (p: Raw) => delete p.data],
    ['data.pci', (p: Raw) => delete p.data.pci],
    ['data.pci.device', (p: Raw) => delete p.data.pci.device],
    ['provenance', (p: Raw) => delete p.provenance],
    ['meta', (p: Raw) => delete p.meta],
    ['meta.recordClass', (p: Raw) => delete p.meta.recordClass],
    ['an entry confidence', (p: Raw) => delete p.provenance[keyWith(p, 'measured')].confidence],
    ['an entry record', (p: Raw) => delete p.provenance[keyWith(p, 'measured')].record],
  ])('missing %s', (_name, mutate) => {
    const p = measured();
    mutate(p);
    expect(GpuPart.safeParse(p).success).toBe(false);
  });

  it('an empty provenance map', () => {
    const p = measured();
    p.provenance = {};
    expect(GpuPart.safeParse(p).success).toBe(false);
  });

  it('unknown keys and malformed values', () => {
    const typo = measured();
    typo.data.webgl2x = {};
    expect(GpuPart.safeParse(typo).success).toBe(false);

    const lowerGl = measured();
    lowerGl.data.webgl.d3d11.max_samples = 4;
    expect(GpuPart.safeParse(lowerGl).success).toBe(false);

    const badPci = measured();
    badPci.data.pci.vendor = '10DE';
    expect(GpuPart.safeParse(badPci).success).toBe(false);

    const badBackend = measured();
    badBackend.data.webgl.d3d13 = {};
    expect(GpuPart.safeParse(badBackend).success).toBe(false);

    const version0 = measured();
    version0.version = 0;
    expect(GpuPart.safeParse(version0).success).toBe(false);
  });
});
