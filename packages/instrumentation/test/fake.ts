import type { Transport } from '../src/transport.js';

export interface Received {
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

type Responder = (message: Received, server: FakeServer) => unknown;

/**
 * An in-process fake protocol endpoint. Each `factory()` call opens a new transport to it (a new connection),
 * messages are delivered asynchronously like real I/O, and every received command is logged.
 */
export class FakeServer {
  readonly log: Received[] = [];
  readonly responders = new Map<string, Responder>();
  /** Methods that never get a response. */
  readonly silent = new Set<string>();
  /** Number of upcoming factory() calls that fail. */
  failConnects = 0;
  connections = 0;
  #current: { deliver: (message: string) => void; close: (reason: string) => void } | undefined;

  constructor(readonly format: 'cdp' | 'bidi') {}

  factory = async (): Promise<Transport> => {
    if (this.failConnects > 0) {
      this.failConnects--;
      throw new Error('connection refused');
    }
    this.connections++;
    let open = true;
    const transport: Transport = {
      onmessage: undefined,
      onclose: undefined,
      send: (raw) => {
        if (!open) return;
        const message = JSON.parse(raw) as Received;
        setImmediate(() => this.#receive(message));
      },
      close: () => {
        open = false;
      },
    };
    this.#current = {
      deliver: (message) => setImmediate(() => open && transport.onmessage?.(message)),
      close: (reason) => {
        if (!open) return;
        open = false;
        setImmediate(() => transport.onclose?.(reason));
      },
    };
    return transport;
  };

  on(method: string, responder: Responder): void {
    this.responders.set(method, responder);
  }

  /** Commands seen, optionally for one session, as "method" strings. */
  methods(sessionId?: string | null): string[] {
    return this.log
      .filter((m) => sessionId === undefined || (sessionId === null ? !m.sessionId : m.sessionId === sessionId))
      .map((m) => m.method);
  }

  event(method: string, params: object, sessionId?: string): void {
    const message =
      this.format === 'cdp'
        ? { method, params, ...(sessionId ? { sessionId } : {}) }
        : { type: 'event', method, params };
    this.#current?.deliver(JSON.stringify(message));
  }

  /** The server side drops the connection (browser crash, socket loss). */
  drop(reason = 'dropped'): void {
    this.#current?.close(reason);
    this.#current = undefined;
  }

  #receive(message: Received): void {
    this.log.push(message);
    if (this.silent.has(message.method)) return;
    const responder = this.responders.get(message.method);
    let result: unknown = {};
    let error: { message: string; code?: number | string } | undefined;
    try {
      result = responder ? (responder(message, this) ?? {}) : {};
    } catch (e) {
      error = { message: (e as Error).message, code: this.format === 'cdp' ? -32000 : 'unknown error' };
    }
    const reply =
      this.format === 'cdp'
        ? error
          ? { id: message.id, error, ...(message.sessionId ? { sessionId: message.sessionId } : {}) }
          : { id: message.id, result, ...(message.sessionId ? { sessionId: message.sessionId } : {}) }
        : error
          ? { type: 'error', id: message.id, error: error.code, message: error.message }
          : { type: 'success', id: message.id, result };
    this.#current?.deliver(JSON.stringify(reply));
  }
}

export const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time');
    await tick(2);
  }
}

export const targetInfo = (targetId: string, type: string, url = 'https://example.test/') => ({
  targetId,
  type,
  title: '',
  url,
  attached: true,
});
