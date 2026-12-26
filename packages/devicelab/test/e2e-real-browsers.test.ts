/**
 * End-to-end: `launch()` against real browsers. Opt-in, because it starts browsers:
 *
 *   DEVICELAB_E2E=1 pnpm --filter devicelab exec vitest run test/e2e-real-browsers.test.ts
 *
 * Each suite also needs its executable; it is skipped when the file does not exist:
 * - Microsoft Edge: `DEVICELAB_E2E_EDGE`, default the standard Windows install path;
 * - Brave: `DEVICELAB_E2E_BRAVE`, default the standard Windows install path (a fresh user-data-dir, so Brave's default
 *   Shields; windows of the user's own Brave profile are not touched);
 * - devicelab's Chromium build with the GPU profile patches (docs/adr/0015): `DEVICELAB_E2E_DEVICELAB_CHROMIUM`,
 *   default `C:\src\chromium\src\out\Release\chrome.exe`.
 * The network suite starts @devicelab/netlab servers (and a CONNECT proxy) on 127.0.0.1 only; the profile's network
 * settings are per-launch switches and CDP commands, never machine proxy or DNS settings.
 * `DEVICELAB_E2E_HEADED=1` opens visible windows instead of headless ones.
 *
 * Every launch uses a fresh temporary session root (which holds the user-data-dir); the test checks that it is gone
 * after `close()` and that the browser process exited. Nothing machine-specific is written to a file or snapshot.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { type AddressInfo, connect as netConnect, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type BrowserLauncher, type BrowserProcess, type NetworkCheckTarget, nodeLauncher } from '@devicelab/full';
import {
  alpnNegotiation,
  createLabPki,
  type LabPki,
  type LabServer,
  noAlpn,
  type Scenario,
  shapingCdpThrottle,
  startLabServer,
  tls12Only,
} from '@devicelab/netlab';
import { powershellPath } from '@devicelab/perf';
import { parsePart } from '@devicelab/profiles';
import type { EvidenceRecord, ProfileLayer } from '@devicelab/schema';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CaptureDocument,
  type Environment,
  type FullLaunchOptions,
  launch,
  type Report,
  type SessionCaptureResult,
} from '../src/index.js';
import { cleanEnv, PROFILE, repoRoot, repositoryWithTestCameras, TEST_CAMERAS } from './helpers.js';

const E2E = process.env.DEVICELAB_E2E === '1';
const EDGE = process.env.DEVICELAB_E2E_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const DEVICELAB_CHROMIUM =
  process.env.DEVICELAB_E2E_DEVICELAB_CHROMIUM ?? 'C:\\src\\chromium\\src\\out\\Release\\chrome.exe';
const BRAVE =
  process.env.DEVICELAB_E2E_BRAVE ?? 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
const HEADLESS = process.env.DEVICELAB_E2E_HEADED !== '1';
const TIMEOUT = 90_000;

/** A launcher that remembers the processes it started, so the test can check that each one exited. */
class TrackingLauncher implements BrowserLauncher {
  readonly processes: BrowserProcess[] = [];
  async launch(spec: Parameters<BrowserLauncher['launch']>[0]): Promise<BrowserProcess> {
    const p = await nodeLauncher.launch(spec);
    this.processes.push(p);
    return p;
  }
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>devicelab e2e</title></head>
<body><h1>devicelab e2e</h1></body></html>`;

/** What the test page itself observes (main world, not devicelab's isolated world). */
const PAGE_PROBE = `(async () => {
  const gl = document.createElement('canvas').getContext('webgl');
  const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
  const perm = async (name) => { try { return (await navigator.permissions.query({ name })).state; } catch (e) { return 'error'; } };
  return {
    href: location.href,
    title: document.title,
    userAgent: navigator.userAgent,
    clientHints: navigator.userAgentData
      ? await navigator.userAgentData.getHighEntropyValues(['platformVersion', 'architecture', 'bitness', 'fullVersionList'])
      : null,
    hardwareConcurrency: navigator.hardwareConcurrency,
    languages: Array.from(navigator.languages),
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    screen: { width: screen.width, height: screen.height },
    devicePixelRatio,
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    maxTouchPoints: navigator.maxTouchPoints,
    permissions: { geolocation: await perm('geolocation'), notifications: await perm('notifications') },
    webgl: gl ? { unmaskedVendor: ext && gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), unmaskedRenderer: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) } : null,
  };
})()`;

interface PageView {
  href: string;
  title: string;
  userAgent: string;
  clientHints: {
    brands: { brand: string; version: string }[];
    fullVersionList?: { brand: string; version: string }[];
    platform: string;
    platformVersion?: string;
    mobile: boolean;
  } | null;
  hardwareConcurrency: number;
  languages: string[];
  locale: string;
  timeZone: string;
  screen: { width: number; height: number };
  devicePixelRatio: number;
  colorScheme: string;
  maxTouchPoints: number;
  permissions: { geolocation: string; notifications: string };
  webgl: { unmaskedVendor: string | null; unmaskedRenderer: string | null } | null;
}

let server: Server;
let pageUrl = '';
let sessionsDir = '';

beforeAll(async () => {
  if (!E2E) return;
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/e2e.html`;
});
afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(async () => {
  if (E2E) sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-e2e-'));
});
afterEach(async () => {
  if (sessionsDir) await rm(sessionsDir, { recursive: true, force: true });
  sessionsDir = '';
});

function options(
  executablePath: string,
  launcher: TrackingLauncher | undefined,
  extra: FullLaunchOptions = {},
): FullLaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    executablePath,
    headless: HEADLESS,
    timeout: 30_000,
    ...extra,
    full: { sessionsDir, ...extra.full },
    hooks: { ...(launcher ? { launcher } : {}), ...extra.hooks },
  };
}

/** Opens the local page through the environment and reads what the page itself sees once it has loaded. */
async function viewPage(env: Environment): Promise<PageView> {
  return viewPageOf(env, await env.newPage(pageUrl));
}

/** Evaluates in a page of the environment's browser (any of its contexts) once the local page has loaded. */
async function pageEvaluator(env: Environment, page: { sessionId: string }) {
  const cdp = env.session?.cdp;
  if (!cdp) throw new Error('no session');
  const evaluate = async <T>(expression: string) =>
    (
      await cdp.send<{ result: { value: T } }>(
        'Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise: true },
        page.sessionId,
      )
    ).result.value;
  const deadline = Date.now() + 20_000;
  while ((await evaluate<string>('location.href + " " + document.readyState')) !== `${pageUrl} complete`) {
    if (Date.now() > deadline) throw new Error(`${pageUrl} did not load`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return evaluate;
}

async function viewPageOf(env: Environment, page: { sessionId: string }): Promise<PageView> {
  return (await pageEvaluator(env, page))<PageView>(PAGE_PROBE);
}

/** Closes the environment and checks the teardown: report returned, process exited, session root removed. */
async function closeAndCheck(env: Environment, launcher: TrackingLauncher): Promise<Report> {
  const root = env.session?.sessionRoot;
  const report = await env.close();
  expect(launcher.processes).toHaveLength(1);
  const exited = await Promise.race([
    launcher.processes[0]?.exited.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 15_000)),
  ]);
  expect(exited, 'the browser process exited').toBe(true);
  expect(root && existsSync(root), 'the session root (user-data-dir) is removed').toBe(false);
  expect(await readdir(sessionsDir)).toEqual([]);
  return report;
}

const json = (v: unknown) => JSON.stringify(v);

/**
 * ADR 0010: `exact` only with matching evidence. Every exact entry cites at least one session evidence record whose
 * observation matches; every entry with evidence carries what it observed; a mismatch is never exact.
 */
