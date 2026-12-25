import { describe, expect, it } from 'vitest';
import {
  AppliedReport,
  BASES,
  countStatuses,
  fidelityOf,
  lowerStatus,
  REASON_CODES,
  REPORT_MECHANISMS,
  REPORT_STATUSES,
  ReportEntry,
  STATUS_RANK,
} from '../src/index.js';

describe('ADR 0010 vocabulary', () => {
  it('ranks the six statuses in table order', () => {
    expect(REPORT_STATUSES).toEqual(['exact', 'close', 'reported', 'approximate', 'simulated', 'unsupported']);
    const ranks = REPORT_STATUSES.map((s) => STATUS_RANK[s]);
    expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
    expect(lowerStatus('exact', 'reported')).toBe('reported');
    expect(lowerStatus('unsupported', 'close')).toBe('unsupported');
  });

  it('has the seven mechanisms, the five bases and the ADR reason codes plus the three added ones', () => {
    expect(REPORT_MECHANISMS).toHaveLength(7);
    expect(BASES).toEqual(['measured', 'public', 'inferred', 'authored', 'none']);
    expect(REASON_CODES).toEqual(
      expect.arrayContaining(['host-limited', 'no-evidence', 'no-mechanism', 'mechanism-limited', 'host-workaround']),
    );
  });

  it('derives fidelity by the section 5 table: inferred is predicted whatever the status', () => {
    for (const s of ['exact', 'close', 'reported', 'approximate'] as const)
      expect(fidelityOf(s, 'inferred')).toBe('predicted');
    expect(fidelityOf('exact', 'inferred', { validatedTransfer: true })).toBe('exact');
    expect(fidelityOf('exact', 'measured')).toBe('exact');
    expect(fidelityOf('close', 'public')).toBe('close');
    expect(fidelityOf('reported', 'authored')).toBe('approximate');
    expect(fidelityOf('approximate', 'none')).toBe('approximate');
    expect(fidelityOf('unsupported', 'inferred')).toBe('none');
    expect(fidelityOf('simulated', 'measured')).toBe('none');
  });

  it('counts statuses with every key present', () => {
    expect(countStatuses([{ status: 'exact' }, { status: 'approximate' }, { status: 'approximate' }])).toEqual({
      exact: 1,
      close: 0,
      reported: 0,
      approximate: 2,
      simulated: 0,
      unsupported: 0,
    });
  });
});

const base = {
  requested: 'Europe/Berlin',
  expected: 'exact',
  mechanism: 'native-hook',
  mechanismDetail: 'cdp:Emulation.setTimezoneOverride',
  basis: 'authored',
} as const;

describe('ReportEntry', () => {
  it('accepts exact with evidence, and planned exact without evidence as approximate / no-evidence', () => {
    expect(
      ReportEntry.safeParse({ ...base, status: 'exact', fidelity: 'exact', evidence: ['ev_session_1'] }).success,
    ).toBe(true);
    expect(
      ReportEntry.safeParse({
        ...base,
        status: 'approximate',
        fidelity: 'approximate',
        reason: { code: 'no-evidence' },
      }).success,
    ).toBe(true);
  });

  it('rejects exact without evidence, a hand-written fidelity, unsupported with a mechanism and unknown codes', () => {
    const issues = (v: unknown) => {
      const r = ReportEntry.safeParse(v);
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(issues({ ...base, status: 'exact', fidelity: 'exact' })).toEqual([
      'exact needs at least one current evidence id',
    ]);
    expect(
      issues({ ...base, basis: 'inferred', status: 'exact', fidelity: 'exact', evidence: ['ev_session_1'] })[0],
    ).toMatch(/fidelityOf\(exact, inferred\) = predicted/);
    expect(issues({ ...base, status: 'unsupported', fidelity: 'none', reason: { code: 'no-mechanism' } })).toEqual([
      'unsupported needs mechanism none',
    ]);
    expect(issues({ ...base, status: 'approximate', fidelity: 'approximate' })).toEqual(['approximate needs a reason']);
    expect(
      ReportEntry.safeParse({ ...base, status: 'approximate', fidelity: 'approximate', reason: { code: 'x' } }).success,
    ).toBe(false);
    expect(
      ReportEntry.safeParse({ ...base, status: 'reported', fidelity: 'approximate', evidence: ['research/x.md'] })
        .success,
    ).toBe(false);
  });
});

describe('AppliedReport', () => {
  it('accepts a minimal session report with its evidence records', () => {
    const r = AppliedReport.safeParse({
      schemaVersion: '1',
      session: { id: 's1', startedAt: '2026-12-25T00:00:00.000Z', host: { os: 'windows', arch: 'x64' } },
      profile: { id: 'p' },
      engine: { kind: 'full', browser: { name: 'chrome', version: '159.0.8154.112' }, gpu: { tier: 'identity' } },
      entries: { timezone: { ...base, status: 'exact', fidelity: 'exact', evidence: ['ev_session_1'] } },
      evidence: [
        {
          id: 'ev_session_1',
          kind: 'probe',
          subject: 'timezone',
          engineConfig: { browser: 'chrome', version: '159.0.8154.112' },
          realms: ['window'],
          expected: 'Europe/Berlin',
          observed: 'Europe/Berlin',
          match: true,
        },
      ],
      summary: { exact: 1, close: 0, reported: 0, approximate: 0, simulated: 0, unsupported: 0 },
      warnings: [],
    });
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });
});
