/**
 * Read-only acquisition checks for `devicelab doctor`: installed and cached browsers against the pinned versions
 * (@devicelab/surface `PINNED_BROWSERS`), devicelab's own Chromium build (ADR 0015), and the state of a cache or
 * store directory. Nothing is downloaded, installed, created or started; versions are read from files.
 */
import { constants as fsConstants } from 'node:fs';
import { access, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { type BrowserPins, PINNED_BROWSERS } from '@devicelab/surface';
import type { BrowserName, OsName } from '../types.js';
import {
  type DetectFs,
  executableVersion,
  type InstalledBrowser,
  releaseLineOf,
  selectInstalledBrowser,
  type VersionCommandRunner,
} from './detect.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';

/** One check's verdict (the shape `devicelab doctor` prints). */
export interface AcquisitionCheck {
  status: CheckStatus;
  summary: string;
  fix?: string;
  details?: Record<string, unknown>;
}

/** A browser in the browser cache (`BrowserCache.list()` entries carry these). */
export interface CachedBrowser {
  browser: string;
  version: string;
}

export interface PinComparison extends AcquisitionCheck {
  name: Exclude<BrowserName, 'chromium'>;
  /** The pinned stable version. */
  pinned: string;
  /**
   * `exact`: the pinned build is installed or cached. `release-line`: another build of the same release line is
   * installed (a launch runs it with a `version-mismatch` reason). `missing`: neither.
   */
  match: 'exact' | 'release-line' | 'missing';
  /** Where the usable build is. */
  via?: 'cache' | 'local-install';
  found?: { version: string; channel?: string; executablePath?: string };
  /** Other local installs of the browser (another release line, or an unreadable version). */
  others: string[];
}

const PINNED_NAMES = ['chrome', 'edge', 'brave', 'firefox'] as const;

const installHint = (name: string, version: string) =>
  `install ${name} ${version} into the browser cache (DEVICELAB_CACHE), or pass --executable-path to an install`;

/**
 * Compares the local installs and the browser cache with the pinned stable versions: one result per pinned browser.
 * A Chromium-family install of the same release line ({@link releaseLineOf}) is usable with `version-mismatch`;
 * Firefox matches only exactly.
 */
export function comparePins(
  installed: readonly InstalledBrowser[],
  cached: readonly CachedBrowser[] = [],
  pins: BrowserPins = PINNED_BROWSERS,
): PinComparison[] {
  return PINNED_NAMES.map((name) => {
    const pinned = pins.browsers[name].stable;
    const same = installed.filter((b) => b.name === name);
    const others = same.map((b) => `${b.version ?? 'unknown version'} (${b.channel})`);
    const details = {
      pinned,
      installed: others,
      cached: cached.filter((c) => c.browser === name).map((c) => c.version),
    };
    if (cached.some((c) => c.browser === name && c.version === pinned)) {
      return {
        name,
        pinned,
        match: 'exact',
        via: 'cache',
        found: { version: pinned },
        others,
        status: 'ok',
        summary: `${pinned} in the browser cache (pinned)`,
        details,
      };
    }
    const choice = selectInstalledBrowser(same, { name, version: pinned, channel: 'stable' });
    if (choice) {
      const b = choice.browser;
      const version = b.version ?? pinned;
      const found = { version, channel: b.channel, executablePath: b.executablePath };
      const rest = others.filter((o) => o !== `${version} (${b.channel})`);
      if (choice.match === 'exact') {
        return {
          name,
          pinned,
          match: 'exact',
          via: 'local-install',
          found,
          others: rest,
          status: 'ok',
          summary: `${version} installed (${b.channel}), the pinned version`,
          details,
        };
      }
      return {
        name,
        pinned,
        match: 'release-line',
        via: 'local-install',
        found,
        others: rest,
        status: 'warn',
        summary: `${version} installed (${b.channel}), same release line as pinned ${pinned}: usable with version-mismatch`,
        fix: installHint(name, pinned),
        details,
      };
    }
    const line = releaseLineOf(name, pinned);
    return {
      name,
      pinned,
      match: 'missing',
      others,
      status: 'warn',
      summary: others.length
        ? `pinned ${pinned} missing; installed ${others.join(', ')} ${line === undefined ? 'is another version' : `is not release line ${line}`}`
        : `pinned ${pinned} missing (not installed, not cached)`,
      fix: installHint(name, pinned),
      details,
    };
  });
}

/** Whether any Chromium-family browser (Chrome, Edge, Brave) can run a full-engine session. */
export function usableChromium(comparisons: readonly PinComparison[]): AcquisitionCheck {
  const usable = comparisons.filter((c) => c.name !== 'firefox' && c.match !== 'missing');
  if (usable.length) {
    return {
      status: 'ok',
      summary: `full engine can launch: ${usable.map((c) => `${c.name} ${c.found?.version ?? c.pinned}${c.match === 'exact' ? '' : ' (version-mismatch)'}`).join(', ')}`,
    };
  }
  return {
    status: 'fail',
    summary: 'no Chromium-family browser at a pinned version or release line: full-engine launches fail',
    fix: `install Chrome ${PINNED_BROWSERS.browsers.chrome.stable} or Edge ${PINNED_BROWSERS.browsers.edge.stable}, or pass --executable-path`,
  };
}

/** Default output path of a local devicelab Chromium build on Windows (`gn gen out/Release` under `C:\src\chromium`). */
export const DEFAULT_DEVICELAB_BUILD_WINDOWS = 'C:\\src\\chromium\\src\\out\\Release\\chrome.exe';

export interface DevicelabBuildOptions {
  os: OsName;
  /** The configured build (`full.build`, `DEVICELAB_BUILD`). */
  build?: 'stock' | 'devicelab-chromium';
  /** The configured executable (`full.executablePath`, `DEVICELAB_EXECUTABLE_PATH`). */
  executablePath?: string;
  /** Where to look when none is configured (default {@link DEFAULT_DEVICELAB_BUILD_WINDOWS} on Windows). */
  defaultPath?: string;
  fs?: DetectFs;
  versionCommand?: VersionCommandRunner;
}

export interface DevicelabBuildCheck extends AcquisitionCheck {
  configured: boolean;
  path?: string;
  exists: boolean;
  version?: string;
}

/**
 * devicelab's patched Chromium build (ADR 0015): the configured executable when `full.build` is `devicelab-chromium`
 * (a missing one fails, as the launch would), else the default build output path when it exists (optional otherwise).
 */
export async function checkDevicelabBuild(opts: DevicelabBuildOptions): Promise<DevicelabBuildCheck> {
  const fs = opts.fs;
  const exists = async (p: string) => {
    if (fs) return fs.exists(p);
    try {
      await stat(p);
      return true;
    } catch {
      return false;
    }
  };
  const versionOf = async (p: string) =>
    (
      await executableVersion(p, {
        os: opts.os,
        ...(fs ? { fs } : {}),
        ...(opts.versionCommand ? { versionCommand: opts.versionCommand } : {}),
      })
    )?.version;
  const configured = opts.build === 'devicelab-chromium';
  const fallback = opts.defaultPath ?? (opts.os === 'windows' ? DEFAULT_DEVICELAB_BUILD_WINDOWS : undefined);
  if (configured) {
    const p = opts.executablePath;
    if (p === undefined) {
      return {
        configured,
        exists: false,
        status: 'fail',
        summary: 'full.build is devicelab-chromium but no executablePath is set',
        fix: `set DEVICELAB_EXECUTABLE_PATH (or --executable-path) to the build's chrome executable${fallback ? `, e.g. ${fallback}` : ''}`,
      };
    }
    if (!(await exists(p))) {
      return {
        configured,
        path: p,
        exists: false,
        status: 'fail',
        summary: `full.build is devicelab-chromium but ${p} does not exist`,
        fix: 'build Chromium with the devicelab patches (research/gpu-dataset/chromium-patches) or fix executablePath',
      };
    }
    const version = await versionOf(p);
    return {
      configured,
      path: p,
      exists: true,
      ...(version ? { version } : {}),
      status: 'ok',
      summary: `configured: ${p}${version ? ` (${version})` : ' (version not readable)'}`,
    };
  }
  if (fallback && (await exists(fallback))) {
    const version = await versionOf(fallback);
    return {
      configured,
      path: fallback,
      exists: true,
      ...(version ? { version } : {}),
      status: 'ok',
      summary: `found at ${fallback}${version ? ` (${version})` : ''}; not configured (DEVICELAB_BUILD=devicelab-chromium and DEVICELAB_EXECUTABLE_PATH use it)`,
    };
  }
  return {
    configured,
    exists: false,
    ...(fallback ? { path: fallback } : {}),
    status: 'ok',
    summary: 'not configured (optional: stock browsers are used)',
  };
}

export interface DirectoryStatus {
  path: string;
  exists: boolean;
  /** The directory (or, when it does not exist yet, its nearest existing parent) passes `access(W_OK)`. */
  writable: boolean;
  /** Nearest existing parent, when the directory does not exist. */
  nearestExisting?: string;
  /** Total size of the files under it, bytes (a lower bound when `truncated`). */
  sizeBytes: number;
  files: number;
  /** The walk stopped at `maxEntries`. */
  truncated: boolean;
}

/**
 * Location, writability and size of a cache or store directory. Read-only: nothing is created, and writability is
 * `access(W_OK)` (of the nearest existing parent when the directory does not exist yet). The size walk stops after
 * `maxEntries` entries.
 */
export async function directoryStatus(dir: string, opts: { maxEntries?: number } = {}): Promise<DirectoryStatus> {
  const maxEntries = opts.maxEntries ?? 200_000;
  const canWrite = async (p: string) => {
    try {
      await access(p, fsConstants.W_OK);
      return true;
    } catch {
      return false;
    }
  };
  const isDir = async (p: string) => {
    try {
      return (await stat(p)).isDirectory();
    } catch {
      return false;
    }
  };
  if (!(await isDir(dir))) {
    let parent = path.dirname(dir);
    while (!(await isDir(parent)) && path.dirname(parent) !== parent) parent = path.dirname(parent);
    const found = await isDir(parent);
    return {
      path: dir,
      exists: false,
      writable: found && (await canWrite(parent)),
      ...(found ? { nearestExisting: parent } : {}),
      sizeBytes: 0,
      files: 0,
      truncated: false,
    };
  }
  let sizeBytes = 0;
  let files = 0;
  let seen = 0;
  let truncated = false;
  const stack = [dir];
  while (stack.length && !truncated) {
    const d = stack.pop() as string;
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (++seen > maxEntries) {
        truncated = true;
        break;
      }
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        files++;
        sizeBytes += await stat(p).then(
          (s) => s.size,
          () => 0,
        );
      }
    }
  }
  return { path: dir, exists: true, writable: await canWrite(dir), sizeBytes, files, truncated };
}

/** `1.2 GB`, `340 KB`. */
export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`;
}

/** A directory status as a doctor check: unwritable fails when the directory is `required`, else warns. */
export function directoryCheck(
  what: string,
  s: DirectoryStatus,
  opts: { required?: boolean; createdOnUse?: boolean } = {},
): AcquisitionCheck {
  const details = { ...s };
  if (!s.writable) {
    return {
      status: opts.required ? 'fail' : 'warn',
      summary: `${s.path} ${s.exists ? 'is not writable' : `does not exist and ${s.nearestExisting ?? 'no parent'} is not writable`}`,
      fix: `point ${what} at a writable directory, or fix the permissions of ${s.exists ? s.path : (s.nearestExisting ?? s.path)}`,
      details,
    };
  }
  if (!s.exists) {
    return {
      status: 'ok',
      summary: `${s.path} (not created yet${opts.createdOnUse === false ? '' : '; created on first use'}; parent writable)`,
      details,
    };
  }
  return {
    status: 'ok',
    summary: `${s.path} (writable, ${s.truncated ? 'at least ' : ''}${formatBytes(s.sizeBytes)} in ${s.files} files)`,
    details,
  };
}
