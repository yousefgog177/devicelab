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

import { outOfRange } from './probe.js';
import type { LinkShape, Range } from './scenario.js';
import { LINK_200MS_4MBIT } from './shaping-scenarios.js';

export type BrowserTrust = 'leaf-spki' | 'none';

/**
 * Bounds on the navigation's resource timing (`PerformanceNavigationTiming`), in milliseconds unless named otherwise:
 * - `tlsMs`: connectEnd - secureConnectionStart (the TLS handshake);
 * - `waitMs`: responseStart - requestStart (request sent to first response byte);
 * - `downloadMs`: responseEnd - responseStart;
 * - `downloadKbps`: encodedBodySize * 8 / downloadMs (kbit/s);
 * - `totalMs`: responseEnd - startTime.
 */
export interface TimingExpectation {
  readonly tlsMs?: Range;
  readonly waitMs?: Range;
  readonly downloadMs?: Range;
  readonly downloadKbps?: Range;
  readonly totalMs?: Range;
}

export interface NavigationTiming {
  readonly connectMs: number | null;
  readonly tlsMs: number | null;
  readonly waitMs: number | null;
  readonly downloadMs: number | null;
  readonly downloadKbps: number | null;
  readonly totalMs: number | null;
  readonly bodyBytes: number | null;
}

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
  /** Navigation timeout for this expectation (default: the run's, 15 s). `netError: 'TIMEOUT'` expects it to run out. */
  readonly timeoutMs?: number;
  /**
   * Throttle the navigation with CDP `Network.emulateNetworkConditions`: `latency` = rttMs, `downloadThroughput` and
   * `uploadThroughput` = the rates in bytes/s (unlimited when omitted). Stalls are not expressible there.
   */
  readonly throttle?: LinkShape;
  /** How many times the lab server must apply its fault during the navigation (a retrying client applies it again). */
  readonly serverFaults?: Range;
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
        readonly timing?: TimingExpectation;
      }
    | {
        readonly ok: false;
        /**
         * Net error name without `net::`, or `TIMEOUT`: no outcome within `timeoutMs` (the runner's own marker; //net
         * has no timeout for a response once the request is sent).
         */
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
  /** Faults the lab server applied during this navigation. */
  readonly serverFaults: number;
  /** Requests the lab server received during this navigation. */
  readonly serverRequests: number;
  /** Resource timing of the navigation, when a document was committed. */
  readonly timing: NavigationTiming | null;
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
  closed: 'net-errors.json ERR_CONNECTION_CLOSED (-100, net_error_list.h 155-156: "corresponding to a TCP FIN")',
  reset: 'net-errors.json ERR_CONNECTION_RESET (-101, net_error_list.h 158-159: "corresponding to a TCP RST")',
  empty:
    'net-errors.json ERR_EMPTY_RESPONSE (-324, net_error_list.h 661-662: "closed the connection without sending any data")',
  lengthMismatch:
    'net-errors.json ERR_CONTENT_LENGTH_MISMATCH (-354, net_error_list.h 760-762: fewer body bytes than Content-Length when the connection is closed)',
  chunked:
    'net-errors.json ERR_INCOMPLETE_CHUNKED_ENCODING (-355, net_error_list.h 764-766: the terminating zero-length chunk was never sent)',
  headersTruncated:
    'net-errors.json ERR_RESPONSE_HEADERS_TRUNCATED (-357, net_error_list.h 771-772: "The HTTP headers were truncated by an EOF")',
  invalidResponse:
    'net-errors.json ERR_INVALID_HTTP_RESPONSE (-370, net_error_list.h 815-817: not an HTTP/1.x response, and not treated as HTTP/0.9)',
  h2Protocol: 'net-errors.json ERR_HTTP2_PROTOCOL_ERROR (-337, net_error_list.h 699-700)',
  refused:
    'net-errors.json ERR_HTTP2_SERVER_REFUSED_STREAM (-351, net_error_list.h 746-751: GOAWAY NO_ERROR with a lower Last-Stream-ID, or RST_STREAM REFUSED_STREAM)',
  http11Required: 'net-errors.json ERR_HTTP_1_1_REQUIRED (-365, net_error_list.h 797-798)',
  unrecognizedName: 'net-errors.json ERR_SSL_UNRECOGNIZED_NAME_ALERT (-159, net_error_list.h 350-351)',
} as const;
const SPKI_SWITCH =
  'net-knobs.json trust.ignoreCertificateErrors: a listed SPKI hash in the chain makes Chromium ignore the verification error';

/** The browser rejects the certificate in the handshake with a certificate_unknown alert (46); node logs it so. */
const CERT_ALERT = 'ALERT_CERTIFICATE_UNKNOWN';

