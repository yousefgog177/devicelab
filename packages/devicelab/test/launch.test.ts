import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppliedReport, REPORT_STATUSES } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AnyEnvironment,
  type DeviceLabError,
  type Environment,
  type FullLaunchOptions,
  type LaunchOptions,
  type LiteEnvironment,
  launch,
  parseHostGpu,
} from '../src/index.js';
import { BASE_PROFILE, cleanEnv, PROFILE, profilesDir, repoRoot, rtxHost, tempDir } from './helpers.js';

/** Dry-run options against the repository's real profiles, isolated from the host's configuration. */
const dry = (extra: FullLaunchOptions = {}): FullLaunchOptions => ({
  dryRun: true,
  cwd: repoRoot,
  env: cleanEnv(),
  config: false,
  ...extra,
});

const rejection = async (p: Promise<unknown>): Promise<DeviceLabError> => {
  const e = (await p.then(
    () => undefined,
    (x: unknown) => x,
  )) as DeviceLabError | undefined;
  if (!e) throw new Error('expected launch() to reject');
  return e;
};

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

describe('launch(profile, { dryRun: true })', () => {
  it('resolves the profile with the rules, plans the full engine and returns the plan without a browser', async () => {
    const env = await launch(PROFILE, dry({ host: rtxHost }));
    expect(env.dryRun).toBe(true);
    expect(env.id).toBeNull();
    expect(env.engine).toBe('full');
    expect(env.session).toBeUndefined();
    expect(env.profile.id).toBe(PROFILE);
    expect(env.profile.rules.findings.every((f) => f.severity !== 'error')).toBe(true);
    expect(env.plan.kind).toBe('devicelab-launch-plan');
    expect(env.plan.browser).toMatchObject({ name: 'edge', channel: 'stable' });
    expect(env.plan.args).toContain('--use-angle=d3d11');
    expect(env.plan.args).toContain('--headless');
    expect(env.plan.gpu.tier).toBe('hardware');
    await expect(env.newPage()).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
    expect(await env.close()).toBe(env.report());
  });

  it('report() is the planned applied report with basis, profile hash, engine choice and config sources', async () => {
    const env = await launch(PROFILE, dry({ host: rtxHost }));
    const report = env.report();
    expect(report.phase).toBe('planned');
    const doc = report.toJSON();
    expect(doc).toMatchObject({
      schemaVersion: '1',
      kind: 'devicelab-applied-report',
      phase: 'planned',
      session: { id: null, host: { os: 'windows', gpu: { vendorId: '0x10de', deviceId: '0x2c05' } } },
      profile: { id: PROFILE },
      engine: {
        kind: 'full',
        requested: 'auto',
        selectedBy: 'default',
        browser: { name: 'edge' },
        gpu: { tier: 'hardware' },
      },
      config: { sources: { engine: 'default' } },
      automation: { protocol: 'cdp', transport: 'pipe' },
    });
    expect(doc.profile.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(doc.profile.parts.map((p) => p.ref)).toContain('gpu/nvidia-rtx-5070-ti');
    expect(doc.notes[0]).toMatch(/dry run/);

    // basis: measured GPU data, hand-written profile values, built-in defaults
    expect(report.entry('gpu.webgl2')).toMatchObject({
      basis: 'measured',
      source: expect.stringMatching(/^part gpu\/nvidia-rtx-5070-ti v\d+$/),
    });
    // ADR 0010: a planned report has nothing exact; expected exact stays visible with the no-evidence reason
    expect(report.entry('cpu.hardwareConcurrency')).toMatchObject({
      expected: 'exact',
      status: 'approximate',
      reason: { code: 'no-evidence' },
      basis: 'authored',
      fidelity: 'approximate',
    });
    expect(report.entry('theme.contrast')?.basis).toBe('authored'); // built-in default: no labelled record
    expect(report.entry('automation.protocol')?.basis).toBe('none');
    expect(doc.evidence).toEqual([]);
    expect(AppliedReport.safeParse(doc).success).toBe(true);
    expect(report.entry('automation.protocol')).toMatchObject({ mechanismDetail: 'switch:--remote-debugging-pipe' });

    const summary = report.summary();
    expect(summary.total).toBe(Object.keys(doc.entries).length);
    expect(REPORT_STATUSES.reduce((n, s) => n + summary[s], 0)).toBe(summary.total);
    expect(summary.exact).toBe(0);
    expect(Object.values(summary.byFidelity).reduce((a, b) => a + b, 0)).toBe(summary.total);
    expect(report.toHTML()).toContain('<th>Fidelity</th>');
    expect(Object.keys(report.area('gpu')).every((k) => k.startsWith('gpu.'))).toBe(true);
    expect(report.toHTML()).toContain(`<h1>${PROFILE}</h1>`);
  });

  it('plans the identity tier on a host without a matching GPU and reports the difference', async () => {
    const hw = (await launch(PROFILE, dry({ host: rtxHost }))).report();
    const id = (await launch(PROFILE, dry({ host: { os: 'windows', arch: 'x64' } }))).report();
    expect(id.toJSON().engine.gpu.tier).toBe('identity');
    const diff = hw.diff(id);
    expect(diff.added.length + diff.removed.length + diff.changed.length).toBeGreaterThan(0);
  });

  it('applies overrides through the rules engine', async () => {
    const env = await launch(PROFILE, dry({ overrides: { timezone: 'Asia/Tokyo' } }));
    expect(env.profile.value.timezone).toBe('Asia/Tokyo');
    expect(env.report().entry('timezone')).toMatchObject({
      requested: 'Asia/Tokyo',
      basis: 'authored',
      source: 'launch() overrides',
    });
    const e = await rejection(launch(PROFILE, dry({ overrides: { gpu: { backend: 'metal' } } })));
    expect(e.code).toBe('EB_RULE_VIOLATION');
    expect(e.message).toContain('gpu.backend-for-os');
  });

  it('accepts a profile file path and a profile object', async () => {
    const file = path.join(profilesDir, 'composed', `${PROFILE}.json`);
    expect((await launch(file, dry())).profile.id).toBe(PROFILE);
    const obj = JSON.parse(await readFile(file, 'utf8'));
    obj.id = 'inline-test-profile';
    const env = await launch(obj, dry());
    expect(env.profile.id).toBe('inline-test-profile');
    expect(env.plan.profileId).toBe('inline-test-profile');
  });

  it('uses defaultProfile from the configuration when no profile is given', async () => {
    const env = await launch(undefined, dry({ config: { defaultProfile: BASE_PROFILE } }));
    expect(env.profile.id).toBe(BASE_PROFILE);
    const e = await rejection(launch(undefined, dry()));
    expect(e).toMatchObject({ code: 'EB_PROFILE_INVALID', reason: 'PROFILE_NOT_FOUND' });
  });

  it('suggests close ids for an unknown profile', async () => {
    const e = await rejection(launch('example-win11-edge-rtx5070-1440p', dry()));
    expect(e).toMatchObject({ code: 'EB_PROFILE_INVALID', reason: 'PROFILE_NOT_FOUND' });
    expect((e.details.suggestions as string[])[0]).toBe(PROFILE);
    expect(e.details.argument).toBe(true);
    expect(e.message).toContain(`did you mean ${PROFILE}`);
  });

  it('honours profilesDir from a config file in cwd', async () => {
    await writeFile(path.join(dir, 'devicelab.config.json'), JSON.stringify({ profilesDir }));
    const env = await launch(PROFILE, { dryRun: true, cwd: dir, env: cleanEnv() });
    expect(env.config.file).toBe(path.join(dir, 'devicelab.config.json'));
    expect(env.report().toJSON().config.sources.profilesDir).toBe('config-file');
  });
});

describe('engine selection', () => {
  it('selects lite from every layer (configuration file, CLI flag, DEVICELAB_ENGINE, launch option), naming it', async () => {
    const layers: [LaunchOptions, string][] = [
      [{ config: { engine: 'lite' } }, 'config-file'],
      [{ cliConfig: { engine: 'lite' } }, 'cli'],
      [{ env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }) }, 'env'],
      [{ engine: 'lite' }, 'launch-option'],
    ];
    for (const [extra, layer] of layers) {
      const options: LaunchOptions = { ...dry(), ...extra };
      const env: AnyEnvironment = await launch(PROFILE, options);
      expect(env.engine, layer).toBe('lite');
      expect(env.dryRun, layer).toBe(true);
      expect(env.report().toJSON().engine, layer).toMatchObject({
        kind: 'lite',
        requested: 'lite',
        selectedBy: layer,
        reason: `lite requested (${layer})`,
      });
      await env.close();
    }
  });

  it('follows the precedence default < configuration file < CLI flag < DEVICELAB_ENGINE < launch option', async () => {
    const engineOf = async (options: LaunchOptions) => (await launch(PROFILE, { ...dry(), ...options })).engine;
    expect(await engineOf({ config: { engine: 'lite' }, cliConfig: { engine: 'full' } })).toBe('full');
    expect(await engineOf({ config: { engine: 'full' }, cliConfig: { engine: 'lite' } })).toBe('lite');
    expect(await engineOf({ cliConfig: { engine: 'lite' }, env: cleanEnv({ DEVICELAB_ENGINE: 'full' }) })).toBe('full');
    expect(await engineOf({ cliConfig: { engine: 'full' }, env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }) })).toBe('lite');
    expect(await engineOf({ env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }), engine: 'auto' })).toBe('full');
  });

  it('keeps auto (the default) on full mode until a profile meets the parity bar (ADR 0006)', async () => {
    const env = await launch(PROFILE, dry({ config: { engine: 'auto' } }));
    expect(env.engine).toBe('full');
    expect(env.report().toJSON().engine).toMatchObject({ kind: 'full', requested: 'auto', selectedBy: 'config-file' });
    expect(env.report().toJSON().engine.reason).toMatch(/^auto: no profile meets the lite parity bar yet \(ADR 0006\)/);
  });

  it('lite from a lower layer takes the top-level lite keys and refuses full-engine options', async () => {
    const fromEnv = (extra: LaunchOptions): LaunchOptions => ({
      ...dry(),
      env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }),
      ...extra,
    });
    const env = await launch(PROFILE, fromEnv({ realm: 'node-v8', transport: 'node' }));
    expect(env.engine).toBe('lite');
    expect(env.config.values.lite).toEqual({ realm: 'node-v8', transport: 'node' });
    expect(await rejection(launch(PROFILE, fromEnv({ executablePath: 'C:/x/msedge.exe' })))).toMatchObject({
      code: 'EB_CONFIG_INVALID',
      details: { engine: 'lite', options: ['executablePath'] },
    });
    // The same keys with full mode selected are refused once the engine is known.
    expect(await rejection(launch(PROFILE, dry({ realm: 'node-v8' })))).toMatchObject({ code: 'EB_COMPONENT_MISSING' });
  });

  it('types the result by the engine option: lite, full, or either when the options are LaunchOptions', async () => {
    const full = await launch(PROFILE, dry({ engine: 'full' }));
    expectTypeOf(full).toEqualTypeOf<Environment>();
    const unset = await launch(PROFILE, dry());
    expectTypeOf(unset).toEqualTypeOf<Environment>();
    const lite = await launch(PROFILE, { ...dry(), engine: 'lite' });
    expectTypeOf(lite).toEqualTypeOf<LiteEnvironment>();
    const options: LaunchOptions = dry();
    const either = await launch(PROFILE, options);
    expectTypeOf(either).toEqualTypeOf<AnyEnvironment>();
    expect([full.engine, unset.engine, lite.engine, either.engine]).toEqual(['full', 'full', 'lite', 'full']);
    await lite.close();
  });

  it('a launch option beats DEVICELAB_ENGINE', async () => {
    const env = await launch(PROFILE, dry({ engine: 'full', env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }) }));
    expect(env.report().toJSON().engine).toMatchObject({ requested: 'full', selectedBy: 'launch-option' });
  });

  it('rejects options whose packages are not part of this release', async () => {
    expect(await rejection(launch(PROFILE, dry({ netlab: true })))).toMatchObject({ code: 'EB_COMPONENT_MISSING' });
    // The lite-mode DevTools endpoint (ADR 0011) isn't built: refused, not silently ignored.
    expect(await rejection(launch(PROFILE, dry({ devtools: true } as never)))).toMatchObject({
      code: 'EB_COMPONENT_MISSING',
    });
    expect(await rejection(launch(PROFILE, dry({ clock: 'virtual' })))).toMatchObject({ code: 'EB_COMPONENT_MISSING' });
    expect(await rejection(launch(PROFILE, dry({ realm: 'pinned-v8' })))).toMatchObject({
      code: 'EB_COMPONENT_MISSING',
    });
  });

  it('clock: full mode takes real time only and points virtual time at lite; lite takes virtual', async () => {
    const virtual = await rejection(launch(PROFILE, dry({ engine: 'full', clock: 'virtual' })));
    expect(virtual).toMatchObject({ code: 'EB_COMPONENT_MISSING', details: { option: 'clock', engine: 'full' } });
    expect(virtual.details.fix).toMatch(/engine: 'lite'/);
    const throttled = await rejection(launch(PROFILE, dry({ engine: 'full', clock: 'throttled' })));
    expect(throttled).toMatchObject({ code: 'EB_COMPONENT_MISSING', details: { value: 'throttled' } });
    expect(throttled.details.fix).not.toMatch(/lite/);
    // The configuration layers reach the same check.
    expect(
      await rejection(launch(PROFILE, dry({ engine: 'full', env: cleanEnv({ DEVICELAB_CLOCK: 'virtual' }) }))),
    ).toMatchObject({ code: 'EB_COMPONENT_MISSING' });
    const real = await launch(PROFILE, dry({ engine: 'full', clock: 'real' }));
    expect(real.config.values.clock).toBe('real');
    const lite = await launch(PROFILE, { ...dry(), engine: 'lite', clock: 'virtual' });
    expect(lite.engine).toBe('lite');
    expect(lite.config.values.clock).toBe('virtual');
  });

  it('stops before resolving when the signal is already aborted', async () => {
    const c = new AbortController();
    c.abort();
    expect(await rejection(launch(PROFILE, dry({ signal: c.signal })))).toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });
});

describe('parseHostGpu', () => {
  it('parses vendor:device[:driver] and normalises the ids', () => {
    expect(parseHostGpu('10DE:2C05')).toEqual({ vendorId: '0x10de', deviceId: '0x2c05' });
    expect(parseHostGpu('0x10de:0x2c05:32.0.16.2147')).toEqual({
      vendorId: '0x10de',
      deviceId: '0x2c05',
      driverVersion: '32.0.16.2147',
    });
    expect(() => parseHostGpu('nvidia')).toThrow(/vendor:device/);
  });
});
