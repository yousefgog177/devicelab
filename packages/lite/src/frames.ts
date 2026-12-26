/**
 * Frame windows: jsdom creates a new window for every `<iframe>` and `<frame>` (on insertion and on each `src`
 * change) through its own `createWindow`, without the `beforeParse` hook lite uses for top-level documents. This
 * module wraps jsdom's frame loading so that each frame window is handed to the host of its parent window as soon as
 * jsdom has created it: before its document is parsed and before any of its scripts (including `javascript:` URLs)
 * run. The host installs the profile on it (page.ts) and registers itself for the frame's own frames.
 *
 * Built on jsdom 31 internals (jsdom-internals.ts): `HTMLFrameElement-impl.js` calls `createWindow` and
 * `destroyWindow` through the `browser/Window.js` module object, so replacing them there reaches every frame window
 * and no top-level one (jsdom's `JSDOM` constructor keeps its own reference). The tests cover same-origin,
 * cross-origin, nested and `src`-changed frames.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { type Impl, jsdomInternals } from './jsdom-internals.js';

const require = createRequire(import.meta.url);

type Win = Window & typeof globalThis;

/** What a frame host learns about a new frame window. */
export interface FrameInit {
  /** The frame document's URL (`about:blank` until jsdom loads `src`; the parent's URL for `javascript:`). */
  url: string;
  /** The `<iframe>`/`<frame>` element (in the parent's realm). */
  element: Element;
}

/** Installs a frame window; returns what to run when jsdom destroys it. */
export type FrameHost = (child: Win, init: FrameInit) => (() => void) | undefined;

interface WindowModule {
  createWindow(options: { settings: { virtualConsole?: { emit(type: string, e: unknown): void } } }): Win;
}

const hosts = new WeakMap<object, FrameHost>();
/** Parent windows of the frame loads in progress (jsdom loads frames synchronously, possibly nested). */
const loading: { parent: object; element: Impl }[] = [];
let state: { active: boolean } | undefined;

function destroySymbol(win: object): symbol | undefined {
  return Object.getOwnPropertySymbols(win).find((s) => s.description === 'destroy window');
}

function setup(): { active: boolean } {
  if (state) return state;
  state = { active: false };
  let js: ReturnType<typeof jsdomInternals>;
  let windowModule: WindowModule;
  let frameProto: Record<string, unknown>;
  try {
    js = jsdomInternals();
    windowModule = require(path.join(js.root, 'lib', 'jsdom', 'browser', 'Window.js')) as WindowModule;
    frameProto = (
      require(path.join(js.root, 'lib', 'jsdom', 'living', 'nodes', 'HTMLFrameElement-impl.js')) as {
        implementation: { prototype: Record<string, unknown> };
      }
    ).implementation.prototype;
  } catch {
    return state;
  }
  const steps = ['_htmlElementPostConnectionSteps', '_htmlElementAttributeChangeSteps'] as const;
  if (typeof windowModule.createWindow !== 'function' || steps.some((s) => typeof frameProto[s] !== 'function')) {
    return state;
  }
  for (const name of steps) {
    const original = frameProto[name] as (this: Impl, ...args: unknown[]) => unknown;
    frameProto[name] = function (this: Impl, ...args: unknown[]) {
      loading.push({ parent: this._ownerDocument?._defaultView, element: this });
      try {
        return original.apply(this, args);
      } finally {
        loading.pop();
      }
    };
  }
  const createWindow = windowModule.createWindow;
  windowModule.createWindow = (options) => {
    const win = createWindow(options);
    const current = loading[loading.length - 1];
    const host = current?.parent ? hosts.get(current.parent) : undefined;
    if (!current || !host) return win;
    try {
      const url = (win as unknown as { _document: { URL: string } })._document.URL;
      const element = js.utils.wrapperForImpl(current.element) as Element;
      const onDestroy = host(win, { url, element });
      const sym = destroySymbol(win);
      if (onDestroy && sym) {
        const w = win as unknown as Record<symbol, () => void>;
        const destroy = w[sym] as () => void;
        w[sym] = () => {
          try {
            onDestroy();
          } finally {
            destroy();
          }
        };
      }
    } catch (e) {
      options.settings.virtualConsole?.emit('jsdomError', e);
    }
    return win;
  };
  state.active = true;
  return state;
}

/** Makes `host` install every frame window `win` creates (its own frames register their hosts the same way). */
export function setFrameHost(win: object, host: FrameHost): boolean {
  if (!setup().active) return false;
  hosts.set(win, host);
  return true;
}

/** Whether frame windows can be installed (the jsdom hooks are in place). */
export function framesHookActive(): boolean {
  return setup().active;
}
