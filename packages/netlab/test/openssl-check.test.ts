/** The OpenSSL check `devicelab doctor` runs (src/openssl-check.ts), with a fake `openssl version`. */
import { describe, expect, it } from 'vitest';
import { checkOpenssl, OPENSSL_MIN_VERSION, parseOpensslVersion } from '../src/index.js';

const answer = (text: string) => async () => text;

describe('checkOpenssl', () => {
  it('parses OpenSSL version lines and rejects other libraries', () => {
    expect(parseOpensslVersion('OpenSSL 3.5.6 7 Apr 2026 (Library: OpenSSL 3.5.6 7 Apr 2026)\n')).toEqual([3, 5, 6]);
    expect(parseOpensslVersion('LibreSSL 3.3.6')).toBeUndefined();
    expect(OPENSSL_MIN_VERSION).toEqual([3, 4]);
  });
  it('ok at 3.4 and later', async () => {
    const r = await checkOpenssl({ openssl: '/usr/bin/openssl', run: answer('OpenSSL 3.4.0 22 Oct 2024') });
    expect(r).toMatchObject({ status: 'ok', version: '3.4.0', supported: true, path: '/usr/bin/openssl' });
    expect((await checkOpenssl({ openssl: 'o', run: answer('OpenSSL 4.0.1 1 Jan 2027') })).supported).toBe(true);
  });
  it('warns for older OpenSSL, LibreSSL and a missing binary, with a fix', async () => {
    const old = await checkOpenssl({ openssl: 'o', run: answer('OpenSSL 3.0.13 30 Jan 2024') });
    expect(old).toMatchObject({ status: 'warn', supported: false, version: '3.0.13' });
    expect(old.summary).toContain('not-yet-valid');
    const libre = await checkOpenssl({ openssl: 'o', run: answer('LibreSSL 3.3.6') });
    expect(libre).toMatchObject({ status: 'warn', supported: false });
    const gone = await checkOpenssl({
      openssl: 'o',
      run: async () => {
        throw Object.assign(new Error('spawn o ENOENT'), { code: 'ENOENT' });
      },
    });
    expect(gone).toMatchObject({ status: 'warn', supported: false });
    expect(gone.summary).toContain('ENOENT');
    expect(gone.fix).toContain('NETLAB_OPENSSL');
  });
});
