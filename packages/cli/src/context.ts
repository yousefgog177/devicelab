/**
 * What every command receives: output streams, the working directory and environment, global flags, lazily resolved
 * configuration and profile repository, and injectable services (so tests run commands in-process with no browser).
 */
import type { BrowserLauncher, InstalledBrowser } from '@devicelab/full';
import type { CalibrationRecord, CalibrationRunOptions } from '@devicelab/perf';
import type { Repository } from '@devicelab/profiles';
import {
  type DeviceLabConfig,
  type Environment,
  profileRepository,
  type ResolvedConfig,
  resolveConfig,
} from 'devicelab';
import type { DoctorDeps } from './commands/doctor.js';

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

/** Services commands use that touch the machine; tests replace them. */
export interface CliDeps {
  /** Browser process launcher for `devicelab launch` without `--dry-run` (default @devicelab/full's `nodeLauncher`). */
  launcher?: BrowserLauncher;
  /** Local browser detection (default @devicelab/full's `detectInstalledBrowsers`, which reads files only). */
  detect?: () => Promise<InstalledBrowser[]>;
  /** Resolves when an interactive `devicelab launch` session should end (default: SIGINT or SIGTERM). */
  waitForStop?: (env: Environment) => Promise<void>;
  /** Reads a browser executable's version for full-mode launches (default @devicelab/full's `executableVersion`). */
  executableVersion?: (executablePath: string) => Promise<string | undefined>;
  /** CPU calibration runner for `devicelab perf calibrate` (default @devicelab/perf's `runCalibration`). */
  calibrate?: (options: CalibrationRunOptions) => Promise<CalibrationRecord>;
  /** Host access of `devicelab doctor` (default: the real, read-only checks). */
  doctor?: Partial<DoctorDeps>;
}

export interface GlobalFlags {
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  config?: string;
  profilesDir?: string;
}

/** Thrown for wrong command-line usage (exit code 2). */
export class UsageError extends Error {
  override readonly name = 'UsageError';
  constructor(
    message: string,
    readonly usage?: string,
  ) {
    super(message);
  }
}

export class CliContext {
  #config: Promise<ResolvedConfig> | undefined;
  #repo: Promise<Repository> | undefined;

  constructor(
    readonly io: CliIo,
    readonly cwd: string,
    readonly env: Record<string, string | undefined>,
    readonly flags: GlobalFlags,
    readonly deps: CliDeps,
  ) {}

  /** The command-line flags layer of the configuration. */
  get cliConfig(): DeviceLabConfig {
    return this.flags.profilesDir === undefined ? {} : { profilesDir: this.flags.profilesDir };
  }

  config(): Promise<ResolvedConfig> {
    this.#config ??= resolveConfig({
      cwd: this.cwd,
      env: this.env,
      cli: this.cliConfig,
      ...(this.flags.config === undefined ? {} : { config: this.flags.config }),
    });
    return this.#config;
  }

  repository(): Promise<Repository> {
    this.#repo ??= this.config().then((c) => profileRepository(c.values.profilesDir));
    return this.#repo;
  }

  out(text: string): void {
    this.io.stdout(text.endsWith('\n') ? text : `${text}\n`);
  }

  json(value: unknown): void {
    this.io.stdout(`${JSON.stringify(value, null, 2)}\n`);
  }

  /** Informational lines on stderr, suppressed by `--quiet`. */
  info(text: string): void {
    if (!this.flags.quiet) this.io.stderr(text.endsWith('\n') ? text : `${text}\n`);
  }
}
