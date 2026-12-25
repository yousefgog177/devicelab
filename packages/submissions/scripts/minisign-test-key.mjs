#!/usr/bin/env node
// THROWAWAY TEST KEYS ONLY. Makes a minisign-format Ed25519 public key and signs capture-kit build hashes in
// minisign's signature format, so the submission service's verifier can be exercised without the owner's release
// key. The secret key is written in this script's own JSON format (marked "test only"); real minisign secret keys
// are never read or written here. Release signing for production is done by the owner with minisign itself:
//   printf %s <buildSha256> > build.sha256 && minisign -Sm build.sha256 -t "devicelab capture-kit <version>"
//
//   node scripts/minisign-test-key.mjs keygen <out-dir>               -> <out-dir>/test.pub, <out-dir>/test-key.json
//   node scripts/minisign-test-key.mjs sign <test-key.json> <buildSha256> [trusted comment]   -> .minisig on stdout
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'keygen') {
  const dir = args[0] ?? '.';
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const keyId = randomBytes(8);
  const pub = `untrusted comment: minisign public key ${Buffer.from(keyId).reverse().toString('hex').toUpperCase()} (THROWAWAY TEST KEY)\n${Buffer.concat([Buffer.from('Ed'), keyId, raw]).toString('base64')}\n`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'test.pub'), pub);
  writeFileSync(
    path.join(dir, 'test-key.json'),
    `${JSON.stringify({ testOnly: true, keyId: keyId.toString('hex'), pkcs8Pem: privateKey.export({ format: 'pem', type: 'pkcs8' }) }, null, 2)}\n`,
  );
  console.log(`wrote ${path.join(dir, 'test.pub')} and ${path.join(dir, 'test-key.json')} (throwaway test key)`);
} else if (cmd === 'sign') {
  const [keyFile, hash, comment = 'devicelab capture-kit release (TEST SIGNATURE)'] = args;
  const k = JSON.parse(readFileSync(keyFile, 'utf8'));
  if (k.testOnly !== true) throw new Error('refusing: not a test key made by this script');
  if (!/^[0-9a-f]{64}$/.test(hash ?? '')) throw new Error('buildSha256 must be 64 lower-case hex characters');
  const key = createPrivateKey(k.pkcs8Pem);
  const sig = sign(null, createHash('blake2b512').update(Buffer.from(hash, 'utf8')).digest(), key);
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment, 'utf8')]), key);
  process.stdout.write(
    `untrusted comment: signature from minisign secret key\n${Buffer.concat([Buffer.from('ED'), Buffer.from(k.keyId, 'hex'), sig]).toString('base64')}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`,
  );
} else {
  console.error('usage: minisign-test-key.mjs keygen <out-dir> | sign <test-key.json> <buildSha256> [trusted comment]');
  process.exit(2);
}
