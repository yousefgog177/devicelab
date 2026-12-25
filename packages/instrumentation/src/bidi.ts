import { type ConnectionOptions, RpcConnection, type SendOptions } from './connection.js';
import { Emitter } from './emitter.js';
import type { ProtocolClient, ProtocolInfo } from './protocol.js';
import type { TransportFactory } from './transport.js';
import { bidiProtocolInfo } from './version.js';

/** Hand-written types for the BiDi commands this package uses; other methods can be sent untyped. */
export interface BidiCommands {
  'session.new': {
    params: { capabilities: { alwaysMatch?: Record<string, unknown> } };
    result: { sessionId: string; capabilities: Record<string, unknown> };
  };
  'session.status': { params: Record<string, never>; result: { ready: boolean; message: string } };
  'session.subscribe': { params: { events: string[]; contexts?: string[] }; result: { subscription?: string } };
  'session.unsubscribe': { params: { events?: string[]; subscriptions?: string[] }; result: Record<string, never> };
  'session.end': { params: Record<string, never>; result: Record<string, never> };
  'browsingContext.getTree': { params: { maxDepth?: number; root?: string }; result: { contexts: BidiContextInfo[] } };
  'browsingContext.create': { params: { type: 'tab' | 'window'; userContext?: string }; result: { context: string } };
  'browsingContext.navigate': {
    params: { context: string; url: string; wait?: 'none' | 'interactive' | 'complete' };
    result: { navigation: string | null; url: string };
  };
  'browsingContext.setViewport': {
    params: { context: string; viewport: { width: number; height: number } | null; devicePixelRatio?: number | null };
    result: Record<string, never>;
  };
  'script.addPreloadScript': {
    params: { functionDeclaration: string; contexts?: string[]; userContexts?: string[]; sandbox?: string };
    result: { script: string };
  };
  'script.removePreloadScript': { params: { script: string }; result: Record<string, never> };
}

export interface BidiContextInfo {
  context: string;
  url: string;
  parent?: string | null;
  userContext?: string;
  children?: BidiContextInfo[] | null;
  originalOpener?: string | null;
}

export interface BidiEvents {
  'browsingContext.contextCreated': BidiContextInfo;
  'browsingContext.contextDestroyed': BidiContextInfo;
  'browsingContext.navigationStarted': { context: string; navigation: string | null; url: string };
  'browsingContext.domContentLoaded': { context: string; navigation: string | null; url: string };
  'browsingContext.load': { context: string; navigation: string | null; url: string };
  'script.realmCreated': { realm: string; type: string; origin: string; context?: string };
  'script.realmDestroyed': { realm: string };
  'log.entryAdded': { level: string; text: string | null; type: string };
}

type Params<M extends string> = M extends keyof BidiCommands ? BidiCommands[M]['params'] : object;
type Result<M extends string> = M extends keyof BidiCommands ? BidiCommands[M]['result'] : unknown;
type EventParams<E extends string> = E extends keyof BidiEvents ? BidiEvents[E] : unknown;

export interface PreloadScript {
  functionDeclaration: string;
  contexts?: string[];
  userContexts?: string[];
  sandbox?: string;
}

export interface BidiConnectOptions extends ConnectionOptions {
  /**
   * Send `session.new` after connecting. True for Firefox's Remote Agent (direct WebSocket); false when the session
   * was created over HTTP by a driver and the WebSocket URL already belongs to it (safaridriver, WebKitWebDriver).
   */
  newSession?: boolean;
  capabilities?: Record<string, unknown>;
}

/**
 * Minimal WebDriver BiDi client (plans/13 section 2.2). It records subscriptions and preload scripts so a dropped
 * WebSocket can be reconnected with both re-applied (section 3.5). Preload-script ids stay stable for callers.
 */
export class BidiClient extends RpcConnection implements ProtocolClient {
  readonly protocol = 'bidi' as const;
  readonly #events = new Emitter<Record<string, unknown>>();
  readonly #subscriptions = new Set<string>();
  /** Stable id -> script and the id the browser currently uses. */
  readonly #preloads = new Map<string, { script: PreloadScript; browserId: string }>();
  #nextPreload = 1;
  #info: ProtocolInfo | undefined;
  readonly #options: BidiConnectOptions;

  private constructor(factory: TransportFactory, options: BidiConnectOptions) {
    super(factory, options);
    this.#options = options;
  }

  static async connect(factory: TransportFactory, options: BidiConnectOptions = {}): Promise<BidiClient> {
    const client = new BidiClient(factory, options);
    await client.openTransport();
    if (options.newSession ?? true) await client.#newSession();
    return client;
  }

  async #newSession(): Promise<void> {
    const result = await this.send('session.new', {
      capabilities: { alwaysMatch: { ...(this.#options.capabilities ?? {}), webSocketUrl: true } },
    });
    this.#info = bidiProtocolInfo(result);
  }

  send<M extends string>(method: M, params?: Params<M>, options?: SendOptions): Promise<Result<M>> {
    return this.request(method, params, undefined, options) as Promise<Result<M>>;
  }

  on<E extends string>(event: E, handler: (params: EventParams<E>) => void): () => void {
    return this.#events.on(event, handler as (payload: unknown) => void);
  }

  /** Subscribes to events; remembered for reconnects. */
  async subscribe(events: string[]): Promise<void> {
    const fresh = events.filter((event) => !this.#subscriptions.has(event));
    if (fresh.length === 0) return;
    await this.send('session.subscribe', { events: fresh });
    for (const event of fresh) this.#subscriptions.add(event);
  }

  /** `script.addPreloadScript`; returns a stable id that survives reconnects. */
  async addPreloadScript(script: PreloadScript): Promise<string> {
    const { script: browserId } = await this.send('script.addPreloadScript', script);
    const id = `devicelab-preload-${this.#nextPreload++}`;
    this.#preloads.set(id, { script, browserId });
    return id;
  }

  async removePreloadScript(id: string): Promise<void> {
    const entry = this.#preloads.get(id);
    if (!entry) return;
    this.#preloads.delete(id);
    await this.send('script.removePreloadScript', { script: entry.browserId });
  }

  /** Version negotiation from `session.new` capabilities, or `session.status` when the driver made the session. */
  async negotiate(): Promise<ProtocolInfo> {
    if (this.#info) return this.#info;
    const capabilities = this.#options.capabilities ?? {};
    this.#info = bidiProtocolInfo({ capabilities });
    return this.#info;
  }

  protected encode(id: number, method: string, params: object): string {
    return JSON.stringify({ id, method, params });
  }

  protected handleMessage(message: Record<string, unknown>): void {
    if (message.type === 'event' && typeof message.method === 'string') {
      this.#events.emit(message.method, message.params ?? {});
      return;
    }
    if (typeof message.id !== 'number') return;
    if (message.type === 'error') {
      const text = typeof message.message === 'string' ? message.message : 'unknown error';
      this.settle(message.id, undefined, { message: text, code: String(message.error ?? 'error') });
    } else {
      this.settle(message.id, message.result);
    }
  }

  protected onDisconnected(): void {}

  protected async afterReconnect(): Promise<void> {
    if (this.#options.newSession ?? true) await this.#newSession();
    if (this.#subscriptions.size > 0) await this.send('session.subscribe', { events: [...this.#subscriptions] });
    for (const entry of this.#preloads.values()) {
      const { script } = await this.send('script.addPreloadScript', entry.script);
      entry.browserId = script;
    }
  }
}
