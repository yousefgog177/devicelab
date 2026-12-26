/**
 * The calibration runner (plans/07-performance.md A2 step 2): starts an installed Chromium-family browser with a fresh
 * temporary profile directory, runs the devicelab CPU suite in a page over CDP with the plan's repetition policy, and
 * returns a host calibration record. The browser it starts is always closed and its profile directory removed, also
 * on failure. The record holds no host name, user name, serial number or path (see calibration-record.ts).
 *
 * This is the only part of the calibration code that touches the machine; it is opt-in (callers invoke it).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { weakerPolicy } from './calibrated-rate.js';
import { REPETITION_POLICY } from './calibration.js';
import {
  buildCalibrationRecord,
  type CalibrationBrowser,
  type CalibrationHost,
  type CalibrationRecord,
  needsAnotherPass,
  type RepetitionPolicy,
} from './calibration-record.js';
import { CdpClient, CdpError, evaluate } from './cdp.js';
import { CPU_SUITE_SOURCE, CPU_SUITE_VERSION, type WorkloadSample } from './cpu-suite.js';

/** Default Microsoft Edge location on Windows. */
export const WINDOWS_EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

export interface CalibrationRunOptions {
  /** Browser executable (Chromium family: Edge, Chrome, Chromium, Brave). */
  executablePath: string;
  /** Browser name for the record; inferred from the CDP product string when omitted. */
  browserName?: CalibrationBrowser['name'];
  /**
   * Workload size multiplier (default {@link DEFAULT_CALIBRATION_SCALE}). Scores are per unit of work, but only
   * records of the same scale are compared.
   */
  scale?: number;
  /** Repetition policy (default plans/07 A2 step 3: 1 warm-up, 5..10 runs, CV 3%). */
  policy?: Partial<RepetitionPolicy>;
  /** Headless (default true). */
  headless?: boolean;
  /** Run under CDP `Emulation.setCPUThrottlingRate` (a closed-loop verification run). */
  throttleRate?: number;
  /** Progress callback (one line per pass). */
  onProgress?: (line: string) => void;
  /** Overall timeout, ms (default 15 minutes). */
  timeoutMs?: number;
  /** Aborts the run between passes (and the pass in flight); the browser is still closed and its directory removed. */
  signal?: AbortSignal;
}

/**
 * Default workload scale: 2, a pass of about 1.3 s on a desktop Core i9-12900KF in Edge 159. On that host, with other
 * work running (10 to 30% busy), scale 1 (about 0.65 s a pass) left one or two categories above the plan's 3% CV
 * after 10 runs in all of five calibrations; scale 2 met it in all three categories in three of five (CV 0.9 to 2.5%
 * after 5 runs) and left one to three categories at 3.0 to 4.5% in the other two. Short workloads time less steadily
 * (`js.numeric`, about 20 ms a pass at scale 1, varied 10 to 14% at every scale tried, likely from P-core / E-core
 * scheduling on that hybrid CPU), so a quiet host matters more than the scale.
 */
export const DEFAULT_CALIBRATION_SCALE = 2;

/**
 * `--quick`: a smaller workload scale and at most 6 measured runs, for a first look. The record says so (its
 * `policy` and `suite.scale`), and a rate derived from it is never `close` (see `weakerPolicy` in calibrated-rate.ts).
 */
export const QUICK_CALIBRATION: Readonly<Pick<CalibrationRunOptions, 'scale'> & { policy: Partial<RepetitionPolicy> }> =
  Object.freeze({ scale: 0.3, policy: Object.freeze({ minRuns: 5, maxRuns: 6 }) });

/**
 * Where a record is stored by default, relative to the working directory: plans/07 A2's
 * `calibration/<hostId>/<engine>/<browser>-<version>/...` without the host id (the record names no host) and, as no
 * target CPU enters a host record, the suite in place of the CPU part: `calibration/full/edge-159/cpu-suite-v1.json`.
 * A quick or CDP-shaped run gets its own name so it never replaces a full calibration.
 */
