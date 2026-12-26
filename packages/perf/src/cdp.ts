/**
 * A minimal Chrome DevTools Protocol client over the WebSocket built into Node (22+), for the calibration runner.
 * Flat sessions only: commands for a page carry its `sessionId`. No dependencies.
 */

export class CdpError extends Error {
  override readonly name = 'CdpError';
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
}

export class CdpClient {
  #ws: WebSocket;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #closed = false;

  private constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.addEventListener('message', (ev: MessageEvent) => this.#onMessage(ev.data));
    ws.addEventListener('close', () => this.#failAll('CDP connection closed'));
    ws.addEventListener('error', () => this.#failAll('CDP connection error'));
  }

  /** Connects to a `ws://127.0.0.1:<port>/devtools/browser/<id>` endpoint. */
  static connect(url: string, timeoutMs = 10_000): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new CdpError(`CDP connect timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpClient(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new CdpError(`cannot connect to ${url}`));
      });
    });
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    opts: { sessionId?: string; timeoutMs?: number } = {},
  ): Promise<T> {
    if (this.#closed) return Promise.reject(new CdpError(`CDP connection closed (${method})`));
    const id = this.#nextId++;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new CdpError(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, method });
      this.#ws.send(JSON.stringify({ id, method, params, ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) }));
    });
  }

  close(): void {
    this.#closed = true;
    try {
      this.#ws.close();
    } catch {
      // already closed
    }
    this.#failAll('CDP connection closed');
  }

  #onMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    let msg: { id?: number; result?: unknown; error?: { message?: string; code?: number } };
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.id === undefined) return; // events are not used
    const p = this.#pending.get(msg.id);
    if (!p) return;
    this.#pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new CdpError(`${p.method}: ${msg.error.message ?? 'error'} (${msg.error.code ?? '?'})`));
    else p.resolve(msg.result ?? {});
  }

  #failAll(why: string): void {
    this.#closed = true;
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(new CdpError(`${why} (${p.method})`));
      this.#pending.delete(id);
    }
  }
}

/** Evaluates an expression in a page session and returns its value (`returnByValue`); throws on a page exception. */
export async function evaluate<T>(
  cdp: CdpClient,
  sessionId: string,
  expression: string,
  timeoutMs = 120_000,
): Promise<T> {
  const r = await cdp.send<{
    result: { value?: unknown };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, { sessionId, timeoutMs });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new CdpError(`page exception: ${d.exception?.description ?? d.text ?? 'unknown'}`);
  }
  return r.result.value as T;
}
