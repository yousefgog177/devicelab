import { ReportEntry } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { applyStoredEvidence, EvidenceStore, MemoryEvidenceStore } from '../src/index.js';
import { KEY, record, sessionExact, tempDir, unverified } from './fixtures.js';

const FIELD = 'navigator.hardwareConcurrency';

function expectValid(entries: Record<string, ReportEntry>) {
  for (const [field, e] of Object.entries(entries)) {
    const parsed = ReportEntry.safeParse(e);
    expect(parsed.success, `${field}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
  }
}

describe('applyStoredEvidence: reuse of current evidence', () => {
  it('makes a planned-exact entry the session could not verify exact, citing the current record', () => {
    const store = new MemoryEvidenceStore();
    const ev = store.put(record());
    const input = { [FIELD]: unverified() };
    const out = applyStoredEvidence(input, store, KEY);
    const e = out.entries[FIELD];
    expect(e).toMatchObject({
      status: 'exact',
      fidelity: 'exact',
      evidence: [ev.id],
      verifiedBy: ['probe'],
      observed: 8,
    });
    expect(e?.reason).toBeUndefined();
    expect(e?.realms).toEqual(['window']);
    expect(out.evidence).toEqual([ev]);
    expect(out.changes).toEqual([
      {
        field: FIELD,
        from: { status: 'approximate', reason: { code: 'no-evidence' } },
        to: { status: 'exact' },
        cited: [ev.id],
      },
    ]);
    expectValid(out.entries);
    // The input is not changed.
    expect(input[FIELD]).toEqual(unverified());
  });

  it('keeps fidelity predicted for an inferred value made exact', () => {
    const store = new MemoryEvidenceStore([record()]);
    const out = applyStoredEvidence({ [FIELD]: unverified({ basis: 'inferred', fidelity: 'predicted' }) }, store, KEY);
    expect(out.entries[FIELD]).toMatchObject({ status: 'exact', fidelity: 'predicted' });
    expectValid(out.entries);
  });

  it('marks the entry readback-mismatch when the current record disagrees', () => {
    const store = new MemoryEvidenceStore();
    const ev = store.put(record({ observed: 4, match: false }));
    const out = applyStoredEvidence({ [FIELD]: unverified() }, store, KEY);
    expect(out.entries[FIELD]).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      evidence: [ev.id],
      observed: 4,
    });
    expect(out.entries[FIELD]?.deviation).toContain('observed 4');
    expectValid(out.entries);
  });

  it('lets the newest current record of a kind decide, and the strongest kind decide over weaker ones', () => {
    const store = new MemoryEvidenceStore([
      record({ observed: 4, match: false, at: '2026-12-01T00:00:00.000Z' }),
      record({ at: '2026-12-02T00:00:00.000Z' }),
    ]);
    expect(applyStoredEvidence({ [FIELD]: unverified() }, store, KEY).entries[FIELD]?.status).toBe('exact');
    store.put(record({ kind: 'real-device', observed: 6, match: false, at: '2026-11-01T00:00:00.000Z' }));
    const out = applyStoredEvidence({ [FIELD]: unverified() }, store, KEY);
    expect(out.entries[FIELD]).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch' } });
    expect(out.entries[FIELD]?.verifiedBy).toEqual(['real-device']);
  });

  it('needs the matching records to cover every realm the entry lists', () => {
    const store = new MemoryEvidenceStore([record({ realms: ['window'] })]);
    const out = applyStoredEvidence({ [FIELD]: unverified({ realms: ['window', 'dedicated-worker'] }) }, store, KEY);
    expect(out.entries[FIELD]).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
    expect(out.entries[FIELD]?.reason?.detail).toContain('dedicated-worker');
    store.put(record({ kind: 'wpt', realms: ['dedicated-worker'] }));
    const covered = applyStoredEvidence(
      { [FIELD]: unverified({ realms: ['window', 'dedicated-worker'] }) },
      store,
      KEY,
    );
    expect(covered.entries[FIELD]).toMatchObject({ status: 'exact', verifiedBy: ['wpt', 'probe'] });
    expect(covered.entries[FIELD]?.evidence).toHaveLength(2);
    expectValid(covered.entries);
  });

  it('ignores evidence about other subjects and other profiles', () => {
    const store = new MemoryEvidenceStore([
      record({ subject: 'navigator.deviceMemory' }),
      record({ profile: 'pixel-8-chrome', profileHash: 'sha256:pppp' }),
    ]);
    const out = applyStoredEvidence({ [FIELD]: unverified() }, store, KEY);
    expect(out.entries[FIELD]).toEqual(unverified());
    expect(out.changes).toEqual([]);
  });
});

describe('applyStoredEvidence: stale evidence', () => {
  it('a profile change makes old evidence stale: approximate / stale-evidence, not exact', () => {
    const dir = tempDir();
    // Session 1 ran profile hash aaaa and stored a matching probe record.
    const old = new EvidenceStore({ dir }).put(record());
    // The profile was edited: same id, new hash. Session 2 could not probe the field itself.
    const edited = { ...KEY, profileHash: 'sha256:cccc' };
    const out = applyStoredEvidence({ [FIELD]: unverified() }, new EvidenceStore({ dir }), edited);
    const e = out.entries[FIELD];
    expect(e).toMatchObject({ status: 'approximate', fidelity: 'approximate', reason: { code: 'stale-evidence' } });
    expect(e?.reason?.detail).toContain(old.id);
    expect(e?.reason?.detail).toContain('a different profile hash');
    expect(e?.reason?.detail).toContain('"sha256:aaaa" -> "sha256:cccc"');
    expect(e?.evidence).toBeUndefined(); // stale records never back a status
    expect(out.evidence).toEqual([]);
    expectValid(out.entries);
    // Under the original profile hash the same record is current.
    expect(applyStoredEvidence({ [FIELD]: unverified() }, new EvidenceStore({ dir }), KEY).entries[FIELD]?.status).toBe(
      'exact',
    );
  });

  it('a new browser version or component version makes old evidence stale too', () => {
    const store = new MemoryEvidenceStore([record()]);
    const newBrowser = { ...KEY, engineConfig: { ...KEY.engineConfig, version: '135.0.7049.42' } };
    const a = applyStoredEvidence({ [FIELD]: unverified() }, store, newBrowser).entries[FIELD];
    expect(a?.reason?.code).toBe('stale-evidence');
    expect(a?.reason?.detail).toContain('engine configuration');
    const newComponent = { ...KEY, components: { ...KEY.components, full: '0.1.0' } };
    const b = applyStoredEvidence({ [FIELD]: unverified() }, store, newComponent).entries[FIELD];
    expect(b?.reason?.detail).toContain('components.full: "0.0.0" -> "0.1.0"');
  });

  it('prefers current evidence over stale, and renews a stale-evidence entry once a current record exists', () => {
    const store = new MemoryEvidenceStore([record({ profileHash: 'sha256:old' })]);
    const first = applyStoredEvidence({ [FIELD]: unverified() }, store, KEY);
    expect(first.entries[FIELD]?.reason?.code).toBe('stale-evidence');
    store.put(record({ at: '2026-12-24T00:00:00.000Z' }));
    const second = applyStoredEvidence(first.entries, store, KEY);
    expect(second.entries[FIELD]?.status).toBe('exact');
    expectValid(second.entries);
  });
});

describe('applyStoredEvidence: entries the session decided', () => {
  it('keeps a session-verified exact entry unless a current record of a stronger kind disagrees', () => {
    const store = new MemoryEvidenceStore([record({ observed: 4, match: false })]);
    // A disagreeing stored probe does not override the session's own, newer probe.
    expect(applyStoredEvidence({ [FIELD]: sessionExact() }, store, KEY).changes).toEqual([]);
    const device = store.put(record({ kind: 'real-device', observed: 6, match: false }));
    const out = applyStoredEvidence({ [FIELD]: sessionExact() }, store, KEY);
    expect(out.entries[FIELD]).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      evidence: ['ev_session_1', device.id],
      verifiedBy: ['probe', 'real-device'],
    });
    expectValid(out.entries);
    // A stale disagreeing record changes nothing.
    const staleOnly = new MemoryEvidenceStore([record({ kind: 'real-device', match: false, profileHash: 'sha256:x' })]);
    expect(applyStoredEvidence({ [FIELD]: sessionExact() }, staleOnly, KEY).changes).toEqual([]);
  });

  it('leaves session mismatches, reported, close and unsupported entries alone', () => {
    const store = new MemoryEvidenceStore([record()]);
    const entries: Record<string, ReportEntry> = {
      [FIELD]: unverified({ reason: { code: 'readback-mismatch' }, observed: 4, evidence: ['ev_session_2'] }),
    };
    const others: Array<Partial<ReportEntry>> = [
      { expected: 'reported', status: 'reported', fidelity: 'approximate', reason: undefined },
      { expected: 'close', status: 'approximate', reason: { code: 'no-evidence' } },
      {
        expected: 'unsupported',
        status: 'unsupported',
        mechanism: 'none',
        fidelity: 'none',
        reason: { code: 'no-mechanism' },
      },
    ];
    for (const [i, over] of others.entries()) {
      const subject = `field.${i}`;
      store.put(record({ subject }));
      const e = unverified(over);
      if (over.reason === undefined) delete e.reason;
      entries[subject] = e;
    }
    const out = applyStoredEvidence(entries, store, KEY);
    expect(out.changes).toEqual([]);
    expect(out.entries).toEqual(entries);
  });

  it('works the same over the file store', () => {
    const store = new EvidenceStore({ dir: tempDir() });
    const ev = store.put(record());
    const out = applyStoredEvidence({ [FIELD]: unverified(), other: unverified() }, store, KEY);
    expect(out.entries[FIELD]).toMatchObject({ status: 'exact', evidence: [ev.id] });
    expect(out.entries.other).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
  });
});
