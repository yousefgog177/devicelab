import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { EvidenceRecord } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import {
  defaultEvidenceDir,
  EvidenceStore,
  EvidenceStoreError,
  evidenceIdOf,
  MemoryEvidenceStore,
  STORED_EVIDENCE_ID_PATTERN,
} from '../src/index.js';
import { record, tempDir } from './fixtures.js';

describe('content ids', () => {
  it('hash the canonical record without its id, whatever the key order', () => {
    const a = record();
    const b = Object.fromEntries(Object.entries(record()).reverse()) as typeof a;
    expect(evidenceIdOf(a)).toBe(evidenceIdOf(b));
    expect(evidenceIdOf({ ...a, id: 'ev_session_4' })).toBe(evidenceIdOf(a));
    expect(evidenceIdOf(a)).toMatch(STORED_EVIDENCE_ID_PATTERN);
    expect(evidenceIdOf(record({ observed: 4 }))).not.toBe(evidenceIdOf(a));
    expect(evidenceIdOf(record({ at: '2026-12-21T10:00:00.000Z' }))).not.toBe(evidenceIdOf(a));
  });
});

describe('EvidenceStore', () => {
  it('puts a record under its content id and gets it back, from a new store on the same directory', () => {
    const dir = tempDir();
    const stored = new EvidenceStore({ dir }).put({ ...record(), id: 'ev_session_1' });
    expect(stored.id).toBe(evidenceIdOf(record()));
    expect(EvidenceRecord.safeParse(stored).success).toBe(true);
    const again = new EvidenceStore({ dir });
    expect(again.get(stored.id)).toEqual(stored);
    expect(again.has(stored.id)).toBe(true);
    expect(again.get('ev_session_1')).toBeUndefined();
    expect(again.get(`ev_${'0'.repeat(64)}`)).toBeUndefined();
  });

  it('lays records and index markers out under the directory', () => {
    const dir = tempDir();
    const stored = new EvidenceStore({ dir }).put(record());
    const file = join(dir, 'records', stored.id.slice(3, 5), `${stored.id}.json`);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(stored);
    expect(readFileSync(file, 'utf8')).not.toContain('\r');
    expect(readdirSync(join(dir, 'index', 'subject'))).toHaveLength(1);
    expect(readdirSync(join(dir, 'index', 'profile-hash'))).toHaveLength(1);
  });

  it('is idempotent: storing the same content twice keeps one record', () => {
    const dir = tempDir();
    const store = new EvidenceStore({ dir });
    const a = store.put(record());
    const b = store.put({ ...record(), id: 'ev_session_9' });
    expect(b.id).toBe(a.id);
    expect(store.query()).toHaveLength(1);
  });

  it('queries by subject, by profile hash, by both, by profile id and kind, newest first', () => {
    const store = new EvidenceStore({ dir: tempDir() });
    const older = store.put(record({ at: '2026-12-01T00:00:00.000Z' }));
    const newer = store.put(record({ at: '2026-12-02T00:00:00.000Z' }));
    const otherHash = store.put(record({ profileHash: 'sha256:bbbb', at: '2026-12-03T00:00:00.000Z' }));
    const otherSubject = store.put(record({ subject: 'navigator.deviceMemory', kind: 'wpt' }));
    const ids = (rs: { id: string }[]) => rs.map((r) => r.id);

    expect(ids(store.query({ subject: 'navigator.hardwareConcurrency' }))).toEqual([otherHash.id, newer.id, older.id]);
    expect(ids(store.query({ profileHash: 'sha256:aaaa' }))).toEqual(
      ids([newer, older, otherSubject].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1))),
    );
    expect(ids(store.query({ subject: 'navigator.hardwareConcurrency', profileHash: 'sha256:aaaa' }))).toEqual([
      newer.id,
      older.id,
    ]);
    expect(ids(store.query({ kind: 'wpt' }))).toEqual([otherSubject.id]);
    expect(store.query({ profile: 'win11-chrome-stable-i5' })).toHaveLength(4);
    expect(store.query({ subject: 'nothing' })).toEqual([]);
    expect(new EvidenceStore({ dir: tempDir() }).query()).toEqual([]);
  });

  it('rejects records that cannot be judged current: no profile hash, no component versions, no timestamp', () => {
    const store = new EvidenceStore({ dir: tempDir() });
    for (const missing of ['profileHash', 'components', 'at'] as const) {
      const r = record();
      delete r[missing];
      expect(() => store.put(r)).toThrowError(EvidenceStoreError);
      try {
        store.put(r);
      } catch (e) {
        expect((e as EvidenceStoreError).reason).toBe('INVALID_RECORD');
        expect((e as Error).message).toContain(missing);
      }
    }
    expect(() => store.put(record({ realms: [] }))).toThrowError(/realms/);
  });

  it('detects a record whose content no longer matches its id', () => {
    const dir = tempDir();
    const store = new EvidenceStore({ dir });
    const stored = store.put(record());
    const file = join(dir, 'records', stored.id.slice(3, 5), `${stored.id}.json`);
    writeFileSync(file, JSON.stringify({ ...stored, observed: 2 }));
    expect(() => store.get(stored.id)).toThrowError(/does not match its content id/);
    writeFileSync(file, '{ not json');
    expect(() => store.get(stored.id)).toThrowError(/not valid JSON/);
  });

  it('defaults to <cache root>/evidence, the cache root being DEVICELAB_CACHE or ~/.cache/devicelab', () => {
    expect(defaultEvidenceDir({ DEVICELAB_CACHE: join('ci', 'cache') })).toBe(join('ci', 'cache', 'evidence'));
    expect(defaultEvidenceDir({})).toBe(join(homedir(), '.cache', 'devicelab', 'evidence'));
    const dir = tempDir();
    expect(new EvidenceStore({ dir }).dir).toBe(dir);
    expect(existsSync(join(dir, 'records'))).toBe(false); // nothing is written until a put
  });
});

describe('MemoryEvidenceStore', () => {
  it('has the file store semantics', () => {
    const mem = new MemoryEvidenceStore([record({ at: '2026-12-01T00:00:00.000Z' })]);
    const files = new EvidenceStore({ dir: tempDir() });
    files.put(record({ at: '2026-12-01T00:00:00.000Z' }));
    for (const s of [mem, files]) s.put(record({ subject: 'screen.width', observed: 1920, expected: 1920 }));
    expect(mem.query()).toEqual(files.query());
    expect(mem.query({ subject: 'screen.width' })).toEqual(files.query({ subject: 'screen.width' }));
    const first = mem.query()[0];
    expect(first && mem.get(first.id)).toEqual(first);
    expect(() => mem.put(record({ profileHash: undefined }))).toThrowError(EvidenceStoreError);
  });
});
