/**
 * Lab servers: one HTTPS server per scenario on 127.0.0.1 and an ephemeral port. A scenario that
 * offers `h2` gets a node:http2 secure server (with HTTP/1.1 fallback only when `http/1.1` is
 * offered too); an HTTP/1.1-only or no-ALPN scenario gets a node:https server. The certificate can
 * be expired, not yet valid or from an untrusted CA, and the server can require client certificates.
 * Every handshake and request is logged with the protocol details tests need (ALPN, TLS version, cipher, SNI).
 *
 * The TLS server never listens itself: a plain TCP server accepts each connection and hands it over, so the raw TCP
 * socket stays reachable for fault injection (faults.ts: resets, handshake faults). A scenario with `shaping` gets a
 * shaping proxy in front (shaping.ts); `port` is then the proxy's port and `originPort` the server's own.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createSecureServer, type Http2ServerRequest, type Http2ServerResponse } from 'node:http2';
import { createServer as createHttpsServer } from 'node:https';
import { type AddressInfo, createServer as createTcpServer, type Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { applyHandshakeFault, applyRouteFault, type FaultLogEntry, faultApplies, routeBody } from './faults.js';
import type { LabPki } from './pki.js';
import { type Scenario, validateScenario } from './scenario.js';
import { type ShapingProxy, startShapingProxy } from './shaping.js';

export interface ConnectionLogEntry {
  readonly time: number;
  readonly ok: boolean;
  /** SNI the client sent, or null. */
  readonly sni: string | null;
  readonly alpn: string | null;
  readonly tlsVersion: string | null;
  readonly cipher: string | null;
  /** Handshake error code when `ok` is false. */
  readonly error?: string;
}

export interface RequestLogEntry {
  readonly time: number;
  readonly scenario: string;
  readonly method: string;
  readonly path: string;
  readonly httpVersion: string;
  readonly authority: string | null;
  readonly sni: string | null;
  readonly alpn: string | null;
  readonly tlsVersion: string | null;
  readonly cipher: string | null;
  /** Subject CN of the verified client certificate (mutual TLS), or null. */
  readonly clientCert: string | null;
  readonly status: number;
}

export interface LabServer {
  readonly scenario: Scenario;
  readonly host: '127.0.0.1';
  /** The port clients connect to: the shaping proxy's when the scenario has `shaping`, else the server's own. */
  readonly port: number;
  /** The server's own port (equal to `port` without shaping). */
  readonly originPort: number;
  readonly connections: readonly ConnectionLogEntry[];
  readonly requests: readonly RequestLogEntry[];
  /** Faults the server applied, in order. */
  readonly faults: readonly FaultLogEntry[];
  /** The shaping proxy in front of the server, when the scenario has `shaping`. */
  readonly link: ShapingProxy | null;
  /** PEM of the leaf certificate the server presents (browser runs derive the SPKI hash they trust from it). */
  readonly certificatePem: string;
  close(): Promise<void>;
}

type AnyRequest = IncomingMessage | Http2ServerRequest;
type AnyResponse = ServerResponse | Http2ServerResponse;

function tlsSocketOf(req: AnyRequest): TLSSocket {
  if ('stream' in req && req.stream) return req.stream.session?.socket as TLSSocket;
  return req.socket as TLSSocket;
}

function describeSocket(socket: TLSSocket) {
  return {
    sni: (socket as TLSSocket & { servername?: string | false }).servername || null,
    alpn: socket.alpnProtocol || null,
    tlsVersion: socket.getProtocol() ?? null,
    cipher: socket.getCipher()?.name ?? null,
  };
}

function clientCertCn(socket: TLSSocket): string | null {
  if (!socket.authorized) return null;
  const cn = socket.getPeerCertificate()?.subject?.CN;
  return (Array.isArray(cn) ? cn[0] : cn) ?? null;
}

