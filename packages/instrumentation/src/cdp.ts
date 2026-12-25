import type { CdpEventParams, CdpParams, CdpResult } from './cdp-types.js';
import { type ConnectionOptions, RpcConnection, type SendOptions } from './connection.js';
import { Emitter } from './emitter.js';
import type { ProtocolClient, ProtocolInfo } from './protocol.js';
import type { TransportFactory } from './transport.js';
import { cdpProtocolInfo } from './version.js';

type CdpSessionEvents = Record<string, unknown> & { detached: { reason: string } };

/** One CDP session: the browser target (no session id) or an attached target in flat mode. */
export class CdpSession {
  readonly #events = new Emitter<CdpSessionEvents>();
  #detached = false;

  constructor(
    readonly connection: CdpConnection,
    readonly sessionId: string | undefined,
    readonly parentSessionId: string | undefined,
  ) {}

  get detached(): boolean {
    return this.#detached;
  }

  send<M extends string>(method: M, params?: CdpParams<M>, options?: SendOptions): Promise<CdpResult<M>> {
    return this.connection.sendOnSession(this.sessionId, method, params, options) as Promise<CdpResult<M>>;
  }

  on<E extends string>(event: E, handler: (params: CdpEventParams<E>) => void): () => void {
    return this.#events.on(event, handler as (payload: unknown) => void);
  }

  once<E extends string>(event: E, handler: (params: CdpEventParams<E>) => void): () => void {
    return this.#events.once(event, handler as (payload: unknown) => void);
  }

  /** @internal */
  dispatch(method: string, params: unknown): void {
    this.#events.emit(method, params);
  }

  /** @internal */
  markDetached(reason: string): void {
    if (this.#detached) return;
    this.#detached = true;
    this.#events.emit('detached', { reason });
  }
}

/**
 * A CDP connection in flat mode: one transport, sessions multiplexed by `sessionId` (plans/13 section 2.1).
 * Sessions are created when `Target.attachedToTarget` arrives, before any listener runs, so the attach handler can
 * immediately send commands to the paused target.
 */
export class CdpConnection extends RpcConnection implements ProtocolClient {
  readonly protocol = 'cdp' as const;
  readonly root: CdpSession;
  readonly #sessions = new Map<string, CdpSession>();
  #info: ProtocolInfo | undefined;

  private constructor(factory: TransportFactory, options: ConnectionOptions) {
    super(factory, options);
    this.root = new CdpSession(this, undefined, undefined);
  }

  static async connect(factory: TransportFactory, options: ConnectionOptions = {}): Promise<CdpConnection> {
    const connection = new CdpConnection(factory, options);
    await connection.openTransport();
    return connection;
  }

  /** Browser-level send. */
  send<M extends string>(method: M, params?: CdpParams<M>, options?: SendOptions): Promise<CdpResult<M>> {
    return this.root.send(method, params, options);
  }

  on<E extends string>(event: E, handler: (params: CdpEventParams<E>) => void): () => void {
    return this.root.on(event, handler);
  }

  session(sessionId: string): CdpSession | undefined {
    return this.#sessions.get(sessionId);
  }

  sessions(): CdpSession[] {
    return [...this.#sessions.values()];
  }

  /** Protocol version negotiation (plans/13 section 3.6): `Browser.getVersion`, cached per transport. */
  async negotiate(): Promise<ProtocolInfo> {
    if (!this.#info) this.#info = cdpProtocolInfo(await this.send('Browser.getVersion'));
    return this.#info;
  }

  /** @internal */
  sendOnSession(sessionId: string | undefined, method: string, params: object | undefined, options?: SendOptions) {
    return this.request(method, params, sessionId, options);
  }

  protected encode(id: number, method: string, params: object, sessionId: string | undefined): string {
    return JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params });
  }

  protected handleMessage(message: Record<string, unknown>): void {
    if (typeof message.id === 'number') {
      const error = message.error as { message: string; code?: number; data?: unknown } | undefined;
      this.settle(message.id, message.result, error);
      return;
    }
    const method = message.method;
    if (typeof method !== 'string') return;
    const sessionId = typeof message.sessionId === 'string' ? message.sessionId : undefined;
    const params = (message.params ?? {}) as Record<string, unknown>;
    const session = sessionId ? this.#sessions.get(sessionId) : this.root;
    if (!session) return;

    if (method === 'Target.attachedToTarget' && typeof params.sessionId === 'string') {
      this.#sessions.set(params.sessionId, new CdpSession(this, params.sessionId, sessionId));
    }
    session.dispatch(method, params);
    if (method === 'Target.detachedFromTarget' && typeof params.sessionId === 'string') {
      this.#dropSession(params.sessionId, 'target detached');
    }
  }

  #dropSession(sessionId: string, reason: string): void {
    const child = this.#sessions.get(sessionId);
    if (!child) return;
    this.#sessions.delete(sessionId);
    this.rejectSession(sessionId, reason);
    child.markDetached(reason);
    for (const other of [...this.#sessions.values()]) {
      if (other.parentSessionId === sessionId && other.sessionId) this.#dropSession(other.sessionId, reason);
    }
  }

  protected onDisconnected(): void {
    for (const sessionId of [...this.#sessions.keys()]) this.#dropSession(sessionId, 'connection lost');
    this.#info = undefined;
  }

  protected async afterReconnect(): Promise<void> {
    // Sessions do not survive a new transport; the target manager re-attaches on `reconnected`.
  }
}