function expectHonestStatuses(report: Report): void {
  const doc = report.toJSON();
  const byId = new Map<string, EvidenceRecord>(doc.evidence.map((r) => [r.id, r]));
  for (const [field, e] of Object.entries(doc.entries)) {
    const records = (e.evidence ?? []).map((id) => byId.get(id));
    expect(
      records.every((r) => r !== undefined),
      `${field}: evidence ids resolve`,
    ).toBe(true);
    if (e.status === 'exact') {
      expect(records.length, `${field}: exact needs evidence`).toBeGreaterThan(0);
      expect(
        records.every((r) => r?.match === true),
        `${field}: exact evidence matches`,
      ).toBe(true);
    }
    if (records.some((r) => r?.match === false)) {
      expect(e.status, `${field}: mismatching read-back is not exact`).not.toBe('exact');
      expect(e.deviation, `${field}: mismatch has a deviation`).toBeTypeOf('string');
    }
  }
}

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: launch() on the installed Microsoft Edge', () => {
  it(
    `launches ${PROFILE}, the page sees the profile, the report is honest, close() cleans up`,
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(PROFILE, options(EDGE, launcher));
      let view: PageView;
      try {
        expect(env.plan.browser.name).toBe('edge');
        expect(env.plan.gpu.tier).toBe('identity');
        view = await viewPage(env);
      } finally {
        await closeAndCheck(env, launcher);
      }
      const report = env.report();
      const doc = report.toJSON();

      // What the local page sees: the profile's values.
      expect(view.title).toBe('devicelab e2e');
      expect(view.screen).toEqual({ width: 2048, height: 1152 });
      expect(view.devicePixelRatio).toBe(1.25);
      expect(view.locale).toBe('en-US');
      expect(view.timeZone).toBe('America/New_York');
      expect(view.hardwareConcurrency).toBe(16);
      expect(view.languages).toEqual(['en-US']);
      expect(view.colorScheme).toBe('light');
      expect(view.maxTouchPoints).toBe(0);
      expect(view.permissions).toEqual({ geolocation: 'prompt', notifications: 'denied' });
      expect(view.userAgent).toMatch(/Windows NT 10\.0; Win64; x64.* Edg\/159\.0\.0\.0$/);
      expect(view.clientHints?.platform).toBe('Windows');
      expect(view.clientHints?.mobile).toBe(false);
      expect(view.clientHints?.brands.some((b) => b.brand === 'Microsoft Edge' && b.version === '159')).toBe(true);
      // The full version the page sees: the override's when one was planned, else the running build's.
      const override = env.plan.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride');
      const running = doc.engine.browser.product?.split('/')[1];
      const edgeFull = view.clientHints?.fullVersionList?.find((b) => b.brand === 'Microsoft Edge')?.version;
      const metadata = override?.params.userAgentMetadata as { fullVersionList?: unknown } | undefined;
      if (metadata?.fullVersionList)
        expect(json(view.clientHints?.fullVersionList)).toBe(json(metadata.fullVersionList));
      else if (!override) expect(edgeFull).toBe(running);

      // The report: read-back evidence for what the probe covers, honest statuses for the rest.
      expectHonestStatuses(report);
      for (const field of [
        'cpu.hardwareConcurrency',
        'locale',
        'timezone',
        'browser.settings.languages',
        'theme.colorScheme',
        'display.screen',
        'display.scaleFactor',
        'input.touch',
      ]) {
        expect(report.entry(field), field).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
      }
      expect(report.entry('display.screen')?.observed).toEqual({ width: 2048, height: 1152 });
      // The version check against the pin: exact only when the installed build is the pinned one.
      const version = report.entry('browser.version');
      expect(version?.observed).toBe(doc.engine.browser.product);
      if (running === env.plan.browser.version) expect(version?.status).toBe('exact');
      else expect(version).toMatchObject({ status: 'approximate', reason: { code: 'version-mismatch' } });
      // The stock build cannot report the profile GPU at the source: the identity tier's GPU values script
      // (@devicelab/graphics, installed through the session's init path) sets what the page reads, clamped to what
      // the browser reports. A page-level component: `reported`, never `exact` (ADR 0010).
      const renderer = report.entry('gpu.webgl.unmaskedRenderer');
      expect(view.webgl?.unmaskedRenderer).toBe(renderer?.requested);
      expect(renderer).toMatchObject({
        expected: 'reported',
        status: 'reported',
        mechanism: 'script-override',
        verifiedBy: ['probe'],
      });
      const gpuFields = Object.entries(doc.entries).filter(([f]) => /^gpu\.(webgl2?|webgpu)(\.|$)/.test(f));
      expect(gpuFields.length).toBeGreaterThan(90);
      for (const [f, e] of gpuFields) {
        expect(e.reason?.code, f).not.toBe('delegate-missing');
        if (e.mechanism === 'script-override') expect(e.status, f).not.toBe('exact');
        if (e.status === 'approximate') expect(['host-limited', 'unknown-input'], f).toContain(e.reason?.code);
      }
      // Video capability answers (GPU dataset layer E): the same script answers MediaCapabilities and WebCodecs from
      // the part, asking the browser first and only lowering; read back in the page against the isolated world.
      const videoFields = Object.entries(doc.entries).filter(([f]) =>
        /^gpu\.video\.(decodingInfo|encodingInfo|videoDecoderConfig|videoEncoderConfig)$/.test(f),
      );
      expect(videoFields.map(([f]) => f).sort()).toEqual([
        'gpu.video.decodingInfo',
        'gpu.video.encodingInfo',
        'gpu.video.videoDecoderConfig',
        'gpu.video.videoEncoderConfig',
      ]);
      for (const [f, e] of videoFields) {
        expect(e.reason?.code, f).not.toBe('delegate-missing');
        expect(e.mechanism, f).toBe('script-override');
        expect(e.verifiedBy, f).toEqual(['probe']);
        if (e.status === 'approximate') expect(e.reason?.code, f).toBe('host-limited');
        else expect(e.status, f).toBe('reported');
      }
      expect(env.plan.args).not.toContain('--force-high-performance-gpu');
      expect(doc.engine.browser.build).toBe('stock');
      expect(doc.phase).toBe('session');
      expect(doc.session.endedAt).toBeTypeOf('string');
    },
    TIMEOUT,
  );
});

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: env.update() on the installed Microsoft Edge', () => {
  it(
    'changes geolocation, colour scheme and offline mid-session; the open page sees them and the report reads them back',
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(PROFILE, options(EDGE, launcher));
      let before: { colorScheme: string; onLine: boolean };
      let afterFirst: {
        colorScheme: string;
        position: { latitude: number; longitude: number; accuracy: number } | { error: number };
        events: string[];
      };
      let afterSecond: { onLine: boolean; events: string[]; remote: string; loopback: string };
      let records: Awaited<ReturnType<Environment['update']>>[];
      try {
        const page = await env.newPage(pageUrl);
        const evaluate = await pageEvaluator(env, page);
        // The page's own listeners, in its main world: what an application under test observes.
        before = await evaluate(`(() => {
          window.__events = [];
          matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => __events.push('color-scheme ' + e.matches));
          addEventListener('offline', () => __events.push('offline'));
          addEventListener('online', () => __events.push('online'));
          return { colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', onLine: navigator.onLine };
        })()`);
        const first = await env.update({
          theme: { colorScheme: 'dark' },
          devices: { geolocation: { latitude: 48.8566, longitude: 2.3522, accuracy: 25 } },
          permissions: { geolocation: 'granted' },
        } as ProfileLayer);
        afterFirst = await evaluate(`(async () => ({
          colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
          position: await new Promise((res) => navigator.geolocation.getCurrentPosition(
            (p) => res({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
            (e) => res({ error: e.code }), { timeout: 5000, maximumAge: 0 })),
          events: [...__events],
        }))()`);
        const second = await env.update({ network: { shaping: { preset: 'offline' } } } as ProfileLayer);
        afterSecond = await evaluate(`(async () => {
          await new Promise((r) => setTimeout(r, 200));
          const attempt = async (url, init) => { try { await fetch(url, init); return 'ok'; } catch (e) { return e.name; } };
          return {
            onLine: navigator.onLine,
            events: [...__events],
            remote: await attempt('https://example.com/', { mode: 'no-cors', cache: 'no-store' }),
            loopback: await attempt(location.href, { cache: 'no-store' }),
          };
        })()`);
        records = [first, second];
      } finally {
        await closeAndCheck(env, launcher);
      }

      // The open page: the new values, with the events a real browser fires.
      expect(before).toEqual({ colorScheme: 'light', onLine: true });
      expect(afterFirst.colorScheme).toBe('dark');
      expect(afterFirst.position).toEqual({ latitude: 48.8566, longitude: 2.3522, accuracy: 25 });
      expect(afterFirst.events).toEqual(['color-scheme true']);
      expect(afterSecond.onLine).toBe(false);
      expect(afterSecond.events).toEqual(['color-scheme true', 'offline']);
      // Requests fail while offline, off the machine and to the loopback test server alike.
      expect(afterSecond.remote).toBe('TypeError');
      expect(afterSecond.loopback).toBe('TypeError');

      // The report: entries read back after each update, with evidence, and the update history.
      const report = env.report();
      expectHonestStatuses(report);
      expect(report.entry('theme.colorScheme')).toMatchObject({ status: 'exact', observed: 'dark' });
      expect(report.entry('devices.geolocation')).toMatchObject({
        status: 'exact',
        observed: { latitude: 48.8566, longitude: 2.3522, accuracy: 25 },
      });
      expect(report.entry('permissions.geolocation')).toMatchObject({ status: 'exact', observed: 'granted' });
      expect(report.entry('network.shaping')).toMatchObject({ status: 'exact', observed: { online: false } });
      const history = report.runtimeUpdates();
      expect(history).toEqual(records);
      expect(history.map((u) => u.source)).toEqual(['runtime:1', 'runtime:2']);
      expect(history[0]?.entries).toEqual(
        expect.arrayContaining(['theme.colorScheme', 'devices.geolocation', 'permissions.geolocation']),
      );
      expect(history[1]?.entries).toEqual(['network.shaping']);
      expect(history[1]?.mechanisms).toEqual(['cdp:Network.enable', 'cdp:Network.emulateNetworkConditions']);
      const ids = new Set(report.toJSON().evidence.map((r) => r.id));
      for (const u of history) {
        expect(u.evidence?.length, u.source).toBeGreaterThan(0);
        for (const id of u.evidence ?? []) expect(ids.has(id)).toBe(true);
      }
      expect(report.toJSON().profile.layers.slice(-2)).toEqual(['runtime:runtime:1', 'runtime:runtime:2']);
      // What Edge read back, for the run log.
      console.log(
        'env.update() read-back on Edge:',
        JSON.stringify({
          page: { afterFirst, afterSecond },
          entries: Object.fromEntries(
            ['theme.colorScheme', 'devices.geolocation', 'permissions.geolocation', 'network.shaping'].map((f) => [
              f,
              {
                status: report.entry(f)?.status,
                observed: report.entry(f)?.observed,
                evidence: report.entry(f)?.evidence,
              },
            ]),
          ),
          history: history.map((u) => ({
            source: u.source,
            entries: u.entries,
            mechanisms: u.mechanisms,
            targets: u.targets,
          })),
        }),
      );
    },
    TIMEOUT,
  );
});

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: two browser contexts in one installed Microsoft Edge', () => {
  it(
    'each context reads back its own locale, time zone and screen; cookies and storage do not leak',
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(PROFILE, options(EDGE, launcher));
      let berlinView: PageView;
      let tokyoView: PageView;
      let launchView: PageView;
      let berlinReport: Report;
      let tokyoReport: Report;
      let cookies: { berlin: string; tokyo: string; launch: string };
      let storage: { berlin: string | null; tokyo: string | null };
      try {
        const berlin = await env.newContext({
          locale: 'de-DE',
          timezone: 'Europe/Berlin',
          display: { ref: 'display/1080p-100pct' },
        });
        const tokyo = await env.newContext({
          locale: 'ja-JP',
          timezone: 'Asia/Tokyo',
          display: { ref: 'display/4k-150pct' },
          browser: { settings: { languages: ['ja-JP'] } },
        });
        expect(launcher.processes).toHaveLength(1);
        expect(berlin.browserContextId).not.toBe(tokyo.browserContextId);

        const berlinPage = await berlin.newPage(pageUrl);
        const tokyoPage = await tokyo.newPage(pageUrl);
        berlinView = await viewPageOf(env, berlinPage);
        tokyoView = await viewPageOf(env, tokyoPage);
        launchView = await viewPage(env);

        // Same origin in both contexts: a cookie and localStorage written in one are not in the other.
        const inBerlin = await pageEvaluator(env, berlinPage);
        const inTokyo = await pageEvaluator(env, tokyoPage);
        await inBerlin("document.cookie = 'ctx=berlin; path=/'; localStorage.setItem('ctx', 'berlin'); true");
        await inTokyo("document.cookie = 'other=tokyo; path=/'; true");
        const launchEval = await pageEvaluator(env, await env.newPage(pageUrl));
        cookies = {
          berlin: await inBerlin<string>('document.cookie'),
          tokyo: await inTokyo<string>('document.cookie'),
          launch: await launchEval<string>('document.cookie'),
        };
        storage = {
          berlin: await inBerlin<string | null>("localStorage.getItem('ctx')"),
          tokyo: await inTokyo<string | null>("localStorage.getItem('ctx')"),
        };
        berlinReport = await berlin.close();
        tokyoReport = await tokyo.close();
      } finally {
        await closeAndCheck(env, launcher);
      }

      // What each context's page sees: its own profile values, in one browser.
      expect(berlinView.locale).toBe('de-DE');
      expect(berlinView.timeZone).toBe('Europe/Berlin');
      expect(berlinView.screen).toEqual({ width: 1920, height: 1080 });
      expect(berlinView.devicePixelRatio).toBe(1);
      expect(tokyoView.locale).toBe('ja-JP');
      expect(tokyoView.timeZone).toBe('Asia/Tokyo');
      expect(tokyoView.screen).toEqual({ width: 2560, height: 1440 });
      expect(tokyoView.devicePixelRatio).toBe(1.5);
      expect(launchView.timeZone).toBe('America/New_York');
      expect(launchView.screen).toEqual({ width: 2048, height: 1152 });
      // The accept-language preference is browser-wide: the Tokyo context's languages stay the browser's.
      expect(tokyoView.languages).toEqual(launchView.languages);
      expect(cookies).toEqual({ berlin: 'ctx=berlin', tokyo: 'other=tokyo', launch: '' });
      expect(storage).toEqual({ berlin: 'berlin', tokyo: null });

      // Each context's report: its own read-back evidence, honest statuses, browser-wide values marked.
      for (const [report, locale, timezone, screen] of [
        [berlinReport, 'de-DE', 'Europe/Berlin', { width: 1920, height: 1080 }],
        [tokyoReport, 'ja-JP', 'Asia/Tokyo', { width: 2560, height: 1440 }],
      ] as const) {
        expectHonestStatuses(report);
        expect(report.entry('locale')).toMatchObject({ status: 'exact', observed: locale });
        expect(report.entry('timezone')).toMatchObject({ status: 'exact', observed: timezone });
        expect(report.entry('display.screen')).toMatchObject({ status: 'exact', observed: screen });
        expect(report.toJSON().context).toMatchObject({ isolation: 'context', browserProfile: PROFILE });
      }
      const languages = tokyoReport.entry('browser.settings.languages');
      expect(languages).toMatchObject({ status: 'approximate', reason: { code: 'mechanism-limited' } });
      expect(languages?.reason?.detail).toMatch(/intl\.accept_languages/);
      expect(env.report().toJSON().automation.contexts).toEqual({ isolation: 'context', count: 2 });
      // Printed for the record of what one real Edge showed.
      console.log(
        JSON.stringify({
          berlin: {
            locale: berlinView.locale,
            timeZone: berlinView.timeZone,
            screen: berlinView.screen,
            dpr: berlinView.devicePixelRatio,
            languages: berlinView.languages,
          },
          tokyo: {
            locale: tokyoView.locale,
            timeZone: tokyoView.timeZone,
            screen: tokyoView.screen,
            dpr: tokyoView.devicePixelRatio,
            languages: tokyoView.languages,
          },
          launch: { timeZone: launchView.timeZone, screen: launchView.screen },
          cookies,
          storage,
          berlinSummary: berlinReport.summary(),
          tokyoBrowserWide: tokyoReport.toJSON().context?.browserWide.map((d) => `${d.field} ${d.effect} ${d.via}`),
        }),
      );
    },
    TIMEOUT,
  );
});

