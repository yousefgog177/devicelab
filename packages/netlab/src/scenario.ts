/**
 * Scenario format for the network lab. A scenario is plain data: how the lab server is configured
 * (certificate names, TLS version range, ALPN list, routes) and what a client should observe
 * (`expect`), so the same table can drive node clients now and browsers later (plans/11).
 */

export type TlsVersion = 'TLSv1.2' | 'TLSv1.3';
export type AlpnId = 'h2' | 'http/1.1';

export interface ScenarioRoute {
  readonly path: string;
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Serve this many filler bytes instead of `body` (for transfer and shaping measurements). */
  readonly bodyBytes?: number;
  /** Server misbehaviour on this route (see faults.ts). Without it the route answers normally. */
  readonly fault?: RouteFault;
}

/**
 * Socket- and protocol-level misbehaviour on one route. HTTP/1.1 faults act on HTTP/1.1 requests and HTTP/2 faults on
 * HTTP/2 requests; a request in the other protocol is answered normally (so a client that falls back sees a response).
 */
export type RouteFault =
  /** Read the request, then reset the TCP connection (RST) without answering. */
  | { readonly kind: 'reset-before-response' }
  /** Send the status line, headers and `afterBytes` of a longer body, wait `waitMs`, then reset the TCP connection. */
  | { readonly kind: 'reset-mid-body'; readonly afterBytes: number; readonly waitMs?: number }
  /** Send headers and `afterBytes` of a longer body, then close cleanly (TLS close_notify and FIN). */
  | { readonly kind: 'truncated-body'; readonly framing: 'content-length' | 'chunked'; readonly afterBytes: number }
  /** Read the request, then close cleanly without sending a byte. */
  | { readonly kind: 'close-before-response' }
  /** Write these bytes verbatim instead of a response (truncated headers, a non-HTTP answer), then close cleanly. */
  | { readonly kind: 'raw-response'; readonly data: string }
  /** Read the request and never answer; the connection stays open until the client gives up. */
  | { readonly kind: 'stall' }
  /** Send the response head one byte at a time spread over `totalMs`, then the body. */
  | { readonly kind: 'slow-headers'; readonly totalMs: number }
  /**
   * HTTP/2: send GOAWAY with this error code instead of answering, then close the connection. The last-stream-id is
   * the request's own stream: node:http2 substitutes the last processed stream for 0 (Http2Session::Goaway), so a
   * GOAWAY that leaves the request unprocessed cannot be sent; \`h2-rst-stream\` REFUSED_STREAM covers refusal.
   */
  | { readonly kind: 'h2-goaway'; readonly errorCode: 'NO_ERROR' | 'PROTOCOL_ERROR' | 'HTTP_1_1_REQUIRED' }
  /** HTTP/2: reset the stream with RST_STREAM; with `afterBytes`, after the headers and that much of the body. */
  | {
      readonly kind: 'h2-rst-stream';
      readonly errorCode: 'REFUSED_STREAM' | 'INTERNAL_ERROR' | 'CANCEL';
      readonly afterBytes?: number;
    };

/** Misbehaviour during the TLS handshake, applied to every connection of a scenario (see faults.ts). */
export type HandshakeFault =
  /** After the ClientHello, send a plaintext fatal alert with this description number (RFC 8446 section 6) and close. */
  | { readonly kind: 'alert'; readonly alert: number }
  /** After the ClientHello, reset the TCP connection. */
  | { readonly kind: 'reset' }
  /** After the ClientHello, close the TCP connection (FIN) without a reply. */
  | { readonly kind: 'close' };

/**
 * A link between the client and a lab server, applied by a loopback shaping proxy in front of it (shaping.ts). Field
 * names follow the profile schema's `network.shaping.custom` (rttMs, downKbps, upKbps).
 */
export interface LinkShape {
  /** Round-trip time the link adds: half on the way to the server, half on the way back. */
  readonly rttMs?: number;
  /** Server-to-client rate in kbit/s (1 kbit = 1000 bits). Default unlimited. */
  readonly downKbps?: number;
  /** Client-to-server rate in kbit/s. Default unlimited. */
  readonly upKbps?: number;
  /**
   * Loss-like stalls on the downstream: after every `everyBytes` bytes, delivery pauses for `ms`, as a lost segment
   * and its retransmission timeout block a TCP stream (head-of-line). Deterministic, so a run can be checked exactly.
   */
  readonly stall?: { readonly everyBytes: number; readonly ms: number };
}