export async function startLabServer(scenario: Scenario, pki: LabPki): Promise<LabServer> {
  const problems = validateScenario(scenario);
  if (problems.length > 0) throw new Error(`netlab: invalid scenario ${scenario.id}: ${problems.join('; ')}`);

  const { tls, routes, certNames, cert } = scenario.server;
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const dates =
    cert?.validity === 'expired'
      ? { notBefore: new Date(now - 10 * day), notAfter: new Date(now - day) }
      : cert?.validity === 'not-yet-valid'
        ? { notBefore: new Date(now + day), notAfter: new Date(now + 10 * day) }
        : {};
  const leaf = pki.issueLeaf(certNames, { issuer: cert?.issuer ?? 'lab', ...dates });
  const connections: ConnectionLogEntry[] = [];
  const requests: RequestLogEntry[] = [];
  const faults: FaultLogEntry[] = [];
  const logFault = (entry: FaultLogEntry): void => {
    faults.push(entry);
  };

  const handler = (req: AnyRequest, res: AnyResponse): void => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const route = routes.find((r) => r.path === path);
    const status = route?.status ?? 404;
    const socket = tlsSocketOf(req);
    const authority = ('authority' in req ? req.authority : undefined) ?? req.headers.host ?? null;
    requests.push({
      time: Date.now(),
      scenario: scenario.id,
      method: req.method ?? 'GET',
      path,
      httpVersion: req.httpVersion,
      authority,
      ...describeSocket(socket),
      clientCert: clientCertCn(socket),
      status,
    });
    const headers: Record<string, string> = { ...(route?.headers ?? { 'content-type': 'text/plain' }) };
    if (route?.fault && faultApplies(route.fault, req.httpVersion)) {
      logFault({ time: Date.now(), kind: route.fault.kind, path, httpVersion: req.httpVersion });
      const rawSocket = (socket as TLSSocket & { _parent?: Socket | null })._parent ?? undefined;
      applyRouteFault(route.fault, req, res, { route, headers, tlsSocket: socket, rawSocket });
      return;
    }
    const body = route ? routeBody(route) : Buffer.from('netlab: no such route\n');
    headers['content-length'] = String(body.length);
    (res as ServerResponse).writeHead(status, headers);
    (res as ServerResponse).end(body);
  };

  const tlsOptions = {
    key: leaf.keyPem,
    cert: cert?.sendIssuer ? `${leaf.certPem.trimEnd()}\n${leaf.issuerCertPem}` : leaf.certPem,
    // node:https defaults ALPNProtocols to ['http/1.1']; an explicit empty list sends no ALPN extension.
    ALPNProtocols: [...tls.alpn],
    // Mutual TLS: only certificates issued by the run's lab CA are accepted.
    ...(tls.clientCert === 'required' ? { requestCert: true, rejectUnauthorized: true, ca: pki.caCertPem } : {}),
    ...(tls.minVersion ? { minVersion: tls.minVersion } : {}),
    ...(tls.maxVersion ? { maxVersion: tls.maxVersion } : {}),
  };
  const server = tls.alpn.includes('h2')
    ? createSecureServer({ ...tlsOptions, allowHTTP1: tls.alpn.includes('http/1.1') }, handler)
    : createHttpsServer(tlsOptions, handler);

  const sockets = new Set<TLSSocket>();
  server.on('secureConnection', (socket: TLSSocket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    connections.push({ time: Date.now(), ok: true, ...describeSocket(socket) });
  });
  server.on('tlsClientError', (error: Error & { code?: string }, socket: TLSSocket) => {
    connections.push({
      time: Date.now(),
      ok: false,
      sni: (socket as TLSSocket & { servername?: string | false }).servername || null,
      alpn: null,
      tlsVersion: null,
      cipher: null,
      error: error.code ?? error.message,
    });
  });

  // The TCP front: accepts connections and hands them to the TLS server, or answers the ClientHello itself when the
  // scenario has a handshake fault.
  const rawSockets = new Set<Socket>();
  const front = createTcpServer({ noDelay: true }, (raw) => {
    rawSockets.add(raw);
    raw.once('close', () => rawSockets.delete(raw));
    // Resets are part of the fault scenarios; the TLS layer reports what matters.
    raw.on('error', () => undefined);
    const fault = scenario.server.handshakeFault;
    if (fault) applyHandshakeFault(raw, fault, logFault);
    else server.emit('connection', raw);
  });
  await new Promise<void>((resolve, reject) => {
    front.once('error', reject);
    front.listen(0, '127.0.0.1', () => {
      front.off('error', reject);
      resolve();
    });
  });
  const originPort = (front.address() as AddressInfo).port;
  let link: ShapingProxy | null = null;
  if (scenario.server.shaping) {
    try {
      link = await startShapingProxy({ host: '127.0.0.1', port: originPort }, scenario.server.shaping);
    } catch (error) {
      front.close();
      throw error;
    }
  }

  return {
    scenario,
    host: '127.0.0.1',
    port: link?.port ?? originPort,
    originPort,
    connections,
    requests,
    faults,
    link,
    certificatePem: leaf.certPem,
    close: async () => {
      await link?.close();
      await new Promise<void>((resolve) => {
        front.close(() => resolve());
        for (const socket of sockets) socket.destroy();
        for (const socket of rawSockets) socket.destroy();
      });
    },
  };
}
