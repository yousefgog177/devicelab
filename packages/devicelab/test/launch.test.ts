import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppliedReport, REPORT_STATUSES } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DeviceLabError, type FullLaunchOptions, launch, parseHostGpu } from '../src/index.js';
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
  it('throws EB_ENGINE_UNAVAILABLE for lite from a layer below the launch option, naming that layer', async () => {
    const fromEnv = await rejection(launch(PROFILE, dry({ env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }) })));
    expect(fromEnv.code).toBe('EB_ENGINE_UNAVAILABLE');
    expect(fromEnv.details).toMatchObject({ requested: 'lite', selectedBy: 'env' });
    expect(fromEnv.details.fix).toMatch(/engine: 'lite'/);
    expect(fromEnv.details.fix).toMatch(/engine: 'full'/);
    const fromCli = await rejection(launch(PROFILE, dry({ cliConfig: { engine: 'lite' } })));
    expect(fromCli.details).toMatchObject({ requested: 'lite', selectedBy: 'cli' });
    const fromFile = await rejection(launch(PROFILE, dry({ config: { engine: 'lite' } })));
    expect(fromFile.details).toMatchObject({ requested: 'lite', selectedBy: 'config-file' });
    // The launch option is the opt-in (lite.test.ts covers the lite path).
    const env = await launch(PROFILE, { ...dry(), engine: 'lite' });
    expect(env.engine).toBe('lite');
  });

  it('a launch option beats DEVICELAB_ENGINE', async () => {
    const env = await launch(PROFILE, dry({ engine: 'full', env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }) }));
    expect(env.report().toJSON().engine).toMatchObject({ requested: 'full', selectedBy: 'launch-option' });
  });

  it('rejects options whose packages are not part of this release', async () => {
    expect(await rejection(launch(PROFILE, dry({ netlab: true })))).toMatchObject({ code: 'EB_COMPONENT_MISSING' });
    expect(await rejection(launch(PROFILE, dry({ clock: 'virtual' })))).toMatchObject({ code: 'EB_COMPONENT_MISSING' });
    expect(await rejection(launch(PROFILE, dry({ realm: 'pinned-v8' })))).toMatchObject({
      code: 'EB_COMPONENT_MISSING',
    });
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
