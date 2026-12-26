import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PART_SCHEMAS, PartFile } from '@devicelab/schema';
import { afterAll, describe, expect, it } from 'vitest';
import {
  checkPart,
  checkPartsDirectory,
  collectDisplays,
  type DisplayResearchRecord,
  GENERATOR,
  generateParts,
  getPath,
  partPath,
  serialisePart,
  staleParts,
  writePart,
} from '../src/index.js';
import { REPO_ROOT } from './helpers.js';

const result = generateParts({ repoRoot: REPO_ROOT });
const byRef = new Map(result.parts.map((g) => [`${g.part.kind}/${g.part.id}`, g]));
const partOf = (ref: string) => {
  const g = byRef.get(ref);
  if (!g) throw new Error(`no generated part ${ref}`);
  return g.part as PartFile & { meta: Record<string, unknown> };
};
const missingOf = (ref: string) =>
  (partOf(ref).meta.missing ?? {}) as Record<string, { status: string; reason: string }>;

describe('generated parts', () => {
  it('produces the expected cpu, display, os, fonts and theme parts', () => {
    expect([...byRef.keys()].sort()).toEqual([
      'cpu/intel-core-i7-1165g7',
      'cpu/intel-core-ultra-7-155h',
      'display/1080p-100pct-generated',
      'display/1440p-125pct-generated',
      'display/4k-150pct',
      'fonts/ubuntu-24-04',
      'fonts/windows-11-26100',
      'fonts/windows-11-26200',
      'fonts/windows-11-26300',
      'os/ubuntu-24-04',
      'os/windows-11-26100-generated',
      'os/windows-11-26200',
      'os/windows-11-26300',
      'theme/ubuntu-24-04-chromium',
      'theme/ubuntu-24-04-gecko',
      'theme/windows-11-26100-chromium',
      'theme/windows-11-26200-chromium',
      'theme/windows-11-26300-chromium',
    ]);
  });

  it('validates against the @devicelab/schema part schemas', () => {
    for (const g of result.parts) {
      expect(PartFile.safeParse(g.part).success, `${g.part.kind}/${g.part.id}`).toBe(true);
      const schema = PART_SCHEMAS[g.part.kind as keyof typeof PART_SCHEMAS];
      expect(schema.safeParse(JSON.parse(serialisePart(g.part))).success).toBe(true);
    }
  });

  it('passes the pipeline part checks (provenance for every value, missing paths empty)', () => {
    for (const g of result.parts) expect(checkPart(g.part, `${g.part.kind}/${g.part.id}`)).toEqual([]);
  });

  it('labels data values public or measured (one inferred rule); measured values come from the non-reference dev host', () => {
    for (const g of result.parts) {
      for (const [path, entry] of Object.entries(g.part.provenance ?? {})) {
        const label = 'provenance' in entry ? entry.provenance : undefined;
        if (label === 'inferred') {
          // Only the Chromium Windows monospace default, from the dev host's ClearType reading.
          expect(`${g.part.kind}/${g.part.id} ${path}`).toBe('fonts/windows-11-26300 data.generics.chromium.monospace');
          expect(entry).toMatchObject({ method: 'R-FONT-CLEARTYPE-FIXED', status: 'unverified' });
        }
        if (label === 'measured') {
          expect(entry.status, path).toBe('unverified');
          expect(entry.note, path).toMatch(/NON-REFERENCE host dev-win11-local/);
          expect(entry.validFor?.os).toEqual(['windows-11-26300']);
          expect((g.part.meta as Record<string, unknown>).reference).toBe(false);
        }
        if (label === undefined) {
          // Only subject definitions (project decisions: pinned OS builds, planned harvests) are unlabelled.
          if (g.part.kind === 'os') expect(entry.record).toBe('research/pins.json#assumedM1ProfileSet.os');
          else if (g.part.kind === 'fonts') {
            expect(path).toBe('data.os');
            expect(entry.record).toMatch(/^research\/os\/font-sets\//);
          } else {
            expect(g.part.kind).toBe('theme');
            expect(entry.record).toMatch(/^research\/os\/harvest-status\.json#/);
          }
        }
      }
    }
  });

  it('is deterministic and matches the committed part files byte for byte', () => {
    const again = generateParts({ repoRoot: REPO_ROOT });
    expect(again.parts.map((g) => serialisePart(g.part))).toEqual(result.parts.map((g) => serialisePart(g.part)));
    expect(staleParts(REPO_ROOT, result.parts)).toEqual([]);
  });

  it('skips CPUs research has no values for (model not decided); fonts of OS builds without an inventory get parts', () => {
    expect(result.skippedSubjects.map((s) => `${s.kind}/${s.subjectId}:${s.status}`).sort()).toEqual([
      'cpu/m1-amd-desktop-cpu:needs-decision',
      'cpu/m1-linux-cpus:needs-decision',
      'cpu/m1-nvidia-desktop-cpu:needs-decision',
    ]);
  });

  it('converts units and names (MB -> KB, x86-64 -> x64, hybrid split)', () => {
    const cpu = partOf('cpu/intel-core-ultra-7-155h');
    expect(cpu.data).toMatchObject({
      vendor: 'Intel',
      cores: 16,
      threads: 22,
      arch: 'x64',
      cacheKB: { l3: 24576 },
      hybrid: { performance: 6, efficiency: 10 },
      baseClockGHz: 1.4,
      boostClockGHz: 4.8,
    });
    // No plain base frequency in research for the i7-1165G7: missing, not the configurable-TDP value.
    const i7 = partOf('cpu/intel-core-i7-1165g7');
    expect(getPath(i7.data, 'baseClockGHz')).toBeUndefined();
    expect(missingOf('cpu/intel-core-i7-1165g7')['data.baseClockGHz']?.status).toBe('not-in-research');
  });
});

describe('research statuses carry through as missing values', () => {
  it('keeps needs-probe display areas missing with their status, never the derived guess', () => {
    const p = partOf('display/1080p-100pct-generated');
    expect(getPath(p.data, 'availByLayout')).toBeUndefined();
    expect(getPath(p.data, 'avail')).toBeUndefined();
    const m = missingOf('display/1080p-100pct-generated');
    expect(m['data.availByLayout.windows-11-default']?.status).toBe('needs-probe');
    expect(m['data.availByLayout.ubuntu-24-04-default']?.status).toBe('needs-probe');
  });

  it('keeps assumed gamut, HDR and refresh rate out of the data (needs-probe)', () => {
    for (const ref of ['display/1080p-100pct-generated', 'display/1440p-125pct-generated', 'display/4k-150pct']) {
      const p = partOf(ref);
      for (const f of ['gamut', 'hdr', 'refreshRate']) {
        expect(getPath(p.data, f), `${ref} ${f}`).toBeUndefined();
        expect(missingOf(ref)[`data.${f}`]?.status).toBe('needs-probe');
      }
    }
  });

  it('keeps needs-device benchmark scores missing', () => {
    for (const ref of ['cpu/intel-core-ultra-7-155h', 'cpu/intel-core-i7-1165g7']) {
      expect(getPath(partOf(ref).data, 'benchmarks')).toBeUndefined();
      expect(missingOf(ref)['data.benchmarks']?.status).toBe('needs-device');
    }
  });

  it('keeps the Windows UA-CH platform version missing (needs-probe); Linux is the spec value ""', () => {
    expect(getPath(partOf('os/windows-11-26200').data, 'uaPlatformVersion')).toBeUndefined();
    expect(missingOf('os/windows-11-26200')['data.uaPlatformVersion']?.status).toBe('needs-probe');
    expect(getPath(partOf('os/ubuntu-24-04').data, 'uaPlatformVersion')).toBe('');
  });

  it('labels the dev-host area measured and cross-checks it against research', () => {
    const g = byRef.get('display/1440p-125pct-generated');
    expect(getPath(g?.part.data, 'availByLayout.windows-11-default')).toEqual({
      left: 0,
      top: 0,
      width: 2048,
      height: 1104,
    });
    const check = g?.crossChecks.find((c) => c.path === 'availByLayout.windows-11-default');
    expect(check?.verdict).toBe('agree');
  });

  it('turns a needs-probe value into a missing entry even when research gives a number', () => {
    const base = JSON.parse(readFileSync(join(REPO_ROOT, 'research/hardware/display.json'), 'utf8')) as {
      collector: string;
      revision: string;
      generated: string;
      records: DisplayResearchRecord[];
    };
    const rec = structuredClone(base.records[0] as DisplayResearchRecord);
    rec.refreshRate = { value: 144, status: 'needs-probe', note: 'unconfirmed' };
    const out = collectDisplays({ display: { ...base, records: [rec] } });
    const s = out.subjects[0];
    expect(s?.normalised.values.some((v) => v.record.path === 'refreshRate')).toBe(false);
    const missing = s?.normalised.missing.find((m) => m.path === 'refreshRate');
    expect(missing?.status).toBe('needs-probe');
    // Without the probe file the observed-on-dev-host value cannot be re-derived, so it is missing too.
    const rec2 = structuredClone(base.records[1] as DisplayResearchRecord);
    const out2 = collectDisplays({ display: { ...base, records: [rec2] } });
    expect(
      out2.subjects[0]?.normalised.missing.find((m) => m.path === 'availByLayout.windows-11-default')?.status,
    ).toBe('needs-probe');
  });
});

describe('writing parts', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'devicelab-pipeline-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('never overwrites a part it did not write (hand-written examples)', () => {
    const parts = join(tmp, 'parts');
    mkdirSync(join(parts, 'display'), { recursive: true });
    copyFileSync(
      join(REPO_ROOT, 'profiles/parts/display/1080p-100pct.json'),
      join(parts, 'display', '1080p-100pct.json'),
    );
    const g = partOf('display/1080p-100pct-generated');
    const clash = { ...g, id: '1080p-100pct' } as PartFile;
    expect(() => writePart(parts, clash, GENERATOR)).toThrow(/refusing to overwrite/);
    expect(writePart(parts, g, GENERATOR)).toBe('created');
    expect(writePart(parts, g, GENERATOR)).toBe('unchanged');
    expect(readFileSync(partPath(parts, 'display', g.id), 'utf8')).toBe(serialisePart(g));
  });

  it('the committed parts directory has no CI issues', () => {
    expect(checkPartsDirectory(join(REPO_ROOT, 'profiles', 'parts'))).toEqual([]);
  });
});
