/**
 * A fake browser process speaking CDP over `--remote-debugging-pipe` framing (NUL-delimited JSON on two streams).
 * It records every command, answers the ones the lifecycle uses, and computes the probe read-back from the
 * overrides it received, so the self-check sees what a browser would report.
 *
 * Enough of the target model for @devicelab/instrumentation: `Target.setAutoAttach` on the browser and on page
 * sessions, `Target.attachedToTarget` with `waitingForDebugger` for each new page, its dedicated worker (on the
 * browser session) and one out-of-process iframe (on the page session, once the page sets auto-attach),
 * `Runtime.runIfWaitingForDebugger`, and `Page.createIsolatedWorld`. Worker sessions only know the `Runtime`,
 * `Target` and `Network` domains; anything else answers -32601 like a real worker.
 */
import { PassThrough } from 'node:stream';
import type { BrowserLauncher, BrowserProcess, LaunchSpec } from '../src/session/process.js';

interface Msg {
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

export interface FakeBrowserOptions {
  product?: string;
  /** Host values before overrides. */
  host?: Partial<Record<string, unknown>>;
  /** Overrides the probe result (to simulate a value that did not apply). */
  probeOverride?: Record<string, unknown>;
  /** Do not exit on Browser.close (forces the kill path). */
  ignoreClose?: boolean;
  /** Fail these methods with a protocol error. */
  failMethods?: string[];
  /** Answer these methods with -32601 ("wasn't found"), as a browser without them would. */
  unsupportedMethods?: string[];
}

const WORKER_DOMAINS = new Set(['Runtime', 'Target', 'Network']);

export class FakeBrowser implements BrowserProcess {
  readonly pid = 4242;
  readonly toBrowser = new PassThrough();
  readonly fromBrowser = new PassThrough();
  readonly pipe = { toBrowser: this.toBrowser, fromBrowser: this.fromBrowser };
  readonly received: Msg[] = [];
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
  killed = false;
  private exit!: (v: { code: number | null; signal: string | null }) => void;
  private buf = '';
  private targetCount = 0;
  private readonly overrides = new Map<string, Record<string, unknown>>();
  private readonly framed = new Set<string>();
  /** Isolated worlds created: `{ sessionId, frameId, worldName }`. */
  readonly worlds: { sessionId: string | undefined; frameId: unknown; worldName: unknown }[] = [];

  constructor(
    readonly spec: LaunchSpec,
    private readonly opts: FakeBrowserOptions = {},
  ) {
    this.exited = new Promise((r) => {
      this.exit = r;
    });
    this.toBrowser.setEncoding('utf8');
    this.toBrowser.on('data', (chunk: string) => {
      this.buf += chunk;
      let i = this.buf.indexOf('\0');
      while (i >= 0) {
        const raw = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        this.handle(JSON.parse(raw) as Msg);
        i = this.buf.indexOf('\0');
      }
    });
  }

  onStderrLine(): void {}

  kill(): void {
    this.killed = true;
    this.end(null, 'SIGTERM');
  }

  private end(code: number | null, signal: string | null) {
    this.fromBrowser.end();
    this.exit({ code, signal });
  }

  private send(obj: unknown) {
    this.fromBrowser.write(`${JSON.stringify(obj)}\0`);
  }

  private reply(m: Msg, result: unknown = {}) {
    this.send(m.sessionId ? { id: m.id, result, sessionId: m.sessionId } : { id: m.id, result });
  }

