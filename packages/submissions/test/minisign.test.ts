import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  generateTestKeyPair,
  parsePublicKey,
  signForTest,
  verifyBuildSignature,
  verifyMinisign,
} from '../src/index.js';
import { ROOT, tmpData } from './helpers.js';

const HASH = '1f3bf9d74406ca38fe1dffec6c5246b78ee91b3a1a1285d5427aafb8e726c577';

describe('minisign verification', () => {
  it('verifies prehashed (ED) and legacy (Ed) signatures and their trusted comments', () => {
    const k = generateTestKeyPair();
    const pub = parsePublicKey(k.publicKeyText);
    expect(pub.keyId).toBe(k.keyId);
    const ed = verifyMinisign(pub, HASH, signForTest(k, HASH, 'kit 0.2.1'));
    expect(ed).toEqual({ ok: true, trustedComment: 'kit 0.2.1' });
    expect(verifyMinisign(pub, HASH, signForTest(k, HASH, 'legacy', 'Ed')).ok).toBe(true);
  });

  it('rejects another message, another key and an edited trusted comment', () => {
    const k = generateTestKeyPair();
    const pub = parsePublicKey(k.publicKeyText);
    const sig = signForTest(k, HASH);
    expect(verifyMinisign(pub, HASH.replace('1f', '2f'), sig).ok).toBe(false);
    expect(verifyMinisign(parsePublicKey(generateTestKeyPair().publicKeyText), HASH, sig).reason).toMatch(
      /signed by key/,
    );
    const lines = sig.split('\n');
    lines[2] = 'trusted comment: edited';
    expect(verifyMinisign(pub, HASH, lines.join('\n')).reason).toMatch(/trusted comment/);
    expect(verifyMinisign(pub, HASH, 'garbage').ok).toBe(false);
  });

  it('accepts a signature of the hash with a trailing newline (echo > file && minisign -Sm file)', () => {
    const k = generateTestKeyPair();
    expect(verifyBuildSignature(parsePublicKey(k.publicKeyText), HASH, signForTest(k, `${HASH}\n`)).ok).toBe(true);
  });

  it('verifies output of the throwaway-key script', () => {
    const dir = tmpData();
    const script = path.join(ROOT, 'packages', 'submissions', 'scripts', 'minisign-test-key.mjs');
    execFileSync(process.execPath, [script, 'keygen', dir]);
    const sig = execFileSync(
      process.execPath,
      [script, 'sign', path.join(dir, 'test-key.json'), HASH, 'devicelab capture-kit 0.1.0 (test)'],
      { encoding: 'utf8' },
    );
    const pub = parsePublicKey(readFileSync(path.join(dir, 'test.pub'), 'utf8'));
    expect(verifyMinisign(pub, HASH, sig)).toEqual({ ok: true, trustedComment: 'devicelab capture-kit 0.1.0 (test)' });
  });
});
