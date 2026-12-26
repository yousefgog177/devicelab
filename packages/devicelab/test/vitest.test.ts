import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';
import { launch } from '../src/index.js';
import {
  type DeviceLabTaskMeta,
  devicelabMatrix,
  devicelabTest,
  expandDeviceLabMatrix,
  fixtureLaunchOptions,
} from '../src/vitest.js';
import { BASE_PROFILE, cleanEnv, PROFILE, repoRoot, rtxHost } from './helpers.js';

/** Isolated from the host's configuration: the repository's profiles, no config file, no DEVICELAB_* variables. */
const isolated = { cwd: repoRoot, env: cleanEnv(), config: false as const };
const MATRIX = 'example-win11-chromium-gpus';

/** Checks, after the fixture's teardown, that the final report was attached to the test. */
const expectClosedMeta = (profileId: string, matrix?: string) =>
  onTestFinished(({ task }) => {
    const meta = task.meta.devicelab as DeviceLabTaskMeta;
    expect(meta).toMatchObject({ profileId, dryRun: true, closed: true });
    expect(meta.report.profile.id).toBe(profileId);
    expect(meta.matrix).toBe(matrix);
  });

describe('fixtureLaunchOptions', () => {
  test('plans only (dryRun) unless a browser executable is configured', () => {
    expect(fixtureLaunchOptions({ profile: PROFILE }).dryRun).toBe(true);
    expect(fixtureLaunchOptions({ executablePath: 'C:/chrome.exe' }).dryRun).toBe(false);
    expect(fixtureLaunchOptions({ full: { executablePath: 'C:/chrome.exe' } }).dryRun).toBe(false);
    expect(fixtureLaunchOptions({ executablePath: 'C:/chrome.exe', dryRun: true }).dryRun).toBe(true);
    expect(fixtureLaunchOptions({ profile: PROFILE })).not.toHaveProperty('profile');
    // A lite session needs no browser: it runs unless dryRun is asked for.
    expect(fixtureLaunchOptions({ engine: 'lite' }).dryRun).toBe(false);
    expect(fixtureLaunchOptions({ engine: 'lite', dryRun: true }).dryRun).toBe(true);
    // Lite selected by a configuration layer (DEVICELAB_ENGINE, the configuration file): a session too.
    expect(fixtureLaunchOptions({}, 'lite').dryRun).toBe(false);
    expect(fixtureLaunchOptions({}, 'full').dryRun).toBe(true);
    expect(fixtureLaunchOptions({ engine: 'full' }, 'lite').dryRun).toBe(true);
  });
});

const envTest = devicelabTest.override({ devicelab: { ...isolated, profile: PROFILE, host: rtxHost } });

describe('devicelabTest', () => {
  envTest('gives the test a dry-run environment from launch() with the report in task.meta', ({ env, task }) => {
    expect(env.dryRun).toBe(true);
    expect(env.session).toBeUndefined();
    expect(env.profile.id).toBe(PROFILE);
    if (env.engine !== 'full') throw new Error('expected the full engine');
    expect(env.plan.gpu.tier).toBe('hardware');
    const meta = task.meta.devicelab as DeviceLabTaskMeta;
    expect(meta).toMatchObject({ profileId: PROFILE, dryRun: true, closed: false });
    expect(meta.summary).toEqual(env.report().summary());
    expect(meta.report).toEqual(env.report().toJSON());
    expect(JSON.parse(JSON.stringify(meta))).toEqual(meta);
    expectClosedMeta(PROFILE);
  });

  describe('with options overridden for a suite', () => {
    envTest.override({ devicelab: { ...isolated, profile: BASE_PROFILE } });

    envTest('launches the overridden profile', ({ env }) => {
      expect(env.profile.id).toBe(BASE_PROFILE);
      expectClosedMeta(BASE_PROFILE);
    });
  });

  envTest('does not launch for tests that do not use env', ({ task }) => {
    expect(task.meta.devicelab).toBeUndefined();
  });
});