const trustedH2 = (body = 'ok\n') =>
  ({ ok: true, status: 200, protocol: 'h2', tlsVersion: 'TLS 1.3', ciphers: TLS13_CIPHERS, body }) as const;
const trustedH1 = (body = 'ok\n') =>
  ({ ok: true, status: 200, protocol: 'http/1.1', tlsVersion: 'TLS 1.3', ciphers: TLS13_CIPHERS, body }) as const;
const fail = (netError: string, alsoAccepted?: readonly string[]) =>
  ({ ok: false, netError, ...(alsoAccepted ? { alsoAccepted } : {}) }) as const;
const once = { min: 1, max: 1 } as const;

/** `/256k` over the shaping proxy's link or CDP throttling at 4,000 kbit/s: within 15% of the rate. */
const RATE_4MBIT = { min: 3400, max: 4600 } as const;
const CDP_THROTTLING =
  'CDP Network.emulateNetworkConditions (Network.pdl at 161.0.8219.4, deprecated but present): "latency: Minimum latency from request sent to response headers received (ms)"; "downloadThroughput: Maximal aggregated download throughput (bytes/sec)"';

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
  'fault-tcp-reset': [
    {
      name: 'the plain route loads over HTTP/1.1',
      host: 'reset.lab.test',
      path: '/',
      trust: 'leaf-spki',
      outcome: trustedH1(),
      reference: 'Control: the server offers only http/1.1 (RFC 7301)',
    },
    {
      name: 'reset before the response: ERR_CONNECTION_RESET, not retried on a fresh connection',
      host: 'reset.lab.test',
      path: '/reset-before-response',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_CONNECTION_RESET'),
      reference: `${ERR.reset}; HttpNetworkTransaction resends after a reset before any response byte only on a socket that counts as reused; with network prediction off (chromium.ts) the navigation opens a fresh one. With prediction on, Edge used a preconnected socket and resent once (2 faults)`,
    },
    {
      name: 'reset after 2 KiB of the body: ERR_CONNECTION_RESET after the document committed',
      host: 'reset.lab.test',
      path: '/reset-mid-body',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_CONNECTION_RESET'),
      reference: `${ERR.reset}; the response head was received, so the failure arrives as Network.loadingFailed of the committed document, not as Page.navigate errorText`,
    },
  ],
  'fault-truncated-body': [
    {
      name: 'Content-Length 8192, 4096 bytes, clean close: ERR_CONTENT_LENGTH_MISMATCH',
      host: 'truncated.lab.test',
      path: '/content-length',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_CONTENT_LENGTH_MISMATCH'),
      reference: ERR.lengthMismatch,
    },
    {
      name: 'chunked without the terminating chunk, clean close: ERR_INCOMPLETE_CHUNKED_ENCODING',
      host: 'truncated.lab.test',
      path: '/chunked',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_INCOMPLETE_CHUNKED_ENCODING'),
      reference: ERR.chunked,
    },
  ],
  'fault-malformed-response': [
    {
      name: 'closed without a response byte: ERR_EMPTY_RESPONSE',
      host: 'malformed.lab.test',
      path: '/empty',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_EMPTY_RESPONSE'),
      reference: `${ERR.empty}; not resent, for the same reason as the reset before the response`,
    },
    {
      name: 'header block cut off by the close: ERR_RESPONSE_HEADERS_TRUNCATED',
      host: 'malformed.lab.test',
      path: '/headers-truncated',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_RESPONSE_HEADERS_TRUNCATED'),
      reference: ERR.headersTruncated,
    },
    {
      name: 'a non-HTTP answer on a non-default port: ERR_INVALID_HTTP_RESPONSE',
      host: 'malformed.lab.test',
      path: '/not-http',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_INVALID_HTTP_RESPONSE'),
      reference: `${ERR.invalidResponse}; Chromium accepts HTTP/0.9 only on the scheme's default port, and lab ports are ephemeral`,
    },
  ],
  'fault-stall': [
    {
      name: 'no answer: still pending after 3 s (no response timeout in //net)',
      host: 'stall.lab.test',
      path: '/stall',
      trust: 'leaf-spki',
      timeoutMs: 3000,
      serverFaults: once,
      outcome: fail('TIMEOUT'),
      reference:
        'net-errors.json has ERR_TIMED_OUT (-7) and ERR_CONNECTION_TIMED_OUT (-118) for connect-phase timeouts only; once the request is sent, //net waits for the response without a deadline, so the navigation is still pending when the runner gives up',
    },
    {
      name: 'a head dribbled over 1.2 s still loads',
      host: 'stall.lab.test',
      path: '/slow-headers',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: { ...trustedH1('slow\n'), timing: { totalMs: { min: 1100 } } },
      reference:
        'Chromium has no header timeout: HttpStreamParser reads the head until the blank line, however slowly it comes',
    },
  ],
  'fault-h2-goaway': [
    {
      name: 'GOAWAY NO_ERROR naming the request, then close: the stream dies with the connection',
      host: 'goaway.lab.test',
      path: '/goaway-no-error',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_CONNECTION_CLOSED'),
      reference: `${ERR.closed}; RFC 9113 6.8: the request's stream is at or below the last-stream-id, so it counts as possibly processed and is not refused; the connection then ends`,
    },
    {
      name: 'GOAWAY PROTOCOL_ERROR naming the request, then close: also ERR_CONNECTION_CLOSED',
      host: 'goaway.lab.test',
      path: '/goaway-protocol-error',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_CONNECTION_CLOSED'),
      reference: `${ERR.closed}; RFC 9113 6.8: the GOAWAY's error code concerns the streams above its last-stream-id, which here are none, so the request's stream ends with the connection like the NO_ERROR case (observed in Edge 159; ERR_HTTP2_PROTOCOL_ERROR, -337, would need a stream above the last-stream-id)`,
    },
    {
      name: 'GOAWAY HTTP_1_1_REQUIRED: the browser retries over HTTP/1.1 and loads',
      host: 'goaway.lab.test',
      path: '/goaway-http11-required',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: trustedH1(),
      reference: `${ERR.http11Required}; HttpNetworkTransaction handles it by marking the server as HTTP/1.1-only and resending with ALPN http/1.1, where the fault does not apply`,
    },
  ],
  'fault-h2-rst-stream': [
    {
      name: 'RST_STREAM REFUSED_STREAM: retried, then ERR_HTTP2_SERVER_REFUSED_STREAM',
      host: 'rst.lab.test',
      path: '/rst-refused',
      trust: 'leaf-spki',
      serverFaults: { min: 2 },
      outcome: fail('ERR_HTTP2_SERVER_REFUSED_STREAM'),
      reference: `${ERR.refused}; a refused stream was not processed, so HttpNetworkTransaction resends it (a bounded number of times) before reporting the error`,
    },
    {
      name: 'RST_STREAM INTERNAL_ERROR: ERR_HTTP2_PROTOCOL_ERROR',
      host: 'rst.lab.test',
      path: '/rst-internal',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_HTTP2_PROTOCOL_ERROR'),
      reference: `${ERR.h2Protocol}; SpdySession::OnRstStream maps error codes other than NO_ERROR, REFUSED_STREAM and HTTP_1_1_REQUIRED to it`,
    },
    {
      name: 'RST_STREAM INTERNAL_ERROR after the head and 2 KiB: the document ends with what arrived, no net error',
      host: 'rst.lab.test',
      path: '/rst-mid-body',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: { ok: true, status: 200, protocol: 'h2', tlsVersion: 'TLS 1.3', timing: { downloadMs: { min: 100 } } },
      reference:
        'Observed in Edge 159 (BROWSER-RESULTS.md, 3 of 3 runs): the reset ends the committed document after the 2,048 bytes sent, with Network.loadingFinished rather than loadingFailed, although Content-Length promised 8,192 and the same code before the head gives ERR_HTTP2_PROTOCOL_ERROR. The //net code path was not traced; responseEnd falls at the reset (150 ms after the data)',
    },
    {
      name: 'RST_STREAM CANCEL after the head and 2 KiB: the same',
      host: 'rst.lab.test',
      path: '/rst-cancel-mid-body',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: { ok: true, status: 200, protocol: 'h2', tlsVersion: 'TLS 1.3', timing: { downloadMs: { min: 100 } } },
      reference: 'Observed in Edge 159 as for INTERNAL_ERROR above (CANCEL, 0x8)',
    },
  ],
  'fault-tls-alert': [
    {
      name: 'unrecognized_name alert in answer to the ClientHello: ERR_SSL_UNRECOGNIZED_NAME_ALERT',
      host: 'alert.lab.test',
      path: '/',
      trust: 'leaf-spki',
      serverFaults: once,
      outcome: fail('ERR_SSL_UNRECOGNIZED_NAME_ALERT'),
      reference: `${ERR.unrecognizedName}; MapOpenSSLErrorSSL maps SSL_R_TLSV1_UNRECOGNIZED_NAME (alert 112) to it`,
    },
  ],
  'fault-handshake-reset': [
    {
      name: 'TCP reset in answer to the ClientHello: ERR_CONNECTION_RESET',
      host: 'hsreset.lab.test',
      path: '/',
      trust: 'leaf-spki',
      serverFaults: { min: 1, max: 2 },
      outcome: fail('ERR_CONNECTION_RESET'),
      reference: `${ERR.reset}; Edge 159 tries a second connection before reporting it (2 faults on every run, BROWSER-RESULTS.md)`,
    },
  ],
  'fault-handshake-close': [
    {
      name: 'FIN in answer to the ClientHello: ERR_CONNECTION_CLOSED',
      host: 'hsclose.lab.test',
      path: '/',
      trust: 'leaf-spki',
      serverFaults: { min: 1, max: 2 },
      outcome: fail('ERR_CONNECTION_CLOSED'),
      reference: `${ERR.closed}; an EOF during the handshake is reported as the connection closing; Edge 159 tries a second connection first, as for the reset`,
    },
  ],
  'shaping-link': [
    {
      name: '256 KiB over the shaped link: the TLS handshake and the wait each take one RTT, the body arrives at 4,000 kbit/s',
      host: 'shaped.lab.test',
      path: '/256k',
      trust: 'leaf-spki',
      outcome: {
        ok: true,
        status: 200,
        protocol: 'h2',
        tlsVersion: 'TLS 1.3',
        timing: { tlsMs: { min: 190, max: 300 }, waitMs: { min: 190, max: 320 }, downloadKbps: RATE_4MBIT },
      },
      reference:
        'Resource Timing: connectEnd - secureConnectionStart spans the TLS 1.3 handshake (1 RTT, RFC 8446 2); responseStart - requestStart spans one RTT; the shaping proxy model (shaping.ts) gives 200 ms RTT and 4,000 kbit/s',
    },
  ],
  'shaping-stalls': [
    {
      name: '256 KiB with a 250 ms stall per 64 KiB: about 1 s of download, short handshake',
      host: 'stalls.lab.test',
      path: '/256k',
      trust: 'leaf-spki',
      outcome: {
        ok: true,
        status: 200,
        protocol: 'h2',
        tlsVersion: 'TLS 1.3',
        timing: { tlsMs: { min: 38, max: 120 }, downloadMs: { min: 700, max: 1300 } },
      },
      reference:
        'The shaping proxy model (shaping.ts): 40 ms RTT, 4 stalls of 250 ms in a 262,144-byte body; at most one of them can fall before responseStart',
    },
  ],
  'shaping-cdp-throttle': [
    {
      name: 'unthrottled control: 256 KiB arrives in well under a second',
      host: 'throttle.lab.test',
      path: '/256k',
      trust: 'leaf-spki',
      outcome: {
        ok: true,
        status: 200,
        protocol: 'h2',
        tlsVersion: 'TLS 1.3',
        timing: { tlsMs: { max: 100 }, downloadMs: { max: 300 } },
      },
      reference: 'Control for the throttled expectation: loopback without shaping',
    },
    {
      name: 'CDP throttling at 200 ms and 4,000 kbit/s: latency before the response, rate on the body, handshake untouched',
      host: 'throttle.lab.test',
      path: '/256k',
      trust: 'leaf-spki',
      throttle: LINK_200MS_4MBIT,
      outcome: {
        ok: true,
        status: 200,
        protocol: 'h2',
        tlsVersion: 'TLS 1.3',
        timing: { tlsMs: { max: 100 }, waitMs: { min: 190 }, downloadKbps: RATE_4MBIT },
      },
      reference: `${CDP_THROTTLING}; the emulation acts on requests in the network service, after the connection is set up, so the TLS handshake is not delayed (compare shaping-link, where it takes one RTT)`,
    },
  ],
};

/** Differences between an expectation and what the browser did; empty when it matches. */
export function compareBrowserObservation(e: BrowserExpectation, o: BrowserObservation): string[] {
  const problems = compareOutcome(e, o);
  problems.push(...outOfRange('server faults', o.serverFaults, e.serverFaults));
  return problems;
}

function compareOutcome(e: BrowserExpectation, o: BrowserObservation): string[] {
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
    const t = want.timing;
    if (t) {
      problems.push(
        ...outOfRange('tls ms', o.timing?.tlsMs, t.tlsMs),
        ...outOfRange('wait ms', o.timing?.waitMs, t.waitMs),
        ...outOfRange('download ms', o.timing?.downloadMs, t.downloadMs),
        ...outOfRange('download kbit/s', o.timing?.downloadKbps, t.downloadKbps),
        ...outOfRange('total ms', o.timing?.totalMs, t.totalMs),
      );
    }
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
