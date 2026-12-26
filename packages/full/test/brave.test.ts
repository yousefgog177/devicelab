/**
 * Brave in full mode: Shields entries, the fields Brave changes for pages (farbling, ADR 0010 `browser-modified`),
 * the version check against Brave's Chromium build, and the read-back on the https probe origin.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BRAVE_SHIELDS_DEFAULT, BRAVE_STANDARD_MODIFICATIONS } from '../src/plan/brave.js';
import { planLaunch } from '../src/plan/index.js';
import { startSession } from '../src/session/lifecycle.js';
import type { FullProfile, LaunchPlan, PlanEntry } from '../src/types.js';
import { FakeLauncher } from './fake-browser.js';
import { readResearch, win11EdgeProfile, windowsHostOther } from './fixtures.js';

const braveDiff = readResearch<{ records: { id: string }[] }>('browsers/brave-diff.json');
const diffIds = new Set(braveDiff.records.map((r) => r.id));

function braveProfile(settings: Record<string, unknown> = {}, extra: Partial<FullProfile> = {}): FullProfile {
  const base = win11EdgeProfile();
  const { trackingPrevention: _t, ...rest } = base.browser.settings ?? {};
  return {
    ...base,
    id: 'win11-brave-test',
    browser: {
      name: 'brave',
      version: '1.101.67',
      settings: { ...rest, languages: ['en-US'], shields: { level: 'up', fingerprinting: 'standard' }, ...settings },
    },
    ...extra,
  };
}

const entry = (plan: LaunchPlan, field: string): PlanEntry => {
  const e = plan.entries.find((x) => x.field === field);
  if (!e) throw new Error(`no entry for ${field}`);
  return e;
};

describe('planLaunch: Brave', () => {
  const plan = planLaunch(braveProfile({ languages: ['en-GB', 'en'] }, { fonts: { ref: 'fonts/windows-11-26200' } }), {
    host: windowsHostOther,
  });

  it('cites only brave-diff.json records that exist', () => {
    const refs = plan.entries.flatMap((e) => e.sources ?? []).filter((s) => s.includes('brave-diff.json#'));
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(diffIds.has(r.split('#')[1] as string), r).toBe(true);
    for (const m of BRAVE_STANDARD_MODIFICATIONS)
      for (const s of m.sources.filter((x) => x.includes('#')))
        expect(diffIds.has(s.split('#')[1] as string), s).toBe(true);
  });

  it("the default Shields are Brave's own default, planned exact through the browser", () => {
    expect(entry(plan, 'browser.settings.shields')).toMatchObject({
      requested: BRAVE_SHIELDS_DEFAULT,
      mechanism: 'browser-default',
      expected: 'exact',
    });
  });

  it('other Shields levels have no mechanism (no preference keys in research) and say why', () => {
    const strict = planLaunch(braveProfile({ shields: { fingerprinting: 'strict' } }), { host: windowsHostOther });
    expect(entry(strict, 'browser.settings.shields')).toMatchObject({
      expected: 'unsupported',
      mechanism: 'none',
      reason: { code: 'no-mechanism' },
    });
    expect(entry(strict, 'browser.settings.shields').reason?.detail).toMatch(/kBraveShowStrictFingerprintingMode/);
    const odd = planLaunch(braveProfile({ shields: { level: 'aggressive' } }), { host: windowsHostOther });
    expect(entry(odd, 'browser.settings.shields').reason?.detail).toMatch(/no Shields level "aggressive"/);
    const edge = planLaunch(
      win11EdgeProfile({ browser: { name: 'edge', version: 'stable', settings: { shields: {} } } }),
      {
        host: windowsHostOther,
      },
    );
    expect(entry(edge, 'browser.settings.shields').reason?.detail).toMatch(/only in Brave/);
  });

  it('fields Brave farbles are approximate with reason browser-modified, never planned exact', () => {
    expect(entry(plan, 'cpu.hardwareConcurrency')).toMatchObject({
      mechanism: 'cdp',
      expected: 'approximate',
      reason: { code: 'browser-modified' },
    });
    expect(entry(plan, 'cpu.hardwareConcurrency').reason?.detail).toMatch(
      /\[4, 16\].*per-site token reset every browser session/,
    );
    expect(entry(plan, 'browser.settings.languages')).toMatchObject({
      expected: 'approximate',
      reason: { code: 'browser-modified' },
    });
    expect(entry(plan, 'browser.settings.languages').reason?.detail).toMatch(/first language \(\["en-GB"\]/);
    // Delegated to the grid: at most approximate even when the grid applies the OS fonts (Brave hides most of them).
    expect(entry(plan, 'fonts.ref')).toMatchObject({
      delegatedTo: '@devicelab/grid',
      reason: { code: 'browser-modified' },
    });
    expect(plan.warnings.some((w) => w.includes('canvas readback'))).toBe(true);
  });

  it('values Brave passes through unchanged stay as planned', () => {
    const p = planLaunch(braveProfile({}, { cpu: { hardwareConcurrency: 4 } }), { host: windowsHostOther });
    expect(entry(p, 'cpu.hardwareConcurrency').expected).toBe('exact');
    expect(entry(p, 'browser.settings.languages').expected).toBe('exact');
  });

  it('Edge plans are unchanged: no browser-modified entry', () => {
    const edge = planLaunch(win11EdgeProfile(), { host: windowsHostOther });
    expect(edge.entries.filter((e) => e.reason?.code === 'browser-modified')).toEqual([]);
  });

  it('another Brave build on the same Chromium major sends the same UA values: no version mismatch for the UA', () => {
    const windowsHost = { ...windowsHostOther, osVersion: '10.0.26100' };
    const same = planLaunch(braveProfile(), {
      host: windowsHost,
      hostBrowser: { name: 'brave', version: '1.101.68', chromiumMajor: 159 },
    });
    expect(same.browser.runningVersion).toBe('1.101.68');
    expect(entry(same, 'browser.userAgent').reason?.code).not.toBe('version-mismatch');
    expect(entry(same, 'browser.userAgent').note).toMatch(/brand "Brave"/);
    const other = planLaunch(braveProfile(), {
      host: windowsHost,
      hostBrowser: { name: 'brave', version: '1.102.1', chromiumMajor: 160 },
    });
    expect(entry(other, 'browser.userAgent').mechanism).toBe('cdp');
  });
});

describe('session: Brave (fake browser)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-brave-test-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const start = async (launcher: FakeLauncher, plan: LaunchPlan) =>
    startSession(plan, { executablePath: 'C:\\fake\\brave.exe', launcher, sessionsDir: dir, timeoutMs: 2000 });

  it('reads back on about:blank and on the https probe origin; farbled values are browser-modified with evidence', async () => {
    const launcher = new FakeLauncher({
      product: 'Chrome/159.0.8154.113',
      // What Brave does on http(s) pages: a farbled core count, the screen reduced to the window, canvas farbled.
      siteProbeOverride: { hardwareConcurrency: 11, screen: { width: 1280, height: 800 }, canvasModified: 158 },
    });
    const plan = planLaunch(braveProfile(), {
      host: windowsHostOther,
      hostBrowser: { name: 'brave', version: '1.101.68', chromiumMajor: 159 },
    });
    const session = await start(launcher, plan);
    const report = await session.close();
    expect(AppliedReport.safeParse(report).success).toBe(true);
    const navigations = launcher.launched[0]?.received
      .filter((m) => m.method === 'Page.navigate')
      .map((m) => m.params.url);
    expect(navigations).toContain('https://probe.devicelab.invalid/');

    const hc = report.entries['cpu.hardwareConcurrency'];
    expect(hc).toMatchObject({ status: 'approximate', reason: { code: 'browser-modified' }, observed: 11 });
    expect(hc?.realms).toEqual(['window', 'window@site']);
    expect(hc?.deviation).toMatch(/reads back unchanged on about:blank/);
    // Not planned as farbled, but observed: the screen matches on about:blank and differs for sites.
    const screen = report.entries['display.screen'];
    expect(screen).toMatchObject({ status: 'approximate', reason: { code: 'browser-modified' } });
    expect(screen?.observed).toEqual({ width: 1280, height: 800 });
    expect(screen?.reason?.detail).toMatch(/observed by read-back/);
    // Matching on both origins: exact, with both evidence records.
    expect(report.entries.locale).toMatchObject({ status: 'exact', realms: ['window', 'window@site'] });
    expect(report.entries.locale?.evidence).toHaveLength(2);
    // Shields: canvas readback is farbled on the https origin, so the protection is on.
    expect(report.entries['browser.settings.shields']).toMatchObject({
      status: 'exact',
      observed: { canvasReadbackFarbled: true, modifiedPixels: 158 },
    });
    // Brave's version: the executable is 1.101.68, the plan pins 1.101.67; the Chromium major matches.
    expect(report.entries['browser.version']).toMatchObject({
      status: 'approximate',
      reason: { code: 'version-mismatch' },
      observed: 'Chrome/159.0.8154.113',
    });
    // Every exact entry cites matching evidence; every mismatching one says how it deviates (ADR 0010).
    const byId = new Map(report.evidence.map((r) => [r.id, r]));
    for (const [field, e] of Object.entries(report.entries)) {
      const records = (e.evidence ?? []).map((id) => byId.get(id));
      if (e.status === 'exact')
        expect(
          records.every((r) => r?.match),
          field,
        ).toBe(true);
      if (records.some((r) => r?.match === false)) expect(e.deviation, field).toBeTypeOf('string');
    }
  });

  it('a farbled field that happens to match is still not exact; Shields off would show as a mismatch', async () => {
    const launcher = new FakeLauncher({ product: 'Chrome/159.0.8154.113', siteProbeOverride: { canvasModified: 0 } });
    const plan = planLaunch(braveProfile(), { host: windowsHostOther });
    const report = await (await start(launcher, plan)).close();
    expect(report.entries['cpu.hardwareConcurrency']).toMatchObject({
      status: 'approximate',
      reason: { code: 'browser-modified' },
      observed: 16,
    });
    expect(report.entries['browser.settings.shields']).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
    });
    expect(report.entries['browser.version']).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
  });

  it('a Brave build on another Chromium major is a version mismatch', async () => {
    const launcher = new FakeLauncher({ product: 'Chrome/160.0.1.2' });
    const report = await (await start(launcher, planLaunch(braveProfile(), { host: windowsHostOther }))).close();
    expect(report.entries['browser.version']).toMatchObject({
      status: 'approximate',
      reason: { code: 'version-mismatch' },
    });
  });

  it('Edge sessions do not read back on the probe origin unless devices need it', async () => {
    const launcher = new FakeLauncher();
    const report = await (await start(launcher, planLaunch(win11EdgeProfile(), { host: windowsHostOther }))).close();
    expect(report.evidence.every((r) => r.realms[0] !== 'window@site')).toBe(true);
  });
});
