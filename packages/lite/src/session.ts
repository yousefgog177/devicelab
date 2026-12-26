/**
 * `createLiteSession(resolved)`: a lite-mode session (plans/05 phase L1) for a resolved profile. It derives the
 * platform values once and opens pages whose jsdom windows present them.
 *
 * ```ts
 * const profile = await resolveProfile('example-win11-edge-rtx5070ti-1440p', { repository: 'profiles' });
 * await using session = await createLiteSession(profile);
 * session.window.navigator.hardwareConcurrency;        // 16
 * await session.page.goto('<script>document.title = String(devicePixelRatio)</script>');
 * session.report().entries['display.scaleFactor'];      // { status: 'reported', ... }
 * session.clock.install({ now: 0 });                    // virtual time for timers, Date, performance, rAF
 * ```
 */
// Must load before jsdom: stylesheet media queries are evaluated by lite (media-hook.ts).
import './media-hook.js';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { ResolvedProfile } from '@devicelab/schema';
import { CookieJar } from 'jsdom';
import { ClientHintStore } from './client-hints.js';
import { type LiteClock, VirtualClock } from './clock.js';
import { compatTable } from './compat.js';
import { framesHookActive } from './frames.js';
import type { LiveWindow } from './install.js';
import { mediaHookActive } from './media-hook.js';
import {
  createPage,
  frameViewport,
  type LitePage,
  type OpenRequest,
  type PageFactoryOptions,
  type PageInit,
} from './page.js';
import { derivePlatform, type LitePlatform } from './platform.js';
import { liteProbe, type ProbeSpec } from './probe.js';
import {
  buildReport,
  type FrameProbeObservation,
  type LiteAppliedReport,
  type LiteEngineInfo,
  type ProbeObservation,
} from './report.js';
import { auditSurface, type SurfaceReport } from './surface.js';
import { createWindowHandle } from './windows.js';

type Win = Window & typeof globalThis;

export interface LiteSessionOptions {
  /** HTML of the first page (default: an empty document). */
  html?: string;
  /** URL of the first page's document (default `about:blank`, a secure context). */
  url?: string;
  /** Load subresources (scripts, style sheets) of pages (default true). */
  subresources?: boolean;
  /** Forward page console output to the Node.js console (default false; see `page.console`). */
  forwardConsole?: boolean;
  /** Host time zone the report compares the profile's with (default: this process's). */
  hostTimeZone?: string;
}

export interface LiteSession extends AsyncDisposable {
  readonly id: string;
  readonly engine: 'lite';
  readonly profile: ResolvedProfile;
  /** The values every page of the session presents, and the per-field plan. */
  readonly platform: LitePlatform;
  /** The first page. */
  readonly page: LitePage;
  /** The first page's current window. */
  readonly window: Win;
  /** Milliseconds from the call to the first page being ready. */
  readonly startMs: number;
  /** The session clock: real time by default; `clock.install()` makes time virtual for every page. */
  readonly clock: LiteClock;
  /**
   * Feature gating of a page's current window (default: the first page): what was removed for the browser version
   * and which supported members the realm lacks. Undefined without compatibility data for the browser.
   */
  surface(page?: LitePage): SurfaceReport | undefined;
  newPage(): Promise<LitePage>;
  /** The open pages, including those `window.open()` created (see `page.opener()`). */
  pages(): LitePage[];
  /**
   * Runtime update (plans/03 section 3 "Runtime overrides"): derives the platform values of `profile` (the session's
   * profile with a runtime layer, @devicelab/profiles `applyRuntimeUpdate`) and changes them in place in every open
   * page and frame window, firing what a browser fires: `resize` for window metrics, `change` on each
   * `MediaQueryList` whose result changed, `change` on `screen.orientation`, `languagechange`. The time zone and
   * locale apply to `Date` and `Intl` from the next call. Documents opened later get the new values. The next
   * `report()` reads them back.
   */
  update(profile: LiteProfileInput): LiteRuntimeUpdate;
  /**
   * The applied report. Runs the read-back probe in the first page (or `page`) now, so entries expected `exact` are
   * `exact` only when the page observes the profile value, and again in a same-origin iframe (of a scratch document
   * at the page's URL, so the page is not changed): a frame that reads another value makes the entry `approximate`.
   */
  report(page?: LitePage): LiteAppliedReport;
  close(): Promise<LiteAppliedReport>;
}

