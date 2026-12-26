import { readdirSync, readFileSync } from 'node:fs';
import { resolveProfile } from '@devicelab/profiles';
import { describe, expect, it } from 'vitest';
import {
  type AccuracyProfileInput,
  accuracyMarkdown,
  accuracyReport,
  type DatasetRecordsFile,
  type EvidenceCapture,
  type EvidenceSet,
  engineParityReport,
  gpuProfileFromResolved,
  type ParityReportInput,
  parityMarkdown,
} from '../src/index.js';
import { CAPTURE_DIR, PROFILES_DIR, RECORDS_FILES, REFERENCE_CAPTURE_DIR, ROOT } from './fixtures.js';

// ---------------------------------------------------------------------------------------------------------------
// Parity
// ---------------------------------------------------------------------------------------------------------------

type Entries = ParityReportInput['entries'];
const entry = (requested: unknown, observed?: unknown, extra: Record<string, unknown> = {}) => ({
  requested,
  ...(observed === undefined ? {} : { observed, verifiedBy: ['probe'] }),
  status: 'exact',
  basis: 'measured',
  ...extra,
});
const doc = (kind: 'full' | 'lite', entries: Entries, hash = 'h1'): ParityReportInput => ({
  phase: 'session',
  profile: { id: 'p', hash },
  engine: { kind, browser: { name: 'edge', version: '159', ...(kind === 'full' ? { build: 'stock' } : {}) } },
  entries,
});

const LITE: Entries = {
  locale: entry('en-US', 'en-US'),
  timezone: entry('America/New_York', 'America/New_York'),
  'browser.userAgent': entry('generated', { string: 'UA/1', brands: [] }),
  'display.orientation': entry('landscape-primary', { type: 'landscape-primary', angle: 0 }),
  'memory.deviceMemoryGB': entry(8, 8),
  'cpu.hardwareConcurrency': entry(16, 16),
  'area.css': entry(undefined, undefined, { basis: 'none' }),
  'automation.protocol': entry('none', undefined, { basis: 'none' }),
};
const FULL: Entries = {
  locale: entry('en-US', 'en-US'),
  timezone: entry('America/New_York', 'America/New_York'),
  'browser.userAgent': entry('override', 'UA/1'),
  'display.orientation': entry('landscape-primary', 'landscape-primary'),
  'memory.deviceMemoryGB': entry(8),
  'cpu.hardwareConcurrency': entry(16, 12, { reason: { code: 'readback-mismatch' } }),
  'os.version': entry('11'),
  'automation.protocol': entry('cdp', undefined, { basis: 'none' }),
};

