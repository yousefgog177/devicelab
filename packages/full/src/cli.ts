/**
 * CLI-style entry points (the `devicelab` CLI package wires them up later):
 *   launch <resolved-profile.json> --dry-run [--host-os <os>] [--host-os-version <version>] [--host-arch <arch>]
 *                                           [--host-gpu <vendor>:<device>[:<driver-version>]]
 *                                           [--transport pipe|websocket] [--headless]
 *   browsers detect
 * The profile file is a schema `ResolvedProfile` (the JSON of an @devicelab/profiles resolution, parts inlined) or a
 * `FullProfile`. Resolving profile ids is the `devicelab` CLI package's job (it calls @devicelab/profiles).
 */
import { readFile } from 'node:fs/promises';
import type { ResolvedProfile } from '@devicelab/schema';
import { detectInstalledBrowsers } from './acquisition/detect.js';
import { hostPlatform } from './acquisition/platform.js';
import { DeviceLabError } from './errors.js';
import { planLaunch, renderPlanJson } from './plan/index.js';
import type { Arch, FullProfile, HostInfo, OsName } from './types.js';

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
  readFile?(path: string): Promise<string>;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === 'launch') {
      const file = rest.find((a) => !a.startsWith('--') && !rest[rest.indexOf(a) - 1]?.startsWith('--host'));
      if (!file) throw new DeviceLabError('EB_PROFILE_INVALID', 'usage: launch <resolved-profile.json> --dry-run');
      if (!rest.includes('--dry-run')) {
        io.stderr('only --dry-run is implemented; starting a browser goes through startSession()\n');
        return 2;
      }
      const text = await (io.readFile ?? ((p: string) => readFile(p, 'utf8')))(file);
      const profile = JSON.parse(text) as FullProfile | ResolvedProfile;
      const detected = hostPlatform();
      const host: HostInfo = {
        os: (flag(rest, '--host-os') as OsName | undefined) ?? detected.os,
        arch: (flag(rest, '--host-arch') as Arch | undefined) ?? detected.arch,
      };
      const osVersion = flag(rest, '--host-os-version');
      if (osVersion) host.osVersion = osVersion;
      const gpu = flag(rest, '--host-gpu');
      if (gpu) {
        const [vendorId = '', deviceId = '', driverVersion] = gpu.split(':');
        host.gpu = { vendorId, deviceId, ...(driverVersion ? { driverVersion } : {}) };
      }
      const transport = flag(rest, '--transport');
      const plan = planLaunch(profile, {
        host,
        ...(transport === 'websocket' || transport === 'pipe' ? { transport } : {}),
        ...(rest.includes('--headless') ? { headless: true } : {}),
      });
      io.stdout(renderPlanJson(plan));
      return 0;
    }
    if (cmd === 'browsers' && rest[0] === 'detect') {
      const found = await detectInstalledBrowsers({ os: hostPlatform().os });
      io.stdout(`${JSON.stringify(found, null, 2)}\n`);
      return 0;
    }
    io.stderr('commands: launch <profile.json> --dry-run | browsers detect\n');
    return 2;
  } catch (e) {
    io.stderr(`${e instanceof DeviceLabError ? `${e.code}: ` : ''}${(e as Error).message}\n`);
    return 1;
  }
}