/** An inclusive range; a missing bound is open. */
export interface Range {
  readonly min?: number;
  readonly max?: number;
}

export interface ScenarioServer {
  /** subjectAltName entries of the server certificate; `lab.test` names and loopback IPs only. */
  readonly certNames: readonly string[];
  /** Server certificate variant. Default: valid now, issued by the trusted lab CA, leaf only. */
  readonly cert?: {
    /** `untrusted`: signed by a second lab CA that clients are not given. */
    readonly issuer?: 'lab' | 'untrusted';
    /** `expired`: notAfter in the past; `not-yet-valid`: notBefore in the future. */
    readonly validity?: 'valid' | 'expired' | 'not-yet-valid';
    /** Send the issuing CA certificate after the leaf (a full chain ending in a self-signed root). */
    readonly sendIssuer?: boolean;
  };
  readonly tls: {
    readonly minVersion?: TlsVersion;
    readonly maxVersion?: TlsVersion;
    /**
     * ALPN protocols the server accepts, in preference order. Empty: the server takes part in no
     * ALPN negotiation at all (HTTP/1.1 only). `['h2']` alone: HTTP/2 only, no HTTP/1.1 fallback.
     */
    readonly alpn: readonly AlpnId[];
    /** `required`: mutual TLS; the client must present a certificate issued by the lab CA. */
    readonly clientCert?: 'required';
  };
  readonly routes: readonly ScenarioRoute[];
  /** Misbehave during every TLS handshake (the routes are then never reached). */
  readonly handshakeFault?: HandshakeFault;
  /** Put a shaping proxy in front of the server: clients connect to it and see this link. */
  readonly shaping?: LinkShape;
}

/** One client probe and its expected outcome. */
export interface ScenarioExpectation {
  readonly name: string;
  /** `https`: node:https (HTTP/1.1); `http2`: node:http2 client session. */
  readonly client: 'https' | 'http2';
  /** SNI and certificate-verification name. */
  readonly servername: string;
  readonly path: string;
  /** ALPN the client offers; default `['http/1.1']` for https and `['h2']` for http2. */
  readonly alpn?: readonly AlpnId[];
  readonly clientTls?: { readonly minVersion?: TlsVersion; readonly maxVersion?: TlsVersion };
  /** Whether the client trusts the run's test CA. Default true. */
  readonly trustLabCa?: boolean;
  /** Client certificate to present: issued by the lab CA or by the untrusted second CA. Default none. */
  readonly clientCert?: 'lab' | 'untrusted';
  /** Client timeout; default 5 s. A probe that runs out reports `ETIMEDOUT`. */
  readonly timeoutMs?: number;
  /** Wall-clock time of the whole probe (connect, handshake, request, body) in milliseconds. */
  readonly durationMs?: Range;
  readonly outcome:
    | {
        readonly ok: true;
        readonly status: number;
        /** Negotiated ALPN protocol; null when none was negotiated (HTTP/1.1 then). */
        readonly alpn: AlpnId | null;
        readonly tlsVersion: TlsVersion;
        readonly headers?: Readonly<Record<string, string>>;
        readonly body?: string;
      }
    | {
        readonly ok: false;
        /** Node error code the client sees (`error.code`). */
        readonly errorCode: string;
        /** TLS alert description number the client received, when the failure is an alert. */
        readonly tlsAlert?: number;
        /** Whether the server should log a failed handshake for this probe. */
        readonly serverSeesTlsError?: boolean;
      };
}

export interface Scenario {
  readonly id: string;
  readonly description: string;
  /** Where the behaviour is specified, e.g. `plans/11 section 4.8`. */
  readonly reference: string;
  readonly server: ScenarioServer;
  readonly expect: readonly ScenarioExpectation[];
}

