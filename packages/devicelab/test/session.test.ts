/**
 * Real-launch path of `launch()` through @devicelab/full's session lifecycle, with a fake browser process speaking CDP.
 * No browser is started and nothing is downloaded.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { InstalledBrowser } from '@devicelab/full';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DeviceLabError, type FullLaunchOptions, launch } from '../src/index.js';
import { FakeLauncher } from './fake-browser.js';

/** An absolute path on every platform (config resolves a relative executable path against the working directory). */
const FAKE_EDGE = path.resolve('/fake/msedge.exe');

import {
  BASE_PROFILE,
  cleanEnv,
  PROFILE,
  repoRoot,
  repositoryWithTestCameras,
  rtxHost,
  TEST_CAMERAS,
  tempDir,
} from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** Options for a session on the fake browser, with an empty browser cache and session roots under the temp dir. */
function sessionOptions(launcher: FakeLauncher, extra: FullLaunchOptions = {}): FullLaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    host: rtxHost,
    timeout: 2000,
    full: { sessionsDir: path.join(dir, 'sessions'), browsersPath: path.join(dir, 'cache') },
    hooks: { launcher, detect: async () => [] },
    ...extra,
  };
}

describe('launch() with a browser (fake process and CDP)', () => {
  it('starts the session through @devicelab/full, applies the profile, reads back and reports', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    const env = await launch(PROFILE, sessionOptions(launcher, { executablePath: FAKE_EDGE }));
    const browser = launcher.launched[0];
    if (!browser) throw new Error('not launched');

    expect(env.dryRun).toBe(false);
    expect(env.id).toBeTypeOf('string');
    expect(env.session?.sessionRoot.startsWith(path.join(dir, 'sessions'))).toBe(true);
    expect(browser.spec.executable).toBe(FAKE_EDGE);
    expect(browser.spec.args).toContain('--use-angle=d3d11');
    expect(browser.spec.args).toContain('--headless'); // full.headless defaults to true
    // A configured executable is a local install in the plan
    expect(env.plan.browser.source).toBe('local-install');

    const page = await env.newPage();
    expect(page.sessionId).toMatch(/^S\d+$/);
    expect(env.session?.pageSessions.has(page.sessionId)).toBe(true);

    const report = env.report();
    expect(report.phase).toBe('session');
    const doc = report.toJSON();
    expect(doc.session.id).toBe(env.id);
    expect(doc.engine.browser).toMatchObject({ product: 'Edg/159.0.4402.72', executablePath: FAKE_EDGE });
    expect(doc.warnings.some((w) => w.includes('configured executable'))).toBe(true);
    expect(report.entry('browser.version')).toMatchObject({ verifiedBy: ['probe'], observed: 'Edg/159.0.4402.72' });
    expect(report.entry('timezone')).toMatchObject({
      verifiedBy: ['probe'],
      status: 'exact',
      basis: 'authored',
      fidelity: 'exact',
      evidence: [expect.stringMatching(/^ev_session_\d+$/)],
    });
    expect(doc.evidence.map((x) => x.id)).toContain(report.entry('timezone')?.evidence?.[0]);
    const parsed = AppliedReport.safeParse(doc);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);

    const root = env.session?.sessionRoot as string;
    expect(await exists(root)).toBe(true);
    const final = await env.close();
    expect(final.toJSON().session.endedAt).toBeTypeOf('string');
    expect(await env.close()).toBe(final);
    expect(await exists(root)).toBe(false);
    expect(browser.received.some((m) => m.method === 'Browser.close')).toBe(true);
  });

  it('verifyNetwork records netlab evidence in the report; a navigation without an outcome is a mismatch', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, { executablePath: FAKE_EDGE, overrides: { network: { protocols: { http2: false } } } }),
    );
    try {
      expect(env.plan.args).toContain('--disable-http2');
      // The fake browser answers Page.navigate but never loads the page: the read-back sees no outcome.
      const result = await env.verifyNetwork(
        [{ url: 'https://alpn.lab.test:1/', label: 'alpn', server: { alpn: ['h2', 'http/1.1'] } }],
        { timeoutMs: 200 },
      );
      expect(result.observations[0]?.observed).toMatchObject({ ok: false, netError: 'TIMEOUT' });
      const e = env.report().entry('network.protocols.http2');
      expect(e).toMatchObject({
        status: 'approximate',
        verifiedBy: ['netlab'],
        reason: { code: 'readback-mismatch' },
      });
      expect(e?.deviation).toMatch(/^alpn: observed "TIMEOUT"/);
      const doc = env.report().toJSON();
      expect(doc.evidence.find((r) => r.id === e?.evidence?.[0])).toMatchObject({ kind: 'netlab', match: false });
      const parsed = AppliedReport.safeParse(doc);
      expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    } finally {
      await env.close();
    }
    await expect(env.verifyNetwork([])).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
    const dry = await launch(PROFILE, { ...sessionOptions(launcher), dryRun: true });
    await expect(dry.verifyNetwork([])).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });

  it('records a read-back mismatch as approximate', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72', probeOverride: { timeZone: 'UTC' } });
    const env = await launch(PROFILE, sessionOptions(launcher, { executablePath: FAKE_EDGE }));
    try {
      expect(env.report().entry('timezone')).toMatchObject({
        status: 'approximate',
        observed: 'UTC',
        reason: { code: 'readback-mismatch' },
      });
    } finally {
      await env.close();
    }
  });

  it('uses a local install of exactly the pinned version when the cache does not have it', async () => {
    const launcher = new FakeLauncher();
    const planned = await launch(PROFILE, { ...sessionOptions(launcher), dryRun: true });
    const local: InstalledBrowser = {
      name: 'edge',
      channel: 'stable',
      executablePath: 'C:\\fake\\Edge\\msedge.exe',
      version: planned.plan.browser.version,
      engineVersion: planned.plan.browser.version,
      versionSource: 'pe-version-resource',
    };
    const env = await launch(PROFILE, sessionOptions(launcher, { hooks: { launcher, detect: async () => [local] } }));
    try {
      expect(launcher.launched[0]?.spec.executable).toBe(local.executablePath);
      expect(
        env
          .report()
          .toJSON()
          .warnings.some((w) => w.includes('local-install executable')),
      ).toBe(true);
    } finally {
      await env.close();
    }
  });

  it('falls back to an installed Edge of the pinned major when the exact pin is not installed', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78' });
    const planned = await launch(PROFILE, { ...sessionOptions(launcher), dryRun: true });
    expect(planned.plan.browser.version).toBe('159.0.4402.72');
    const installed = (version: string, channel: InstalledBrowser['channel'], dirName: string): InstalledBrowser => ({
      name: 'edge',
      channel,
      executablePath: `C:\\fake\\${dirName}\\msedge.exe`,
      version,
      engineVersion: version,
      chromiumMajor: 159,
      versionSource: 'pe-version-resource',
    });
    const detect = async () => [
      installed('158.0.4300.1', 'stable', 'Edge158'),
      installed('159.0.4402.90', 'beta', 'Edge Beta'),
      installed('159.0.4402.78', 'stable', 'Edge'),
    ];
    const env = await launch(PROFILE, sessionOptions(launcher, { hooks: { launcher, detect } }));
    try {
      // Same channel first (stable 159.0.4402.78), not the newer beta and not another major.
      expect(launcher.launched[0]?.spec.executable).toBe('C:\\fake\\Edge\\msedge.exe');
      expect(env.plan.browser).toMatchObject({ source: 'local-install', version: '159.0.4402.72' });
      const report = env.report();
      expect(report.entry('browser.version')).toMatchObject({
        status: 'approximate',
        reason: { code: 'version-mismatch' },
        observed: 'Edg/159.0.4402.78',
      });
      // Another build of the same major keeps the browser's own user agent (as for an explicit executablePath).
      expect(env.plan.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
      expect(report.entry('browser.userAgent')).toMatchObject({ reason: { code: 'version-mismatch' } });
      expect(
        report.toJSON().warnings.some((w) => w.includes('the installed 159.0.4402.78 of the same release line')),
      ).toBe(true);
    } finally {
      await env.close();
    }
  });

  it('falls back to an installed Brave of the same major.minor (1.101.68 for 1.101.67)', async () => {
    const BRAVE = 'win11-26200-brave-rtx5070ti-1440p';
    const launcher = new FakeLauncher({ product: 'Chrome/159.0.8154.113' });
    const brave: InstalledBrowser = {
      name: 'brave',
      channel: 'stable',
      executablePath: 'C:\\fake\\Brave\\brave.exe',
      version: '1.101.68',
      engineVersion: '159.1.101.68',
      chromiumMajor: 159,
      versionSource: 'version-directory',
    };
    const env = await launch(BRAVE, sessionOptions(launcher, { hooks: { launcher, detect: async () => [brave] } }));
    try {
      expect(launcher.launched[0]?.spec.executable).toBe(brave.executablePath);
      expect(env.plan.browser).toMatchObject({ name: 'brave', version: '1.101.67', runningVersion: '1.101.68' });
      expect(env.report().entry('browser.version')).toMatchObject({
        status: 'approximate',
        reason: { code: 'version-mismatch' },
      });
    } finally {
      await env.close();
    }
    // Another Brave minor (another Chromium major) is not a stand-in.
    const other = { ...brave, version: '1.102.3', engineVersion: '160.1.102.3', chromiumMajor: 160 };
    const e = (await launch(
      BRAVE,
      sessionOptions(launcher, { hooks: { launcher, detect: async () => [other] } }),
    ).catch((x: unknown) => x)) as DeviceLabError;
    expect(e.code).toBe('EB_COMPONENT_MISSING');
    expect(e.message).toContain('installed: brave 1.102.3 (stable)');
  });

  it('throws EB_COMPONENT_MISSING (no download) when the pinned browser is neither cached nor installed', async () => {
    const launcher = new FakeLauncher();
    const other: InstalledBrowser = {
      name: 'edge',
      channel: 'stable',
      executablePath: 'C:\\fake\\Edge\\msedge.exe',
      version: '1.0.0.0',
      versionSource: 'pe-version-resource',
    };
    const e = (await launch(
      PROFILE,
      sessionOptions(launcher, { hooks: { launcher, detect: async () => [other] } }),
    ).catch((x: unknown) => x)) as DeviceLabError;
    expect(e.code).toBe('EB_COMPONENT_MISSING');
    expect(e.details.localInstalls).toEqual(['edge 1.0.0.0 (stable) at C:\\fake\\Edge\\msedge.exe']);
    expect(e.message).toContain('installed: edge 1.0.0.0 (stable)');
    expect(e.details.fix).toMatch(/executablePath/);
    expect(launcher.launched).toHaveLength(0);
    expect(await readdir(dir)).not.toContain('sessions');
  });

  it('closes the session when the signal aborts', async () => {
    const launcher = new FakeLauncher();
    const c = new AbortController();
    const env = await launch(PROFILE, sessionOptions(launcher, { executablePath: FAKE_EDGE, signal: c.signal }));
    const root = env.session?.sessionRoot as string;
    c.abort();
    await env.close();
    expect(await exists(root)).toBe(false);
  });

  it('await using closes the environment', async () => {
    const launcher = new FakeLauncher();
    let root = '';
    {
      await using env = await launch(PROFILE, sessionOptions(launcher, { executablePath: FAKE_EDGE }));
      root = env.session?.sessionRoot as string;
      expect(await exists(root)).toBe(true);
    }
    expect(await exists(root)).toBe(false);
  });

  it('a German keyboard layout: getLayoutMap() read back, and page.keyboard types with the layout key events', async () => {
    const launcher = new FakeLauncher();
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, { executablePath: FAKE_EDGE, overrides: { input: { keyboardLayout: 'de-DE' } } }),
    );
    try {
      expect(env.plan.keyboard).toMatchObject({ layout: 'de-DE', dataOs: 'linux' });
      const page = await env.newPage();
      const typed = await page.keyboard.type('zä');
      expect(typed.steps.map((s) => (s.kind === 'key' ? s.strokes.map((k) => k.code) : []))).toEqual([
        ['KeyY'],
        ['Quote'],
      ]);
      const keys = (launcher.launched[0]?.received ?? [])
        .filter((m) => m.sessionId === page.sessionId && m.method === 'Input.dispatchKeyEvent')
        .map((m) => `${m.params.type}:${m.params.key}:${m.params.code}`);
      expect(keys).toEqual(['keyDown:z:KeyY', 'keyUp:z:KeyY', 'keyDown:ä:Quote', 'keyUp:ä:Quote']);
    } finally {
      await env.close();
    }
    // A Windows profile with the XKB tables: approximate (mechanism-limited), with matching read-back evidence.
    const e = env.report().entry('input.keyboardLayout');
    expect(e).toMatchObject({
      requested: 'de-DE',
      mechanism: 'script-override',
      status: 'approximate',
      reason: { code: 'mechanism-limited' },
      verifiedBy: ['probe'],
    });
    expect((e?.observed as { layoutMap?: Record<string, string> } | undefined)?.layoutMap?.KeyY).toBe('z');
  });
});

