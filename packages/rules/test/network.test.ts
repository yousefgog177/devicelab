import { describe, expect, it } from 'vitest';
import type { BrowserName, RulesProfile } from '../src/index.js';
import { consistentProfile, outcome, variant } from './fixtures.js';

type Tls = NonNullable<NonNullable<RulesProfile['network']>['tls']>;

/** The consistent example moved to another Chromium-family browser version with TLS settings. */
function chromeWith(version: string, tls: Tls, httpsRecords = true, name: BrowserName = 'chrome'): RulesProfile {
  return variant((d) => {
    d.browser = { name, version };
    d.network = { tls: { ...tls }, dns: { httpsRecords } };
  });
}

describe('TLS rules on the consistent example', () => {
  it('do not apply when no TLS knob is set', () => {
    for (const r of ['net.tls-min-le-max', 'net.tls-version-supported', 'net.pq-supported', 'net.ech-supported']) {
      expect(outcome(r, consistentProfile()).status, r).toBe('not-applicable');
    }
  });

  it('do not apply the Chrome policy ranges to Edge (own policy set, not bundled)', () => {
    expect(outcome('net.pq-supported', chromeWith('159', { postQuantumKeyAgreement: 'on' }, true, 'edge')).status).toBe(
      'not-applicable',
    );
  });
});

describe('net.tls-min-le-max', () => {
  it('passes min <= max and fails min > max', () => {
    expect(outcome('net.tls-min-le-max', chromeWith('70', { minVersion: '1.2', maxVersion: '1.3' })).status).toBe(
      'passed',
    );
    expect(outcome('net.tls-min-le-max', chromeWith('70', { minVersion: '1.3', maxVersion: '1.2' })).status).toBe(
      'failed',
    );
  });
});

describe('net.tls-version-supported (switches for TLS 1.2/1.3; D-007: no TLS version policy at Chromium 159)', () => {
  it('passes TLS 1.2 and 1.3 bounds on Chrome 159 (set with --ssl-version-min/max)', () => {
    expect(outcome('net.tls-version-supported', chromeWith('159.0.8154.112', { minVersion: '1.2' })).status).toBe(
      'passed',
    );
    expect(
      outcome('net.tls-version-supported', chromeWith('159.0.8154.112', { minVersion: '1.3', maxVersion: '1.3' }))
        .status,
    ).toBe('passed');
  });

  it('fails TLS 1.1 on Chrome 159, where only the out-of-support SSLVersionMin policy could set it', () => {
    const o = outcome('net.tls-version-supported', chromeWith('159.0.8154.112', { minVersion: '1.1' }));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/Chromium 159 has no SSLVersionMin policy \(supported 66-97\)/);
  });

  it('passes TLS 1.0 as minimum on Chrome 90 and fails it on Chrome 95 (value supported until 90)', () => {
    expect(outcome('net.tls-version-supported', chromeWith('90', { minVersion: '1.0' })).status).toBe('passed');
    const o = outcome('net.tls-version-supported', chromeWith('95', { minVersion: '1.0' }));
    expect(o.violations[0]?.message).toMatch(/SSLVersionMin=tls1 is accepted in Chromium 66-90, not 95/);
  });

  it('passes TLS 1.3 bounds through the switches where the policies never accepted them', () => {
    expect(outcome('net.tls-version-supported', chromeWith('90', { minVersion: '1.3' })).status).toBe('passed');
    expect(outcome('net.tls-version-supported', chromeWith('80', { maxVersion: '1.3' })).status).toBe('passed');
  });
});

describe('net.pq-supported (D-007: policy supported 116-146)', () => {
  it('passes on Chrome 130 and fails on Chrome 159', () => {
    expect(outcome('net.pq-supported', chromeWith('130', { postQuantumKeyAgreement: 'off' })).status).toBe('passed');
    const o = outcome('net.pq-supported', chromeWith('159', { postQuantumKeyAgreement: 'on' }));
    expect(o.violations[0]?.fix).toEqual({ 'network.tls.postQuantumKeyAgreement': 'default' });
  });

  it('does not apply to "default"', () => {
    expect(outcome('net.pq-supported', chromeWith('159', { postQuantumKeyAgreement: 'default' })).status).toBe(
      'not-applicable',
    );
  });
});

describe('net.ech-supported (policy from 105)', () => {
  it('passes on Chrome 159 and fails on Chrome 100', () => {
    expect(outcome('net.ech-supported', chromeWith('159', { encryptedClientHello: 'on' })).status).toBe('passed');
    expect(outcome('net.ech-supported', chromeWith('100', { encryptedClientHello: 'on' })).status).toBe('failed');
  });
});

describe('net.ech-needs-https-records', () => {
  it('passes ECH with HTTPS records and warns without them', () => {
    expect(outcome('net.ech-needs-https-records', chromeWith('159', { encryptedClientHello: 'on' })).status).toBe(
      'passed',
    );
    const o = outcome('net.ech-needs-https-records', chromeWith('159', { encryptedClientHello: 'on' }, false));
    expect(o).toMatchObject({ status: 'failed', severity: 'warning' });
  });
});
