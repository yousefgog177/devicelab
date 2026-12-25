/**
 * minisign signature verification with node:crypto only (phase0-plan.md section 5.4 item 1; owner decision 8.1:
 * capture-kit releases are signed with minisign, the release key is held by the owner).
 *
 * Formats (https://jedisct1.github.io/minisign/):
 *
 *   public key   line 1 "untrusted comment: ...", line 2 base64("Ed" || key id[8] || Ed25519 public key[32])
 *   signature    line 1 "untrusted comment: ..."
 *                line 2 base64(alg[2] || key id[8] || signature[64])   alg "ED": signature over BLAKE2b-512(message)
 *                                                                      alg "Ed": signature over the message (legacy)
 *                line 3 "trusted comment: <text>"
 *                line 4 base64(global signature[64])                  Ed25519 over signature[64] || <text>
 *
 * Only verification is needed in production. {@link generateTestKeyPair} and {@link signForTest} exist so tests can
 * produce real minisign-format signatures with a throwaway key; they never read or write a key file.
 */
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';

export class MinisignError extends Error {
  override readonly name = 'MinisignError';
}

export interface MinisignPublicKey {
  /** Key id, 8 bytes, as lower-case hex of the bytes in file order. */
  keyId: string;
  key: KeyObject;
  raw: Buffer;
}

export interface MinisignSignature {
  algorithm: 'ED' | 'Ed';
  keyId: string;
  signature: Buffer;
  trustedComment: string;
  globalSignature: Buffer;
}

const UNTRUSTED = 'untrusted comment:';
const TRUSTED = 'trusted comment: ';

function b64(line: string | undefined, what: string): Buffer {
  if (line === undefined || !/^[A-Za-z0-9+/]+={0,2}$/.test(line.trim())) throw new MinisignError(`${what}: not base64`);
  return Buffer.from(line.trim(), 'base64');
}

function lines(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
}

function ed25519PublicKey(raw: Buffer): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
}

/** Parses a minisign public key: the two-line .pub file, or its base64 line alone. */
export function parsePublicKey(text: string): MinisignPublicKey {
  const ls = lines(text);
  const line = ls[0]?.startsWith(UNTRUSTED) ? ls[1] : ls[0];
  const bin = b64(line, 'public key');
  if (bin.length !== 42) throw new MinisignError(`public key: expected 42 bytes, got ${bin.length}`);
  if (bin.subarray(0, 2).toString('latin1') !== 'Ed') throw new MinisignError('public key: algorithm is not Ed25519');
  const raw = Buffer.from(bin.subarray(10, 42));
  return { keyId: bin.subarray(2, 10).toString('hex'), raw, key: ed25519PublicKey(raw) };
}

/** Parses a .minisig document (four lines). */
export function parseSignature(text: string): MinisignSignature {
  const ls = lines(text);
  if (ls.length !== 4) throw new MinisignError(`signature: expected 4 lines, got ${ls.length}`);
  if (!ls[0]?.startsWith(UNTRUSTED)) throw new MinisignError('signature: line 1 is not an untrusted comment');
  if (!ls[2]?.startsWith(TRUSTED)) throw new MinisignError('signature: line 3 is not a trusted comment');
  const bin = b64(ls[1], 'signature');
  if (bin.length !== 74) throw new MinisignError(`signature: expected 74 bytes, got ${bin.length}`);
  const alg = bin.subarray(0, 2).toString('latin1');
  if (alg !== 'ED' && alg !== 'Ed') throw new MinisignError(`signature: unknown algorithm "${alg}"`);
  const globalSignature = b64(ls[3], 'global signature');
  if (globalSignature.length !== 64) throw new MinisignError('global signature: expected 64 bytes');
  return {
    algorithm: alg,
    keyId: bin.subarray(2, 10).toString('hex'),
    signature: Buffer.from(bin.subarray(10, 74)),
    trustedComment: (ls[2] as string).slice(TRUSTED.length),
    globalSignature,
  };
}

const blake2b512 = (m: Buffer): Buffer => createHash('blake2b512').update(m).digest();

export interface VerifyResult {
  ok: boolean;
  reason?: string;
  trustedComment?: string;
}

/** Verifies a minisign signature of `message` (bytes) with `publicKey`. Never throws on bad input. */
export function verifyMinisign(
  publicKey: MinisignPublicKey,
  message: Buffer | string,
  signatureText: string,
): VerifyResult {
  let sig: MinisignSignature;
  try {
    sig = parseSignature(signatureText);
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
  if (sig.keyId !== publicKey.keyId)
    return { ok: false, reason: `signed by key ${sig.keyId}, trusted key is ${publicKey.keyId}` };
  const msg = typeof message === 'string' ? Buffer.from(message, 'utf8') : message;
  const signed = sig.algorithm === 'ED' ? blake2b512(msg) : msg;
  if (!verify(null, signed, publicKey.key, sig.signature)) return { ok: false, reason: 'signature does not verify' };
  const global = Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, 'utf8')]);
  if (!verify(null, global, publicKey.key, sig.globalSignature)) {
    return { ok: false, reason: 'trusted comment signature does not verify' };
  }
  return { ok: true, trustedComment: sig.trustedComment };
}

// ---------------------------------------------------------------------------------------------------------------
// Test helpers: throwaway keys only
// ---------------------------------------------------------------------------------------------------------------

export interface TestKeyPair {
  /** minisign-format public key file text. */
  publicKeyText: string;
  keyId: string;
  privateKey: KeyObject;
}

/** A fresh in-memory Ed25519 key in minisign layout. For tests: the private key is never written anywhere. */
export function generateTestKeyPair(): TestKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.from(jwk.x as string, 'base64url');
  const keyId = randomBytes(8);
  const bin = Buffer.concat([Buffer.from('Ed', 'latin1'), keyId, raw]);
  const shown = Buffer.from(keyId).reverse().toString('hex').toUpperCase();
  return {
    publicKeyText: `untrusted comment: minisign public key ${shown} (THROWAWAY TEST KEY)\n${bin.toString('base64')}\n`,
    keyId: keyId.toString('hex'),
    privateKey,
  };
}

/** Signs `message` in minisign format (prehashed "ED" by default, as minisign >= 0.10 does). Test use only. */
export function signForTest(
  key: Pick<TestKeyPair, 'keyId' | 'privateKey'>,
  message: Buffer | string,
  trustedComment = 'devicelab capture-kit release (test)',
  algorithm: 'ED' | 'Ed' = 'ED',
): string {
  const msg = typeof message === 'string' ? Buffer.from(message, 'utf8') : message;
  const signature = sign(null, algorithm === 'ED' ? blake2b512(msg) : msg, key.privateKey);
  const global = sign(null, Buffer.concat([signature, Buffer.from(trustedComment, 'utf8')]), key.privateKey);
  const line2 = Buffer.concat([Buffer.from(algorithm, 'latin1'), Buffer.from(key.keyId, 'hex'), signature]).toString(
    'base64',
  );
  return `untrusted comment: signature from minisign secret key\n${line2}\n${TRUSTED}${trustedComment}\n${global.toString('base64')}\n`;
}
