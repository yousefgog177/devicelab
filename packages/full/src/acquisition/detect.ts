/**
 * Detection of locally installed browsers (Chrome, Edge, Brave, Firefox) and their versions.
 *
 * Versions are read from files, never by starting the browser:
 * - Windows: the executable's VS_FIXEDFILEINFO, falling back to the version-named directory next to it;
 * - macOS: the bundle's Info.plist (`CFBundleShortVersionString`), Firefox's application.ini;
 * - Linux: Firefox's application.ini; for the Chromium family an optional `--version` probe, which on Linux prints
 *   the version and exits without opening a window. It is injectable and off unless a runner is passed.
 */
import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserName, Channel, OsName } from '../types.js';
import { compareVersions, majorOf, newestVersion, parseVersion } from '../version.js';
import { readPeFileVersion } from './pe-version.js';

export interface DetectFs {
  exists(p: string): Promise<boolean>;
  readFile(p: string): Promise<Uint8Array>;
  readdir(p: string): Promise<string[]>;
}

export const nodeDetectFs: DetectFs = {
  async exists(p) {
    try {
      await stat(p);
      return true;
    } catch {
      return false;
    }
  },
  readFile: (p) => readFile(p),
  readdir: (p) => readdir(p),
};

/** Runs `<exe> --version` (Linux only) and returns stdout. */
export type VersionCommandRunner = (executable: string) => Promise<string>;

export const nodeVersionCommand: VersionCommandRunner = (executable) =>
  new Promise((resolve, reject) => {
    execFile(executable, ['--version'], { timeout: 10_000, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    );
  });

export type VersionSource =
  'pe-version-resource' | 'version-directory' | 'info-plist' | 'application-ini' | 'version-command' | 'unknown';

export interface InstalledBrowser {
  name: BrowserName;
  channel: Channel;
  executablePath: string;
  /** Product version (Brave: `1.101.68`; others: the full engine version). */
  version?: string;
  /** Engine version for Chromium-family browsers (`159.0.8154.112`, Brave `159.1.101.68`). */
  engineVersion?: string;
  chromiumMajor?: number;
  versionSource: VersionSource;
  /** Install scope on Windows (`machine` = Program Files, `user` = LocalAppData). */
  scope?: 'machine' | 'user';
}

export interface DetectOptions {
  os: OsName;
  env?: Record<string, string | undefined>;
  fs?: DetectFs;
  /** Linux Chromium-family version probe. Omit to skip it (the version is then unknown). */
  versionCommand?: VersionCommandRunner;
  browsers?: BrowserName[];
}

interface Candidate {
  name: BrowserName;
  channel: Channel;
  executablePath: string;
  scope?: 'machine' | 'user';
  /** macOS bundle root. */
  bundle?: string;
}

function windowsCandidates(env: Record<string, string | undefined>): Candidate[] {
  const pf = env.ProgramFiles ?? env.PROGRAMFILES ?? 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] ?? env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
  const local =
    env.LOCALAPPDATA ?? (env.USERPROFILE ? path.win32.join(env.USERPROFILE, 'AppData', 'Local') : undefined);
  const j = path.win32.join;
  const out: Candidate[] = [];
  const add = (name: BrowserName, channel: Channel, rel: string[], exe: string, roots: ('pf' | 'pf86' | 'local')[]) => {
    for (const r of roots) {
      const root = r === 'pf' ? pf : r === 'pf86' ? pf86 : local;
      if (!root) continue;
      out.push({ name, channel, executablePath: j(root, ...rel, exe), scope: r === 'local' ? 'user' : 'machine' });
    }
  };
  const all: ('pf' | 'pf86' | 'local')[] = ['pf', 'pf86', 'local'];
  add('chrome', 'stable', ['Google', 'Chrome', 'Application'], 'chrome.exe', all);
  add('chrome', 'beta', ['Google', 'Chrome Beta', 'Application'], 'chrome.exe', all);
  add('chrome', 'dev', ['Google', 'Chrome Dev', 'Application'], 'chrome.exe', all);
  add('chrome', 'canary', ['Google', 'Chrome SxS', 'Application'], 'chrome.exe', ['local']);
  add('edge', 'stable', ['Microsoft', 'Edge', 'Application'], 'msedge.exe', ['pf86', 'pf']);
  add('edge', 'beta', ['Microsoft', 'Edge Beta', 'Application'], 'msedge.exe', ['pf86', 'pf']);
  add('edge', 'dev', ['Microsoft', 'Edge Dev', 'Application'], 'msedge.exe', ['pf86', 'pf']);
  add('edge', 'canary', ['Microsoft', 'Edge SxS', 'Application'], 'msedge.exe', ['local']);
  add('brave', 'stable', ['BraveSoftware', 'Brave-Browser', 'Application'], 'brave.exe', all);
  add('brave', 'beta', ['BraveSoftware', 'Brave-Browser-Beta', 'Application'], 'brave.exe', all);
  add('brave', 'nightly', ['BraveSoftware', 'Brave-Browser-Nightly', 'Application'], 'brave.exe', all);
  add('firefox', 'stable', ['Mozilla Firefox'], 'firefox.exe', ['pf', 'pf86']);
  add('firefox', 'beta', ['Firefox Developer Edition'], 'firefox.exe', ['pf', 'pf86']);
  add('firefox', 'nightly', ['Firefox Nightly'], 'firefox.exe', ['pf', 'pf86']);
  return out;
}

