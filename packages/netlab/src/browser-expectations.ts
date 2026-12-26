/**
 * Browser-side expectations for the built-in scenarios, Chromium family (Chrome, Edge, Brave share //net and
 * BoringSSL). Each expectation is one top-level navigation; `runScenarioInBrowser` checks it against Edge or another
 * Chromium build. Sources:
 * - net error names and codes: research/network/net-errors.json (net/base/net_error_list.h at 159.0.8154.112);
 * - switches: research/network/net-knobs.json (`trust.ignoreCertificateErrors`, `protocols.http2`,
 *   `chromium.switch.ssl-version-min` / `-max`, `dns.map`);
 * - which certificate error wins when several apply: `MapCertStatusToNetError` in net/cert/cert_status_flags.cc
 *   reports AUTHORITY_INVALID before COMMON_NAME_INVALID and DATE_INVALID;
 * - TLS alert to net error mapping: `MapOpenSSLErrorSSL` in net/ssl/openssl_ssl_util.cc.
 *
 * Trust. The only per-launch trust mechanism Chromium offers is `--ignore-certificate-errors-spki-list`, and it does
 * not add a trust anchor: when a listed hash appears in the server's chain, verification is skipped altogether
 * (name, dates, issuer). So `trust: 'leaf-spki'` (the scenario's leaf hash is listed) stands for "the server is
 * trusted", and `trust: 'none'` is a browser without the test CA, the realistic default. What a browser with the
 * lab CA installed as a root would show (ERR_CERT_DATE_INVALID, ERR_CERT_COMMON_NAME_INVALID) is recorded in
 * `ifCaInstalled` and cannot be verified here: installing the CA needs the Windows certificate store or a policy.
 */

export type BrowserTrust = 'leaf-spki' | 'none';

/** Per-launch switches an expectation needs; expectations with different switches get separate launches. */
export interface BrowserSwitches {
  /** `--disable-http2`: ALPN offers http/1.1 only. */
  readonly disableHttp2?: boolean;
  readonly sslVersionMin?: 'tls1.2' | 'tls1.3';
  readonly sslVersionMax?: 'tls1.2' | 'tls1.3';
}

export interface BrowserExpectation {
  readonly name: string;
  /** Host name to navigate to (mapped to 127.0.0.1 by `--host-resolver-rules`); also the SNI. */
  readonly host: string;
  readonly path: string;
  readonly trust: BrowserTrust;
  readonly switches?: BrowserSwitches;
  readonly outcome:
    | {
        readonly ok: true;
        readonly status: number;
        /** `Network.Response.protocol`; the page's `nextHopProtocol` must agree. */
        readonly protocol: 'h2' | 'http/1.1';
        /** `securityDetails.protocol`. */
        readonly tlsVersion: 'TLS 1.2' | 'TLS 1.3';
        /** Acceptable `securityDetails.cipher` values (the server picks among the browser's offer). */
        readonly ciphers?: readonly string[];
        /** `securityDetails.keyExchange` (empty for TLS 1.3, where the suite does not name it). */
        readonly keyExchange?: string;
        readonly body?: string;
      }
    | {
        readonly ok: false;
        /** Net error name without `net::`. */
        readonly netError: string;
        /** Other net errors that are equally correct (e.g. a transport race after the handshake); see `reference`. */
        readonly alsoAccepted?: readonly string[];
        /** Exact set of certificate status flags in the NetLog `CERT_VERIFIER_JOB` result. */
        readonly certStatus?: readonly string[];
        /** Substring of a failed-handshake error the lab server must log during this navigation. */
        readonly serverError?: string;
      };
  /** The net error a browser with the lab CA installed as a trusted root would show; not verifiable per launch. */
  readonly ifCaInstalled?: string;
  readonly reference: string;
}

export interface BrowserObservation {
  readonly url: string;
  readonly ok: boolean;
  readonly netError: string | null;
  readonly status: number | null;
  readonly protocol: string | null;
  readonly nextHopProtocol: string | null;
  readonly tlsVersion: string | null;
  readonly keyExchange: string | null;
  readonly keyExchangeGroup: string | null;
  readonly cipher: string | null;
  readonly subjectName: string | null;
  readonly sanList: readonly string[] | null;
  readonly body: string | null;
  /** Certificate status flags from the NetLog, or null when no verification of this host was logged. */
  readonly certStatus: readonly string[] | null;
  /** Failed-handshake errors the lab server logged during this navigation (node/OpenSSL codes). */
  readonly serverErrors: readonly string[];
  readonly durationMs: number;
}

