import { createHash, X509Certificate } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type BrowserExpectation,
  type BrowserObservation,
  builtinScenarios,
  certStatusesFromNetLog,
  chromiumArgs,
  chromiumExpectations,
  compareBrowserObservation,
  createLabPki,
  type LabPki,
  spkiHash,
} from '../src/index.js';

const observation = (over: Partial<BrowserObservation>): BrowserObservation => ({
  url: 'https://a.lab.test:1/',
  ok: false,
  netError: null,
  status: null,
  protocol: null,
  nextHopProtocol: null,
  tlsVersion: null,
  keyExchange: null,
  keyExchangeGroup: null,
  cipher: null,
  subjectName: null,
  sanList: null,
  body: null,
  certStatus: null,
  serverErrors: [],
  serverFaults: 0,
  serverRequests: 0,
  timing: null,
  durationMs: 1,
  ...over,
});

describe('chromium expectations', () => {
  it('cover every built-in scenario with unique names and lab hosts', () => {
    for (const scenario of builtinScenarios) {
      const list = chromiumExpectations[scenario.id] ?? [];
      expect(list.length, scenario.id).toBeGreaterThan(0);
      expect(new Set(list.map((e) => e.name)).size).toBe(list.length);
      for (const e of list) {
        expect(e.host.endsWith('.lab.test'), e.name).toBe(true);
        expect(e.path.startsWith('/')).toBe(true);
        expect(e.reference.length).toBeGreaterThan(10);
      }
    }
    expect(Object.keys(chromiumExpectations).sort()).toEqual(builtinScenarios.map((s) => s.id).sort());
  });

  it('expect certificate errors only without trust, and ERR_SSL_VERSION_OR_CIPHER_MISMATCH only with a version bound', () => {
    for (const list of Object.values(chromiumExpectations)) {
      for (const e of list) {
        if (e.outcome.ok) continue;
        if (e.outcome.netError.startsWith('ERR_CERT_')) expect(e.trust, e.name).toBe('none');
        if (e.outcome.netError === 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH') {
          expect(e.switches?.sslVersionMin ?? e.switches?.sslVersionMax, e.name).toBeDefined();
        }
      }
    }
  });

  it('name the error a browser with the CA installed would show where it differs', () => {
    const installed = Object.values(chromiumExpectations)
      .flat()
      .flatMap((e) => (e.ifCaInstalled ? [e.ifCaInstalled] : []));
    expect(new Set(installed)).toEqual(new Set(['ERR_CERT_COMMON_NAME_INVALID', 'ERR_CERT_DATE_INVALID']));
  });
});

describe('compareBrowserObservation', () => {
  const ok: BrowserExpectation = {
    name: 'ok',
    host: 'a.lab.test',
    path: '/',
    trust: 'leaf-spki',
    outcome: { ok: true, status: 200, protocol: 'h2', tlsVersion: 'TLS 1.3', ciphers: ['AES_128_GCM'], body: 'ok\n' },
    reference: 'test reference',
  };
  const fail: BrowserExpectation = {
    name: 'fail',
    host: 'a.lab.test',
    path: '/',
    trust: 'none',
    outcome: {
      ok: false,
      netError: 'ERR_CERT_AUTHORITY_INVALID',
      alsoAccepted: ['ERR_CONNECTION_RESET'],
      certStatus: ['AUTHORITY_INVALID'],
      serverError: 'CERTIFICATE_UNKNOWN',
    },
    reference: 'test reference',
  };

  it('accepts a matching success and reports each difference', () => {
    const good = observation({
      ok: true,
      status: 200,
      protocol: 'h2',
      nextHopProtocol: 'h2',
      tlsVersion: 'TLS 1.3',
      cipher: 'AES_128_GCM',
      body: 'ok\n',
    });
    expect(compareBrowserObservation(ok, good)).toEqual([]);
    const bad = { ...good, protocol: 'http/1.1', nextHopProtocol: 'http/1.1', tlsVersion: 'TLS 1.2', cipher: 'X' };
    expect(compareBrowserObservation(ok, bad)).toHaveLength(4);
    expect(compareBrowserObservation(ok, observation({ netError: 'ERR_CERT_AUTHORITY_INVALID' }))[0]).toMatch(
      /expected a 200 response, got ERR_CERT_AUTHORITY_INVALID/,
    );
  });

  it('checks net error, accepted alternatives, certificate flags and the server log', () => {
    const good = observation({
      netError: 'ERR_CERT_AUTHORITY_INVALID',
      certStatus: ['AUTHORITY_INVALID'],
      serverErrors: ['ERR_SSL_SSL/TLS_ALERT_CERTIFICATE_UNKNOWN'],
    });
    expect(compareBrowserObservation(fail, good)).toEqual([]);
    expect(compareBrowserObservation(fail, { ...good, netError: 'ERR_CONNECTION_RESET' })).toEqual([]);
    expect(compareBrowserObservation(fail, { ...good, netError: 'ERR_CERT_DATE_INVALID' })).toHaveLength(1);
    expect(compareBrowserObservation(fail, { ...good, certStatus: ['AUTHORITY_INVALID', 'DATE_INVALID'] })).toEqual([
      'certificate status AUTHORITY_INVALID,DATE_INVALID, expected AUTHORITY_INVALID',
    ]);
    expect(compareBrowserObservation(fail, { ...good, certStatus: null })).toEqual([
      'no certificate verification in the NetLog',
    ]);
    expect(compareBrowserObservation(fail, { ...good, serverErrors: [] })).toHaveLength(1);
    expect(compareBrowserObservation(fail, observation({ ok: true, status: 200 }))).toEqual([
      'expected ERR_CERT_AUTHORITY_INVALID, got status 200',
    ]);
  });
});