/** What `LiteSession.update` changed. */
export interface LiteRuntimeUpdate {
  /** Plan fields whose entry changed (requested or applied value, status, mechanism). */
  fields: string[];
  /** `lite:<surface>` of the changed entries. */
  mechanisms: string[];
  /** Open windows (pages and frames) updated. */
  windows: number;
  /** One item per event fired (`resize`, `MediaQueryList change`, `screen.orientation change`, `languagechange`). */
  events: string[];
}

/** Platform sections the windows' getters read through: changed in place so installed windows see the new values. */
const IN_PLACE = new Set(['navigator', 'screen', 'window', 'media', 'intl']);

function replaceContents(target: Record<string, unknown>, next: Record<string, unknown>): void {
  for (const k of Object.keys(target)) if (!(k in next)) delete target[k];
  Object.assign(target, next);
}

/** Changes `target` into `next` keeping the objects installed windows hold (`IN_PLACE`). */
function updatePlatformInPlace(target: LitePlatform, next: LitePlatform): void {
  const t = target as unknown as Record<string, unknown>;
  const n = next as unknown as Record<string, unknown>;
  for (const k of Object.keys(t)) if (!(k in n)) delete t[k];
  for (const [k, v] of Object.entries(n)) {
    const cur = t[k];
    if (IN_PLACE.has(k) && cur && typeof cur === 'object' && v && typeof v === 'object') {
      replaceContents(cur as Record<string, unknown>, v as Record<string, unknown>);
    } else t[k] = v;
  }
}

/** A `Resolution` from @devicelab/profiles (has `.resolved`) or the `ResolvedProfile` itself. */
export type LiteProfileInput = ResolvedProfile | { resolved: ResolvedProfile };

const require = createRequire(import.meta.url);
let jsdomVersion: string | undefined;
function jsdomVersionOf(): string {
  if (!jsdomVersion) {
    try {
      jsdomVersion = (require('jsdom/package.json') as { version: string }).version;
    } catch {
      jsdomVersion = 'unknown';
    }
  }
  return jsdomVersion;
}

function hostInfo(): { os: string; arch: string } {
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform;
  const arch = process.arch === 'ia32' ? 'x86' : process.arch;
  return { os, arch };
}

export function engineInfo(): LiteEngineInfo {
  return {
    kind: 'lite',
    phase: 'L1',
    realm: { id: 'node-v8', name: 'v8', version: process.versions.v8, node: process.version },
    dom: { name: 'jsdom', version: jsdomVersionOf() },
    gpu: { tier: 'values-only' },
    transport: 'node',
  };
}

function toResolved(input: LiteProfileInput): ResolvedProfile {
  return 'resolved' in input && input.resolved ? input.resolved : (input as ResolvedProfile);
}

type InternalPage = ReturnType<typeof createPage>;

