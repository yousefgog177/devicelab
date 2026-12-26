import { describe, expect, it } from 'vitest';
import {
  capabilityMatrix,
  isBaseProfile,
  type MatrixReportEntry,
  type MatrixReportInput,
  matrixAreaOf,
  matrixIndex,
  matrixMarkdown,
  profileMatrixDocument,
} from '../src/index.js';

const e = (status: string, extra: Partial<MatrixReportEntry> = {}): MatrixReportEntry => ({
  status,
  expected: status,
  mechanism: 'native-hook',
  basis: 'authored',
  ...extra,
});
/** A planned entry the plan expects to be exact: approximate / no-evidence in the report itself (ADR 0010). */
const plannedExact = (extra: Partial<MatrixReportEntry> = {}) =>
  e('approximate', { expected: 'exact', reason: { code: 'no-evidence' }, ...extra });

const report = (
  profile: string,
  kind: 'full' | 'lite',
  phase: 'planned' | 'session',
  entries: Record<string, MatrixReportEntry>,
  browser = 'edge',
): MatrixReportInput => ({
  phase,
  profile: { id: profile, hash: `h-${profile}` },
  engine: { kind, browser: { name: browser, version: '159.0.1', ...(kind === 'full' ? { build: 'stock' } : {}) } },
  entries,
});

const params = (n: number, status: string) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`gpu.webgl.params.P${i}`, e(status)]));

const REPORTS: MatrixReportInput[] = [
  report('p-edge', 'full', 'planned', {
    locale: plannedExact(),
    timezone: plannedExact(),
    'display.colorDepth': e('unsupported', { reason: { code: 'no-mechanism' }, mechanism: 'none' }),
    'gpu.render.pixels': e('approximate', { reason: { code: 'host-limited' }, mechanism: 'host' }),
    'browser.name': plannedExact({ mechanism: 'real-component' }),
    ...params(3, 'reported'),
  }),
  report('p-edge', 'lite', 'session', {
    locale: e('exact'),
    timezone: e('exact'),
    'display.colorDepth': e('exact'),
    'area.css': e('unsupported', { reason: { code: 'no-mechanism' }, mechanism: 'none', basis: 'none' }),
    ...params(3, 'reported'),
  }),
  // A session on devicelab's Chromium build names `chromium`; the profile's browser stays `edge`.
  report(
    'p-edge',
    'full',
    'session',
    {
      locale: e('exact'),
      timezone: e('approximate', { reason: { code: 'readback-mismatch' } }),
      ...params(3, 'unsupported'),
    },
    'chromium',
  ),
  report(
    'p-firefox',
    'full',
    'planned',
    {
      locale: plannedExact(),
      timezone: plannedExact(),
      'network.dns.map': e('unsupported', { reason: { code: 'not-applied' } }),
    },
    'firefox',
  ),
  report('p-firefox', 'lite', 'session', { locale: e('exact'), 'browser.userAgent': e('unsupported') }, 'firefox'),
];

describe('capability matrix: areas and base profiles', () => {
  it('puts each field in the area with the longest matching prefix', () => {
    expect(matrixAreaOf('browser.name')).toBe('identity');
    expect(matrixAreaOf('browser.settings.zoom')).toBe('browser-settings');
    expect(matrixAreaOf('os.build')).toBe('identity');
    expect(matrixAreaOf('locale')).toBe('locale-time');
    expect(matrixAreaOf('localeX')).toBe('other');
    expect(matrixAreaOf('css.media')).toBe('theme');
    expect(matrixAreaOf('css.other')).toBe('surface-engine');
    expect(matrixAreaOf('gpu.webgl.params.MAX_TEXTURE_SIZE')).toBe('webgl');
    expect(matrixAreaOf('gpu.webgl2.version')).toBe('webgl2');
    expect(matrixAreaOf('gpu.webgpu')).toBe('webgpu');
    expect(matrixAreaOf('gpu.decisions.featureStatus.skia_graphite')).toBe('gpu-identity');
    expect(matrixAreaOf('gpu.video.capabilities')).toBe('gpu-render-video');
    expect(matrixAreaOf('automation.protocol')).toBe('automation');
    expect(matrixAreaOf('session')).toBe('automation');
  });

  it('recognises base profiles by id or tag', () => {
    expect(isBaseProfile('win11-26200-chromium-base')).toBe(true);
    expect(isBaseProfile('ubuntu-x', ['linux', 'base'])).toBe(true);
    expect(isBaseProfile('win11-26200-edge-rtx5080-1440p', ['windows'])).toBe(false);
    expect(isBaseProfile('example-edge', { $append: ['base'] })).toBe(false);
  });
});

