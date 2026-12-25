import { execFileSync } from 'node:child_process';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLabPki, findOpenssl, isLabName, type LabPki } from '../src/index.js';

describe('lab PKI', () => {
  let pki: LabPki;
  beforeAll(() => {
    pki = createLabPki();
  });
  afterAll(() => pki?.dispose());

  it('creates a CA limited to lab.test and loopback', () => {
    expect(pki.caCert.ca).toBe(true);
    expect(pki.caCert.subject).toMatch(/devicelab netlab test CA/);
    expect(pki.caCert.checkIssued(pki.caCert)).toBe(true);
    expect(pki.caCert.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
  });

  it('issues leaves for lab names and loopback that chain to the CA', () => {
    const leaf = pki.issueLeaf(['a.lab.test', '*.lab.test', '127.0.0.1']);
    const cert = new X509Certificate(leaf.certPem);
    expect(cert.ca).toBe(false);
    expect(cert.checkIssued(pki.caCert)).toBe(true);
    expect(cert.verify(pki.caCert.publicKey)).toBe(true);
    expect(cert.checkHost('a.lab.test')).toBe('a.lab.test');
    expect(cert.checkHost('b.lab.test')).toBe('*.lab.test');
    expect(cert.checkHost('example.com')).toBeUndefined();
    expect(cert.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(cert.checkPrivateKey(createPrivateKey(leaf.keyPem))).toBe(true);
    expect(cert.keyUsage).toContain('1.3.6.1.5.5.7.3.1');
  });

  it('refuses names outside the lab', () => {
    expect(() => pki.issueLeaf(['example.com'])).toThrow(/refusing/);
    expect(() => pki.issueLeaf(['lab.test.example.com'])).toThrow(/refusing/);
    expect(() => pki.issueLeaf(['10.0.0.1'])).toThrow(/refusing/);
    expect(() => pki.issueLeaf([])).toThrow();
    expect(isLabName('x.y.lab.test')).toBe(true);
    expect(isLabName('xlab.test')).toBe(false);
    expect(isLabName('::1')).toBe(true);
  });

  it('issues leaves with explicit dates, client usage and from the untrusted second CA', () => {
    const day = 24 * 60 * 60 * 1000;
    const notBefore = new Date(Date.now() - 10 * day);
    const notAfter = new Date(Date.now() - day);
    const expired = new X509Certificate(pki.issueLeaf(['old.lab.test'], { notBefore, notAfter }).certPem);
    expect(Math.abs(new Date(expired.validTo).getTime() - notAfter.getTime())).toBeLessThan(1000);
    expect(Math.abs(new Date(expired.validFrom).getTime() - notBefore.getTime())).toBeLessThan(1000);

    const client = new X509Certificate(pki.issueLeaf(['client.lab.test'], { usage: 'client' }).certPem);
    expect(client.keyUsage).toEqual(['1.3.6.1.5.5.7.3.2']);

    const stray = pki.issueLeaf(['stray.lab.test'], { issuer: 'untrusted' });
    const untrustedCa = new X509Certificate(pki.untrustedCaCertPem());
    expect(stray.issuerCertPem).toBe(pki.untrustedCaCertPem());
    expect(untrustedCa.subject).toMatch(/untrusted test CA/);
    expect(untrustedCa.fingerprint256).not.toBe(pki.caCert.fingerprint256);
    const strayCert = new X509Certificate(stray.certPem);
    expect(strayCert.checkIssued(untrustedCa)).toBe(true);
    expect(strayCert.checkIssued(pki.caCert)).toBe(false);
    // The second CA carries the same name constraints, and issueLeaf still refuses real names.
    for (const ca of [pki.caCertPem, pki.untrustedCaCertPem()]) {
      const text = execFileSync(findOpenssl(), ['x509', '-noout', '-ext', 'nameConstraints'], { input: ca }).toString();
      expect(text).toMatch(/critical/);
      expect(text).toMatch(/DNS:lab\.test/);
      expect(text).toMatch(/IP:127\.0\.0\.0\/255\.0\.0\.0/);
    }
    expect(() => pki.issueLeaf(['example.com'], { issuer: 'untrusted' })).toThrow(/refusing/);
  });

  it('keeps keys in the session temp dir and removes it on dispose', () => {
    const other = createLabPki();
    other.issueLeaf(['k.lab.test']);
    const files = readdirSync(other.dir);
    expect(files.filter((f) => f.endsWith('.key')).sort()).toEqual(['ca.key', 'leaf1.key']);
    other.issueLeaf(['u.lab.test'], { issuer: 'untrusted' });
    expect(
      readdirSync(other.dir)
        .filter((f) => f.endsWith('.key'))
        .sort(),
    ).toEqual(['ca.key', 'leaf1.key', 'leaf2.key', 'untrusted-ca.key']);
    other.dispose();
    expect(existsSync(other.dir)).toBe(false);
    expect(() => other.issueLeaf(['k.lab.test'])).toThrow(/disposed/);
  });
});