/** TLS 1.3 suites BoringSSL offers (fixed, not configurable): RFC 8446 section 9.1 plus AES-256. */
const TLS13_CIPHERS = ['AES_128_GCM', 'AES_256_GCM', 'CHACHA20_POLY1305'] as const;
/** TLS 1.2 ECDHE_ECDSA AEAD suites Chromium offers (the lab leaf has a P-256 key). */
const TLS12_ECDSA_CIPHERS = ['AES_128_GCM', 'AES_256_GCM', 'CHACHA20_POLY1305'] as const;

const ERR = {
  authority: 'net-errors.json ERR_CERT_AUTHORITY_INVALID (-202, net_error_list.h 524-536)',
  name: 'net-errors.json ERR_CERT_COMMON_NAME_INVALID (-200, net_error_list.h 496-510)',
  date: 'net-errors.json ERR_CERT_DATE_INVALID (-201, net_error_list.h 512-522)',
  version: 'net-errors.json ERR_SSL_VERSION_OR_CIPHER_MISMATCH (-113, net_error_list.h 198-200)',
  protocol: 'net-errors.json ERR_SSL_PROTOCOL_ERROR (-107, net_error_list.h 177-178)',
  clientAuth: 'net-errors.json ERR_BAD_SSL_CLIENT_AUTH_CERT (-117, net_error_list.h 211-212)',
} as const;
const SPKI_SWITCH =
  'net-knobs.json trust.ignoreCertificateErrors: a listed SPKI hash in the chain makes Chromium ignore the verification error';

/** The browser rejects the certificate in the handshake with a certificate_unknown alert (46); node logs it so. */
const CERT_ALERT = 'ALERT_CERTIFICATE_UNKNOWN';

const trustedH2 = (body = 'ok\n') =>
  ({ ok: true, status: 200, protocol: 'h2', tlsVersion: 'TLS 1.3', ciphers: TLS13_CIPHERS, body }) as const;