describe('capabilityMatrix', () => {
  const m = capabilityMatrix(REPORTS, { generated: '2026-12-26' });

  it('makes one engine per kind and phase, in a fixed order, and says which are verified', () => {
    expect(m.kind).toBe('devicelab-capability-matrix');
    expect(m.engines.map((x) => [x.id, x.shows, x.verified, x.profiles])).toEqual([
      ['full-planned', 'expected', false, 2],
      ['full-session', 'status', true, 1],
      ['lite-session', 'status', true, 2],
    ]);
    expect(m.engines[0]?.browsers).toEqual(['edge 159.0.1 (stock)', 'firefox 159.0.1 (stock)']);
    expect(m.engines[1]?.browsers).toEqual(['chromium 159.0.1 (stock)']);
    expect(m.notes.join(' ')).toContain('full (planned): planned, not verified.');
  });

  it('takes the profile browser from the planned or lite report, not from a session on another build', () => {
    expect(m.profiles).toEqual([
      { id: 'p-edge', hash: 'h-p-edge', browser: 'edge', engines: ['full-planned', 'full-session', 'lite-session'] },
      { id: 'p-firefox', hash: 'h-p-firefox', browser: 'firefox', engines: ['full-planned', 'lite-session'] },
    ]);
  });

  it('shows the expected status for planned reports and keeps the report status next to it', () => {
    expect(m.fields.locale?.cells['full-planned']?.['p-edge']).toEqual({
      status: 'exact',
      reportStatus: 'approximate',
      reason: 'no-evidence',
      mechanism: 'native-hook',
      basis: 'authored',
    });
    expect(m.fields.locale?.cells['lite-session']?.['p-edge']).toEqual({
      status: 'exact',
      mechanism: 'native-hook',
      basis: 'authored',
    });
    expect(m.fields.timezone?.cells['full-session']?.['p-edge']).toMatchObject({
      status: 'approximate',
      reason: 'readback-mismatch',
    });
    // a profile without the field in an engine's report has no cell
    expect(m.fields['display.colorDepth']?.cells['full-planned']?.['p-firefox']).toBeUndefined();
    expect(m.fields['area.css']?.cells['full-planned']).toBeUndefined();
  });

  it('counts statuses and reason codes per area and engine; no-evidence behind a planned exact is not a reason', () => {
    const locale = m.areas.find((a) => a.id === 'locale-time');
    expect(locale?.fields).toEqual(['locale', 'timezone']);
    expect(locale?.summary['full-planned']).toMatchObject({
      cells: 4,
      counts: { exact: 4, approximate: 0 },
      reasons: [],
      fieldsReported: 2,
      fieldsNotReported: [],
    });
    expect(locale?.summary['full-session']?.reasons).toEqual([{ code: 'readback-mismatch', count: 1 }]);
    const webgl = m.areas.find((a) => a.id === 'webgl');
    expect(webgl?.summary['full-session']).toMatchObject({ cells: 3, counts: { unsupported: 3 } });
    // a cell with no reason code is counted as such
    expect(m.areas.find((a) => a.id === 'identity')?.summary['lite-session']).toMatchObject({
      reasons: [{ code: 'no reason code', count: 1 }],
      fieldsReported: 1,
      fieldsNotReported: ['browser.name'],
    });
    expect(m.areas.map((a) => a.id)).toEqual([
      'identity',
      'display',
      'locale-time',
      'network',
      'webgl',
      'gpu-render-video',
      'surface-engine',
    ]);
  });

  it('sums per engine and per profile, with the reports’ own statuses for planned engines', () => {
    const planned = m.summary['full-planned'];
    expect(planned?.cells).toBe(11);
    expect(planned?.counts).toMatchObject({ exact: 5, reported: 3, approximate: 1, unsupported: 2 });
    expect(planned?.reportCounts).toMatchObject({ exact: 0, reported: 3, approximate: 6, unsupported: 2 });
    expect(planned?.reasons).toEqual([
      { code: 'host-limited', count: 1 },
      { code: 'no-mechanism', count: 1 },
      { code: 'not-applied', count: 1 },
    ]);
    expect(planned?.byProfile['p-firefox']).toMatchObject({ cells: 3, counts: { exact: 2, unsupported: 1 } });
    expect(m.summary['lite-session']?.reportCounts).toEqual(m.summary['lite-session']?.counts);
    expect(capabilityMatrix(REPORTS, { topReasons: 1 }).summary['full-planned']?.reasons).toHaveLength(1);
  });

  it('notes a report made for another version of the profile', () => {
    const other = { ...(REPORTS[1] as MatrixReportInput), profile: { id: 'p-edge', hash: 'h-old' } };
    const x = capabilityMatrix([REPORTS[0] as MatrixReportInput, other]);
    expect(x.notes.at(-1)).toMatch(/p-edge: the lite-session report is for profile hash h-old/);
    expect(matrixMarkdown(x)).toContain('Profile versions:');
    expect(m.notes.some((n) => n.includes('profile hash'))).toBe(false);
  });

  it('rejects two reports for one profile and engine, and unknown statuses', () => {
    expect(() => capabilityMatrix([REPORTS[0] as MatrixReportInput, REPORTS[0] as MatrixReportInput])).toThrow(
      /two full-planned reports for the profile p-edge/,
    );
    expect(() => capabilityMatrix([report('p', 'lite', 'session', { locale: e('approximated') })])).toThrow(
      /unknown status "approximated"/,
    );
  });

  it('splits into an index without cells and one document per profile', () => {
    const idx = matrixIndex(m);
    expect(idx.fields.locale).toEqual({
      area: 'locale-time',
      engines: ['full-planned', 'full-session', 'lite-session'],
    });
    expect(JSON.stringify(idx)).not.toContain('reportStatus');
    const doc = profileMatrixDocument(m, 'p-firefox');
    expect(doc.profile).toEqual({ id: 'p-firefox', hash: 'h-p-firefox', browser: 'firefox' });
    expect(Object.keys(doc.engines)).toEqual(['full-planned', 'lite-session']);
    expect(doc.engines['full-planned']?.verified).toBe(false);
    expect(doc.engines['full-planned']?.cells['network.dns.map']).toMatchObject({
      area: 'network',
      status: 'unsupported',
      reason: 'not-applied',
    });
    expect(() => profileMatrixDocument(m, 'nope')).toThrow(/no profile nope/);
  });
});

