import { describe, expect, it } from 'vitest';
import {
  cssRectFromPhysical,
  dedupe,
  mbToKb,
  measuredValue,
  mergePart,
  missingStatusFor,
  missingValue,
  normaliseArch,
  publicValue,
  reviewFromResearch,
  toRecordSource,
  vendorId,
} from '../src/index.js';

const subject = { kind: 'display' as const, id: 'test-display' };
const origin = { file: 'research/hardware/display.json', key: 'test-display', field: 'x' };
const vendorDoc = { kind: 'vendor-doc' as const, url: 'https://learn.microsoft.com/x', retrieved: '2026-12-20' };
const probe = {
  kind: 'probe' as const,
  run: 'research/notes/R4-probes/dev-host-text-display.json',
  host: 'dev-win11-local',
};

describe('normalisation', () => {
  it('converts units and names', () => {
    expect(mbToKb(24)).toBe(24576);
    expect(normaliseArch('x86-64')).toBe('x64');
    expect(normaliseArch('aarch64')).toBe('arm64');
    expect(() => normaliseArch('mips')).toThrow();
    const vendors = [
      { kind: 'vendor' as const, vendor: '0x8086', name: 'Intel Corporation' },
      { kind: 'vendor' as const, vendor: '0x1002', name: 'Advanced Micro Devices, Inc. [AMD/ATI]' },
    ];
    expect(vendorId('Intel', vendors)).toEqual({ pciVendor: '0x8086', short: 'Intel' });
    expect(vendorId('GenuineIntel', vendors)?.pciVendor).toBe('0x8086');
    expect(vendorId('AMD', vendors)?.short).toBe('AMD');
    expect(vendorId('Qualcomm', vendors)).toBeUndefined();
  });

  it("follows Chromium's ScaleToEnclosingRect", () => {
    expect(cssRectFromPhysical({ left: 0, top: 0, width: 2560, height: 1380 }, 1.25)).toEqual({
      left: 0,
      top: 0,
      width: 2048,
      height: 1104,
    });
    expect(cssRectFromPhysical({ left: 0, top: 0, width: 1366, height: 727 }, 1.25)).toEqual({
      left: 0,
      top: 0,
      width: 1093,
      height: 582,
    });
  });

  it('converts research citations into record sources', () => {
    expect(
      toRecordSource({
        kind: 'source',
        repo: 'chromium/src',
        path: 'ui/display/win/screen_win.cc',
        revision: '159.0.8154.112',
        lines: '293-294',
        checked: '2026-12-20',
      }),
    ).toEqual({
      kind: 'source',
      ref: 'chromium/src@159.0.8154.112:ui/display/win/screen_win.cc#L293-294',
      retrieved: '2026-12-20',
    });
    expect(toRecordSource(probe, { os: 'windows-11-26300', date: '2026-12-20' })).toEqual({
      ...probe,
      os: 'windows-11-26300',
      date: '2026-12-20',
    });
  });

  it('maps research statuses: needs-* and assumed become missing; observed values stay usable', () => {
    expect(missingStatusFor('needs-probe')).toBe('needs-probe');
    expect(missingStatusFor('needs-device')).toBe('needs-device');
    expect(missingStatusFor('needs-decision')).toBe('needs-decision');
    expect(missingStatusFor('assumed')).toBe('needs-probe');
    expect(missingStatusFor('observed-on-dev-host')).toBeUndefined();
    expect(missingStatusFor(undefined)).toBeUndefined();
  });

  it('never carries an approval over from a research file', () => {
    expect(reviewFromResearch('approved')).toEqual({ state: 'draft' });
    expect(reviewFromResearch('conflict')).toEqual({ state: 'flagged' });
    expect(reviewFromResearch('cross-checked')).toEqual({ state: 'cross-checked' });
  });
});

