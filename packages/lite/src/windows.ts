/**
 * `window.open()`, `window.opener` and script-closable windows for lite pages (jsdom has `open` as a "not implemented"
 * stub and no `opener`). The session opens each new window as a new lite page (session.ts, page.ts) with the profile
 * installed like any other.
 *
 * A lite page replaces its jsdom window on every navigation, so `open()` cannot return the jsdom window itself: it
 * returns a handle, a `Proxy` that forwards to the page's current window. The handle keeps its identity for the
 * life of the page (across navigations lite performs: the one `open()` starts, `page.goto()`), reports `closed`, and
 * has its own `close()` and `postMessage()` (with `origin` and `source` set, which jsdom's lacks). What it cannot do:
 * - be the page's own global: inside the opened page, `window`, `self` and `document.defaultView` are the jsdom
 *   window, so `handle === <the opened page's window>` is false and `e.source` comparisons across that line fail;
 * - follow navigations jsdom does not perform (`location.href = ...` in a top-level page: jsdom only does fragment
 *   navigations);
 * - clone messages: `postMessage` passes `data` as is (as jsdom's does), with no structured clone or transfer.
 * Constructors and interface objects read through the handle are the current window's; its lower-case methods are
 * bound to the current window, so `handle.getComputedStyle(...)` works.
 */
type Win = Window & typeof globalThis;

/** What the page whose window is installed does for `open()`, `opener` and `close()`. */
export interface WindowOps {
  /**
   * `window.open()`: `url` is resolved against the window's base URL (`''` when none was given), `target` is a
   * browsing context name or keyword (default `_blank`).
   */
  open(url: string, target: string, features: OpenFeatures): unknown;
  /** The window's `opener` (null when none). */
  opener(): unknown;
  /** `window.close()` for this window (absent: jsdom's). */
  close?(): void;
  /** `window.closed` (absent: not defined; jsdom has none). */
  closed?(): boolean;
}

export interface OpenFeatures {
  noopener: boolean;
  noreferrer: boolean;
  /** Every tokenized feature (lower-case names and values), as the HTML spec splits the string. */
  tokens: Record<string, string>;
}

export interface WindowOpsResult {
  open: boolean;
  opener: boolean;
  close: boolean;
  closed: boolean;
}

const isSeparator = (c: string) => c === '=' || c === ',' || /\s/.test(c);

/** HTML "tokenize the features argument", then the `noopener` and `noreferrer` boolean features. */
export function parseOpenFeatures(features: string): OpenFeatures {
  const tokens: Record<string, string> = {};
  let i = 0;
  const n = features.length;
  while (i < n) {
    let name = '';
    let value = '';
    while (i < n && isSeparator(features[i] as string)) i++;
    while (i < n && !isSeparator(features[i] as string)) name += features[i++];
    name = name.toLowerCase();
    while (i < n && features[i] !== '=') {
      const c = features[i] as string;
      if (c === ',' || !/\s/.test(c)) break;
      i++;
    }
    if (i < n && isSeparator(features[i] as string)) {
      while (i < n && (features[i] === '=' || /\s/.test(features[i] as string))) i++;
      while (i < n && !isSeparator(features[i] as string)) value += features[i++];
      value = value.toLowerCase();
    }
    if (name !== '') tokens[name] = value;
  }
  const bool = (name: string): boolean => {
    if (!Object.hasOwn(tokens, name)) return false;
    const v = tokens[name] as string;
    if (v === '' || v === 'yes' || v === 'true') return true;
    const parsed = Number.parseInt(v, 10);
    return !Number.isNaN(parsed) && parsed !== 0;
  };
  const noreferrer = bool('noreferrer');
  return { noopener: noreferrer || bool('noopener'), noreferrer, tokens };
}

/** Installs `open`, `opener` and `close` on a window, for the features the browser version has. */
export function installWindowOps(win: Win, ops: WindowOps, has: (id: string) => boolean): WindowOpsResult {
  const out: WindowOpsResult = { open: false, opener: false, close: false, closed: false };
  if (has('api.Window.open')) {
    const open = function open(...args: unknown[]) {
      const [url, target, features] = args;
      const raw = url === undefined ? '' : String(url);
      let href = '';
      if (raw !== '') {
        try {
          href = new URL(raw, win.document.baseURI).href;
        } catch {
          throw new win.DOMException(
            `Failed to execute 'open' on 'Window': Unable to open a window with invalid URL '${raw}'.`,
            'SyntaxError',
          );
        }
      }
      const name = target === undefined ? '' : String(target);
      return ops.open(
        href,
        name === '' ? '_blank' : name,
        parseOpenFeatures(features === undefined ? '' : String(features)),
      );
    };
    Object.defineProperty(open, 'length', { value: 0 });
    Object.defineProperty(win, 'open', { value: open, writable: true, enumerable: true, configurable: true });
    out.open = true;
  }
  if (has('api.Window.opener')) {
    Object.defineProperty(win, 'opener', {
      get: () => ops.opener(),
      // [Replaceable]: assigning replaces the property (`opener = null` disowns the opener for this document).
      set(v: unknown) {
        Object.defineProperty(win, 'opener', { value: v, writable: true, enumerable: true, configurable: true });
      },
      enumerable: true,
      configurable: true,
    });
    out.opener = true;
  }
  if (ops.close && has('api.Window.close')) {
    const doClose = ops.close;
    const close = function close() {
      doClose();
    };
    Object.defineProperty(win, 'close', { value: close, writable: true, enumerable: true, configurable: true });
    out.close = true;
  }
  if (ops.closed && has('api.Window.closed')) {
    const isClosed = ops.closed;
    Object.defineProperty(win, 'closed', { get: () => isClosed(), enumerable: true, configurable: true });
    out.closed = true;
  }
  return out;
}