describe('matrixMarkdown', () => {
  const m = capabilityMatrix(REPORTS, { generated: '2026-12-26', engineNotes: { 'full-session': 'Sessions: two.' } });

  it('says that planned columns are not verified, and summarises every engine', () => {
    const md = matrixMarkdown(m);
    expect(md).toContain('# Capability matrix');
    expect(md).toContain('**full (planned): planned, not verified.**');
    expect(md).toContain('the planned reports themselves give reported 3, approximate 6, unsupported 2');
    expect(md).toContain('### full (planned)');
    expect(md).toContain('### full (session)');
    expect(md).toContain('### lite');
    expect(md).toContain('Sessions: two.');
    expect(md).not.toContain('not included. No real-browser reports');
    expect(md).not.toContain('\r');
  });

  it('gives one column per profile x engine when there are few, else groups profiles by browser', () => {
    const wide = matrixMarkdown(m);
    expect(wide).toContain(
      '| Field | p-edge<br>full (planned) | p-firefox<br>full (planned) | p-edge<br>full (session) |',
    );
    expect(wide).not.toContain('## Profiles by browser');
    const grouped = matrixMarkdown(m, { maxColumns: 2 });
    expect(grouped).toContain(
      '| Field | edge (1)<br>full (planned) | firefox (1)<br>full (planned) | edge (1)<br>full (session) |',
    );
    expect(grouped).toContain('## Profiles by browser');
    expect(grouped).toContain('- **firefox** (1): p-firefox');
  });

  it('collapses field families into one row, and marks fields a profile does not report', () => {
    const md = matrixMarkdown(m);
    expect(md).toContain(
      '| `gpu.webgl.params.*` (3 fields) | reported | - | unsupported | reported | - | full (session): no reason code |',
    );
    const lite = capabilityMatrix([
      report('a', 'lite', 'session', { locale: e('exact'), 'cpu.hardwareConcurrency': e('exact') }),
      report('b', 'lite', 'session', { locale: e('reported'), 'cpu.hardwareConcurrency': e('exact') }),
      report('c', 'lite', 'session', { locale: e('exact') }),
    ]);
    const g = matrixMarkdown(lite, { maxColumns: 1 });
    expect(g).toContain('| `locale` | exact 2, reported 1 | - |');
    expect(g).toContain('| `cpu.hardwareConcurrency` | exact 2, not reported 1 | - |');
    expect(g).toContain('**full (session)**: not included. No real-browser reports were given');
    expect(g).not.toContain('planned, not verified');
  });
});
