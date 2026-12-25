/**
 * The browser cache manager (plans/04 §2.3).
 *
 *   <root>/browsers/<browser>/<version>/<platform>/   extracted build + .devicelab-meta.json
 *   <root>/locks/                                     per-entry lock files
 *   <root>/devicelab.lock (or a project lockfile)      key -> URL -> digest
 *
 * Integrity: the archive is downloaded into a temporary directory under the cache root, its digest compared with
 * the lockfile (or, on first download, the vendor's published digest; with neither, the digest is recorded:
 * trust on first download), its code signature checked through the injected verifier, then extracted and moved into
 * place with an atomic rename. A digest of the extracted tree is stored so `verify()` detects later tampering.
 *
 * Concurrency: concurrent installs of one entry in this process share one promise; across processes an exclusive
 * lock file (`open(..., 'wx')`) serialises them and waiters pick up the finished entry.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DeviceLabError } from '../errors.js';
import type { CachePlatform } from './platform.js';
import type { VendorDownload } from './vendors.js';

export interface CacheKey {
  browser: string;
  version: string;
  platform: CachePlatform;
}

export interface LockEntry {
  url: string;
  sha256: string;
  sha512?: string;
  size: number;
  signer?: string;
  digestSource: 'vendor' | 'first-download';
  recordedAt: string;
}

export interface Lockfile {
  lockfileVersion: 1;
  entries: Record<string, LockEntry>;
}

export interface CacheMeta {
  browser: string;
  version: string;
  platform: CachePlatform;
  url: string;
  archiveSha256: string;
  /** SHA-256 over the sorted list of (relative path, file SHA-256) of the extracted tree. */
  treeSha256: string;
  /** Executable path relative to the entry directory. */
  executable: string;
  sizeBytes: number;
  installedAt: string;
  lastUsed: string;
  signature: SignatureResult;
}

export interface SignatureResult {
  status: 'valid' | 'invalid' | 'not-checked';
  signer?: string;
  detail?: string;
}

export interface Downloader {
  download(url: string, destFile: string, signal?: AbortSignal): Promise<void>;
}

export interface Extractor {
  extract(archive: string, destDir: string, format: VendorDownload['format']): Promise<void>;
}

/** Authenticode (WinVerifyTrust), `codesign --verify --deep --strict`, or GPG, per platform. Not implemented here. */
export interface SignatureVerifier {
  verify(executable: string): Promise<SignatureResult>;
}

export interface InstallSource {
  url: string;
  format: VendorDownload['format'];
  /** Executable path inside the extracted archive, e.g. `chrome-win64/chrome.exe`. */
  executable: string;
  digest?: { algorithm: 'sha256' | 'sha512'; value: string };
}

export interface BrowserCacheOptions {
  root?: string;
  lockfilePath?: string;
  downloader?: Downloader;
  extractor?: Extractor;
  signatureVerifier?: SignatureVerifier;
  now?: () => Date;
  /** Lock files older than this are considered abandoned. */
  staleLockMs?: number;
  lockPollMs?: number;
}

export function defaultCacheRoot(env: Record<string, string | undefined> = process.env): string {
  return env.DEVICELAB_CACHE ?? path.join(os.homedir(), '.cache', 'devicelab');
}

export function fetchDownloader(fetchImpl: typeof fetch = fetch): Downloader {
  return {
    async download(url, destFile, signal) {
      const res = await fetchImpl(url, signal ? { signal } : {});
      if (!res.ok || !res.body) throw new DeviceLabError('EB_NETWORK', `GET ${url} returned HTTP ${res.status}`);
      await pipeline(
        Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
        createWriteStream(destFile),
      );
    },
  };
}