export const chromiumExpectations: Readonly<Record<string, readonly BrowserExpectation[]>> = {
  'tls12-only': [
    {
      name: 'negotiates TLS 1.2, h2, ECDHE_ECDSA with an AEAD suite',
      host: 't12.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: {
        ok: true,
        status: 200,
        protocol: 'h2',
        tlsVersion: 'TLS 1.2',
        keyExchange: 'ECDHE_ECDSA',
        ciphers: TLS12_ECDSA_CIPHERS,
        body: 'ok\n',
      },
      reference:
        'Chromium accepts TLS 1.2 (SSLVersionMin default tls1.2); h2 over TLS 1.2 needs an AEAD suite (RFC 9113 9.2.2)',
    },
    {
      name: '--ssl-version-min=tls1.3 meets a TLS 1.2-only server: ERR_SSL_VERSION_OR_CIPHER_MISMATCH',
      host: 't12.lab.test',
      path: '/',
      trust: 'leaf-spki',
      switches: { sslVersionMin: 'tls1.3' },
      outcome: { ok: false, netError: 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH', serverError: 'UNSUPPORTED_PROTOCOL' },
      reference: `${ERR.version}; the server's protocol_version alert (70) maps to it in MapOpenSSLErrorSSL`,
    },
  ],
  'alpn-negotiation': [
    {
      name: 'offers h2 and http/1.1, gets h2 over TLS 1.3',
      host: 'alpn.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: trustedH2(),
      reference: 'Chromium offers ALPN h2, http/1.1 (in that order); the server prefers h2 (RFC 7301)',
    },
    {
      name: 'a 404 status passes through over h2',
      host: 'alpn.lab.test',
      path: '/missing',
      trust: 'leaf-spki',
      outcome: { ...trustedH2('not here\n'), status: 404 },
      reference:
        'An HTTP error status is a committed navigation, not a net error (Fetch: a response, not a network error)',
    },
    {
      name: '--disable-http2 offers only http/1.1 and gets http/1.1',
      host: 'alpn.lab.test',
      path: '/',
      trust: 'leaf-spki',
      switches: { disableHttp2: true },
      outcome: {
        ok: true,
        status: 200,
        protocol: 'http/1.1',
        tlsVersion: 'TLS 1.3',
        ciphers: TLS13_CIPHERS,
        body: 'ok\n',
      },
      reference: 'net-knobs.json protocols.http2 (--disable-http2); the server falls back to http/1.1 (RFC 7301)',
    },
    {
      name: '--ssl-version-max=tls1.2 meets a TLS 1.3-only server: ERR_SSL_VERSION_OR_CIPHER_MISMATCH',
      host: 'alpn.lab.test',
      path: '/',
      trust: 'leaf-spki',
      switches: { sslVersionMax: 'tls1.2' },
      outcome: { ok: false, netError: 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH', serverError: 'UNSUPPORTED_PROTOCOL' },
      reference: `${ERR.version}; no common version, the server sends protocol_version (70)`,
    },
  ],
  'cert-name-mismatch': [
    {
      name: 'matching name with the leaf trusted loads over h2',
      host: 'right.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: trustedH2(),
      reference: SPKI_SWITCH,
    },
    {
      name: 'mismatched name without the test CA: ERR_CERT_AUTHORITY_INVALID, name flag set too',
      host: 'wrong.lab.test',
      path: '/',
      trust: 'none',
      outcome: {
        ok: false,
        netError: 'ERR_CERT_AUTHORITY_INVALID',
        certStatus: ['AUTHORITY_INVALID', 'COMMON_NAME_INVALID'],
        serverError: CERT_ALERT,
      },
      ifCaInstalled: 'ERR_CERT_COMMON_NAME_INVALID',
      reference: `${ERR.authority}; ${ERR.name}; the name is checked even without a trusted path, and MapCertStatusToNetError reports AUTHORITY_INVALID first`,
    },
    {
      name: 'matching name without the test CA: ERR_CERT_AUTHORITY_INVALID',
      host: 'right.lab.test',
      path: '/',
      trust: 'none',
      outcome: {
        ok: false,
        netError: 'ERR_CERT_AUTHORITY_INVALID',
        certStatus: ['AUTHORITY_INVALID'],
        serverError: CERT_ALERT,
      },
      reference: ERR.authority,
    },
    {
      name: 'the SPKI allowlist skips the name check: mismatched name loads',
      host: 'wrong.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: trustedH2(),
      reference: `${SPKI_SWITCH} (all errors, the name mismatch included)`,
    },
  ],
  'expired-leaf': [
    {
      name: 'without the test CA: ERR_CERT_AUTHORITY_INVALID (path building stops at the missing issuer)',
      host: 'expired.lab.test',
      path: '/',
      trust: 'none',
      outcome: {
        ok: false,
        netError: 'ERR_CERT_AUTHORITY_INVALID',
        certStatus: ['AUTHORITY_INVALID'],
        serverError: CERT_ALERT,
      },
      ifCaInstalled: 'ERR_CERT_DATE_INVALID',
      reference: `${ERR.authority}; ${ERR.date}; the builtin verifier reports only "No matching issuer found" for a partial path, so no DATE_INVALID flag`,
    },
    {
      name: 'the SPKI allowlist skips the date check: the expired leaf loads',
      host: 'expired.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: trustedH2(),
      reference: `${SPKI_SWITCH} (the expired date included)`,
    },
  ],
  'not-yet-valid-leaf': [
    {
      name: 'without the test CA: ERR_CERT_AUTHORITY_INVALID (path building stops at the missing issuer)',
      host: 'future.lab.test',
      path: '/',
      trust: 'none',
      outcome: {
        ok: false,
        netError: 'ERR_CERT_AUTHORITY_INVALID',
        certStatus: ['AUTHORITY_INVALID'],
        serverError: CERT_ALERT,
      },
      ifCaInstalled: 'ERR_CERT_DATE_INVALID',
      reference: `${ERR.authority}; ${ERR.date} covers both "expired" and "not yet valid"`,
    },
    {
      name: 'the SPKI allowlist skips the date check: the not-yet-valid leaf loads',
      host: 'future.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: trustedH2(),
      reference: `${SPKI_SWITCH} (the future notBefore included)`,
    },
  ],
  'untrusted-leaf': [
    {
      name: 'leaf from an unknown CA, issuer not sent: ERR_CERT_AUTHORITY_INVALID',
      host: 'untrusted.lab.test',
      path: '/',
      trust: 'none',
      outcome: {
        ok: false,
        netError: 'ERR_CERT_AUTHORITY_INVALID',
        certStatus: ['AUTHORITY_INVALID'],
        serverError: CERT_ALERT,
      },
      reference: `${ERR.authority}; the switch is active (lab CA hash listed) and does not cover this chain`,
    },
  ],
  'untrusted-chain': [
    {
      name: 'leaf plus its self-signed unknown root: ERR_CERT_AUTHORITY_INVALID',
      host: 'chain.lab.test',
      path: '/',
      trust: 'none',
      outcome: {
        ok: false,
        netError: 'ERR_CERT_AUTHORITY_INVALID',
        certStatus: ['AUTHORITY_INVALID'],
        serverError: CERT_ALERT,
      },
      reference: `${ERR.authority}; a self-signed root in the chain is not a trust anchor`,
    },
  ],
  'mutual-tls': [
    {
      name: 'no client certificate available: the browser continues without one, ERR_BAD_SSL_CLIENT_AUTH_CERT',
      host: 'mtls.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: {
        ok: false,
        netError: 'ERR_BAD_SSL_CLIENT_AUTH_CERT',
        alsoAccepted: ['ERR_SOCKET_NOT_CONNECTED', 'ERR_CONNECTION_RESET'],
        serverError: 'PEER_DID_NOT_RETURN_A_CERTIFICATE',
      },
      reference: `${ERR.clientAuth}; TLS 1.3 server aborts with certificate_required (116, RFC 8446 4.4.2.4); no certificate matches the lab CA, so no selector is shown. The alert arrives after the client's Finished; when the server's close wins the race the request write fails first (ERR_SOCKET_NOT_CONNECTED, seen in about half of the runs on Windows), so that is accepted too`,
    },
  ],
  'h2-only': [
    {
      name: 'gets h2 over TLS 1.3',
      host: 'h2only.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: trustedH2(),
      reference: 'Chromium offers h2 first (RFC 7301, RFC 9113 3.2)',
    },
    {
      name: '--disable-http2 has no common protocol: ERR_SSL_PROTOCOL_ERROR, no fallback',
      host: 'h2only.lab.test',
      path: '/',
      trust: 'leaf-spki',
      switches: { disableHttp2: true },
      outcome: { ok: false, netError: 'ERR_SSL_PROTOCOL_ERROR', serverError: 'NO_APPLICATION_PROTOCOL' },
      reference: `${ERR.protocol}; the server sends no_application_protocol (120, RFC 7301 3.2), which MapOpenSSLErrorSSL leaves as a generic protocol error`,
    },
  ],
  'no-alpn': [
    {
      name: 'server sends no ALPN: the browser speaks HTTP/1.1',
      host: 'noalpn.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: {
        ok: true,
        status: 200,
        protocol: 'http/1.1',
        tlsVersion: 'TLS 1.3',
        ciphers: TLS13_CIPHERS,
        body: 'ok\n',
      },
      reference:
        'Without a negotiated ALPN protocol Chromium uses HTTP/1.1 (RFC 7301 3.1; RFC 9113 3.2 requires ALPN h2 for h2 over TLS)',
    },
  ],
};

