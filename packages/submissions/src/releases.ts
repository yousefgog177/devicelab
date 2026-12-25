/**
 * Allow-list of signed capture-kit releases (phase0-plan.md section 5.4 item 1).
 *
 * A release is accepted only when its minisign signature of `buildSha256` verifies with the trusted public key. The
 * signed message is the 64 lower-case hex characters of the build hash; a trailing LF is also accepted, because
 * `echo <hash> > build.sha256 && minisign -Sm build.sha256` signs the hash with a newline.
 *
 *   kit-releases.json  { "releases": [ { "version": "0.2.1", "buildSha256": "<hex>", "minisig": "<.minisig text>" } ] }
 *
 * Releases whose signature does not verify are kept apart (`invalid`), so a submission naming them is rejected as
 * carrying a bad signature rather than an unknown build.
 */
import { readFileSync } from 'node:fs';
import { type MinisignPublicKey, parsePublicKey, verifyMinisign } from './minisign.js';

export interface KitReleaseInput {
  version: string;
  buildSha256: string;
  minisig: string;
}

export interface KitRelease {
  version: string;
  buildSha256: string;
  trustedComment: string;
}

const HASH = /^[0-9a-f]{64}$/;

/** Verifies a detached minisign signature over a build hash (with or without a trailing LF). */
export function verifyBuildSignature(key: MinisignPublicKey, buildSha256: string, minisig: string) {
  const first = verifyMinisign(key, buildSha256, minisig);
  if (first.ok) return first;
  const second = verifyMinisign(key, `${buildSha256}\n`, minisig);
  return second.ok ? second : first;
}

export class KitReleaseAllowList {
  readonly accepted = new Map<string, KitRelease>();
  readonly invalid = new Map<string, { version: string; reason: string }>();

  constructor(
    readonly publicKey: MinisignPublicKey,
    releases: readonly KitReleaseInput[],
  ) {
    for (const r of releases) {
      const hash = String(r.buildSha256 ?? '').toLowerCase();
      if (!HASH.test(hash)) {
        this.invalid.set(hash, { version: r.version, reason: 'buildSha256 is not 64 hex characters' });
        continue;
      }
      const v = verifyBuildSignature(publicKey, hash, String(r.minisig ?? ''));
      if (v.ok)
        this.accepted.set(hash, { version: r.version, buildSha256: hash, trustedComment: v.trustedComment ?? '' });
      else this.invalid.set(hash, { version: r.version, reason: v.reason ?? 'signature does not verify' });
    }
  }

  static fromFiles(publicKeyFile: string, releasesFile: string): KitReleaseAllowList {
    const key = parsePublicKey(readFileSync(publicKeyFile, 'utf8'));
    const doc = JSON.parse(readFileSync(releasesFile, 'utf8')) as { releases?: KitReleaseInput[] };
    return new KitReleaseAllowList(key, doc.releases ?? []);
  }

  /** The verdict for a submission's kit block. */
  check(kit: {
    version: string;
    buildSha256: string;
    signature?: string | undefined;
  }):
    | { ok: true; release: KitRelease }
    | { ok: false; code: 'unknown-kit-build' | 'bad-kit-signature'; reason: string } {
    const hash = kit.buildSha256.toLowerCase();
    const bad = this.invalid.get(hash);
    if (bad)
      return {
        ok: false,
        code: 'bad-kit-signature',
        reason: `release ${bad.version} (${hash.slice(0, 12)}): ${bad.reason}`,
      };
    const release = this.accepted.get(hash);
    if (!release)
      return { ok: false, code: 'unknown-kit-build', reason: `kit build ${hash.slice(0, 12)} is not a signed release` };
    if (release.version !== kit.version) {
      return {
        ok: false,
        code: 'unknown-kit-build',
        reason: `kit build ${hash.slice(0, 12)} is release ${release.version}, not ${kit.version}`,
      };
    }
    if (kit.signature !== undefined) {
      const v = verifyBuildSignature(this.publicKey, hash, kit.signature);
      if (!v.ok) return { ok: false, code: 'bad-kit-signature', reason: `kit.signature: ${v.reason}` };
    }
    return { ok: true, release };
  }

  /** Public list for the hosted page: version and hash of every accepted release. */
  list(): KitRelease[] {
    return [...this.accepted.values()].sort((a, b) => a.version.localeCompare(b.version));
  }
}
