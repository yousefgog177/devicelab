import type { EvidenceRecord, ReportEntry } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { applyStoredEvidence, EvidenceStore, persistSessionEvidence } from '../src/index.js';
import { KEY, sessionExact, tempDir, unverified } from './fixtures.js';

const FIELD = 'navigator.hardwareConcurrency';

/** What @devicelab/full writes today: no profile hash, no component versions on the record. */
const sessionRecord: EvidenceRecord = {
  id: 'ev_session_1',
  kind: 'probe',
  subject: FIELD,
  engineConfig: { ...KEY.engineConfig },
  realms: ['window'],
  expected: 8,
  observed: 8,
  match: true,
  at: '2026-12-25T09:00:00.000Z',
};

describe('persistSessionEvidence', () => {
  it('stores session records under content ids and rewrites the citations', () => {
    const store = new EvidenceStore({ dir: tempDir() });
    const entries: Record<string, ReportEntry> = { [FIELD]: sessionExact(), other: unverified() };
    const out = persistSessionEvidence(store, { entries, evidence: [sessionRecord] }, KEY);
    const stored = out.evidence[0];
    expect(stored).toMatchObject({
      profile: KEY.profile,
      profileHash: KEY.profileHash,
      components: KEY.components,
      engineConfig: KEY.engineConfig,
      at: sessionRecord.at,
    });
    expect(out.ids.get('ev_session_1')).toBe(stored?.id);
    expect(out.entries[FIELD]?.evidence).toEqual([stored?.id]);
    expect(out.entries.other).toBe(entries.other);
    expect(store.get(stored?.id ?? '')).toEqual(stored);
    expect(entries[FIELD]?.evidence).toEqual(['ev_session_1']);
  });

  it('keeps what the session recorded and fills a missing timestamp from the clock', () => {
    const store = new EvidenceStore({ dir: tempDir() });
    const own = { ...sessionRecord, components: { jsdom: '26.1.0' }, profileHash: 'sha256:own' };
    const { at: _at, ...noTime } = sessionRecord;
    const out = persistSessionEvidence(
      store,
      { entries: {}, evidence: [own, { ...noTime, id: 'ev_session_2' }] },
      KEY,
      { now: () => new Date('2026-12-26T00:00:00.000Z') },
    );
    expect(out.evidence[0]).toMatchObject({ components: { jsdom: '26.1.0' }, profileHash: 'sha256:own' });
    expect(out.evidence[1]?.at).toBe('2026-12-26T00:00:00.000Z');
  });

  it('lets a later session reuse the evidence, until the profile changes', () => {
    const dir = tempDir();
    // Session 1 verified the field with its own probe and stored the record.
    persistSessionEvidence(
      new EvidenceStore({ dir }),
      { entries: { [FIELD]: sessionExact() }, evidence: [sessionRecord] },
      KEY,
    );
    // Session 2, same profile and engine, could not probe: the stored record makes the entry exact.
    const reused = applyStoredEvidence({ [FIELD]: unverified() }, new EvidenceStore({ dir }), KEY);
    expect(reused.entries[FIELD]?.status).toBe('exact');
    // Session 3 runs the edited profile: the record is stale.
    const edited = applyStoredEvidence({ [FIELD]: unverified() }, new EvidenceStore({ dir }), {
      ...KEY,
      profileHash: 'sha256:edited',
    });
    expect(edited.entries[FIELD]).toMatchObject({ status: 'approximate', reason: { code: 'stale-evidence' } });
  });
});
