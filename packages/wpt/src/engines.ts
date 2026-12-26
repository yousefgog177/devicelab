/**
 * Engine drivers: open a devicelab session in lite or full mode and run one WPT test URL at a time in a page of it.
 *
 * - **Lite** (`launch(profile, { engine: 'lite' })`): the session's page `goto`s the test URL (Node's fetch for the
 *   document, jsdom's loader for its scripts) and `evaluate`s the result expression until the report script has
 *   stored the results. The features the test runner asks for (`fetch`, workers, iframes, `window.open`) are probed
 *   in a lite page first; tests that need a missing one are "not run" in lite, not failed.
 * - **Full** (`launch(profile, { engine: 'full' })`, a real browser): one page of the session; `Page.navigate` per test
 *   and `Runtime.evaluate` of the same expression in the page's main world. The session gets a fresh temporary
 *   sessions directory (which holds the user-data-dir), removed after `close()`.
 *
 * Both poll every 25 ms and give up at the test's timeout (testharness.js's own 10 s or 60 s plus a margin), which
 * records `EXTERNAL-TIMEOUT`, as wptrunner does.
 *
 * Lite pages run in this process: a page's unhandled promise rejection (or an exception jsdom does not catch)
 * reaches Node's process handlers instead of the page's `unhandledrejection` event. While a lite driver is open it
 * catches those, so one test cannot end the run, and adds them to that test's harness message. Statuses are kept.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Environment, type LiteEnvironment, launch } from 'devicelab';
import type { Feature } from './discover.js';
import { READ_RESULTS_EXPRESSION } from './report-script.js';
import { externalTimeout, parseRawResults, type TestOutcome } from './results.js';

export interface EngineDriver {
  readonly engine: 'lite' | 'full';
  /** Browser or runtime name and version. */
  readonly label: string;
  /** The features of `Feature` this engine has. */
  readonly features: ReadonlySet<Feature>;
  /** The browser that ran the tests, as it reports itself (full mode only): name and product version. */
  readonly browser?: { name: string; version: string };
  /** Runs one test URL; resolves with its outcome (never rejects for a test's own failure). */
  run(url: string, timeoutMs: number): Promise<TestOutcome>;
  close(): Promise<void>;
}

export interface SessionOptions {
  /** Profile id or path. */
  profile: string;
  /** Repository root (where `profiles/` is). */
  cwd: string;
}

const POLL_MS = 25;

/** The path and query of a URL, to tell the test's document from the previous one while navigation is in flight. */
const pathAndQuery = (href: string) => {
  try {
    const u = new URL(href);
    return u.pathname + u.search;
  } catch {
    return href;
  }
};

async function poll(
  read: () => Promise<string | null>,
  url: string,
  t0: number,
  timeoutMs: number,
): Promise<TestOutcome> {
  const want = pathAndQuery(url);
  while (performance.now() - t0 < timeoutMs) {
    let json: string | null = null;
    try {
      json = await read();
    } catch {
      json = null; // navigation in flight, or a context that went away
    }
    if (json) {
      const out = parseRawResults(json, Math.round(performance.now() - t0));
      const href = (JSON.parse(json) as { href: string }).href;
      if (pathAndQuery(href) === want) return out;
    }
    await sleep(POLL_MS);
  }
  return externalTimeout(Math.round(performance.now() - t0));
}

const FEATURE_PROBE = `(function () {
  var out = { fetch: typeof fetch === 'function', worker: typeof Worker === 'function', iframe: false, 'window-open': false };
  try {
    var f = document.createElement('iframe');
    document.body.appendChild(f);
    out.iframe = !!(f.contentWindow && f.contentDocument);
    f.remove();
  } catch (e) {}
  try {
    var w = window.open('about:blank', '_blank');
    out['window-open'] = !!w;
    if (w) w.close();
  } catch (e) {}
  return JSON.stringify(out);
})()`;

/** The first line of an error's message; also for errors from a page's realm, which are not `instanceof Error` here. */
const message = (e: unknown) =>
  (typeof e === 'object' && e !== null && typeof (e as { message?: unknown }).message === 'string'
    ? (e as { message: string }).message
    : String(e)
  ).split('\n')[0] ?? '';

