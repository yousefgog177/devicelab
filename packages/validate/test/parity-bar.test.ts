/**
 * The ADR 6 §3 parity bar on fixture inputs: the definitions behind each condition (minimum suite sizes, realms,
 * per-directory floors, retries and flake caps, coverage, the 3-run rule) and the four statuses.
 */
import { describe, expect, it } from 'vitest';
import {
  PARITY_BAR_NEEDS,
  PARITY_PROBE_REALMS,
  PARITY_WPT_REQUIRED_SCOPE,
  type ParityBarInputs,
  type ParityBarWptInput,
  parityBar,
  parityBarCounts,
  wptDirectoryRule,
} from '../src/index.js';

const cond = (inputs: ParityBarInputs, id: string) => {
  const c = parityBar(inputs).conditions.find((x) => x.id === id);
  if (!c) throw new Error(`no condition ${id}`);
  return c;
};
const req = (c: ReturnType<typeof cond>, id: string) => c.requirements.find((r) => r.id === id);

/** A WPT input of one run with no retries: the shape the current WPT report gives. */
const oneRun = (dirs: { directory: string; compared: number; agree: number }[]): ParityBarWptInput => ({
  include: dirs.map((d) => d.directory),
  rows: {
    compared: dirs.reduce((s, d) => s + d.compared, 0),
    agree: dirs.reduce((s, d) => s + d.agree, 0),
  },
  directories: dirs,
  retries: 0,
  fullModeStabilityRuns: 1,
  flakeExcluded: null,
});

/** A WPT input that satisfies the definition: the v1.0 scope, 2 retries, a stability baseline. */
const complete = (agree: (dir: string) => number, flakeExcluded = 10): ParityBarWptInput => {
  const dirs = PARITY_WPT_REQUIRED_SCOPE.map((directory) => ({ directory, compared: 1000, agree: agree(directory) }));
  return { ...oneRun(dirs), retries: 2, fullModeStabilityRuns: 10, flakeExcluded };
};

const ALL_AREAS_COVERED = {
  'platform-surface': 1,
  'profile-values': 1,
  'css-layout': 0.95,
  rendering: 0.92,
  'events-timing': 1,
  'networking-storage': 1,
  'media-devices': 0.9,
  'developer-experience': 1,
} as const;

/** Inputs that meet conditions 1–9. */
const PASSING: ParityBarInputs = {
  probe: { keys: 320, realms: [...PARITY_PROBE_REALMS], checks: 1280, passed: 1280, notRun: 0 },
  wpt: complete(() => 995),
  geometryWithin1pxRate: 0.997,
  screenshotPassRate: 0.99,
  eventLogsIdentical: true,
  netlabIdentical: true,
  openHighSeverityParityBugs: 0,
  coverage: ALL_AREAS_COVERED,
  contractTests: { total: 40, passedBoth: 40 },
};

