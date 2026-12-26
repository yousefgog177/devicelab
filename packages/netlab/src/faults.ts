/**
 * Fault injection for the lab servers (plans/11 sections 11.3 and 11.4, network lab v2): servers that misbehave at
 * the socket, HTTP or TLS level on purpose, so a test can see what a client does about it.
 *
 * Every lab server accepts plain TCP connections itself and hands them to node's TLS server afterwards (server.ts),
 * so the raw TCP socket stays reachable under the TLS layer:
 * - a TCP reset is `resetAndDestroy()` on that socket (SO_LINGER 0, an RST instead of a FIN);
 * - a handshake fault answers the ClientHello before TLS ever sees the connection, e.g. with a plaintext alert record
 *   (alerts before the handshake keys exist are sent unencrypted, RFC 8446 section 5.1);
 * - HTTP/1.1 faults write to the TLS socket directly, bypassing node's response framing;
 * - HTTP/2 faults use node:http2 frames (GOAWAY, RST_STREAM) with the RFC 9113 section 7 error codes.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Http2ServerRequest, Http2ServerResponse, ServerHttp2Stream } from 'node:http2';
import type { Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import type { HandshakeFault, RouteFault, ScenarioRoute } from './scenario.js';

/** HTTP/2 error codes (RFC 9113 section 7). */
export const H2_ERROR_CODES = {
  NO_ERROR: 0x0,
  PROTOCOL_ERROR: 0x1,
  INTERNAL_ERROR: 0x2,
  REFUSED_STREAM: 0x7,
  CANCEL: 0x8,
  HTTP_1_1_REQUIRED: 0xd,
} as const;

/** A fault the server applied, for the server log. */
export interface FaultLogEntry {
  readonly time: number;
  /** `RouteFault.kind` or `handshake-<kind>`. */
  readonly kind: string;
  /** Request path, or null for handshake faults. */
  readonly path: string | null;
  /** `1.1`, `2.0`, or null for handshake faults. */
  readonly httpVersion: string | null;
}

/** A TLS alert record in the clear: content type alert (21), legacy version 0x0303, length 2, fatal (2), description. */
export function tlsAlertRecord(description: number): Buffer {
  return Buffer.from([21, 3, 3, 0, 2, 2, description & 0xff]);
}

/** The bytes a route serves: `bodyBytes` of filler, or `body`. */
export function routeBody(route: Pick<ScenarioRoute, 'body' | 'bodyBytes'>): Buffer {
  if (route.bodyBytes === undefined) return Buffer.from(route.body ?? '', 'utf8');
  const line = Buffer.from('netlab filler: 0123456789 abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ\n');
  const out = Buffer.alloc(route.bodyBytes);
  for (let i = 0; i < out.length; i += line.length) line.copy(out, i, 0, Math.min(line.length, out.length - i));
  return out;
}

/** Whether a route fault acts on a request of this HTTP version (`1.1` or `2.0`). */
export function faultApplies(fault: RouteFault, httpVersion: string): boolean {
  return fault.kind.startsWith('h2-') ? httpVersion === '2.0' : httpVersion !== '2.0';
}

/** Keep reading so that closing never turns into an RST because of unread input (Windows does that), then end. */
function endGracefully(socket: Socket): void {
  socket.resume();
  socket.end();
  setTimeout(() => socket.destroy(), 2000).unref();
}

/**
 * Applies a handshake fault to a fresh TCP connection: waits for the first bytes of the ClientHello, then answers with
 * an alert, a reset or a bare FIN. TLS never sees the connection.
 */
export function applyHandshakeFault(socket: Socket, fault: HandshakeFault, log: (entry: FaultLogEntry) => void): void {
  socket.once('data', () => {
    log({ time: Date.now(), kind: `handshake-${fault.kind}`, path: null, httpVersion: null });
    if (fault.kind === 'reset') {
      socket.resetAndDestroy();
      return;
    }
    if (fault.kind === 'alert') socket.write(tlsAlertRecord(fault.alert));
    endGracefully(socket);
  });
}

const STATUS_TEXT: Readonly<Record<number, string>> = { 200: 'OK', 404: 'Not Found' };

function head(status: number, headers: Readonly<Record<string, string>>): string {
  const lines = [`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Status'}`];
  for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
  return `${lines.join('\r\n')}\r\n\r\n`;
}

export interface FaultContext {
  readonly route: ScenarioRoute;
  readonly headers: Readonly<Record<string, string>>;
  /** The TLS socket of the request (HTTP/1.1) or of its HTTP/2 session. */
  readonly tlsSocket: TLSSocket;
  /** The TCP socket under it. */
  readonly rawSocket: Socket | undefined;
}

