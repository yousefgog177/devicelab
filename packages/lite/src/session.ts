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
import { mediaHookActive } from './media-hook.js';
import { createPage, type LitePage } from './page.js';
import { derivePlatform, type LitePlatform } from './platform.js';
import { liteProbe, type ProbeSpec } from './probe.js';
import { buildReport, type LiteAppliedReport, type LiteEngineInfo, type ProbeObservation } from './report.js';
import { auditSurface, type SurfaceReport } from './surface.js';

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
  pages(): LitePage[];
  /**
   * The applied report. Runs the read-back probe in the first page (or `page`) now, so entries expected `exact` are
   * `exact` only when the page observes the profile value.
   */
  report(page?: LitePage): LiteAppliedReport;
  close(): Promise<LiteAppliedReport>;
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
  const resolved = toResolved(input);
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
  let closed = false;
  let finalReport: LiteAppliedReport | undefined;

  const newPage = (html = '', url = 'about:blank'): InternalPage => {
    if (closed) throw new Error('the session is closed');
    const page = createPage(
      {
        platform,
        cookieJar,
        subresources: options.subresources ?? true,
        forwardConsole: options.forwardConsole ?? false,
        clock,
        ...(clientHints ? { clientHints } : {}),
        onClose: (p) => {
          const i = open.indexOf(p as InternalPage);
          if (i >= 0) open.splice(i, 1);
        },
      },
      html,
      url,
    );
    open.push(page);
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

  const report = (page?: LitePage, endedAt?: string): LiteAppliedReport =>
    buildReport({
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
    });

  const startMs = performance.now() - t0;

  const session: LiteSession = {
    id,
    engine: 'lite',
    profile: resolved,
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
