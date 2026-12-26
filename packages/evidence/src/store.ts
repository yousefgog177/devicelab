/**
 * The evidence store: immutable, content-addressed evidence records on the local file system
 * (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md section 4; plans/08-validation.md "Result store").
 *
 * plans/08 puts results in Parquet tables and artefacts in SHA-256-keyed blobs in object storage, indexed by
 * PostgreSQL. That is the shared CI store. This is the local store a developer's sessions and a CI job read and
 * write: the same content addressing, as plain files under one directory, so it needs no service and can sit on the
 * shared cache volume CI already mounts. By default it lives in the devicelab cache root next to the browser cache
 * (`DEVICELAB_CACHE`, else `~/.cache/devicelab`; plans/04-full-engine.md section 2.3, ADR 0003), in `evidence/`.
 *
 * Layout:
 *
 * ```text
 * <dir>/
 *   records/<2 hex>/ev_<sha256>.json         one record; the id is the SHA-256 of its canonical JSON without `id`
 *   index/subject/<sha256(subject)>/<id>       empty marker files, one per record
 *   index/profile-hash/<sha256(hash)>/<id>
 * ```
 *
 * Records are written to a temporary file and renamed into place, and an index marker is created only after its
 * record exists, so concurrent sessions never see half a record. Writing a record that is already stored changes
 * nothing. Reading a record checks that its content still hashes to its id.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { EvidenceRecord, type VerifiedBy } from '@devicelab/schema';
import type * as z from 'zod';
import { canonicalJson, sha256Hex } from './canonical.js';

/** A stored record: profile hash, component versions and timestamp are required, so currency can be decided. */
export const StoredEvidence = EvidenceRecord.required({ profileHash: true, components: true, at: true });
export type StoredEvidence = z.infer<typeof StoredEvidence>;

/** A record to store. Its `id`, if any (such as a session's `ev_session_3`), is replaced by the content id. */
export type EvidenceInput = Omit<EvidenceRecord, 'id'> & { id?: string };

/** Content ids: `ev_` and the 64-hex SHA-256 of the record's canonical JSON without `id`. */
export const STORED_EVIDENCE_ID_PATTERN = /^ev_[0-9a-f]{64}$/;

export class EvidenceStoreError extends Error {
  readonly reason: 'INVALID_RECORD' | 'CORRUPT_RECORD';
  constructor(reason: EvidenceStoreError['reason'], message: string) {
    super(message);
    this.name = 'EvidenceStoreError';
    this.reason = reason;
  }
}

/** The content id of a record (its `id` member, if any, is ignored). */
export function evidenceIdOf(record: EvidenceInput): string {
  const { id: _id, ...content } = record;
  return `ev_${sha256Hex(canonicalJson(content))}`;
}

/** Validates a record for storage and gives it its content id. Throws `EvidenceStoreError` (`INVALID_RECORD`). */
export function prepareEvidence(input: EvidenceInput): StoredEvidence {
  const { id: _id, ...content } = input;
  const withId = { id: evidenceIdOf(content), ...content };
  const parsed = StoredEvidence.safeParse(withId);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(record)'}: ${i.message}`).join('; ');
    throw new EvidenceStoreError(
      'INVALID_RECORD',
      `evidence record for ${String(input.subject)} is invalid: ${issues}`,
    );
  }
  return parsed.data;
}

/** A store query. Every given member must match; `{}` returns every record. */
export interface EvidenceQuery {
  subject?: string;
  profileHash?: string;
  profile?: string;
  kind?: VerifiedBy;
}

/** What the status function reads: records matching a query, newest first. */
export interface EvidenceLookup {
  query(q: EvidenceQuery): StoredEvidence[];
}

/** Newest first; ties by id, so the order is stable. */
export function byNewest(a: StoredEvidence, b: StoredEvidence): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function matches(r: StoredEvidence, q: EvidenceQuery): boolean {
  return (
    (q.subject === undefined || r.subject === q.subject) &&
    (q.profileHash === undefined || r.profileHash === q.profileHash) &&
    (q.profile === undefined || r.profile === q.profile) &&
    (q.kind === undefined || r.kind === q.kind)
  );
}

/** The default store directory: `<cache root>/evidence`, the cache root being `DEVICELAB_CACHE` or `~/.cache/devicelab`. */
export function defaultEvidenceDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return join(env.DEVICELAB_CACHE ?? join(homedir(), '.cache', 'devicelab'), 'evidence');
}

export interface EvidenceStoreOptions {
  /** Store directory. Default {@link defaultEvidenceDir}. */
  dir?: string;
}

/** The file-based store. Synchronous, so the status function that reads it stays a plain function. */
export class EvidenceStore implements EvidenceLookup {
  readonly dir: string;

  constructor(opts: EvidenceStoreOptions = {}) {
    this.dir = opts.dir ?? defaultEvidenceDir();
  }