describe('engineParityReport (ADR 6 §2)', () => {
  const r = engineParityReport(doc('lite', LITE), doc('full', FULL), { bootstrap: { resamples: 200 } });
  const field = (id: string) => r.fields.find((f) => f.id === id);

  it('scores profile values on probe keys both engines read back, window realm only', () => {
    expect(field('locale@window')).toMatchObject({ area: 'profile-values', pass: true });
    // the string reading of an object observation is compared with a plain string
    expect(field('browser.userAgent@window')).toMatchObject({
      pass: true,
      note: 'compared the string reading of both',
    });
    expect(field('display.orientation@window')?.pass).toBe(false);
    expect(field('cpu.hardwareConcurrency@window')).toMatchObject({
      pass: false,
      lite: 16,
      full: 12,
      note: 'values differ; full mode read back a value other than the profile value',
    });
    // read back by lite only: defined, not run, so it lowers coverage instead of scoring
    expect(field('memory.deviceMemoryGB@window')).toBeUndefined();
    expect(r.excluded).toContainEqual({
      id: 'memory.deviceMemoryGB@window',
      area: 'profile-values',
      reason: 'not run: only lite mode read the value back',
    });
    const pv = r.areas.find((a) => a.area === 'profile-values');
    expect(pv).toMatchObject({ measured: true, checks: 5, passed: 3, score: 0.6, coverage: round(5 / 6) });
    expect(pv?.interval?.lower).toBeLessThan(0.6);
  });

  it('checks report parity on subjects and requested values, not status or mechanism', () => {
    expect(field('os.version')).toMatchObject({
      area: 'developer-experience',
      pass: false,
      note: 'reported by full mode only',
    });
    expect(field('area.css')).toMatchObject({ pass: false, note: 'reported by lite mode only' });
    expect(field('locale')).toEqual({
      id: 'locale',
      field: 'locale',
      area: 'developer-experience',
      kind: 'report-subject',
      pass: true,
    });
    expect(field('os.version')?.full).toBe('11');
    // descriptive requested values: presence only
    expect(field('browser.userAgent')).toMatchObject({ pass: true });
    expect(field('automation.protocol')?.pass).toBe(true);
    const dx = r.areas.find((a) => a.area === 'developer-experience');
    expect(dx).toMatchObject({ measured: true, checks: 9, passed: 7, coverage: 1 });
  });

  it('reports areas without input as not measured (null, never 0 or 100), and P(p) as incomplete', () => {
    expect(r.notMeasured).toEqual([
      'platform-surface',
      'css-layout',
      'rendering',
      'events-timing',
      'networking-storage',
      'media-devices',
    ]);
    for (const a of r.areas.filter((x) => !x.measured)) {
      expect(a).toMatchObject({ score: null, coverage: null, interval: null, checks: 0 });
      expect(a.basis).toMatch(/^not measured: /);
    }
    expect(r.score).toBeNull();
    expect(r.status).toBe('incomplete');
    expect(r.publishable).toBe(false);
    // partial: (0.15 * 0.6 + 0.10 * 7/9) / 0.25
    expect(r.partialScore).toBeCloseTo((100 * (0.15 * 0.6 + 0.1 * (7 / 9))) / 0.25, 1);
    expect(r.totals).toEqual({ checks: 14, passed: 10, failed: 4, excluded: 1 });
  });

  it('evaluates no parity-bar condition without its suite', () => {
    expect(r.bar.meetsBar).toBe(false);
    expect(r.bar.met).toBe(0);
    for (const c of r.bar.conditions) {
      expect(c.met).toBeNull();
      expect(c.note).toMatch(/^not measured: /);
    }
  });

  it('excludes checks that are unstable in full mode (two full-mode runs)', () => {
    const repeat = doc('full', {
      ...FULL,
      timezone: entry('America/New_York', 'UTC'),
      locale: entry('en-GB', 'en-US'),
    });
    const s = engineParityReport(doc('lite', LITE), doc('full', FULL), { fullRepeat: repeat });
    expect(s.fullModeStabilityFilter).toBe(true);
    expect(s.fields.find((f) => f.id === 'timezone@window')).toBeUndefined();
    expect(s.excluded).toContainEqual({
      id: 'timezone@window',
      area: 'profile-values',
      reason: 'unstable in full mode: two runs observed different values',
    });
    expect(s.excluded.map((x) => x.id)).toContain('locale');
  });

  it('refuses reports of different profiles or swapped engines', () => {
    expect(() => engineParityReport(doc('full', FULL), doc('full', FULL))).toThrow(/lite report/);
    expect(() => engineParityReport(doc('lite', LITE), doc('full', FULL, 'h2'))).toThrow(/different profiles/);
  });

  it('renders a markdown summary that names what is not measured', () => {
    const md = parityMarkdown(
      [{ label: 'fake-browser', description: 'Full mode on a fake browser.', reports: [r] }],
      'today',
    );
    expect(md).toContain('## fake-browser');
    expect(md).toContain('| p | 60.0% (3/5, coverage 83.3%)');
    expect(md).toMatch(/Not measured \(score null, not 0 or 100\)/);
    expect(md).toContain('null (incomplete)');
  });
});

function round(x: number) {
  return +x.toFixed(4);
}

// ---------------------------------------------------------------------------------------------------------------
// Accuracy
// ---------------------------------------------------------------------------------------------------------------

const PATCHED_DIR = `${ROOT}research/gpu-dataset/pilot/patched/`;
function pool(): EvidenceCapture[] {
  const out: EvidenceCapture[] = [];
  const sets: [string, EvidenceSet][] = [
    [REFERENCE_CAPTURE_DIR, 'reference'],
    [CAPTURE_DIR, 'pilot'],
    [PATCHED_DIR, 'patched'],
  ];
  for (const [dir, set] of sets)
    for (const f of readdirSync(dir)
      .filter((x) => x.endsWith('.json'))
      .sort())
      out.push({ input: { doc: JSON.parse(readFileSync(`${dir}${f}`, 'utf8')), file: `${dir}${f}` }, set });
  return out;
}
const POOL = pool();
const RECORDS = RECORDS_FILES.map((f) => JSON.parse(readFileSync(f, 'utf8')) as DatasetRecordsFile);

async function input(id: string): Promise<AccuracyProfileInput> {
  const res = await resolveProfile(id, { repository: PROFILES_DIR });
  const v = res.resolved.value as { browser?: { name?: string }; gpu?: { ref?: string; pci?: { device?: string } } };
  return {
    id,
    browser: v.browser?.name,
    gpu: v.gpu?.ref
      ? { ref: v.gpu.ref, pciDevice: v.gpu.pci?.device, profile: gpuProfileFromResolved(res.resolved) }
      : null,
  };
}