describe('launch() and the browser that actually runs', () => {
  const RTX5080_RENDERER = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 (0x00002C02) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  const nativeProfile = {
    id: 'test-native-rtx5080',
    extends: 'example-win11-chromium-base',
    browser: { name: 'chromium', version: '159.0.8154.112' },
    gpu: { ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11' },
  } as const;

  it('full.build devicelab-chromium: native GPU tier, the WebGL identity read back, build in the report', async () => {
    const launcher = new FakeLauncher({
      product: 'Chrome/159.0.8154.112',
      probeOverride: {
        webgl: {
          vendor: 'WebKit',
          renderer: 'WebKit WebGL',
          unmaskedVendor: 'Google Inc. (NVIDIA)',
          unmaskedRenderer: RTX5080_RENDERER,
        },
      },
    });
    const env = await launch(
      nativeProfile,
      sessionOptions(launcher, {
        host: { os: 'windows', arch: 'x64' },
        executablePath: 'C:\\fake\\devicelab\\chrome.exe',
        full: {
          sessionsDir: path.join(dir, 'sessions'),
          browsersPath: path.join(dir, 'cache'),
          build: 'devicelab-chromium',
        },
        hooks: { launcher, detect: async () => [], executableVersion: async () => '159.0.8154.112' },
      }),
    );
    try {
      expect(env.plan.gpu.tier).toBe('native');
      expect(launcher.launched[0]?.spec.args.some((a) => a.startsWith('--envbuild-gpu-profile='))).toBe(true);
      const r = env.report();
      expect(r.toJSON().engine.browser.build).toBe('devicelab-chromium');
      expect(r.toJSON().config.sources['full.build']).toBe('launch-option');
      expect(r.entry('gpu.webgl.unmaskedRenderer')).toMatchObject({
        status: 'exact',
        observed: RTX5080_RENDERER,
        mechanism: 'native-hook',
        basis: 'inferred',
        fidelity: 'predicted',
      });
      // Same browser and version: the build reports its own user agent.
      expect(env.plan.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
    } finally {
      await env.close();
    }
  });

  it('a dry run with full.build plans the native tier without a browser', async () => {
    const env = await launch(nativeProfile, {
      cwd: repoRoot,
      env: cleanEnv({ DEVICELAB_BUILD: 'devicelab-chromium' }),
      config: false,
      dryRun: true,
    });
    expect(env.plan.gpu.tier).toBe('native');
    expect(env.report().toJSON().engine.browser.build).toBe('devicelab-chromium');
    expect(env.config.sources['full.build']).toBe('env');
  });

  it('full.mediaDevices fake (env or option) plans Chromium fake devices, reported simulated', async () => {
    const profile = {
      id: 'test-fake-media',
      extends: BASE_PROFILE,
      devices: { cameras: [TEST_CAMERAS[0]] },
    };
    const repository = await repositoryWithTestCameras();
    const fromEnv = await launch(profile, {
      cwd: repoRoot,
      env: cleanEnv({ DEVICELAB_MEDIA_DEVICES: 'fake' }),
      config: false,
      dryRun: true,
      repository,
    });
    expect(fromEnv.config.sources['full.mediaDevices']).toBe('env');
    expect(fromEnv.plan.args).toContain('--use-fake-device-for-media-stream=device-count=1');
    expect(fromEnv.plan.entries.find((e) => e.field === 'devices.cameras')).toMatchObject({
      expected: 'simulated',
      simulatedBy: 'full.mediaDevices: fake',
    });
    const byDefault = await launch(profile, {
      cwd: repoRoot,
      env: cleanEnv(),
      config: false,
      dryRun: true,
      repository,
    });
    expect(byDefault.plan.args.some((a) => a.includes('use-fake-device'))).toBe(false);
    expect(byDefault.plan.entries.find((e) => e.field === 'devices.cameras')?.delegatedTo).toBe('@devicelab/vdev');
    const fromOption = await launch(profile, {
      cwd: repoRoot,
      env: cleanEnv(),
      config: false,
      dryRun: true,
      repository,
      full: { mediaDevices: 'fake' },
    });
    expect(fromOption.config.values.full.mediaDevices).toBe('fake');
  });

  it('full.build devicelab-chromium without an executable names executablePath in the fix', async () => {
    const launcher = new FakeLauncher();
    const e = (await launch(
      nativeProfile,
      sessionOptions(launcher, {
        host: { os: 'windows', arch: 'x64' },
        full: {
          sessionsDir: path.join(dir, 'sessions'),
          browsersPath: path.join(dir, 'cache'),
          build: 'devicelab-chromium',
        },
      }),
    ).catch((x: unknown) => x)) as DeviceLabError;
    expect(e.code).toBe('EB_COMPONENT_MISSING');
    expect(e.details.fix).toMatch(/executablePath/);
    expect(launcher.launched).toHaveLength(0);
  });

  it('a configured executable at another major gets the profile user agent; at another build, the reason says so', async () => {
    const major = new FakeLauncher({ product: 'Edg/158.0.4300.1' });
    const env = await launch(
      PROFILE,
      sessionOptions(major, {
        executablePath: FAKE_EDGE,
        hooks: { launcher: major, detect: async () => [], executableVersion: async () => '158.0.4300.1' },
      }),
    );
    try {
      const ua = env.plan.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride');
      expect(ua?.params.userAgent).toContain('Edg/159.0.0.0');
      expect(env.report().entry('browser.version')).toMatchObject({ reason: { code: 'version-mismatch' } });
    } finally {
      await env.close();
    }
    const patch = new FakeLauncher({ product: 'Edg/159.0.4402.9999' });
    const env2 = await launch(
      PROFILE,
      sessionOptions(patch, {
        executablePath: FAKE_EDGE,
        hooks: { launcher: patch, detect: async () => [], executableVersion: async () => '159.0.4402.9999' },
      }),
    );
    try {
      expect(env2.plan.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
      expect(env2.report().entry('browser.userAgent')).toMatchObject({
        status: 'approximate',
        reason: { code: 'version-mismatch' },
      });
    } finally {
      await env2.close();
    }
  });

  it('an unreadable executable version leaves the plan as before', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, {
        executablePath: FAKE_EDGE,
        hooks: { launcher, detect: async () => [], executableVersion: async () => undefined },
      }),
    );
    try {
      expect(env.plan.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
    } finally {
      await env.close();
    }
  });
});