function macCandidates(env: Record<string, string | undefined>): Candidate[] {
  const roots = ['/Applications', ...(env.HOME ? [path.posix.join(env.HOME, 'Applications')] : [])];
  const apps: [BrowserName, Channel, string, string][] = [
    ['chrome', 'stable', 'Google Chrome.app', 'Google Chrome'],
    ['chrome', 'beta', 'Google Chrome Beta.app', 'Google Chrome Beta'],
    ['chrome', 'dev', 'Google Chrome Dev.app', 'Google Chrome Dev'],
    ['chrome', 'canary', 'Google Chrome Canary.app', 'Google Chrome Canary'],
    ['edge', 'stable', 'Microsoft Edge.app', 'Microsoft Edge'],
    ['edge', 'beta', 'Microsoft Edge Beta.app', 'Microsoft Edge Beta'],
    ['edge', 'dev', 'Microsoft Edge Dev.app', 'Microsoft Edge Dev'],
    ['edge', 'canary', 'Microsoft Edge Canary.app', 'Microsoft Edge Canary'],
    ['brave', 'stable', 'Brave Browser.app', 'Brave Browser'],
    ['brave', 'beta', 'Brave Browser Beta.app', 'Brave Browser Beta'],
    ['brave', 'nightly', 'Brave Browser Nightly.app', 'Brave Browser Nightly'],
    ['firefox', 'stable', 'Firefox.app', 'firefox'],
    ['firefox', 'beta', 'Firefox Developer Edition.app', 'firefox'],
    ['firefox', 'nightly', 'Firefox Nightly.app', 'firefox'],
  ];
  const out: Candidate[] = [];
  for (const root of roots) {
    for (const [name, channel, app, exe] of apps) {
      const bundle = path.posix.join(root, app);
      out.push({ name, channel, bundle, executablePath: path.posix.join(bundle, 'Contents', 'MacOS', exe) });
    }
  }
  return out;
}

function linuxCandidates(): Candidate[] {
  const list: [BrowserName, Channel, string][] = [
    ['chrome', 'stable', '/opt/google/chrome/chrome'],
    ['chrome', 'beta', '/opt/google/chrome-beta/chrome'],
    ['chrome', 'dev', '/opt/google/chrome-unstable/chrome'],
    ['edge', 'stable', '/opt/microsoft/msedge/msedge'],
    ['edge', 'beta', '/opt/microsoft/msedge-beta/msedge'],
    ['edge', 'dev', '/opt/microsoft/msedge-dev/msedge'],
    ['brave', 'stable', '/opt/brave.com/brave/brave'],
    ['brave', 'beta', '/opt/brave.com/brave-beta/brave'],
    ['brave', 'nightly', '/opt/brave.com/brave-nightly/brave'],
    ['firefox', 'stable', '/usr/lib/firefox/firefox'],
    ['firefox', 'stable', '/usr/lib64/firefox/firefox'],
    ['firefox', 'stable', '/opt/firefox/firefox'],
    ['firefox', 'stable', '/snap/firefox/current/usr/lib/firefox/firefox'],
  ];
  return list.map(([name, channel, executablePath]) => ({ name, channel, executablePath }));
}