/** Extracts with the system `tar` (bsdtar reads ZIP on Windows 10+ and macOS); Linux ZIPs use `unzip`. */
export const systemExtractor: Extractor = {
  extract(archive, destDir, format) {
    const [cmd, args] =
      format === 'zip' && process.platform === 'linux'
        ? ['unzip', ['-q', archive, '-d', destDir]]
        : format === 'zip' || format === 'tar.xz'
          ? ['tar', ['-xf', archive, '-C', destDir]]
          : [undefined, []];
    if (!cmd) {
      return Promise.reject(
        new DeviceLabError(
          'EB_COMPONENT_MISSING',
          `extracting ${format} archives is not implemented (MSI, PKG, DMG, DEB)`,
        ),
      );
    }
    return new Promise((resolve, reject) => {
      execFile(cmd, args as string[], { windowsHide: true }, (err) => (err ? reject(err) : resolve()));
    });
  },
};

export const noSignatureCheck: SignatureVerifier = {
  async verify() {
    return { status: 'not-checked', detail: 'no signature verifier configured' };
  },
};

export async function fileDigest(file: string, algorithm: 'sha256' | 'sha512' = 'sha256'): Promise<string> {
  const h = createHash(algorithm);
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

async function walk(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full, base)));
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/** Digest of an extracted tree, excluding devicelab's own metadata file. */
export async function treeDigest(dir: string): Promise<{ sha256: string; bytes: number }> {
  const files = (await walk(dir)).filter((f) => f !== META_FILE).sort();
  const h = createHash('sha256');
  let bytes = 0;
  for (const f of files) {
    const full = path.join(dir, f);
    bytes += (await stat(full)).size;
    h.update(`${f}\0${await fileDigest(full)}\n`);
  }
  return { sha256: h.digest('hex'), bytes };
}