export function defaultRecordPath(
  r: Pick<CalibrationRecord, 'browser' | 'suite' | 'shaping' | 'policy' | 'engine'>,
): string {
  const major = /^(\d+)/.exec(r.browser.version)?.[1] ?? r.browser.version;
  const scale = r.suite.scale === DEFAULT_CALIBRATION_SCALE ? '' : `-scale${r.suite.scale}`;
  const short = weakerPolicy(r.policy).length ? '-short' : '';
  const shaped = r.shaping.mechanism === 'none' ? '' : `-cdp${r.shaping.rate}`;
  return path.posix.join(
    'calibration',
    r.engine,
    `${r.browser.name}-${major}`,
    `cpu-suite-v${r.suite.version}${scale}${short}${shaped}.json`,
  );
}

const GIB = 1024 ** 3;

/** Non-identifying host facts (CPU model, logical processors, arch, OS family and version, memory in GiB). */
export function describeHost(): CalibrationHost {
  const cpus = os.cpus();
  const platform =
    process.platform === 'win32'
      ? 'windows'
      : process.platform === 'darwin'
        ? 'macos'
        : process.platform === 'linux'
          ? 'linux'
          : 'other';
  const release = os.release().replace(/[^0-9A-Za-z._-]/g, '') || 'unknown';
  return {
    cpu: (cpus[0]?.model ?? 'unknown').trim().replace(/\s+/g, ' ').slice(0, 128) || 'unknown',
    logicalProcessors: os.availableParallelism?.() ?? cpus.length,
    arch: process.arch,
    os: `${platform}-${release}`,
    memoryGB: Math.round(os.totalmem() / GIB),
  };
}

/** Share of CPU time all logical processors spent busy over `ms` (0..1). */
export async function sampleBusy(ms: number): Promise<number> {
  const snap = () =>
    os.cpus().reduce(
      (a, c) => {
        const t = c.times;
        a.idle += t.idle;
        a.total += t.user + t.nice + t.sys + t.irq + t.idle;
        return a;
      },
      { idle: 0, total: 0 },
    );
  const a = snap();
  await new Promise((r) => setTimeout(r, ms));
  const b = snap();
  const total = b.total - a.total;
  return total > 0 ? Math.min(1, Math.max(0, 1 - (b.idle - a.idle) / total)) : 0;
}

/** Browser name from a CDP product / user-agent string. */
export function browserNameOf(product: string, userAgent = ''): CalibrationBrowser['name'] {
  const s = `${product} ${userAgent}`;
  if (/Edg(e|A|iOS)?\//.test(s)) return 'edge';
  if (/Brave/i.test(s)) return 'brave';
  if (/Chromium\//.test(s)) return 'chromium';
  if (/Chrome\//.test(s)) return 'chrome';
  return 'unknown';
}

async function waitForPort(dir: string, child: ChildProcess, timeoutMs: number): Promise<string> {
  const file = path.join(dir, 'DevToolsActivePort');
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new CdpError(`browser exited early with code ${child.exitCode}`);
    if (existsSync(file)) {
      const [port, wsPath] = (await readFile(file, 'utf8')).split(/\r?\n/);
      if (port && wsPath) return `ws://127.0.0.1:${port.trim()}${wsPath.trim()}`;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new CdpError(`browser did not open its DevTools port within ${timeoutMs} ms`);
}

function exited(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    child.once('exit', () => {
      clearTimeout(t);
      resolve(true);
    });
  });
}

/** Kills the browser's whole process tree (Windows `taskkill /T /F`, else SIGKILL). */
async function killTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const k = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      k.on('exit', () => resolve());
      k.on('error', () => resolve());
    });
  } else {
    child.kill('SIGKILL');
  }
  await exited(child, 5000);
}

/**
 * Runs the suite in the given browser and returns the record. Always closes the browser and removes its temporary
 * profile directory.
 */
