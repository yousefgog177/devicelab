import type { Readable, Writable } from 'node:stream';

/**
 * A message transport: one JSON text message per call. CDP and BiDi clients sit on top of this, so pipes,
 * WebSockets and in-process fakes are interchangeable (plans/13 section 3.1, transport layer).
 */
export interface Transport {
  send(message: string): void;
  close(): void;
  onmessage: ((message: string) => void) | undefined;
  onclose: ((reason: string) => void) | undefined;
}

/** Opens a fresh transport; used for the first connection and for every reconnect attempt. */
export type TransportFactory = () => Promise<Transport>;

/** WebSocket transport on Node's built-in WebSocket client (Node 24). */
export class WebSocketTransport implements Transport {
  onmessage: ((message: string) => void) | undefined;
  onclose: ((reason: string) => void) | undefined;
  #closed = false;

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (event) => {
      const data = event.data;
      if (typeof data === 'string') this.onmessage?.(data);
      else if (data instanceof ArrayBuffer) this.onmessage?.(Buffer.from(data).toString('utf8'));
    });
    ws.addEventListener('close', (event) => this.#finish(`websocket closed (${event.code})`));
    ws.addEventListener('error', () => this.#finish('websocket error'));
  }

  static connect(url: string, timeoutMs = 10_000): Promise<WebSocketTransport> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`WebSocket connect to ${url} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      const onError = (): void => {
        clearTimeout(timer);
        reject(new Error(`WebSocket connect to ${url} failed`));
      };
      ws.addEventListener('error', onError, { once: true });
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          ws.removeEventListener('error', onError);
          resolve(new WebSocketTransport(ws));
        },
        { once: true },
      );
    });
  }

  send(message: string): void {
    if (!this.#closed) this.ws.send(message);
  }

  close(): void {
    this.ws.close();
    this.#finish('closed by client');
  }

  #finish(reason: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.onclose?.(reason);
  }
}

/**
 * `--remote-debugging-pipe` framing: one JSON message per NUL-terminated frame; the browser reads fd 3 and writes
 * fd 4. The caller spawns the browser and passes the two streams.
 */
export class PipeTransport implements Transport {
  onmessage: ((message: string) => void) | undefined;
  onclose: ((reason: string) => void) | undefined;
  #pending: Buffer[] = [];
  #closed = false;

  constructor(
    private readonly toBrowser: Writable,
    fromBrowser: Readable,
  ) {
    fromBrowser.on('data', (chunk: Buffer) => this.#onData(chunk));
    fromBrowser.on('close', () => this.#finish('pipe closed: browser exited'));
    fromBrowser.on('end', () => this.#finish('pipe closed: browser exited'));
    fromBrowser.on('error', (error) => this.#finish(`pipe error: ${error.message}`));
    toBrowser.on('error', (error) => this.#finish(`pipe error: ${error.message}`));
  }

  send(message: string): void {
    if (this.#closed) return;
    this.toBrowser.write(message);
    this.toBrowser.write('\0');
  }

  close(): void {
    this.toBrowser.end();
    this.#finish('closed by client');
  }

  #onData(chunk: Buffer): void {
    let start = 0;
    let end = chunk.indexOf(0, start);
    while (end !== -1) {
      this.#pending.push(chunk.subarray(start, end));
      const message = Buffer.concat(this.#pending).toString('utf8');
      this.#pending = [];
      this.onmessage?.(message);
      start = end + 1;
      end = chunk.indexOf(0, start);
    }
    if (start < chunk.length) this.#pending.push(chunk.subarray(start));
  }

  #finish(reason: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.onclose?.(reason);
  }
}

/** Reads the browser-level WebSocket URL from a DevTools HTTP endpoint (`/json/version`), e.g. an ADB forward. */
export async function discoverCdpWebSocketUrl(httpEndpoint: string, timeoutMs = 10_000): Promise<string> {
  const url = new URL('/json/version', httpEndpoint);
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`GET ${url} answered ${response.status}`);
  const body = (await response.json()) as { webSocketDebuggerUrl?: unknown };
  if (typeof body.webSocketDebuggerUrl !== 'string') throw new Error(`GET ${url}: no webSocketDebuggerUrl`);
  return body.webSocketDebuggerUrl;
}

/**
 * Creates a classic WebDriver session with `webSocketUrl: true` over HTTP (safaridriver, WebKitWebDriver,
 * geckodriver) and returns the session id and the BiDi WebSocket URL (plans/13 section 2.2, Connection).
 */
export async function createWebDriverBidiSession(
  driverUrl: string,
  alwaysMatch: Record<string, unknown> = {},
  timeoutMs = 30_000,
): Promise<{ sessionId: string; webSocketUrl: string; capabilities: Record<string, unknown> }> {
  const url = new URL('session', driverUrl.endsWith('/') ? driverUrl : `${driverUrl}/`);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ capabilities: { alwaysMatch: { ...alwaysMatch, webSocketUrl: true } } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await response.json()) as {
    value?: { sessionId?: unknown; capabilities?: Record<string, unknown>; error?: unknown; message?: unknown };
  };
  const value = body.value ?? {};
  if (!response.ok || typeof value.sessionId !== 'string') {
    throw new Error(`POST ${url} failed: ${String(value.error ?? response.status)} ${String(value.message ?? '')}`);
  }
  const capabilities = value.capabilities ?? {};
  const webSocketUrl = capabilities.webSocketUrl;
  if (typeof webSocketUrl !== 'string') throw new Error(`POST ${url}: driver returned no webSocketUrl capability`);
  return { sessionId: value.sessionId, webSocketUrl, capabilities };
}
