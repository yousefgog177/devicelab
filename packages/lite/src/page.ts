/**
 * A minimal lite `Page` (plans/02 "BrowserContext, Page, Frame, Locator, Worker"): `goto`, `evaluate`, `close`. Each
 * navigation creates a new jsdom window with the profile's platform installed before the document is parsed.
 *
 * Scripts of the page run inside jsdom (`runScripts: 'dangerously'`): in a node:vm context of this process, with no
 * sandbox. Use lite pages for trusted test pages only.
 *
 * Page loading uses the `node` transport: Node's fetch (undici) for the document, jsdom's resource loader for
 * subresources, both with the profile's User-Agent, Accept-Language and (Chromium profiles) Sec-CH-UA* client hints
 * (client-hints.ts); frame documents jsdom loads go through the same resource loader, so they get the same headers.
 *
 * Every iframe and frame window jsdom creates in a page gets the same install as the page's window before its
 * scripts run (frames.ts): platform values, feature gating, Date and Intl, the session clock (shared, so timers of
 * all windows run in one order), session-scoped `fetch` for the frame's own origin. A frame's viewport
 * (`innerWidth`, `innerHeight`, width and height media features) is its `width` and `height` attributes (default
 * 300 x 150): there is no layout. A frame is a secure context when its URL is potentially trustworthy (`about:` URLs
 * inherit) and its parent is one.
 *
 * `window.open()` opens a new page of the session (windows.ts has the handle it returns and its limits).
 *
 * Not covered in L1: history navigation, top-level navigations started by page scripts (jsdom performs fragment
 * navigations only), `file:` subresources, HTTP cache semantics.
 */
// Must load before jsdom: stylesheet media queries are evaluated by lite (media-hook.ts).
import './media-hook.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { type CookieJar, JSDOM, VirtualConsole } from 'jsdom';
import type { ClientHintStore } from './client-hints.js';
import type { VirtualClock } from './clock.js';
import { privacyHeaders } from './devices.js';
import type { FrameHost } from './frames.js';
import { type InstallOptions, type InstallResult, installPlatform, type LiveWindow } from './install.js';
import type { LitePlatform } from './platform.js';
import { isPotentiallyTrustworthy } from './secure-context.js';
import type { OpenFeatures, WindowOps } from './windows.js';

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
  /** The page whose window (or one of its frames) opened this one with `window.open()`; null otherwise or with `noopener`. */
  opener(): LitePage | null;
}

/** A `window.open()` call, for the session to serve. */
export interface OpenRequest {
  /** The URL resolved against the opener's base URL, or `''`. */
  url: string;
  /** The target name or keyword (`_blank` when none was given). */
  target: string;
  features: OpenFeatures;
  /** The window that called `open()`: the page's window or one of its frame windows. */
  openerWindow: Window & typeof globalThis;
  /** The page that window belongs to. */
  page: LitePage;
}

/** How a page was created (pages `window.open()` creates). */
export interface PageInit {
  /** The browsing context name (`window.name`), kept across the page's navigations. */
  name?: string;
  /** Opened by `window.open()`: the page's scripts may close it. */
  openedByScript?: boolean;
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
  /** Serves `window.open()` (absent: jsdom's "not implemented" `open`). */
  open?(request: OpenRequest): unknown;
  onClose(page: LitePage): void;
  /** Every window installed for the page (its documents and their frames), for runtime updates. */
  onLive?(live: LiveWindow): void;
}

/** A frame's viewport without layout: its `width` and `height` attributes in CSS px (default 300 x 150). */
export function frameViewport(element: Element | null | undefined): { width: number; height: number } {
  const dim = (name: string, fallback: number) => {
    const m = /^\s*(\d+)(?:\.\d*)?\s*(?:px)?\s*$/i.exec(element?.getAttribute(name) ?? '');
    return m ? Number(m[1]) : fallback;
  };
  return { width: dim('width', 300), height: dim('height', 150) };
}

/** The platform a frame window presents: the page's, with the frame's viewport. */
function framePlatform(p: LitePlatform, viewport: { width: number; height: number }): LitePlatform {
  return {
    ...p,
    window: { ...p.window, innerWidth: viewport.width, innerHeight: viewport.height },
    media: { ...p.media, viewport },
  };
}

