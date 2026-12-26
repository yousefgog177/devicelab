/**
 * `launch(profile, { engine: 'lite' })`: engine selection and the lite path (a @devicelab/lite session behind the
 * environment members and report format of full mode). No browser is started.
 */
import { AppliedReport } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import {
  type DeviceLabError,
  type LaunchOptions,
  type LiteEnvironment,
  launch,
  type ResolvedConfig,
  resolveConfig,
  selectEngine,
} from '../src/index.js';
import { cleanEnv, PROFILE, repoRoot } from './helpers.js';

/** Lite options against the repository's real profiles, isolated from the host's configuration. */
const lite = (extra: LaunchOptions = {}): LaunchOptions & { engine: 'lite' } => ({
  cwd: repoRoot,
  env: cleanEnv(),
  config: false,
  ...extra,
  engine: 'lite',
});

const rejection = async (p: Promise<unknown>): Promise<DeviceLabError> => {
  const e = (await p.then(
    () => undefined,
    (x: unknown) => x,
  )) as DeviceLabError | undefined;
  if (!e) throw new Error('expected launch() to reject');
  return e;
};

async function withLite<T>(options: LaunchOptions, fn: (env: LiteEnvironment) => Promise<T>): Promise<T> {
  const env = await launch(PROFILE, lite(options));
  try {
    return await fn(env);
  } finally {
    await env.close();
  }
}

const configWith = (input: Parameters<typeof resolveConfig>[0]): Promise<ResolvedConfig> =>
  resolveConfig({ cwd: repoRoot, env: cleanEnv(), config: false, ...input });

describe('selectEngine', () => {
  it('selects lite when the launch option asks for it', async () => {
    const sel = selectEngine(await configWith({ options: { engine: 'lite' } }));
    expect(sel).toEqual({
      kind: 'lite',
      requested: 'lite',
      selectedBy: 'launch-option',
      reason: 'lite requested (launch-option)',
    });
  });

  it('keeps full as the default (auto) and for engine full', async () => {
    expect(selectEngine(await configWith({}))).toMatchObject({
      kind: 'full',
      requested: 'auto',
      selectedBy: 'default',
    });
    expect(selectEngine(await configWith({ options: { engine: 'full' } }))).toMatchObject({
      kind: 'full',
      selectedBy: 'launch-option',
    });
  });

  it('follows the precedence: the launch option beats DEVICELAB_ENGINE both ways', async () => {
    const liteOverEnv = await configWith({ env: cleanEnv({ DEVICELAB_ENGINE: 'full' }), options: { engine: 'lite' } });
    expect(selectEngine(liteOverEnv).kind).toBe('lite');
    const fullOverEnv = await configWith({ env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }), options: { engine: 'full' } });
    expect(selectEngine(fullOverEnv).kind).toBe('full');
    // DEVICELAB_ENGINE beats the configuration file.
    const envOverFile = await configWith({ env: cleanEnv({ DEVICELAB_ENGINE: 'full' }), config: { engine: 'lite' } });
    expect(selectEngine(envOverFile)).toMatchObject({ kind: 'full', selectedBy: 'env' });
  });

  it('throws EB_ENGINE_UNAVAILABLE for lite named by a layer below the launch option', async () => {
    for (const [input, layer] of [
      [{ env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }) }, 'env'],
      [{ cli: { engine: 'lite' } }, 'cli'],
      [{ config: { engine: 'lite' } }, 'config-file'],
    ] as const) {
      const config = await configWith(input);
      expect(() => selectEngine(config), layer).toThrow(/launch\(\{ engine: 'lite' \}\) only/);
      try {
        selectEngine(config);
      } catch (e) {
        expect((e as DeviceLabError).code).toBe('EB_ENGINE_UNAVAILABLE');
        expect((e as DeviceLabError).details).toMatchObject({ requested: 'lite', selectedBy: layer });
      }
    }
  });
});

