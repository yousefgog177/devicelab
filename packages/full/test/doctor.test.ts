/**
 * Read-only acquisition checks for `devicelab doctor` (src/acquisition/doctor.ts): pins against installs and the cache,
 * the devicelab Chromium build, and directory status. Installs are fakes; directories are temp folders.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserPins } from '@devicelab/surface';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DetectFs, InstalledBrowser } from '../src/acquisition/detect.js';
import {
  checkDevicelabBuild,
  comparePins,
  DEFAULT_DEVICELAB_BUILD_WINDOWS,
  directoryCheck,
  directoryStatus,
  formatBytes,
  usableChromium,
} from '../src/acquisition/doctor.js';
import { makeFixedFileInfo } from '../src/acquisition/pe-version.js';

const PINS: BrowserPins = {
  checked: '2026-12-20',
  browsers: {
    chrome: { stable: '159.0.8154.112', endpoint: 'x' },
    edge: { stable: '159.0.4402.72', endpoint: 'x' },
    brave: { stable: '1.101.67', endpoint: 'x' },
    firefox: { stable: '162.0.1', endpoint: 'x' },
  },
};

const install = (b: Partial<InstalledBrowser> & Pick<InstalledBrowser, 'name' | 'version'>): InstalledBrowser => ({
  channel: 'stable',
  executablePath: `C:\\fake\\${b.name}.exe`,
  versionSource: 'pe-version-resource',
  ...b,
});

describe('comparePins', () => {
  it('exact, release line, other version and missing', () => {
    const r = comparePins(
      [
        install({ name: 'chrome', version: '158.0.8127.110' }),
        install({ name: 'edge', version: '159.0.4402.78' }),
        install({ name: 'brave', version: '1.101.67', engineVersion: '159.1.101.67' }),
      ],
      [],
      PINS,
    );
    const by = Object.fromEntries(r.map((c) => [c.name, c]));
    expect(by.chrome).toMatchObject({ match: 'missing', status: 'warn' });
    expect(by.chrome?.summary).toContain('not release line 159');
    expect(by.edge).toMatchObject({ match: 'release-line', status: 'warn', via: 'local-install' });
    expect(by.edge?.summary).toContain('version-mismatch');
    expect(by.brave).toMatchObject({ match: 'exact', status: 'ok' });
    expect(by.firefox).toMatchObject({ match: 'missing', status: 'warn' });
    expect(by.firefox?.fix).toContain('162.0.1');
  });
  it('a cached pinned build counts as exact; Firefox matches only exactly', () => {
    const r = comparePins(
      [install({ name: 'firefox', version: '162.0.2' })],
      [{ browser: 'chrome', version: '159.0.8154.112' }],
      PINS,
    );
    expect(r.find((c) => c.name === 'chrome')).toMatchObject({ match: 'exact', via: 'cache', status: 'ok' });
    expect(r.find((c) => c.name === 'firefox')).toMatchObject({ match: 'missing' });
  });
  it('usableChromium fails only when no Chromium-family browser can launch', () => {
    expect(usableChromium(comparePins([], [], PINS)).status).toBe('fail');
    const edge = comparePins([install({ name: 'edge', version: '159.0.4402.78' })], [], PINS);
    const ok = usableChromium(edge);
    expect(ok.status).toBe('ok');
    expect(ok.summary).toContain('edge 159.0.4402.78 (version-mismatch)');
  });
});

/** In-memory files for the build check (keys are lower-cased, slashes normalised). */
function memFs(files: Record<string, Uint8Array>): DetectFs {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const map = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  return {
    exists: async (p) => map.has(norm(p)),
    readFile: async (p) => {
      const v = map.get(norm(p));
      if (!v) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return v;
    },
    readdir: async () => [],
  };
}

describe('checkDevicelabBuild', () => {
  const exe = makeFixedFileInfo('159.0.8154.112');
  it('configured and present: ok with the version read from the file', async () => {
    const r = await checkDevicelabBuild({
      os: 'windows',
      build: 'devicelab-chromium',
      executablePath: 'D:\\b\\chrome.exe',
      fs: memFs({ 'D:\\b\\chrome.exe': exe }),
    });
    expect(r).toMatchObject({ configured: true, exists: true, status: 'ok', version: '159.0.8154.112' });
  });
  it('configured but missing or without a path: fails like the launch would', async () => {
    const gone = await checkDevicelabBuild({
      os: 'windows',
      build: 'devicelab-chromium',
      executablePath: 'D:\\b\\chrome.exe',
      fs: memFs({}),
    });
    expect(gone).toMatchObject({ status: 'fail', exists: false });
    const none = await checkDevicelabBuild({ os: 'windows', build: 'devicelab-chromium', fs: memFs({}) });
    expect(none.status).toBe('fail');
    expect(none.fix).toContain('DEVICELAB_EXECUTABLE_PATH');
  });
  it('not configured: reports the default build path when present, else optional', async () => {
    const found = await checkDevicelabBuild({ os: 'windows', fs: memFs({ [DEFAULT_DEVICELAB_BUILD_WINDOWS]: exe }) });
    expect(found).toMatchObject({ configured: false, exists: true, status: 'ok', version: '159.0.8154.112' });
    expect(found.summary).toContain('not configured');
    const absent = await checkDevicelabBuild({ os: 'windows', fs: memFs({}) });
    expect(absent).toMatchObject({ configured: false, exists: false, status: 'ok' });
    expect((await checkDevicelabBuild({ os: 'linux', fs: memFs({}) })).path).toBeUndefined();
  });
});

describe('directoryStatus', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-doctor-'));
    await mkdir(path.join(dir, 'cache', 'sub'), { recursive: true });
    await writeFile(path.join(dir, 'cache', 'a.bin'), Buffer.alloc(1500));
    await writeFile(path.join(dir, 'cache', 'sub', 'b.bin'), Buffer.alloc(500));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('sizes an existing directory', async () => {
    const s = await directoryStatus(path.join(dir, 'cache'));
    expect(s).toMatchObject({ exists: true, writable: true, sizeBytes: 2000, files: 2, truncated: false });
    expect(directoryCheck('DEVICELAB_CACHE', s)).toMatchObject({ status: 'ok' });
    expect(directoryCheck('DEVICELAB_CACHE', s).summary).toContain('2.0 KB in 2 files');
  });
  it('stops the walk at maxEntries', async () => {
    expect((await directoryStatus(path.join(dir, 'cache'), { maxEntries: 1 })).truncated).toBe(true);
  });
  it('does not create a missing directory; checks the nearest existing parent', async () => {
    const target = path.join(dir, 'missing', 'deeper');
    const s = await directoryStatus(target);
    expect(s).toMatchObject({ exists: false, writable: true, nearestExisting: dir, sizeBytes: 0 });
    expect(directoryCheck('DEVICELAB_CACHE', s).summary).toContain('created on first use');
    expect((await directoryStatus(target)).exists).toBe(false);
  });
  it('an unwritable directory fails when required, else warns', () => {
    const s = { path: '/x', exists: true, writable: false, sizeBytes: 0, files: 0, truncated: false };
    expect(directoryCheck('DEVICELAB_CACHE', s, { required: true }).status).toBe('fail');
    expect(directoryCheck('DEVICELAB_CACHE', s).status).toBe('warn');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(2_500_000_000)).toBe('2.5 GB');
  });
});