export async function runCalibration(opts: CalibrationRunOptions): Promise<CalibrationRecord> {
  const scale = opts.scale ?? DEFAULT_CALIBRATION_SCALE;
  if (!(scale > 0)) throw new RangeError(`scale must be > 0, got ${scale}`);
  if (opts.throttleRate !== undefined && !(opts.throttleRate >= 1)) {
    throw new RangeError(`throttleRate must be >= 1 (CDP cannot speed up), got ${opts.throttleRate}`);
  }
  const policy: RepetitionPolicy = { ...REPETITION_POLICY, ...opts.policy };
  if (policy.maxRuns < policy.minRuns) throw new RangeError('policy.maxRuns must be >= policy.minRuns');
  if (!existsSync(opts.executablePath)) throw new CdpError(`browser not found: ${opts.executablePath}`);
  const headless = opts.headless ?? true;
  const progress = opts.onProgress ?? (() => {});
  const deadline = Date.now() + (opts.timeoutMs ?? 15 * 60_000);
  const signal = opts.signal;
  if (signal?.aborted) throw new CdpError('calibration aborted');

  // Competing load is sampled before the browser starts: sampled after the launch it would mostly measure the
  // browser's own start-up work.
  const busyBefore = await sampleBusy(1000);
  if (signal?.aborted) throw new CdpError('calibration aborted');
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-calibrate-'));
  const args = [
    `--user-data-dir=${userDataDir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--window-size=1280,800',
    ...(headless ? ['--headless=new'] : []),
    'about:blank',
  ];
  const child = spawn(opts.executablePath, args, { stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  let cdp: CdpClient | undefined;
  // On abort, closing the CDP connection fails the command in flight; the finally block then closes the browser.
  const onAbort = () => cdp?.close();
  signal?.addEventListener('abort', onAbort, { once: true });
  const checkAbort = () => {
    if (signal?.aborted) throw new CdpError('calibration aborted');
  };
  try {
    cdp = await CdpClient.connect(await waitForPort(userDataDir, child, 30_000));
    checkAbort();
    const version = await cdp.send<{ product: string; userAgent: string }>('Browser.getVersion');
    const fullVersion = /\/([0-9.]+)/.exec(version.product)?.[1] ?? '0';
    const browser: CalibrationBrowser = {
      name: opts.browserName ?? browserNameOf(version.product, version.userAgent),
      version: fullVersion,
      product: version.product.slice(0, 64),
      headless,
    };
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const loaded = await evaluate<number>(cdp, sessionId, CPU_SUITE_SOURCE);
    if (loaded !== CPU_SUITE_VERSION) throw new CdpError(`suite did not load (got ${String(loaded)})`);
    if (opts.throttleRate !== undefined && opts.throttleRate !== 1) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: opts.throttleRate }, { sessionId });
    }
    progress(
      `${browser.name} ${browser.version}${headless ? ' (headless)' : ''}: suite v${CPU_SUITE_VERSION}, scale ${scale}`,
    );

    const started = Date.now();
    const passes: WorkloadSample[][] = [];
    do {
      checkAbort();
      if (Date.now() > deadline) throw new CdpError('calibration timed out');
      await cdp.send('HeapProfiler.collectGarbage', {}, { sessionId });
      const samples = await evaluate<WorkloadSample[]>(
        cdp,
        sessionId,
        `globalThis.__devicelabCpuSuite.run({ scale: ${JSON.stringify(scale)} })`,
        Math.max(1000, deadline - Date.now()),
      );
      passes.push(samples);
      const total = samples.reduce((a, s) => a + s.ms, 0);
      const n = passes.length;
      progress(
        n <= policy.warmUpRuns
          ? `warm-up pass ${n}: ${total.toFixed(0)} ms`
          : `pass ${n - policy.warmUpRuns}: ${total.toFixed(0)} ms`,
      );
    } while (needsAnotherPass(passes, policy));
    checkAbort();
    const durationMs = Date.now() - started;
    const busyAfter = await sampleBusy(500);
    return buildCalibrationRecord({
      host: describeHost(),
      browser,
      scale,
      passes,
      policy,
      ...(opts.throttleRate !== undefined ? { shapingRate: opts.throttleRate } : {}),
      load: { busyBefore, busyAfter },
      durationMs,
      createdAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    });
  } catch (e) {
    if (signal?.aborted) throw new CdpError('calibration aborted');
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (cdp) {
      try {
        await cdp.send('Browser.close', {}, { timeoutMs: 5000 });
      } catch {
        // closing anyway
      }
      cdp.close();
    }
    if (!(await exited(child, 5000))) await killTree(child);
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}
