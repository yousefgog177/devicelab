import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emulateNetworkConditionsParams, shapingLink } from '../src/plan/chromium.js';
import { planLaunch } from '../src/plan/index.js';
import { startSession } from '../src/session/lifecycle.js';
import {
  effectiveTypeFor,
  type NetworkCheckTarget,
  type NetworkObservation,
  networkChecks,
  networkConfigFromPlan,
  predictHandshake,
} from '../src/session/network-check.js';
import type { FullProfile, LaunchPlan, PlanEntry } from '../src/types.js';
import { FakeLauncher } from './fake-browser.js';
import { readResearch, win11EdgeProfile, windowsHostOther } from './fixtures.js';

const switchesData = readResearch<{ records: { kind: string; switch?: string }[] }>('emulation/chromium-switches.json');
const switchNames = new Set(switchesData.records.filter((r) => r.kind === 'switch').map((r) => r.switch));

const plan = (network: NonNullable<FullProfile['network']>) =>
  planLaunch(win11EdgeProfile({ network }), { host: windowsHostOther });
const entry = (p: LaunchPlan, field: string): PlanEntry => {
  const e = p.entries.find((x) => x.field === field);
  if (!e) throw new Error(`no entry for ${field}`);
  return e;
};

describe('network section: launch mechanisms (Chromium family)', () => {
  it('TLS bounds go to --ssl-version-min / --ssl-version-max; Chromium defaults write nothing', () => {
    const p = plan({ tls: { minVersion: '1.3', maxVersion: '1.3' } });
    expect(p.args).toContain('--ssl-version-min=tls1.3');
    expect(p.args.some((a) => a.startsWith('--ssl-version-max'))).toBe(false);
    expect(entry(p, 'network.tls.minVersion')).toMatchObject({
      mechanism: 'switch',
      via: 'switch:--ssl-version-min',
      applied: 'tls1.3',
      expected: 'exact',
    });
    expect(entry(p, 'network.tls.maxVersion')).toMatchObject({ mechanism: 'browser-default', expected: 'exact' });
    const q = plan({ tls: { minVersion: '1.2', maxVersion: '1.2' } });
    expect(q.args).toContain('--ssl-version-max=tls1.2');
    expect(q.args.some((a) => a.startsWith('--ssl-version-min'))).toBe(false);
    expect(entry(q, 'network.tls.maxVersion')).toMatchObject({ via: 'switch:--ssl-version-max', applied: 'tls1.2' });
    expect(q.policies.map((x) => x.name)).not.toContain('SSLVersionMax');
    for (const s of [...p.switches, ...q.switches].filter((x) => x.kind !== 'gpu-workaround')) {
      expect(switchNames.has(s.name), s.name).toBe(true);
    }
  });

  it('HTTP/2 off is --disable-http2; HTTP/3 off is --disable-quic instead of the registry policy', () => {
    const p = plan({ protocols: { http2: false, http3: 'off' } });
    expect(p.args).toEqual(expect.arrayContaining(['--disable-http2', '--disable-quic']));
    expect(p.policies.map((x) => x.name)).not.toContain('QuicAllowed');
    expect(entry(p, 'network.protocols.http3')).toMatchObject({ via: 'switch:--disable-quic', expected: 'exact' });
    const f = plan({ protocols: { http3: 'force', forceQuicOn: ['app.test:443'] } });
    expect(f.args).toEqual(expect.arrayContaining(['--enable-quic', '--origin-to-force-quic-on=app.test:443']));
  });

  it('DNS map, proxy and treat-as-secure are per-launch switches; DoH stays a policy of the session user', () => {
    const p = plan({
      dns: { map: { 'a.lab.test': '127.0.0.1', 'b.lab.test': '127.0.0.2' }, dnsOverHttps: 'secure' },
      proxy: { server: 'http://127.0.0.1:3128', bypass: ['*.internal.test', '<local>'] },
      trust: { treatAsSecure: ['http://plain.lab.test:8080'] },
    });
    expect(p.args).toEqual(
      expect.arrayContaining([
        '--host-resolver-rules=MAP a.lab.test 127.0.0.1,MAP b.lab.test 127.0.0.2',
        '--proxy-server=http://127.0.0.1:3128',
        '--proxy-bypass-list=*.internal.test;<local>',
        '--unsafely-treat-insecure-origin-as-secure=http://plain.lab.test:8080',
      ]),
    );
    expect(entry(p, 'network.dns.dnsOverHttps')).toMatchObject({ mechanism: 'policy', via: 'policy:DnsOverHttpsMode' });
    expect(p.policies.find((x) => x.name === 'DnsOverHttpsMode')?.value).toBe('secure');
    const t = plan({ dns: { dnsOverHttps: { template: 'https://doh.lab.test/dns-query{?dns}' } } });
    expect(Object.fromEntries(t.policies.map((x) => [x.name, x.value]))).toMatchObject({
      DnsOverHttpsMode: 'secure',
      DnsOverHttpsTemplates: 'https://doh.lab.test/dns-query{?dns}',
    });
  });

  it('a shaping preset becomes Network.emulateNetworkConditions on every target, approximate with the reason', () => {
    const p = plan({ shaping: { preset: '3g' } });
    const cmd = p.cdp.find((c) => c.method === 'Network.emulateNetworkConditions');
    expect(cmd).toMatchObject({
      target: 'page',
      phase: 'launch',
      fields: ['network.shaping'],
      params: { offline: false, latency: 300, downloadThroughput: 200_000, uploadThroughput: 93_750 },
    });
    const e = entry(p, 'network.shaping');
    expect(e).toMatchObject({ mechanism: 'cdp', expected: 'approximate', reason: { code: 'mechanism-limited' } });
    expect(e.reason?.detail).toMatch(/jitterMs, loss have no CDP equivalent/);
    expect(p.warnings.filter((w) => w.includes('Network.emulateNetworkConditions'))).toEqual([]);
  });

  it('offline is exact; custom values merge over a preset; a schedule is reported not applied', () => {
    const off = plan({ shaping: { preset: 'offline' } });
    expect(off.cdp.find((c) => c.method === 'Network.emulateNetworkConditions')?.params).toMatchObject({
      offline: true,
    });
    expect(entry(off, 'network.shaping')).toMatchObject({ expected: 'exact' });
    expect(shapingLink({ preset: 'cable', custom: { rttMs: 120 } })).toEqual({
      offline: false,
      downKbps: 50_000,
      upKbps: 10_000,
      rttMs: 120,
    });
    expect(emulateNetworkConditionsParams({ offline: false, rttMs: 50 })).toEqual({
      offline: false,
      latency: 50,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    const s = plan({
      shaping: {
        preset: 'dsl',
        schedule: [
          { at: 0, preset: 'dsl' },
          { at: 5000, preset: 'offline' },
        ],
      },
    });
    expect(entry(s, 'network.shaping')).toMatchObject({ expected: 'approximate' });
    expect(entry(s, 'network.shaping').reason?.detail).not.toMatch(/no CDP equivalent/);
    expect(entry(s, 'network.shaping.schedule')).toMatchObject({
      expected: 'unsupported',
      reason: { code: 'not-applied' },
    });
  });
});

const obs = (o: Partial<NetworkObservation>): NetworkObservation => ({
  url: '',
  ok: true,
  netError: null,
  status: 200,
  protocol: 'h2',
  tlsVersion: 'TLS 1.3',
  remoteIPAddress: '127.0.0.1',
  remotePort: 443,
  timing: null,
  connection: null,
  onLine: true,
  isSecureContext: true,
  ...o,
});

describe('network read-back: predictions and checks', () => {
  const tls13: NetworkCheckTarget = {
    url: 'https://alpn.lab.test:1/',
    label: 'alpn-negotiation',
    server: { tls: { minVersion: '1.3' }, alpn: ['h2', 'http/1.1'] },
  };
  const both: NetworkCheckTarget = { url: 'https://noalpn.lab.test:1/', label: 'no-alpn', server: { alpn: [] } };
  const h2only: NetworkCheckTarget = {
    url: 'https://h2only.lab.test:1/',
    server: { tls: { minVersion: '1.3' }, alpn: ['h2'] },
  };
  const defaults = { tlsMin: '1.2', tlsMax: '1.3', http2: true } as const;

  it('predicts the negotiated version and protocol, or the net error, as the netlab browser expectations do', () => {
    expect(predictHandshake(defaults, tls13)).toEqual({ ok: true, tlsVersion: 'TLS 1.3', protocol: 'h2' });
    expect(predictHandshake({ ...defaults, tlsMax: '1.2' }, tls13)).toEqual({
      ok: false,
      netError: 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH',
    });
    expect(predictHandshake({ ...defaults, tlsMax: '1.2' }, both)).toEqual({
      ok: true,
      tlsVersion: 'TLS 1.2',
      protocol: 'http/1.1',
    });
    expect(predictHandshake({ ...defaults, http2: false }, tls13)).toMatchObject({ protocol: 'http/1.1' });
    expect(predictHandshake({ ...defaults, http2: false }, h2only)).toEqual({
      ok: false,
      netError: 'ERR_SSL_PROTOCOL_ERROR',
    });
    expect(predictHandshake(defaults, { url: 'https://x.test/' })).toBeUndefined();
  });

  it('a check counts only when the other setting would give another outcome', () => {
    const p = plan({ tls: { maxVersion: '1.2' }, protocols: { http2: true } });
    const config = networkConfigFromPlan(p);
    expect(config).toMatchObject({ tlsMin: '1.2', tlsMax: '1.2', http2: true });
    const fields = new Set(p.entries.map((e) => e.field));
    const checks = networkChecks(config, fields, both, obs({ protocol: 'http/1.1', tlsVersion: 'TLS 1.2' }));
    const max = checks.find((c) => c.field === 'network.tls.maxVersion');
    expect(max).toMatchObject({ match: true, discriminating: true, observed: { tlsVersion: 'TLS 1.2' } });
    // A server without ALPN cannot tell whether HTTP/2 is on.
    expect(checks.find((c) => c.field === 'network.protocols.http2')).toMatchObject({ discriminating: false });
    const wrong = networkChecks(config, fields, both, obs({ protocol: 'http/1.1', tlsVersion: 'TLS 1.3' }));
    expect(wrong.find((c) => c.field === 'network.tls.maxVersion')).toMatchObject({ match: false });
  });

  it('checks the mapped address, the proxy hop, treat-as-secure and offline', () => {
    const p = plan({
      dns: { map: { 'a.lab.test': '127.0.0.1' } },
      proxy: { server: '127.0.0.1:3128', bypass: ['direct.lab.test'] },
      trust: { treatAsSecure: ['http://plain.lab.test:8080'] },
    });
    const config = networkConfigFromPlan(p);
    expect(config.proxy).toEqual({ host: '127.0.0.1', port: 3128, bypass: ['direct.lab.test'] });
    const fields = new Set(p.entries.map((e) => e.field));
    const proxied = networkChecks(config, fields, { url: 'https://a.lab.test:9/' }, obs({ remotePort: 3128 }));
    expect(proxied.find((c) => c.field === 'network.proxy')).toMatchObject({
      match: true,
      expected: { via: '127.0.0.1:3128' },
    });
    // Through the proxy the browser does not resolve the name itself: no DNS check.
    expect(proxied.find((c) => c.field === 'network.dns.map')).toBeUndefined();
    const direct = networkChecks(config, fields, { url: 'https://direct.lab.test:9/' }, obs({ remotePort: 9 }));
    expect(direct.find((c) => c.field === 'network.proxy')).toMatchObject({ match: true, expected: { via: 'direct' } });
    const plain = networkChecks(
      config,
      fields,
      { url: 'http://plain.lab.test:8080/' },
      obs({ protocol: 'http/1.1', tlsVersion: null, isSecureContext: true, remotePort: 3128 }),
    );
    expect(plain.find((c) => c.field === 'network.trust.treatAsSecure')).toMatchObject({ match: true });

    const off = plan({ shaping: { preset: 'offline' } });
    const offChecks = networkChecks(
      networkConfigFromPlan(off),
      new Set(off.entries.map((e) => e.field)),
      both,
      obs({ ok: false, netError: 'ERR_INTERNET_DISCONNECTED', onLine: false }),
    );
    expect(offChecks).toEqual([expect.objectContaining({ field: 'network.shaping', match: true })]);
  });

  it('shaping: navigator.connection within Chromium rounding and noise, latency in resource timing', () => {
    expect(effectiveTypeFor(300, 1600)).toBe('3g');
    expect(effectiveTypeFor(70, 12_000)).toBe('4g');
    expect(effectiveTypeFor(2100, 40)).toBe('slow-2g');
    const p = plan({ shaping: { preset: '3g' } });
    const config = networkConfigFromPlan(p);
    const fields = new Set(p.entries.map((e) => e.field));
    const ok = networkChecks(
      config,
      fields,
      both,
      obs({
        connection: { effectiveType: '3g', rtt: 300, downlink: 1.55 },
        timing: { waitMs: 305, downloadMs: 1400, bodyBytes: 262_144 },
      }),
    );
    expect(ok.find((c) => c.field === 'network.shaping')).toMatchObject({ match: true });
    const fast = networkChecks(
      config,
      fields,
      both,
      obs({
        connection: { effectiveType: '4g', rtt: 50, downlink: 10 },
        timing: { waitMs: 2, downloadMs: 20, bodyBytes: 262_144 },
      }),
    );
    expect(fast.find((c) => c.field === 'network.shaping')).toMatchObject({ match: false });
  });
});

describe('network read-back in a session (fake browser)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-network-test-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('records discriminating checks as netlab evidence: exact on a match, approximate with the deviation otherwise', async () => {
    const p = plan({ tls: { maxVersion: '1.2' }, protocols: { http2: false }, shaping: { preset: '3g' } });
    const launcher = new FakeLauncher({
      navigations: {
        'https://alpn.lab.test:1/': {
          response: { protocol: 'http/1.1', securityDetails: { protocol: 'TLS 1.2' }, remoteIPAddress: '127.0.0.1' },
          page: {
            connection: { effectiveType: '3g', rtt: 300, downlink: 1.6 },
            timing: { requestStart: 10, responseStart: 320, responseEnd: 330, encodedBodySize: 3 },
            onLine: true,
            isSecureContext: true,
          },
        },
        'https://t13.lab.test:1/': { errorText: 'net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH' },
      },
    });
    const session = await startSession(p, {
      executablePath: 'C:\\fake\\msedge.exe',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const browser = launcher.launched[0];
    // Shaping goes to every page before it runs.
    expect(browser?.received.some((m) => m.method === 'Network.emulateNetworkConditions' && m.sessionId)).toBe(true);
    const result = await session.verifyNetwork(
      [
        { url: 'https://alpn.lab.test:1/', label: 'alpn', server: { alpn: ['h2', 'http/1.1'] } },
        { url: 'https://t13.lab.test:1/', label: 't13', server: { tls: { minVersion: '1.3' }, alpn: ['h2'] } },
      ],
      { ignoreCertificateErrors: true },
    );
    const sent = (browser?.received ?? []).map((m) => m.method);
    expect(sent.filter((m) => m === 'Security.setIgnoreCertificateErrors')).toHaveLength(2);
    expect(result.observations.map((o) => o.observed.ok)).toEqual([true, false]);
    const report = session.report();
    expect(report.entries['network.tls.maxVersion']).toMatchObject({ status: 'exact', verifiedBy: ['netlab'] });
    expect(report.entries['network.tls.maxVersion']?.evidence).toHaveLength(2);
    expect(report.entries['network.protocols.http2']).toMatchObject({ status: 'exact' });
    // Approximate by mechanism: the read-back is recorded, the status stays.
    expect(report.entries['network.shaping']).toMatchObject({ status: 'approximate', verifiedBy: ['netlab'] });
    expect(report.evidence.filter((r) => r.kind === 'netlab').every((r) => r.match)).toBe(true);
    expect(report.summary.exact).toBe(Object.values(report.entries).filter((e) => e.status === 'exact').length);
    await session.close();
    expect(() => AppliedReport.parse(JSON.parse(JSON.stringify(report)))).not.toThrow();
  });

  it('a setting that did not reach the browser reads back as a mismatch', async () => {
    const p = plan({ protocols: { http2: false } });
    const launcher = new FakeLauncher({
      navigations: {
        'https://alpn.lab.test:1/': { response: { protocol: 'h2', securityDetails: { protocol: 'TLS 1.3' } } },
      },
    });
    const session = await startSession(p, {
      executablePath: 'C:\\fake\\msedge.exe',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    await session.verifyNetwork([{ url: 'https://alpn.lab.test:1/', server: { alpn: ['h2', 'http/1.1'] } }]);
    const e = session.report().entries['network.protocols.http2'];
    expect(e).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch' } });
    expect(e?.deviation).toMatch(/observed .*"h2".*expected .*"http\/1\.1"/);
    await session.close();
  });
});
