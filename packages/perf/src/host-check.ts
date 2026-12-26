/**
 * Read-only host checks for `devicelab doctor` (plans/07-performance.md A4c, plans/04-full-engine.md section 11,
 * research/infrastructure.md section 7): what the resource-shaping executors in this package can use on this host.
 *
 * Nothing here installs, downloads, writes or changes anything: files are read, `access(W_OK)` answers "would a write
 * be allowed", and the commands run are queries (`whoami /groups`, `powercfg /getactivescheme`, `powercfg /qh`,
 * `reg query`, `systemctl --user is-system-running`, `nvidia-smi --query-gpu`). No probe scope is started, no power
 * setting or clock is touched, nothing is elevated.
 *
 * The facts that `devicelab perf plan` takes from a doctor result (frequency-control access, cgroup delegation,
 * elevation, the host GPU) are read back with {@link hostFactsFromDoctor} and applied with {@link withDoctorFacts}.
 */
import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CpufreqDriver } from './frequency-cap.js';
import { type CommandResult, parseMountinfo, parseProcCgroup } from './linux-scope.js';
import type { HostOs, HostResources } from './resources.js';
import { powershellPath } from './windows-job.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';

/** One check's verdict: a status, one line of what was found and, unless ok, one line that fixes it. */
export interface HostCheckResult {
  status: CheckStatus;
  summary: string;
  fix?: string;
  details?: Record<string, unknown>;
}

/** What the checks read from the host; {@link nodeHostSystem} by default, a fake in tests. */
export interface HostSystem {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** `os.release()`: `10.0.26300` on Windows 11, the kernel release on Linux. */
  osRelease(): string;
  logicalProcessors(): number;
  /** File content, or undefined when it does not exist or cannot be read. */
  readFile(file: string): Promise<string | undefined>;
  exists(file: string): Promise<boolean>;
  /** Whether this process may write the file or directory (`access(W_OK)`); nothing is written. */
  writable(file: string): Promise<boolean>;
  /** Directory entries, or an empty list when it cannot be read. */
  list(dir: string): Promise<string[]>;
  run(command: string, args: readonly string[], timeoutMs: number): Promise<CommandResult>;
  uid(): number | undefined;
}

