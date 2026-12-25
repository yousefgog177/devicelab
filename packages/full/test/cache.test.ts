import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BrowserCache,
  type CacheKey,
  cftExecutable,
  type Downloader,
  type Extractor,
  type InstallSource,
  type SignatureVerifier,
} from '../src/acquisition/cache.js';

/**
 * No browser is downloaded: the fake downloader writes a small JSON "archive" whose `files` the fake extractor
 * materialises, so digests, locking, extraction and eviction run against real files in a temp directory.
 */
function fakeArchive(files: Record<string, string>): Buffer {
  return Buffer.from(JSON.stringify({ files }));
}

class FakeDownloader implements Downloader {
  calls = 0;
  constructor(
    public bytes: Buffer,
    private readonly delayMs = 0,
  ) {}
  async download(_url: string, dest: string) {
    this.calls++;
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    await writeFile(dest, this.bytes);
  }
}

const jsonExtractor: Extractor = {
  async extract(archive, destDir) {
    const { files } = JSON.parse(await readFile(archive, 'utf8')) as { files: Record<string, string> };
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(destDir, rel);
      await mkdir(path.dirname(p), { recursive: true });
      await writeFile(p, content);
    }
  },
};

const key: CacheKey = { browser: 'chrome', version: '159.0.8154.112', platform: 'win64' };
const exe = cftExecutable('win64');
const archive = fakeArchive({ [exe]: 'MZ fake chrome', 'chrome-win64/159.0.8154.112.manifest': '<xml/>' });
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const src = (over: Partial<InstallSource> = {}): InstallSource => ({
  url: 'https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/win64/chrome-win64.zip',
  format: 'zip',
  executable: exe,
  ...over,
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'devicelab-cache-test-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('browser cache manager', () => {
  it('installs into browsers/<name>/<version>/<platform>/ and records the digest on first download', async () => {
    const dl = new FakeDownloader(archive);
    const cache = new BrowserCache({ root, downloader: dl, extractor: jsonExtractor });
    const meta = await cache.install(key, src());
    expect(meta.executablePath).toBe(path.join(root, 'browsers', 'chrome', '159.0.8154.112', 'win64', exe));
    expect(await readFile(meta.executablePath, 'utf8')).toBe('MZ fake chrome');
    expect(meta.archiveSha256).toBe(sha256(archive));
    expect(meta.signature.status).toBe('not-checked');
    const lock = await cache.readLockfile();
    expect(lock.entries['chrome@159.0.8154.112/win64']).toMatchObject({
      sha256: sha256(archive),
      digestSource: 'first-download',
    });
    // temp directory and lock file are cleaned up
    expect(await stat(path.join(root, 'tmp')).then((s) => s.isDirectory())).toBe(true);
    await expect(stat(path.join(root, 'locks', 'chrome-159.0.8154.112-win64.lock'))).rejects.toThrow();
  });

  it('serves cache hits without downloading, and lists the version index', async () => {
    const dl = new FakeDownloader(archive);
    const cache = new BrowserCache({ root, downloader: dl, extractor: jsonExtractor });
    await cache.install(key, src());
    const hit = await cache.lookup(key);
    expect(hit?.executablePath).toContain('chrome.exe');
    await cache.install(key, src());
    expect(dl.calls).toBe(1);
    const list = await cache.list();
    expect(list.map((m) => `${m.browser}@${m.version}/${m.platform}`)).toEqual(['chrome@159.0.8154.112/win64']);
    expect(await cache.lookup({ ...key, version: '1.0.0.0' })).toBeUndefined();
  });

  it('downloads once for 50 concurrent requests of the same uncached build', async () => {
    const dl = new FakeDownloader(archive, 20);
    const cache = new BrowserCache({ root, downloader: dl, extractor: jsonExtractor });
    const results = await Promise.all(Array.from({ length: 50 }, () => cache.install(key, src())));
    expect(dl.calls).toBe(1);
    expect(new Set(results.map((r) => r.executablePath)).size).toBe(1);
  });

  it('serialises installs across cache instances (processes) with the lock file', async () => {
    const dl1 = new FakeDownloader(archive, 30);
    const dl2 = new FakeDownloader(archive, 30);
    const a = new BrowserCache({ root, downloader: dl1, extractor: jsonExtractor, lockPollMs: 5 });
    const b = new BrowserCache({ root, downloader: dl2, extractor: jsonExtractor, lockPollMs: 5 });
    await Promise.all([a.install(key, src()), b.install(key, src())]);
    expect(dl1.calls + dl2.calls).toBe(1);
  });

  it('rejects a tampered artifact (one flipped byte) against devicelab.lock', async () => {
    const lockfilePath = path.join(root, 'project', 'devicelab.lock');
    const first = new BrowserCache({
      root,
      lockfilePath,
      downloader: new FakeDownloader(archive),
      extractor: jsonExtractor,
    });
    await first.install(key, src());
    await rm(first.entryDir(key), { recursive: true });

    const tampered = Buffer.from(archive);
    tampered[10] = (tampered[10] ?? 0) ^ 0x01;
    const second = new BrowserCache({
      root,
      lockfilePath,
      downloader: new FakeDownloader(tampered),
      extractor: jsonExtractor,
    });
    await expect(second.install(key, src())).rejects.toMatchObject({ code: 'EB_INTEGRITY' });
    expect(await second.lookup(key)).toBeUndefined();
  });

  it('checks the vendor digest on first download', async () => {
    const cache = new BrowserCache({ root, downloader: new FakeDownloader(archive), extractor: jsonExtractor });
    await expect(
      cache.install(key, src({ digest: { algorithm: 'sha256', value: '0'.repeat(64) } })),
    ).rejects.toMatchObject({ code: 'EB_INTEGRITY' });
    const ok = await cache.install(key, src({ digest: { algorithm: 'sha256', value: sha256(archive).toUpperCase() } }));
    expect(ok.archiveSha256).toBe(sha256(archive));
    expect((await cache.readLockfile()).entries['chrome@159.0.8154.112/win64']?.digestSource).toBe('vendor');
  });

  it('refuses builds whose code signature is invalid', async () => {
    const verifier: SignatureVerifier = { verify: async () => ({ status: 'invalid', detail: 'untrusted root' }) };
    const cache = new BrowserCache({
      root,
      downloader: new FakeDownloader(archive),
      extractor: jsonExtractor,
      signatureVerifier: verifier,
    });
    await expect(cache.install(key, src())).rejects.toMatchObject({ code: 'EB_INTEGRITY' });
  });

  it('fails when the archive lacks the executable', async () => {
    const cache = new BrowserCache({ root, downloader: new FakeDownloader(archive), extractor: jsonExtractor });
    await expect(cache.install(key, src({ executable: 'chrome-win64/missing.exe' }))).rejects.toMatchObject({
      code: 'EB_COMPONENT_MISSING',
    });
  });

  it('verify() detects a modified installed file', async () => {
    const cache = new BrowserCache({ root, downloader: new FakeDownloader(archive), extractor: jsonExtractor });
    const meta = await cache.install(key, src());
    expect((await cache.verify(key)).ok).toBe(true);
    await writeFile(meta.executablePath, 'MZ fake chrome!');
    expect((await cache.verify(key)).ok).toBe(false);
  });

  it('evicts least recently used builds above the budget, keeping pinned ones', async () => {
    let t = Date.parse('2026-12-01T00:00:00Z');
    const now = () => {
      t += 60_000;
      return new Date(t);
    };
    const lockfilePath = path.join(root, 'unpinned.lock');
    const cache = new BrowserCache({
      root,
      lockfilePath,
      downloader: new FakeDownloader(archive),
      extractor: jsonExtractor,
      now,
    });
    const keys = ['157.0.1.1', '158.0.1.1', '159.0.1.1'].map((version) => ({ ...key, version }));
    for (const k of keys) await cache.install(k, src());
    await rm(lockfilePath); // nothing pinned by a lockfile
    await cache.lookup(keys[0] as CacheKey); // 157 becomes most recently used
    const size = (await cache.list())[0]?.sizeBytes ?? 0;
    const removed = await cache.gc({ maxBytes: size * 2, keep: ['chrome@159.0.1.1/win64'] });
    expect(removed).toEqual(['chrome@158.0.1.1/win64']);
    const left = (await cache.list()).map((m) => m.version);
    expect(left).toEqual(['157.0.1.1', '159.0.1.1']);
  });
});
