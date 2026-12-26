/**
 * Ingestion of one community capture (phase0-plan.md sections 5.1-5.4). Order of the gates; nothing is stored unless
 * every gate passes:
 *
 *   1 JSON object                                                    400 invalid-json
 *   2 contributor key (optional): Ed25519 public key + signature     400 bad-contributor-signature
 *     of the request body; not revoked (keys.ts);                    403 contributor-key-revoked
 *     then that key's token bucket                                   429 rate-limited
 *   3 no personal or machine identifier anywhere                     422 forbidden-field
 *   4 consent: community-opt-in, CDLA-Permissive-2.0, known text     422 consent-* / licence-not-accepted / ...
 *   5 schema version accepted; not a profiled session                422 unsupported-schema-version / profiled-session
 *   6 kit: signed release in the allow-list, signature verifies      422 unknown-kit-build / bad-kit-signature
 *   7 allow-list parse of metadata and payload                       422 invalid-capture
 *   8 consistency checks (check-capture.mjs): fail rejects,          422 consistency-check-failed
 *     warn is stored with a flag
 *   9 replay: an identical measured payload is stored but flagged
 *
 * The global token bucket is taken by the HTTP layer before the body is read. A store holding
 * `maxStoredSubmissions` raw submissions refuses more (503 store-full) until review or retention makes room.
 */
import { createPublicKey, verify } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkConsent,
  DEFAULT_ACCEPTED_SCHEMA_VERSIONS,
  findForbidden,
  parseUpload,
  sanitiseCapture,
} from './capture.js';
import { groupOf } from './group.js';
import type { ContributorKeyRegistry } from './keys.js';
import type { RateLimiter } from './ratelimit.js';
import type { KitReleaseAllowList } from './releases.js';
import type { SubmissionMeta, SubmissionStore } from './store.js';
import {
  type Clock,
  isoDate,
  isRecord,
  payloadSha256,
  randomHex,
  randomToken,
  sha256Hex,
  systemClock,
} from './util.js';

export interface CheckOutcome {
  verdict: 'pass' | 'warn' | 'fail';
  checks: { id: string; status: string; reasons: string[] }[];
}
/** Consistency checker: check-capture.mjs checkCapture, or a stand-in in tests. */
export type ConsistencyChecker = (capture: Record<string, unknown>) => CheckOutcome | Promise<CheckOutcome>;

/**
 * Loads tools/collectors/gpu-dataset/check-capture.mjs as a library (it brings its own ajv from tools/collectors).
 * The corpus is empty: replays are detected against the submission store instead.
 */
export async function loadCheckCaptureChecker(root: string, recordsDir?: string): Promise<ConsistencyChecker> {
  const url = pathToFileURL(join(root, 'tools', 'collectors', 'gpu-dataset', 'check-capture.mjs')).href;
  const mod = (await import(url)) as {
    loadCheckContext: (o: Record<string, unknown>) => unknown;
    checkCapture: (cap: unknown, ctx: unknown) => CheckOutcome;
  };
  const ctx = mod.loadCheckContext({
    root,
    corpusDirs: [],
    recordsDir: recordsDir ?? join(root, 'research', 'gpu-dataset', 'records'),
  });
  return (cap) => mod.checkCapture(cap, ctx);
}

export interface IngestOptions {
  store: SubmissionStore;
  releases: KitReleaseAllowList;
  consentTextVersions: Iterable<string>;
  acceptedSchemaVersions?: Iterable<string>;
  consistency?: ConsistencyChecker;
  rateLimiter?: RateLimiter;
  /** Revoked contributor keys; uploads signed with one are refused. */
  keys?: ContributorKeyRegistry;
  /** Most raw submissions kept at once (disk guard); default {@link DEFAULT_MAX_STORED_SUBMISSIONS}. */
  maxStoredSubmissions?: number;
  clock?: Clock;
}

export const DEFAULT_MAX_STORED_SUBMISSIONS = 100_000;

export interface ContributorProof {
  /** base64url raw Ed25519 public key (32 bytes). */
  key: string;
  /** base64url Ed25519 signature (64 bytes) of the exact request body. */
  signature: string;
}

export type IngestResult =
  | {
      ok: true;
      status: 201;
      submissionId: string;
      deletionToken: string;
      receivedDate: string;
      state: 'pending';
      flags: string[];
      checks: SubmissionMeta['checks'];
    }
  | { ok: false; status: FailStatus; error: string; reasons: string[] };

type FailStatus = 400 | 403 | 422 | 429 | 503;

const fail = (status: FailStatus, error: string, reasons: string[]): IngestResult => ({
  ok: false,
  status,
  error,
  reasons,
});

/** `ck-` + the first 32 hex of SHA-256 over the raw public key: groups a contributor's uploads, never names them. */
export const contributorIdOf = (rawKey: Buffer): string => `ck-${sha256Hex(rawKey).slice(0, 32)}`;

export function verifyContributor(
  proof: ContributorProof,
  body: Buffer,
): { ok: true; id: string } | { ok: false; reason: string } {
  const raw = Buffer.from(proof.key, 'base64url');
  const sig = Buffer.from(proof.signature, 'base64url');
  if (raw.length !== 32) return { ok: false, reason: 'contributor key is not a 32-byte Ed25519 public key' };
  if (sig.length !== 64) return { ok: false, reason: 'contributor signature is not 64 bytes' };
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
    if (!verify(null, body, key, sig))
      return { ok: false, reason: 'contributor signature does not verify over the body' };
  } catch {
    return { ok: false, reason: 'contributor key is not a valid Ed25519 public key' };
  }
  return { ok: true, id: contributorIdOf(raw) };
}

