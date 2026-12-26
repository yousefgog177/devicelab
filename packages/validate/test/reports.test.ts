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
  type ParityWptInput,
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

  it('evaluates the parity-bar conditions whose input exists, and names the input the others need', () => {
    expect(r.bar).toMatchObject({ meetsBar: false, met: 0, total: 10 });
    expect(r.bar.counts).toEqual({ met: 0, unmet: 2, 'not-measurable': 1, 'not-measured': 7 });
    const c = (id: string) => r.bar.conditions.find((x) => x.id === id);
    // condition 1: two window-realm values differ, so 100% cannot be reached
    expect(c('probe')).toMatchObject({ number: 1, status: 'unmet', met: false, value: 0.6 });
    expect(c('probe')?.requirements.find((q) => q.id === 'keys')).toMatchObject({ value: 6, met: false });
    expect(c('probe')?.requirements.find((q) => q.id === 'not-run')).toMatchObject({ value: 1, met: false });
    expect(c('wpt')).toMatchObject({
      status: 'not-measured',
      note: 'not measured: no WPT report of this profile was given',
    });
    // condition 8: six areas have no checks (developer experience has coverage 1)
    expect(c('coverage')).toMatchObject({ status: 'unmet', value: '1 of 8 areas' });
    expect(c('stability')).toMatchObject({ status: 'not-measurable', value: '1 of 3 runs', met: null });
    for (const id of ['geometry', 'screenshots', 'events', 'netlab', 'high-severity-bugs', 'contract-tests']) {
      expect(c(id)?.status).toBe('not-measured');
      expect(c(id)?.note).toMatch(/^not measured: /);
    }
    expect(r.wpt).toBeNull();
  });

  it("compares only the page's layout map of the keyboard read-back", () => {
    const map = { KeyQ: 'q', KeyW: 'w' };
    const lite: Entries = { 'input.keyboardLayout': entry('en-US', { layoutMap: map }) };
    const full: Entries = {
      'input.keyboardLayout': entry('en-US', { layoutMap: { ...map }, browserLayoutMap: { KeyQ: 'a' } }),
    };
    const s = engineParityReport(doc('lite', lite), doc('full', full));
    expect(s.fields.find((f) => f.id === 'input.keyboardLayout@window')).toMatchObject({
      pass: true,
      note: 'compared the layoutMap part of both',
    });
    const other: Entries = {
      'input.keyboardLayout': entry('en-US', { layoutMap: { KeyQ: 'a' }, browserLayoutMap: map }),
    };
    expect(engineParityReport(doc('lite', lite), doc('full', other)).fields[0]).toMatchObject({
      id: 'input.keyboardLayout@window',
      pass: false,
      note: 'values differ',
    });
  });

  it('is not measurable on condition 1 when every window-realm value matches', () => {
    const same: Entries = { locale: entry('en-US', 'en-US'), timezone: entry('UTC', 'UTC') };
    const s = engineParityReport(doc('lite', same), doc('full', same));
    const probe = s.bar.conditions.find((x) => x.id === 'probe');
    expect(probe).toMatchObject({ status: 'not-measurable', value: 1 });
    expect(probe?.note).toBe(
      'not measurable: 2 keys, fewer than 300; realms not probed: same-origin-iframe, cross-origin-iframe, worker',
    );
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
    expect(md).toContain('| p | not measured | 60.0% (3/5, coverage 83.3%)');
    expect(md).toMatch(/Not measured \(score null, not 0 or 100\)/);
    expect(md).toContain('null (incomplete)');
    expect(md).toContain('0/10 met; 2 unmet, 1 not measurable, 7 not measured');
    expect(md).toContain(
      '| 10 | conditions 1–9 hold in each of the last 3 nightly runs before a release | not measurable (1) | 1 of 3 runs |',
    );
    expect(md).not.toContain('## Web-platform-tests input');
  });
});

/** A WPT report of profile `p` (counts only; no WPT file). */
const WPT: ParityWptInput = {
  generated: '2026-12-26',
  wpt: { revision: 'abc', checkout: ['dom/nodes', 'resources', 'webidl'] },
  subset: { include: ['dom', 'webidl', 'html/syntax'] },
  profile: 'p',
  engines: [
    { engine: 'lite', label: 'lite L1' },
    {
      engine: 'full',
      label: 'edge (Edg/159.0.1.2) presenting edge 159',
      browser: { name: 'edge', version: '159.0.1.2' },
    },
  ],
  protocol: { runsPerEngine: 1, retries: 0, fullModeStabilityRuns: 1 },
  summary: {
    tests: { discovered: 30, skipped: 4, compared: 26, liteNotRun: 0, fullNotRun: 0 },
    rows: { compared: 400, agree: 380 },
    agreement: 0.95,
    directories: [
      { directory: 'dom', compared: 100, agree: 80 },
      { directory: 'dom/nodes', compared: 200, agree: 200 },
      { directory: 'html/syntax', compared: 50, agree: 50 },
      { directory: 'webidl/ecmascript-binding', compared: 50, agree: 50 },
    ],
  },
};

