/**
 * `devicelab doctor`: a read-only host self-check (plans/09 "Getting started", plans/07 A4c, plans/04 section 11,
 * research/infrastructure.md section 7). Each check reports ok, warn or fail with one line that fixes it; the command
 * exits 1 when any check fails, else 0.
 *
 * Nothing is installed, downloaded, created, elevated or changed: browser versions are read from files, writability is
 * `access(W_OK)`, and the only commands run are queries (`whoami /groups`, `powercfg /getactivescheme` and `/qh`,
 * `reg query`, `systemctl --user is-system-running`, `nvidia-smi --query-gpu`, `openssl version`, `pnpm --version`).
 * The loopback check listens on an ephemeral 127.0.0.1 / ::1 port and closes it at once.
 *
 * The checks live with the packages that own them: @devicelab/full (browsers against the pins, the devicelab Chromium
 * build, cache directories), @devicelab/perf (job objects, cgroup delegation, frequency control, host GPU, GPU clock
 * control, the GPU dataset), @devicelab/netlab (OpenSSL). `--json` prints the result document
 * (`devicelab.doctor/1`); its `perf` section is what `devicelab perf plan --doctor <file>` reads.
 */
import { exec } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BrowserCache,
  type CachedBrowser,
  checkDevicelabBuild,
  comparePins,
  type DetectFs,
  type DirectoryStatus,
  detectInstalledBrowsers,
  directoryCheck,
  directoryStatus,
  hostPlatform,
  usableChromium,
} from '@devicelab/full';
import { checkOpenssl, type OpensslCheck } from '@devicelab/netlab';
import {
  type CheckStatus,
  checkElevation,
  checkFrequencyControl,
  checkGpuClockControl,
  checkGpuDataset,
  checkLinuxCgroups,
  checkWindowsJobObjects,
  DOCTOR_SCHEMA,
  detectHostGpus,
  type HostCheckResult,
  type HostSystem,
  hostOsOf,
  nodeHostSystem,
} from '@devicelab/perf';
import { DEVICELAB_VERSION, defaultEvidenceDir } from 'devicelab';
import type { CliContext } from '../context.js';
import { UsageError } from '../context.js';
import type { Command } from './shared.js';

export type DoctorArea = 'runtime' | 'browsers' | 'gpu' | 'resources' | 'network' | 'storage' | 'data';

export interface DoctorCheck extends HostCheckResult {
  id: string;
  area: DoctorArea;
}

/** The `devicelab doctor --json` document. */
export interface DoctorResult {
  schema: typeof DOCTOR_SCHEMA;
  createdAt: string;
  devicelab: string;
  host: { os: string; arch: string; release: string };
  checks: DoctorCheck[];
  counts: Record<CheckStatus, number>;
  /** Planning facts for `devicelab perf plan --doctor` (perf `hostFactsFromDoctor`). */
  perf: {
    os: 'windows' | 'linux' | 'macos';
    admin: boolean | null;
    frequencyControl: boolean | null;
    cgroupDelegation: boolean | null;
    jobObjects: boolean | null;
    gpuClockControl: boolean;
    cpufreqDriver?: string;
    maxMHz?: number;
    gpu: { vendorId: string; deviceId: string; driverVersion?: string } | null;
  };
}

/** What the doctor reads from the machine; tests replace any of it. */
export interface DoctorDeps {
  system: HostSystem;
  /** Node version (`process.versions.node`). */
  nodeVersion: string;
  /** pnpm's version, or undefined when pnpm is not found. */
  pnpmVersion: () => Promise<string | undefined>;
  /** The browser cache's entries (default `BrowserCache.list()`, which reads metadata files only). */
  cachedBrowsers: (root: string) => Promise<CachedBrowser[]>;
  openssl: () => Promise<OpensslCheck>;
  loopback: () => Promise<HostCheckResult>;
  directory: (dir: string) => Promise<DirectoryStatus>;
  /** File access for the devicelab Chromium build check (default node:fs). */
  buildFs?: DetectFs;
  /** Where the devicelab Chromium build is looked for when none is configured. */
  buildDefaultPath?: string;
  now: () => Date;
}

const usage = 'devicelab doctor [--out <file>] [--json]';

// ---------------------------------------------------------------------------------------------------------------
// Runtime