describe.skipIf(!E2E || !existsSync(BRAVE))('e2e: launch() on the installed Brave (default Shields)', () => {
  const BRAVE_PROFILE = 'win11-26200-brave-rtx5070ti-1440p';
  it(
    `launches ${BRAVE_PROFILE}; values Brave farbles are reported browser-modified, never exact; close() cleans up`,
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(
        BRAVE_PROFILE,
        options(BRAVE, launcher, {
          overrides: { cpu: { hardwareConcurrency: 16 }, browser: { settings: { languages: ['en-US', 'de'] } } },
        }),
      );
      let view: PageView;
      try {
        expect(env.plan.browser).toMatchObject({ name: 'brave', version: '1.101.67', chromiumMajor: 159 });
        view = await viewPage(env);
      } finally {
        await closeAndCheck(env, launcher);
      }
      const report = env.report();
      const doc = report.toJSON();

      // What the local http page sees: Brave's own user agent (no Brave token) and the "Brave" brand in UA-CH.
      expect(view.title).toBe('devicelab e2e');
      expect(view.userAgent).toMatch(/Windows NT 10\.0; Win64; x64.* (Headless)?Chrome\/159\.0\.0\.0 Safari\/537\.36$/);
      expect(view.userAgent).not.toMatch(/Brave/);
      expect(view.clientHints?.brands).toContainEqual({ brand: 'Brave', version: '159' });
      expect(view.clientHints?.fullVersionList).toContainEqual({ brand: 'Brave', version: '159.0.0.0' });
      expect(view.clientHints?.brands.some((b) => b.brand === 'Google Chrome')).toBe(false);
      expect(view.locale).toBe('en-US');
      expect(view.timeZone).toBe('America/New_York');
      // Farbling: a per-site, per-session core count in [4, 16]; languages reduced to the first one.
      expect(view.hardwareConcurrency).toBeGreaterThanOrEqual(4);
      expect(view.hardwareConcurrency).toBeLessThanOrEqual(16);
      expect(view.languages).toEqual(['en-US']);

      // The report: honest statuses; what Brave changes is approximate / browser-modified with read-back evidence.
      expectHonestStatuses(report);
      const hc = report.entry('cpu.hardwareConcurrency');
      expect(hc).toMatchObject({ status: 'approximate', reason: { code: 'browser-modified' }, verifiedBy: ['probe'] });
      expect(hc?.realms).toEqual(['window', 'window@site']);
      expect(hc?.observed).toBeGreaterThanOrEqual(4);
      expect(hc?.observed).toBeLessThanOrEqual(16);
      const langs = report.entry('browser.settings.languages');
      expect(langs).toMatchObject({ status: 'approximate', reason: { code: 'browser-modified' }, observed: ['en-US'] });
      expect(langs?.deviation).toMatch(/unchanged on about:blank/);
      // Brave's screen protection: the screen a site reads is not the profile's (observed, not in research).
      expect(report.entry('display.screen')).toMatchObject({
        status: 'approximate',
        reason: { code: 'browser-modified' },
      });
      // The default Shields: canvas readback is farbled on the https probe origin.
      expect(report.entry('browser.settings.shields')).toMatchObject({
        status: 'exact',
        mechanism: 'real-component',
        observed: { canvasReadbackFarbled: true },
      });
      // Not changed by Brave: exact on about:blank and on the https origin.
      for (const field of ['locale', 'timezone', 'theme.colorScheme', 'display.scaleFactor', 'input.touch']) {
        expect(report.entry(field), field).toMatchObject({ status: 'exact', realms: ['window', 'window@site'] });
      }
      // Brave's Browser.getVersion reports its Chromium build; the Brave version itself is never exact from it.
      expect(report.entry('browser.version')?.observed).toMatch(/^Chrome\/159\./);
      expect(report.entry('browser.version')?.status).toBe('approximate');
      expect(doc.warnings.some((w) => w.includes('canvas readback'))).toBe(true);
      expect(doc.engine.browser.name).toBe('brave');
      expect(doc.session.endedAt).toBeTypeOf('string');
    },
    TIMEOUT,
  );
});

