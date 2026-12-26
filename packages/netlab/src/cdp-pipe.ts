/**
 * A small CDP client over `--remote-debugging-pipe` (NUL-delimited JSON on fds 3 and 4), flat sessions only.
 * netlab keeps its own instead of importing @devicelab/full or @devicelab/instrumentation: the CLI already depends
 * on netlab, and the browser runner needs only a handful of commands and events.
 */
import type { Readable, Writable } from 'node:stream';

export type CdpEventHandler = (params: Record<string, unknown>, sessionId: string | undefined) => void;

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CdpPipe {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, Set<CdpEventHandler>>();
  private buffer = '';
  private closed = false;

  constructor(
    private readonly toBrowser: Writable,
    fromBrowser: Readable,
    private readonly timeoutMs = 30_000,
  ) {
    fromBrowser.setEncoding('utf8');
    fromBrowser.on('data', (chunk: string) => {
      this.buffer += chunk;
      let end = this.buffer.indexOf('\0');
      while (end >= 0) {
        const message = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        this.dispatch(message);
        end = this.buffer.indexOf('\0');
      }
    });
    fromBrowser.on('close', () => this.failAll('browser pipe closed'));
    fromBrowser.on('error', () => this.failAll('browser pipe error'));
    toBrowser.on('error', () => this.failAll('browser pipe error'));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
    if (this.closed) return Promise.reject(new Error(`netlab cdp: ${method}: connection closed`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`netlab cdp: ${method} timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject, timer });
      this.toBrowser.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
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

  close(): void {
    this.failAll('closed');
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
      if (msg.error) p.reject(new Error(`netlab cdp: ${p.method}: ${msg.error.message} (${msg.error.code ?? '?'})`));
      else p.resolve(msg.result ?? {});
      return;
    }
    if (msg.method) {
      for (const handler of this.handlers.get(msg.method) ?? []) handler(msg.params ?? {}, msg.sessionId);
    }
  }

  private failAll(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`netlab cdp: ${p.method}: ${reason}`));
    }
    this.pending.clear();
  }
}
