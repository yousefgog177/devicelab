/**
 * A minimal lite `Page` (plans/02 "BrowserContext, Page, Frame, Locator, Worker"): `goto`, `evaluate`, `close`. Each
 * navigation creates a new jsdom window with the profile's platform installed before the document is parsed.
 *
 * Scripts of the page run inside jsdom (`runScripts: 'dangerously'`): in a node:vm context of this process, with no
 * sandbox. Use lite pages for trusted test pages only.
 *
 * Page loading uses the `node` transport: Node's fetch (undici) for the document, jsdom's resource loader for
 * subresources, both with the profile's User-Agent, Accept-Language and (Chromium profiles) Sec-CH-UA* client hints
 * (client-hints.ts). Not covered in L1: iframes with their own profile install, history navigation, `file:`
 * subresources, HTTP cache semantics.
 */
// Must load before jsdom: stylesheet media queries are evaluated by lite (media-hook.ts).
import './media-hook.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { type CookieJar, JSDOM, VirtualConsole } from 'jsdom';
import type { ClientHintStore } from './client-hints.js';
import type { VirtualClock } from './clock.js';
import { type InstallResult, installPlatform } from './install.js';
import type { LitePlatform } from './platform.js';

type Win = Window & typeof globalThis;

export interface LiteResponse {
  url: string;
  status: number;
  ok: boolean;
  headers: Record<string, string>;
}

export interface GotoOptions {
  /** For HTML content: the document URL (default `about:blank`). */
  url?: string;
  /** `Referer` for the document request. */
  referrer?: string;
}

export interface ConsoleMessage {
  type: string;
  text: string;
}

export interface LitePage extends AsyncDisposable {
  /** The current document's window (a new one after each `goto`). */
  readonly window: Win;
  readonly document: Document;
  /** Whether the current document is a secure context. */
  readonly secureContext: boolean;
  /** Console output and jsdom errors of this page (not forwarded to the Node.js console). */
  readonly console: readonly ConsoleMessage[];
  url(): string;
  /**
   * Loads a URL (`http:`, `https:`, `file:`, `data:`, `about:blank`) or, when the string starts with `<`, an HTML
   * document. Resolves with the response, or null for HTML content and `about:blank`.
   */
  goto(target: string, options?: GotoOptions): Promise<LiteResponse | null>;
  /** Runs a function in the page's window realm; the argument and result are copied (structured clone). */
  evaluate<R, A = undefined>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<Awaited<R>>;
  close(): Promise<void>;
  readonly closed: boolean;
}

/** The session's cookie jar (a jsdom `CookieJar`), typed structurally so the public types do not need jsdom's. */
export interface SessionCookieJar {
  getCookieString(url: string): Promise<string>;
  setCookie(cookie: string, url: string, options?: { ignoreError?: boolean }): Promise<unknown>;
}

export interface PageFactoryOptions {
  platform: LitePlatform;
  cookieJar: SessionCookieJar;
  /** Load scripts, style sheets and other subresources (default true). */
  subresources: boolean;
  /** Forward page console output to the Node.js console (default false: collected in `page.console`). */
  forwardConsole: boolean;
  /** The session clock. */
  clock?: VirtualClock;
  /** The session's client hint state (Chromium profiles with userAgentData). */
  clientHints?: ClientHintStore;
  onClose(page: LitePage): void;
}

/**
 * An undici dispatcher interceptor for a document's subresource requests: replaces jsdom's fixed
 * `Accept-Language: en` with the profile's and adds the client hint headers for the request URL.
 */
function requestHeaderInterceptor(
  acceptLanguage: string,
  hints: ((url: string) => Record<string, string>) | undefined,
) {
  type Dispatch = (opts: { headers?: unknown; origin?: unknown; path?: unknown }, handler: unknown) => boolean;
  return (dispatch: Dispatch): Dispatch =>
    (opts, handler) => {
      let extra: Record<string, string> = {};
      if (hints && opts.origin !== undefined) {
        try {
          extra = hints(new URL(String(opts.path ?? '/'), String(opts.origin)).href);
        } catch {
          extra = {};
        }
      }
      const h = opts.headers;
      if (Array.isArray(h)) {
        const headers = [...h];
        for (let i = 0; i + 1 < headers.length; i += 2) {
          if (String(headers[i]).toLowerCase() === 'accept-language' && headers[i + 1] === 'en')
            headers[i + 1] = acceptLanguage;
        }
        const present = new Set(headers.filter((_, i) => i % 2 === 0).map((k) => String(k).toLowerCase()));
        for (const [k, v] of Object.entries(extra)) if (!present.has(k)) headers.push(k, v);
        return dispatch({ ...opts, headers }, handler);
      }
      const headers: Record<string, unknown> = h && typeof h === 'object' ? { ...(h as Record<string, unknown>) } : {};
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'accept-language' && headers[k] === 'en') headers[k] = acceptLanguage;
      }
      const present = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
      for (const [k, v] of Object.entries(extra)) if (!present.has(k)) headers[k] = v;
      return dispatch({ ...opts, headers }, handler);
    };
}

function cloneOut<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

class Page implements LitePage {
  #dom: JSDOM;
  #secure = false;
  #install: InstallResult = { secureContext: false, stylesheetMedia: false };
  #closed = false;
  #console: ConsoleMessage[] = [];
  readonly #opts: PageFactoryOptions;

  constructor(opts: PageFactoryOptions, html: string, url: string) {
    this.#opts = opts;
    this.#dom = this.#create(html, url);
  }

