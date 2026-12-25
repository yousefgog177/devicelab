/**
 * Node-client probes against a lab server: node:https for HTTP/1.1 and node:http2 for HTTP/2,
 * always connecting to 127.0.0.1 with the lab hostname as SNI and verification name, and trusting
 * only the run's test CA (never the system store, never anything installed system-wide).
 */
import { connect as http2Connect } from 'node:http2';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { ConnectionOptions, TLSSocket } from 'node:tls';
import { LAB_DOMAIN, type LabPki } from './pki.js';
import type { AlpnId, ScenarioExpectation, TlsVersion } from './scenario.js';
import type { LabServer } from './server.js';

export interface ProbeOptions {
  readonly client: 'https' | 'http2';
  readonly servername: string;
  readonly path: string;
  readonly alpn?: readonly AlpnId[];
  readonly minVersion?: TlsVersion;
  readonly maxVersion?: TlsVersion;
  /** Trusted CA PEM; when omitted the client trusts nothing but node's bundled roots. */
  readonly ca?: string;
  /** Client certificate and key PEM for mutual TLS. */
  readonly cert?: string;
  readonly key?: string;
  readonly timeoutMs?: number;
}

export type ProbeResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly alpn: string | null;
      readonly tlsVersion: string | null;
      readonly cipher: string | null;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
    }
  | {
      readonly ok: false;
      readonly errorCode: string;
      /** TLS alert description number (RFC 8446 section 6) when the error carried one. */
      readonly tlsAlert: number | null;
      readonly message: string;
    };

function flattenHeaders(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (k.startsWith(':') || v === undefined) continue;
    out[k] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

function failure(error: unknown): ProbeResult {
  const e = error as Error & { code?: string };
  const alert = /SSL alert number (\d+)/.exec(e.message);
  return { ok: false, errorCode: e.code ?? 'UNKNOWN', tlsAlert: alert ? Number(alert[1]) : null, message: e.message };
}

function tlsDetails(socket: TLSSocket) {
  return {
    alpn: socket.alpnProtocol || null,
    tlsVersion: socket.getProtocol() ?? null,
    cipher: socket.getCipher()?.name ?? null,
  };
}

export function probe(server: Pick<LabServer, 'host' | 'port'>, options: ProbeOptions): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const tls = {
    servername: options.servername,
    ...(options.ca ? { ca: options.ca } : {}),
    ...(options.cert && options.key ? { cert: options.cert, key: options.key } : {}),
    ...(options.minVersion ? { minVersion: options.minVersion } : {}),
    ...(options.maxVersion ? { maxVersion: options.maxVersion } : {}),
  };
  if (options.client === 'https') {
    return new Promise((resolve) => {
      // node:https forwards ALPNProtocols to tls.connect, but its RequestOptions type omits it.
      const requestOptions: RequestOptions & Pick<ConnectionOptions, 'ALPNProtocols'> = {
        host: server.host,
        port: server.port,
        path: options.path,
        method: 'GET',
        agent: false,
        headers: { host: `${options.servername}:${server.port}` },
        ALPNProtocols: [...(options.alpn ?? ['http/1.1'])],
        timeout: timeoutMs,
        ...tls,
      };
      const req = httpsRequest(requestOptions, (res) => {
        const details = tlsDetails(res.socket as TLSSocket);
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            ok: true,
            status: res.statusCode ?? 0,
            ...details,
            headers: flattenHeaders(res.headers),
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
        res.on('error', (e) => resolve(failure(e)));
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('probe timed out'), { code: 'ETIMEDOUT' })));
      req.on('error', (e) => resolve(failure(e)));
      req.end();
    });
  }
  return new Promise((resolve) => {
    let settled = false;
    const session = http2Connect(`https://${server.host}:${server.port}`, {
      ...tls,
      ALPNProtocols: [...(options.alpn ?? ['h2'])],
    });
    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      session.close();
      if (!result.ok) session.destroy();
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, errorCode: 'ETIMEDOUT', tlsAlert: null, message: 'probe timed out' }),
      timeoutMs,
    );
    session.on('error', (e) => finish(failure(e)));
    const req = session.request({
      ':method': 'GET',
      ':path': options.path,
      ':authority': `${options.servername}:${server.port}`,
    });
    // A failed handshake cancels the stream before the session reports the cause; give the session error precedence.
    req.on('error', (e) => setTimeout(() => finish(failure(e)), 50));
    req.on('response', (headers) => {
      const details = tlsDetails(session.socket as TLSSocket);
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () =>
        finish({
          ok: true,
          status: Number(headers[':status'] ?? 0),
          ...details,
          headers: flattenHeaders(headers),
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.end();
  });
}

/**
 * Runs one scenario expectation's probe (the comparison itself is left to the caller's test framework).
 * Pass the PKI (not only the CA PEM) for expectations that present a client certificate.
 */
export function probeExpectation(
  server: LabServer,
  expectation: ScenarioExpectation,
  pki: string | Pick<LabPki, 'caCertPem' | 'issueLeaf'>,
) {
  const caPem = typeof pki === 'string' ? pki : pki.caCertPem;
  let identity: { cert: string; key: string } | undefined;
  if (expectation.clientCert) {
    if (typeof pki === 'string')
      throw new Error(`netlab: "${expectation.name}" needs the PKI to issue a client certificate`);
    const leaf = pki.issueLeaf([`client.${LAB_DOMAIN}`], { usage: 'client', issuer: expectation.clientCert });
    identity = { cert: leaf.certPem, key: leaf.keyPem };
  }
  return probe(server, {
    client: expectation.client,
    servername: expectation.servername,
    path: expectation.path,
    ...(expectation.alpn ? { alpn: expectation.alpn } : {}),
    ...(expectation.clientTls?.minVersion ? { minVersion: expectation.clientTls.minVersion } : {}),
    ...(expectation.clientTls?.maxVersion ? { maxVersion: expectation.clientTls.maxVersion } : {}),
    ...(expectation.trustLabCa === false ? {} : { ca: caPem }),
    ...(identity ?? {}),
  });
}
