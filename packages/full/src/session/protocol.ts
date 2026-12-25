/**
 * Glue between full's byte transports and @devicelab/instrumentation's protocol layer: a transport adapter, error
 * mapping to `DeviceLabError`, and the `CdpClient` view that `FullSession.cdp` keeps for existing callers.
 */
import {
  ConnectionClosedError,
  type CdpConnection as InstrumentedConnection,
  ProtocolError,
  ProtocolTimeoutError,
  type Transport,
} from '@devicelab/instrumentation';
import type { CdpClient, CdpEventHandler, CdpTransport } from '../cdp/connection.js';
import { DeviceLabError } from '../errors.js';

type Sent = CdpClient['sent'][number];

/** Maps instrumentation errors to the codes full has always thrown (`EB_PROTOCOL`, `EB_TIMEOUT`). */
export function toDeviceLabError(error: unknown): unknown {
  if (error instanceof DeviceLabError) return error;
  if (error instanceof ProtocolTimeoutError) return new DeviceLabError('EB_TIMEOUT', error.message, { cause: error });
  if (error instanceof ProtocolError) {
    return new DeviceLabError('EB_PROTOCOL', `${error.message} (${error.code ?? '?'})`, { cause: error });
  }
  if (error instanceof ConnectionClosedError) return new DeviceLabError('EB_PROTOCOL', error.message, { cause: error });
  return error;
}

export const mapped = <T>(promise: Promise<T>): Promise<T> =>
  promise.catch((error: unknown) => {
    throw toDeviceLabError(error);
  });

/**
 * Wraps a full `CdpTransport` as an instrumentation `Transport`. Every message is also handed to `tap` (incoming,
 * after the instrumentation connection saw it) and to `sent` (outgoing), so the `CdpClient` view sees all traffic.
 */
export function adaptTransport(
  transport: CdpTransport,
  tap: { incoming(raw: string): void; outgoing(raw: string): void; closed?(): void },
): Transport {
  const adapted: Transport = {
    onmessage: undefined,
    onclose: undefined,
    send: (message) => {
      tap.outgoing(message);
      transport.send(message);
    },
    close: () => transport.close(),
  };
  transport.onMessage((message) => {
    adapted.onmessage?.(message);
    tap.incoming(message);
  });
  transport.onClose((reason) => {
    tap.closed?.();
    adapted.onclose?.(reason ?? 'transport closed');
  });
  return adapted;
}

/** The `CdpClient` view over an instrumentation connection (the shape `FullSession.cdp` has always had). */
export class SessionCdpClient implements CdpClient {
  readonly sent: Sent[] = [];
  readonly #handlers = new Map<string, Set<CdpEventHandler>>();
  #connection: InstrumentedConnection | undefined;
  #transportClosed = false;

  constructor(private readonly timeoutMs: number) {}

  /** @internal */
  attach(connection: InstrumentedConnection): void {
    this.#connection = connection;
  }

  /** The tap for `adaptTransport`. */
  readonly tap = {
    incoming: (raw: string): void => {
      const msg = parse(raw);
      if (!msg || typeof msg.method !== 'string') return;
      const params = (msg.params ?? {}) as Record<string, unknown>;
      const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : undefined;
      for (const h of this.#handlers.get(msg.method) ?? []) h(params, sessionId);
      for (const h of this.#handlers.get('*') ?? []) h({ method: msg.method, params }, sessionId);
    },
    outgoing: (raw: string): void => {
      const msg = parse(raw);
      if (!msg || typeof msg.method !== 'string') return;
      const params = (msg.params ?? {}) as Record<string, unknown>;
      this.sent.push(
        typeof msg.sessionId === 'string'
          ? { method: msg.method, params, sessionId: msg.sessionId }
          : { method: msg.method, params },
      );
    },
    closed: (): void => {
      this.#transportClosed = true;
    },
  };

  get isClosed(): boolean {
    return this.#transportClosed || this.#connection === undefined || this.#connection.state === 'closed';
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    const connection = this.#connection;
    if (!connection) return Promise.reject(new DeviceLabError('EB_PROTOCOL', `${method}: not connected`));
    return mapped(connection.sendOnSession(sessionId, method, params) as Promise<T>);
  }

  on(event: string, handler: CdpEventHandler): () => void {
    let set = this.#handlers.get(event);
    if (!set) {
      set = new Set();
      this.#handlers.set(event, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  waitFor(
    event: string,
    predicate: (params: Record<string, unknown>, sessionId: string | undefined) => boolean = () => true,
    timeoutMs = this.timeoutMs,
  ): Promise<{ params: Record<string, unknown>; sessionId: string | undefined }> {
    return new Promise((resolve, reject) => {
      const off = this.on(event, (params, sessionId) => {
        if (!predicate(params, sessionId)) return;
        clearTimeout(timer);
        off();
        resolve({ params, sessionId });
      });
      const timer = setTimeout(() => {
        off();
        reject(new DeviceLabError('EB_TIMEOUT', `no ${event} within ${timeoutMs} ms`));
      }, timeoutMs);
    });
  }

  close(): void {
    this.#connection?.close();
  }
}

function parse(raw: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
