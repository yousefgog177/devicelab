/**
 * Installs a {@link LitePlatform} on a jsdom window before any page script runs (jsdom's `beforeParse` hook).
 *
 * Values are placed where browsers define them: accessors on `Navigator.prototype` and `Screen.prototype`, replaceable
 * accessors on the window for its metrics, `matchMedia` and `MediaQueryList`, `ScreenOrientation`, `NavigatorUAData`,
 * the WebGL interfaces, and the realm's Intl defaults. Secure-context-only members (`navigator.deviceMemory`,
 * `navigator.userAgentData`) are defined only in secure contexts, as in Chromium.
 *
 * Then the realm's `Date` follows the profile time zone (time.ts) and the session clock (clock.ts), stylesheet media
 * queries use the profile's media environment (media-hook.ts), and the surface is gated for the browser version from
 * compatibility data (surface.ts): built-ins and interfaces the version lacks are removed, secure-context-only features
 * are removed from insecure windows, and `CSS.supports()` answers for the version.
 *
 * Lite's device, permission, network and privacy APIs (devices.ts: permissions, geolocation, sensors, battery,
 * gamepads, media devices, the keyboard layout map, `onLine` and `navigator.connection`, Do Not Track and Global
 * Privacy Control) go in for the versions that have them, before gating.
 *
 * With a frame host (frames.ts) the window's iframe and frame windows get an install too, and with window ops
 * (windows.ts) `window.open`, `opener`, `close` and `closed` are lite's, for versions that have them.
 *
 * This is parity for testing. It does not try to hide that the page runs in lite mode (jsdom, Node.js).
 */
import type { VirtualClock } from './clock.js';
import { available, compatTable } from './compat.js';
import { type DeviceLive, type DeviceSnapshot, installDeviceApis } from './devices.js';
import { type DomFixes, installDomFixes } from './dom.js';
import { type EncodingFixes, installEncoding } from './encoding.js';
import { type FetchContext, installFetch } from './fetch.js';
import { type FrameHost, setFrameHost } from './frames.js';
import { type HtmlParsingFixes, installHtmlParsing } from './html-parsing.js';
import { enableHtmlProcessingInstructions } from './html-pi.js';

import { installIntlData, installIntlDefaults } from './intl.js';
import { evaluateMediaQuery, normalizeMediaQuery } from './media.js';
import { registerMediaEnvironment } from './media-hook.js';
import type { LitePlatform, UserAgentDataValues } from './platform.js';
import { isPotentiallyTrustworthy } from './secure-context.js';
import { type GateResult, gateSurface, installCssSupports } from './surface.js';
import { installZonedDate } from './time.js';
import { installWebGL } from './webgl.js';
import { installWindowOps, type WindowOps, type WindowOpsResult } from './windows.js';

type Win = Window & typeof globalThis;

const ILLEGAL = 'Illegal constructor';

function defineGetter(target: object, name: string, get: () => unknown): void {
  Object.defineProperty(target, name, { get, enumerable: true, configurable: true });
}

/** A replaceable window attribute (`innerWidth`): reads the value; assigning replaces the property, as in browsers. */
function defineReplaceable(win: Win, name: string, value: unknown): void {
  Object.defineProperty(win, name, {
    get: () => value,
    set(v: unknown) {
      Object.defineProperty(win, name, { value: v, writable: true, enumerable: true, configurable: true });
    },
    enumerable: true,
    configurable: true,
  });
}

/** Deep-freezes plain data into the window realm (arrays and objects of the page's own realm). */
function toRealm(win: Win, value: unknown, freeze = false): unknown {
  if (Array.isArray(value)) {
    const arr = win.Array.from(value, (x) => toRealm(win, x, freeze));
    return freeze ? win.Object.freeze(arr) : arr;
  }
  if (value && typeof value === 'object') {
    const o: Record<string, unknown> = new win.Object() as Record<string, unknown>;
    for (const [k, v] of Object.entries(value)) o[k] = toRealm(win, v, freeze);
    return freeze ? win.Object.freeze(o) : o;
  }
  return value;
}

