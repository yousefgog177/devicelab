import { Emitter } from './emitter.js';
import { ConnectionClosedError, ProtocolError, ProtocolTimeoutError } from './errors.js';
import type { Transport, TransportFactory } from './transport.js';

export interface ReconnectOptions {
  /** Total time allowed to get a new transport after a drop (plans/13 section 3.5: 2 s). */
  budgetMs?: number;
  /** Delay between attempts. */
  retryDelayMs?: number;
}

export interface ConnectionOptions {
  /** Per-command budget (plans/13 section 3.2: 10 s). */
  commandTimeoutMs?: number;
  /** Budget for navigation-class commands (60 s). */
  navigationTimeoutMs?: number;
  /** Reconnect after an unexpected drop. Off by default: a closing CDP pipe means the browser exited. */
  reconnect?: ReconnectOptions | false;
}

export interface SendOptions {
  timeoutMs?: number;
}

export interface ConnectionEvents {
  'protocol-timeout': { method: string; sessionId: string | undefined; elapsedMs: number };
  disconnected: { reason: string };
  reconnected: { gapMs: number; attempts: number };
  closed: { reason: string };
}

const NAVIGATION_METHODS = new Set([
  'Page.navigate',
  'Page.reload',
  'Page.navigateToHistoryEntry',
  'browsingContext.navigate',
  'browsingContext.reload',
  'browsingContext.traverseHistory',
]);

interface Pending {
  method: string;
  sessionId: string | undefined;
  started: number;
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Transport lifecycle, message ids, per-command timeouts and reconnection, shared by the CDP and BiDi clients.
 * Message ids are per connection and keep increasing across reconnects.
 */
export abstract class RpcConnection {
  readonly lifecycle = new Emitter<ConnectionEvents>();
  readonly commandTimeoutMs: number;
  readonly navigationTimeoutMs: number;
  #transport: Transport | undefined;
  #nextId = 1;
  readonly #pending = new Map<number, Pending>();
  readonly #reconnect: Required<ReconnectOptions> | undefined;
  #state: 'idle' | 'open' | 'reconnecting' | 'closed' = 'idle';

  protected constructor(
    private readonly factory: TransportFactory,
    options: ConnectionOptions = {},
  ) {
    this.commandTimeoutMs = options.commandTimeoutMs ?? 10_000;
    this.navigationTimeoutMs = options.navigationTimeoutMs ?? 60_000;
    this.#reconnect = options.reconnect
      ? { budgetMs: options.reconnect.budgetMs ?? 2_000, retryDelayMs: options.reconnect.retryDelayMs ?? 100 }
      : undefined;
  }

  get state(): 'idle' | 'open' | 'reconnecting' | 'closed' {
    return this.#state;
  }

  protected async openTransport(): Promise<void> {
    this.#attach(await this.factory());
    this.#state = 'open';
  }

  #attach(transport: Transport): void {
    this.#transport = transport;
    transport.onmessage = (raw) => {
      let message: unknown;
      try {
        message = JSON.parse(raw);
      } catch {
        return;
      }
      if (message && typeof message === 'object') this.handleMessage(message as Record<string, unknown>);
    };
    transport.onclose = (reason) => {
      if (this.#transport !== transport) return;
      this.#transport = undefined;
      void this.#onTransportClosed(reason);
    };
  }

  /** Closes the connection for good; pending commands reject. */
  close(): void {
    if (this.#state === 'closed') return;
    this.#state = 'closed';
    const transport = this.#transport;
    this.#transport = undefined;
    transport?.close();
    this.#rejectAll('connection closed by client');
    this.lifecycle.emit('closed', { reason: 'closed by client' });
  }

  protected request(
    method: string,
    params: object | undefined,
    sessionId: string | undefined,
    options: SendOptions = {},
  ): Promise<unknown> {
    const transport = this.#transport;
    if (!transport || this.#state !== 'open') {
      return Promise.reject(new ConnectionClosedError(method, `connection is ${this.#state}`));
    }
    const id = this.#nextId++;
    const timeoutMs =
      options.timeoutMs ?? (NAVIGATION_METHODS.has(method) ? this.navigationTimeoutMs : this.commandTimeoutMs);
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        this.lifecycle.emit('protocol-timeout', { method, sessionId, elapsedMs: performance.now() - started });
        reject(new ProtocolTimeoutError(method, timeoutMs, sessionId));
      }, timeoutMs);
      this.#pending.set(id, { method, sessionId, started, timer, resolve, reject });
      transport.send(this.encode(id, method, params ?? {}, sessionId));
    });
  }

  protected settle(id: number, result: unknown, error?: { message: string; code?: number | string; data?: unknown }) {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    if (error) pending.reject(new ProtocolError(pending.method, error.message, error.code, error.data));
    else pending.resolve(result);
  }

  /** Rejects the pending commands of one session (it detached or its target crashed). */
  protected rejectSession(sessionId: string, reason: string): void {
    for (const [id, pending] of this.#pending) {
      if (pending.sessionId !== sessionId) continue;
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new ConnectionClosedError(pending.method, reason));
    }
  }

  #rejectAll(reason: string): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new ConnectionClosedError(pending.method, reason));
    }
  }

  async #onTransportClosed(reason: string): Promise<void> {
    if (this.#state === 'closed') return;
    this.#rejectAll(reason);
    this.onDisconnected();
    if (!this.#reconnect) {
      this.#state = 'closed';
      this.lifecycle.emit('closed', { reason });
      return;
    }
    this.#state = 'reconnecting';
    this.lifecycle.emit('disconnected', { reason });
    const started = performance.now();
    let attempts = 0;
    while (performance.now() - started < this.#reconnect.budgetMs) {
      attempts++;
      try {
        const transport = await this.factory();
        if (this.#state !== 'reconnecting') {
          transport.close();
          return;
        }
        this.#attach(transport);
        this.#state = 'open';
        await this.afterReconnect();
        this.lifecycle.emit('reconnected', { gapMs: performance.now() - started, attempts });
        return;
      } catch {
        if (this.#state !== 'reconnecting') return;
        await sleep(this.#reconnect.retryDelayMs);
      }
    }
    this.#state = 'closed';
    this.lifecycle.emit('closed', { reason: `${reason}; reconnect failed after ${attempts} attempts` });
  }

  protected abstract encode(id: number, method: string, params: object, sessionId: string | undefined): string;
  protected abstract handleMessage(message: Record<string, unknown>): void;
  /** Drops per-connection state (sessions) when the transport goes away. */
  protected abstract onDisconnected(): void;
  /** Re-applies subscriptions and scripts on a new transport, before `reconnected` is emitted. */
  protected abstract afterReconnect(): Promise<void>;
}
