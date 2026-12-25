import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeviceLabError } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS, exitCodeFor, UsageError } from '../src/index.js';
import { BASE_PROFILE, repoRoot, run, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

describe('dispatch, help and usage errors', () => {
  it('prints help with every command (exit 0), and to stderr with exit 2 when no command is given', async () => {
    const help = await run(['--help']);
    expect(help.code).toBe(0);
    for (const c of COMMANDS) expect(help.stdout).toContain(c.name);
    expect(help.stdout).toContain(
      'exit codes: 0 success, 1 validation or gate failure, 2 usage error, 3 environment error',
    );
    const none = await run([]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain('usage: devicelab <command>');
  });

  it('prints a command usage for --help and help <command>', async () => {
    const a = await run(['profile', 'show', '--help']);
    expect(a.code).toBe(0);
    expect(a.stdout).toContain('usage: devicelab profile show <id|file>');
    const b = await run(['help', 'gpu', 'info']);
    expect(b.stdout).toContain('usage: devicelab gpu info <profile>');
  });

  it('prints the version', async () => {
    const r = await run(['--version']);
    expect(r).toMatchObject({ code: 0, stdout: '0.0.0\n' });
  });

  it('exits 2 for unknown commands, unknown flags, missing and extra arguments', async () => {
    const unknown = await run(['profile', 'frobnicate']);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('did you mean profile show, profile resolve, profile check, profile matrix');
    const flag = await run(['profile', 'show', BASE_PROFILE, '--bogus']);
    expect(flag.code).toBe(2);
    expect(flag.stderr).toMatch(/Unknown option '--bogus'/);
    expect(flag.stderr).toContain('usage: devicelab profile show');
    expect((await run(['part', 'show'])).code).toBe(2);
    expect((await run(['profile', 'show', 'a', 'b'])).code).toBe(2);
  });

  it('writes errors as JSON on stderr with --json', async () => {
    const r = await run(['profile', 'show', 'no-such-profile', '--json']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    const err = JSON.parse(r.stderr).error;
    expect(err).toMatchObject({ code: 'EB_PROFILE_INVALID', reason: 'PROFILE_NOT_FOUND' });
    expect(err.fix).toBeTypeOf('string');
    expect(err.docs).toMatch(/^https:/);
  });

  it('maps errors to the plans/09 exit codes', () => {
    expect(exitCodeFor(new UsageError('x'))).toBe(2);
    expect(exitCodeFor(new DeviceLabError('EB_RULE_VIOLATION', 'x'))).toBe(1);
    expect(exitCodeFor(new DeviceLabError('EB_PROFILE_INVALID', 'x', { reason: 'SCHEMA' }))).toBe(1);
    expect(exitCodeFor(new DeviceLabError('EB_PROFILE_INVALID', 'x', { details: { argument: true } }))).toBe(2);
    expect(exitCodeFor(new DeviceLabError('EB_ENGINE_UNAVAILABLE', 'x'))).toBe(3);
    expect(exitCodeFor(new DeviceLabError('EB_COMPONENT_MISSING', 'x'))).toBe(3);
    expect(exitCodeFor(Object.assign(new Error('x'), { code: 'EB_BROWSER_LAUNCH' }))).toBe(3);
    expect(exitCodeFor(new Error('boom'))).toBe(1);
  });
});

describe('configuration', () => {
  it('reads defaultProfile and profilesDir from --config', async () => {
    const file = path.join(dir, 'devicelab.config.json');
    await writeFile(
      file,
      JSON.stringify({ defaultProfile: BASE_PROFILE, profilesDir: path.join(repoRoot, 'profiles') }),
    );
    const r = await run(['profile', 'show', '--config', file], { cwd: dir });
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe(BASE_PROFILE);
  });

  it('finds devicelab.config.json in the working directory', async () => {
    await writeFile(
      path.join(dir, 'devicelab.config.json'),
      JSON.stringify({ profilesDir: path.join(repoRoot, 'profiles') }),
    );
    expect((await run(['profile', 'show', BASE_PROFILE], { cwd: dir })).code).toBe(0);
  });

  it('--profiles-dir is the cli layer: DEVICELAB_PROFILES_DIR beats it (plans/09 precedence)', async () => {
    const good = path.join(repoRoot, 'profiles');
    expect((await run(['profile', 'show', BASE_PROFILE, '--profiles-dir', dir])).code).toBe(2);
    expect((await run(['profile', 'show', BASE_PROFILE, '--profiles-dir', good])).code).toBe(0);
    const r = await run(['profile', 'show', BASE_PROFILE, '--profiles-dir', dir], {
      env: { DEVICELAB_PROFILES_DIR: good },
    });
    expect(r.code).toBe(0);
  });

  it('exits 2 for an invalid configuration', async () => {
    await writeFile(path.join(dir, 'devicelab.config.json'), JSON.stringify({ engine: 'warp' }));
    const r = await run(['profile', 'show', BASE_PROFILE], { cwd: dir });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('EB_CONFIG_INVALID');
    const env = await run(['profile', 'show', BASE_PROFILE], { env: { DEVICELAB_HEADLESS: 'maybe' } });
    expect(env.code).toBe(2);
  });
});