describe('parityBar (ADR 6 §3)', () => {
  it('lists the ten conditions as not measured, each with the input it needs', () => {
    const bar = parityBar({});
    expect(bar.conditions.map((c) => [c.number, c.id])).toEqual([
      [1, 'probe'],
      [2, 'wpt'],
      [3, 'geometry'],
      [4, 'screenshots'],
      [5, 'events'],
      [6, 'netlab'],
      [7, 'high-severity-bugs'],
      [8, 'coverage'],
      [9, 'contract-tests'],
      [10, 'stability'],
    ]);
    expect(bar).toMatchObject({ met: 0, total: 10, meetsBar: false });
    for (const c of bar.conditions) {
      expect(c).toMatchObject({ status: 'not-measured', met: null, value: null, requirements: [] });
      expect(c.note).toBe(PARITY_BAR_NEEDS[c.id]);
    }
    expect(parityBarCounts(bar)).toEqual({ met: 0, unmet: 0, 'not-measurable': 0, 'not-measured': 10 });
    expect(parityBar({}, { wpt: 'not measured: no WPT here' }).conditions[1]?.note).toBe('not measured: no WPT here');
  });

  describe('condition 1: probe values', () => {
    it('is not measurable on a window-only probe below 300 keys, even at 100%', () => {
      const c = cond({ probe: { keys: 110, realms: ['window'], checks: 104, passed: 104, notRun: 6 } }, 'probe');
      expect(c).toMatchObject({ status: 'not-measurable', met: null, value: 1 });
      expect(req(c, 'keys')).toMatchObject({ value: 110, met: false });
      expect(req(c, 'realms')).toMatchObject({ value: '1 of 4 (window)', met: false });
      expect(req(c, 'not-run')).toMatchObject({ value: 6, met: false });
      expect(c.note).toBe(
        'not measurable: 110 keys, fewer than 300; realms not probed: same-origin-iframe, cross-origin-iframe, worker; 6 defined pairs not compared',
      );
    });

    it('is unmet when a compared pair differs, whatever the suite size', () => {
      const c = cond({ probe: { keys: 103, realms: ['window'], checks: 103, passed: 99, notRun: 0 } }, 'probe');
      expect(c).toMatchObject({ status: 'unmet', met: false, value: 0.9612 });
      expect(c.note).toMatch(/^4 of 103 compared pairs differ; .*cannot be reached by measuring more$/);
    });

    it('is met on a complete probe with every pair equal', () => {
      expect(cond({ probe: PASSING.probe }, 'probe')).toMatchObject({ status: 'met', met: true, value: 1 });
    });

    it('accepts a rate over a complete probe', () => {
      expect(cond({ probeMatchRate: 0.999 }, 'probe')).toMatchObject({ status: 'unmet', value: 0.999 });
      expect(cond({ probeMatchRate: 1 }, 'probe').status).toBe('met');
    });
  });

  describe('condition 2: WPT agreement', () => {
    it('is not measurable on one run without retries or a stability baseline, and shows the floors', () => {
      const c = cond(
        {
          wpt: oneRun([
            { directory: 'dom', compared: 1000, agree: 995 },
            { directory: 'webidl', compared: 100, agree: 96 },
            { directory: 'encoding', compared: 100, agree: 100 },
          ]),
        },
        'wpt',
      );
      expect(c).toMatchObject({ status: 'not-measurable', met: null, value: round(1191 / 1200) });
      expect(req(c, 'overall')).toMatchObject({ value: round(1191 / 1200), met: true });
      expect(req(c, 'directory:dom')).toMatchObject({ requirement: 'dom/ ≥ 99.0%', value: 0.995, met: true });
      // webidl/ has no plans/05 number: 97%
      expect(req(c, 'directory:webidl')).toMatchObject({ requirement: 'webidl/ ≥ 97.0%', value: 0.96, met: false });
      expect(req(c, 'scope')?.met).toBe(false);
      expect(req(c, 'scope')?.value).toBe(
        'missing css/cssom/, css/cssom-view/, css/css-flexbox/, css/css-grid/, css/CSS2/, css/mediaqueries/, html/canvas/',
      );
      expect(req(c, 'retries')).toMatchObject({ value: 0, met: false });
      expect(req(c, 'flakes')).toMatchObject({ value: 'unknown: 1 full-mode run, no stability baseline', met: null });
      expect(c.note).toBe(
        'not measurable: scope lacks 7 of the 8 v1.0 directories; 0 retries (needs 2); flake exclusions cannot be bounded without a full-mode stability baseline; on this run webidl 96.0% is below the threshold',
      );
    });

    it('is not measurable when tests are left out of the scope', () => {
      const c = cond({ wpt: { ...complete(() => 995), exclude: ['/html/syntax/parsing/html5lib_'] } }, 'wpt');
      expect(c.status).toBe('not-measurable');
      expect(req(c, 'scope')).toMatchObject({
        value: 'all included; left out: ids containing /html/syntax/parsing/html5lib_',
        met: false,
      });
      expect(c.note).toBe(
        'not measurable: tests left out of the scope (ids containing /html/syntax/parsing/html5lib_)',
      );
    });

    it('is met at 99.5% in every directory of a complete scope', () => {
      const c = cond({ wpt: complete(() => 995) }, 'wpt');
      expect(c).toMatchObject({ status: 'met', met: true, value: 0.995 });
      expect(c.requirements.every((r) => r.met === true)).toBe(true);
    });

    it('is unmet when one directory is below its floor, even with the overall rate at 99%', () => {
      // css/mediaqueries/ has a 97% floor, html/canvas/ 99%
      const c = cond({ wpt: complete((d) => (d === 'html/canvas' ? 985 : 991)) }, 'wpt');
      expect(req(c, 'overall')?.met).toBe(true);
      expect(req(c, 'directory:html/canvas')).toMatchObject({ value: 0.985, met: false });
      expect(c).toMatchObject({ status: 'unmet', met: false });
      expect(c.note).toBe('below the threshold: html/canvas/ ≥ 99.0%');
    });

    it('is not measurable when flake exclusions exceed 2% of the scope', () => {
      const c = cond({ wpt: complete(() => 1000, 200) }, 'wpt');
      expect(req(c, 'flakes')).toMatchObject({ value: 0.0244, met: false });
      expect(c.status).toBe('not-measurable');
      expect(c.note).toBe('not measurable: flake exclusions 2.4% of the scope');
    });

    it('maps directories to their area and floor by the longest prefix', () => {
      expect(wptDirectoryRule('dom/nodes')).toMatchObject({ prefix: 'dom', area: 'platform-surface', floor: 0.99 });
      expect(wptDirectoryRule('/css/cssom-view/scroll/')).toMatchObject({
        prefix: 'css/cssom-view',
        area: 'css-layout',
      });
      expect(wptDirectoryRule('css/cssom')).toMatchObject({ prefix: 'css/cssom' });
      expect(wptDirectoryRule('html/canvas/element')).toMatchObject({ area: 'rendering', floor: 0.99 });
      expect(wptDirectoryRule('html/semantics')).toBeNull();
      expect(wptDirectoryRule('domx')).toBeNull();
    });
  });

  describe('condition 8: coverage', () => {
    it('is unmet when an area has no checks (coverage 0) or coverage below 0.9', () => {
      const c = cond({ coverage: { ...ALL_AREAS_COVERED, rendering: 0, 'profile-values': 0.84 } }, 'coverage');
      expect(c).toMatchObject({ status: 'unmet', value: '6 of 8 areas' });
      expect(c.note).toBe('coverage below 0.9 (0 for an area with no checks): profile-values, rendering');
    });

    it('is not measurable while an area has checks but an unknown denominator', () => {
      const c = cond({ coverage: { ...ALL_AREAS_COVERED, 'platform-surface': null } }, 'coverage');
      expect(c).toMatchObject({ status: 'not-measurable', value: '7 of 8 areas' });
      expect(c.note).toBe('not measurable: the defined checks are unknown for platform-surface');
    });

    it('is met when every area is at 0.9 or above', () => {
      expect(cond({ coverage: ALL_AREAS_COVERED }, 'coverage')).toMatchObject({ status: 'met', value: '8 of 8 areas' });
    });
  });

  describe('condition 9: contract tests', () => {
    it('needs every contract test to pass on both engines', () => {
      expect(cond({ contractTests: { total: 40, passedBoth: 40 } }, 'contract-tests').status).toBe('met');
      expect(cond({ contractTests: { total: 40, passedBoth: 39 } }, 'contract-tests')).toMatchObject({
        status: 'unmet',
        value: 0.975,
      });
    });
  });

  describe('condition 10: 3 nightly runs', () => {
    it('says "1 of 3 runs" for a single run and never counts it as met', () => {
      const bar = parityBar({ ...PASSING, stability: { runs: 1 } });
      const c = bar.conditions.find((x) => x.id === 'stability');
      expect(c).toMatchObject({ status: 'not-measurable', met: null, value: '1 of 3 runs' });
      expect(c?.note).toBe('not measurable: 1 of 3 runs; conditions 1–9 are met in this run');
      expect(bar).toMatchObject({ met: 9, meetsBar: false });
      const failing = cond({ stability: { runs: 1 } }, 'stability');
      expect(failing.note).toBe('not measurable: 1 of 3 runs; conditions 1–9 are not all met in this run');
      expect(req(failing, 'held')?.value).toBe('0 of 1 (this run: not met)');
    });

    it('is met when conditions 1–9 hold in this run and the two before it', () => {
      const bar = parityBar({ ...PASSING, stability: { runs: 5, previousHeld: 2 } });
      expect(bar.conditions.find((x) => x.id === 'stability')).toMatchObject({ status: 'met', value: '3 of 3 runs' });
      expect(bar).toMatchObject({ met: 10, total: 10, meetsBar: true });
    });

    it('is unmet when an earlier run of the last 3 failed', () => {
      expect(cond({ ...PASSING, stability: { runs: 5, previousHeld: 1 } }, 'stability').status).toBe('unmet');
      const { probe: _probe, ...rest } = PASSING;
      const failingProbe = { ...rest, probeMatchRate: 0.5, stability: { runs: 3, previousHeld: 2 } };
      expect(cond(failingProbe, 'stability').status).toBe('unmet');
    });
  });
});

function round(x: number) {
  return +x.toFixed(4);
}