/** The browsing context a handle stands for. */
export interface HandleTarget {
  /** Its current window; null once it is closed. */
  current(): Win | null;
  closed(): boolean;
  /** `handle.close()`. */
  close(): void;
}

/** The holder of a handle: who `postMessage()` through the handle comes from. */
export interface HandleHolder {
  /** The holder's current window (for `event.origin`). */
  window(): Win | null;
  /** The holder as the target sees it (`event.source`): the target's handle for it, or its window. */
  asSeenByTarget(): unknown;
}

const SELF_KEYS = new Set<PropertyKey>(['window', 'self', 'frames', 'globalThis']);

const originOf = (w: Win | null): string => {
  try {
    return w ? w.location.origin : 'null';
  } catch {
    return 'null';
  }
};

/** A WindowProxy-like handle for a lite page: forwards to the page's current window (see the module comment). */
export function createWindowHandle(target: HandleTarget, holder: HandleHolder): object {
  const bound = new WeakMap<object, unknown>();
  const close = function close() {
    target.close();
  };
  const postMessage = function postMessage(...args: unknown[]) {
    const from = holder.window();
    const TypeErr = from?.TypeError ?? TypeError;
    if (args.length === 0) {
      throw new TypeErr("Failed to execute 'postMessage' on 'Window': 1 argument required, but only 0 present.");
    }
    const [message, second] = args;
    let targetOrigin: string;
    if (args.length === 1 || (typeof second === 'object' && second !== null)) {
      const o = (second ?? {}) as { targetOrigin?: unknown };
      targetOrigin = o.targetOrigin === undefined ? '/' : String(o.targetOrigin);
    } else targetOrigin = String(second);
    const to = target.current();
    const senderOrigin = originOf(from);
    if (targetOrigin === '/') targetOrigin = senderOrigin;
    else if (targetOrigin !== '*') {
      try {
        targetOrigin = new URL(targetOrigin).origin;
      } catch {
        const DOMExc = from?.DOMException ?? DOMException;
        throw new DOMExc(
          `Failed to execute 'postMessage' on 'Window': Invalid target origin '${targetOrigin}' in a call to 'postMessage'.`,
          'SyntaxError',
        );
      }
    }
    if (!to || target.closed()) return;
    if (targetOrigin !== '*' && targetOrigin !== originOf(to)) return;
    const source = holder.asSeenByTarget();
    // A task on the target (Node's timer, not the session clock: messages are not timers).
    setTimeout(() => {
      if (target.current() !== to || target.closed()) return;
      const event = new to.MessageEvent('message', {
        data: message,
        origin: senderOrigin,
        source: (source ?? null) as MessageEventSource | null,
      });
      to.dispatchEvent(event);
    }, 0);
  };
  let handle: object;
  const special = (key: PropertyKey): { value: unknown } | undefined => {
    if (key === 'closed') return { value: target.closed() };
    if (key === 'close') return { value: close };
    if (key === 'postMessage') return { value: postMessage };
    if (SELF_KEYS.has(key)) return { value: handle };
    return undefined;
  };
  handle = new Proxy(Object.create(null) as object, {
    get(_t, key) {
      const s = special(key);
      if (s) return s.value;
      const w = target.current();
      if (!w) return undefined;
      const v = Reflect.get(w, key, w);
      // A top-level page is its own `top` and `parent`.
      if ((key === 'top' || key === 'parent') && v === w) return handle;
      if (typeof v === 'function' && typeof key === 'string' && /^[a-z]/.test(key)) {
        let b = bound.get(v);
        if (!b) {
          b = (v as (...a: unknown[]) => unknown).bind(w);
          bound.set(v, b);
        }
        return b;
      }
      return v;
    },
    set(_t, key, value) {
      const w = target.current();
      if (w) Reflect.set(w, key, value, w);
      return true;
    },
    has(_t, key) {
      if (special(key)) return true;
      const w = target.current();
      return !!w && key in w;
    },
    deleteProperty(_t, key) {
      const w = target.current();
      return w ? Reflect.deleteProperty(w, key) : true;
    },
    getOwnPropertyDescriptor(_t, key) {
      const w = target.current();
      const d = w ? Reflect.getOwnPropertyDescriptor(w, key) : undefined;
      if (!d) {
        const s = special(key);
        return s ? { value: s.value, writable: false, enumerable: false, configurable: true } : undefined;
      }
      // The proxy target has no own properties: every property must be reported configurable.
      return { ...d, configurable: true };
    },
    defineProperty(_t, key, desc) {
      const w = target.current();
      return w ? Reflect.defineProperty(w, key, { ...desc, configurable: true }) : false;
    },
    ownKeys() {
      const w = target.current();
      return w ? Reflect.ownKeys(w) : [];
    },
    getPrototypeOf() {
      const w = target.current();
      return w ? Object.getPrototypeOf(w) : null;
    },
    setPrototypeOf() {
      return false;
    },
  });
  return handle;
}
