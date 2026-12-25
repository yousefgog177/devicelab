/**
 * Minimal CDP client: flat sessions (`sessionId` on each message), request/response correlation, events.
 * Transports: `--remote-debugging-pipe` (NUL-delimited JSON over fds 3 and 4) and WebSocket (Node's global WebSocket).
 *
 * Sessions no longer use this class: `startSession` runs on @devicelab/instrumentation (`CdpConnection`,
 * `CdpTargetManager`, `InitApplier`) and exposes a `CdpClient` with the same call shape. The class and the transports
 * stay exported for callers that drive a browser themselves.
 */
import type { Readable, Writable } from 'node:stream';
import { DeviceLabError } from '../errors.js';

export interface CdpTransport {
  send(message: string): void;
  onMessage(cb: (message: string) => void): void;
  onClose(cb: (reason?: string) => void): void;
  close(): void;
}

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type CdpEventHandler = (params: Record<string, unknown>, sessionId: string | undefined) => void;

/** The call shape of `FullSession.cdp`: flat-session sends by session id, events with their session id. */
export interface CdpClient {
  readonly sent: { method: string; params: Record<string, unknown>; sessionId?: string }[];
  readonly isClosed: boolean;
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  on(event: string, handler: CdpEventHandler): () => void;
  waitFor(
    event: string,
    predicate?: (params: Record<string, unknown>, sessionId: string | undefined) => boolean,
    timeoutMs?: number,
  ): Promise<{ params: Record<string, unknown>; sessionId: string | undefined }>;
  close(): void;
}

export class CdpConnection implements CdpClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, Set<CdpEventHandler>>();
  private closed = false;
  /** Every command sent, in order (for the trace and for tests). */
  readonly sent: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];

  constructor(
    private readonly transport: CdpTransport,
    private readonly timeoutMs = 30_000,
  ) {
    transport.onMessage((m) => this.dispatch(m));
    transport.onClose((reason) => this.failAll(reason ?? 'transport closed'));
  }

  private dispatch(raw: string): void {
    let msg: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message: string; code?: number };
      sessionId?: string;
    };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error)
        p.reject(new DeviceLabError('EB_PROTOCOL', `${p.method}: ${msg.error.message} (${msg.error.code ?? '?'})`));
      else p.resolve(msg.result ?? {});
      return;
    }
    if (msg.method) {
      for (const h of this.handlers.get(msg.method) ?? []) h(msg.params ?? {}, msg.sessionId);
      for (const h of this.handlers.get('*') ?? []) h({ method: msg.method, params: msg.params ?? {} }, msg.sessionId);
    }
  }

  private failAll(reason: string): void {
    this.closed = true;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new DeviceLabError('EB_PROTOCOL', `${p.method}: ${reason}`));
      this.pending.delete(id);
    }
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new DeviceLabError('EB_PROTOCOL', `${method}: connection closed`));
    const id = this.nextId++;
    this.sent.push(sessionId ? { method, params, sessionId } : { method, params });
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new DeviceLabError('EB_TIMEOUT', `${method} timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      this.transport.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  on(event: string, handler: CdpEventHandler): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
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

  get isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.failAll('connection closed');
    this.transport.close();
  }
}

/** `--remote-debugging-pipe`: the browser reads fd 3 and writes fd 4; messages end with a NUL byte. */
export class PipeTransport implements CdpTransport {
  private buffer = '';
  private messageCb: ((m: string) => void) | undefined;
  private closeCb: ((reason?: string) => void) | undefined;

  constructor(
    private readonly toBrowser: Writable,
    fromBrowser: Readable,
  ) {
    fromBrowser.setEncoding('utf8');
    fromBrowser.on('data', (chunk: string) => {
      this.buffer += chunk;
      let end = this.buffer.indexOf('\0');
      while (end >= 0) {
        const msg = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        this.messageCb?.(msg);
        end = this.buffer.indexOf('\0');
      }
    });
    fromBrowser.on('close', () => this.closeCb?.('pipe closed'));
    fromBrowser.on('error', (e) => this.closeCb?.(String(e)));
  }

  send(message: string): void {
    this.toBrowser.write(`${message}\0`);
  }

  onMessage(cb: (m: string) => void): void {
    this.messageCb = cb;
  }

  onClose(cb: (reason?: string) => void): void {
    this.closeCb = cb;
  }

  close(): void {
    this.toBrowser.end();
  }
}

/** WebSocket transport over Node 24's global WebSocket. */
export class WebSocketTransport implements CdpTransport {
  private constructor(private readonly ws: WebSocket) {}

  static connect(url: string, timeoutMs = 30_000): Promise<WebSocketTransport> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new DeviceLabError('EB_TIMEOUT', `WebSocket ${url} did not open within ${timeoutMs} ms`));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new WebSocketTransport(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new DeviceLabError('EB_PROTOCOL', `WebSocket ${url} failed`));
      });
    });
  }

  send(message: string): void {
    this.ws.send(message);
  }

  onMessage(cb: (m: string) => void): void {
    this.ws.addEventListener('message', (e) => cb(typeof e.data === 'string' ? e.data : String(e.data)));
  }

  onClose(cb: (reason?: string) => void): void {
    this.ws.addEventListener('close', (e) => cb(e.reason || `code ${e.code}`));
  }

  close(): void {
    this.ws.close();
  }
}

/** Parses `DevTools listening on ws://...` from the browser's stderr (with `--remote-debugging-port`). */
export function parseDevToolsUrl(stderrLine: string): string | undefined {
  return /DevTools listening on (ws:\/\/\S+)/.exec(stderrLine)?.[1];
}