  #create(html: string, url: string, extra: { contentType?: string; referrer?: string } = {}): JSDOM {
    const { platform, cookieJar } = this.#opts;
    const virtualConsole = new VirtualConsole();
    if (this.#opts.forwardConsole) virtualConsole.forwardTo(console);
    for (const type of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir'] as const) {
      virtualConsole.on(type, (...args: unknown[]) => {
        this.#console.push({ type, text: args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ') });
      });
    }
    virtualConsole.on('jsdomError', (e: Error) => {
      this.#console.push({ type: 'jsdomError', text: e.message });
    });
    const resources = this.#opts.subresources
      ? {
          ...(platform.navigator.userAgent !== undefined ? { userAgent: platform.navigator.userAgent } : {}),
          interceptors: [
            requestHeaderInterceptor(
              platform.acceptLanguage,
              this.#opts.clientHints
                ? (target: string) => this.#opts.clientHints?.headersFor(target, url) ?? {}
                : undefined,
            ),
          ],
        }
      : undefined;
    return new JSDOM(html, {
      url,
      ...(extra.contentType ? { contentType: extra.contentType } : {}),
      ...(extra.referrer ? { referrer: extra.referrer } : {}),
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      cookieJar: cookieJar as CookieJar,
      virtualConsole,
      ...(resources ? { resources: resources as never } : {}),
      beforeParse: (win) => {
        this.#install = installPlatform(win as unknown as Win, platform, url, {
          ...(this.#opts.clock ? { clock: this.#opts.clock } : {}),
          fetch: {
            ...(platform.navigator.userAgent !== undefined ? { userAgent: platform.navigator.userAgent } : {}),
            acceptLanguage: platform.acceptLanguage,
            cookieJar,
            ...(this.#opts.clientHints ? { clientHints: this.#opts.clientHints } : {}),
          },
        });
        this.#secure = this.#install.secureContext;
      },
    });
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('the page is closed');
  }

  get window(): Win {
    return this.#dom.window as unknown as Win;
  }
  get document(): Document {
    return this.#dom.window.document as unknown as Document;
  }
  get secureContext(): boolean {
    return this.#secure;
  }
  /** What the platform install did for the current window (feature gating, stylesheet media). */
  get installResult(): InstallResult {
    return this.#install;
  }
  get console(): readonly ConsoleMessage[] {
    return this.#console;
  }
  get closed(): boolean {
    return this.#closed;
  }

  url(): string {
    return this.#dom.window.location.href;
  }

  #replace(create: () => JSDOM): void {
    const prev = this.#dom;
    const detach = this.#install.detach;
    this.#dom = create();
    detach?.();
    prev.window.close();
  }

  async goto(target: string, options: GotoOptions = {}): Promise<LiteResponse | null> {
    this.#assertOpen();
    if (target.trimStart().startsWith('<')) {
      this.#replace(() => this.#create(target, options.url ?? 'about:blank'));
      return null;
    }
    if (target === 'about:blank') {
      this.#replace(() => this.#create('', 'about:blank'));
      return null;
    }
    const u = new URL(target);
    if (u.protocol === 'file:') {
      const body = await readFile(fileURLToPath(u), 'utf8');
      this.#replace(() => this.#create(body, u.href));
      return { url: u.href, status: 200, ok: true, headers: {} };
    }
    const { platform, cookieJar } = this.#opts;
    const headers: Record<string, string> = {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': platform.acceptLanguage,
    };
    if (platform.navigator.userAgent !== undefined) headers['User-Agent'] = platform.navigator.userAgent;
    if (options.referrer) headers.Referer = options.referrer;
    Object.assign(headers, this.#opts.clientHints?.headersFor(u.href) ?? {});
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      const cookie = await cookieJar.getCookieString(u.href);
      if (cookie) headers.Cookie = cookie;
    }
    const res = await fetch(u.href, { headers, redirect: 'follow' });
    const body = await res.text();
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      responseHeaders[k] = v;
    });
    const finalUrl = res.url || u.href;
    this.#opts.clientHints?.accept(finalUrl, res.headers.get('accept-ch'));
    for (const c of res.headers.getSetCookie?.() ?? []) await cookieJar.setCookie(c, finalUrl, { ignoreError: true });
    const contentType = res.headers.get('content-type') ?? undefined;
    const html = contentType && !/html|xml/i.test(contentType) ? '' : body;
    this.#replace(() =>
      this.#create(html, finalUrl, {
        ...(contentType && /html|xml/i.test(contentType) ? { contentType } : {}),
        ...(options.referrer ? { referrer: options.referrer } : {}),
      }),
    );
    return { url: finalUrl, status: res.status, ok: res.ok, headers: responseHeaders };
  }

  /** Synchronous evaluation (no awaiting); used by the probe and by `evaluate`. */
  evaluateRaw(fn: string | ((arg: never) => unknown), arg?: unknown): unknown {
    this.#assertOpen();
    const win = this.#dom.window as unknown as { eval(src: string): unknown; JSON: JSON };
    const src = typeof fn === 'function' ? fn.toString() : fn;
    const f = win.eval(`(${src})`);
    if (typeof f !== 'function') return f;
    const a = arg === undefined ? undefined : win.JSON.parse(JSON.stringify(arg));
    return (f as (x: unknown) => unknown)(a);
  }

  async evaluate<R, A = undefined>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<Awaited<R>> {
    const r = this.evaluateRaw(fn as string | ((arg: never) => unknown), arg);
    const value = r && typeof (r as { then?: unknown }).then === 'function' ? await (r as Promise<R>) : r;
    return cloneOut(value) as Awaited<R>;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#install.detach?.();
    this.#dom.window.close();
    this.#opts.onClose(this);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}

export function createPage(
  opts: PageFactoryOptions,
  html = '',
  url = 'about:blank',
): LitePage & {
  evaluateRaw(fn: string | ((arg: never) => unknown), arg?: unknown): unknown;
  readonly installResult: InstallResult;
} {
  return new Page(opts, html, url);
}