/** What the test page itself sees of devices (main world, on the local http page, a secure context). */
const DEVICE_PAGE_PROBE = `(async () => {
  const perm = async (name) => { try { return (await navigator.permissions.query({ name })).state; } catch (e) { return 'error'; } };
  const position = await new Promise((res) => navigator.geolocation.getCurrentPosition(
    (p) => res({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
    (e) => res({ error: e.code }), { timeout: 5000 }));
  const sensor = (C) => new Promise((res) => {
    const s = new self[C]({ frequency: 10 });
    const t = setTimeout(() => res('timeout'), 3000);
    s.onerror = (e) => { clearTimeout(t); res(e.error.name); };
    s.onreading = () => { clearTimeout(t); const v = s.quaternion ? Array.from(s.quaternion) : [s.x, s.y, s.z]; s.stop(); res(v); };
    s.start();
  });
  return {
    geolocation: await perm('geolocation'),
    notifications: await perm('notifications'),
    position,
    accelerometer: await sensor('Accelerometer'),
    gyroscope: await sensor('Gyroscope'),
    orientation: await sensor('AbsoluteOrientationSensor'),
    ambientLight: typeof AmbientLightSensor,
  };
})()`;

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: devices and permissions on the installed Microsoft Edge', () => {
  it(
    'geolocation, a permission and sensors are applied over CDP, read back on the probe origin and marked exact',
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(
        PROFILE,
        options(EDGE, launcher, {
          repository: await repositoryWithTestCameras(),
          full: { mediaDevices: 'fake' },
          overrides: {
            permissions: { geolocation: 'granted', notifications: 'denied' },
            devices: {
              geolocation: { latitude: 52.52, longitude: 13.405, accuracy: 25 },
              sensors: {
                accelerometer: { available: true, readings: { x: 0.5, y: 9.81, z: -0.25 } },
                'absolute-orientation': { available: true, readings: { x: 0, y: 0, z: 0.5, w: 0.8660254 } },
                // A desktop has no gyroscope: absent whatever the host has.
                gyroscope: { available: false },
                // Edge 159 exposes AmbientLightSensor only behind a flag (rule dev.api-exists): absent.
                'ambient-light': { available: false },
              },
              cameras: [...TEST_CAMERAS],
            },
          },
        }),
      );
      let view: Record<string, unknown>;
      try {
        await viewPage(env);
        const cdp = env.session?.cdp;
        const page = await env.newPage(pageUrl);
        await new Promise((r) => setTimeout(r, 500));
        view = (
          await (cdp as NonNullable<typeof cdp>).send<{ result: { value: Record<string, unknown> } }>(
            'Runtime.evaluate',
            { expression: DEVICE_PAGE_PROBE, returnByValue: true, awaitPromise: true },
            page.sessionId,
          )
        ).result.value;
      } finally {
        await closeAndCheck(env, launcher);
      }
      const report = env.report();
      expectHonestStatuses(report);

      // The page itself sees the profile's devices.
      expect(view.geolocation).toBe('granted');
      expect(view.notifications).toBe('denied');
      expect(view.position).toEqual({ latitude: 52.52, longitude: 13.405, accuracy: 25 });
      expect(view.accelerometer).toEqual([0.5, 9.8, expect.closeTo(-0.3, 9)]);
      expect(view.gyroscope).toBe('NotReadableError');
      expect(view.ambientLight).toBe('undefined');

      // The report: exact with probe evidence from the probe origin.
      for (const field of [
        'permissions.geolocation',
        'permissions.notifications',
        'devices.geolocation',
        'devices.sensors.accelerometer',
        'devices.sensors.absolute-orientation',
        'devices.sensors.gyroscope',
      ]) {
        expect(report.entry(field), field).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
      }
      expect(report.entry('devices.sensors.gyroscope')?.observed).toEqual({ available: false });
      // An absent sensor is an override with available: false, read back like the gyroscope.
      expect(report.entry('devices.sensors.ambient-light')).toMatchObject({
        status: 'exact',
        observed: { available: false },
      });
      // Chromium's fake cameras: the profile's count, as a test double.
      expect(report.entry('devices.cameras')).toMatchObject({
        status: 'simulated',
        simulatedBy: 'full.mediaDevices: fake',
        observed: { count: 2 },
      });
      const warnings = report.toJSON().warnings.filter((w) => w.includes('device read-back'));
      expect(warnings).toEqual([]);
    },
    TIMEOUT,
  );
});

describe.skipIf(!E2E || !existsSync(DEVICELAB_CHROMIUM))(
  'e2e: launch() on the devicelab Chromium build (native GPU tier)',
  () => {
    /** A temporary composition of existing parts: the base Windows 11 profile with the inferred RTX 5080. */
    const profile = {
      id: 'e2e-win11-chromium-rtx5080',
      extends: 'example-win11-chromium-base',
      browser: { name: 'chromium', version: '159.0.8154.112' },
      gpu: { ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11' },
    } as const;
    const RENDERER = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 (0x00002C02) Direct3D11 vs_5_0 ps_5_0, D3D11)';

    it(
      'the page reads the RTX 5080 (0x2C02) as the WebGL unmasked renderer, and the report marks it exact with evidence',
      async () => {
        const launcher = new TrackingLauncher();
        const env = await launch(
          profile,
          options(DEVICELAB_CHROMIUM, launcher, { full: { build: 'devicelab-chromium' } }),
        );
        let view: PageView;
        try {
          expect(env.plan.gpu.tier).toBe('native');
          expect(env.plan.args.some((a) => a.startsWith('--envbuild-gpu-profile='))).toBe(true);
          view = await viewPage(env);
        } finally {
          await closeAndCheck(env, launcher);
        }
        const report = env.report();
        const doc = report.toJSON();

        expect(view.webgl?.unmaskedRenderer).toBe(RENDERER);
        expect(view.webgl?.unmaskedRenderer).toContain('0x00002C02');
        expect(view.webgl?.unmaskedVendor).toBe('Google Inc. (NVIDIA)');
        expect(view.locale).toBe('en-US');
        expect(view.timeZone).toBe('America/New_York');

        expectHonestStatuses(report);
        expect(doc.engine.browser.build).toBe('devicelab-chromium');
        expect(doc.engine.gpu.tier).toBe('native');
        expect(report.entry('gpu.webgl.unmaskedRenderer')).toMatchObject({
          requested: RENDERER,
          observed: RENDERER,
          expected: 'exact',
          status: 'exact',
          mechanism: 'native-hook',
          mechanismDetail: 'switch:--envbuild-gpu-profile',
          verifiedBy: ['probe'],
          basis: 'inferred',
          fidelity: 'predicted',
        });
        expect(report.entry('gpu.webgl.unmaskedVendor')).toMatchObject({ status: 'exact', basis: 'inferred' });
        // The capability groups are not read back field by field: planned exact, reported without evidence.
        for (const field of ['gpu.webgl', 'gpu.webgl2', 'gpu.webgpu', 'gpu.decisions']) {
          expect(report.entry(field), field).toMatchObject({
            expected: 'exact',
            status: 'approximate',
            reason: { code: 'no-evidence' },
          });
        }
        // The physical GPU is still the host's.
        expect(report.entry('gpu.ref')?.status).not.toBe('exact');
        expect(report.entry('browser.version')).toMatchObject({ status: 'exact', observed: 'Chrome/159.0.8154.112' });
      },
      TIMEOUT,
    );
  },
);

// ---------------------------------------------------------------------------------------------------------------
// GPU capture through a session (env.capture(): the capture kit in a page of the session, compared with the profile)
// ---------------------------------------------------------------------------------------------------------------

interface CaptureCheck {
  loadCheckContext(o?: Record<string, unknown>): { validate: ((c: unknown) => boolean) & { errors?: unknown } };
  checkCapture(c: unknown, ctx: unknown, o?: Record<string, unknown>): { verdict: string; checks: unknown[] };
}

