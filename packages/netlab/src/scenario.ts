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
  const paths = new Set<string>();
  for (const route of server.routes) {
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
    if (e.outcome.ok && e.outcome.alpn !== null && !server.tls.alpn.includes(e.outcome.alpn)) {
      problems.push(`expectation "${e.name}" expects ALPN ${e.outcome.alpn}, which the server does not offer`);
    }
    if (e.outcome.ok && e.outcome.alpn === null && server.tls.alpn.length > 0 && e.client === 'http2') {
      problems.push(`expectation "${e.name}": an http2 client cannot succeed without ALPN`);
    }
  }
  return problems;
}