/** Structural checks a scenario must pass before a server is started. Returns problems; empty means valid. */
export function validateScenario(scenario: Scenario): string[] {
  const problems: string[] = [];
  const { server } = scenario;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(scenario.id)) problems.push(`id "${scenario.id}" is not kebab-case`);
  if (server.certNames.length === 0) problems.push('server.certNames is empty');
  if (new Set(server.tls.alpn).size !== server.tls.alpn.length) problems.push('server.tls.alpn has duplicates');
  if (server.cert?.sendIssuer && server.cert.issuer !== 'untrusted') {
    problems.push('server.cert.sendIssuer is only meaningful with the untrusted issuer');
  }
  const order: Record<TlsVersion, number> = { 'TLSv1.2': 2, 'TLSv1.3': 3 };
  if (server.tls.minVersion && server.tls.maxVersion && order[server.tls.minVersion] > order[server.tls.maxVersion]) {
    problems.push('server.tls.minVersion is above maxVersion');
  }
  const speaksH1 = server.tls.alpn.length === 0 || server.tls.alpn.includes('http/1.1');
  const speaksH2 = server.tls.alpn.includes('h2');
  if (server.handshakeFault?.kind === 'alert') {
    const { alert } = server.handshakeFault;
    if (!Number.isInteger(alert) || alert < 0 || alert > 255) problems.push(`handshake alert ${alert} is not a byte`);
  }
  const shape = server.shaping;
  if (shape) {
    for (const [k, v] of Object.entries({ rttMs: shape.rttMs, downKbps: shape.downKbps, upKbps: shape.upKbps })) {
      if (v !== undefined && !(Number.isFinite(v) && v >= 0)) problems.push(`shaping.${k} must be a number >= 0`);
    }
    if (shape.downKbps === 0 || shape.upKbps === 0) problems.push('shaping rates must be above 0 (omit for unlimited)');
    if (shape.stall && !(shape.stall.everyBytes > 0 && shape.stall.ms >= 0)) {
      problems.push('shaping.stall needs everyBytes > 0 and ms >= 0');
    }
  }
  const paths = new Set<string>();
  for (const route of server.routes) {
    const fault = route.fault;
    if (fault?.kind.startsWith('h2-') && !speaksH2) {
      problems.push(`route "${route.path}" has an HTTP/2 fault but the server does not offer h2`);
    } else if (fault && !fault.kind.startsWith('h2-') && !speaksH1) {
      problems.push(`route "${route.path}" has an HTTP/1.1 fault but the server does not speak HTTP/1.1`);
    }
    if (route.bodyBytes !== undefined && !(Number.isInteger(route.bodyBytes) && route.bodyBytes >= 0)) {
      problems.push(`route "${route.path}" bodyBytes must be a whole number >= 0`);
    }
    const bodyLength = route.bodyBytes ?? new TextEncoder().encode(route.body ?? '').length;
    if (fault && 'afterBytes' in fault && fault.afterBytes !== undefined && !(fault.afterBytes < bodyLength)) {
      problems.push(`route "${route.path}": the fault's afterBytes must be below the body length ${bodyLength}`);
    }
    if (!route.path.startsWith('/')) problems.push(`route "${route.path}" must start with /`);
    if (paths.has(route.path)) problems.push(`route "${route.path}" is duplicated`);
    paths.add(route.path);
    if (!Number.isInteger(route.status) || route.status < 100 || route.status > 599) {
      problems.push(`route "${route.path}" has invalid status ${route.status}`);
    }
  }
  const names = new Set<string>();
  for (const e of scenario.expect) {
    if (names.has(e.name)) problems.push(`expectation "${e.name}" is duplicated`);
    names.add(e.name);
    if (e.durationMs?.min !== undefined && e.durationMs.max !== undefined && e.durationMs.min > e.durationMs.max) {
      problems.push(`expectation "${e.name}" has durationMs.min above max`);
    }
    if (e.outcome.ok && e.outcome.alpn !== null && !server.tls.alpn.includes(e.outcome.alpn)) {
      problems.push(`expectation "${e.name}" expects ALPN ${e.outcome.alpn}, which the server does not offer`);
    }
    if (e.outcome.ok && e.outcome.alpn === null && server.tls.alpn.length > 0 && e.client === 'http2') {
      problems.push(`expectation "${e.name}": an http2 client cannot succeed without ALPN`);
    }
  }
  return problems;
}