function installNavigator(win: Win, p: LitePlatform, secure: boolean): void {
  const proto = win.Navigator.prototype;
  const n = p.navigator;
  if (n.userAgent !== undefined) defineGetter(proto, 'userAgent', () => n.userAgent);
  if (n.appVersion !== undefined) defineGetter(proto, 'appVersion', () => n.appVersion);
  defineGetter(proto, 'platform', () => n.platform);
  defineGetter(proto, 'vendor', () => n.vendor);
  defineGetter(proto, 'language', () => n.language);
  const languages = toRealm(win, n.languages, true);
  defineGetter(proto, 'languages', () => languages);
  if (n.hardwareConcurrency !== undefined) defineGetter(proto, 'hardwareConcurrency', () => n.hardwareConcurrency);
  defineGetter(proto, 'maxTouchPoints', () => n.maxTouchPoints);
  if (secure && n.deviceMemory !== undefined) defineGetter(proto, 'deviceMemory', () => n.deviceMemory);
  if (secure && n.userAgentData) {
    const data = createUserAgentData(win, n.userAgentData);
    defineGetter(proto, 'userAgentData', () => data);
  }
}

const HIGH_ENTROPY_HINTS = [
  'architecture',
  'bitness',
  'formFactors',
  'fullVersionList',
  'model',
  'platformVersion',
  'uaFullVersion',
  'wow64',
] as const;

function createUserAgentData(win: Win, d: UserAgentDataValues): object {
  let constructing = false;
  const NavigatorUAData = function NavigatorUAData() {
    if (!constructing) throw new win.TypeError(ILLEGAL);
  } as unknown as { new (): object; prototype: object };
  const proto = Object.create(win.Object.prototype) as Record<string, unknown>;
  NavigatorUAData.prototype = proto;
  Object.defineProperty(proto, 'constructor', { value: NavigatorUAData, writable: true, configurable: true });
  Object.defineProperty(proto, Symbol.toStringTag, { value: 'NavigatorUAData', configurable: true });
  const brands = toRealm(win, d.brands, true);
  defineGetter(proto, 'brands', () => brands);
  defineGetter(proto, 'mobile', () => d.mobile);
  defineGetter(proto, 'platform', () => d.platform);
  const lowEntropy = () => ({ brands: toRealm(win, d.brands), mobile: d.mobile, platform: d.platform });
  Object.defineProperty(proto, 'getHighEntropyValues', {
    value: function getHighEntropyValues(hints: unknown) {
      if (hints === undefined) {
        return win.Promise.reject(new win.TypeError("Failed to execute 'getHighEntropyValues': 1 argument required."));
      }
      const asked = new Set(Array.from(hints as Iterable<unknown>, String));
      const out: Record<string, unknown> = lowEntropy();
      for (const h of HIGH_ENTROPY_HINTS) {
        const v = d.highEntropy[h];
        if (asked.has(h) && v !== undefined) out[h] = v;
      }
      return win.Promise.resolve(toRealm(win, out));
    },
    writable: true,
    enumerable: true,
    configurable: true,
  });
  Object.defineProperty(proto, 'toJSON', {
    value: function toJSON() {
      return toRealm(win, lowEntropy());
    },
    writable: true,
    enumerable: true,
    configurable: true,
  });
  Object.defineProperty(win, 'NavigatorUAData', { value: NavigatorUAData, writable: true, configurable: true });
  constructing = true;
  try {
    return new NavigatorUAData();
  } finally {
    constructing = false;
  }
}

function installScreen(win: Win, p: LitePlatform): void {
  const s = p.screen;
  const proto = win.Screen.prototype;
  for (const k of [
    'width',
    'height',
    'availWidth',
    'availHeight',
    'availLeft',
    'availTop',
    'colorDepth',
    'pixelDepth',
  ] as const) {
    defineGetter(proto, k, () => s[k]);
  }
  // ScreenOrientation (an EventTarget; lock() is not available on desktop browsers or in lite).
  let constructing = false;
  class ScreenOrientation extends win.EventTarget {
    #onchange: unknown = null;
    constructor() {
      if (!constructing) throw new win.TypeError(ILLEGAL);
      super();
    }
    get type() {
      return s.orientation.type;
    }
    get angle() {
      return s.orientation.angle;
    }
    get onchange() {
      return this.#onchange;
    }
    set onchange(v: unknown) {
      this.#onchange = typeof v === 'function' ? v : null;
    }
    lock(_orientation?: string) {
      return win.Promise.reject(
        new win.DOMException('screen.orientation.lock() is not available on this device.', 'NotSupportedError'),
      );
    }
    unlock() {}
  }
  Object.defineProperty(win, 'ScreenOrientation', { value: ScreenOrientation, writable: true, configurable: true });
  constructing = true;
  const orientation = new ScreenOrientation();
  constructing = false;
  defineGetter(proto, 'orientation', () => orientation);
}