function resetTcp(ctx: FaultContext): void {
  if (ctx.rawSocket && !ctx.rawSocket.destroyed) ctx.rawSocket.resetAndDestroy();
  else ctx.tlsSocket.destroy();
}

/** HTTP/1.1 faults. The response object is left unanswered: the fault owns the socket from here. */
function applyHttp1Fault(fault: RouteFault, ctx: FaultContext): void {
  const socket = ctx.tlsSocket;
  socket.setNoDelay(true);
  const body = routeBody(ctx.route);
  const status = ctx.route.status;
  switch (fault.kind) {
    case 'reset-before-response':
      resetTcp(ctx);
      return;
    case 'reset-mid-body': {
      socket.write(head(status, { ...ctx.headers, 'content-length': String(body.length) }));
      socket.write(body.subarray(0, fault.afterBytes));
      setTimeout(() => resetTcp(ctx), fault.waitMs ?? 150);
      return;
    }
    case 'truncated-body': {
      if (fault.framing === 'content-length') {
        socket.write(head(status, { ...ctx.headers, 'content-length': String(body.length) }));
        socket.write(body.subarray(0, fault.afterBytes));
      } else {
        socket.write(head(status, { ...ctx.headers, 'transfer-encoding': 'chunked' }));
        const part = body.subarray(0, fault.afterBytes);
        // One complete chunk, then no terminating zero-length chunk (RFC 9112 section 7.1).
        socket.write(`${part.length.toString(16)}\r\n`);
        socket.write(part);
        socket.write('\r\n');
      }
      setTimeout(() => endGracefully(socket), 50);
      return;
    }
    case 'close-before-response':
      endGracefully(socket);
      return;
    case 'raw-response':
      socket.write(fault.data);
      setTimeout(() => endGracefully(socket), 50);
      return;
    case 'stall':
      return;
    case 'slow-headers': {
      const bytes = Buffer.from(
        head(status, { ...ctx.headers, 'content-length': String(body.length), connection: 'close' }),
        'latin1',
      );
      const started = Date.now();
      let sent = 0;
      const tick = (): void => {
        if (socket.destroyed) return;
        const due = Math.min(
          bytes.length,
          Math.max(sent + 1, Math.floor(((Date.now() - started) / fault.totalMs) * bytes.length)),
        );
        // One byte per write: each goes out as its own TLS record, so the client really receives the head piecemeal.
        while (sent < due) socket.write(bytes.subarray(sent, ++sent));
        if (sent < bytes.length) setTimeout(tick, 10);
        else {
          socket.write(body);
          setTimeout(() => endGracefully(socket), 50);
        }
      };
      tick();
      return;
    }
    default:
      return;
  }
}

/** HTTP/2 faults on the request's stream or session. */
function applyHttp2Fault(fault: RouteFault, stream: ServerHttp2Stream, ctx: FaultContext): void {
  const body = routeBody(ctx.route);
  if (fault.kind === 'h2-goaway') {
    const session = stream.session;
    session?.goaway(H2_ERROR_CODES[fault.errorCode], stream.id ?? 0);
    // Give the client time to read the GOAWAY before the connection goes away.
    setTimeout(() => {
      if (!stream.destroyed) stream.close(H2_ERROR_CODES.NO_ERROR);
      session?.destroy();
    }, 200);
    return;
  }
  if (fault.kind === 'h2-rst-stream') {
    const code = H2_ERROR_CODES[fault.errorCode];
    if (fault.afterBytes === undefined) {
      stream.close(code);
      return;
    }
    stream.respond({ ':status': ctx.route.status, ...ctx.headers, 'content-length': String(body.length) });
    stream.write(body.subarray(0, fault.afterBytes));
    setTimeout(() => {
      if (!stream.destroyed) stream.close(code);
    }, 150);
  }
}

/**
 * Applies a route's fault to a request when it acts on the request's HTTP version. Returns false when it does not
 * (the caller then answers normally).
 */
export function applyRouteFault(
  fault: RouteFault,
  req: IncomingMessage | Http2ServerRequest,
  _res: ServerResponse | Http2ServerResponse,
  ctx: FaultContext,
): boolean {
  if (!faultApplies(fault, req.httpVersion)) return false;
  if (req.httpVersion === '2.0') applyHttp2Fault(fault, (req as Http2ServerRequest).stream, ctx);
  else applyHttp1Fault(fault, ctx);
  return true;
}
