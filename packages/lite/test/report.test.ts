import { AppliedReport, fidelityOf, reportEntryIssues } from '@devicelab/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildReport,
  createLiteSession,
  type LiteAppliedReport,
  type LiteSession,
  plannedEntries,
} from '../src/index.js';
import { targetProfile } from './fixtures.js';

let session: LiteSession;
let report: LiteAppliedReport;
beforeAll(async () => {
  session = await createLiteSession(await targetProfile());
  report = session.report();
});
afterAll(async () => {
  await session.close();
});

describe('applied report (ADR 0010)', () => {
  it('validates against the shared AppliedReport schema', () => {
    const parsed = AppliedReport.safeParse(report);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 5))).toBe(true);
    for (const [field, e] of Object.entries(report.entries)) expect(reportEntryIssues(e), field).toEqual([]);
    expect(report.engine).toMatchObject({
      kind: 'lite',
      phase: 'L1',
      dom: { name: 'jsdom', version: '31.3.0' },
      gpu: { tier: 'values-only' },
    });
    expect(
      report.summary.exact + report.summary.reported + report.summary.approximate + report.summary.unsupported,
    ).toBe(Object.keys(report.entries).length);
  });

  it('never reports exact without matching probe evidence from this session', () => {
    const byId = new Map(report.evidence.map((r) => [r.id, r]));
    for (const [field, e] of Object.entries(report.entries)) {
      expect(e.fidelity, field).toBe(fidelityOf(e.status, e.basis));
      if (e.status !== 'exact') continue;
      expect(e.evidence?.length, field).toBeGreaterThan(0);
      for (const id of e.evidence ?? []) {
        expect(byId.get(id)?.match, `${field} ${id}`).toBe(true);
        expect(byId.get(id)?.kind).toBe('probe');
      }
    }
    expect(report.evidence.every((r) => /^ev_session_\d+$/.test(r.id))).toBe(true);
  });

  it('gives each area an honest status', () => {
    const e = report.entries;
    for (const f of [
      'cpu.hardwareConcurrency',
      'display.screen',
      'display.availableArea',
      'locale',
      'browser.settings.languages',
    ]) {
      expect(e[f]?.status, f).toBe('exact');
      expect(e[f]?.mechanism, f).toBe('implementation');
      // Read back in the page's window and in a same-origin iframe.
      expect(e[f]?.realms, f).toEqual(['window', 'same-origin-iframe']);
      expect(e[f]?.evidence, f).toHaveLength(2);
    }
    // Values the page reads but nothing executes behind them.
    for (const f of [
      'display.scaleFactor',
      'theme.colorScheme',
      'gpu.webgl.unmaskedRenderer',
      'gpu.webgl2.params.MAX_SAMPLES',
    ]) {
      expect(e[f]?.status, f).toBe('reported');
    }
    // Rendering and engine areas lite L1 does not implement.
    for (const f of [
      'area.webgl.rendering',
      'area.paint',
      'area.layout',
      'area.css',
      'area.canvas2d',
      'area.workers',
      'gpu.webgpu',
    ]) {
      expect(e[f]?.status, f).toBe('unsupported');
      expect(e[f]?.mechanism, f).toBe('none');
      expect(e[f]?.reason?.code, f).toBe('no-mechanism');
    }
    expect(e['browser.userAgent']).toMatchObject({ status: 'approximate', reason: { code: 'mechanism-limited' } });
    expect(e['display.viewport']).toMatchObject({ status: 'approximate', reason: { code: 'unknown-input' } });
    expect(e['permissions.notifications']).toMatchObject({ status: 'reported', observed: 'denied' });
    expect(e['permissions.geolocation']).toMatchObject({ status: 'exact', observed: 'prompt' });
    expect(e['network.protocols.http3']?.status).toBe('unsupported');
    expect(Object.values(e).some((x) => x.status === 'simulated' || x.status === 'close')).toBe(false);
  });

  it('carries the basis from the profile provenance', () => {
    expect(report.entries['gpu.webgl.params.MAX_TEXTURE_SIZE']?.basis).toBe('measured');
    expect(report.entries['gpu.webgl.params.MAX_TEXTURE_SIZE']?.fidelity).toBe('approximate');
    expect(report.entries['area.paint']?.basis).toBe('none');
    expect(report.entries['cpu.hardwareConcurrency']?.basis).toBe('authored');
  });

  it('downgrades an exact entry when the page reads something else', async () => {
    const page = await session.newPage();
    await page.goto(
      "<script>Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => 3 })</script>",
    );
    const r = session.report(page);
    expect(r.entries['cpu.hardwareConcurrency']).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      observed: 3,
    });
    const ev = r.evidence.find((x) => x.subject === 'cpu.hardwareConcurrency');
    expect(ev).toMatchObject({ match: false, expected: 16, observed: 3 });
    await page.close();
  });

  it('reads back in a same-origin iframe too, with the frame viewport', () => {
    const frameEvidence = report.evidence.filter((r) => r.realms.includes('same-origin-iframe'));
    expect(frameEvidence.length).toBeGreaterThan(50);
    expect(frameEvidence.every((r) => r.match)).toBe(true);
    const viewport = frameEvidence.find((r) => r.subject === 'display.viewport');
    expect(viewport?.observed).toMatchObject({ innerWidth: 300, innerHeight: 150 });
    expect(report.entries['area.frames']).toMatchObject({
      status: 'approximate',
      mechanism: 'implementation',
      realms: ['window', 'same-origin-iframe'],
      reason: { code: 'mechanism-limited' },
    });
    expect(report.entries['area.frames']?.note).toMatch(
      /^read back in a same-origin iframe: (\d+) of \1 probe fields match$/,
    );
    expect(report.entries['area.windows']).toMatchObject({
      status: 'approximate',
      mechanism: 'implementation',
      mechanismDetail: expect.stringContaining('open, opener, close, closed'),
    });
    expect(report.entries['area.windows']?.deviation).toMatch(/identity/);
    // The probed page is not changed by the frame read-back.
    expect(session.page.document.querySelectorAll('iframe')).toHaveLength(0);
  });

  it('downgrades an exact entry when a same-origin iframe reads something else', () => {
    const values = { 'cpu.hardwareConcurrency': 16 };
    const r = buildReport({
      sessionId: 's',
      startedAt: new Date().toISOString(),
      resolved: session.profile,
      platform: session.platform,
      engine: report.engine,
      host: { os: 'windows', arch: 'x64' },
      probe: { values },
      frameProbe: { values: { 'cpu.hardwareConcurrency': 4 }, realm: 'same-origin-iframe' },
      frames: true,
    });
    expect(r.entries['cpu.hardwareConcurrency']).toMatchObject({
      status: 'approximate',
      observed: 16,
      realms: ['window', 'same-origin-iframe'],
      reason: { code: 'readback-mismatch', detail: 'same-origin-iframe observed 4' },
    });
    expect(r.entries['area.frames']?.note).toBe(
      'read back in a same-origin iframe: 0 of 1 probe fields match (mismatch: cpu.hardwareConcurrency)',
    );
    expect(r.entries['area.windows']).toBeUndefined();
  });

  it('is exact for the time zone when the host zone matches the profile', async () => {
    const s = await createLiteSession(await targetProfile(), { hostTimeZone: 'America/New_York' });
    expect(s.report().entries.timezone).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
    await s.close();
  });
});

describe('plannedEntries (a dry run, before any page exists)', () => {
  it('has one entry per plan field with its expected status, and nothing exact without a read-back', async () => {
    const planned = plannedEntries(session.profile, session.platform);
    const fields = new Set(session.platform.plan.map((e) => e.field));
    expect(Object.keys(planned).sort()).toEqual([...fields].sort());
    for (const [field, e] of Object.entries(planned)) {
      expect(reportEntryIssues(e), field).toEqual([]);
      expect(e.status, field).not.toBe('exact');
      expect(e.evidence, field).toBeUndefined();
      expect(e.fidelity, field).toBe(fidelityOf(e.status, e.basis));
      // The session's report keeps the same expectation for every planned field.
      expect(report.entries[field]?.expected, field).toBe(e.expected);
      if (e.expected === 'exact') expect(e).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
    }
  });
});