/** Whether `version` satisfies an engines range of `>=a[.b[.c]]` terms (undefined for other range syntax). */
export function satisfiesEngine(version: string, range: string): boolean | undefined {
  const v = version.replace(/^v/, '').split('.').map(Number);
  const terms = range.trim().split(/\s+/);
  for (const t of terms) {
    const m = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(t);
    if (!m) return undefined;
    const want = [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
    for (let i = 0; i < 3; i++) {
      const a = v[i] ?? 0;
      const b = want[i] ?? 0;
      if (a > b) break;
      if (a < b) return false;
    }
  }
  return true;
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8')) as unknown;
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The CLI's own `engines.node` (packages/cli/package.json, shipped with the package). */
async function cliEngines(): Promise<string | undefined> {
  const pkg = await readJson(fileURLToPath(new URL('../../package.json', import.meta.url)));
  const engines = pkg?.engines as Record<string, unknown> | undefined;
  return typeof engines?.node === 'string' ? engines.node : undefined;
}

/** The nearest package.json above `cwd` that pins pnpm (`packageManager: pnpm@x`), i.e. a devicelab source checkout. */
async function pnpmWorkspace(cwd: string): Promise<{ dir: string; pinned: string } | undefined> {
  let dir = cwd;
  for (;;) {
    const pkg = await readJson(path.join(dir, 'package.json'));
    const pm = typeof pkg?.packageManager === 'string' ? /^pnpm@(\d+\.\d+\.\d+)/.exec(pkg.packageManager) : null;
    if (pm?.[1]) return { dir, pinned: pm[1] };
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

export function nodeCheck(version: string, range: string | undefined): HostCheckResult {
  const want = range ?? '>=24';
  const ok = satisfiesEngine(version, want);
  if (ok === false) {
    return {
      status: 'fail',
      summary: `Node ${version} does not satisfy engines ${want}`,
      fix: `install Node ${want.replace(/^>=\s*/, '')} or later (nodejs.org, or nvm / fnm)`,
    };
  }
  if (ok === undefined) {
    return {
      status: 'warn',
      summary: `Node ${version}; engines range ${want} not understood`,
      fix: 'check it by hand',
    };
  }
  return { status: 'ok', summary: `Node ${version} (engines ${want})` };
}

export function pnpmCheck(installed: string | undefined, workspace: { pinned: string } | undefined): HostCheckResult {
  if (!workspace) {
    return {
      status: 'ok',
      summary: `not needed outside a devicelab source checkout${installed ? ` (pnpm ${installed} found)` : ''}`,
    };
  }
  if (installed === undefined) {
    return {
      status: 'warn',
      summary: `pnpm not found; the checkout pins pnpm@${workspace.pinned} (packageManager)`,
      fix: 'corepack enable (or install pnpm) to build devicelab from source',
    };
  }
  if (installed === workspace.pinned) return { status: 'ok', summary: `pnpm ${installed} (packageManager pins it)` };
  if (installed.split('.')[0] === workspace.pinned.split('.')[0]) {
    return { status: 'ok', summary: `pnpm ${installed} (packageManager pins ${workspace.pinned}, same major)` };
  }
  return {
    status: 'warn',
    summary: `pnpm ${installed}, the checkout pins pnpm@${workspace.pinned}`,
    fix: `corepack enable so the pinned pnpm@${workspace.pinned} runs`,
  };
}

const defaultPnpmVersion = (env: Record<string, string | undefined>) => async (): Promise<string | undefined> => {
  const ua = /^pnpm\/(\d+\.\d+\.\d+)/.exec(env.npm_config_user_agent ?? '')?.[1];
  if (ua) return ua;
  return new Promise((resolve) => {
    // A constant command line; the shell resolves pnpm.cmd / pnpm.exe on Windows.
    exec('pnpm --version', { timeout: 10_000, windowsHide: true, env: { ...process.env, ...env } }, (err, stdout) => {
      const v = /(\d+\.\d+\.\d+)/.exec(String(stdout))?.[1];
      resolve(err || !v ? undefined : v);
    });
  });
};

// ---------------------------------------------------------------------------------------------------------------
// Network

/** Listens on an ephemeral port of 127.0.0.1 and ::1 and closes at once (netlab servers, the CDP websocket). */
export async function checkLoopback(): Promise<HostCheckResult> {
  const tryListen = (host: string) =>
    new Promise<number | string>((resolve) => {
      const s = createServer();
      s.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
      s.listen({ host, port: 0, exclusive: true }, () => {
        const a = s.address();
        s.close(() => resolve(typeof a === 'object' && a ? a.port : 0));
      });
    });
  const v4 = await tryListen('127.0.0.1');
  const v6 = await tryListen('::1');
  const details = { ipv4: v4, ipv6: v6 };
  if (typeof v4 !== 'number') {
    return {
      status: 'fail',
      summary: `cannot listen on 127.0.0.1 (${v4}): netlab servers and the CDP websocket transport need it`,
      fix: 'allow loopback listeners for node (firewall or endpoint-protection policy)',
      details,
    };
  }
  if (typeof v6 !== 'number') {
    return {
      status: 'warn',
      summary: `127.0.0.1 ephemeral ports ok; ::1 not available (${v6}): IPv6 loopback scenarios are skipped`,
      fix: 'enable IPv6 on the loopback interface',
      details,
    };
  }
  return { status: 'ok', summary: '127.0.0.1 and ::1 ephemeral ports can be opened', details };
}

// ---------------------------------------------------------------------------------------------------------------
// GPU part

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

async function gpuPartsByPci(ctx: CliContext): Promise<Map<string, string[]> | string> {
  try {
    const repo = await ctx.repository();
    const out = new Map<string, string[]>();
    for (const ref of repo.listParts('gpu')) {
      try {
        const { part } = await repo.getPart(ref);
        const pci = isObj(part.data) && isObj((part.data as Obj).pci) ? ((part.data as Obj).pci as Obj) : {};
        if (typeof pci.vendor === 'string' && typeof pci.device === 'string') {
          const key = `${pci.vendor.toLowerCase()}:${pci.device.toLowerCase()}`;
          out.set(key, [...(out.get(key) ?? []), ref]);
        }
      } catch {
        // an invalid part is reported by profile lint, not here
      }
    }
    return out;
  } catch (e) {
    return (e as Error).message;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Research data

const RESEARCH_FILES = ['pins.json', 'emulation-support.json', 'gpu-dataset/records'];

async function researchCheck(sys: HostSystem, root: string): Promise<HostCheckResult> {
  const present: string[] = [];
  for (const f of RESEARCH_FILES) if (await sys.exists(path.join(root, 'research', f))) present.push(f);
  if (present.length === 0) {
    return { status: 'ok', summary: 'not present (repository data; installed packages carry what they need)' };
  }
  if (present.length < RESEARCH_FILES.length) {
    const missing = RESEARCH_FILES.filter((f) => !present.includes(f));
    return {
      status: 'warn',
      summary: `research/ partly present: missing ${missing.join(', ')}`,
      fix: 'restore the missing files from the repository (git checkout -- research)',
    };
  }
  return { status: 'ok', summary: `research/ present (${RESEARCH_FILES.join(', ')})` };
}

// ---------------------------------------------------------------------------------------------------------------
// The run

function defaults(ctx: CliContext): DoctorDeps {
  const system: HostSystem = { ...nodeHostSystem, env: ctx.env };
  return {
    system,
    nodeVersion: process.versions.node,
    pnpmVersion: defaultPnpmVersion(ctx.env),
    cachedBrowsers: (root) => new BrowserCache({ root }).list(),
    openssl: () => checkOpenssl(),
    loopback: checkLoopback,
    directory: (dir) => directoryStatus(dir),
    now: () => new Date(),
  };
}

/** Runs every check (read-only) and returns the doctor document. */
export async function runDoctor(ctx: CliContext, overrides: Partial<DoctorDeps> = {}): Promise<DoctorResult> {
  const deps: DoctorDeps = { ...defaults(ctx), ...overrides };
  const sys = deps.system;
  const hostOs = hostOsOf(sys.platform);
  const platform = hostPlatform(sys.platform);
  const config = await ctx.config();
  const checks: DoctorCheck[] = [];
  const add = (id: string, area: DoctorArea, r: HostCheckResult) => {
    const { status, summary, fix, details } = r;
    checks.push({ id, area, status, summary, ...(fix ? { fix } : {}), ...(details ? { details } : {}) });
  };

  // Runtime
  add('node', 'runtime', nodeCheck(deps.nodeVersion, await cliEngines()));
  add('pnpm', 'runtime', pnpmCheck(await deps.pnpmVersion(), await pnpmWorkspace(ctx.cwd)));
  const elevation = await checkElevation(sys);
  add('elevation', 'runtime', {
    status: 'ok',
    summary: `${elevation.elevated === undefined ? 'unknown' : elevation.elevated ? 'elevated' : 'not elevated'} (${elevation.via}); doctor never elevates`,
  });

  // Browsers
  const detect = ctx.deps.detect ?? (() => detectInstalledBrowsers({ os: platform.os, env: sys.env }));
  const installed = await detect();
  const cacheRoot = config.values.full.browsersPath;
  const cached = await deps.cachedBrowsers(cacheRoot).catch(() => [] as CachedBrowser[]);
  const pins = comparePins(installed, cached);
  for (const p of pins) add(`browser.${p.name}`, 'browsers', p);
  add('browsers.usable', 'browsers', usableChromium(pins));
  const build = await checkDevicelabBuild({
    os: platform.os,
    ...(config.values.full.build ? { build: config.values.full.build } : {}),
    ...(config.values.full.executablePath ? { executablePath: config.values.full.executablePath } : {}),
    ...(deps.buildFs ? { fs: deps.buildFs } : {}),
    ...(deps.buildDefaultPath ? { defaultPath: deps.buildDefaultPath } : {}),
  });
  add('build.devicelab-chromium', 'browsers', build);

  // GPU
  const gpu = await detectHostGpus(sys);
  const primary = gpu.gpus.find((g) => g.vendorId === '0x10de') ?? gpu.gpus[0];
  if (primary) {
    const smi = gpu.nvidiaSmi;
    add('gpu.host', 'gpu', {
      status: 'ok',
      summary: gpu.gpus
        .map(
          (g) =>
            `${g.name ?? 'GPU'} ${g.vendorId}:${g.deviceId}${g.driverVersion ? ` driver ${g.driverVersion}` : ''} (${g.source})`,
        )
        .join('; ')
        .concat(smi ? `; nvidia-smi ${smi.driverVersion ?? ''}`.trimEnd() : ''),
      details: { gpus: gpu.gpus, nvidiaSmi: smi ?? null, nvidiaSmiError: gpu.nvidiaSmiError ?? null },
    });
    const parts = await gpuPartsByPci(ctx);
    if (typeof parts === 'string') {
      add('gpu.part', 'gpu', {
        status: 'warn',
        summary: `profile repository not readable (${parts})`,
        fix: 'run from the repository root or pass --profiles-dir',
      });
    } else {
      const refs = parts.get(`${primary.vendorId}:${primary.deviceId}`);
      add(
        'gpu.part',
        'gpu',
        refs
          ? {
              status: 'ok',
              summary: `${refs.join(', ')} describes the host GPU ${primary.vendorId}:${primary.deviceId}`,
            }
          : {
              status: 'warn',
              summary: `no GPU part for the host GPU ${primary.vendorId}:${primary.deviceId}: host-matched GPU plans (clock locks) are unavailable`,
              fix: `devicelab part new gpu/<id> --set pci.vendor=${primary.vendorId} --set pci.device=${primary.deviceId}, then fill it from a capture`,
            },
      );
    }
  } else {
    add('gpu.host', 'gpu', {
      status: 'warn',
      summary: `no display adapter detected${gpu.nvidiaSmiError ? ` (nvidia-smi: ${gpu.nvidiaSmiError})` : ''}`,
      fix: 'pass --host-gpu vendor:device to launch and perf plan',
    });
  }

  // Resources
  let jobObjects: boolean | null = null;
  let cgroupDelegation: boolean | null = null;
  if (hostOs === 'windows') {
    const j = await checkWindowsJobObjects(sys);
    jobObjects = j.available;
    add('resources.job-objects', 'resources', j);
  } else if (hostOs === 'linux') {
    const c = await checkLinuxCgroups(sys);
    cgroupDelegation = c.delegation;
    add('resources.cgroup', 'resources', c);
  } else {
    add('resources.containers', 'resources', {
      status: 'ok',
      summary: 'macOS sessions run in per-session VMs (plans/04 section 11.4); no job objects or cgroups',
    });
  }
  const freq = await checkFrequencyControl(sys, elevation);
  add('resources.frequency-control', 'resources', freq);
  const clocks = checkGpuClockControl(gpu, elevation, sys.platform);
  add('resources.gpu-clocks', 'resources', clocks);

  // Network
  add('net.openssl', 'network', await deps.openssl());
  add('net.loopback', 'network', await deps.loopback());

  // Storage
  add('storage.browser-cache', 'storage', directoryCheck('DEVICELAB_CACHE', await deps.directory(cacheRoot)));
  const store = config.values.evidence.store;
  const evidenceDir = store === false ? defaultEvidenceDir(ctx.env) : store;
  const ev = directoryCheck('DEVICELAB_EVIDENCE_STORE', await deps.directory(evidenceDir), {
    required: store !== false,
  });
  add('storage.evidence-store', 'storage', {
    ...ev,
    summary: store === false ? `off (evidence.store false); default location ${ev.summary}` : ev.summary,
    ...(store === false && ev.status === 'warn' ? { status: 'ok' as const } : {}),
  });
  const sessionsDir = config.values.full.sessionsDir;
  if (sessionsDir) {
    add(
      'storage.sessions',
      'storage',
      directoryCheck('DEVICELAB_SESSIONS_DIR', await deps.directory(sessionsDir), { required: true }),
    );
  }

  // Data
  const root = path.dirname(path.resolve(ctx.cwd, config.values.profilesDir));
  add('data.gpu-dataset', 'data', await checkGpuDataset(sys, root));
  add('data.research', 'data', await researchCheck(sys, root));

  const counts: Record<CheckStatus, number> = { ok: 0, warn: 0, fail: 0 };
  for (const c of checks) counts[c.status]++;
  return {
    schema: DOCTOR_SCHEMA,
    createdAt: deps.now().toISOString(),
    devicelab: DEVICELAB_VERSION,
    host: { os: hostOs, arch: platform.arch, release: sys.osRelease() },
    checks,
    counts,
    perf: {
      os: hostOs,
      admin: elevation.elevated ?? null,
      frequencyControl: freq.frequencyControl ?? null,
      cgroupDelegation,
      jobObjects,
      gpuClockControl: clocks.capable,
      ...(freq.driver ? { cpufreqDriver: freq.driver } : {}),
      ...(freq.maxMHz ? { maxMHz: freq.maxMHz } : {}),
      gpu: primary
        ? {
            vendorId: primary.vendorId,
            deviceId: primary.deviceId,
            ...(primary.driverVersion ? { driverVersion: primary.driverVersion } : {}),
          }
        : null,
    },
  };
}

const AREA_TITLES: Record<DoctorArea, string> = {
  runtime: 'runtime',
  browsers: 'browsers (pinned stable versions)',
  gpu: 'gpu',
  resources: 'resource controls',
  network: 'network lab',
  storage: 'storage',
  data: 'data',
};

/** The human-readable report. */
export function formatDoctor(r: DoctorResult): string {
  const width = Math.max(...r.checks.map((c) => c.id.length));
  const lines = [
    `devicelab doctor: ${r.host.os} ${r.host.release} ${r.host.arch} (read-only: nothing was installed, downloaded or changed)`,
  ];
  for (const area of Object.keys(AREA_TITLES) as DoctorArea[]) {
    const list = r.checks.filter((c) => c.area === area);
    if (!list.length) continue;
    lines.push(AREA_TITLES[area]);
    for (const c of list) {
      lines.push(`  ${c.status.padEnd(4)}  ${c.id.padEnd(width)}  ${c.summary}`);
      if (c.fix && c.status !== 'ok') lines.push(`  ${''.padEnd(4)}  ${''.padEnd(width)}  fix: ${c.fix}`);
    }
  }
  lines.push(`${r.counts.ok} ok, ${r.counts.warn} warn, ${r.counts.fail} fail`);
  return lines.join('\n');
}

export const doctorCommand: Command = {
  name: 'doctor',
  summary: 'Check this host (read-only): Node, browsers vs pins, GPU, resource controls, OpenSSL, caches, data',
  usage,
  details: [
    'Each check prints ok, warn or fail and, unless ok, one line that fixes it. Exit code 1 when a check fails.',
    'Nothing is installed, downloaded, elevated or changed; commands run are read-only queries.',
    '--out <file> also writes the JSON result (devicelab.doctor/1); devicelab perf plan --doctor <file> reads it.',
  ],
  args: [0, 0],
  options: { out: { type: 'string' } },
  async run(ctx, _args, values) {
    const out = values.out;
    if (out !== undefined && (typeof out !== 'string' || out === '')) throw new UsageError('--out needs a file path');
    const result = await runDoctor(ctx, ctx.deps.doctor ?? {});
    if (typeof out === 'string') {
      await writeFile(path.resolve(ctx.cwd, out), `${JSON.stringify(result, null, 2)}\n`);
      ctx.info(`doctor result written to ${out}`);
    }
    if (ctx.flags.json) ctx.json(result);
    else ctx.out(formatDoctor(result));
    return result.counts.fail > 0 ? 1 : 0;
  },
};