export const nodeHostSystem: HostSystem = {
  platform: process.platform,
  env: process.env,
  osRelease: () => os.release(),
  logicalProcessors: () => os.availableParallelism(),
  async readFile(file) {
    try {
      return await readFile(file, 'utf8');
    } catch {
      return undefined;
    }
  },
  async exists(file) {
    try {
      await stat(file);
      return true;
    } catch {
      return false;
    }
  },
  async writable(file) {
    try {
      await access(file, fsConstants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
  async list(dir) {
    try {
      return await readdir(dir);
    } catch {
      return [];
    }
  },
  run(command, args, timeoutMs) {
    return new Promise((resolve) => {
      execFile(
        command,
        [...args],
        { timeout: timeoutMs, encoding: 'utf8', windowsHide: true },
        (err, stdout, stderr) => {
          if (!err) return resolve({ code: 0, stdout, stderr });
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          const code = typeof e.code === 'number' ? e.code : null;
          resolve({
            code,
            stdout: stdout ?? '',
            stderr: stderr ?? '',
            ...(code === null ? { error: e.killed ? 'timed out' : String(e.code ?? e.message) } : {}),
          });
        },
      );
    });
  },
  uid: () => process.getuid?.(),
};

/** Time each query command may take, ms. */
export const CHECK_TIMEOUT_MS = 10_000;

export const hostOsOf = (platform: NodeJS.Platform): HostOs =>
  platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux';

/** A Windows system tool by absolute path (`C:\Windows\System32\whoami.exe`), so a POSIX shell's copy is not used. */
export function system32(sys: Pick<HostSystem, 'env'>, exe: string): string {
  const root = sys.env.SystemRoot ?? sys.env.SYSTEMROOT ?? sys.env.windir ?? 'C:\\Windows';
  return path.win32.join(root, 'System32', exe);
}

const firstLine = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? '';

// ---------------------------------------------------------------------------------------------------------------
// Elevation

export interface ElevationCheck {
  /** Undefined when it could not be told. */
  elevated?: boolean;
  /** How it was told: the integrity level SID (`S-1-16-8192` medium, `S-1-16-12288` high) or the uid. */
  via: string;
}

/**
 * Whether this process runs elevated: on Windows the integrity level in `whoami /groups` (high or system), elsewhere
 * uid 0. Nothing is requested; an unelevated process stays unelevated.
 */
export async function checkElevation(sys: HostSystem): Promise<ElevationCheck> {
  if (sys.platform === 'win32') {
    const r = await sys.run(system32(sys, 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh'], CHECK_TIMEOUT_MS);
    if (r.code !== 0) return { via: `whoami /groups: ${r.error ?? `exit code ${r.code}`}` };
    const sid = /S-1-16-(\d+)/.exec(r.stdout)?.[0];
    if (!sid) return { via: 'whoami /groups: no integrity level' };
    const level = Number(sid.slice('S-1-16-'.length));
    return { elevated: level >= 12288, via: `integrity level ${sid}` };
  }
  const uid = sys.uid();
  return uid === undefined ? { via: 'uid unknown' } : { elevated: uid === 0, via: `uid ${uid}` };
}

// ---------------------------------------------------------------------------------------------------------------
// Windows job objects

/** Windows build of `os.release()` (`10.0.26300` -> 26300). */
export function windowsBuild(release: string): number | undefined {
  const b = Number(release.split('.')[2]);
  return Number.isInteger(b) && b > 0 ? b : undefined;
}

/** Windows 8 (build 9200) added nested job objects, so a launcher already inside a job can still create one. */
export const NESTED_JOBS_BUILD = 9200;

/**
 * Whether the Windows job executor (windows-job.ts) can run: nested job objects (no Administrator needed) and Windows
 * PowerShell 5.1, which hosts the job helper. Membership of this process in a job is not tested (no native code runs).
 */
export async function checkWindowsJobObjects(sys: HostSystem): Promise<HostCheckResult & { available: boolean }> {
  const build = windowsBuild(sys.osRelease());
  const ps = powershellPath(sys.env);
  const hasPs = await sys.exists(ps);
  const details = { build: build ?? null, powershell: ps, powershellPresent: hasPs };
  if (build !== undefined && build < NESTED_JOBS_BUILD) {
    return {
      available: false,
      status: 'fail',
      summary: `Windows build ${build} has no nested job objects (needs ${NESTED_JOBS_BUILD}, Windows 8 or later)`,
      fix: 'run sessions on Windows 10 or 11',
      details,
    };
  }
  if (!hasPs) {
    return {
      available: false,
      status: 'fail',
      summary: `Windows PowerShell 5.1 not found at ${ps}: the job helper runs in it`,
      fix: 'restore the Windows PowerShell feature (Windows Features: "Windows PowerShell 2.0/5.1")',
      details,
    };
  }
  return {
    available: true,
    status: 'ok',
    summary: `available without Administrator (nested jobs, build ${build ?? '?'}; job helper host present)`,
    details,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Linux cgroup v2 and delegation

/** Controllers the Linux executor sets (plans/04 section 11.2: Delegate=cpu cpuset io memory pids). */
export const SHAPING_CONTROLLERS = ['cpu', 'cpuset', 'io', 'memory', 'pids'] as const;

export interface LinuxCgroupCheck extends HostCheckResult {
  /** cgroup v2 unified hierarchy mounted, with no shaping controller on cgroup v1. */
  unified: boolean;
  /** A user manager or a writable parent cgroup has every controller in {@link SHAPING_CONTROLLERS}. */
  delegation: boolean;
  cgroupRoot?: string;
  ownCgroup?: string;
  userSystemd: { running: boolean; state?: string; cgroup?: string; controllers?: string[] };
  delegatedParent?: string;
  missingControllers: string[];
}

const DELEGATE_FIX =
  'as root, once per host: a drop-in /etc/systemd/system/user@.service.d/delegate.conf with "[Service]" and "Delegate=cpu cpuset io memory pids", then systemctl daemon-reload and log in again';

/**
 * The read-only part of linux-scope.ts's `detectLinuxHost`: cgroup v2, the user manager and the controllers delegated
 * to it, or a writable (delegated) parent of this process's cgroup. Unlike the executor it starts no probe scope, so a
 * user manager that answers but refuses transient scopes shows up only when a session starts.
 */
export async function checkLinuxCgroups(sys: HostSystem): Promise<LinuxCgroupCheck> {
  const needed: string[] = [...SHAPING_CONTROLLERS];
  const base: LinuxCgroupCheck = {
    status: 'warn',
    summary: '',
    unified: false,
    delegation: false,
    userSystemd: { running: false },
    missingControllers: [],
  };
  const done = (c: Partial<LinuxCgroupCheck>): LinuxCgroupCheck => {
    const out = { ...base, ...c };
    out.details = {
      unified: out.unified,
      delegation: out.delegation,
      cgroupRoot: out.cgroupRoot ?? null,
      ownCgroup: out.ownCgroup ?? null,
      userSystemd: out.userSystemd,
      delegatedParent: out.delegatedParent ?? null,
      missingControllers: out.missingControllers,
    };
    return out;
  };
  const mounts = parseMountinfo((await sys.readFile('/proc/self/mountinfo')) ?? '');
  const v2 = mounts.cgroup2.find((m) => m.root === '/') ?? mounts.cgroup2[0];
  if (!v2) {
    return done({
      summary: 'no cgroup2 filesystem mounted (cgroup v1 host): core, memory and I/O limits are unavailable',
      fix: 'boot with systemd.unified_cgroup_hierarchy=1 (the default on Ubuntu 22.04 and later)',
      missingControllers: needed,
    });
  }
  const onV1 = [...new Set(mounts.cgroup1.flatMap((m) => m.controllers))].filter(
    (c) => needed.includes(c) || c === 'blkio' || c === 'cpuacct',
  );
  if (onV1.length) {
    return done({
      summary: `hybrid cgroup hierarchy: ${onV1.join(', ')} on cgroup v1`,
      fix: 'boot with systemd.unified_cgroup_hierarchy=1 so every controller is on cgroup v2',
      missingControllers: needed,
    });
  }
  const own = parseProcCgroup((await sys.readFile('/proc/self/cgroup')) ?? '').unified;
  if (own === undefined) {
    return done({
      summary: 'no cgroup v2 entry in /proc/self/cgroup',
      fix: 'boot with systemd.unified_cgroup_hierarchy=1',
      missingControllers: needed,
    });
  }
  const root = v2.mountPoint;
  const controllersAt = async (cg: string) => {
    const text = await sys.readFile(path.posix.join(root, cg, 'cgroup.controllers'));
    return text === undefined ? undefined : text.trim().split(/\s+/).filter(Boolean);
  };
  const found: Partial<LinuxCgroupCheck> = { unified: true, cgroupRoot: root, ownCgroup: own };
  const st = await sys.run('systemctl', ['--user', 'is-system-running'], CHECK_TIMEOUT_MS);
  const state = st.error ? `systemctl: ${st.error}` : firstLine(st.stdout) || firstLine(st.stderr) || 'no answer';
  const running = !st.error && ['running', 'degraded', 'starting', 'initializing'].includes(firstLine(st.stdout));
  const userSystemd: LinuxCgroupCheck['userSystemd'] = { running, state };
  found.userSystemd = userSystemd;
  const uid = sys.uid();
  let missing = needed;
  if (running && uid !== undefined) {
    const mgr = `/user.slice/user-${uid}.slice/user@${uid}.service`;
    const have = await controllersAt(mgr);
    if (have) {
      userSystemd.cgroup = mgr;
      userSystemd.controllers = have;
      missing = needed.filter((c) => !have.includes(c));
      if (missing.length === 0) {
        return done({
          ...found,
          status: 'ok',
          delegation: true,
          summary: `cgroup v2, user systemd ${state}, delegated: ${needed.join(' ')}`,
        });
      }
    }
  }
  if (own !== '/') {
    const parent = path.posix.dirname(own);
    const dir = path.posix.join(root, parent);
    const writable =
      (await sys.writable(dir)) &&
      (await sys.writable(path.posix.join(dir, 'cgroup.procs'))) &&
      (await sys.writable(path.posix.join(dir, 'cgroup.subtree_control')));
    if (writable) {
      const have = (await controllersAt(parent)) ?? [];
      const childMissing = needed.filter((c) => !have.includes(c));
      if (childMissing.length === 0) {
        return done({
          ...found,
          status: 'ok',
          delegation: true,
          delegatedParent: parent,
          summary: `cgroup v2, delegated parent cgroup ${parent} with ${needed.join(' ')}`,
        });
      }
      if (childMissing.length < missing.length) missing = childMissing;
      found.delegatedParent = parent;
    }
  }
  return done({
    ...found,
    missingControllers: missing,
    summary: running
      ? `cgroup v2, user systemd ${state}, not delegated: ${missing.join(' ')}`
      : `cgroup v2, no user systemd manager (${state}) and no delegated parent cgroup`,
    fix: running
      ? DELEGATE_FIX
      : `log in through a systemd user session (loginctl enable-linger), then ${DELEGATE_FIX}`,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Frequency control (plans/07 A3)

export interface FrequencyControlCheck extends HostCheckResult {
  /** Whether the frequency-cap commands would be allowed (undefined: not applicable, macOS). */
  frequencyControl?: boolean;
  driver?: CpufreqDriver;
  /** Highest frequency of cpu0 (`cpuinfo_max_freq`), MHz. */
  maxMHz?: number;
}

const DRIVERS: readonly CpufreqDriver[] = ['acpi-cpufreq', 'intel_pstate', 'amd-pstate'];
const driverOf = (name: string): CpufreqDriver =>
  (DRIVERS as readonly string[]).includes(name)
    ? (name as CpufreqDriver)
    : name.startsWith('amd-pstate')
      ? 'amd-pstate'
      : 'other';

/**
 * Whether the frequency-cap commands (frequency-cap.ts) would be allowed, without running any of them:
 * - Windows: powercfg answers read-only queries (`/getactivescheme`, `/qh SCHEME_CURRENT SUB_PROCESSOR PROCFREQMAX`)
 *   and the process is elevated (creating and activating a power scheme needs Administrator).
 * - Linux: cpufreq is present and `scaling_max_freq` of every core passes `access(W_OK)` (root, or a udev rule).
 * - macOS: not used (plans/07 A3: macOS hosts are the target Mac model).
 */
export async function checkFrequencyControl(
  sys: HostSystem,
  elevation: ElevationCheck,
): Promise<FrequencyControlCheck> {
  if (sys.platform === 'darwin') {
    return { status: 'ok', summary: 'not used on macOS (the host is the target Mac model, plans/07 A3)' };
  }
  if (sys.platform === 'win32') {
    const exe = system32(sys, 'powercfg.exe');
    const active = await sys.run(exe, ['/getactivescheme'], CHECK_TIMEOUT_MS);
    const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*(?:\(([^)]*)\))?/i.exec(active.stdout);
    if (active.code !== 0 || !m) {
      return {
        frequencyControl: false,
        status: 'warn',
        summary: `powercfg did not answer (${active.error ?? `exit code ${active.code}`})`,
        fix: 'check that powercfg.exe runs in this session (Group Policy may block power management)',
        details: { powercfg: exe, elevated: elevation.elevated ?? null },
      };
    }
    const q = await sys.run(exe, ['/qh', 'SCHEME_CURRENT', 'SUB_PROCESSOR', 'PROCFREQMAX'], CHECK_TIMEOUT_MS);
    const ac = /Current AC Power Setting Index:\s*0x([0-9a-f]+)/i.exec(q.stdout)?.[1];
    const details = {
      powercfg: exe,
      activeScheme: m[1],
      activeSchemeName: m[2] ?? null,
      procFreqMaxAcMHz: ac === undefined ? null : Number.parseInt(ac, 16),
      elevated: elevation.elevated ?? null,
      elevationVia: elevation.via,
    };
    const exposed = ac !== undefined;
    if (elevation.elevated === true) {
      return {
        frequencyControl: true,
        status: exposed ? 'ok' : 'warn',
        summary: `power-plan rights: elevated; active scheme ${m[2] ?? m[1]}${exposed ? '' : '; PROCFREQMAX not exposed by powercfg /qh'}`,
        ...(exposed ? {} : { fix: 'PROCFREQMAX is hidden on some systems; the cap then uses PROCTHROTTLEMAX only' }),
        details,
      };
    }
    return {
      frequencyControl: false,
      status: 'warn',
      summary: `no power-plan rights: not elevated (${elevation.via}); active scheme ${m[2] ?? m[1]}`,
      fix: 'run devicelab from an elevated (Administrator) prompt to apply frequency caps; doctor changes no power setting',
      details,
    };
  }
  const cpufreq = '/sys/devices/system/cpu/cpu0/cpufreq';
  const driverName = (await sys.readFile(`${cpufreq}/scaling_driver`))?.trim();
  if (!driverName) {
    return {
      frequencyControl: false,
      status: 'warn',
      summary: 'no cpufreq interface (/sys/devices/system/cpu/cpu0/cpufreq): a VM or no frequency driver',
      fix: 'run frequency-capped sessions on bare metal with a cpufreq driver (intel_pstate, amd-pstate, acpi-cpufreq)',
    };
  }
  const driver = driverOf(driverName);
  const maxKHz = Number((await sys.readFile(`${cpufreq}/cpuinfo_max_freq`))?.trim());
  const maxMHz = Number.isFinite(maxKHz) && maxKHz > 0 ? Math.round(maxKHz / 1000) : undefined;
  const n = sys.logicalProcessors();
  const blocked: number[] = [];
  for (let c = 0; c < n; c++) {
    if (!(await sys.writable(`/sys/devices/system/cpu/cpu${c}/cpufreq/scaling_max_freq`))) blocked.push(c);
  }
  const details = {
    driver: driverName,
    maxMHz: maxMHz ?? null,
    cpus: n,
    notWritable: blocked.length,
    elevated: elevation.elevated ?? null,
  };
  const facts = { driver, ...(maxMHz === undefined ? {} : { maxMHz }) };
  if (blocked.length === 0) {
    return {
      ...facts,
      frequencyControl: true,
      status: 'ok',
      summary: `cpufreq ${driverName}${maxMHz ? ` (max ${maxMHz} MHz)` : ''}: scaling_max_freq writable on ${n} cores`,
      details,
    };
  }
  return {
    ...facts,
    frequencyControl: false,
    status: 'warn',
    summary: `cpufreq ${driverName}${maxMHz ? ` (max ${maxMHz} MHz)` : ''}: scaling_max_freq not writable on ${blocked.length} of ${n} cores`,
    fix: 'run the session agent as root, or add a udev rule giving its group write access to cpufreq/scaling_max_freq',
    details,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Host GPU

export interface DetectedGpu {
  vendorId: string;
  deviceId: string;
  name?: string;
  driverVersion?: string;
  source: 'registry' | 'sysfs' | 'nvidia-smi';
}

export interface NvidiaSmiInfo {
  path: string;
  name?: string;
  driverVersion?: string;
  vendorId?: string;
  deviceId?: string;
  memoryMiB?: number;
  maxGraphicsClockMHz?: number;
  powerLimitW?: number;
  persistenceMode?: string;
}

export interface HostGpuCheck {
  gpus: DetectedGpu[];
  nvidiaSmi?: NvidiaSmiInfo;
  /** nvidia-smi was not found or did not answer. */
  nvidiaSmiError?: string;
}

const hex4 = (s: string) => `0x${s.toLowerCase().padStart(4, '0')}`;
/** Display class key: one subkey per display adapter (`0000`, `0001`). */
export const DISPLAY_CLASS_KEY =
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';

/** Values of one `reg query <key>` listing: name -> data. */
export function parseRegValues(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s{2,}(\S.*?)\s{2,}REG_\w+\s{2,}(.*)$/.exec(line);
    if (m?.[1] && m[2] !== undefined) out.set(m[1], m[2].trim());
  }
  return out;
}

/** `pci\ven_10de&dev_2c05[&subsys_...]` -> PCI ids. */
export function parseMatchingDeviceId(id: string): { vendorId: string; deviceId: string } | undefined {
  const m = /ven_([0-9a-f]{4}).*?dev_([0-9a-f]{4})/i.exec(id);
  return m?.[1] && m[2] ? { vendorId: hex4(m[1]), deviceId: hex4(m[2]) } : undefined;
}

/** One `nvidia-smi --query-gpu=...` CSV line (the {@link NVIDIA_SMI_QUERY} fields, `nounits`). */
export function parseNvidiaSmi(line: string, exe: string): NvidiaSmiInfo | undefined {
  const c = line.split(',').map((s) => s.trim());
  if (c.length < 7 || !c[0]) return undefined;
  const pci = /^0x([0-9a-f]{4})([0-9a-f]{4})$/i.exec(c[2] ?? '');
  const n = (s: string | undefined) => {
    const v = Number(s);
    return s !== undefined && s !== '' && Number.isFinite(v) ? v : undefined;
  };
  const mem = n(c[3]);
  const clk = n(c[4]);
  const pow = n(c[5]);
  return {
    path: exe,
    name: c[0],
    ...(c[1] ? { driverVersion: c[1] } : {}),
    ...(pci?.[1] && pci[2] ? { deviceId: hex4(pci[1]), vendorId: hex4(pci[2]) } : {}),
    ...(mem === undefined ? {} : { memoryMiB: mem }),
    ...(clk === undefined ? {} : { maxGraphicsClockMHz: clk }),
    ...(pow === undefined ? {} : { powerLimitW: pow }),
    ...(c[6] ? { persistenceMode: c[6] } : {}),
  };
}

export const NVIDIA_SMI_QUERY = [
  'name',
  'driver_version',
  'pci.device_id',
  'memory.total',
  'clocks.max.graphics',
  'power.limit',
  'persistence_mode',
] as const;

/**
 * The host's display adapters: on Windows the display-class registry entries (`reg query`; the driver's
 * `MatchingDeviceId`, `DriverVersion`, `DriverDesc`), on Linux `/sys/class/drm/card<N>/device/{vendor,device}`; and an
 * `nvidia-smi --query-gpu` line when nvidia-smi is present. The Microsoft Basic Render Driver (0x1414) is skipped.
 */
export async function detectHostGpus(sys: HostSystem): Promise<HostGpuCheck> {
  const gpus: DetectedGpu[] = [];
  if (sys.platform === 'win32') {
    const reg = system32(sys, 'reg.exe');
    const list = await sys.run(reg, ['query', DISPLAY_CLASS_KEY, '/s', '/v', 'MatchingDeviceId'], CHECK_TIMEOUT_MS);
    const keys = list.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^HKEY_LOCAL_MACHINE\\.*\\\d{4}$/i.test(l));
    for (const key of keys) {
      const r = await sys.run(reg, ['query', key], CHECK_TIMEOUT_MS);
      const v = parseRegValues(r.stdout);
      const ids = parseMatchingDeviceId(v.get('MatchingDeviceId') ?? '');
      if (!ids || ids.vendorId === '0x1414') continue;
      const name = v.get('DriverDesc');
      const driverVersion = v.get('DriverVersion');
      gpus.push({
        ...ids,
        ...(name ? { name } : {}),
        ...(driverVersion ? { driverVersion } : {}),
        source: 'registry',
      });
    }
  } else if (sys.platform === 'linux') {
    const drm = '/sys/class/drm';
    for (const card of (await sys.list(drm)).filter((c) => /^card\d+$/.test(c)).sort()) {
      const vendor = (await sys.readFile(`${drm}/${card}/device/vendor`))?.trim();
      const device = (await sys.readFile(`${drm}/${card}/device/device`))?.trim();
      if (!vendor || !device) continue;
      const ids = { vendorId: hex4(vendor.replace(/^0x/i, '')), deviceId: hex4(device.replace(/^0x/i, '')) };
      if (gpus.some((g) => g.vendorId === ids.vendorId && g.deviceId === ids.deviceId)) continue;
      gpus.push({ ...ids, source: 'sysfs' });
    }
  }
  const out: HostGpuCheck = { gpus };
  if (sys.platform === 'darwin') return out;
  const exe =
    sys.platform === 'win32' && (await sys.exists(system32(sys, 'nvidia-smi.exe')))
      ? system32(sys, 'nvidia-smi.exe')
      : 'nvidia-smi';
  const smi = await sys.run(
    exe,
    [`--query-gpu=${NVIDIA_SMI_QUERY.join(',')}`, '--format=csv,noheader,nounits'],
    CHECK_TIMEOUT_MS,
  );
  const info = smi.code === 0 ? parseNvidiaSmi(firstLine(smi.stdout), exe) : undefined;
  if (info) {
    out.nvidiaSmi = info;
    const known = gpus.find((g) => g.vendorId === info.vendorId && g.deviceId === info.deviceId);
    if (known && info.name) known.name ??= info.name;
    if (!known && info.vendorId && info.deviceId) {
      gpus.push({
        vendorId: info.vendorId,
        deviceId: info.deviceId,
        ...(info.name ? { name: info.name } : {}),
        source: 'nvidia-smi',
      });
    }
  } else {
    out.nvidiaSmiError = smi.error ?? (firstLine(smi.stderr) || `exit code ${smi.code}`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// GPU clock control (plans/07 E1)

const VENDOR_NAMES: Record<string, string> = {
  '0x10de': 'nvidia',
  '0x1002': 'amd',
  '0x8086': 'intel',
  '0x106b': 'apple',
};

/**
 * Whether the GPU clock-lock plan (gpu-clocks.ts) could be applied here. Every lock tool needs Administrator or root;
 * doctor reports that and never tries a lock.
 */
export function checkGpuClockControl(
  host: HostGpuCheck,
  elevation: ElevationCheck,
  platform: NodeJS.Platform,
): HostCheckResult & { capable: boolean } {
  const primary = host.gpus.find((g) => g.vendorId === '0x10de') ?? host.gpus[0];
  const vendor = primary ? (VENDOR_NAMES[primary.vendorId] ?? 'other') : undefined;
  const details = {
    vendor: vendor ?? null,
    elevated: elevation.elevated ?? null,
    nvidiaSmi: host.nvidiaSmi?.path ?? null,
  };
  if (!primary) {
    return {
      capable: false,
      status: 'warn',
      summary: 'no host GPU detected: no clock lock',
      fix: 'run on a host with a discrete GPU of the profile model to lock clocks (plans/07 E1)',
      details,
    };
  }
  if (vendor === 'intel' || vendor === 'apple') {
    return {
      capable: false,
      status: 'ok',
      summary: `${vendor} GPU: no clock lock needed (sessions run on the profile device model, plans/07 E1)`,
      details,
    };
  }
  if (vendor === 'nvidia') {
    if (!host.nvidiaSmi) {
      return {
        capable: false,
        status: 'warn',
        summary: `NVIDIA GPU but nvidia-smi not available (${host.nvidiaSmiError ?? 'not found'})`,
        fix: 'install the NVIDIA driver package that ships nvidia-smi',
        details,
      };
    }
    if (elevation.elevated === true) {
      return {
        capable: true,
        status: 'ok',
        summary: 'nvidia-smi --lock-gpu-clocks allowed (elevated); not tried',
        details,
      };
    }
    return {
      capable: false,
      status: 'warn',
      summary: `nvidia-smi present; clock locks need ${platform === 'win32' ? 'Administrator' : 'root'} (not elevated, not tried)`,
      fix: `run the session agent ${platform === 'win32' ? 'from an elevated (Administrator) prompt' : 'as root'} to lock GPU clocks`,
      details,
    };
  }
  if (vendor === 'amd' && platform === 'linux') {
    return {
      capable: elevation.elevated === true,
      status: elevation.elevated === true ? 'ok' : 'warn',
      summary: `AMD GPU: rocm-smi clock locks need root (${elevation.elevated === true ? 'elevated' : 'not elevated'}; not tried)`,
      ...(elevation.elevated === true ? {} : { fix: 'run the session agent as root with rocm-smi installed' }),
      details,
    };
  }
  return {
    capable: false,
    status: 'warn',
    summary: `${vendor ?? 'unknown'} GPU on ${hostOsOf(platform)}: no clock-lock tool (sessions run unlocked)`,
    fix: 'lock clocks on an NVIDIA host, or an AMD host on Linux (plans/07 E1)',
    details,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// GPU dataset

export interface GpuDatasetCheck extends HostCheckResult {
  files: number;
  records: number;
  problems: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A quick validation of `research/gpu-dataset/records/*.json` under `root` (the repository): every file parses, every
 * record has an id, a record class, fields and a summary, an inferred record has no measured field, and every capture
 * id a measured field cites exists in `pilot/captures` or `reference/captures`. The full schema validation is
 * tools/collectors/gpu-dataset/validate.mjs.
 */
export async function checkGpuDataset(sys: HostSystem, root: string): Promise<GpuDatasetCheck> {
  const ds = path.join(root, 'research', 'gpu-dataset');
  const recDir = path.join(ds, 'records');
  const files = (await sys.list(recDir)).filter((f) => f.endsWith('.json')).sort();
  if (files.length === 0) {
    return {
      status: 'ok',
      summary: 'not present (repository data; profiles carry their GPU parts)',
      files: 0,
      records: 0,
      problems: [],
    };
  }
  const captureDirs = [path.join(ds, 'pilot', 'captures'), path.join(ds, 'reference', 'captures')];
  const captures = new Set<string>();
  for (const d of captureDirs) for (const f of await sys.list(d)) if (f.endsWith('.json')) captures.add(f.slice(0, -5));
  const problems: string[] = [];
  let records = 0;
  for (const f of files) {
    const text = await sys.readFile(path.join(recDir, f));
    let doc: unknown;
    try {
      doc = JSON.parse(text ?? '');
    } catch {
      problems.push(`${f}: not valid JSON`);
      continue;
    }
    const list = isObj(doc) && Array.isArray(doc.records) ? doc.records : undefined;
    if (!list) {
      problems.push(`${f}: no records array`);
      continue;
    }
    for (const [i, r] of list.entries()) {
      const id = isObj(r) && typeof r.id === 'string' ? r.id : `${f}#${i}`;
      if (!isObj(r) || typeof r.id !== 'string' || !isObj(r.fields) || typeof r.recordClass !== 'string') {
        problems.push(`${id}: needs id, recordClass and fields`);
        continue;
      }
      if (!isObj(r.summary)) problems.push(`${id}: no summary`);
      records++;
      for (const [k, v] of Object.entries(r.fields)) {
        if (!isObj(v)) {
          problems.push(`${id} ${k}: field is not an object`);
          continue;
        }
        if (r.recordClass === 'inferred' && v.provenance === 'measured') {
          problems.push(`${id} ${k}: measured field in an inferred record`);
        }
        const ids = isObj(v.capture) && Array.isArray(v.capture.captureIds) ? v.capture.captureIds : [];
        for (const c of ids)
          if (typeof c === 'string' && !captures.has(c)) problems.push(`${id} ${k}: missing capture ${c}`);
      }
    }
  }
  if (problems.length) {
    return {
      status: 'fail',
      summary: `${problems.length} problem${problems.length === 1 ? '' : 's'} in ${files.length} record files (first: ${problems[0]})`,
      fix: 'run node tools/collectors/gpu-dataset/validate.mjs for the full report and fix the records',
      files: files.length,
      records,
      problems,
      details: { problems: problems.slice(0, 20) },
    };
  }
  return {
    status: 'ok',
    summary: `${records} records in ${files.length} files, ${captures.size} captures present; measured fields cite existing captures`,
    files: files.length,
    records,
    problems,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Doctor facts for planning

/** Schema id of the `devicelab doctor --json` document. */
export const DOCTOR_SCHEMA = 'devicelab.doctor/1';

/** What `devicelab perf plan --doctor <file>` takes from a doctor result (its `perf` section). */
export interface DoctorHostFacts {
  /** The OS the doctor ran on: the facts apply to that OS's plan only. */
  os: HostOs;
  /** Doctor run time (ISO 8601). */
  createdAt?: string;
  admin?: boolean;
  frequencyControl?: boolean;
  /** Linux: cgroup v2 delegation of the shaping controllers. */
  cgroupDelegation?: boolean;
  /** Windows: job objects usable. */
  jobObjects?: boolean;
  /** Linux cpufreq facts. */
  cpufreqDriver?: CpufreqDriver;
  maxMHz?: number;
  gpu?: { vendorId: string; deviceId: string; driverVersion?: string };
}

const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);

/** Reads the planning facts from a `devicelab doctor --json` document; throws a TypeError when it is not one. */
export function hostFactsFromDoctor(doc: unknown): DoctorHostFacts {
  if (!isObj(doc) || doc.schema !== DOCTOR_SCHEMA) {
    throw new TypeError(`not a devicelab doctor result (expected schema ${DOCTOR_SCHEMA})`);
  }
  const p = doc.perf;
  if (!isObj(p) || (p.os !== 'windows' && p.os !== 'linux' && p.os !== 'macos')) {
    throw new TypeError('doctor result has no perf section with an os');
  }
  const out: DoctorHostFacts = { os: p.os };
  if (typeof doc.createdAt === 'string') out.createdAt = doc.createdAt;
  const set = <K extends keyof DoctorHostFacts>(k: K, v: DoctorHostFacts[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  set('admin', bool(p.admin));
  set('frequencyControl', bool(p.frequencyControl));
  set('cgroupDelegation', bool(p.cgroupDelegation));
  set('jobObjects', bool(p.jobObjects));
  if (typeof p.cpufreqDriver === 'string') set('cpufreqDriver', driverOf(p.cpufreqDriver));
  if (typeof p.maxMHz === 'number' && p.maxMHz > 0) set('maxMHz', p.maxMHz);
  const g = p.gpu;
  if (isObj(g) && typeof g.vendorId === 'string' && typeof g.deviceId === 'string') {
    out.gpu = {
      vendorId: g.vendorId,
      deviceId: g.deviceId,
      ...(typeof g.driverVersion === 'string' ? { driverVersion: g.driverVersion } : {}),
    };
  }
  return out;
}

/**
 * The planning host with a doctor result's facts, when the doctor ran on the same OS: cgroup delegation (Linux) and
 * frequency-control access with the cpufreq facts. A plan for another OS is returned unchanged ("not checked").
 */
export function withDoctorFacts(host: HostResources, facts: DoctorHostFacts | undefined): HostResources {
  if (!facts || facts.os !== host.os) return host;
  const out: HostResources = { ...host };
  if (host.os === 'linux' && facts.cgroupDelegation !== undefined) out.cgroupDelegation = facts.cgroupDelegation;
  const frequency = { ...(host.frequency ?? {}) };
  if (facts.frequencyControl !== undefined) frequency.frequencyControl = facts.frequencyControl;
  if (host.os === 'linux' && facts.cpufreqDriver !== undefined) frequency.driver = facts.cpufreqDriver;
  if (facts.maxMHz !== undefined && frequency.maxMHz === undefined) frequency.maxMHz = facts.maxMHz;
  if (Object.keys(frequency).length) out.frequency = frequency;
  return out;
}