/** Splits Brave's engine-style version (`159.1.101.68`) into the Chromium major and Brave's own version. */
export function splitBraveVersion(v: string): { braveVersion: string; chromiumMajor?: number } {
  const parts = v.split('.');
  if (parts.length === 4 && Number(parts[0]) >= 100) {
    return { braveVersion: parts.slice(1).join('.'), chromiumMajor: Number(parts[0]) };
  }
  return { braveVersion: v };
}

export function parseIni(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const m = /^\[(.+)\]$/.exec(line);
    if (m?.[1]) {
      section = m[1];
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      out[section] ??= {};
      const sec = out[section];
      if (sec) sec[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }
  return out;
}

export function plistString(xml: string, key: string): string | undefined {
  const re = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`);
  return re.exec(xml)?.[1];
}

const decoder = new TextDecoder();

async function readVersion(
  c: Candidate,
  os: OsName,
  fs: DetectFs,
  versionCommand: VersionCommandRunner | undefined,
): Promise<{ raw?: string; source: VersionSource }> {
  if (c.name === 'firefox') {
    const dir = os === 'macos' && c.bundle ? path.posix.join(c.bundle, 'Contents', 'Resources') : undefined;
    const p = os === 'windows' ? path.win32 : path.posix;
    const ini = p.join(dir ?? p.dirname(c.executablePath), 'application.ini');
    if (await fs.exists(ini)) {
      const v = parseIni(decoder.decode(await fs.readFile(ini))).App?.Version;
      if (v) return { raw: v, source: 'application-ini' };
    }
    return { source: 'unknown' };
  }
  if (os === 'windows') {
    try {
      const v = readPeFileVersion(await fs.readFile(c.executablePath));
      if (v) return { raw: v, source: 'pe-version-resource' };
    } catch {
      // fall through to the directory listing
    }
    const dirs = (await fs.readdir(path.win32.dirname(c.executablePath))).filter((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d));
    const v = newestVersion(dirs);
    if (v) return { raw: v, source: 'version-directory' };
    return { source: 'unknown' };
  }
  if (os === 'macos' && c.bundle) {
    const plist = path.posix.join(c.bundle, 'Contents', 'Info.plist');
    if (await fs.exists(plist)) {
      const v = plistString(decoder.decode(await fs.readFile(plist)), 'CFBundleShortVersionString');
      if (v) return { raw: v, source: 'info-plist' };
    }
    return { source: 'unknown' };
  }
  if (versionCommand) {
    try {
      const m = /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(await versionCommand(c.executablePath));
      if (m?.[1]) return { raw: m[1], source: 'version-command' };
    } catch {
      // unknown version
    }
  }
  return { source: 'unknown' };
}

/** Finds installed browsers at their conventional locations. */
export async function detectInstalledBrowsers(opts: DetectOptions): Promise<InstalledBrowser[]> {
  const fs = opts.fs ?? nodeDetectFs;
  const env = opts.env ?? process.env;
  const candidates =
    opts.os === 'windows' ? windowsCandidates(env) : opts.os === 'macos' ? macCandidates(env) : linuxCandidates();
  const out: InstalledBrowser[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (opts.browsers && !opts.browsers.includes(c.name)) continue;
    const key = c.executablePath.toLowerCase();
    if (seen.has(key) || !(await fs.exists(c.executablePath))) continue;
    seen.add(key);
    const { raw, source } = await readVersion(c, opts.os, fs, opts.versionCommand);
    const found: InstalledBrowser = {
      name: c.name,
      channel: c.channel,
      executablePath: c.executablePath,
      versionSource: source,
    };
    if (c.scope) found.scope = c.scope;
    if (raw) {
      if (c.name === 'brave') {
        const { braveVersion, chromiumMajor } = splitBraveVersion(raw);
        found.version = braveVersion;
        found.engineVersion = raw;
        if (chromiumMajor !== undefined) found.chromiumMajor = chromiumMajor;
      } else {
        found.version = raw;
        if (c.name !== 'firefox') {
          found.engineVersion = raw;
          found.chromiumMajor = majorOf(raw);
        }
      }
    }
    out.push(found);
  }
  return out;
}

export interface ExecutableVersionOptions {
  os: OsName;
  /** The browser the executable is (default a Chromium-family browser; `firefox` reads application.ini). */
  name?: BrowserName;
  fs?: DetectFs;
  /** Linux Chromium-family version probe. Omit to skip it (the version is then unknown). */
  versionCommand?: VersionCommandRunner;
}

/**
 * The version of a browser executable at any path (for example one given by `executablePath`), read from files like
 * {@link detectInstalledBrowsers} does, never by starting it. Undefined when it cannot be read.
 */
export async function executableVersion(
  executablePath: string,
  opts: ExecutableVersionOptions,
): Promise<{ version: string; source: VersionSource } | undefined> {
  const fs = opts.fs ?? nodeDetectFs;
  const bundle = opts.os === 'macos' ? /^(.*?\.app)\/Contents\/MacOS\//.exec(executablePath)?.[1] : undefined;
  const c: Candidate = {
    name: opts.name ?? 'chromium',
    channel: 'stable',
    executablePath,
    ...(bundle ? { bundle } : {}),
  };
  try {
    const { raw, source } = await readVersion(c, opts.os, fs, opts.versionCommand);
    return raw ? { version: raw, source } : undefined;
  } catch {
    return undefined;
  }
}

/** What {@link selectInstalledBrowser} looks for: the planned browser, version and (optionally) channel. */
export interface WantedBrowser {
  name: BrowserName;
  /** Product version as a profile names it (`159.0.4402.72`; Brave `1.101.67`). */
  version: string;
  channel?: Channel;
}

export interface InstalledBrowserChoice {
  browser: InstalledBrowser;
  /**
   * `exact`: the installed version is the wanted one. `release-line`: another build of the same release line
   * ({@link releaseLineOf}); the caller runs it as not the pinned build (`approximate` / `version-mismatch`).
   */
  match: 'exact' | 'release-line';
}

/**
 * The release line of a version, within which a local install may stand in for the pinned build: the major for Chrome,
 * Chromium and Edge (`159`), Brave's major.minor (`1.101`, which follows one Chromium major). Undefined for Firefox,
 * whose releases are not compared this way, and for a version that does not have those components.
 */
export function releaseLineOf(name: BrowserName, version: string): string | undefined {
  if (name === 'firefox') return undefined;
  if (name === 'brave') {
    // An engine-style Brave version (`159.1.101.68`) carries the Chromium major in front of Brave's own version.
    const parts = parseVersion(splitBraveVersion(version).braveVersion);
    return parts.length === 3 ? `${parts[0]}.${parts[1]}` : undefined;
  }
  const parts = parseVersion(version);
  return parts.length === 4 ? String(parts[0]) : undefined;
}

/**
 * Picks the installed browser to run for a planned browser (ADR 0003 section 3, "Local install"):
 * 1. an install of exactly the wanted version (its product or engine version);
 * 2. else an install of the same browser and release line ({@link releaseLineOf}), for example Edge 159.0.4402.78 for
 *    a pinned 159.0.4402.72 or Brave 1.101.68 for 1.101.67: the wanted channel first, then the newest version.
 * Firefox, installs of another browser and installs whose version could not be read never match by release line.
 */
export function selectInstalledBrowser(
  installed: readonly InstalledBrowser[],
  want: WantedBrowser,
): InstalledBrowserChoice | undefined {
  const same = installed.filter((b) => b.name === want.name);
  const exact = same.find((b) => b.engineVersion === want.version || b.version === want.version);
  if (exact) return { browser: exact, match: 'exact' };
  const line = releaseLineOf(want.name, want.version);
  if (line === undefined) return undefined;
  const candidates = same.filter((b) => b.version !== undefined && releaseLineOf(b.name, b.version) === line);
  candidates.sort(
    (a, b) =>
      Number(b.channel === want.channel) - Number(a.channel === want.channel) ||
      compareVersions(b.version as string, a.version as string),
  );
  const best = candidates[0];
  return best ? { browser: best, match: 'release-line' } : undefined;
}