describe('devicelabTest with lite from a configuration layer', () => {
  describe('DEVICELAB_ENGINE', () => {
    const liteFromEnv = devicelabTest.override({
      devicelab: { ...isolated, env: cleanEnv({ DEVICELAB_ENGINE: 'lite' }), profile: PROFILE },
    });
    liteFromEnv('DEVICELAB_ENGINE=lite gives the test a lite session', async ({ env, task }) => {
      if (env.engine !== 'lite') throw new Error(`expected the lite engine, got ${env.engine}`);
      expect(env.dryRun).toBe(false);
      const { page } = await env.newPage('<p>hi</p>');
      expect(await page.evaluate(() => navigator.hardwareConcurrency)).toBe(env.plan.navigator.hardwareConcurrency);
      const meta = task.meta.devicelab as DeviceLabTaskMeta;
      expect(meta.report.engine).toMatchObject({ kind: 'lite', selectedBy: 'env' });
    });
  });

  describe('configuration file', () => {
    const liteFromFile = devicelabTest.override({
      devicelab: { ...isolated, config: { engine: 'lite' }, profile: PROFILE },
    });
    liteFromFile("engine: 'lite' in the configuration file does the same", ({ env }) => {
      expect(env.engine).toBe('lite');
      expect(env.dryRun).toBe(false);
      expect(env.report().toJSON().engine.selectedBy).toBe('config-file');
    });
  });
});

describe('expandDeviceLabMatrix', () => {
  test('expands the matrix by name and by file path to the same profiles', async () => {
    const byName = await expandDeviceLabMatrix(MATRIX, isolated);
    const byFile = await expandDeviceLabMatrix(path.join('profiles', 'matrices', `${MATRIX}.json`), isolated);
    expect(byName.matrix).toBe(MATRIX);
    // 2 browsers x 4 GPUs x 2 displays, minus Edge at 1080p (4), plus one include = 13 combinations
    expect(byName.profiles.length + byName.pruned.length).toBe(13);
    expect(byName.profiles.length).toBeGreaterThan(0);
    expect(byFile.profiles.map((p) => p.id)).toEqual(byName.profiles.map((p) => p.id));
  });

  test('launch() accepts a matrix entry and keeps its provenance, but refuses overrides on it', async () => {
    const { profiles } = await expandDeviceLabMatrix(MATRIX, isolated);
    const entry = profiles[0];
    if (!entry) throw new Error('matrix has no profiles');
    const env = await launch(entry, { ...isolated, dryRun: true });
    expect(env.profile).toBe(entry);
    await expect(
      launch(entry, { ...isolated, dryRun: true, overrides: { timezone: 'Europe/Berlin' } as never }),
    ).rejects.toMatchObject({ code: 'EB_CONFIG_INVALID' });
  });
});

describe('devicelabTest with engine lite', () => {
  // Inside the suite, so the override is scoped to it.
  const liteTest = devicelabTest.override({ devicelab: { ...isolated, profile: PROFILE, engine: 'lite' } });

  liteTest('gives the test a lite session (not a dry run) with the report in task.meta', async ({ env, task }) => {
    if (env.engine !== 'lite') throw new Error('expected the lite engine');
    expect(env.dryRun).toBe(false);
    const { page } = await env.newPage('<p>lite</p>');
    expect(await page.evaluate(() => 6 * 7)).toBe(42);
    const meta = task.meta.devicelab as DeviceLabTaskMeta;
    expect(meta).toMatchObject({ profileId: PROFILE, dryRun: false, closed: false });
    expect(meta.report.engine.kind).toBe('lite');
    onTestFinished(({ task: t }) => {
      const closed = t.meta.devicelab as DeviceLabTaskMeta;
      expect(closed).toMatchObject({ profileId: PROFILE, dryRun: false, closed: true });
      expect(closed.report.session.endedAt).toBeTypeOf('string');
    });
  });
});

const matrix = devicelabMatrix(MATRIX, isolated);
const seen = new Set<string>();

matrix.test('runs once per matrix profile in a dry run', ({ env, profile, task }) => {
  expect(env.dryRun).toBe(true);
  expect(env.profile).toBe(profile);
  expect(task.name).toContain(profile.id);
  expect(seen.has(profile.id)).toBe(false);
  seen.add(profile.id);
  expect((task.meta.devicelab as DeviceLabTaskMeta).matrix).toBe(MATRIX);
  expectClosedMeta(profile.id, MATRIX);
});

describe('devicelabMatrix', () => {
  // Registered after the generated tests in file order, so they have all run by now.
  test('generated one test per kept profile', async () => {
    const { profiles } = await matrix.resolve();
    expect([...seen].sort()).toEqual(profiles.map((p) => p.id).sort());
  });
});
