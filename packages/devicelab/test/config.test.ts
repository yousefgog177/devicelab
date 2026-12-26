import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DeviceLabError, defineConfig, resolveConfig } from '../src/index.js';
import { cleanEnv, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

const configError = async (p: Promise<unknown>): Promise<DeviceLabError> => {
  const e = (await p.then(
    () => undefined,
    (x: unknown) => x,
  )) as DeviceLabError | undefined;
  if (!e) throw new Error('expected an error');
  expect(e.code).toBe('EB_CONFIG_INVALID');
  return e;
};

describe('resolveConfig layering: defaults < config file < cli < env < launch options', () => {
  it('uses built-in defaults when nothing is configured', async () => {
    const c = await resolveConfig({ cwd: dir, env: cleanEnv() });
    expect(c.values).toMatchObject({
      profilesDir: path.join(dir, 'profiles'),
      engine: 'auto',
      clock: 'real',
      timeout: 30_000,
      logLevel: 'warn',
      full: { headless: true, cdpTransport: 'pipe' },
    });
    expect(c.sources.engine).toBe('default');
    expect(c.file).toBeUndefined();
    expect(c.sources.defaultProfile).toBeUndefined();
    // No build unless one is set: a stock browser.
    expect(c.values.full.build).toBeUndefined();
    expect(c.sources['full.build']).toBeUndefined();
  });

  it('finds devicelab.config.json in cwd and resolves its paths against the file directory', async () => {
    await writeFile(
      path.join(dir, 'devicelab.config.json'),
      JSON.stringify({ profilesDir: 'my-profiles', engine: 'full', full: { headless: false } }),
    );
    const c = await resolveConfig({ cwd: dir, env: cleanEnv() });
    expect(c.file).toBe(path.join(dir, 'devicelab.config.json'));
    expect(c.values.profilesDir).toBe(path.join(dir, 'my-profiles'));
    expect(c.values.engine).toBe('full');
    expect(c.values.full.headless).toBe(false);
    expect(c.sources).toMatchObject({
      profilesDir: 'config-file',
      engine: 'config-file',
      'full.headless': 'config-file',
    });
    expect(c.sources.timeout).toBe('default');
  });

  it('loads an ES module config whose default export is defineConfig(...)', async () => {
    await writeFile(
      path.join(dir, 'devicelab.config.mjs'),
      "export default { defaultProfile: 'example-win11-chromium-base', timeout: 5000 };\n",
    );
    const c = await resolveConfig({ cwd: dir, env: cleanEnv() });
    expect(c.values.defaultProfile).toBe('example-win11-chromium-base');
    expect(c.values.timeout).toBe(5000);
  });

  it('lets cli flags beat the file, env beat cli, and launch options beat env', async () => {
    await writeFile(
      path.join(dir, 'devicelab.config.json'),
      JSON.stringify({ engine: 'lite', timeout: 1000, clock: 'real' }),
    );
    const c = await resolveConfig({
      cwd: dir,
      env: cleanEnv({ DEVICELAB_ENGINE: 'full', DEVICELAB_TIMEOUT: '2000', DEVICELAB_HEADLESS: 'false' }),
      cli: { engine: 'auto', profilesDir: 'cli-profiles', logLevel: 'debug' },
      options: { timeout: 3000 },
    });
    expect(c.values.engine).toBe('full');
    expect(c.sources.engine).toBe('env');
    expect(c.values.timeout).toBe(3000);
    expect(c.sources.timeout).toBe('launch-option');
    expect(c.values.logLevel).toBe('debug');
    expect(c.sources.logLevel).toBe('cli');
    expect(c.values.profilesDir).toBe(path.join(dir, 'cli-profiles'));
    expect(c.values.full.headless).toBe(false);
    expect(c.sources.clock).toBe('config-file');
  });

  it('reads the file named by DEVICELAB_CONFIG, or an explicit path, or none with config: false', async () => {
    const file = path.join(dir, 'other.json');
    await writeFile(file, JSON.stringify({ engine: 'full' }));
    expect((await resolveConfig({ cwd: dir, env: cleanEnv({ DEVICELAB_CONFIG: 'other.json' }) })).file).toBe(file);
    expect((await resolveConfig({ cwd: dir, env: cleanEnv(), config: file })).values.engine).toBe('full');
    await writeFile(path.join(dir, 'devicelab.config.json'), JSON.stringify({ engine: 'full' }));
    const none = await resolveConfig({ cwd: dir, env: cleanEnv(), config: false });
    expect(none.values.engine).toBe('auto');
    expect(none.file).toBeUndefined();
  });

  it('accepts a configuration object as the file layer', async () => {
    const c = await resolveConfig({ cwd: dir, env: cleanEnv(), config: { engine: 'full' } });
    expect(c.sources.engine).toBe('config-file');
  });

  it('warns about plans/09 keys this release ignores', async () => {
    const c = await resolveConfig({ cwd: dir, env: cleanEnv(), config: { netlab: { enabled: true } } as never });
    expect(c.warnings).toEqual(['configuration object: netlab is not implemented in this release and is ignored']);
  });

  it('rejects unknown keys, bad values, bad environment values and missing files with EB_CONFIG_INVALID', async () => {
    await configError(resolveConfig({ cwd: dir, env: cleanEnv(), config: { colour: 'red' } as never }));
    await configError(resolveConfig({ cwd: dir, env: cleanEnv(), config: { engine: 'turbo' } as never }));
    await configError(resolveConfig({ cwd: dir, env: cleanEnv(), config: { full: { headless: 'yes' } } as never }));
    await configError(resolveConfig({ cwd: dir, env: cleanEnv({ DEVICELAB_TIMEOUT: 'soon' }) }));
    await configError(resolveConfig({ cwd: dir, env: cleanEnv({ DEVICELAB_BUILD: 'patched' }) }));
    const e = await configError(resolveConfig({ cwd: dir, env: cleanEnv(), config: 'missing.json' }));
    expect(e.message).toContain('file not found');
    expect(e.details.fix).toBeTypeOf('string');
  });

  it('defineConfig returns the object and validates it', () => {
    const cfg = { engine: 'full' as const, full: { headless: false } };
    expect(defineConfig(cfg)).toBe(cfg);
    expect(() => defineConfig({ engine: 'nope' } as never)).toThrow(/engine must be one of auto, full, lite/);
  });
});
