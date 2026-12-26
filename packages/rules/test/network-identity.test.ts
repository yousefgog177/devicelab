import { describe, expect, it } from 'vitest';
import { greaseBrand, isHostName, isIpLiteral, researchData } from '../src/index.js';
import { outcome, variant } from './fixtures.js';

describe('net.knob-exists', () => {
  const RULE = 'net.knob-exists';
  it('passes HTTP/2 off and QUIC forced in Edge (switch and policy)', () => {
    const p = variant((d) => {
      d.network = { protocols: { http2: false, http3: 'force' } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails HTTP/2 off in Safari (no Safari HTTP/2 toggle) and fixes it to the default', () => {
    const p = variant((d) => {
      d.browser = { name: 'safari', version: '27.3' };
      d.os = { name: 'macos', version: '26' };
      d.network = { protocols: { http2: false, http3: 'auto', forceQuicOn: [] } };
    });
    const o = outcome(RULE, p);
    expect(o.violations).toHaveLength(1);
    expect(o.violations[0]?.fix).toEqual({ 'network.protocols.http2': true });
  });
});

describe('net.force-quic-https', () => {
  const RULE = 'net.force-quic-https';
  it('passes host:port pairs', () => {
    const p = variant((d) => {
      d.network = { protocols: { http3: 'auto', forceQuicOn: ['example.test:443'] } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a port above 65535, and forcing QUIC while QUIC is off', () => {
    const p = variant((d) => {
      d.network = { protocols: { http3: 'off', forceQuicOn: ['example.test:70000'] } };
    });
    const o = outcome(RULE, p);
    expect(o.violations.map((v) => v.paths[0])).toEqual([
      'network.protocols.forceQuicOn.0',
      'network.protocols.forceQuicOn',
    ]);
  });
});

describe('net.suites-configurable', () => {
  const RULE = 'net.suites-configurable';
  it('passes Firefox security.ssl3 suite names, with or without the prefix', () => {
    const p = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
      d.network = { tls: { cipherSuites: { disable: ['rsa_aes_128_sha', 'security.ssl3.rsa_aes_256_sha'] } } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a suite Firefox has no preference for, and any suite in Edge', () => {
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
      d.network = { tls: { cipherSuites: { disable: ['rsa_rc4_128_md5'] } } };
    });
    expect(outcome(RULE, firefox).violations[0]?.paths).toEqual(['network.tls.cipherSuites.disable.0']);
    const edge = variant((d) => {
      d.network = { tls: { cipherSuites: { disable: ['TLS_RSA_WITH_AES_128_CBC_SHA'] } } };
    });
    expect(outcome(RULE, edge).violations[0]?.fix).toEqual({ 'network.tls.cipherSuites': null });
  });
});

describe('net.dns-map-valid', () => {
  const RULE = 'net.dns-map-valid';
  it('recognises host names and IP literals', () => {
    expect(isIpLiteral('127.0.0.1')).toBe(true);
    expect(isIpLiteral('::1')).toBe(true);
    expect(isIpLiteral('256.0.0.1')).toBe(false);
    expect(isIpLiteral('example.test')).toBe(false);
    expect(isHostName('api.example.test')).toBe(true);
    expect(isHostName('*.example.test')).toBe(true);
    expect(isHostName('https://example.test')).toBe(false);
    expect(isHostName('example.test:8443')).toBe(false);
  });

  it('passes host names mapped to IPv4 and IPv6 addresses', () => {
    const p = variant((d) => {
      d.network = { dns: { map: { 'example.test': '10.0.0.2', 'v6.example.test': '2001:db8::1' } } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a host with a port and a value that is not an address', () => {
    const p = variant((d) => {
      d.network = { dns: { map: { 'example.test:443': '10.0.0.2', 'b.test': 'c.test' } } };
    });
    expect(outcome(RULE, p).violations).toHaveLength(2);
  });
});

describe('net.doh-template', () => {
  const RULE = 'net.doh-template';
  it('passes an https URI template', () => {
    const p = variant((d) => {
      d.network = { dns: { dnsOverHttps: { template: 'https://dns.example.test/dns-query{?dns}' } } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails an http template; the mode strings are not templates', () => {
    const p = variant((d) => {
      d.network = { dns: { dnsOverHttps: { template: 'http://dns.example.test/dns-query' } } };
    });
    expect(outcome(RULE, p).status).toBe('failed');
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.network = { dns: { dnsOverHttps: 'secure' } };
        }),
      ).status,
    ).toBe('not-applicable');
  });
});

describe('net.treat-as-secure-format', () => {
  const RULE = 'net.treat-as-secure-format';
  it('passes serialised origins', () => {
    const p = variant((d) => {
      d.network = { trust: { treatAsSecure: ['http://a.test', 'http://b.test:8080'] } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails an entry with a path and fixes the list to origins', () => {
    const p = variant((d) => {
      d.network = { trust: { treatAsSecure: ['http://a.test/app/', 'http://b.test'] } };
    });
    const o = outcome(RULE, p);
    expect(o.violations[0]?.fix).toEqual({ 'network.trust.treatAsSecure': ['http://a.test', 'http://b.test'] });
  });

  it('fails a bare host without a fix', () => {
    const o = outcome(
      RULE,
      variant((d) => {
        d.network = { trust: { treatAsSecure: ['a.test'] } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toBeUndefined();
  });
});

describe('identity.ch-brands-match', () => {
  const RULE = 'identity.ch-brands-match';
  it('generates the GREASE brands research records for Chromium 159 and 161', () => {
    expect(greaseBrand(159, researchData.platform.uaCh)).toEqual({ brand: 'Not/A)Brand', version: '8' });
    expect(greaseBrand(161, researchData.platform.uaCh)).toEqual({ brand: 'Not;A=Brand', version: '24' });
  });

  it("passes Chrome 159's recorded brand list and full-version list", () => {
    const p = variant((d) => {
      d.browser = {
        name: 'chrome',
        version: '159.0.8154.112',
        userAgent: {
          clientHints: {
            brands: [
              { brand: 'Google Chrome', version: '159' },
              { brand: 'Not/A)Brand', version: '8' },
              { brand: 'Chromium', version: '159' },
            ],
            fullVersionList: [
              { brand: 'Google Chrome', version: '159.0.8154.112' },
              { brand: 'Not/A)Brand', version: '8.0.0.0' },
              { brand: 'Chromium', version: '159.0.8154.112' },
            ],
          },
        },
      };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it("fails Chromium 161's GREASE brand and a stale brand version on Edge 159", () => {
    const p = variant((d) => {
      d.browser.userAgent = {
        clientHints: {
          brands: [
            { brand: 'Microsoft Edge', version: '158' },
            { brand: 'Not;A=Brand', version: '24' },
            { brand: 'Chromium', version: '159' },
          ],
        },
      };
    });
    expect(outcome(RULE, p).violations.map((v) => v.paths[0])).toEqual([
      'browser.userAgent.clientHints.brands.0',
      'browser.userAgent.clientHints.brands.1',
    ]);
  });

  it('fails a list without a GREASE brand', () => {
    const p = variant((d) => {
      d.browser.userAgent = { clientHints: { brands: [{ brand: 'Microsoft Edge', version: '159' }] } };
    });
    expect(outcome(RULE, p).violations[0]?.message).toMatch(/no GREASE brand/);
  });
});

describe('identity.ua-matches-reduction', () => {
  const RULE = 'identity.ua-matches-reduction';
  const EDGE_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0';
  it('passes the reduced Edge 159 UA on Windows', () => {
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.browser.userAgent = { string: EDGE_UA };
        }),
      ).status,
    ).toBe('passed');
  });

  it('fails an unreduced Chrome token, a missing Edg token and a non-frozen platform token', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.4402.78 Safari/537.36';
    const o = outcome(
      RULE,
      variant((d) => {
        d.browser.userAgent = { string: ua };
      }),
    );
    expect(o.violations).toHaveLength(3);
  });

  it('does not apply to Firefox or to an unresolved version alias', () => {
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1', userAgent: { string: 'x' } };
    });
    expect(outcome(RULE, firefox).status).toBe('not-applicable');
    const alias = variant((d) => {
      d.browser = { name: 'chrome', version: 'stable', userAgent: { string: 'x' } };
    });
    expect(outcome(RULE, alias).status).toBe('not-applicable');
  });
});

describe('browser.channel-matches-version', () => {
  const RULE = 'browser.channel-matches-version';
  it('passes the alias channel and the pinned channel of an exact version', () => {
    const alias = variant((d) => {
      d.browser = { name: 'chrome', version: 'stable', channel: 'stable' };
    });
    expect(outcome(RULE, alias).status).toBe('passed');
    const beta = variant((d) => {
      d.browser = { name: 'chrome', version: '161.0.8219.4', channel: 'beta' };
    });
    expect(outcome(RULE, beta).status).toBe('passed');
  });

  it('fails a channel the alias or the pins contradict, and fixes it', () => {
    const alias = variant((d) => {
      d.browser = { name: 'edge', version: 'beta', channel: 'stable' };
    });
    expect(outcome(RULE, alias).violations[0]?.fix).toEqual({ 'browser.channel': 'beta' });
    const pinned = variant((d) => {
      d.browser = { name: 'edge', version: '159.0.4402.72', channel: 'beta' };
    });
    expect(outcome(RULE, pinned).violations[0]?.fix).toEqual({ 'browser.channel': 'stable' });
  });

  it('passes a version research does not pin', () => {
    expect(
      outcome(
        RULE,
        variant(() => {}),
      ).status,
    ).toBe('passed');
  });
});

describe('browser.engine-versions-consistent', () => {
  const RULE = 'browser.engine-versions-consistent';
  it('passes the ICU, CLDR and tzdata Edge 159 ships', () => {
    const p = variant((d) => {
      d.browser.engine = { icu: '78.2.0.0', cldr: '48', tzdata: '2026f' };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it("fails Firefox 162's ICU on Edge 159 and fixes it", () => {
    const p = variant((d) => {
      d.browser.engine = { icu: '78.3.0.0' };
    });
    expect(outcome(RULE, p).violations[0]?.fix).toEqual({ 'browser.engine.icu': '78.2.0.0' });
  });

  it('matches Brave by its own version and skips releases research does not cover', () => {
    const brave = variant((d) => {
      d.browser = { name: 'brave', version: '1.101.67', engine: { chromium: '159', tzdata: '2026a' } };
    });
    expect(outcome(RULE, brave).status).toBe('failed');
    const old = variant((d) => {
      d.browser = { name: 'chrome', version: '120.0.0.0', engine: { icu: '74.1' } };
    });
    expect(outcome(RULE, old).status).toBe('not-applicable');
  });
});

describe('os.distribution-linux-only', () => {
  const RULE = 'os.distribution-linux-only';
  it('passes Ubuntu on Linux', () => {
    const p = variant((d) => {
      d.os = { name: 'linux', version: '24.04', distribution: 'ubuntu' };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a distribution on Windows and removes it', () => {
    const p = variant((d) => {
      d.os.distribution = 'ubuntu';
    });
    expect(outcome(RULE, p).violations[0]?.fix).toEqual({ 'os.distribution': null });
  });
});

describe('display.screens-layout', () => {
  const RULE = 'display.screens-layout';
  const screen = (left: number, isPrimary: boolean) => ({
    left,
    top: 0,
    width: 1920,
    height: 1080,
    isPrimary,
    avail: { left, top: 0, width: 1920, height: 1032 },
  });
  it('passes two screens side by side with one primary', () => {
    const p = variant((d) => {
      if (d.display) d.display.screens = [screen(0, true), screen(1920, false)];
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails two primary screens and an available area outside its screen', () => {
    const p = variant((d) => {
      const second = { ...screen(1920, true), avail: { left: 0, top: 0, width: 1920, height: 1032 } };
      if (d.display) d.display.screens = [screen(0, true), second];
    });
    expect(outcome(RULE, p).violations.map((v) => v.paths[0])).toEqual([
      'display.screens.0.isPrimary',
      'display.screens.1.avail',
    ]);
  });

  it('does not apply to a screen count', () => {
    expect(
      outcome(
        RULE,
        variant(() => {}),
      ).status,
    ).toBe('not-applicable');
  });
});

describe('browser.alias-resolved', () => {
  const RULE = 'browser.alias-resolved';
  it('does not apply to an exact version or a major (what the resolver leaves after resolving an alias)', () => {
    expect(
      outcome(
        RULE,
        variant(() => {}),
      ).status,
    ).toBe('not-applicable');
    const major = variant((d) => {
      d.browser = { name: 'chrome', version: '159', channel: 'stable' };
    });
    expect(outcome(RULE, major).status).toBe('not-applicable');
  });

  it('warns about an alias research pins no version for', () => {
    const dev = variant((d) => {
      d.browser = { name: 'chrome', version: 'dev', channel: 'dev' };
    });
    const o = outcome(RULE, dev);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.severity).toBe('warning');
    expect(o.violations[0]?.paths).toEqual(['browser.version']);
    expect(o.violations[0]?.message).toContain('pins no chrome dev version');
  });

  it('names the pin when research pins one a profile cannot hold (Firefox beta)', () => {
    const beta = variant((d) => {
      d.browser = { name: 'firefox', version: 'beta', channel: 'beta' };
      d.os = { name: 'linux', version: '24.04' };
    });
    expect(outcome(RULE, beta).violations[0]?.message).toContain('pins firefox beta as 163.0b6');
  });

  it('names the pin the resolver does not carry (Safari stable)', () => {
    const safari = variant((d) => {
      d.browser = { name: 'safari', version: 'stable' };
      d.os = { name: 'macos', version: '26' };
    });
    expect(outcome(RULE, safari).violations[0]?.message).toContain('pins safari stable as 27.3');
  });
});