/** A lite-mode driver: an in-process lite session of the profile. */
export async function openLiteDriver(options: SessionOptions): Promise<EngineDriver> {
  const env: LiteEnvironment = await launch(options.profile, {
    engine: 'lite',
    cwd: options.cwd,
    env: {},
    config: false,
    lite: { forwardConsole: false },
  });
  // Errors that escape a lite page to the process (see the file comment), collected per test.
  let escaped: string[] = [];
  const onEscape = (e: unknown) => {
    escaped.push(message(e));
  };
  process.on('unhandledRejection', onEscape);
  process.on('uncaughtException', onEscape);
  const release = () => {
    process.off('unhandledRejection', onEscape);
    process.off('uncaughtException', onEscape);
  };
  try {
    const { page } = await env.newPage();
    await page.goto('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' });
    const probe = JSON.parse(await page.evaluate<string>(FEATURE_PROBE)) as Record<Feature, boolean>;
    const features = new Set((Object.keys(probe) as Feature[]).filter((k) => probe[k]));
    const engine = env.report().toJSON().engine;
    const info = engine.lite;
    const label = `lite ${info ? `${info.phase} (${info.dom.name} ${info.dom.version}, node ${info.realm.node})` : ''} presenting ${engine.browser.name} ${engine.browser.version}`;
    return {
      engine: 'lite',
      label: label.replace(/\s+/g, ' '),
      features,
      run: async (url, timeoutMs) => {
        const t0 = performance.now();
        escaped = [];
        let outcome: TestOutcome;
        try {
          const res = await page.goto(url);
          outcome =
            res && !res.ok
              ? { kind: 'not-run', reason: `HTTP ${res.status}` }
              : await poll(() => page.evaluate<string | null>(READ_RESULTS_EXPRESSION), url, t0, timeoutMs);
        } catch (e) {
          outcome = { kind: 'not-run', reason: `page did not load: ${message(e)}` };
        }
        if (escaped.length && outcome.kind === 'ran') {
          const note = `lite: ${escaped.length} error${escaped.length === 1 ? '' : 's'} escaped the page (${escaped[0]})`;
          outcome = {
            ...outcome,
            harnessMessage: outcome.harnessMessage ? `${outcome.harnessMessage}; ${note}` : note,
          };
        }
        return outcome;
      },
      close: async () => {
        try {
          await env.close();
        } finally {
          release();
        }
      },
    };
  } catch (e) {
    release();
    await env.close();
    throw e;
  }
}

export interface FullSessionOptions extends SessionOptions {
  /** The browser executable (default: what `launch()` finds for the profile). */
  executablePath?: string;
  /** Default true. */
  headless?: boolean;
}

/** A full-mode driver: a real browser session of the profile, with a fresh temporary user-data-dir. */
export async function openFullDriver(options: FullSessionOptions): Promise<EngineDriver> {
  const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-wpt-'));
  let env: Environment | undefined;
  const cleanup = async () => {
    try {
      await env?.close();
    } finally {
      await rm(sessionsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };
  try {
    env = await launch(options.profile, {
      engine: 'full',
      cwd: options.cwd,
      env: {},
      config: false,
      full: {
        headless: options.headless ?? true,
        sessionsDir,
        ...(options.executablePath === undefined ? {} : { executablePath: options.executablePath }),
      },
    });
    const session = env.session;
    if (!session) throw new Error('the full-mode launch started no browser session');
    const { targetId, sessionId } = await env.newPage();
    const cdp = session.cdp;
    const browser = env.report().toJSON().engine.browser;
    // `product` is what the browser reports (Browser.getVersion); name and version are the profile's.
    const label = `${browser.name} ${browser.product ? `(${browser.product}) ` : ''}presenting ${browser.name} ${browser.version}`;
    const evaluate = async () => {
      const r = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: unknown }>(
        'Runtime.evaluate',
        { expression: READ_RESULTS_EXPRESSION, returnByValue: true },
        sessionId,
      );
      return typeof r.result.value === 'string' ? r.result.value : null;
    };
    return {
      engine: 'full',
      label,
      browser: { name: browser.name, version: browser.product?.split('/')[1] ?? browser.version },
      features: new Set<Feature>(['fetch', 'worker', 'iframe', 'window-open']),
      run: async (url, timeoutMs) => {
        const t0 = performance.now();
        try {
          const nav = await cdp.send<{ errorText?: string }>('Page.navigate', { url }, sessionId);
          if (nav.errorText) return { kind: 'not-run', reason: `page did not load: ${nav.errorText}` };
        } catch (e) {
          return { kind: 'not-run', reason: `page did not load: ${message(e)}` };
        }
        return poll(evaluate, url, t0, timeoutMs);
      },
      close: async () => {
        await cdp.send('Target.closeTarget', { targetId }).catch(() => undefined);
        await cleanup();
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
