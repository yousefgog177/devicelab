/**
 * A fake browser process speaking CDP over `--remote-debugging-pipe` framing (NUL-delimited JSON on two streams).
 * It records every command, answers the ones the lifecycle uses, and computes the probe read-back from the
 * overrides it received, so the self-check sees what a browser would report.
 *
 * Adapted from packages/full/test/fake-browser.ts (test code is not exported from @devicelab/full). Browser contexts:
 * `Target.createBrowserContext` / `disposeBrowserContext`, `Target.createTarget({ browserContextId })`, permissions
 * and a cookie jar (`Network.setCookie`, `Network.getCookies`) per context; overrides are kept per target session.
 */
import { PassThrough } from 'node:stream';
import type { BrowserLauncher, BrowserProcess, LaunchSpec } from '@devicelab/full';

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
  /** `SystemInfo.getInfo().gpu` (default: one NVIDIA device). */
  systemInfo?: Record<string, unknown>;
  /**
   * What the GPU capture kit's page resolves `window.__devicelabCapture` to (devicelab capture.ts); without it the page
   * never gets a capture.
   */
  kitCapture?: Record<string, unknown>;
  /** The browser's own `getLayoutMap()` answer (devicelab's isolated world); default a US map of two keys. */
  keyboardHost?: Record<string, string>;
}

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
  /** Emulation overrides per target session: session -> method -> params. */
  private readonly overrides = new Map<string, Map<string, Record<string, unknown>>>();
  /** Browser contexts created: id -> createBrowserContext params. */
  readonly contexts = new Map<string, Record<string, unknown>>();
  readonly disposed: string[] = [];
  private readonly sessionContext = new Map<string, string>();
  private readonly cookies = new Map<string, Map<string, string>>();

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

  /** Browser.setPermission calls: `context|origin|name` -> setting (`*` for every origin, `DEFAULT` context). */
  private readonly permissions = new Map<string, string>();
  private readonly urls = new Map<string, string>();
  /** The `code -> key` map of the keyboard layout script installed (Page.addScriptToEvaluateOnNewDocument). */
  private keyboardScriptMap: Record<string, string> | undefined;

  private deviceValues(m: Msg, marker: RegExpExecArray): Record<string, unknown> {
    const probeOrigin = 'https://probe.devicelab.invalid';
    const origin = (this.urls.get(m.sessionId ?? '') ?? '').startsWith(probeOrigin) ? probeOrigin : 'null';
    const context = this.sessionContext.get(m.sessionId ?? '') ?? 'DEFAULT';
    const state = (name: string) =>
      this.permissions.get(`${context}|${origin}|${name}`) ?? this.permissions.get(`${context}|*|${name}`) ?? 'prompt';
    const spec = JSON.parse(marker[2] as string);
    if (marker[1] === 'permissions') {
      return { origin, permissions: Object.fromEntries((spec as string[]).map((n) => [n, state(n)])) };
    }
    const geo = this.overrides.get(m.sessionId ?? '')?.get('Emulation.setGeolocationOverride');
    return {
      origin,
      ...(spec.geolocation
        ? { geolocation: state('geolocation') === 'granted' && geo ? { ...geo } : { error: 1, message: 'denied' } }
        : {}),
      sensors: Object.fromEntries(
        (spec.sensors as { type: string }[]).map((x) => [x.type, { state: 'absent', error: 'NotReadableError' }]),
      ),
      settings: { doNotTrack: false, globalPrivacyControl: null, defaultFontSize: 16 },
    };
  }

  private handle(m: Msg) {
    this.received.push(m);
    if (this.opts.failMethods?.includes(m.method)) {
      this.send({ id: m.id, error: { code: -32000, message: `${m.method} failed` } });
      return;
    }
    if (
      m.sessionId &&
      (m.method.startsWith('Emulation.') ||
        m.method === 'Browser.setPermission' ||
        m.method === 'Network.emulateNetworkConditions')
    ) {
      const own = this.overrides.get(m.sessionId) ?? new Map<string, Record<string, unknown>>();
      own.set(m.method, m.params);
      this.overrides.set(m.sessionId, own);
    }
    if (m.method === 'Browser.setPermission') {
      const name = (m.params.permission as { name: string }).name;
      const context = (m.params.browserContextId as string | undefined) ?? 'DEFAULT';
      this.permissions.set(
        `${context}|${(m.params.origin as string | undefined) ?? '*'}|${name}`,
        m.params.setting as string,
      );
    }
    if (m.method === 'Page.navigate' && m.sessionId) this.urls.set(m.sessionId, m.params.url as string);
    if (m.method === 'Page.addScriptToEvaluateOnNewDocument') {
      const source = m.params.source as string;
      const entries = /devicelab-keyboard-layout\.js/.test(source) ? /new Map\((\[.*?\])\);/.exec(source) : null;
      if (entries) this.keyboardScriptMap = Object.fromEntries(JSON.parse(entries[1] as string));
    }
    switch (m.method) {
      case 'Browser.getVersion':
        return this.reply(m, {
          protocolVersion: '1.3',
          product: this.opts.product ?? 'Edg/159.0.4402.72',
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/159.0.4402.72',
        });
      case 'Target.createBrowserContext': {
        const browserContextId = `CTX${this.contexts.size + this.disposed.length + 1}`;
        this.contexts.set(browserContextId, m.params);
        return this.reply(m, { browserContextId });
      }
      case 'Target.disposeBrowserContext': {
        const id = m.params.browserContextId as string;
        this.contexts.delete(id);
        this.disposed.push(id);
        this.cookies.delete(id);
        for (const [session, context] of this.sessionContext) {
          if (context !== id) continue;
          this.sessionContext.delete(session);
          this.send({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
        }
        return this.reply(m);
      }
      case 'Target.closeTarget': {
        const n = (m.params.targetId as string).slice(1);
        for (const session of [`S${n}`, `W${n}`]) {
          if (!this.sessionContext.delete(session)) continue;
          this.send({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
        }
        return this.reply(m, { success: true });
      }
      case 'Network.setCookie': {
        const context = this.sessionContext.get(m.sessionId ?? '') ?? 'DEFAULT';
        const jar = this.cookies.get(context) ?? new Map<string, string>();
        jar.set(m.params.name as string, m.params.value as string);
        this.cookies.set(context, jar);
        return this.reply(m, { success: true });
      }
      case 'Network.getCookies': {
        const jar = this.cookies.get(this.sessionContext.get(m.sessionId ?? '') ?? 'DEFAULT') ?? new Map();
        return this.reply(m, { cookies: [...jar].map(([name, value]) => ({ name, value })) });
      }
      case 'Target.createTarget': {
        const browserContextId = (m.params.browserContextId as string | undefined) ?? 'DEFAULT';
        const targetId = `T${++this.targetCount}`;
        const n = this.targetCount;
        for (const session of [`S${n}`, `W${n}`]) this.sessionContext.set(session, browserContextId);
        this.reply(m, { targetId });
        this.send({
          method: 'Target.attachedToTarget',
          params: {
            sessionId: `S${n}`,
            targetInfo: { targetId, type: 'page', url: 'about:blank', attached: true, browserContextId },
            waitingForDebugger: true,
          },
        });
        // A dedicated worker of that page, also waiting.
        this.send({
          method: 'Target.attachedToTarget',
          params: {
            sessionId: `W${n}`,
            targetInfo: { targetId: `WT${n}`, type: 'worker', browserContextId },
            waitingForDebugger: true,
          },
        });
        return;
      }
      case 'Page.getFrameTree':
        return this.reply(m, { frameTree: { frame: { id: `F-${m.sessionId}` } } });
      case 'Page.createIsolatedWorld':
        return this.reply(m, { executionContextId: 7 });
      case 'SystemInfo.getInfo':
        return this.reply(m, {
          gpu: this.opts.systemInfo ?? {
            devices: [
              {
                vendorId: 0x10de,
                deviceId: 0x2c05,
                vendorString: '',
                deviceString: '',
                driverVendor: 'NVIDIA',
                driverVersion: '32.0.16.2147',
              },
            ],
            auxAttributes: {},
            featureStatus: {},
            driverBugWorkarounds: [],
          },
        });
      case 'Runtime.evaluate': {
        // The capture kit page (devicelab capture.ts): its settle poll, then the capture itself.
        const expression = m.params.expression as string;
        if (expression.startsWith('/*devicelab:capture-state*/'))
          return this.reply(m, { result: { type: 'string', value: this.opts.kitCapture ? 'done' : 'missing' } });
        if (expression === 'window.__devicelabCapture')
          return this.reply(m, { result: { type: 'object', value: structuredClone(this.opts.kitCapture) } });
        // The device read-back on devicelab's probe origin (@devicelab/full probe.ts): permissions, then devices.
        // The GPU values read-back (@devicelab/full gpu-readback.ts): waits for the probe origin, then reads; this
        // fake browser has no WebGL or WebGPU.
        if (expression.startsWith('/*devicelab:origin*/')) {
          const probeOrigin = 'https://probe.devicelab.invalid';
          const origin = (this.urls.get(m.sessionId ?? '') ?? '').startsWith(probeOrigin) ? probeOrigin : 'null';
          return this.reply(m, { result: { type: 'object', value: { origin } } });
        }
        if (expression.startsWith('/*devicelab:gpu*/')) return this.reply(m, { result: { type: 'object', value: {} } });
        // The keyboard layout read-back (@devicelab/full keyboard-readback.ts): the page reads the layout script's map,
        // devicelab's isolated world the browser's own.
        if (expression.startsWith('/*devicelab:keyboard*/')) {
          const host = this.opts.keyboardHost ?? { KeyA: 'a', KeyY: 'y' };
          const map = m.params.contextId === undefined ? (this.keyboardScriptMap ?? host) : host;
          return this.reply(m, { result: { type: 'object', value: { map, size: Object.keys(map).length } } });
        }
        const marker = /^\/\*devicelab:(permissions|devices) (.*?)\*\//.exec(m.params.expression as string);
        if (marker) return this.reply(m, { result: { type: 'object', value: this.deviceValues(m, marker) } });
        return this.reply(m, {
          result: { type: 'object', value: { ...this.probeValues(m.sessionId), ...this.opts.probeOverride } },
        });
      }
      case 'Browser.close':
        this.reply(m);
        if (!this.opts.ignoreClose) setTimeout(() => this.end(0, null), 1);
        return;
      default:
        return this.reply(m);
    }
  }

  private probeValues(sessionId: string | undefined): Record<string, unknown> {
    const o = (method: string) => this.overrides.get(sessionId ?? '')?.get(method) ?? {};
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
      // Network.emulateNetworkConditions({ offline: true }) makes navigator.onLine false.
      onLine: o('Network.emulateNetworkConditions').offline !== true,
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