/** Whether a frame window is a secure context: its URL is potentially trustworthy (about: inherits) and its parent is. */
function frameSecure(url: string, parentSecure: boolean, treatAsSecure: readonly string[]): boolean {
  if (!parentSecure) return false;
  if (url.startsWith('about:')) return true;
  return isPotentiallyTrustworthy(url, treatAsSecure);
}

/**
 * An undici dispatcher interceptor for a document's subresource and XMLHttpRequest requests: replaces jsdom's fixed
 * `Accept-Language: en` with the profile's, adds `DNT` / `Sec-GPC` for the profile's privacy settings and the client
 * hint headers for the request URL, and fails every request while the session is offline.
 */
function requestHeaderInterceptor(
  acceptLanguage: string,
  hints: ((url: string) => Record<string, string>) | undefined,
  platform?: LitePlatform,
) {
  type Dispatch = (opts: { headers?: unknown; origin?: unknown; path?: unknown }, handler: unknown) => boolean;
  return (dispatch: Dispatch): Dispatch =>
    (opts, handler) => {
      // Offline (network.shaping offline): the request fails before it leaves, as a browser's does.
      if (platform && !platform.apis.network.onLine) throw new TypeError('net::ERR_INTERNET_DISCONNECTED');
      let extra: Record<string, string> = platform ? privacyHeaders(platform) : {};
      if (hints && opts.origin !== undefined) {
        try {
          extra = { ...extra, ...hints(new URL(String(opts.path ?? '/'), String(opts.origin)).href) };
        } catch {
          // A URL that does not parse gets no client hints.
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
  /** The current window: the one being parsed during a navigation (its scripts see their page as current). */
  #win!: Win;
  #secure = false;
  #install: InstallResult = { secureContext: false, stylesheetMedia: false };
  #closed = false;
  #closing = false;
  #console: ConsoleMessage[] = [];
  #name: string;
  #opener: unknown = null;
  #openerPage: LitePage | null = null;
  readonly #openedByScript: boolean;
  /** jsdom's own `close()` of each window (lite replaces `close` on script-opened windows). */
  readonly #jsdomClose = new WeakMap<object, () => void>();
  readonly #opts: PageFactoryOptions;

  constructor(opts: PageFactoryOptions, html: string, url: string, init: PageInit = {}) {
    this.#opts = opts;
    this.#name = init.name ?? '';
    this.#openedByScript = init.openedByScript ?? false;
    this.#dom = this.#create(html, url);
  }

  /** The session sets the opener of a page `window.open()` created (what its scripts read as `opener`). */
  setOpener(value: unknown, page: LitePage | null): void {
    this.#opener = value;
    this.#openerPage = page;
  }

  opener(): LitePage | null {
    return this.#openerPage;
  }

  /** Closed, or closing after its script called `close()` (what `window.closed` reports). */
  get closedForScripts(): boolean {
    return this.#closed || this.#closing;
  }

  /** `window.close()` from a script: closes a page `window.open()` created (in a task), else does nothing. */
  scriptClose(): void {
    if (this.#closed || this.#closing) return;
    if (!this.#openedByScript) {
      this.#console.push({ type: 'warn', text: 'Scripts may close only the windows that were opened by them.' });
      return;
    }
    this.#closing = true;
    setTimeout(() => void this.close(), 0);
  }

  /** Records a console message for the page (errors of navigations lite starts for it). */
  report(type: string, text: string): void {
    this.#console.push({ type, text });
  }

  #fetchContext(): NonNullable<InstallOptions['fetch']> {
    const { platform, cookieJar } = this.#opts;
    return {
      ...(platform.navigator.userAgent !== undefined ? { userAgent: platform.navigator.userAgent } : {}),
      acceptLanguage: platform.acceptLanguage,
      cookieJar,
      ...(this.#opts.clientHints ? { clientHints: this.#opts.clientHints } : {}),
      extraHeaders: () => privacyHeaders(platform),
      offline: () => !platform.apis.network.onLine,
    };
  }

  #openOp(win: Win): WindowOps['open'] {
    return (url, target, features) =>
      this.#opts.open ? this.#opts.open({ url, target, features, openerWindow: win, page: this }) : null;
  }

  /** Installs the frame windows of a window whose secure-context state is `parentSecure`. */
  #frameHost(parentSecure: boolean): FrameHost {
    return (child, { url, element }) => {
      const secure = frameSecure(url, parentSecure, this.#opts.platform.treatAsSecure);
      const childWin = child as unknown as { _document?: { _isDestroyed?: boolean } };
      const result = installPlatform(child, framePlatform(this.#opts.platform, frameViewport(element)), url, {
        ...(this.#opts.clock ? { clock: this.#opts.clock } : {}),
        fetch: this.#fetchContext(),
        secureContext: secure,
        ...(this.#opts.open
          ? {
              windows: {
                open: this.#openOp(child),
                opener: () => null,
                closed: () => childWin._document?._isDestroyed === true,
              },
            }
          : {}),
        frameHost: this.#frameHost(secure),
        ...(this.#opts.onLive ? { onLive: (live: LiveWindow) => this.#opts.onLive?.(live) } : {}),
      });
      return result.detach;
    };
  }

  #create(html: string | Uint8Array, url: string, extra: { contentType?: string; referrer?: string } = {}): JSDOM {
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
              platform,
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
      beforeParse: (jsdomWindow) => {
        const win = jsdomWindow as unknown as Win;
        this.#win = win;
        this.#jsdomClose.set(win, win.close.bind(win));
        if (this.#name) win.name = this.#name;
        const secure = isPotentiallyTrustworthy(url, platform.treatAsSecure);
        this.#install = installPlatform(win, platform, url, {
          ...(this.#opts.clock ? { clock: this.#opts.clock } : {}),
          fetch: this.#fetchContext(),
          ...(this.#opts.open
            ? {
                windows: {
                  open: this.#openOp(win),
                  opener: () => this.#opener,
                  closed: () => this.closedForScripts,
                  close: () => this.scriptClose(),
                },
              }
            : {}),
          frameHost: this.#frameHost(secure),
          ...(this.#opts.onLive ? { onLive: (live: LiveWindow) => this.#opts.onLive?.(live) } : {}),
        });
        this.#secure = this.#install.secureContext;
      },
    });
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('the page is closed');
  }

  get window(): Win {
    return this.#win;
  }
  get document(): Document {
    return this.#win.document;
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
    return this.#win.location.href;
  }

  #destroy(dom: JSDOM): void {
    const close = this.#jsdomClose.get(dom.window) ?? (() => dom.window.close());
    close();
  }

  #replace(create: () => JSDOM): void {
    const prev = this.#dom;
    const detach = this.#install.detach;
    // The browsing context name stays across navigations of a page `window.open()` created.
    if (this.#openedByScript) this.#name = String(prev.window.name ?? '');
    try {
      this.#dom = create();
    } catch (e) {
      this.#win = prev.window as unknown as Win;
      throw e;
    }
    detach?.();
    this.#destroy(prev);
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
    if (!platform.apis.network.onLine && (u.protocol === 'http:' || u.protocol === 'https:')) {
      throw new Error(`net::ERR_INTERNET_DISCONNECTED at ${u.href} (network.shaping is offline)`);
    }
    const headers: Record<string, string> = {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': platform.acceptLanguage,
      ...privacyHeaders(platform),
    };
    if (platform.navigator.userAgent !== undefined) headers['User-Agent'] = platform.navigator.userAgent;
    if (options.referrer) headers.Referer = options.referrer;
    Object.assign(headers, this.#opts.clientHints?.headersFor(u.href) ?? {});
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      const cookie = await cookieJar.getCookieString(u.href);
      if (cookie) headers.Cookie = cookie;
    }
    const res = await fetch(u.href, { headers, redirect: 'follow' });
    // The bytes, not text: jsdom decodes them with the HTML encoding sniffing algorithm (BOM, the Content-Type
    // charset, the <meta> prescan, then windows-1252), as browsers do.
    const body = new Uint8Array(await res.arrayBuffer());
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
    const win = this.#win as unknown as { eval(src: string): unknown; JSON: JSON };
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
    this.#destroy(this.#dom);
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
  init: PageInit = {},
): LitePage & {
  evaluateRaw(fn: string | ((arg: never) => unknown), arg?: unknown): unknown;
  readonly installResult: InstallResult;
  readonly closedForScripts: boolean;
  setOpener(value: unknown, page: LitePage | null): void;
  scriptClose(): void;
  report(type: string, text: string): void;
} {
  return new Page(opts, html, url, init);
}