/** Captures the session into a temporary folder (removed afterwards) and checks the file like a submission. */
async function captureAndCheck(env: Environment): Promise<SessionCaptureResult & { written: CaptureDocument }> {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-e2e-capture-'));
  try {
    const result = await env.capture({ out: path.join(outDir, 'capture.json') });
    const written = JSON.parse(await readFile(path.join(outDir, 'capture.json'), 'utf8')) as CaptureDocument;
    const kit = (await import(
      pathToFileURL(path.join(repoRoot, 'tools/collectors/gpu-dataset/check-capture.mjs')).href
    )) as CaptureCheck;
    const ctx = kit.loadCheckContext({ corpusDirs: [] });
    expect(ctx.validate(written), JSON.stringify(ctx.validate.errors)).toBe(true);
    const checked = kit.checkCapture(written, ctx, { file: path.join(outDir, 'capture.json') });
    expect(checked.verdict, JSON.stringify(checked.checks)).not.toBe('fail');
    // Privacy: no session root, user-data-dir, debugging transport, executable, machine or user name in the file.
    const text = JSON.stringify(written);
    for (const secret of [env.session?.sessionRoot ?? '', sessionsDir, os.hostname(), os.userInfo().username]) {
      if (secret.length > 2) expect(text.includes(secret), secret).toBe(false);
    }
    const switches = (written.metadata as { launch: { switches: string[] } }).launch.switches;
    expect(switches.filter((sw) => /^--(user-data-dir|remote-debugging)/.test(sw))).toEqual([]);
    return { ...result, written };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

/** Records every keydown/keyup the page receives in an input it focuses, and reads its layout map. */
const KEYBOARD_PAGE_SETUP = `(() => {
  const input = document.createElement('input');
  input.id = 'kb';
  document.body.append(input);
  window.__keys = [];
  for (const type of ['keydown', 'keyup']) {
    input.addEventListener(type, (e) => window.__keys.push({
      type, key: e.key, code: e.code, keyCode: e.keyCode, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey,
    }));
  }
  input.focus();
  return document.activeElement === input;
})()`;
const KEYBOARD_PAGE_READ = `(async () => ({
  value: document.getElementById('kb').value,
  keys: window.__keys,
  layoutMap: Object.fromEntries(await navigator.keyboard.getLayoutMap()),
  layoutMapSize: (await navigator.keyboard.getLayoutMap()).size,
  getKeyY: (await navigator.keyboard.getLayoutMap()).get('KeyY'),
}))()`;

interface KeyboardPageView {
  value: string;
  keys: { type: string; key: string; code: string; keyCode: number; shiftKey: boolean }[];
  layoutMap: Record<string, string>;
  layoutMapSize: number;
  getKeyY: string;
}

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: German keyboard layout on the installed Microsoft Edge', () => {
  it(
    'getLayoutMap() answers the de-DE map and page.keyboard types with QWERTZ key events, dead keys included',
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(PROFILE, options(EDGE, launcher, { overrides: { input: { keyboardLayout: 'de-DE' } } }));
      const text = 'zyÄ@é?';
      let view: KeyboardPageView;
      try {
        expect(env.plan.keyboard).toMatchObject({ layout: 'de-DE', dataOs: 'linux', layoutMapFrom: 'de-DE' });
        await viewPage(env);
        const page = await env.newPage(pageUrl);
        const cdp = env.session?.cdp;
        if (!cdp) throw new Error('no session');
        const evaluate = async <T>(expression: string) =>
          (
            await cdp.send<{ result: { value: T } }>(
              'Runtime.evaluate',
              { expression, returnByValue: true, awaitPromise: true },
              page.sessionId,
            )
          ).result.value;
        const deadline = Date.now() + 20_000;
        while (
          (await evaluate<string>('document.readyState')) !== 'complete' ||
          !(await evaluate<boolean>('!!document.body'))
        ) {
          if (Date.now() > deadline) throw new Error(`${pageUrl} did not load`);
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(await evaluate<boolean>(KEYBOARD_PAGE_SETUP)).toBe(true);
        const typed = await page.keyboard.type(text);
        expect(typed.inserted).toEqual([]);
        view = await evaluate<KeyboardPageView>(KEYBOARD_PAGE_READ);
      } finally {
        await closeAndCheck(env, launcher);
      }

      // What the page received: the characters, with the physical keys and key codes of a German keyboard.
      expect(view.value).toBe(text);
      const downs = view.keys
        .filter((k) => k.type === 'keydown' && k.key !== 'Shift' && k.key !== 'AltGraph')
        .map((k) => ({ key: k.key, code: k.code, keyCode: k.keyCode, shiftKey: k.shiftKey }));
      expect(downs).toEqual([
        { key: 'z', code: 'KeyY', keyCode: 90, shiftKey: false },
        { key: 'y', code: 'KeyZ', keyCode: 89, shiftKey: false },
        { key: 'Ä', code: 'Quote', keyCode: 222, shiftKey: true },
        { key: '@', code: 'KeyQ', keyCode: 81, shiftKey: false },
        { key: 'Dead', code: 'Equal', keyCode: 187, shiftKey: false },
        { key: 'é', code: 'KeyE', keyCode: 69, shiftKey: false },
        { key: '?', code: 'Minus', keyCode: 189, shiftKey: true },
      ]);
      expect(view.keys.filter((k) => k.key === 'Shift').map((k) => `${k.type}:${k.code}`)).toEqual([
        'keydown:ShiftLeft',
        'keyup:ShiftLeft',
        'keydown:ShiftLeft',
        'keyup:ShiftLeft',
      ]);
      expect(view.keys.filter((k) => k.key === 'AltGraph').map((k) => `${k.type}:${k.code}`)).toEqual([
        'keydown:AltRight',
        'keyup:AltRight',
      ]);
      // The page's layout map: the de-DE map the plan computed (QWERTZ, umlauts, dead keys as their accents).
      expect(view.layoutMap).toEqual(env.plan.keyboard?.layoutMap);
      expect(view.layoutMap).toMatchObject({ KeyY: 'z', KeyZ: 'y', Semicolon: 'ö', Minus: 'ß', Backquote: '^' });
      expect(view.layoutMapSize).toBe(Object.keys(view.layoutMap).length);
      expect(view.getKeyY).toBe('z');

      // The report: a page script with read-back evidence; approximate because the tables are XKB, not Windows.
      const report = env.report();
      expectHonestStatuses(report);
      const e = report.entry('input.keyboardLayout');
      expect(e).toMatchObject({
        requested: 'de-DE',
        mechanism: 'script-override',
        status: 'approximate',
        reason: { code: 'mechanism-limited' },
        verifiedBy: ['probe'],
      });
      const observed = e?.observed as { layoutMap: Record<string, string>; browserLayoutMap?: Record<string, string> };
      expect(observed.layoutMap).toEqual(env.plan.keyboard?.layoutMap);
      // The browser's own map (devicelab's isolated world) is the host OS user's layout, untouched by the script.
      expect(observed.browserLayoutMap?.KeyA).toBeTypeOf('string');
      expect(report.toJSON().warnings.filter((w) => w.includes('keyboard'))).toEqual([]);
    },
    TIMEOUT,
  );
});

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: GPU capture through a session on the installed Microsoft Edge', () => {
  it(
    `captures ${PROFILE} in the session, compares it with the profile, cites it without promoting overlay entries`,
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(PROFILE, options(EDGE, launcher));
      let result: Awaited<ReturnType<typeof captureAndCheck>>;
      try {
        expect(env.plan.gpu.tier).toBe('identity');
        result = await captureAndCheck(env);
      } finally {
        await closeAndCheck(env, launcher);
      }
      const { capture, compare, summary } = result;
      expect(capture.schemaVersion).toBe('0.2.1');
      expect(capture.metadata?.browser?.name).toBe('edge');
      expect((capture.metadata as { launch: { pageOrigin: string } }).launch.pageOrigin).toBe(
        'http-loopback-coop-coep',
      );
      expect(capture.browserCapture?.layers?.A?.webgl2?.unmaskedRenderer).toBeTypeOf('string');
      const c = compare?.captures[0];
      expect(c).toBeDefined();
      // A stock build: no profile switch; the host's GPU is what the page sees.
      expect(c?.preconditions.find((p) => p.check === 'profile-switch')?.ok).toBe(false);
      const report = env.report();
      expectHonestStatuses(report);
      const doc = report.toJSON();
      expect(doc.captures?.[0]?.compare?.verdict).toBe(c?.verdict);
      expect(doc.evidence.filter((r) => r.id.startsWith('ev_capture_')).length).toBe(summary.evidence.length);
      // The GPU values script sets the identity strings the page (and so the kit) reads: `reported`, with evidence.
      expect(report.entry('gpu.webgl.unmaskedRenderer')).toMatchObject({
        status: 'reported',
        verifiedBy: ['probe'],
      });
      expect(report.entry('gpu.webgl.unmaskedRenderer')?.observed).toBe(
        capture.browserCapture?.layers?.A?.webgl2?.unmaskedRenderer,
      );
      expect(summary.entries.filter((e) => e.from !== 'exact' && e.to === 'exact')).toEqual([]);
      // gpu.powerPreference no longer adds --force-high-performance-gpu on a host of unknown GPU count, so the
      // browser's workaround list has no force_high_performance_gpu the real device lacks.
      expect(env.plan.args).not.toContain('--force-high-performance-gpu');
      if (c?.sameModel) {
        expect(c.fields.find((f) => f.path === 'decisions.driverBugWorkarounds')?.status).toBe('match');
        // The kit's media answers (layer E) come through the GPU values script's video answers: they match the part,
        // HEVC encode included (the devicelab build answers its own HEVC encode support; see the suites below).
        for (const p of [
          'media.decodingInfo',
          'media.encodingInfo',
          'media.videoDecoderConfig',
          'media.videoEncoderConfig',
        ])
          expect(c.fields.find((f) => f.path === p)?.status, p).toBe('match');
        // The profile's card is the host's (the RTX 5070 Ti reference host): nothing gates the comparison.
        expect(compare?.aggregate.failingFields.map((f) => f.split('#')[1])).toEqual([]);
        expect(c.verdict).not.toBe('fail');
        expect(c.counts.match).toBeGreaterThan(140);
      } else {
        expect(c?.verdict).toBe('fail');
      }
    },
    TIMEOUT,
  );
});