function installWindowMetrics(win: Win, p: LitePlatform): void {
  const w = p.window;
  defineReplaceable(win, 'innerWidth', w.innerWidth);
  defineReplaceable(win, 'innerHeight', w.innerHeight);
  defineReplaceable(win, 'outerWidth', w.outerWidth);
  defineReplaceable(win, 'outerHeight', w.outerHeight);
  defineReplaceable(win, 'screenX', w.screenX);
  defineReplaceable(win, 'screenLeft', w.screenX);
  defineReplaceable(win, 'screenY', w.screenY);
  defineReplaceable(win, 'screenTop', w.screenY);
  defineReplaceable(win, 'devicePixelRatio', w.devicePixelRatio);
}

/** The window's `MediaQueryList` objects, so a runtime update can fire `change` on those whose result changed. */
interface MediaLists {
  /** Each live list and whether it matches now. */
  snapshot(): Map<object, boolean>;
  /** Fires `change` (a `MediaQueryListEvent`) on every list whose result differs from `before`; returns how many. */
  fireChanges(before: Map<object, boolean>): number;
}

function installMatchMedia(win: Win, p: LitePlatform): MediaLists {
  let constructing = false;
  // Lists stay collectable: a page that dropped its list cannot observe a change event.
  const lists = new Set<WeakRef<object>>();
  const fire = new WeakMap<object, () => void>();
  class MediaQueryList extends win.EventTarget {
    readonly #media: string;
    #onchange: unknown = null;
    #listeners = new Map<unknown, EventListener>();
    constructor(media: string) {
      if (!constructing) throw new win.TypeError(ILLEGAL);
      super();
      this.#media = media;
      lists.add(new WeakRef(this));
      fire.set(this, () => {
        const event = new win.Event('change');
        Object.defineProperty(event, 'media', { value: this.media, enumerable: true });
        Object.defineProperty(event, 'matches', { value: this.matches, enumerable: true });
        this.dispatchEvent(event);
        if (typeof this.#onchange === 'function') (this.#onchange as (e: Event) => void).call(this, event);
      });
    }
    get media() {
      return normalizeMediaQuery(this.#media);
    }
    get matches() {
      return evaluateMediaQuery(this.#media, p.media);
    }
    get onchange() {
      return this.#onchange;
    }
    set onchange(v: unknown) {
      this.#onchange = typeof v === 'function' ? v : null;
    }
    /** Deprecated alias of addEventListener('change'). */
    addListener(cb: unknown) {
      if (typeof cb !== 'function' || this.#listeners.has(cb)) return;
      const l = cb as EventListener;
      this.#listeners.set(cb, l);
      this.addEventListener('change', l);
    }
    removeListener(cb: unknown) {
      const l = this.#listeners.get(cb);
      if (!l) return;
      this.#listeners.delete(cb);
      this.removeEventListener('change', l);
    }
  }
  Object.defineProperty(win, 'MediaQueryList', { value: MediaQueryList, writable: true, configurable: true });
  const matchMedia = function matchMedia(...args: unknown[]) {
    const [query] = args;
    if (args.length === 0) {
      throw new win.TypeError("Failed to execute 'matchMedia' on 'Window': 1 argument required, but only 0 present.");
    }
    constructing = true;
    try {
      return new MediaQueryList(String(query));
    } finally {
      constructing = false;
    }
  };
  Object.defineProperty(matchMedia, 'length', { value: 1 });
  Object.defineProperty(win, 'matchMedia', { value: matchMedia, writable: true, enumerable: true, configurable: true });
  const live = () => {
    const out: MediaQueryList[] = [];
    for (const ref of lists) {
      const list = ref.deref() as MediaQueryList | undefined;
      if (list) out.push(list);
      else lists.delete(ref);
    }
    return out;
  };
  return {
    snapshot: () => new Map(live().map((list) => [list, list.matches])),
    fireChanges(before) {
      let n = 0;
      for (const [list, matched] of before) {
        if ((list as MediaQueryList).matches === matched) continue;
        fire.get(list)?.();
        n += 1;
      }
      return n;
    },
  };
}

/** What a page could observe before a runtime update (`LiveWindow.before`). */
export interface WindowState {
  languages: string;
  metrics: string;
  orientation: string;
  media: Map<object, boolean>;
  devices: DeviceSnapshot;
}

/**
 * A window lite installed, for runtime updates (session.update): `before()` captures what the page observes, the
 * session then changes the platform values in place, and `after()` refreshes the window's own copies and fires the
 * events a browser fires for each change. Values read through getters (navigator, screen, Intl, Date, matchMedia)
 * follow the shared platform objects without a refresh.
 */
export interface LiveWindow {
  readonly window: Win;
  /** True once the window's document is gone (navigated away, closed). */
  closed(): boolean;
  before(): WindowState;
  /** `root` is the session's platform after the update; returns the events fired (`resize`, `change`, ...). */
  after(state: WindowState, root: LitePlatform): string[];
}

const WINDOW_METRICS = ['innerWidth', 'innerHeight', 'outerWidth', 'outerHeight', 'screenX', 'screenY'] as const;

function liveWindow(win: Win, p: LitePlatform, media: MediaLists, devices: DeviceLive): LiveWindow {
  const metricsOf = () => JSON.stringify(p.window);
  return {
    window: win,
    closed: () => {
      const doc = (win as unknown as { _document?: { _isDestroyed?: boolean } })._document;
      return !doc || doc._isDestroyed === true;
    },
    before: () => ({
      languages: JSON.stringify(p.navigator.languages),
      metrics: metricsOf(),
      orientation: p.screen.orientation.type,
      media: media.snapshot(),
      devices: devices.snapshot(),
    }),
    after(state, root) {
      const fired: string[] = [];
      // A frame presents the page's values with its own viewport: its copies keep that viewport.
      if (p !== root) {
        if (p.window !== root.window) {
          const { innerWidth, innerHeight } = p.window;
          Object.assign(p.window, root.window, { innerWidth, innerHeight });
        }
        if (p.media !== root.media) Object.assign(p.media, root.media, { viewport: p.media.viewport });
      }
      if (metricsOf() !== state.metrics) {
        const w = p.window;
        for (const k of WINDOW_METRICS) defineReplaceable(win, k, w[k]);
        defineReplaceable(win, 'screenLeft', w.screenX);
        defineReplaceable(win, 'screenTop', w.screenY);
        defineReplaceable(win, 'devicePixelRatio', w.devicePixelRatio);
        win.dispatchEvent(new win.Event('resize'));
        fired.push('resize');
      }
      const changed = media.fireChanges(state.media);
      for (let i = 0; i < changed; i++) fired.push('MediaQueryList change');
      if (p.screen.orientation.type !== state.orientation) {
        win.screen.orientation.dispatchEvent(new win.Event('change'));
        fired.push('screen.orientation change');
      }
      if (JSON.stringify(p.navigator.languages) !== state.languages) {
        const languages = toRealm(win, p.navigator.languages, true);
        defineGetter(win.Navigator.prototype, 'languages', () => languages);
        win.dispatchEvent(new win.Event('languagechange'));
        fired.push('languagechange');
      }
      fired.push(...devices.fire(state.devices));
      return fired;
    },
  };
}

const TOUCH_HANDLERS = ['ontouchstart', 'ontouchend', 'ontouchmove', 'ontouchcancel'];

/** Without a touch screen, desktop browsers do not expose the ontouch* handlers (feature detection relies on it). */
function removeTouchHandlers(win: Win): void {
  const targets: object[] = [win, win.Document.prototype, win.HTMLElement.prototype, win.SVGElement.prototype];
  const winProto = Object.getPrototypeOf(win) as object | null;
  if (winProto) targets.push(winProto);
  for (const t of targets) {
    for (const h of TOUCH_HANDLERS) {
      if (Object.getOwnPropertyDescriptor(t, h)?.configurable) delete (t as Record<string, unknown>)[h];
    }
  }
}

export interface InstallResult {
  secureContext: boolean;
  /** What feature gating removed (absent without compatibility data for the browser). */
  gate?: GateResult;
  /** Whether stylesheet media queries use the profile's media environment. */
  stylesheetMedia: boolean;
  /** Detaches the window from the session clock (call when the window closes). */
  detach?: () => void;
  /** DOM behaviour lite adds or corrects for the version (dom.ts). */
  dom?: DomFixes;
  /** Encoding Standard and Streams interfaces lite corrects or adds for the version (encoding.ts). */
  encoding?: EncodingFixes;
  /** HTML parsing and serialization methods lite adds or corrects for the version (html-parsing.ts). */
  htmlParsing?: HtmlParsingFixes;
  /** Whether the HTML parser makes processing instructions (html-pi.ts). */
  htmlProcessingInstructions?: boolean;
  /** Whether `fetch` was installed (fetch.ts). */
  fetch?: boolean;
  /** Whether the window's frame windows get the install too (frames.ts). */
  frames?: boolean;
  /** Which of `open`, `opener` and `close` lite installed (windows.ts). */
  windows?: WindowOpsResult;
  /** The device, permission, network and privacy APIs lite installed before gating (devices.ts). */
  devices?: string[];
  /** The window for runtime updates (session.update). */
  live?: LiveWindow;
}

export interface InstallOptions {
  /** The session clock (default: real time, no virtual clock). */
  clock?: VirtualClock;
  /** Install `fetch` (fetch.ts) with this session context, for versions that have it. */
  fetch?: FetchContext;
  /** Secure context, when the URL alone does not decide it (frames: their ancestors' too). Default: from the URL. */
  secureContext?: boolean;
  /** `window.open`, `opener` and `close` (windows.ts), for versions that have them. */
  windows?: WindowOps;
  /** Installs the window's frame windows (frames.ts). */
  frameHost?: FrameHost;
  /** Called with the installed window, so the session can update it at run time. */
  onLive?: (live: LiveWindow) => void;
}

/** Installs the platform on a window whose document has not been parsed yet. */
export function installPlatform(win: Win, p: LitePlatform, url: string, options: InstallOptions = {}): InstallResult {
  const secure = options.secureContext ?? isPotentiallyTrustworthy(url, p.treatAsSecure);
  Object.defineProperty(win, 'isSecureContext', { get: () => secure, enumerable: true, configurable: true });
  installNavigator(win, p, secure);
  installScreen(win, p);
  installWindowMetrics(win, p);
  const mediaLists = installMatchMedia(win, p);
  if (p.navigator.maxTouchPoints === 0) removeTouchHandlers(win);
  // Read at each call, so a runtime update applies from the next Intl object or Date method call on.
  installIntlDefaults(
    win,
    () => p.intl.locale,
    () => p.intl.timeZone,
  );
  if (p.intl.data) installIntlData(win, p.intl.data);
  const clock = options.clock;
  const detach = clock?.attach(win);
  installZonedDate(win, {
    timeZone: () => p.intl.timeZone,
    locale: () => p.intl.locale,
    now: clock ? () => clock.now() : () => Date.now(),
  });
  const stylesheetMedia = registerMediaEnvironment(win, p.media);
  if (p.webgl) {
    installWebGL(win, {
      identity: p.webgl.identity,
      ...(p.webgl.webgl1 ? { webgl1: p.webgl.webgl1 } : {}),
      ...(p.webgl.webgl2 ? { webgl2: p.webgl.webgl2 } : {}),
    });
  }
  // Lite's additions go in before gating, so the version's data also decides what of them stays.
  const table = p.compat ? compatTable(p.compat) : undefined;
  const has = (id: string) => !!table && available(table.support.get(id) ?? 'no');
  const dom = installDomFixes(win, table);
  const encoding = installEncoding(win, table);
  const htmlParsing = installHtmlParsing(win, table);
  const htmlProcessingInstructions = has('api.ProcessingInstruction.doc_html') && enableHtmlProcessingInstructions(win);
  const fetch = !!options.fetch && has('api.fetch');
  if (fetch && options.fetch) installFetch(win, options.fetch);
  const windows = options.windows && table ? installWindowOps(win, options.windows, has) : undefined;
  const devices = installDeviceApis(win, p, has, secure);
  const frames = options.frameHost ? setFrameHost(win, options.frameHost) : false;
  let gate: GateResult | undefined;
  if (table) {
    installCssSupports(win, table);
    gate = gateSurface(win, table, secure);
  }
  const live = liveWindow(win, p, mediaLists, devices);
  options.onLive?.(live);
  return {
    live,
    secureContext: secure,
    stylesheetMedia,
    dom,
    encoding,
    htmlParsing,
    htmlProcessingInstructions,
    fetch,
    frames,
    devices: devices.installed,
    ...(windows ? { windows } : {}),
    ...(gate ? { gate } : {}),
    ...(detach ? { detach } : {}),
  };
}