  private handle(m: Msg) {
    this.received.push(m);
    if (this.opts.failMethods?.includes(m.method)) {
      this.send({ id: m.id, error: { code: -32000, message: `${m.method} failed` }, sessionId: m.sessionId });
      return;
    }
    const isWorker = m.sessionId?.startsWith('W') ?? false;
    if (
      this.opts.unsupportedMethods?.includes(m.method) ||
      (isWorker && !WORKER_DOMAINS.has(m.method.slice(0, m.method.indexOf('.'))))
    ) {
      this.send({ id: m.id, error: { code: -32601, message: `'${m.method}' wasn't found` }, sessionId: m.sessionId });
      return;
    }
    if (m.sessionId && (m.method.startsWith('Emulation.') || m.method === 'Browser.setPermission')) {
      this.overrides.set(m.method, m.params);
    }
    switch (m.method) {
      case 'Browser.getVersion':
        return this.reply(m, {
          protocolVersion: '1.3',
          product: this.opts.product ?? 'Edg/159.0.4402.72',
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/159.0.4402.72',
        });
      case 'Target.createTarget': {
        const targetId = `T${++this.targetCount}`;
        this.reply(m, { targetId });
        this.send({
          method: 'Target.attachedToTarget',
          params: {
            sessionId: `S${this.targetCount}`,
            targetInfo: { targetId, type: 'page', url: 'about:blank', attached: true },
            waitingForDebugger: true,
          },
        });
        // A dedicated worker of that page, also waiting.
        this.send({
          method: 'Target.attachedToTarget',
          params: {
            sessionId: `W${this.targetCount}`,
            targetInfo: { targetId: `WT${this.targetCount}`, type: 'worker' },
            waitingForDebugger: true,
          },
        });
        return;
      }
      case 'Target.setAutoAttach': {
        this.reply(m);
        // A page session that turns on auto-attach gets its out-of-process iframe, paused, once.
        const sid = m.sessionId;
        if (sid?.startsWith('S') && !this.framed.has(sid)) {
          this.framed.add(sid);
          const n = sid.slice(1);
          this.send({
            method: 'Target.attachedToTarget',
            sessionId: sid,
            params: {
              sessionId: `I${n}`,
              targetInfo: { targetId: `IT${n}`, type: 'iframe', url: 'https://frame.test/', attached: true },
              waitingForDebugger: true,
            },
          });
        }
        return;
      }
      case 'Page.getFrameTree':
        return this.reply(m, { frameTree: { frame: { id: `F-${m.sessionId}` } } });
      case 'Page.createIsolatedWorld':
        this.worlds.push({ sessionId: m.sessionId, frameId: m.params.frameId, worldName: m.params.worldName });
        return this.reply(m, { executionContextId: 7 });
      case 'Runtime.evaluate':
        return this.reply(m, {
          result: { type: 'object', value: { ...this.probeValues(), ...this.opts.probeOverride } },
        });
      case 'Browser.close':
        this.reply(m);
        if (!this.opts.ignoreClose) setTimeout(() => this.end(0, null), 1);
        return;
      default:
        return this.reply(m);
    }
  }

  private probeValues(): Record<string, unknown> {
    const o = (method: string) => this.overrides.get(method) ?? {};
    const host = { hardwareConcurrency: 8, locale: 'en-US', timeZone: 'UTC', ...this.opts.host };
    const metrics = o('Emulation.setDeviceMetricsOverride');
    const media = (o('Emulation.setEmulatedMedia').features as { name: string; value: string }[] | undefined) ?? [];
    const feature = (n: string) => media.find((f) => f.name === n)?.value;
    const touch = o('Emulation.setTouchEmulationEnabled');
    return {
      userAgent: (o('Emulation.setUserAgentOverride').userAgent as string) ?? 'host UA',
      platform: 'Win32',
      hardwareConcurrency:
        o('Emulation.setHardwareConcurrencyOverride').hardwareConcurrency ?? host.hardwareConcurrency,
      languages: ['en-GB', 'en'], // from the Preferences file the session wrote
      locale: o('Emulation.setLocaleOverride').locale ?? host.locale,
      timeZone: o('Emulation.setTimezoneOverride').timezoneId ?? host.timeZone,
      maxTouchPoints: touch.enabled ? touch.maxTouchPoints : 0,
      screen: { width: metrics.screenWidth ?? 1920, height: metrics.screenHeight ?? 1080 },
      viewport: { width: metrics.width ?? 1280, height: metrics.height ?? 720 },
      devicePixelRatio: metrics.deviceScaleFactor ?? 1,
      colorScheme: feature('prefers-color-scheme') ?? 'light',
      reducedMotion: feature('prefers-reduced-motion') === 'reduce',
    };
  }
}

export class FakeLauncher implements BrowserLauncher {
  readonly launched: FakeBrowser[] = [];
  constructor(private readonly opts: FakeBrowserOptions & { fail?: boolean } = {}) {}
  async launch(spec: LaunchSpec): Promise<BrowserProcess> {
    if (this.opts.fail) throw new Error('spawn ENOENT');
    const b = new FakeBrowser(spec, this.opts);
    this.launched.push(b);
    return b;
  }
}