export class Ingestor {
  private readonly consentTextVersions: Set<string>;
  private readonly schemaVersions: Set<string>;
  private readonly clock: Clock;

  constructor(readonly opts: IngestOptions) {
    this.consentTextVersions = new Set(opts.consentTextVersions);
    this.schemaVersions = new Set(opts.acceptedSchemaVersions ?? DEFAULT_ACCEPTED_SCHEMA_VERSIONS);
    this.clock = opts.clock ?? systemClock;
  }

  async ingest(body: Buffer, proof?: ContributorProof): Promise<IngestResult> {
    let doc: unknown;
    try {
      doc = JSON.parse(body.toString('utf8'));
    } catch {
      return fail(400, 'invalid-json', ['the body is not JSON']);
    }
    if (!isRecord(doc)) return fail(400, 'invalid-json', ['the body is not a JSON object']);

    let contributor: string | null = null;
    if (proof) {
      const v = verifyContributor(proof, body);
      if (!v.ok) return fail(400, 'bad-contributor-signature', [v.reason]);
      contributor = v.id;
      if (this.opts.keys?.isRevoked(contributor)) {
        return fail(403, 'contributor-key-revoked', [
          'this contributor key was revoked; make a new one or submit without',
        ]);
      }
      if (this.opts.rateLimiter && !this.opts.rateLimiter.takeKey(contributor)) {
        return fail(429, 'rate-limited', ['too many submissions for this contributor key; try again later']);
      }
    }

    const forbidden = findForbidden(doc);
    if (forbidden.length)
      return fail(
        422,
        'forbidden-field',
        forbidden.map((f) => `${f.path || '/'}: ${f.reason}`),
      );

    const consent = checkConsent(doc, this.consentTextVersions);
    if (!consent.ok) return fail(422, consent.code, [consent.reason]);

    if (typeof doc.schemaVersion !== 'string' || !this.schemaVersions.has(doc.schemaVersion)) {
      return fail(422, 'unsupported-schema-version', [
        `schemaVersion ${JSON.stringify(doc.schemaVersion ?? null)}; accepted: ${[...this.schemaVersions].join(', ')}`,
      ]);
    }
    if (isRecord(doc.metadata) && doc.metadata.profile !== undefined) {
      return fail(422, 'profiled-session', [
        'metadata.profile: a session launched with an devicelab profile reports the profile, not the hardware',
      ]);
    }

    const parsed = parseUpload(doc);
    if (!parsed.ok) {
      // A missing or malformed kit block is reported as an unknown build so the kit gate reads the same either way.
      if (parsed.reasons.some((r) => r.startsWith('/kit')))
        return fail(
          422,
          'unknown-kit-build',
          parsed.reasons.filter((r) => r.startsWith('/kit')),
        );
      return fail(422, 'invalid-capture', parsed.reasons);
    }
    const upload = parsed.upload;
    if (!upload.kit.signed)
      return fail(422, 'unknown-kit-build', ['kit.signed is false: only signed kit releases are accepted']);
    const kit = this.opts.releases.check(upload.kit);
    if (!kit.ok) return fail(422, kit.code, [kit.reason]);

    const max = this.opts.maxStoredSubmissions ?? DEFAULT_MAX_STORED_SUBMISSIONS;
    if (this.opts.store.count() >= max) {
      return fail(503, 'store-full', ['the service is not taking submissions right now; try again later']);
    }

    const receivedDate = isoDate(this.clock());
    const submissionId = `sub-${randomHex(16)}`;
    const capture = sanitiseCapture({ upload, consent: consent.consent, submissionId, receivedDate });

    const flags: string[] = [];
    let checks: SubmissionMeta['checks'] = { verdict: 'skipped', warnings: [] };
    if (this.opts.consistency) {
      let outcome: CheckOutcome;
      try {
        outcome = await this.opts.consistency(capture);
      } catch (e) {
        outcome = {
          verdict: 'fail',
          checks: [{ id: 'checker', status: 'fail', reasons: [`fail: checker error (${(e as Error).message})`] }],
        };
      }
      const reasonsOf = (status: string) =>
        outcome.checks
          .filter((c) => c.status === status)
          .flatMap((c) => c.reasons.filter((r) => r.startsWith(status)).map((r) => `${c.id}: ${r}`));
      if (outcome.verdict === 'fail') return fail(422, 'consistency-check-failed', reasonsOf('fail').slice(0, 20));
      checks = { verdict: outcome.verdict, warnings: reasonsOf('warn').slice(0, 20) };
      if (outcome.verdict === 'warn') flags.push('consistency-warn');
    }

    const payload = payloadSha256(capture);
    const earlier = this.opts.store.findPayload(payload);
    if (earlier) flags.push('replay');
    if (contributor && this.opts.rateLimiter?.isBursting(contributor)) flags.push('burst-key');

    const deletionToken = randomToken();
    const meta: SubmissionMeta = {
      id: submissionId,
      receivedDate,
      contributor,
      payloadSha256: payload,
      deletionTokenSha256: sha256Hex(deletionToken),
      flags,
      checks,
      group: groupOf(capture),
    };
    this.opts.store.add(meta, capture);
    return { ok: true, status: 201, submissionId, deletionToken, receivedDate, state: 'pending', flags, checks };
  }
}