describe('engineParityReport with a WPT report (ADR 6 condition 2, platform surface)', () => {
  const r = engineParityReport(doc('lite', LITE), doc('full', FULL), { wpt: WPT, wptSource: 'wpt.json' });

  it('aggregates the rows per included directory with its area and plans/05 floor', () => {
    expect(r.wpt).toMatchObject({ source: 'wpt.json', profile: 'p', rows: { compared: 400, agree: 380 } });
    expect(r.wpt?.directories).toEqual([
      expect.objectContaining({
        directory: 'dom',
        area: 'platform-surface',
        floor: 0.99,
        compared: 300,
        agree: 280,
        agreement: 0.9333,
        meetsFloor: false,
      }),
      expect.objectContaining({ directory: 'html/syntax', floor: 0.99, compared: 50, agreement: 1, meetsFloor: true }),
      expect.objectContaining({ directory: 'webidl', floor: 0.97, compared: 50, agree: 50, meetsFloor: true }),
    ]);
  });

  it('scores the platform-surface area from the subtests and adds it to the partial score by weight', () => {
    const ps = r.areas.find((a) => a.area === 'platform-surface');
    expect(ps).toMatchObject({ measured: true, checks: 400, passed: 380, score: 0.95, coverage: null });
    expect(ps?.basis).toMatch(/^400 WPT subtests \(dom\/, html\/syntax\/, webidl\/\) .*coverage is unknown$/);
    expect(r.notMeasured).not.toContain('platform-surface');
    // (0.15 * 0.95 + 0.15 * 0.6 + 0.10 * 7/9) / 0.40
    expect(r.partialScore).toBeCloseTo((100 * (0.15 * 0.95 + 0.15 * 0.6 + 0.1 * (7 / 9))) / 0.4, 1);
    // the per-check list stays the probe and report checks; WPT rows are counts
    expect(r.totals.checks).toBe(14);
  });

  it('evaluates condition 2 as not measurable on one run, with the floors and the missing scope', () => {
    const c = r.bar.conditions.find((x) => x.id === 'wpt');
    expect(c).toMatchObject({ number: 2, status: 'not-measurable', met: null, value: 0.95 });
    expect(c?.requirements.find((q) => q.id === 'directory:dom')).toMatchObject({ value: 0.9333, met: false });
    expect(c?.requirements.find((q) => q.id === 'retries')).toMatchObject({ value: 0, met: false });
    expect(c?.note).toMatch(/^not measurable: scope lacks 7 of the 8 v1\.0 directories; 0 retries \(needs 2\); /);
    expect(c?.note).toMatch(/on this run overall 95\.0%, dom 93\.3% are below the threshold$/);
    // platform surface has checks but an unknown denominator; six areas still have none
    expect(r.bar.conditions.find((x) => x.id === 'coverage')).toMatchObject({ status: 'unmet', value: '1 of 8 areas' });
  });

  it('refuses a WPT report of another profile and says why one is missing', () => {
    expect(() => engineParityReport(doc('lite', LITE), doc('full', FULL), { wpt: { ...WPT, profile: 'q' } })).toThrow(
      /WPT report is for profile q/,
    );
    const s = engineParityReport(doc('lite', LITE), doc('full', FULL), {
      wptUnavailable: 'the WPT report ran profile q only',
    });
    expect(s.bar.conditions.find((x) => x.id === 'wpt')?.note).toBe('not measured: the WPT report ran profile q only');
  });

  it('renders the WPT input and the bar in the markdown', () => {
    const md = parityMarkdown([{ label: 'edge', description: 'Full mode on Edge.', reports: [r] }], 'today');
    expect(md).toContain('## Web-platform-tests input');
    expect(md).toContain('Used for: `edge/p`');
    expect(md).toContain('| `dom/` | platform-surface | 99% (');
    expect(md).toContain('| 300 | 93.3% | no |');
    expect(md).toContain('| p | 95.0% (380/400) | 60.0% (3/5, coverage 83.3%)');
    expect(md).toMatch(/\| 2 \| ≥ 99% WPT agreement .* \| not measurable \(1\) \| 95\.0% \|/);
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
