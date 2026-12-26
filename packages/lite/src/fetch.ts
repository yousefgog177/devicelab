/**
 * `window.fetch()` for lite pages (jsdom has none): a minimal implementation over Node's fetch (undici), scoped to
 * the session. It is installed for browser versions that have `fetch` (compatibility data), before feature gating.
 *
 * What it does:
 * - Fetches `http:`/`https:` URLs that are same-origin with the document or on a loopback host (`localhost`,
 *   `127.0.0.0/8`, `[::1]`), and `data:` URLs. Anything else rejects with a TypeError that says so; redirects are
 *   followed by lite (up to 20) and each hop must stay in that scope.
 * - Sends the profile's `User-Agent`, `Accept-Language`, `DNT` and `Sec-GPC` (when those settings are on) and
 *   (Chromium) client hints, `Accept: *\/*`, a `Referer` (strict-origin-when-cross-origin) and, for cross-origin or
 *   non-GET/HEAD requests, `Origin`. Session cookies are sent and stored by the `credentials` mode (default
 *   `same-origin`). Headers scripts may not set (Fetch's forbidden request headers) are dropped.
 * - Supports `method`, `headers`, `body` (string, URLSearchParams, ArrayBuffer and views, Blob), `credentials`,
 *   `redirect` and `signal`. The response is read whole before the promise resolves; it has `ok`, `status`,
 *   `statusText`, `url`, `redirected`, `type`, `headers` (the window's `Headers`), `bodyUsed`, `text()`, `json()`,
 *   `arrayBuffer()`, `blob()` and `clone()`.
 * - Offline (`network.shaping` offline): every http(s) request rejects with a TypeError (Failed to fetch); `data:` URLs
 *   still resolve, as in browsers.
 *
 * What it does not do: CORS checks, the HTTP cache, streaming bodies (`body`), `Request`/`Response` constructors
 * (not exposed; the response's class is not a global), FormData bodies, `keepalive`, priorities, service workers.
 * The applied report lists it as `area.fetch` (approximate).
 */
import type { ClientHintStore } from './client-hints.js';

type Win = Window & typeof globalThis;

export interface FetchContext {
  userAgent?: string;
  acceptLanguage: string;
  cookieJar: {
    getCookieString(url: string): Promise<string>;
    setCookie(cookie: string, url: string, options?: { ignoreError?: boolean }): Promise<unknown>;
  };
  clientHints?: ClientHintStore;
  /** Extra headers sent with every request, read at each request (`DNT`, `Sec-GPC`: devices.ts `privacyHeaders`). */
  extraHeaders?: () => Record<string, string>;
  /** Whether the session is offline (`network.shaping` offline): requests reject as a browser's do. */
  offline?: () => boolean;
}

/** Fetch's forbidden request header names (lower case) and prefixes. */
const FORBIDDEN = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);
const forbidden = (name: string) => FORBIDDEN.has(name) || name.startsWith('proxy-') || name.startsWith('sec-');

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '[::1]';
}

const METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH'];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Installs `fetch` on a window. */
export function installFetch(win: Win, ctx: FetchContext): void {
  const scopeError = (url: string) =>
    new win.TypeError(
      `Failed to fetch: lite fetches only same-origin, loopback and data: URLs in this session (${url} is outside)`,
    );
  const inScope = (u: URL): boolean => {
    if (u.protocol === 'data:') return true;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.origin === win.location.origin || isLoopbackHost(u.hostname);
  };

  let constructing = false;
  interface Stored {
    body: Uint8Array;
    used: boolean;
  }
  const bodies = new WeakMap<object, Stored>();
  class Response {
    readonly #status: number;
    readonly #statusText: string;
    readonly #url: string;
    readonly #redirected: boolean;
    readonly #type: string;
    readonly #headers: Headers;
    constructor(init: {
      status: number;
      statusText: string;
      url: string;
      redirected: boolean;
      type: string;
      headers: [string, string][];
      body: Uint8Array;
    }) {
      if (!constructing) throw new win.TypeError('Illegal constructor');
      this.#status = init.status;
      this.#statusText = init.statusText;
      this.#url = init.url;
      this.#redirected = init.redirected;
      this.#type = init.type;
      this.#headers = new win.Headers(init.headers);
      bodies.set(this, { body: init.body, used: false });
    }
    get type() {
      return this.#type;
    }
    get url() {
      return this.#url;
    }
    get redirected() {
      return this.#redirected;
    }
    get status() {
      return this.#status;
    }
    get ok() {
      return this.#status >= 200 && this.#status <= 299;
    }
    get statusText() {
      return this.#statusText;
    }
    get headers() {
      return this.#headers;
    }
    get bodyUsed() {
      return bodies.get(this)?.used ?? false;
    }
    #consume(): Promise<Uint8Array> {
      const s = bodies.get(this);
      if (!s) return win.Promise.reject(new win.TypeError('Illegal invocation'));
      if (s.used)
        return win.Promise.reject(
          new win.TypeError("Failed to execute 'text' on 'Response': body stream already read"),
        );
      s.used = true;
      return win.Promise.resolve(s.body);
    }
    text(): Promise<string> {
      return this.#consume().then((b) => new TextDecoder().decode(b));
    }
    json(): Promise<unknown> {
      return this.text().then((t) => win.JSON.parse(t));
    }
    arrayBuffer(): Promise<ArrayBuffer> {
      return this.#consume().then((b) => {
        const out = new win.ArrayBuffer(b.byteLength);
        new win.Uint8Array(out).set(b);
        return out;
      });
    }
    blob(): Promise<Blob> {
      return this.#consume().then((b) => {
        const bytes = new win.Uint8Array(b.byteLength);
        bytes.set(b);
        return new win.Blob([bytes], { type: this.#headers.get('content-type') ?? '' });
      });
    }
    clone(): Response {
      const s = bodies.get(this);
      if (!s) throw new win.TypeError('Illegal invocation');
      if (s.used) throw new win.TypeError("Failed to execute 'clone' on 'Response': Response body is already used");
      const headers: [string, string][] = [];
      this.#headers.forEach((v, k) => {
        headers.push([k, v]);
      });
      constructing = true;
      try {
        return new Response({
          status: this.#status,
          statusText: this.#statusText,
          url: this.#url,
          redirected: this.#redirected,
          type: this.#type,
          headers,
          body: s.body,
        });
      } finally {
        constructing = false;
      }
    }
  }
  Object.setPrototypeOf(Response.prototype, win.Object.prototype);
  Object.defineProperty(Response.prototype, Symbol.toStringTag, { value: 'Response', configurable: true });

  const bodyBytes = async (body: unknown): Promise<{ bytes?: Uint8Array; type?: string }> => {
    if (body === undefined || body === null) return {};
    if (typeof body === 'string') return { bytes: new TextEncoder().encode(body), type: 'text/plain;charset=UTF-8' };
    if (body instanceof win.URLSearchParams) {
      return {
        bytes: new TextEncoder().encode(String(body)),
        type: 'application/x-www-form-urlencoded;charset=UTF-8',
      };
    }
    if (body instanceof win.Blob) {
      const buf = await (body as Blob).arrayBuffer();
      return { bytes: new Uint8Array(buf.slice(0)), ...((body as Blob).type ? { type: (body as Blob).type } : {}) };
    }
    if (ArrayBuffer.isView(body)) {
      const v = body as ArrayBufferView;
      return { bytes: new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)) };
    }
    if (Object.prototype.toString.call(body) === '[object ArrayBuffer]') {
      return { bytes: new Uint8Array((body as ArrayBuffer).slice(0)) };
    }
    if (win.FormData && body instanceof win.FormData) {
      throw new win.TypeError('Failed to fetch: lite fetch does not send FormData bodies');
    }
    return { bytes: new TextEncoder().encode(String(body)), type: 'text/plain;charset=UTF-8' };
  };

  const run = async (input: unknown, init: Record<string, unknown>): Promise<Response> => {
    const raw = typeof input === 'object' && input !== null && 'href' in input ? String(input.href) : String(input);
    let url: URL;
    try {
      url = new URL(raw, win.document.baseURI);
    } catch {
      throw new win.TypeError(`Failed to execute 'fetch' on 'Window': Failed to parse URL from ${raw}`);
    }
    if (url.username || url.password) {
      throw new win.TypeError(
        `Failed to execute 'fetch' on 'Window': Request cannot be constructed from a URL that includes credentials: ${raw}`,
      );
    }
    let method = init.method === undefined ? 'GET' : String(init.method);
    if (METHODS.includes(method.toUpperCase())) method = method.toUpperCase();
    if (['CONNECT', 'TRACE', 'TRACK'].includes(method.toUpperCase())) {
      throw new win.TypeError(`Failed to execute 'fetch' on 'Window': '${method}' HTTP method is unsupported.`);
    }
    if ((method === 'GET' || method === 'HEAD') && init.body !== undefined && init.body !== null) {
      throw new win.TypeError("Failed to execute 'fetch' on 'Window': Request with GET/HEAD method cannot have body.");
    }
    const credentials = init.credentials === undefined ? 'same-origin' : String(init.credentials);
    const redirect = init.redirect === undefined ? 'follow' : String(init.redirect);
    const signal = init.signal as AbortSignal | undefined | null;
    const pageHeaders = new win.Headers((init.headers ?? undefined) as HeadersInit | undefined);
    const { bytes, type } = await bodyBytes(init.body);
    if (signal?.aborted) throw signal.reason;
    if (!inScope(url)) throw scopeError(url.href);

    const controller = new AbortController();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      if (!signal) return;
      onAbort = () => {
        controller.abort();
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort);
    });
    aborted.catch(() => undefined);
    const docUrl = new URL(win.location.href);
    try {
      let current = url;
      let currentMethod = method;
      let currentBody = bytes;
      let redirected = false;
      for (let hop = 0; ; hop++) {
        const sameOrigin = current.protocol !== 'data:' && current.origin === docUrl.origin;
        const headers: Record<string, string> = {};
        pageHeaders.forEach((v, k) => {
          if (!forbidden(k)) headers[k] = v;
        });
        if (ctx.userAgent !== undefined && headers['user-agent'] === undefined) headers['user-agent'] = ctx.userAgent;
        headers.accept ??= '*/*';
        headers['accept-language'] ??= ctx.acceptLanguage;
        if (currentBody && type && headers['content-type'] === undefined) headers['content-type'] = type;
        if (current.protocol !== 'data:') {
          // Offline (network.shaping offline): a browser fails the request before it leaves (ERR_INTERNET_DISCONNECTED).
          if (ctx.offline?.()) throw new win.TypeError('Failed to fetch');
          Object.assign(headers, ctx.extraHeaders?.() ?? {});
          Object.assign(headers, ctx.clientHints?.headersFor(current.href, docUrl.href) ?? {});
          if (docUrl.protocol === 'http:' || docUrl.protocol === 'https:') {
            const ref = new URL(docUrl.href);
            ref.hash = '';
            headers.referer = sameOrigin ? ref.href : `${ref.origin}/`;
            if (!sameOrigin || (currentMethod !== 'GET' && currentMethod !== 'HEAD')) headers.origin = docUrl.origin;
          }
          if (credentials === 'include' || (credentials === 'same-origin' && sameOrigin)) {
            const cookie = await ctx.cookieJar.getCookieString(current.href);
            if (cookie) headers.cookie = cookie;
          }
        }
        const res = await Promise.race([
          globalThis.fetch(current.href, {
            method: currentMethod,
            headers,
            ...(currentBody ? { body: currentBody as Uint8Array<ArrayBuffer> } : {}),
            redirect: 'manual',
            signal: controller.signal,
          }),
          aborted,
        ]);
        if (current.protocol !== 'data:') {
          ctx.clientHints?.accept(current.href, res.headers.get('accept-ch'));
          if (credentials === 'include' || (credentials === 'same-origin' && sameOrigin)) {
            for (const c of res.headers.getSetCookie?.() ?? []) {
              await ctx.cookieJar.setCookie(c, current.href, { ignoreError: true });
            }
          }
        }
        const location = res.headers.get('location');
        if (REDIRECTS.has(res.status) && location !== null && redirect !== 'manual') {
          await res.body?.cancel();
          if (redirect === 'error') throw new win.TypeError('Failed to fetch: redirect mode is "error"');
          if (hop >= 20) throw new win.TypeError('Failed to fetch: too many redirects');
          const next = new URL(location, current);
          if (!inScope(next)) throw scopeError(next.href);
          if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
            if (currentMethod !== 'HEAD') currentMethod = 'GET';
            currentBody = undefined;
          }
          current = next;
          redirected = true;
          continue;
        }
        const body = new Uint8Array(await Promise.race([res.arrayBuffer(), aborted]));
        const headersOut: [string, string][] = [];
        res.headers.forEach((v, k) => {
          if (k !== 'set-cookie' && k !== 'set-cookie2') headersOut.push([k, v]);
        });
        constructing = true;
        try {
          return new Response({
            status: res.status,
            statusText: res.statusText,
            url: current.href.replace(/#.*$/, ''),
            redirected,
            type: current.protocol === 'data:' || sameOrigin ? 'basic' : 'cors',
            headers: headersOut,
            body,
          });
        } finally {
          constructing = false;
        }
      }
    } catch (e) {
      if (e instanceof win.TypeError || e instanceof win.DOMException || (signal && e === signal.reason)) throw e;
      throw new win.TypeError('Failed to fetch');
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  };

  const fetchFn = function fetch(...args: unknown[]): Promise<Response> {
    if (args.length < 1) {
      return win.Promise.reject(
        new win.TypeError("Failed to execute 'fetch' on 'Window': 1 argument required, but only 0 present."),
      );
    }
    const init = (args[1] ?? {}) as Record<string, unknown>;
    return new win.Promise<Response>((resolve, reject) => {
      run(args[0], init).then(resolve, reject);
    });
  };
  Object.defineProperty(fetchFn, 'length', { value: 1 });
  Object.defineProperty(win, 'fetch', { value: fetchFn, writable: true, enumerable: true, configurable: true });
}