describe('accuracyReport (ADR 5) over the GPU dataset captures', () => {
  it('scores an Edge RTX 5070 Ti profile on the reference Edge captures and the devicelab Chromium sessions', async () => {
    const r = accuracyReport(await input('win11-26200-edge-rtx5070ti-1440p'), POOL, RECORDS);
    expect(r.status).toBe('scored');
    expect(r.profile.gpu).toMatchObject({ ref: 'gpu/nvidia-rtx-5070-ti', recordClass: 'measured-reference' });
    expect(r.evaluations.map((e) => e.id)).toEqual(['profile-vs-device', 'devicelab-chromium-session']);
    const [device, session] = r.evaluations;
    // three probe captures (A 143 + C 5 + E 5 + B/render/D record fields) and the scenes capture, all on the card
    expect(device?.captures.map((c) => c.browser)).toEqual(['edge', 'edge', 'edge', 'edge']);
    expect(device?.totals.failed).toBe(0);
    expect(device?.leftOut.inferred).toBe(0);
    const measured = device?.areas.filter((a) => a.measured).map((a) => a.area);
    expect(measured).toEqual(['apis', 'graphics', 'performance']);
    for (const a of device?.areas ?? []) {
      if (a.measured) expect(a.score).toBe(1);
      else expect(a).toMatchObject({ score: null, checks: 0, gpuFieldCoverage: null });
    }
    expect(device?.score).toBeNull();
    expect(device?.status).toBe('incomplete');
    expect(device?.incompleteAreas).toEqual(expect.arrayContaining(['layout', 'text', 'network', 'consistency']));
    expect(device?.partialScore).toBe(100);
    // the profiled devicelab Chromium captures on the card; the unprofiled one is not a session
    expect(session?.captures.map((c) => c.sessionProfileRecord)).toEqual([
      'gpurec-nvidia-rtx-5070-ti-pilot-dev-win11',
      'gpurec-nvidia-rtx-5070-ti-pilot-dev-win11',
    ]);
    expect(session?.areas.find((a) => a.area === 'performance')?.measured).toBe(false);
    expect(session?.failures.length).toBeGreaterThan(0);
    expect(session?.failures.every((f) => ['C', 'E'].includes(f.layer))).toBe(true);
    const reasons = Object.fromEntries(r.notUsed.map((n) => [n.captureId, n.reason]));
    expect(reasons['cap-2026-12-25-nvidia-2c05-chromium159-d3d11-033623']).toMatch(/no profile switch/);
    expect(reasons['cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859']).toMatch(/kit 0\.1\.0/);
    expect(reasons['cap-2026-12-25-nvidia-2c05-brave159-d3d11-042205']).toMatch(/captured with brave/);
  });

  it('counts what Brave really shows on the card against a profile with Edge-measured values', async () => {
    const r = accuracyReport(await input('win11-26200-brave-rtx5070ti-1440p'), POOL, RECORDS);
    const device = r.evaluations.find((e) => e.id === 'profile-vs-device');
    expect(device?.captures.every((c) => c.browser === 'brave')).toBe(true);
    expect(device?.totals.failed).toBeGreaterThan(0);
    expect(device?.failures.some((f) => f.status === 'lower' && f.layer === 'A')).toBe(true);
  });

  it('lists profiles without real-hardware evidence as no evidence, not scored', async () => {
    const r5080 = accuracyReport(await input('win11-26200-edge-rtx5080-1440p'), POOL, RECORDS);
    expect(r5080).toMatchObject({ status: 'no-evidence', evaluations: [] });
    expect(r5080.reason).toMatch(/inferred/);
    expect(r5080.notUsed.map((n) => n.captureId)).toEqual([
      'cap-2026-12-25-nvidia-2c02-chromium159-d3d11-033630',
      'cap-2026-12-25-nvidia-2c02-chromium159-d3d11-034922',
    ]);
    // the delivery view does not make an inferred profile scorable either: no card of the model was measured
    expect(
      accuracyReport(await input('win11-26200-edge-rtx5080-1440p'), POOL, RECORDS, { includeInferred: true }).status,
    ).toBe('no-evidence');
    const base = accuracyReport(await input('win11-26200-chromium-base'), POOL, RECORDS);
    expect(base).toMatchObject({ status: 'no-evidence', profile: { gpu: null } });
    expect(base.reason).toMatch(/no GPU part/);
    // no capture with Chrome on kit 0.2 or later: only the devicelab Chromium sessions count
    const chrome = accuracyReport(await input('win11-26200-chrome-rtx5070ti-4k'), POOL, RECORDS);
    expect(chrome.evaluations.map((e) => e.id)).toEqual(['devicelab-chromium-session']);

    const md = accuracyMarkdown([r5080, base, chrome], 'today');
    expect(md).toContain('## No evidence');
    expect(md).toContain('| win11-26200-edge-rtx5080-1440p | NVIDIA GeForce RTX 5080 |');
    expect(md).toContain('| win11-26200-chrome-rtx5070ti-4k | devicelab-chromium-session |');
  });
});