describe('labels need their evidence', () => {
  it('rejects a measured value without a probe and a public value with one', () => {
    expect(() =>
      measuredValue({
        subject,
        path: 'width',
        value: 1,
        sources: [vendorDoc],
        origin,
        sourceIds: [],
        basis: 'x',
        reference: false,
      }),
    ).toThrow(/probe source/);
    expect(() =>
      publicValue({ subject, path: 'width', value: 1, sources: [vendorDoc, probe], origin, sourceIds: [], basis: 'x' }),
    ).toThrow();
  });

  it('caps non-reference measurements at 0.9 and marks them unverified', () => {
    const v = measuredValue({
      subject,
      path: 'width',
      value: 1,
      sources: [probe],
      origin,
      sourceIds: ['S8'],
      basis: 'x',
      reference: false,
      score: 1,
    });
    expect(v.record).toMatchObject({
      provenance: 'measured',
      confidence: { band: 'high', score: 0.9 },
      status: 'unverified',
    });
  });

  it('dedupes equal records and reports different values as conflicts', () => {
    const a = publicValue({
      subject,
      path: 'width',
      value: 1920,
      sources: [vendorDoc],
      origin,
      sourceIds: ['S14'],
      basis: 'x',
    });
    const b = publicValue({
      subject,
      path: 'width',
      value: 1920,
      sources: [{ kind: 'spec', url: 'https://drafts.csswg.org/x', retrieved: '2026-12-20' }],
      origin,
      sourceIds: ['spec'],
      basis: 'x',
    });
    const c = publicValue({
      subject,
      path: 'height',
      value: 1080,
      sources: [vendorDoc],
      origin,
      sourceIds: [],
      basis: 'x',
    });
    const d = publicValue({
      subject,
      path: 'height',
      value: 1200,
      sources: [vendorDoc],
      origin,
      sourceIds: [],
      basis: 'x',
    });
    const out = dedupe([a, b, c, d]);
    expect(out.values).toHaveLength(1);
    expect(out.values[0]?.record.sources).toHaveLength(2);
    expect(out.values[0]?.sourceIds).toEqual(['S14', 'spec']);
    expect(out.conflicts.map((x) => x.id)).toEqual(['rec-display-test-display-height']);
  });
});

describe('merge', () => {
  const base = { kind: 'display' as const, id: 'test-display', generator: 'test', generated: '2026-12-20' };
  const pub = (path: string, value: unknown) =>
    publicValue({
      subject,
      path,
      value,
      sources: [vendorDoc],
      origin: { ...origin, field: path },
      sourceIds: ['S14'],
      basis: 'x',
    });
  const values = [pub('width', 1920), pub('height', 1080), pub('scaleFactor', 1)];

  it('writes data, a provenance map and the missing values with their status', () => {
    const { part } = mergePart({
      ...base,
      values,
      missing: [missingValue(subject, 'refreshRate', 'needs-probe', 'not probed', { ...origin, field: 'refreshRate' })],
      requireApproved: false,
    });
    expect(part.data).toEqual({ width: 1920, height: 1080, scaleFactor: 1 });
    expect(part.provenance?.['data.width']).toMatchObject({
      record: 'research/hardware/display.json#test-display',
      field: 'width',
      provenance: 'public',
    });
    expect(
      ((part.meta as Record<string, unknown>).missing as Record<string, unknown>)['data.refreshRate'],
    ).toMatchObject({ status: 'needs-probe' });
    expect((part.data as Record<string, unknown>).refreshRate).toBeUndefined();
    expect(part.version).toBe(1);
  });

  it('refuses a missing path that also has a value', () => {
    expect(() =>
      mergePart({
        ...base,
        values,
        missing: [missingValue(subject, 'width', 'needs-probe', 'x', origin)],
        requireApproved: false,
      }),
    ).toThrow(/listed missing/);
  });

  it('bumps the version only when the content changes', () => {
    const first = mergePart({ ...base, values, missing: [], requireApproved: false }).part;
    const same = mergePart({ ...base, values, missing: [], requireApproved: false, previous: first }).part;
    expect(same.version).toBe(1);
    const changed = mergePart({
      ...base,
      values: [pub('width', 1920), pub('height', 1080), pub('scaleFactor', 1.25)],
      missing: [],
      requireApproved: false,
      previous: first,
    }).part;
    expect(changed.version).toBe(2);
  });
});