export async function createLiteSession(
  input: LiteProfileInput,
  options: LiteSessionOptions = {},
): Promise<LiteSession> {
  const t0 = performance.now();
  let resolved = toResolved(input);
  const platform = derivePlatform(resolved, {
    ...(options.hostTimeZone !== undefined ? { hostTimeZone: options.hostTimeZone } : {}),
  });
  const id = `lite_${randomUUID()}`;
  const startedAt = new Date().toISOString();
  const cookieJar = new CookieJar();
  const clock = new VirtualClock();
  const uaData = platform.family === 'chromium' ? platform.navigator.userAgentData : undefined;
  const clientHints = uaData ? new ClientHintStore(uaData, platform.treatAsSecure) : undefined;
  const open: InternalPage[] = [];
  /** Every window installed (pages, their later documents, frames), for runtime updates. */
  const live = new Set<LiveWindow>();
  let closed = false;
  let finalReport: LiteAppliedReport | undefined;

  // window.open(): handles by (target page, holder). The holder is a page (its window, whatever document it shows)
  // or a frame window; `postMessage` through a handle comes from its holder.
  const allPages = new WeakSet<object>();
  const handles = new WeakMap<InternalPage, WeakMap<object, object>>();
  const handleFor = (target: InternalPage, holder: InternalPage | Win): object => {
    let byHolder = handles.get(target);
    if (!byHolder) {
      byHolder = new WeakMap();
      handles.set(target, byHolder);
    }
    let h = byHolder.get(holder);
    if (!h) {
      const holderPage = allPages.has(holder) ? (holder as InternalPage) : null;
      h = createWindowHandle(
        {
          current: () => (target.closed ? null : target.window),
          closed: () => target.closedForScripts,
          close: () => target.scriptClose(),
        },
        holderPage
          ? {
              window: () => (holderPage.closed ? null : holderPage.window),
              asSeenByTarget: () => handleFor(holderPage, target),
            }
          : {
              window: () => holder as Win,
              asSeenByTarget: () => holder,
            },
      );
      byHolder.set(holder, h);
    }
    return h;
  };
  const navigate = (page: InternalPage, url: string, referrer?: string) => {
    if (url.startsWith('javascript:')) {
      page.report('jsdomError', 'Not implemented: window.open() with a javascript: URL');
      return;
    }
    // In a task: the opener's script finishes first, as with a browser's navigation.
    setTimeout(() => {
      if (page.closed) return;
      page.goto(url, referrer ? { referrer } : {}).catch((e: unknown) => {
        page.report('jsdomError', `window.open() navigation to ${url} failed: ${(e as Error).message}`);
      });
    }, 0);
  };
  const openWindow = (req: OpenRequest): unknown => {
    const openerPage = req.page as InternalPage;
    const holder: InternalPage | Win = req.openerWindow === openerPage.window ? openerPage : req.openerWindow;
    const { noopener, noreferrer } = req.features;
    let referrer: string | undefined;
    if (!noreferrer) {
      const href = req.openerWindow.location.href;
      if (/^https?:/.test(href)) referrer = href;
    }
    const keyword = req.target.toLowerCase();
    if (keyword === '_self' || keyword === '_parent' || keyword === '_top') {
      if (holder !== openerPage && keyword !== '_top') {
        openerPage.report('jsdomError', `Not implemented: window.open() with target ${keyword} in a frame`);
        return null;
      }
      if (req.url) navigate(openerPage, req.url, referrer);
      return noopener ? null : handleFor(openerPage, holder);
    }
    if (keyword !== '_blank') {
      const named = open.find((p) => !p.closedForScripts && p.window.name === req.target);
      if (named) {
        if (req.url) navigate(named, req.url, referrer);
        return noopener ? null : handleFor(named, holder);
      }
    }
    const child = newPage('', 'about:blank', { name: keyword === '_blank' ? '' : req.target, openedByScript: true });
    if (!noopener) {
      child.setOpener(holder === openerPage ? handleFor(openerPage, child) : req.openerWindow, openerPage);
    }
    if (req.url && req.url !== 'about:blank') navigate(child, req.url, referrer);
    return noopener ? null : handleFor(child, holder);
  };

  const pageOptions = (subresources: boolean): PageFactoryOptions => ({
    platform,
    cookieJar,
    subresources,
    forwardConsole: options.forwardConsole ?? false,
    clock,
    ...(clientHints ? { clientHints } : {}),
    open: openWindow,
    onClose: (p) => {
      const i = open.indexOf(p as InternalPage);
      if (i >= 0) open.splice(i, 1);
    },
    onLive: (w) => live.add(w),
  });

  const newPage = (html = '', url = 'about:blank', init: PageInit = {}): InternalPage => {
    if (closed) throw new Error('the session is closed');
    const page = createPage(pageOptions(options.subresources ?? true), html, url, init);
    open.push(page);
    allPages.add(page);
    return page;
  };

  const first = newPage(options.html ?? '', options.url ?? 'about:blank');
  const spec: ProbeSpec = {
    webgl1Params: Object.keys(platform.webgl?.webgl1?.params ?? {}),
    webgl2Params: Object.keys(platform.webgl?.webgl2?.params ?? {}),
    renderbufferFormats: Object.keys(platform.webgl?.webgl2?.renderbufferSampleCounts ?? {}),
  };

  const probeIn = (page: InternalPage): ProbeObservation => {
    if (page.closed) return { error: 'the page is closed' };
    try {
      const values = page.evaluateRaw(liteProbe as (arg: never) => unknown, spec) as Record<string, unknown>;
      return { values: structuredClone(values), url: page.url() };
    } catch (e) {
      return { error: (e as Error).message };
    }
  };

  /**
   * The read-back probe in a same-origin iframe: a scratch document at the probed page's URL (built from HTML, so
   * nothing is fetched and no page script runs) with one `<iframe>`, so the probed page itself is not changed.
   */
  const frameProbeIn = (page: InternalPage): FrameProbeObservation | undefined => {
    if (page.closed || !framesHookActive()) return undefined;
    let scratch: InternalPage | undefined;
    try {
      const { onLive: _scratchWindowsAreNotUpdated, ...scratchOptions } = pageOptions(false);
      scratch = createPage(
        { ...scratchOptions, onClose: () => {} },
        '<!doctype html><html><body><iframe></iframe></body></html>',
        page.url(),
      );
      const element = scratch.document.querySelector('iframe');
      const fw = element?.contentWindow as (Win & { eval(src: string): unknown }) | null | undefined;
      if (!fw) return { error: 'the probe iframe has no window', realm: 'same-origin-iframe' };
      const probe = fw.eval(`(${liteProbe.toString()})`) as (s: unknown) => Record<string, unknown>;
      const values = probe(fw.JSON.parse(JSON.stringify(spec)));
      return {
        values: structuredClone(values),
        url: fw.location.href,
        realm: 'same-origin-iframe',
        viewport: frameViewport(element),
      };
    } catch (e) {
      return { error: (e as Error).message, realm: 'same-origin-iframe' };
    } finally {
      void scratch?.close();
    }
  };

  const audits = new WeakMap<object, SurfaceReport>();
  const surfaceOf = (page: InternalPage): SurfaceReport | undefined => {
    const gate = page.installResult.gate;
    if (!platform.compat || !gate || page.closed) return undefined;
    const win = page.window;
    let audit = audits.get(win);
    if (!audit) {
      audit = auditSurface(win, compatTable(platform.compat), gate, page.secureContext);
      audits.set(win, audit);
    }
    return audit;
  };

  const report = (page?: LitePage, endedAt?: string): LiteAppliedReport => {
    const probed = (page as InternalPage | undefined) ?? first;
    const frameProbe = frameProbeIn(probed);
    return buildReport({
      sessionId: id,
      startedAt,
      ...(endedAt ? { endedAt } : {}),
      resolved,
      platform,
      engine: engineInfo(),
      probe: probeIn((page as InternalPage | undefined) ?? first),
      host: hostInfo(),
      surface: surfaceOf((page as InternalPage | undefined) ?? first),
      stylesheetMedia: ((page as InternalPage | undefined) ?? first).installResult.stylesheetMedia && mediaHookActive(),
      clientHints: clientHints !== undefined,
      fetch: ((page as InternalPage | undefined) ?? first).installResult.fetch === true,
      ...(frameProbe ? { frameProbe } : {}),
      frames: probed.installResult.frames === true,
      ...(probed.installResult.windows ? { windows: probed.installResult.windows } : {}),
    });
  };

  const startMs = performance.now() - t0;

  const update = (next: LiteProfileInput): LiteRuntimeUpdate => {
    if (closed) throw new Error('the session is closed');
    const nextResolved = toResolved(next);
    const nextPlatform = derivePlatform(nextResolved, {
      ...(options.hostTimeZone !== undefined ? { hostTimeZone: options.hostTimeZone } : {}),
    });
    const before = new Map(platform.plan.map((e) => [e.field, JSON.stringify(e)]));
    const fields = new Set<string>();
    for (const e of nextPlatform.plan) if (before.get(e.field) !== JSON.stringify(e)) fields.add(e.field);
    for (const f of before.keys()) if (!nextPlatform.plan.some((e) => e.field === f)) fields.add(f);
    const windows: LiveWindow[] = [];
    for (const w of live) {
      if (w.closed()) live.delete(w);
      else windows.push(w);
    }
    const states = windows.map((w) => w.before());
    updatePlatformInPlace(platform, nextPlatform);
    resolved = nextResolved;
    const events = windows.flatMap((w, i) => w.after(states[i] as ReturnType<LiveWindow['before']>, platform));
    const mechanisms = platform.plan.filter((e) => fields.has(e.field)).map((e) => e.mechanismDetail);
    return {
      fields: [...fields].sort(),
      mechanisms: [...new Set(mechanisms)].filter((m) => m !== 'none'),
      windows: windows.length,
      events,
    };
  };

  const session: LiteSession = {
    id,
    engine: 'lite',
    get profile() {
      return resolved;
    },
    platform,
    page: first,
    get window() {
      return first.window;
    },
    startMs,
    clock,
    surface: (page?: LitePage) => surfaceOf((page as InternalPage | undefined) ?? first),
    newPage: async () => newPage(),
    pages: () => [...open],
    update,
    report: (page?: LitePage) => {
      if (finalReport) return finalReport;
      return report(page);
    },
    async close() {
      if (finalReport) return finalReport;
      finalReport = report(first, new Date().toISOString());
      closed = true;
      for (const p of [...open]) await p.close();
      clock.uninstall();
      return finalReport;
    },
    async [Symbol.asyncDispose]() {
      await session.close();
    },
  };
  return session;
}