describe.skipIf(!E2E || !existsSync(DEVICELAB_CHROMIUM))(
  'e2e: GPU capture through a session on the devicelab Chromium build (RTX 5080 profile)',
  () => {
    const profile = {
      id: 'e2e-win11-chromium-rtx5080',
      extends: 'example-win11-chromium-base',
      browser: { name: 'chromium', version: '159.0.8154.112' },
      gpu: { ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11' },
    } as const;

    it(
      'the capture shows the RTX 5080 identity and capabilities; groups whose fields all match become exact',
      async () => {
        const launcher = new TrackingLauncher();
        const env = await launch(
          profile,
          options(DEVICELAB_CHROMIUM, launcher, { full: { build: 'devicelab-chromium' } }),
        );
        let result: Awaited<ReturnType<typeof captureAndCheck>>;
        try {
          expect(env.plan.gpu.tier).toBe('native');
          result = await captureAndCheck(env);
        } finally {
          await closeAndCheck(env, launcher);
        }
        const { capture, compare, summary } = result;
        const md = capture.metadata as Record<string, Record<string, unknown>>;
        // The page and SystemInfo show the profile GPU (0x2C02); the host GPU comes from the native part.
        expect(capture.browserCapture?.layers?.A?.webgl2?.unmaskedRenderer).toContain('RTX 5080 (0x00002C02)');
        expect(md.gpu?.pciDevice).toBe('0x2c02');
        expect((md.host?.gpu as { source?: string } | undefined)?.source).toBe('native');
        expect(md.profile).toMatchObject({ switch: '--envbuild-gpu-profile', sha256Of: 'switch value' });
        const c = compare?.captures[0];
        expect(c?.preconditions.every((p) => p.ok)).toBe(true);
        const byPath = new Map(c?.fields.map((f) => [f.path, f.status]));
        for (const p of ['identity.webgl.unmaskedRenderer', 'identity.webgl.unmaskedVendor', 'identity.pci'])
          expect(byPath.get(p), p).toBe('match');
        // What the build does not take from the profile comes from supported mechanisms: the video answers from the
        // GPU values script (lowering the build's own HEVC hardware encode answers), the trees_in_viz feature status
        // from --disable-features=TreesInViz (the build's field trial testing config enables it).
        expect(env.plan.args).toContain('--disable-features=TreesInViz');
        expect(env.plan.gpu.overlay?.fields).toEqual([
          'gpu.video.decodingInfo',
          'gpu.video.encodingInfo',
          'gpu.video.videoDecoderConfig',
          'gpu.video.videoEncoderConfig',
        ]);
        for (const p of [
          'decisions.featureStatus',
          'media.decodingInfo',
          'media.encodingInfo',
          'media.videoDecoderConfig',
          'media.videoEncoderConfig',
        ])
          expect(byPath.get(p), p).toBe('match');
        expect(compare?.aggregate.failingFields ?? []).toEqual([]);

        const report = env.report();
        expectHonestStatuses(report);
        const effects = new Map(summary.entries.map((e) => [e.field, e]));
        for (const field of ['gpu.webgl', 'gpu.webgl2', 'gpu.webgpu', 'gpu.decisions']) {
          const effect = effects.get(field);
          expect(effect, field).toBeDefined();
          const entry = report.entry(field);
          if (effect?.matched === effect?.fields) {
            expect(entry, field).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
            expect(
              entry?.evidence?.some((id) => id.startsWith('ev_capture_')),
              field,
            ).toBe(true);
          } else {
            expect(entry?.status, field).toBe('approximate');
            expect(entry?.deviation, field).toMatch(/GPU capture/);
          }
        }
        expect(report.entry('gpu.webgl2')?.status).toBe('exact');
        expect(report.entry('gpu.decisions')?.status).toBe('exact');
        expect(report.entry('gpu.decisions.featureStatus.trees_in_viz')).toMatchObject({
          status: 'exact',
          observed: 'disabled_off',
          verifiedBy: ['probe'],
        });
        // The video answers: read back in the session (page against isolated world) and in the capture.
        for (const api of ['decodingInfo', 'encodingInfo', 'videoDecoderConfig', 'videoEncoderConfig']) {
          const e = report.entry(`gpu.video.${api}`);
          expect(e?.mechanism, api).toBe('script-override');
          expect(e?.verifiedBy, api).toEqual(['probe']);
          if (e?.status === 'approximate') expect(e.reason?.code, api).toBe('host-limited');
          else expect(e?.status, api).toBe('reported');
        }
        const enc = report.entry('gpu.video.videoEncoderConfig')?.observed as Record<string, unknown> | undefined;
        expect(enc?.['hevc:prefer-hardware']).toBe(false);
        expect(report.entry('gpu.webgl.unmaskedRenderer')).toMatchObject({ status: 'exact', basis: 'inferred' });
        expect(report.entry('gpu.ref')?.status).not.toBe('exact');
      },
      TIMEOUT,
    );
  },
);

describe.skipIf(!E2E || !existsSync(DEVICELAB_CHROMIUM))(
  'e2e: video answers lowered to the part on a browser that answers more (devicelab Chromium build, identity tier)',
  () => {
    // The build without `full.build`: a stock Chromium 159 to devicelab, so the identity tier and its GPU values
    // script. Its own HEVC encode answers are true; the RTX 5070 Ti part, measured on Edge, has them false. The
    // script asks the browser and lowers its answer (the native tier above installs the same video answers).
    const profile = {
      id: 'e2e-win11-chromium-rtx5070ti-identity',
      extends: 'example-win11-chromium-base',
      browser: { name: 'chromium', version: '159.0.8154.112' },
      gpu: { ref: 'gpu/nvidia-rtx-5070-ti', backend: 'd3d11' },
    } as const;

    it(
      'the page reads the part answers, the isolated world the build answers; the capture media fields match',
      async () => {
        const launcher = new TrackingLauncher();
        const env = await launch(profile, options(DEVICELAB_CHROMIUM, launcher));
        let result: Awaited<ReturnType<typeof captureAndCheck>>;
        try {
          expect(env.plan.gpu.tier).toBe('identity');
          expect(env.plan.gpu.overlay?.fields).toContain('gpu.video.videoEncoderConfig');
          // The same question in the page and in an isolated world (the browser's own answer, no script there).
          const page = await env.newPage(pageUrl);
          const cdp = env.session?.cdp;
          if (!cdp) throw new Error('no session');
          const { frameTree } = await cdp.send<{ frameTree: { frame: { id: string } } }>(
            'Page.getFrameTree',
            {},
            page.sessionId,
          );
          const { executionContextId } = await cdp.send<{ executionContextId: number }>(
            'Page.createIsolatedWorld',
            { frameId: frameTree.frame.id, worldName: 'devicelab-e2e-media' },
            page.sessionId,
          );
          const ask = `VideoEncoder.isConfigSupported({ codec: 'hvc1.1.6.L120.90', width: 1920, height: 1080, bitrate: 8e6, framerate: 30, hardwareAcceleration: 'prefer-hardware' }).then((r) => r.supported)`;
          const answer = async (contextId?: number) =>
            (
              await cdp.send<{ result: { value: boolean } }>(
                'Runtime.evaluate',
                { expression: ask, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) },
                page.sessionId,
              )
            ).result.value;
          expect(await answer(executionContextId), 'the build itself answers HEVC hardware encode').toBe(true);
          expect(await answer(), 'the page reads the part answer').toBe(false);
          result = await captureAndCheck(env);
        } finally {
          await closeAndCheck(env, launcher);
        }
        const report = env.report();
        expectHonestStatuses(report);
        const doc = report.toJSON();
        for (const api of ['decodingInfo', 'encodingInfo', 'videoDecoderConfig', 'videoEncoderConfig']) {
          const e = doc.entries[`gpu.video.${api}`];
          expect(e?.reason?.code, api).not.toBe('delegate-missing');
          expect(e?.verifiedBy, api).toEqual(['probe']);
          if (e?.status === 'approximate') expect(e.reason?.code, api).toBe('host-limited');
          else expect(e?.status, api).toBe('reported');
        }
        // HEVC encode: the part's false, whatever the build answers itself.
        const enc = doc.entries['gpu.video.videoEncoderConfig']?.observed as Record<string, unknown> | undefined;
        expect(enc?.['hevc:prefer-hardware']).toBe(false);
        const info = doc.entries['gpu.video.encodingInfo']?.observed as Record<string, { supported?: boolean }>;
        expect(info?.['webrtc:hevc@1080p30']?.supported).toBe(false);
        const c = result.compare?.captures[0];
        for (const p of ['media.encodingInfo', 'media.videoEncoderConfig'])
          expect(c?.fields.find((f) => f.path === p)?.status, p).toBe('match');
      },
      TIMEOUT,
    );
  },
);

/** Affinity masks of a process and its children (and their PIDs), read with PowerShell independently of the job helper. */
function treeAffinity(pid: number): { main: bigint; children: bigint[]; pids: number[] } {
  const script = [
    `$m = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'`,
    // A parent PID can be stale (its process exited and the PID was reused): children are created after the parent.
    `$c = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Where-Object { $_.CreationDate -ge $m.CreationDate } | ForEach-Object { $_.ProcessId })`,
    `'${pid} ' + (Get-Process -Id ${pid}).ProcessorAffinity.ToInt64()`,
    "foreach ($id in $c) { try { '' + $id + ' ' + (Get-Process -Id $id -ErrorAction Stop).ProcessorAffinity.ToInt64() } catch {} }",
  ].join('; ');
  const out = execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
  });
  const rows = out
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim().split(' '))
    .map(([p, m]) => ({ pid: Number(p), mask: BigInt(m as string) }));
  const [main, ...children] = rows;
  return { main: main?.mask as bigint, children: children.map((c) => c.mask), pids: children.map((c) => c.pid) };
}