  /** Stores a record and returns it with its content id. Storing the same content again is a no-op. */
  put(input: EvidenceInput): StoredEvidence {
    const record = prepareEvidence(input);
    const file = this.recordPath(record.id);
    if (!exists(file)) {
      const dir = join(this.dir, 'records', record.id.slice(3, 5));
      mkdirSync(dir, { recursive: true });
      const tmp = join(dir, `.${record.id}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
      writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
      try {
        renameSync(tmp, file);
      } catch (e) {
        rmSync(tmp, { force: true });
        // Another writer stored the same content first.
        if (!exists(file)) throw e;
      }
    }
    this.mark('subject', record.subject, record.id);
    this.mark('profile-hash', record.profileHash, record.id);
    return record;
  }

  /** Stores several records; returns them in the same order. */
  putAll(inputs: readonly EvidenceInput[]): StoredEvidence[] {
    return inputs.map((r) => this.put(r));
  }

  /**
   * The record with this id, or `undefined` when the store does not hold it (session ids such as `ev_session_1` are
   * never stored). Throws `EvidenceStoreError` (`CORRUPT_RECORD`) when the file no longer matches its id.
   */
  get(id: string): StoredEvidence | undefined {
    if (!STORED_EVIDENCE_ID_PATTERN.test(id)) return undefined;
    let text: string;
    try {
      text = readFileSync(this.recordPath(id), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
    let parsed: ReturnType<typeof StoredEvidence.safeParse>;
    try {
      parsed = StoredEvidence.safeParse(JSON.parse(text));
    } catch {
      throw new EvidenceStoreError('CORRUPT_RECORD', `evidence record ${id} is not valid JSON`);
    }
    if (!parsed.success || parsed.data.id !== id || evidenceIdOf(parsed.data) !== id) {
      throw new EvidenceStoreError('CORRUPT_RECORD', `evidence record ${id} does not match its content id`);
    }
    return parsed.data;
  }

  has(id: string): boolean {
    return STORED_EVIDENCE_ID_PATTERN.test(id) && exists(this.recordPath(id));
  }

  /** Records matching the query, newest first. Subject and profile hash are answered from the index. */
  query(q: EvidenceQuery = {}): StoredEvidence[] {
    let ids: string[];
    if (q.subject !== undefined && q.profileHash !== undefined) {
      const byHash = new Set(this.indexed('profile-hash', q.profileHash));
      ids = this.indexed('subject', q.subject).filter((id) => byHash.has(id));
    } else if (q.subject !== undefined) ids = this.indexed('subject', q.subject);
    else if (q.profileHash !== undefined) ids = this.indexed('profile-hash', q.profileHash);
    else ids = this.allIds();
    const out: StoredEvidence[] = [];
    for (const id of ids) {
      const r = this.get(id);
      if (r && matches(r, q)) out.push(r);
    }
    return out.sort(byNewest);
  }

  private recordPath(id: string): string {
    return join(this.dir, 'records', id.slice(3, 5), `${id}.json`);
  }

  private indexDir(index: 'subject' | 'profile-hash', value: string): string {
    return join(this.dir, 'index', index, sha256Hex(value));
  }

  private mark(index: 'subject' | 'profile-hash', value: string, id: string): void {
    const dir = this.indexDir(index, value);
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(join(dir, id), '', { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }

  private indexed(index: 'subject' | 'profile-hash', value: string): string[] {
    return list(this.indexDir(index, value)).filter((n) => STORED_EVIDENCE_ID_PATTERN.test(n));
  }

  private allIds(): string[] {
    const root = join(this.dir, 'records');
    return list(root).flatMap((shard) =>
      list(join(root, shard))
        .filter((n) => n.endsWith('.json'))
        .map((n) => n.slice(0, -'.json'.length))
        .filter((n) => STORED_EVIDENCE_ID_PATTERN.test(n)),
    );
  }
}

/** An in-memory store with the same semantics, for tests and for callers that keep no files. */
export class MemoryEvidenceStore implements EvidenceLookup {
  private readonly records = new Map<string, StoredEvidence>();

  constructor(initial: readonly EvidenceInput[] = []) {
    for (const r of initial) this.put(r);
  }

  put(input: EvidenceInput): StoredEvidence {
    const record = prepareEvidence(input);
    if (!this.records.has(record.id)) this.records.set(record.id, record);
    return record;
  }

  putAll(inputs: readonly EvidenceInput[]): StoredEvidence[] {
    return inputs.map((r) => this.put(r));
  }

  get(id: string): StoredEvidence | undefined {
    return this.records.get(id);
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  query(q: EvidenceQuery = {}): StoredEvidence[] {
    return [...this.records.values()].filter((r) => matches(r, q)).sort(byNewest);
  }
}

const exists = (file: string) => existsSync(file);

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
