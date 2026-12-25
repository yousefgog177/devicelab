/**
 * Browser process spawning behind an interface, so the lifecycle can be tested with a fake process.
 *
 * plans/04 §13 spawns suspended, assigns the process to its resource container, then resumes it. Node's
 * child_process cannot create a suspended process; the container hook below runs right after spawn, and a native
 * launcher from @devicelab/perf replaces this one for exact containment.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { DeviceLabError } from '../errors.js';

export interface LaunchSpec {
  executable: string;
  args: string[];
  transport: 'pipe' | 'websocket';
  env?: Record<string, string | undefined>;
  cwd?: string;
}

export interface BrowserProcess {
  readonly pid: number | undefined;
  /** fd 3 (to the browser) and fd 4 (from the browser) for `--remote-debugging-pipe`. */
  readonly pipe?: { toBrowser: Writable; fromBrowser: Readable };
  onStderrLine(cb: (line: string) => void): void;
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
  kill(): void;
}

export interface BrowserLauncher {
  launch(spec: LaunchSpec): Promise<BrowserProcess>;
}

/** Resource container hook (job object, cgroup scope); implemented by @devicelab/perf. */
export interface ResourceContainer {
  assign(pid: number): Promise<void>;
  dispose(): Promise<void>;
}

export const nodeLauncher: BrowserLauncher = {
  async launch(spec) {
    const pipe = spec.transport === 'pipe';
    const child = spawn(spec.executable, spec.args, {
      stdio: pipe ? ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, ...spec.env },
      ...(spec.cwd ? { cwd: spec.cwd } : {}),
      windowsHide: false,
    });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (e) =>
        reject(new DeviceLabError('EB_BROWSER_LAUNCH', `cannot start ${spec.executable}`, { cause: e })),
      );
    });
    const stderr = child.stdio[2] as Readable;
    const lines = createInterface({ input: stderr });
    const proc: BrowserProcess = {
      pid: child.pid,
      onStderrLine: (cb) => {
        lines.on('line', cb);
      },
      exited,
      kill: () => {
        child.kill();
      },
      ...(pipe ? { pipe: { toBrowser: child.stdio[3] as Writable, fromBrowser: child.stdio[4] as Readable } } : {}),
    };
    return proc;
  },
};
