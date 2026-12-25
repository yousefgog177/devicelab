import type { Arch, OsName } from '../types.js';

/** Chrome for Testing platform keys (plans/04 §2.2). */
export type CftPlatform = 'linux64' | 'mac-arm64' | 'mac-x64' | 'win32' | 'win64';

/** devicelab cache platform directory names. */
export type CachePlatform = 'win64' | 'win32' | 'win-arm64' | 'linux64' | 'linux-arm64' | 'mac-arm64' | 'mac-x64';

export interface HostPlatform {
  os: OsName;
  arch: Arch;
}

export function hostPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): HostPlatform {
  const os: OsName = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux';
  const a: Arch = arch === 'arm64' ? 'arm64' : arch === 'ia32' ? 'x86' : arch === 'arm' ? 'arm' : 'x64';
  return { os, arch: a };
}

export function cachePlatform(p: HostPlatform): CachePlatform {
  if (p.os === 'windows') return p.arch === 'arm64' ? 'win-arm64' : p.arch === 'x86' ? 'win32' : 'win64';
  if (p.os === 'macos') return p.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  return p.arch === 'arm64' ? 'linux-arm64' : 'linux64';
}

/** Chrome for Testing publishes no Windows Arm64 or Linux Arm64 builds; those hosts get no CfT platform. */
export function cftPlatform(p: HostPlatform): CftPlatform | undefined {
  if (p.os === 'windows') return p.arch === 'x86' ? 'win32' : p.arch === 'x64' ? 'win64' : undefined;
  if (p.os === 'macos') return p.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  if (p.os === 'linux') return p.arch === 'x64' ? 'linux64' : undefined;
  return undefined;
}
