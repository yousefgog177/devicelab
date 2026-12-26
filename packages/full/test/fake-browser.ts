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
  /** A stock build: `--envbuild-gpu-profile` has no effect on the WebGL identity. */
  ignoreGpuProfile?: boolean;
  /** Overrides the device read-back result on the probe origin (merged over the computed values). */
  deviceProbeOverride?: Record<string, unknown>;
  /**
   * Overrides the window read-back on the probe origin (merged over the computed values), as a browser that changes
   * values for sites would (Brave's farbling).
   */
  siteProbeOverride?: Record<string, unknown>;
  /**
   * GPU read-back values (expressions marked `devicelab:gpu`): `page` for the main world (what the page sees, with the
   * GPU values script), `host` for devicelab's isolated world (the browser's own values). Default: no WebGL, no WebGPU.
   */
  gpu?: { page?: Record<string, unknown>; host?: Record<string, unknown> };
  /**
   * `navigator.keyboard.getLayoutMap()` (expressions marked `devicelab:keyboard`): `host` is the browser's own map
   * (devicelab's isolated world; default a US map of two keys); the page's map is the one the keyboard layout script
   * installed, else the host's, unless `page` replaces it.
   */
  keyboard?: { page?: Record<string, string>; host?: Record<string, string> };
  /** Permission names `navigator.permissions.query` rejects with TypeError. */
  permissionErrors?: string[];
  /** Host sensors present without an override (desktop default: none). */
  hostSensors?: string[];
  /**
   * Navigations to these URLs (network read-back): the document response (`Network.responseReceived`) or the net error
   * `Page.navigate` answers with, and what the page then reports (the `devicelab:network` read-back).
   */
  navigations?: Record<
    string,
    { response?: Record<string, unknown>; errorText?: string; page?: Record<string, unknown> }
  >;
}

