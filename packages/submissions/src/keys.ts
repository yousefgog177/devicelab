/**
 * Contributor key lifecycle (phase0-plan.md section 5.1 item 4: an optional pseudonymous key pair made and kept by
 * the contributor, never an account).
 *
 *   create   the hosted page makes the key pair with WebCrypto (submit.js); scripted contributors use
 *            {@link createContributorKey} (cli.js keys create). The private key stays with the contributor.
 *   use      each upload carries the raw public key and an Ed25519 signature over the body (ingest.ts); the server
 *            keeps only `ck-` + a hash of the public key.
 *   revoke   by the contributor: POST /v1/contributor-keys/revoke with a body naming the key's own id, signed by
 *            that key ({@link revocationBody}); their earlier submissions keep counting, later uploads with the key
 *            are refused. By an operator (cli.js keys revoke --by <name>): later uploads are refused AND the key's
 *            submissions stop counting in consensus and aggregates (a poisoning source).
 *
 *   <dataDir>/keys/revoked.json   { "revoked": [ { "id": "ck-...", "date": "YYYY-MM-DD", "by": "contributor" |
 *                                   "operator", "reason"?: "..." } ] }
 *
 * The file holds hashed ids and dates only. A revocation is never undone by the service.
 */
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stableStringify } from '@devicelab/data-pipeline';
import { contributorIdOf } from './ingest.js';

export const CONTRIBUTOR_ID = /^ck-[0-9a-f]{32}$/;
export const REVOKE_ACTION = 'revoke-contributor-key';

export interface Revocation {
  id: string;
  date: string;
  by: 'contributor' | 'operator';
  reason?: string;
}

export class ContributorKeyRegistry {
  readonly file: string;
  private cache: Map<string, Revocation> | undefined;

  constructor(readonly dataDir: string) {
    this.file = join(dataDir, 'keys', 'revoked.json');
  }

  private load(): Map<string, Revocation> {
    if (!this.cache) {
      this.cache = new Map();
      if (existsSync(this.file)) {
        const doc = JSON.parse(readFileSync(this.file, 'utf8')) as { revoked?: Revocation[] };
        for (const r of doc.revoked ?? []) this.cache.set(r.id, r);
      }
    }
    return this.cache;
  }

  /** Re-reads the file on the next call (another process, for example the CLI, may have written it). */
  reload(): void {
    this.cache = undefined;
  }

  get(id: string): Revocation | undefined {
    return this.load().get(id);
  }

  isRevoked(id: string): boolean {
    return this.load().has(id);
  }

  list(): Revocation[] {
    return [...this.load().values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Contributor ids whose submissions must not count (operator revocations). */
  excluded(): Set<string> {
    return new Set(this.list().flatMap((r) => (r.by === 'operator' ? [r.id] : [])));
  }

  /**
   * Records a revocation; idempotent. An operator revocation upgrades an earlier contributor one (the key's
   * submissions then stop counting); a contributor revocation never downgrades an operator one.
   */
  revoke(r: Revocation): Revocation {
    if (!CONTRIBUTOR_ID.test(r.id)) throw new Error(`"${r.id}" is not a contributor id (ck- + 32 hex)`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) throw new Error(`revocation date "${r.date}" is not YYYY-MM-DD`);
    this.reload();
    const map = this.load();
    const earlier = map.get(r.id);
    if (earlier && (earlier.by === 'operator' || r.by === 'contributor')) return earlier;
    const entry: Revocation = { id: r.id, date: r.date, by: r.by, ...(r.reason ? { reason: r.reason } : {}) };
    map.set(r.id, entry);
    mkdirSync(join(this.dataDir, 'keys'), { recursive: true });
    writeFileSync(`${this.file}.tmp`, `${stableStringify({ revoked: this.list() })}\n`);
    renameSync(`${this.file}.tmp`, this.file);
    return entry;
  }
}

/** The body a contributor signs to revoke their own key. */
export const revocationBody = (contributorId: string): Buffer =>
  Buffer.from(JSON.stringify({ action: REVOKE_ACTION, contributor: contributorId }));

/** Parses a revocation request body; returns the named contributor id or a reason. */
export function parseRevocation(body: Buffer): { ok: true; contributor: string } | { ok: false; reason: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(body.toString('utf8'));
  } catch {
    return { ok: false, reason: 'the body is not JSON' };
  }
  const d = doc as { action?: unknown; contributor?: unknown };
  if (!d || typeof d !== 'object' || d.action !== REVOKE_ACTION)
    return { ok: false, reason: `the body must be {"action":"${REVOKE_ACTION}","contributor":"ck-..."}` };
  if (typeof d.contributor !== 'string' || !CONTRIBUTOR_ID.test(d.contributor))
    return { ok: false, reason: 'contributor must be the key id (ck- + 32 hex)' };
  return { ok: true, contributor: d.contributor };
}

// ---------------------------------------------------------------------------------------------------------------
// Scripted contributors (the hosted page does the same with WebCrypto)
// ---------------------------------------------------------------------------------------------------------------

/** A contributor key file: the contributor's own secret, never sent to or stored by the service. */
export interface ContributorKeyFile {
  kind: 'devicelab-contributor-key';
  /** base64url raw Ed25519 public key (the DeviceLab-Contributor-Key header). */
  publicKey: string;
  /** The id the server records for this key. */
  id: string;
  pkcs8Pem: string;
}

export function createContributorKey(): ContributorKeyFile {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url');
  return {
    kind: 'devicelab-contributor-key',
    publicKey: raw.toString('base64url'),
    id: contributorIdOf(raw),
    pkcs8Pem: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
  };
}

export function parseContributorKey(text: string): ContributorKeyFile {
  const k = JSON.parse(text) as Partial<ContributorKeyFile>;
  if (k.kind !== 'devicelab-contributor-key' || typeof k.publicKey !== 'string' || typeof k.pkcs8Pem !== 'string')
    throw new Error('not a devicelab contributor key file');
  return {
    kind: k.kind,
    publicKey: k.publicKey,
    pkcs8Pem: k.pkcs8Pem,
    id: contributorIdOf(Buffer.from(k.publicKey, 'base64url')),
  };
}

/** The two request headers for `body`, as the server verifies them. */
export function contributorHeaders(key: ContributorKeyFile, body: Buffer): Record<string, string> {
  const signature = sign(null, body, createPrivateKey(key.pkcs8Pem)).toString('base64url');
  return { 'DeviceLab-Contributor-Key': key.publicKey, 'DeviceLab-Contributor-Signature': signature };
}