/** Differences between an expectation and what the browser did; empty when it matches. */
export function compareBrowserObservation(e: BrowserExpectation, o: BrowserObservation): string[] {
  const problems: string[] = [];
  const want = e.outcome;
  if (want.ok) {
    if (!o.ok) return [`expected a ${want.status} response, got ${o.netError ?? 'no response'}`];
    if (o.status !== want.status) problems.push(`status ${o.status}, expected ${want.status}`);
    if (o.protocol !== want.protocol) problems.push(`protocol ${o.protocol}, expected ${want.protocol}`);
    if (o.nextHopProtocol !== want.protocol) {
      problems.push(`nextHopProtocol ${o.nextHopProtocol}, expected ${want.protocol}`);
    }
    if (o.tlsVersion !== want.tlsVersion) problems.push(`TLS ${o.tlsVersion}, expected ${want.tlsVersion}`);
    if (want.ciphers && !want.ciphers.includes(o.cipher ?? '')) {
      problems.push(`cipher ${o.cipher}, expected one of ${want.ciphers.join(', ')}`);
    }
    if (want.keyExchange !== undefined && o.keyExchange !== want.keyExchange) {
      problems.push(`key exchange ${o.keyExchange}, expected ${want.keyExchange}`);
    }
    if (want.body !== undefined && o.body !== want.body) problems.push(`body ${JSON.stringify(o.body)} differs`);
    return problems;
  }
  if (o.ok) return [`expected ${want.netError}, got status ${o.status}`];
  const accepted = [want.netError, ...(want.alsoAccepted ?? [])];
  if (!accepted.includes(o.netError ?? '')) problems.push(`net error ${o.netError}, expected ${accepted.join(' or ')}`);
  if (want.serverError && !o.serverErrors.some((s) => s.includes(want.serverError as string))) {
    problems.push(`server logged ${o.serverErrors.join(', ') || 'no failed handshake'}, expected ${want.serverError}`);
  }
  if (want.certStatus) {
    const got = [...(o.certStatus ?? [])].sort().join(',');
    const expected = [...want.certStatus].sort().join(',');
    if (o.certStatus === null) problems.push('no certificate verification in the NetLog');
    else if (got !== expected) problems.push(`certificate status ${got || '(none)'}, expected ${expected}`);
  }
  return problems;
}