describe('certStatusesFromNetLog', () => {
  const log = {
    constants: {
      logEventTypes: { CERT_VERIFIER_JOB: 7, OTHER: 8 },
      certStatusFlag: { COMMON_NAME_INVALID: 1, DATE_INVALID: 2, AUTHORITY_INVALID: 4 },
    },
    events: [
      { type: 7, phase: 1, source: { id: 3, type: 26 }, params: { host: 'wrong.lab.test', certificates: [] } },
      { type: 8, phase: 0, source: { id: 3, type: 26 }, params: { cert_status: 2 } },
      { type: 7, phase: 2, source: { id: 3, type: 26 }, params: { cert_status: 5, net_error: -202 } },
      { type: 7, phase: 1, source: { id: 4, type: 26 }, params: { host: 'ok.lab.test' } },
      { type: 7, phase: 2, source: { id: 4, type: 26 }, params: { cert_status: 0 } },
    ],
  };

  it('decodes the flags per host', () => {
    const statuses = certStatusesFromNetLog(JSON.stringify(log));
    expect(statuses.get('wrong.lab.test')).toEqual(['AUTHORITY_INVALID', 'COMMON_NAME_INVALID']);
    expect(statuses.get('ok.lab.test')).toEqual([]);
  });

  it('repairs a log cut off after the last event and ignores garbage', () => {
    const text = JSON.stringify(log);
    const cut = `${text.slice(0, text.lastIndexOf(']'))},\n`;
    expect(certStatusesFromNetLog(cut).get('wrong.lab.test')).toEqual(['AUTHORITY_INVALID', 'COMMON_NAME_INVALID']);
    expect(certStatusesFromNetLog('not json').size).toBe(0);
  });
});

describe('chromium launch arguments', () => {
  const spec = { family: 'chromium', executablePath: 'browser' } as const;

  it('use only per-launch switches and never the blanket certificate-error switch', () => {
    const args = chromiumArgs('UDD', spec, {
      spkiAllowlist: ['a=', 'b='],
      disableHttp2: true,
      sslVersionMin: 'tls1.3',
    });
    expect(args).toContain('--user-data-dir=UDD');
    expect(args).toContain('--remote-debugging-pipe');
    expect(args).toContain('--headless=new');
    expect(args).toContain('--no-proxy-server');
    expect(args).toContain('--host-resolver-rules=MAP *.lab.test 127.0.0.1');
    expect(args).toContain('--ignore-certificate-errors-spki-list=a=,b=');
    expect(args).toContain('--disable-http2');
    expect(args).toContain('--ssl-version-min=tls1.3');
    expect(args.some((a) => a.startsWith('--remote-debugging-port'))).toBe(false);
    expect(args.some((a) => a === '--ignore-certificate-errors' || a.startsWith('--ignore-certificate-errors='))).toBe(
      false,
    );
    expect(args.at(-1)).toBe('about:blank');
  });

  it('omit optional switches and honour headless: false', () => {
    const args = chromiumArgs('UDD', { ...spec, headless: false }, { netLog: false });
    expect(args.some((a) => a.startsWith('--headless'))).toBe(false);
    expect(args.some((a) => a.startsWith('--ignore-certificate-errors-spki-list'))).toBe(false);
    expect(args.some((a) => a.startsWith('--log-net-log'))).toBe(false);
    expect(args.some((a) => a.startsWith('--disable-http2') || a.startsWith('--ssl-version'))).toBe(false);
  });
});

describe('spkiHash', () => {
  let pki: LabPki;
  beforeAll(() => {
    pki = createLabPki();
  });
  afterAll(() => pki?.dispose());

  it('is the base64 SHA-256 of the SubjectPublicKeyInfo (RFC 7469 pin)', () => {
    const leaf = pki.issueLeaf(['pin.lab.test']);
    const der = new X509Certificate(leaf.certPem).publicKey.export({ type: 'spki', format: 'der' });
    expect(spkiHash(leaf.certPem)).toBe(createHash('sha256').update(der).digest('base64'));
    expect(spkiHash(leaf.certPem)).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(spkiHash(leaf.certPem)).not.toBe(spkiHash(pki.caCertPem));
  });
});