describe("launch(profile, { engine: 'lite' })", () => {
  it('returns the environment members of full mode, backed by a lite session', async () => {
    await withLite({}, async (env) => {
      expect(env.engine).toBe('lite');
      expect(env.dryRun).toBe(false);
      expect(env.id).toMatch(/^lite_[0-9a-f-]{36}$/);
      expect(env.session?.id).toBe(env.id);
      expect(env.profile.id).toBe(PROFILE);
      expect(env.config.values.engine).toBe('lite');
      // The lite plan: the platform values pages present (channel alias resolved to the pinned version).
      expect(env.plan.browser).toMatchObject({ name: 'edge', version: '159.0.4402.72', requestedVersion: 'stable' });
      expect(env.plan.navigator.platform).toBe('Win32');
      expect(env.clock?.installed).toBe(false);
    });
  });

  it('newPage() returns page handles: the first page, then new ones; a url navigates', async () => {
    await withLite({}, async (env) => {
      const first = await env.newPage();
      expect(first).toMatchObject({ engine: 'lite', sessionId: env.id, targetId: `${env.id}/page-1` });
      expect(first.page).toBe(env.session?.page);
      const second = await env.newPage(
        '<title>t</title><script>document.title += navigator.hardwareConcurrency</script>',
      );
      expect(second.targetId).toBe(`${env.id}/page-2`);
      expect(second.page).not.toBe(first.page);
      expect(await second.page.evaluate(() => document.title)).toBe(`t${env.plan.navigator.hardwareConcurrency}`);
      expect(env.session?.pages()).toHaveLength(2);
    });
  });

  it('report() is the applied report document of full mode, with engine.kind lite and read-back evidence', async () => {
    await withLite({}, async (env) => {
      const report = env.report();
      expect(report.phase).toBe('session');
      const doc = report.toJSON();
      expect(AppliedReport.safeParse(doc).success).toBe(true);
      expect(doc).toMatchObject({
        schemaVersion: '1',
        kind: 'devicelab-applied-report',
        phase: 'session',
        session: { id: env.id },
        profile: { id: PROFILE },
        engine: {
          kind: 'lite',
          requested: 'lite',
          selectedBy: 'launch-option',
          browser: { name: 'edge', version: '159.0.4402.72', source: 'lite' },
          gpu: { tier: 'values-only' },
          lite: { kind: 'lite', phase: 'L1', realm: { id: 'node-v8' }, dom: { name: 'jsdom' }, transport: 'node' },
        },
        config: { sources: { engine: 'launch-option' } },
        automation: { protocol: 'none', transport: 'in-process', launchSwitches: [] },
      });
      expect(doc.engine.browser.build).toBeUndefined();
      expect(doc.profile.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(doc.session.startedAt).toBeTypeOf('string');
      expect(doc.surface?.data.dataset).toBeTypeOf('string');
      expect(doc.notes[0]).toMatch(/lite engine \(phase L1/);
      // Read back in the first page: exact with an evidence record.
      expect(report.entry('cpu.hardwareConcurrency')).toMatchObject({
        status: 'exact',
        mechanism: 'implementation',
        verifiedBy: ['probe'],
        observed: env.plan.navigator.hardwareConcurrency,
      });
      const ev = report.entry('timezone')?.evidence?.[0];
      expect(doc.evidence.find((e) => e.id === ev)).toMatchObject({ kind: 'probe', subject: 'timezone', match: true });
      // Entries carry the layer that supplied the value, as in full mode.
      expect(report.entry('gpu.webgl.params.MAX_TEXTURE_SIZE')).toMatchObject({
        basis: 'measured',
        source: expect.stringMatching(/^part gpu\/nvidia-rtx-5070-ti v\d+$/),
      });
      expect(report.summary().total).toBe(Object.keys(doc.entries).length);
      expect(report.toHTML()).toContain('engine lite');
    });
  });

  it('applies overrides like full mode (validated by the schema and rules)', async () => {
    await withLite({ overrides: { timezone: 'Asia/Tokyo', locale: 'ja-JP' } as never }, async (env) => {
      const { page } = await env.newPage();
      expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Asia/Tokyo');
      expect(env.report().entry('timezone')).toMatchObject({
        status: 'exact',
        source: expect.stringMatching(/^launch/),
      });
    });
  });

  it('close() returns the final report, is idempotent, and pages cannot be opened afterwards', async () => {
    const env = await launch(PROFILE, lite());
    await env.newPage();
    const final = await env.close();
    expect(await env.close()).toBe(final);
    expect(final.toJSON().session.endedAt).toBeTypeOf('string');
    expect(env.session?.pages()).toEqual([]);
    expect(env.report().toJSON().session.endedAt).toBe(final.toJSON().session.endedAt);
    expect(await rejection(env.newPage())).toMatchObject({ code: 'EB_PROTOCOL', details: { engine: 'lite' } });
  });

  it('is AsyncDisposable', async () => {
    let session: LiteEnvironment['session'];
    {
      await using env = await launch(PROFILE, lite());
      session = env.session;
      await env.newPage();
    }
    expect(session?.pages()).toEqual([]);
  });

  it('clock: virtual installs the session clock from the start', async () => {
    await withLite({ clock: 'virtual' }, async (env) => {
      expect(env.clock?.installed).toBe(true);
      const { page } = await env.newPage();
      const t0 = await page.evaluate(() => Date.now());
      await env.clock?.advance(1000);
      expect((await page.evaluate(() => Date.now())) - t0).toBe(1000);
    });
  });

  it('dryRun: plans without a session; the planned report has nothing exact', async () => {
    const env = await launch(PROFILE, lite({ dryRun: true }));
    expect(env).toMatchObject({ engine: 'lite', dryRun: true, id: null, session: undefined, clock: undefined });
    const doc = env.report().toJSON();
    expect(doc.phase).toBe('planned');
    expect(AppliedReport.safeParse(doc).success).toBe(true);
    expect(doc.summary.exact).toBe(0);
    expect(env.report().entry('cpu.hardwareConcurrency')).toMatchObject({
      expected: 'exact',
      status: 'approximate',
      reason: { code: 'no-evidence' },
    });
    expect(await rejection(env.newPage())).toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
    expect(await env.close()).toBe(env.report());
  });

  it('accepts the L1 realm and transport, and reports auto values from the configuration as warnings', async () => {
    await withLite({ realm: 'node-v8', transport: 'node' }, async (env) => {
      expect(env.config.values.lite).toEqual({ realm: 'node-v8', transport: 'node' });
    });
    const env = await launch(PROFILE, lite({ config: { lite: { realm: 'auto', transport: 'auto' } } }));
    try {
      const warnings = env.report().toJSON().warnings;
      expect(warnings.some((w) => w.includes('lite.realm "auto" (config-file) runs on node-v8'))).toBe(true);
      expect(warnings.some((w) => w.includes('lite.transport "auto" (config-file) uses the node transport'))).toBe(
        true,
      );
    } finally {
      await env.close();
    }
  });
});

describe('what lite phase L1 cannot do through launch()', () => {
  it('refuses full-engine launch options with EB_CONFIG_INVALID', async () => {
    for (const [extra, name] of [
      [{ executablePath: 'C:/x/msedge.exe' }, 'executablePath'],
      [{ headless: false }, 'headless: false'],
      [{ full: { cdpTransport: 'websocket' } }, 'full'],
      [{ hooks: { probe: false } }, 'hooks'],
      [{ host: { os: 'linux' } }, 'host'],
      [{ perf: { apply: true } }, 'perf.apply'],
    ] as [LaunchOptions, string][]) {
      const e = await rejection(launch(PROFILE, lite(extra)));
      expect(e.code, name).toBe('EB_CONFIG_INVALID');
      expect(e.message, name).toContain(`"${name}"`);
      expect(e.details, name).toMatchObject({ engine: 'lite', options: [name] });
    }
    // headless: true is what lite is anyway.
    await withLite({ headless: true }, async (env) => expect(env.engine).toBe('lite'));
  });

  it('refuses later-phase lite features with EB_COMPONENT_MISSING', async () => {
    for (const [extra, option] of [
      [{ realm: 'pinned-v8' }, 'realm'],
      [{ gpu: 'swiftshader' }, 'gpu'],
      [{ transport: 'cronet' }, 'transport'],
      [{ lite: { gpu: 'host' } }, 'gpu'],
      [{ clock: 'throttled' }, 'clock'],
      [{ config: { lite: { realm: 'spidermonkey' } } }, 'realm'],
    ] as [LaunchOptions, string][]) {
      const e = await rejection(launch(PROFILE, lite(extra)));
      expect(e.code, option).toBe('EB_COMPONENT_MISSING');
      expect(e.message, option).toMatch(/lite phase L1 does not have/);
      expect(e.details, option).toMatchObject({ engine: 'lite', phase: 'L1', option });
    }
  });

  it('refuses the options no engine has yet, as for full mode', async () => {
    for (const extra of [{ netlab: true }, { snapshot: 'after-login' }, { tracing: 'on' }] as LaunchOptions[]) {
      expect(await rejection(launch(PROFILE, lite(extra)))).toMatchObject({ code: 'EB_COMPONENT_MISSING' });
    }
  });

  it('honours an aborted signal', async () => {
    const ac = new AbortController();
    ac.abort(new Error('stop'));
    expect(await rejection(launch(PROFILE, lite({ signal: ac.signal })))).toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });
});
