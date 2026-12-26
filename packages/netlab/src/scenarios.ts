/**
 * Built-in scenarios (data only). Each cites the part of plans/11 it exercises. Error codes are the
 * ones node (OpenSSL) clients report; Chromium-family browser expectations are in browser-expectations.ts.
 */
import { faultScenarios } from './fault-scenarios.js';
import type { Scenario } from './scenario.js';
import { shapingScenarios } from './shaping-scenarios.js';

const okRoute = {
  path: '/',
  status: 200,
  headers: { 'content-type': 'text/plain; charset=utf-8', 'x-netlab-scenario': '' },
  body: 'ok\n',
} as const;

/** A server that speaks only TLS 1.2: a default client negotiates 1.2, a TLS 1.3-only client fails. */
export const tls12Only: Scenario = {
  id: 'tls12-only',
  description: 'Server limited to TLS 1.2 (min = max = TLSv1.2), offering h2 and http/1.1',
  reference: 'plans/11 section 4.1 (TLS versions; TLS 1.2-only server example)',
  server: {
    certNames: ['t12.lab.test'],
    tls: { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', alpn: ['h2', 'http/1.1'] },
    routes: [{ ...okRoute, headers: { ...okRoute.headers, 'x-netlab-scenario': 'tls12-only' } }],
  },
  expect: [
    {
      name: 'default https client negotiates TLS 1.2',
      client: 'https',
      servername: 't12.lab.test',
      path: '/',
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.2', body: 'ok\n' },
    },
    {
      name: 'h2 over TLS 1.2 with an AEAD suite',
      client: 'http2',
      servername: 't12.lab.test',
      path: '/',
      outcome: { ok: true, status: 200, alpn: 'h2', tlsVersion: 'TLSv1.2', body: 'ok\n' },
    },
    {
      name: 'TLS 1.3-only client is refused',
      client: 'https',
      servername: 't12.lab.test',
      path: '/',
      clientTls: { minVersion: 'TLSv1.3' },
      // Server answers with a protocol_version alert (70); node surfaces it as EPROTO.
      outcome: { ok: false, errorCode: 'EPROTO', tlsAlert: 70, serverSeesTlsError: true },
    },
  ],
};

/** ALPN: the same server answers h2 or http/1.1 depending on what the client offers. */
export const alpnNegotiation: Scenario = {
  id: 'alpn-negotiation',
  description: 'TLS 1.3 server offering h2 then http/1.1; the client offer decides the protocol',
  reference: 'plans/11 section 4.8 (ALPN negotiation)',
  server: {
    certNames: ['alpn.lab.test', '127.0.0.1'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2', 'http/1.1'] },
    routes: [
      { ...okRoute, headers: { ...okRoute.headers, 'x-netlab-scenario': 'alpn-negotiation' } },
      { path: '/missing', status: 404, headers: { 'content-type': 'text/plain' }, body: 'not here\n' },
    ],
  },
  expect: [
    {
      name: 'client offering h2 and http/1.1 gets h2',
      client: 'http2',
      servername: 'alpn.lab.test',
      path: '/',
      alpn: ['h2', 'http/1.1'],
      outcome: {
        ok: true,
        status: 200,
        alpn: 'h2',
        tlsVersion: 'TLSv1.3',
        headers: { 'x-netlab-scenario': 'alpn-negotiation' },
        body: 'ok\n',
      },
    },
    {
      name: 'client offering only http/1.1 gets http/1.1',
      client: 'https',
      servername: 'alpn.lab.test',
      path: '/',
      alpn: ['http/1.1'],
      outcome: {
        ok: true,
        status: 200,
        alpn: 'http/1.1',
        tlsVersion: 'TLSv1.3',
        headers: { 'x-netlab-scenario': 'alpn-negotiation' },
        body: 'ok\n',
      },
    },
    {
      name: 'scenario status codes pass through over h2',
      client: 'http2',
      servername: 'alpn.lab.test',
      path: '/missing',
      outcome: { ok: true, status: 404, alpn: 'h2', tlsVersion: 'TLSv1.3', body: 'not here\n' },
    },
  ],
};

/** Certificate-name mismatch: the certificate names one host, the client asks for another. */
export const certNameMismatch: Scenario = {
  id: 'cert-name-mismatch',
  description: 'Certificate valid only for right.lab.test; clients asking for wrong.lab.test must reject it',
  reference: 'plans/11 section 4 (certificate validation, custom CAs, error names)',
  server: {
    certNames: ['right.lab.test'],
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [{ ...okRoute, headers: { ...okRoute.headers, 'x-netlab-scenario': 'cert-name-mismatch' } }],
  },
  expect: [
    {
      name: 'matching name is accepted',
      client: 'https',
      servername: 'right.lab.test',
      path: '/',
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: 'mismatched name is rejected (https)',
      client: 'https',
      servername: 'wrong.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    },
    {
      name: 'mismatched name is rejected (http2)',
      client: 'http2',
      servername: 'wrong.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    },
    {
      name: 'client without the test CA rejects the chain',
      client: 'https',
      servername: 'right.lab.test',
      path: '/',
      trustLabCa: false,
      outcome: { ok: false, errorCode: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' },
    },
  ],
};

const route = (id: string) => ({ ...okRoute, headers: { ...okRoute.headers, 'x-netlab-scenario': id } });

/** Expired leaf: notAfter one day in the past (explicit dates, signed by the trusted lab CA). */
export const expiredLeaf: Scenario = {
  id: 'expired-leaf',
  description: 'Leaf certificate from the trusted lab CA whose notAfter lies in the past',
  reference: 'plans/11 section 4.10 (certificate validation: validity period) and section 11.2',
  server: {
    certNames: ['expired.lab.test'],
    cert: { validity: 'expired' },
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [route('expired-leaf')],
  },
  expect: [
    {
      name: 'https client rejects the expired leaf',
      client: 'https',
      servername: 'expired.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'CERT_HAS_EXPIRED' },
    },
    {
      name: 'http2 client rejects the expired leaf',
      client: 'http2',
      servername: 'expired.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'CERT_HAS_EXPIRED' },
    },
  ],
};

/** Not-yet-valid leaf: notBefore one day in the future. */
export const notYetValidLeaf: Scenario = {
  id: 'not-yet-valid-leaf',
  description: 'Leaf certificate from the trusted lab CA whose notBefore lies in the future',
  reference: 'plans/11 section 4.10 (certificate validation: validity period) and section 11.2',
  server: {
    certNames: ['future.lab.test'],
    cert: { validity: 'not-yet-valid' },
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [route('not-yet-valid-leaf')],
  },
  expect: [
    {
      name: 'https client rejects the not-yet-valid leaf',
      client: 'https',
      servername: 'future.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'CERT_NOT_YET_VALID' },
    },
    {
      name: 'http2 client rejects the not-yet-valid leaf',
      client: 'http2',
      servername: 'future.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'CERT_NOT_YET_VALID' },
    },
  ],
};

/** Untrusted issuer, leaf only: the client cannot find the issuer at all. */
export const untrustedLeaf: Scenario = {
  id: 'untrusted-leaf',
  description: 'Leaf signed by a second lab CA the client does not trust; the server sends the leaf only',
  reference: 'plans/11 sections 4.10 (chain building) and 4.11 (custom certificate authorities)',
  server: {
    certNames: ['untrusted.lab.test'],
    cert: { issuer: 'untrusted' },
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [route('untrusted-leaf')],
  },
  expect: [
    {
      name: 'https client cannot verify the leaf signature',
      client: 'https',
      servername: 'untrusted.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' },
    },
    {
      name: 'http2 client cannot verify the leaf signature',
      client: 'http2',
      servername: 'untrusted.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' },
    },
  ],
};

/** Untrusted chain: the server sends leaf + its self-signed (untrusted) root. */
export const untrustedChain: Scenario = {
  id: 'untrusted-chain',
  description: 'Leaf plus its self-signed second lab CA; the client trusts only the run CA',
  reference: 'plans/11 sections 4.10 (chain building) and 4.11 (custom certificate authorities)',
  server: {
    certNames: ['chain.lab.test'],
    cert: { issuer: 'untrusted', sendIssuer: true },
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [route('untrusted-chain')],
  },
  expect: [
    {
      name: 'https client sees a self-signed root in the chain',
      client: 'https',
      servername: 'chain.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'SELF_SIGNED_CERT_IN_CHAIN' },
    },
    {
      name: 'http2 client sees a self-signed root in the chain',
      client: 'http2',
      servername: 'chain.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'SELF_SIGNED_CERT_IN_CHAIN' },
    },
  ],
};

/** Mutual TLS: the server requires a client certificate issued by the lab CA. */
export const mutualTls: Scenario = {
  id: 'mutual-tls',
  description: 'TLS 1.3 server requiring a client certificate from the lab CA (requestCert + rejectUnauthorized)',
  reference: 'plans/11 section 4.12 (client certificates and mutual TLS) and section 11.3',
  server: {
    certNames: ['mtls.lab.test'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2', 'http/1.1'], clientCert: 'required' },
    routes: [route('mutual-tls')],
  },
  expect: [
    {
      name: 'https client with a lab client certificate is accepted',
      client: 'https',
      servername: 'mtls.lab.test',
      path: '/',
      clientCert: 'lab',
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: 'http2 client with a lab client certificate is accepted',
      client: 'http2',
      servername: 'mtls.lab.test',
      path: '/',
      clientCert: 'lab',
      outcome: { ok: true, status: 200, alpn: 'h2', tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: 'https client without a certificate gets certificate_required',
      client: 'https',
      servername: 'mtls.lab.test',
      path: '/',
      // TLS 1.3: the server aborts with certificate_required (116) after the client's Finished.
      outcome: {
        ok: false,
        errorCode: 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED',
        tlsAlert: 116,
        serverSeesTlsError: true,
      },
    },
    {
      name: 'http2 client without a certificate gets certificate_required',
      client: 'http2',
      servername: 'mtls.lab.test',
      path: '/',
      outcome: {
        ok: false,
        errorCode: 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED',
        tlsAlert: 116,
        serverSeesTlsError: true,
      },
    },
    {
      name: 'https client with an untrusted client certificate is dropped',
      client: 'https',
      servername: 'mtls.lab.test',
      path: '/',
      clientCert: 'untrusted',
      // node's TLS server accepts any client chain inside OpenSSL and checks it afterwards: with
      // rejectUnauthorized it destroys the socket without sending an unknown_ca (48) alert, so the
      // client sees a reset instead of an alert (an OpenSSL-verifying server would send 48).
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
  ],
};

/** HTTP/2 only: the server offers h2 and nothing else, with no HTTP/1.1 fallback. */
export const h2Only: Scenario = {
  id: 'h2-only',
  description: 'Server accepting only ALPN h2 (allowHTTP1 off); HTTP/1.1 clients are refused in the handshake',
  reference: 'plans/11 sections 4.8 (ALPN negotiation and refusal) and 5.2 (HTTP/2)',
  server: {
    certNames: ['h2only.lab.test'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2'] },
    routes: [route('h2-only')],
  },
  expect: [
    {
      name: 'http2 client negotiates h2',
      client: 'http2',
      servername: 'h2only.lab.test',
      path: '/',
      outcome: {
        ok: true,
        status: 200,
        alpn: 'h2',
        tlsVersion: 'TLSv1.3',
        headers: { 'x-netlab-scenario': 'h2-only' },
        body: 'ok\n',
      },
    },
    {
      name: 'https client offering only http/1.1 is refused (no fallback)',
      client: 'https',
      servername: 'h2only.lab.test',
      path: '/',
      alpn: ['http/1.1'],
      // No common protocol: the server sends no_application_protocol (120) during the handshake;
      // node:https surfaces handshake alerts as EPROTO (the alert number is in the message).
      outcome: { ok: false, errorCode: 'EPROTO', tlsAlert: 120, serverSeesTlsError: true },
    },
  ],
};

/** No ALPN: the server does not take part in ALPN, so clients get HTTP/1.1 without a negotiated protocol. */
export const noAlpn: Scenario = {
  id: 'no-alpn',
  description: 'HTTPS server sending no ALPN extension; https clients speak HTTP/1.1, http2 clients give up',
  reference: 'plans/11 sections 4.8 (ALPN negotiation: server without ALPN) and 5.1 (HTTP/1.1)',
  server: {
    certNames: ['noalpn.lab.test'],
    tls: { alpn: [] },
    routes: [route('no-alpn')],
  },
  expect: [
    {
      name: 'https client offering http/1.1 gets HTTP/1.1 with no ALPN',
      client: 'https',
      servername: 'noalpn.lab.test',
      path: '/',
      outcome: { ok: true, status: 200, alpn: null, tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: 'https client offering h2 first still gets HTTP/1.1 with no ALPN',
      client: 'https',
      servername: 'noalpn.lab.test',
      path: '/',
      alpn: ['h2', 'http/1.1'],
      outcome: { ok: true, status: 200, alpn: null, tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: 'http2 client refuses a session without ALPN h2',
      client: 'http2',
      servername: 'noalpn.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'ERR_HTTP2_ERROR' },
    },
  ],
};

/** The network lab v1 scenarios: TLS versions, ALPN, certificates and mutual TLS. */
export const tlsScenarios: readonly Scenario[] = [
  tls12Only,
  alpnNegotiation,
  certNameMismatch,
  expiredLeaf,
  notYetValidLeaf,
  untrustedLeaf,
  untrustedChain,
  mutualTls,
  h2Only,
  noAlpn,
];

/** Every built-in scenario: v1 (TLS and certificates), faults and shaping. */
export const builtinScenarios: readonly Scenario[] = [...tlsScenarios, ...faultScenarios, ...shapingScenarios];