/** Whether a process (not a child of this one) has exited within the time. */
async function exitedWithin(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe.skipIf(!E2E || !existsSync(EDGE) || process.platform !== 'win32')(
  'e2e: perf.apply puts the installed Edge into a Windows job object',
  () => {
    it(
      'Edge starts inside the job: every Chromium child inherits it; a process Windows starts outside it is reported',
      async () => {
        // No launcher of the test's own: the job helper starts the browser (suspended, inside the job), so the session
        // uses the container's launcher. The PID comes from the report.
        const env = await launch(
          PROFILE,
          options(EDGE, undefined, {
            perf: { apply: true },
            overrides: {
              cpu: { enforceCores: 2, hardwareConcurrency: 2 },
              memory: { enforceGB: 8 },
              performance: { cpuThrottle: 2 },
            },
          }),
        );
        let tree: { main: bigint; children: bigint[]; pids: number[] };
        let view: PageView;
        const pid = env.report().toJSON().performanceApplied?.pid as number;
        try {
          view = await viewPage(env);
          tree = treeAffinity(pid);
        } finally {
          await env.close();
        }
        // Every browser process exited and the session root (user-data-dir) is gone.
        for (const p of [pid, ...tree.pids]) expect(await exitedWithin(p, 15_000), `process ${p} exited`).toBe(true);
        expect(await readdir(sessionsDir)).toEqual([]);
        const report = env.report();
        const doc = report.toJSON();
        expect(view.title).toBe('devicelab e2e');
        expect(view.hardwareConcurrency).toBe(2);
        expect(doc.performanceApplied).toMatchObject({ requested: true, applied: true, killOnJobClose: false });
        expect(['job-list', 'suspended-assign'], json(doc.performanceApplied)).toContain(doc.performanceApplied?.via);
        // The membership check (the helper scans the tree every 250 ms, and once more before close): renderers, GPU,
        // utility and crashpad processes all inherit the job. The one exception seen on Windows 11 is Edge's
        // identity_helper.exe (a utility process with --service-sandbox-type=windows_package_identity, run with a
        // package identity): Windows creates it outside the job although its parent, the browser, is inside. Edge
        // starts it a few seconds into some sessions; when it does, every job limit must say so (approximate, named).
        const applied = doc.performanceApplied;
        const outside = applied?.check?.outside ?? [];
        expect(applied?.check?.processes).toBeGreaterThan(1);
        expect(
          outside.filter((p) => p.name !== 'identity_helper.exe'),
          json(applied),
        ).toEqual([]);
        if (outside.length === 0) {
          expect(applied?.results.map((r) => [r.limit, r.status])).toEqual([
            ['affinity', 'exact'],
            ['job-memory', 'exact'],
            ['cpu-rate', 'exact'],
          ]);
          expect(report.entry('performance.cores')).toMatchObject({ status: 'exact', evidence: ['ev_perf_affinity'] });
          expect(report.entry('memory.enforceGB')).toMatchObject({ status: 'exact', observed: 8 * 1024 ** 3 });
        } else {
          const named = outside.map((p) => `identity_helper.exe pid ${p.pid}`);
          for (const r of applied?.results ?? []) {
            expect(r.status, r.limit).toBe('approximate');
            expect(r.reason?.code, r.limit).toBe('readback-mismatch');
            for (const n of named) expect(r.reason?.detail, r.limit).toContain(n);
          }
          for (const field of ['performance.cores', 'memory.enforceGB']) {
            expect(report.entry(field), field).toMatchObject({
              status: 'approximate',
              reason: { code: 'readback-mismatch', detail: expect.stringContaining(named[0] as string) },
            });
          }
        }
        expectHonestStatuses(report);
        // Read independently of the helper: the main process and every child it started have the mask, except a
        // process the check reported outside the job.
        expect(tree.main).toBe(0x3n);
        expect(tree.children.length).toBeGreaterThan(0);
        const escaped = new Set(outside.map((p) => p.pid));
        expect(
          tree.pids.filter((p, i) => tree.children[i] !== 0x3n && !escaped.has(p)),
          json(applied),
        ).toEqual([]);
      },
      TIMEOUT,
    );
  },
);

/** A network lab scenario's server as a read-back target: what it offers (TLS versions, ALPN). */
function labTarget(server: LabServer, host: string, path = '/'): NetworkCheckTarget {
  const v = (t: string | undefined) => (t === 'TLSv1.3' ? '1.3' : t === 'TLSv1.2' ? '1.2' : undefined);
  const { tls } = server.scenario.server;
  const min = v(tls.minVersion);
  const max = v(tls.maxVersion);
  return {
    url: `https://${host}:${server.port}${path}`,
    label: `${server.scenario.id}${path === '/' ? '' : path}`,
    server: {
      tls: { ...(min ? { minVersion: min } : {}), ...(max ? { maxVersion: max } : {}) },
      alpn: [...tls.alpn],
    },
  };
}

/**
 * A minimal HTTP CONNECT proxy on 127.0.0.1: tunnels to `*.lab.test` go to 127.0.0.1, every other target is refused
 * (the browser's own background requests, such as Edge's service endpoints, never leave the machine through it).
 * Logs the targets it was asked for.
 */
async function startConnectProxy(): Promise<{ port: number; tunnels: string[]; close(): Promise<void> }> {
  const tunnels: string[] = [];
  const sockets = new Set<Socket>();
  const proxy = createServer((_req, res) => {
    res.writeHead(405);
    res.end();
  });
  proxy.on('connect', (req, client: Socket, head: Buffer) => {
    const target = req.url ?? '';
    tunnels.push(target);
    sockets.add(client);
    client.on('error', () => client.destroy());
    client.once('close', () => sockets.delete(client));
    const [host, portText] = target.split(':');
    if (!host?.endsWith('.lab.test')) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const port = Number(portText);
    const upstream = netConnect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('error', () => client.destroy());
    upstream.once('close', () => {
      sockets.delete(upstream);
      client.destroy();
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return {
    port: (proxy.address() as AddressInfo).port,
    tunnels,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        proxy.close(() => resolve());
      }),
  };
}

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: network profile on the installed Microsoft Edge (network lab)', () => {
  let pki: LabPki;
  const servers = new Map<string, LabServer>();
  let plain: Server;
  let plainPort = 0;
  const scenarios: Scenario[] = [alpnNegotiation, noAlpn, tls12Only, shapingCdpThrottle];
  const lab = (id: string) => servers.get(id) as LabServer;
  const hosts = {
    'alpn.lab.test': '127.0.0.1',
    'noalpn.lab.test': '127.0.0.1',
    't12.lab.test': '127.0.0.1',
    'throttle.lab.test': '127.0.0.1',
    'plain.lab.test': '127.0.0.1',
  };

  beforeAll(async () => {
    if (!E2E || !existsSync(EDGE)) return;
    pki = createLabPki();
    for (const sc of scenarios) servers.set(sc.id, await startLabServer(sc, pki));
    plain = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>plain</title>');
    });
    await new Promise<void>((resolve) => plain.listen(0, '127.0.0.1', resolve));
    plainPort = (plain.address() as AddressInfo).port;
  });
  afterAll(async () => {
    for (const s of servers.values()) await s.close();
    servers.clear();
    if (plain) await new Promise<void>((resolve) => plain.close(() => resolve()));
    pki?.dispose();
  });

  it(
    'TLS 1.2 maximum, HTTP/2 off, a DNS map and treat-as-secure: switches confirmed against netlab servers, marked exact',
    async () => {
      const launcher = new TrackingLauncher();
      const plainOrigin = `http://plain.lab.test:${plainPort}`;
      const env = await launch(
        PROFILE,
        options(EDGE, launcher, {
          overrides: {
            network: {
              tls: { maxVersion: '1.2' },
              protocols: { http2: false },
              dns: { map: hosts },
              trust: { treatAsSecure: [plainOrigin] },
            },
          },
        }),
      );
      let result: Awaited<ReturnType<Environment['verifyNetwork']>>;
      try {
        expect(env.plan.args).toEqual(
          expect.arrayContaining([
            '--ssl-version-max=tls1.2',
            '--disable-http2',
            `--unsafely-treat-insecure-origin-as-secure=${plainOrigin}`,
          ]),
        );
        result = await env.verifyNetwork(
          [
            // Server accepts TLS 1.2 and 1.3: the browser's maximum decides.
            labTarget(lab('no-alpn'), 'noalpn.lab.test'),
            // TLS 1.3-only server: no common version.
            labTarget(lab('alpn-negotiation'), 'alpn.lab.test'),
            // Server offers h2 then http/1.1: with HTTP/2 off the browser offers http/1.1 only.
            labTarget(lab('tls12-only'), 't12.lab.test'),
            { url: `${plainOrigin}/`, label: 'plain-http' },
          ],
          { ignoreCertificateErrors: true },
        );
      } finally {
        await closeAndCheck(env, launcher);
      }
      const observed = Object.fromEntries(result.observations.map((o) => [o.target, o.observed]));
      expect(observed['no-alpn']).toMatchObject({ ok: true, tlsVersion: 'TLS 1.2', protocol: 'http/1.1' });
      expect(observed['alpn-negotiation']).toMatchObject({ ok: false, netError: 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH' });
      expect(observed['tls12-only']).toMatchObject({ ok: true, tlsVersion: 'TLS 1.2', protocol: 'http/1.1' });
      expect(observed['plain-http']).toMatchObject({ ok: true, isSecureContext: true, remoteIPAddress: '127.0.0.1' });
      expect(lab('no-alpn').connections.some((c) => c.ok && c.tlsVersion === 'TLSv1.2')).toBe(true);
      expect(lab('tls12-only').requests.every((r) => r.httpVersion === '1.1')).toBe(true);

      const report = env.report();
      expectHonestStatuses(report);
      for (const field of [
        'network.tls.maxVersion',
        'network.protocols.http2',
        'network.dns.map',
        'network.trust.treatAsSecure',
      ]) {
        expect(report.entry(field), `${field} ${json(report.entry(field))}`).toMatchObject({
          status: 'exact',
          verifiedBy: ['netlab'],
        });
      }
      expect(report.entry('network.tls.maxVersion')?.evidence).toHaveLength(2);
      const doc = report.toJSON();
      expect(doc.evidence.filter((r) => r.kind === 'netlab').every((r) => r.match)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    'TLS 1.3 minimum, the 3g shaping preset and a proxy: CDP shaping and proxy read back against netlab servers',
    async () => {
      const launcher = new TrackingLauncher();
      const proxy = await startConnectProxy();
      let result: Awaited<ReturnType<Environment['verifyNetwork']>>;
      let env: Environment | undefined;
      try {
        env = await launch(
          PROFILE,
          options(EDGE, launcher, {
            overrides: {
              network: {
                tls: { minVersion: '1.3' },
                shaping: { preset: '3g' },
                dns: { map: hosts },
                proxy: { server: `http://127.0.0.1:${proxy.port}`, bypass: ['throttle.lab.test', 'alpn.lab.test'] },
              },
            },
          }),
        );
        expect(env.plan.args).toContain('--ssl-version-min=tls1.3');
        expect(env.plan.cdp.find((c) => c.method === 'Network.emulateNetworkConditions')?.params).toMatchObject({
          latency: 300,
          downloadThroughput: 200_000,
        });
        result = await env.verifyNetwork(
          [
            // TLS 1.2-only server, reached through the proxy: no common version.
            labTarget(lab('tls12-only'), 't12.lab.test'),
            // TLS 1.3 with h2, direct (bypass list): negotiates; 256 KiB under the 3g link.
            labTarget(lab('shaping-cdp-throttle'), 'throttle.lab.test', '/256k'),
            // No ALPN, TLS 1.2-1.3, through the proxy: TLS 1.3 on the tunnel.
            labTarget(lab('no-alpn'), 'noalpn.lab.test'),
          ],
          { ignoreCertificateErrors: true, timeoutMs: 30_000 },
        );
      } finally {
        if (env) await closeAndCheck(env, launcher);
        await proxy.close();
      }
      const observed = Object.fromEntries(result.observations.map((o) => [o.target, o.observed]));
      expect(observed['tls12-only']).toMatchObject({ ok: false, netError: 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH' });
      expect(observed['shaping-cdp-throttle/256k']).toMatchObject({ ok: true, tlsVersion: 'TLS 1.3', protocol: 'h2' });
      expect(observed['no-alpn']).toMatchObject({ ok: true, tlsVersion: 'TLS 1.3', remotePort: proxy.port });
      // The proxy saw the proxied names only; the bypassed one went direct.
      expect(proxy.tunnels.some((t) => t.startsWith('t12.lab.test:'))).toBe(true);
      expect(proxy.tunnels.some((t) => t.startsWith('noalpn.lab.test:'))).toBe(true);
      expect(proxy.tunnels.some((t) => t.startsWith('throttle.lab.test:'))).toBe(false);

      const report = (env as Environment).report();
      expectHonestStatuses(report);
      expect(report.entry('network.tls.minVersion')).toMatchObject({ status: 'exact', verifiedBy: ['netlab'] });
      expect(report.entry('network.proxy')).toMatchObject({ status: 'exact', verifiedBy: ['netlab'] });
      // Request-level CDP emulation stands in for packet shaping: approximate by mechanism, with matching read-back.
      const shaping = report.entry('network.shaping');
      expect(shaping, json(shaping)).toMatchObject({
        status: 'approximate',
        reason: { code: 'mechanism-limited' },
        verifiedBy: ['netlab'],
      });
      const shapingEvidence = report.toJSON().evidence.filter((r) => r.subject === 'network.shaping');
      expect(shapingEvidence.length, json(shapingEvidence)).toBeGreaterThan(0);
      expect(
        shapingEvidence.every((r) => r.match),
        json(shapingEvidence),
      ).toBe(true);
    },
    TIMEOUT,
  );
});

/** The test repository plus one gamepad part (the profiles repository has no gamepad parts yet). */
const TEST_GAMEPAD = 'gamepad/test-xbox-series';
const TEST_GAMEPAD_ID = 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)';
async function repositoryWithTestGamepad() {
  const base = await repositoryWithTestCameras();
  const part = parsePart({
    kind: 'gamepad',
    id: TEST_GAMEPAD.slice('gamepad/'.length),
    version: 1,
    data: { label: 'Xbox Wireless Controller', vendorId: '0x045e', productId: '0x0b13' },
  });
  return {
    ...base,
    getPart: async (ref: string) => (ref === TEST_GAMEPAD ? part : base.getPart(ref)),
    listParts: (kind?: Parameters<typeof base.listParts>[0]) => [
      ...base.listParts(kind),
      ...(kind === undefined || kind === 'gamepad' ? [TEST_GAMEPAD] : []),
    ],
  };
}

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: battery and gamepads on the installed Microsoft Edge', () => {
  it(
    'the page reads the profile battery and gamepad, env.update() changes the battery in the open page with its events',
    async () => {
      const launcher = new TrackingLauncher();
      const env = await launch(
        PROFILE,
        options(EDGE, launcher, {
          repository: await repositoryWithTestGamepad(),
          overrides: {
            devices: { battery: { level: 0.42, charging: false, dischargingTime: 5400 }, gamepads: [TEST_GAMEPAD] },
          } as ProfileLayer,
        }),
      );
      type Battery = { level: number; charging: boolean; chargingTime: unknown; dischargingTime: unknown };
      let before: {
        battery: Battery;
        same: boolean;
        pads: { index: number; id: string; mapping: string; buttons: number; axes: number; connected: boolean }[];
        slots: number;
        rumble: string;
      };
      let after: { battery: Battery; events: string[]; newPage: Battery };
      let record: Awaited<ReturnType<Environment['update']>>;
      let launchEntries: Record<string, unknown>;
      try {
        launchEntries = {
          battery: env.report().entry('devices.battery'),
          gamepads: env.report().entry('devices.gamepads'),
        };
        const page = await env.newPage(pageUrl);
        const evaluate = await pageEvaluator(env, page);
        // The page's own reads and listeners, in its main world: what an application under test observes.
        before = await evaluate(`(async () => {
          const time = (v) => (v === Infinity ? 'Infinity' : v);
          const read = (m) => ({ level: m.level, charging: m.charging, chargingTime: time(m.chargingTime), dischargingTime: time(m.dischargingTime) });
          const p = navigator.getBattery();
          const m = await p;
          window.__events = [];
          for (const t of ['chargingchange', 'chargingtimechange', 'dischargingtimechange', 'levelchange'])
            m.addEventListener(t, () => __events.push(t + ' ' + m.level + ' ' + m.charging));
          m.onlevelchange = () => __events.push('onlevelchange ' + m.level);
          const list = navigator.getGamepads();
          const pads = Array.from(list).filter(Boolean).map((g) => ({ index: g.index, id: g.id, mapping: g.mapping, buttons: g.buttons.length, axes: g.axes.length, connected: g.connected }));
          const rumble = await list[0].vibrationActuator.playEffect('dual-rumble', { duration: 50, strongMagnitude: 0.5, weakMagnitude: 0.5 });
          return { battery: read(m), same: p === navigator.getBattery(), pads, slots: list.length, rumble };
        })()`);
        record = await env.update({ devices: { battery: { level: 0.15, dischargingTime: 1800 } } } as ProfileLayer);
        const newPage = await env.newPage(pageUrl);
        const evaluateNew = await pageEvaluator(env, newPage);
        const readBattery = `(async () => { const m = await navigator.getBattery(); const t = (v) => (v === Infinity ? 'Infinity' : v);
          return { level: m.level, charging: m.charging, chargingTime: t(m.chargingTime), dischargingTime: t(m.dischargingTime) }; })()`;
        after = {
          battery: await evaluate<Battery>(readBattery),
          events: await evaluate<string[]>('[...__events]'),
          newPage: await evaluateNew<Battery>(readBattery),
        };
      } finally {
        await closeAndCheck(env, launcher);
      }

      // The open page: the profile battery and pad, then the new battery with the events a real battery change fires.
      expect(before.battery).toEqual({ level: 0.42, charging: false, chargingTime: 'Infinity', dischargingTime: 5400 });
      expect(before.same).toBe(true);
      // As many slots as the browser's own getGamepads() has (read in devicelab's isolated world).
      const browserSlots = (launchEntries.gamepads as { observed?: { browserGamepads?: { slots?: number } } }).observed
        ?.browserGamepads?.slots;
      console.log('getGamepads() slots: page', before.slots, 'browser', browserSlots);
      expect(before.slots).toBe(browserSlots);
      expect(before.pads).toEqual([
        { index: 0, id: TEST_GAMEPAD_ID, mapping: 'standard', buttons: 17, axes: 4, connected: true },
      ]);
      expect(before.rumble).toBe('complete');
      const changed = { level: 0.15, charging: false, chargingTime: 'Infinity', dischargingTime: 1800 };
      expect(after.battery).toEqual(changed);
      expect(after.newPage).toEqual(changed);
      expect(after.events).toEqual([
        'dischargingtimechange 0.15 false',
        'levelchange 0.15 false',
        'onlevelchange 0.15',
      ]);

      // The report: page-script values are reported (never exact), read back in the page with evidence.
      const report = env.report();
      expectHonestStatuses(report);
      expect(launchEntries.battery).toMatchObject({
        status: 'reported',
        mechanism: 'script-override',
        verifiedBy: ['probe'],
        observed: { battery: { level: 0.42, charging: false, chargingTime: 'Infinity', dischargingTime: 5400 } },
      });
      expect(launchEntries.gamepads).toMatchObject({
        status: 'reported',
        mechanism: 'script-override',
        verifiedBy: ['probe'],
        observed: { gamepads: { pads: [{ index: 0, id: TEST_GAMEPAD_ID, playEffect: 'complete' }] } },
      });
      expect(report.entry('devices.battery')).toMatchObject({
        status: 'reported',
        verifiedBy: ['probe'],
        observed: { battery: changed },
      });
      expect(record.entries).toEqual(['devices.battery']);
      expect(record.mechanisms).toEqual(['cdp:Page.addScriptToEvaluateOnNewDocument']);
      expect(record.evidence?.length).toBeGreaterThan(0);
      expect((report.toJSON().warnings ?? []).filter((w) => /runtime update|device API/.test(w))).toEqual([]);
      console.log(
        'battery and gamepads on Edge:',
        JSON.stringify({
          page: { before, after },
          entries: {
            launch: launchEntries,
            battery: report.entry('devices.battery'),
          },
          update: { entries: record.entries, mechanisms: record.mechanisms, targets: record.targets },
        }),
      );
    },
    TIMEOUT,
  );
});
