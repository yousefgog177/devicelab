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
 * `DEVICELAB_E2E_HEADED=1` opens visible windows instead of headless ones.
 *
 * Every launch uses a fresh temporary session root (which holds the user-data-dir); the test checks that it is gone
 * after `close()` and that the browser process exited. Nothing machine-specific is written to a file or snapshot.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type BrowserLauncher, type BrowserProcess, nodeLauncher } from '@devicelab/full';
import { powershellPath } from '@devicelab/perf';
import type { EvidenceRecord } from '@devicelab/schema';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Environment, type FullLaunchOptions, launch, type Report } from '../src/index.js';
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

function options(executablePath: string, launcher: TrackingLauncher, extra: FullLaunchOptions = {}): FullLaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    executablePath,
    headless: HEADLESS,
    timeout: 30_000,
    ...extra,
    full: { sessionsDir, ...extra.full },
    hooks: { launcher, ...extra.hooks },
  };
}

/** Opens the local page through the environment and reads what the page itself sees once it has loaded. */
async function viewPage(env: Environment): Promise<PageView> {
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
  while ((await evaluate<string>('location.href + " " + document.readyState')) !== `${pageUrl} complete`) {
    if (Date.now() > deadline) throw new Error(`${pageUrl} did not load`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return evaluate<PageView>(PAGE_PROBE);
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
      // The stock build cannot report the profile GPU at the source: the identity strings are overlay-only, and the
      // overlay is not part of this session.
      expect(report.entry('gpu.webgl.unmaskedRenderer')).toMatchObject({
        expected: 'reported',
        status: 'unsupported',
        reason: { code: 'delegate-missing' },
      });
      expect(doc.engine.browser.build).toBe('stock');
      expect(doc.phase).toBe('session');
      expect(doc.session.endedAt).toBeTypeOf('string');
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
                'ambient-light': { available: true, readings: { illuminance: 300 } },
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
      expect(report.entry('devices.sensors.ambient-light')).toMatchObject({
        status: 'unsupported',
        reason: { code: 'no-mechanism' },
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

/** Affinity masks of a process and its children, read with PowerShell independently of the job helper. */
function treeAffinity(pid: number): { main: bigint; children: bigint[] } {
  const script = [
    `$c = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | ForEach-Object { $_.ProcessId })`,
    `(Get-Process -Id ${pid}).ProcessorAffinity.ToInt64()`,
    'foreach ($id in $c) { try { (Get-Process -Id $id -ErrorAction Stop).ProcessorAffinity.ToInt64() } catch {} }',
  ].join('; ');
  const out = execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
  });
  const [main, ...children] = out
    .trim()
    .split(/\r?\n/)
    .map((l) => BigInt(l.trim()));
  return { main: main as bigint, children };
}

describe.skipIf(!E2E || !existsSync(EDGE) || process.platform !== 'win32')(
  'e2e: perf.apply puts the installed Edge into a Windows job object',
  () => {
    it(
      'affinity, job memory and the CPU rate cap are read back exact; the browser children inherit the affinity',
      async () => {
        const launcher = new TrackingLauncher();
        const env = await launch(
          PROFILE,
          options(EDGE, launcher, {
            perf: { apply: true },
            overrides: {
              cpu: { enforceCores: 2, hardwareConcurrency: 2 },
              memory: { enforceGB: 8 },
              performance: { cpuThrottle: 2 },
            },
          }),
        );
        let tree: { main: bigint; children: bigint[] };
        let view: PageView;
        try {
          view = await viewPage(env);
          const pid = launcher.processes[0]?.pid as number;
          tree = treeAffinity(pid);
        } finally {
          await closeAndCheck(env, launcher);
        }
        const report = env.report();
        const doc = report.toJSON();
        expect(view.title).toBe('devicelab e2e');
        expect(view.hardwareConcurrency).toBe(2);
        expect(doc.performanceApplied).toMatchObject({ requested: true, applied: true, killOnJobClose: false });
        expect(doc.performanceApplied?.results.map((r) => [r.limit, r.status])).toEqual([
          ['affinity', 'exact'],
          ['job-memory', 'exact'],
          ['cpu-rate', 'exact'],
        ]);
        expect(report.entry('performance.cores')).toMatchObject({ status: 'exact', evidence: ['ev_perf_affinity'] });
        expect(report.entry('memory.enforceGB')).toMatchObject({ status: 'exact', observed: 8 * 1024 ** 3 });
        expectHonestStatuses(report);
        // Read independently of the helper, after it exited: the main process and every child it started have the mask.
        expect(tree.main).toBe(0x3n);
        expect(tree.children.length).toBeGreaterThan(0);
        expect(
          tree.children.map((m) => `0x${m.toString(16)}`),
          json(doc.performanceApplied),
        ).toEqual(tree.children.map(() => '0x3'));
      },
      TIMEOUT,
    );
  },
);