const PROBE_ORIGIN = 'https://probe.devicelab.invalid';
/** Chromium's motion-sensor rounding (0.1 m/s^2), half away from zero. */
const round01 = (v: number) => Number((Math.sign(v) * Math.round(Math.abs(v) / 0.1) * 0.1).toFixed(12)) + 0;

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
  /** Browser.setPermission calls: `origin|name` -> setting (`*` for every origin). */
  readonly permissions = new Map<string, string>();
  /** Per-session sensor overrides: type -> params of setSensorOverrideEnabled and the last reading. */
  private readonly sensors = new Map<string, { enabled: Record<string, unknown>; reading?: Record<string, unknown> }>();
  /** Current URL of each page session. */
  private readonly urls = new Map<string, string>();
  private readonly fetching = new Set<string>();
  /** The `code -> key` map of the last keyboard layout script installed (Page.addScriptToEvaluateOnNewDocument). */
  private keyboardScriptMap: Record<string, string> | undefined;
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
    if (m.method === 'Browser.setPermission') {
      const name = (m.params.permission as { name: string }).name;
      this.permissions.set(`${(m.params.origin as string | undefined) ?? '*'}|${name}`, m.params.setting as string);
    }
    if (m.method === 'Browser.setGlobalPrivacyControl') this.gpc = m.params.gpc as boolean;
    if (m.method === 'Page.addScriptToEvaluateOnNewDocument') {
      const source = m.params.source as string;
      const entries = /devicelab-keyboard-layout\.js/.test(source) ? /new Map\((\[.*?\])\);/.exec(source) : null;
      if (entries) this.keyboardScriptMap = Object.fromEntries(JSON.parse(entries[1] as string));
    }
    if (m.method === 'Emulation.setSensorOverrideEnabled') {
      this.sensors.set(m.params.type as string, { enabled: m.params });
    }
    if (m.method === 'Emulation.setSensorOverrideReadings') {
      const s = this.sensors.get(m.params.type as string);
      if (s) s.reading = m.params.reading as Record<string, unknown>;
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
      case 'Fetch.enable':
        if (m.sessionId) this.fetching.add(m.sessionId);
        return this.reply(m);
      case 'Fetch.disable':
        if (m.sessionId) this.fetching.delete(m.sessionId);
        return this.reply(m);
      case 'Page.navigate': {
        const url = m.params.url as string;
        const nav = this.opts.navigations?.[url];
        if (nav && m.sessionId) {
          this.urls.set(m.sessionId, url);
          if (nav.errorText) return this.reply(m, { frameId: 'F', errorText: nav.errorText });
          const loaderId = `L${this.received.length}`;
          this.reply(m, { frameId: 'F', loaderId });
          this.send({
            method: 'Network.responseReceived',
            sessionId: m.sessionId,
            params: { requestId: loaderId, type: 'Document', response: { url, status: 200, ...nav.response } },
          });
          this.send({ method: 'Page.loadEventFired', sessionId: m.sessionId, params: {} });
          return;
        }
        if (m.sessionId && url.startsWith(PROBE_ORIGIN) && this.fetching.has(m.sessionId)) {
          this.send({
            method: 'Fetch.requestPaused',
            sessionId: m.sessionId,
            params: { requestId: 'R1', request: { url } },
          });
        }
        if (m.sessionId) this.urls.set(m.sessionId, url);
        return this.reply(m, { frameId: 'F' });
      }
      case 'Runtime.evaluate': {
        const expr = m.params.expression as string;
        const marker = /^\/\*devicelab:(permissions|devices) (.*?)\*\//.exec(expr);
        if (marker) {
          const url = this.urls.get(m.sessionId ?? '') ?? 'about:blank';
          const origin = url.startsWith(PROBE_ORIGIN) ? PROBE_ORIGIN : 'null';
          const value =
            marker[1] === 'permissions'
              ? { origin, permissions: this.permissionStates(origin, JSON.parse(marker[2] as string) as string[]) }
              : {
                  origin,
                  ...this.deviceValues(origin, JSON.parse(marker[2] as string)),
                  ...this.opts.deviceProbeOverride,
                };
          return this.reply(m, { result: { type: 'object', value } });
        }
        if (expr.startsWith('/*devicelab:network*/')) {
          const nav = this.opts.navigations?.[this.urls.get(m.sessionId ?? '') ?? ''];
          return this.reply(m, { result: { type: 'object', value: nav?.page ?? {} } });
        }
        if (expr.startsWith('/*devicelab:origin*/')) {
          const url = this.urls.get(m.sessionId ?? '') ?? 'about:blank';
          const origin = url.startsWith(PROBE_ORIGIN) ? PROBE_ORIGIN : 'null';
          return this.reply(m, { result: { type: 'object', value: { origin } } });
        }
        if (expr.startsWith('/*devicelab:gpu*/')) {
          const world = m.params.contextId === undefined ? 'page' : 'host';
          return this.reply(m, { result: { type: 'object', value: this.opts.gpu?.[world] ?? {} } });
        }
        if (expr.startsWith('/*devicelab:keyboard*/')) {
          const url = this.urls.get(m.sessionId ?? '') ?? 'about:blank';
          const origin = url.startsWith(PROBE_ORIGIN) ? PROBE_ORIGIN : 'null';
          const host = this.opts.keyboard?.host ?? { KeyA: 'a', KeyY: 'y' };
          const map =
            m.params.contextId === undefined ? (this.opts.keyboard?.page ?? this.keyboardScriptMap ?? host) : host;
          return this.reply(m, { result: { type: 'object', value: { origin, map, size: Object.keys(map).length } } });
        }
        if (expr.startsWith('/*devicelab:site*/')) {
          const url = this.urls.get(m.sessionId ?? '') ?? 'about:blank';
          const origin = url.startsWith(PROBE_ORIGIN) ? PROBE_ORIGIN : 'null';
          const values = { ...this.probeValues(), ...this.opts.probeOverride, ...this.opts.siteProbeOverride };
          return this.reply(m, { result: { type: 'object', value: { origin, values } } });
        }
        return this.reply(m, {
          result: { type: 'object', value: { ...this.probeValues(), ...this.opts.probeOverride } },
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
      // CDP's `landscapePrimary` is `landscape-primary` in screen.orientation.type.
      orientation: ((metrics.screenOrientation as { type?: string } | undefined)?.type ?? 'landscapePrimary').replace(
        /[A-Z]/g,
        (c) => `-${c.toLowerCase()}`,
      ),
      contrast: feature('prefers-contrast') ?? 'no-preference',
      reducedTransparency: feature('prefers-reduced-transparency') === 'reduce',
      forcedColors: 'none',
      pointer: feature('pointer') ?? 'fine',
      hover: (feature('hover') ?? 'hover') === 'hover',
      // The page reads the override's metadata back as given (no override: the probe page has no userAgentData).
      clientHints: o('Emulation.setUserAgentOverride').userAgentMetadata ?? null,
      // WebGL identity: the host's unless the devicelab build's GPU profile switch names other strings.
      webgl: this.webgl(),
      canvasModified: 0,
    };
  }

  private permissionState(origin: string, name: string): string {
    if (origin === 'null') return 'denied';
    return this.permissions.get(`${origin}|${name}`) ?? this.permissions.get(`*|${name}`) ?? 'prompt';
  }

  private permissionStates(origin: string, names: string[]): Record<string, string> {
    return Object.fromEntries(
      names.map((n) => [
        n,
        this.opts.permissionErrors?.includes(n) ? 'error: TypeError' : this.permissionState(origin, n),
      ]),
    );
  }

  /** What the device read-back sees on the probe origin, computed from the overrides and switches received. */
  private deviceValues(
    origin: string,
    spec: { geolocation: boolean; sensors: { type: string; reading: boolean }[]; media: boolean; settings: string[] },
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (spec.geolocation) {
      const g = this.overrides.get('Emulation.setGeolocationOverride');
      out.geolocation =
        this.permissionState(origin, 'geolocation') !== 'granted'
          ? { error: 1, message: 'User denied Geolocation' }
          : g
            ? { altitude: null, altitudeAccuracy: null, heading: null, speed: null, ...g }
            : { error: 2, message: 'Position unavailable' };
    }
    if (spec.sensors.length) {
      const sensors: Record<string, unknown> = {};
      for (const { type, reading: want } of spec.sensors) {
        const s = this.sensors.get(type);
        const extra = type === 'magnetometer' || type === 'ambient-light';
        if (extra) sensors[type] = { state: 'no-api' };
        else if (!s?.enabled.enabled) {
          sensors[type] = this.opts.hostSensors?.includes(type)
            ? { state: 'available' }
            : { state: 'absent', error: 'NotReadableError' };
        } else if ((s.enabled.metadata as { available?: boolean } | undefined)?.available === false) {
          sensors[type] = { state: 'absent', error: 'NotReadableError' };
        } else if (!want || !s.reading) sensors[type] = want ? { state: 'timeout' } : { state: 'available' };
        else {
          const r = s.reading;
          const xyz = r.xyz as { x: number; y: number; z: number } | undefined;
          const q = r.quaternion as { x: number; y: number; z: number; w: number } | undefined;
          sensors[type] = {
            state: 'reading',
            reading: xyz
              ? { x: round01(xyz.x), y: round01(xyz.y), z: round01(xyz.z) }
              : q
                ? { quaternion: [q.x, q.y, q.z, q.w] }
                : { illuminance: (r.single as { value: number }).value },
          };
        }
      }
      out.sensors = sensors;
    }
    if (spec.media) {
      const arg = this.spec.args.find((a) => a.startsWith('--use-fake-device-for-media-stream'));
      const cams = arg ? Number(/device-count=(\d+)/.exec(arg)?.[1] ?? 1) : 1;
      out.media = { videoinput: cams, audioinput: arg ? 2 : 1, audiooutput: arg ? 2 : 1, labels: [] };
    }
    if (spec.settings.length) {
      const gpc = this.gpc ?? null;
      out.settings = { doNotTrack: false, globalPrivacyControl: gpc, defaultFontSize: 16 };
    }
    return out;
  }

  private gpc: boolean | undefined;

  /** The WebGL identity a browser would report: `--envbuild-gpu-profile` strings when present, else the host's. */
  private webgl(): Record<string, unknown> {
    const host = {
      vendor: 'WebKit',
      renderer: 'WebKit WebGL',
      unmaskedVendor: 'Google Inc. (Intel)',
      unmaskedRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      ...(this.opts.host?.webgl as Record<string, unknown> | undefined),
    };
    const arg = this.spec.args.find((a) => a.startsWith('--envbuild-gpu-profile='));
    if (!arg || this.opts.ignoreGpuProfile) return host;
    const fields = JSON.parse(Buffer.from(arg.slice(arg.indexOf('=') + 1), 'base64').toString()).fields ?? {};
    return {
      ...host,
      unmaskedVendor: fields['identity.webgl.unmaskedVendor'] ?? host.unmaskedVendor,
      unmaskedRenderer: fields['identity.webgl.unmaskedRenderer'] ?? host.unmaskedRenderer,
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
