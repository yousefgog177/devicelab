/**
 * Launching a Chromium-family browser (Edge, Chrome, Chromium) for the network lab.
 *
 * Every launch gets a fresh temporary user-data-dir that is deleted on close, and everything that makes the browser
 * reach or trust the lab is a per-launch command-line switch, never machine state:
 * - `--host-resolver-rules=MAP *.lab.test 127.0.0.1` sends lab names to the loopback servers (no hosts file);
 * - `--ignore-certificate-errors-spki-list` lists the SPKI hashes the lab trusts for this launch. Chromium honours it
 *   only together with `--user-data-dir` (research/network/net-knobs.json, `trust.ignoreCertificateErrors`); nothing
 *   is added to the Windows certificate store or to policies;
 * - `--no-proxy-server`, so a system proxy never sees lab traffic;
 * - optional `--disable-http2`, `--ssl-version-min` / `--ssl-version-max` (chrome_switches.h at 159).
 * The browser is driven over `--remote-debugging-pipe`, so no debugging port is opened. `close()` asks the browser to
 * quit, then kills only the process this module started (and its children) if it does not exit.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { CdpPipe } from './cdp-pipe.js';

export interface BrowserSpec {
  /** Only Chromium-family browsers are driven today. */
  readonly family: 'chromium';
  readonly executablePath: string;
  /** Short label for reports, e.g. `edge`. Default `chromium`. */
  readonly name?: string;
  /** Default true (`--headless=new`, same network stack as a headed browser, no window on the desktop). */
  readonly headless?: boolean;
}

export interface ChromiumLaunchOptions {
  /** Base64 SHA-256 SPKI hashes for `--ignore-certificate-errors-spki-list`. */
  readonly spkiAllowlist?: readonly string[];
  readonly disableHttp2?: boolean;
  readonly sslVersionMin?: 'tls1.2' | 'tls1.3';
  readonly sslVersionMax?: 'tls1.2' | 'tls1.3';
  /** Write a NetLog into the user-data-dir and return it from `close()` (certificate status bits). Default true. */
  readonly netLog?: boolean;
  /** Startup and per-command timeout. Default 30 s. */
  readonly timeoutMs?: number;
}

export interface LaunchedChromium {
  readonly cdp: CdpPipe;
  /** `Browser.getVersion().product` as the browser reports it. */
  readonly product: string;
  /** Closes the browser, deletes the user-data-dir; returns the NetLog text when one was written. */
  close(): Promise<{ netLog: string | null }>;
}

/** Processes started here and not yet closed; killed on process exit as a last resort. */
const live = new Set<ChildProcess>();
let exitHookInstalled = false;

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      return;
    } catch {
      // fall through to a plain kill
    }
  }
  child.kill('SIGKILL');
}

function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {
    // A file can stay locked for a moment after the browser exits; the exit hook tries again.
  }
}

export function chromiumArgs(userDataDir: string, spec: BrowserSpec, options: ChromiumLaunchOptions): string[] {
  const args = [
    '--remote-debugging-pipe',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--mute-audio',
    '--no-proxy-server',
    '--host-resolver-rules=MAP *.lab.test 127.0.0.1',
  ];
  if (spec.headless !== false) args.push('--headless=new');
  if (options.spkiAllowlist?.length) {
    args.push(`--ignore-certificate-errors-spki-list=${options.spkiAllowlist.join(',')}`);
  }
  if (options.disableHttp2) args.push('--disable-http2');
  if (options.sslVersionMin) args.push(`--ssl-version-min=${options.sslVersionMin}`);
  if (options.sslVersionMax) args.push(`--ssl-version-max=${options.sslVersionMax}`);
  if (options.netLog !== false) args.push(`--log-net-log=${join(userDataDir, 'netlog.json')}`);
  args.push('about:blank');
  return args;
}

export async function launchChromium(
  spec: BrowserSpec,
  options: ChromiumLaunchOptions = {},
): Promise<LaunchedChromium> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const userDataDir = mkdtempSync(join(tmpdir(), 'devicelab-netlab-browser-'));
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', () => {
      for (const child of live) killTree(child);
    });
  }
  // Fresh profile with Safe Browsing off. Edge still posts top-level navigations (here: lab.test URLs only) to
  // SmartScreen; only the SmartScreenEnabled policy turns that off, and policies need the registry on Windows.
  // Network prediction off (`net.network_prediction_options` 2, "never"): otherwise the loading predictor preconnects
  // to a navigation's origin, the navigation takes that socket, and resource timing reports no connect or TLS time.
  mkdirSync(join(userDataDir, 'Default'));
  writeFileSync(
    join(userDataDir, 'Default', 'Preferences'),
    JSON.stringify({ safebrowsing: { enabled: false }, net: { network_prediction_options: 2 } }),
  );
  const cleanupOnExit = (): void => removeDir(userDataDir);
  process.once('exit', cleanupOnExit);

  let child: ChildProcess;
  try {
    child = spawn(spec.executablePath, chromiumArgs(userDataDir, spec, options), {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', reject);
    });
  } catch (error) {
    process.off('exit', cleanupOnExit);
    removeDir(userDataDir);
    throw new Error(`netlab: cannot start ${spec.name ?? 'chromium'}: ${(error as Error).message}`);
  }
  live.add(child);
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null) resolve();
    else child.once('exit', () => resolve());
  });

  const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable, timeoutMs);
  let closed = false;
  const close = async (): Promise<{ netLog: string | null }> => {
    if (closed) return { netLog: null };
    closed = true;
    const waitExit = (ms: number) =>
      Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
    if (!cdp.isClosed) await cdp.send('Browser.close').catch(() => undefined);
    if (!(await waitExit(10_000))) {
      killTree(child);
      await waitExit(5_000);
    }
    cdp.close();
    live.delete(child);
    let netLog: string | null = null;
    if (options.netLog !== false) {
      try {
        netLog = readFileSync(join(userDataDir, 'netlog.json'), 'utf8');
      } catch {
        netLog = null;
      }
    }
    removeDir(userDataDir);
    process.off('exit', cleanupOnExit);
    return { netLog };
  };

  try {
    const version = await cdp.send<{ product: string }>('Browser.getVersion');
    return { cdp, product: version.product, close };
  } catch (error) {
    await close();
    throw new Error(`netlab: ${spec.name ?? 'chromium'} did not answer over CDP: ${(error as Error).message}`);
  }
}