const META_FILE = '.devicelab-meta.json';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BrowserCache {
  readonly root: string;
  readonly lockfilePath: string;
  private readonly downloader: Downloader;
  private readonly extractor: Extractor;
  private readonly verifier: SignatureVerifier;
  private readonly now: () => Date;
  private readonly staleLockMs: number;
  private readonly lockPollMs: number;
  private readonly inflight = new Map<string, Promise<CacheMeta>>();

  constructor(opts: BrowserCacheOptions = {}) {
    this.root = opts.root ?? defaultCacheRoot();
    this.lockfilePath = opts.lockfilePath ?? path.join(this.root, 'devicelab.lock');
    this.downloader = opts.downloader ?? fetchDownloader();
    this.extractor = opts.extractor ?? systemExtractor;
    this.verifier = opts.signatureVerifier ?? noSignatureCheck;
    this.now = opts.now ?? (() => new Date());
    this.staleLockMs = opts.staleLockMs ?? 30 * 60_000;
    this.lockPollMs = opts.lockPollMs ?? 250;
  }

  static keyString(k: CacheKey): string {
    return `${k.browser}@${k.version}/${k.platform}`;
  }

  entryDir(k: CacheKey): string {
    return path.join(this.root, 'browsers', k.browser, k.version, k.platform);
  }

  private lockPath(k: CacheKey): string {
    return path.join(this.root, 'locks', `${k.browser}-${k.version}-${k.platform}.lock`);
  }

  async readLockfile(): Promise<Lockfile> {
    try {
      return JSON.parse(await readFile(this.lockfilePath, 'utf8')) as Lockfile;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { lockfileVersion: 1, entries: {} };
      throw e;
    }
  }

  private async writeLockfile(lock: Lockfile): Promise<void> {
    const sorted: Lockfile = {
      lockfileVersion: 1,
      entries: Object.fromEntries(Object.entries(lock.entries).sort(([a], [b]) => a.localeCompare(b))),
    };
    await mkdir(path.dirname(this.lockfilePath), { recursive: true });
    const tmp = `${this.lockfilePath}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(sorted, null, 2)}\n`);
    await rename(tmp, this.lockfilePath);
  }

  private async readMeta(k: CacheKey): Promise<CacheMeta | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.entryDir(k), META_FILE), 'utf8')) as CacheMeta;
    } catch {
      return undefined;
    }
  }

  /** Cache hit: returns the entry (and records the use) when its metadata and executable are present. */
  async lookup(k: CacheKey): Promise<(CacheMeta & { executablePath: string }) | undefined> {
    const meta = await this.readMeta(k);
    if (!meta) return undefined;
    const executablePath = path.join(this.entryDir(k), meta.executable);
    try {
      await stat(executablePath);
    } catch {
      return undefined;
    }
    meta.lastUsed = this.now().toISOString();
    await writeFile(path.join(this.entryDir(k), META_FILE), JSON.stringify(meta, null, 2)).catch(() => undefined);
    return { ...meta, executablePath };
  }

  /** Installs an entry, or returns it when it is already cached. Concurrent calls share one download. */
  install(k: CacheKey, src: InstallSource, signal?: AbortSignal): Promise<CacheMeta & { executablePath: string }> {
    const id = BrowserCache.keyString(k);
    let p = this.inflight.get(id);
    if (!p) {
      p = this.installOnce(k, src, signal).finally(() => this.inflight.delete(id));
      this.inflight.set(id, p);
    }
    return p.then((meta) => ({ ...meta, executablePath: path.join(this.entryDir(k), meta.executable) }));
  }

  private async acquireLock(k: CacheKey): Promise<() => Promise<void>> {
    const file = this.lockPath(k);
    await mkdir(path.dirname(file), { recursive: true });
    for (;;) {
      try {
        const fh = await open(file, 'wx');
        await fh.writeFile(JSON.stringify({ pid: process.pid, at: this.now().toISOString() }));
        await fh.close();
        return () => rm(file, { force: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const st = await stat(file).catch(() => undefined);
        if (st && Date.now() - st.mtimeMs > this.staleLockMs) {
          await rm(file, { force: true });
          continue;
        }
        if (await this.readMeta(k)) return async () => undefined; // another process finished it
        await sleep(this.lockPollMs);
      }
    }
  }

  private async installOnce(k: CacheKey, src: InstallSource, signal?: AbortSignal): Promise<CacheMeta> {
    const existing = await this.lookup(k);
    if (existing) return existing;
    const release = await this.acquireLock(k);
    const tmpRoot = path.join(this.root, 'tmp');
    let work: string | undefined;
    try {
      const done = await this.lookup(k);
      if (done) return done;
      await mkdir(tmpRoot, { recursive: true });
      work = await mkdtemp(path.join(tmpRoot, `${k.browser}-${k.version}-`));
      const archive = path.join(work, `archive.${src.format}`);
      await this.downloader.download(src.url, archive, signal);

      const id = BrowserCache.keyString(k);
      const lock = await this.readLockfile();
      const pinned = lock.entries[id];
      const sha256 = await fileDigest(archive, 'sha256');
      const size = (await stat(archive)).size;
      let digestSource: LockEntry['digestSource'] = 'first-download';
      let sha512: string | undefined;
      if (pinned) {
        if (pinned.sha256 !== sha256) {
          throw new DeviceLabError(
            'EB_INTEGRITY',
            `${id}: SHA-256 ${sha256} does not match devicelab.lock (${pinned.sha256}); refusing to install`,
          );
        }
        digestSource = pinned.digestSource;
      } else if (src.digest) {
        const actual = src.digest.algorithm === 'sha256' ? sha256 : await fileDigest(archive, 'sha512');
        if (actual !== src.digest.value.toLowerCase()) {
          throw new DeviceLabError(
            'EB_INTEGRITY',
            `${id}: ${src.digest.algorithm} ${actual} does not match the vendor digest ${src.digest.value}`,
          );
        }
        if (src.digest.algorithm === 'sha512') sha512 = actual;
        digestSource = 'vendor';
      }

      const extracted = path.join(work, 'extracted');
      await mkdir(extracted, { recursive: true });
      await this.extractor.extract(archive, extracted, src.format);
      const exe = path.join(extracted, src.executable);
      try {
        await stat(exe);
      } catch {
        throw new DeviceLabError('EB_COMPONENT_MISSING', `${id}: ${src.executable} is not in the archive`);
      }
      const signature = await this.verifier.verify(exe);
      if (signature.status === 'invalid') {
        throw new DeviceLabError('EB_INTEGRITY', `${id}: code signature invalid (${signature.detail ?? 'no detail'})`);
      }
      const tree = await treeDigest(extracted);
      const nowIso = this.now().toISOString();
      const meta: CacheMeta = {
        browser: k.browser,
        version: k.version,
        platform: k.platform,
        url: src.url,
        archiveSha256: sha256,
        treeSha256: tree.sha256,
        executable: src.executable,
        sizeBytes: tree.bytes,
        installedAt: nowIso,
        lastUsed: nowIso,
        signature,
      };
      await writeFile(path.join(extracted, META_FILE), JSON.stringify(meta, null, 2));
      const dest = this.entryDir(k);
      await mkdir(path.dirname(dest), { recursive: true });
      await rm(dest, { recursive: true, force: true });
      await rename(extracted, dest);

      if (!pinned) {
        const entry: LockEntry = { url: src.url, sha256, size, digestSource, recordedAt: nowIso };
        if (sha512) entry.sha512 = sha512;
        if (signature.signer) entry.signer = signature.signer;
        const fresh = await this.readLockfile();
        fresh.entries[id] = entry;
        await this.writeLockfile(fresh);
      }
      return meta;
    } finally {
      if (work) await rm(work, { recursive: true, force: true });
      await release();
    }
  }

  /** The version index: every cached build with its size and last use. */
  async list(): Promise<CacheMeta[]> {
    const out: CacheMeta[] = [];
    const browsersDir = path.join(this.root, 'browsers');
    const names = await readdir(browsersDir).catch(() => [] as string[]);
    for (const browser of names) {
      for (const version of await readdir(path.join(browsersDir, browser)).catch(() => [] as string[])) {
        for (const platform of await readdir(path.join(browsersDir, browser, version)).catch(() => [] as string[])) {
          const meta = await this.readMeta({ browser, version, platform: platform as CachePlatform });
          if (meta) out.push(meta);
        }
      }
    }
    return out.sort((a, b) => BrowserCache.keyString(a).localeCompare(BrowserCache.keyString(b)));
  }

  /** Re-hashes an installed entry's tree and compares it with the digest recorded at install time. */
  async verify(k: CacheKey): Promise<{ ok: boolean; expected?: string; actual?: string }> {
    const meta = await this.readMeta(k);
    if (!meta) return { ok: false };
    const { sha256 } = await treeDigest(this.entryDir(k));
    return { ok: sha256 === meta.treeSha256, expected: meta.treeSha256, actual: sha256 };
  }

  /** Least-recently-used eviction above `maxBytes`, never removing kept keys (lockfile or profile versions). */
  async gc(opts: { maxBytes: number; keep?: Iterable<string> }): Promise<string[]> {
    const keep = new Set(opts.keep ?? []);
    const lock = await this.readLockfile();
    for (const id of Object.keys(lock.entries)) keep.add(id);
    const entries = await this.list();
    let total = entries.reduce((s, e) => s + e.sizeBytes, 0);
    const removed: string[] = [];
    for (const e of [...entries].sort((a, b) => a.lastUsed.localeCompare(b.lastUsed))) {
      if (total <= opts.maxBytes) break;
      const id = BrowserCache.keyString(e);
      if (keep.has(id)) continue;
      await rm(this.entryDir(e), { recursive: true, force: true });
      total -= e.sizeBytes;
      removed.push(id);
    }
    return removed;
  }
}

/** Executable path inside a Chrome for Testing archive. */
export function cftExecutable(
  platform: string,
  artifact: 'chrome' | 'chromedriver' | 'chrome-headless-shell' = 'chrome',
): string {
  const dir = `${artifact}-${platform}`;
  if (platform.startsWith('win')) return `${dir}/${artifact}.exe`;
  if (platform.startsWith('mac') && artifact === 'chrome') {
    return `${dir}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
  }
  return `${dir}/${artifact}`;
}
