/**
 * Configuration (plans/09 "Configuration file", plans/02 "Configuration layering").
 *
 * Layers, lowest precedence first; the resolved configuration records which layer supplied every value:
 *   1. `default`        built-in defaults;
 *   2. `config-file`    `devicelab.config.{ts,mts,js,mjs,json}` (or the object passed as `config`);
 *   3. `cli`            command-line flags, for CLI commands;
 *   4. `env`            `DEVICELAB_*` environment variables;
 *   5. `launch-option`  `launch()` options.
 * This is plans/09's order. plans/02 lists environment variables above `launch()` options; plans/09 (the later, more
 * specific plan) puts `launch()` options on top, and so does this module.
 *
 * Profile values are not configuration: the profile is resolved by @devicelab/profiles, and `launch()` overrides become
 * its `override` layer there.
 */
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultEvidenceDir } from '@devicelab/evidence';
import { type BrowserBuild, defaultCacheRoot } from '@devicelab/full';
import { devicelabError } from './errors.js';

export type EngineChoice = 'auto' | 'full' | 'lite';
export type ClockMode = 'real' | 'throttled' | 'virtual';
export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace';
export type CdpTransport = 'pipe' | 'websocket';

export interface FullEngineConfig {
  /** Headless browser window (default true; `devicelab launch` without `--dry-run` opens a headed window). */
  headless?: boolean;
  /** Root of the browser cache (default: @devicelab/full's `defaultCacheRoot()`). */
  browsersPath?: string;
  /** A local browser executable to use instead of a cached build (its source is reported as `local-install`). */
  executablePath?: string;
  /** How devicelab talks CDP to the browser: `--remote-debugging-pipe` (default) or a WebSocket. */
  cdpTransport?: CdpTransport;
  /** Parent directory for session roots (default: the OS temp directory). */
  sessionsDir?: string;
  /**
   * The build of the browser executable (default `stock`). `devicelab-chromium` marks `executablePath` as devicelab's
   * own Chromium build with the GPU profile hooks (docs/adr/0015): the GPU is planned in the `native` tier.
   */
  build?: BrowserBuild;
  /**
   * How the profile's cameras, microphones and speakers are presented (default `virtual`: OS-level virtual devices,
   * delegated to @devicelab/vdev). `fake` opts in to Chromium's fake capture devices
   * (`--use-fake-device-for-media-stream`), which the report marks `simulated`.
   */
  mediaDevices?: MediaDevicesMode;
}

export type MediaDevicesMode = 'virtual' | 'fake';

/**
 * Lite engine defaults. Phase L1 (jsdom) runs on `node-v8` with the `node` transport and no GPU backend: `auto` values
 * resolve to those with a report warning, and any other value makes a lite launch throw `EB_COMPONENT_MISSING`.
 */
export interface LiteEngineConfig {
  realm?: 'auto' | 'pinned-v8' | 'spidermonkey' | 'javascriptcore' | 'node-v8';
  gpu?: 'swiftshader' | 'host' | 'farm' | 'wgpu';
  transport?: 'auto' | 'cronet' | 'gecko-components' | 'apple' | 'node';
}

/**
 * The evidence store (@devicelab/evidence; docs/adr/0010 section 4). Off by default: a session then keeps its evidence
 * in its own report only (ids `ev_session_<n>`, `ev_capture_<n>`).
 */
export interface EvidenceConfig {
  /**
   * `true`: the default store, `<cache root>/evidence` (`DEVICELAB_CACHE`, else `~/.cache/devicelab`); a path: that
   * directory; `false` (default): no store. With a store, every report persists the session's read-back and capture
   * evidence (content ids `ev_<sha256>`) and cites the stored ids.
   */
  store?: boolean | string;
  /**
   * With a store: reports reuse current stored evidence for entries the session could not verify, and mark entries
   * whose only stored evidence is stale `approximate` / `stale-evidence` (default true). `false` only writes.
   */
  reuse?: boolean;
}

/** The project configuration, as `devicelab.config.ts` exports it. */
export interface DeviceLabConfig {
  /** Where profiles live (a `profiles/` repository: `parts/`, `composed/`, `matrices/`). Default `profiles`. */
  profilesDir?: string;
  /** The profile used when none is given. */
  defaultProfile?: string;
  /**
   * Default `'auto'`: lite for profiles that meet the parity bar, full otherwise (today: always full, ADR 0006).
   * `'lite'` here selects the lite engine unless a higher layer (`--engine`, `DEVICELAB_ENGINE`, the launch option)
   * names another (launch.ts `selectEngine`).
   */
  engine?: EngineChoice;
  full?: FullEngineConfig;
  lite?: LiteEngineConfig;
  /** Default `'real'`. Full mode supports `'real'` only; lite supports `'real'` and `'virtual'` (launch.ts `clock`). */
  clock?: ClockMode;
  /** Default `devicelab-artifacts`. */
  artifactsDir?: string;
  /** Default timeout for actions, navigations and session start, in ms. Default 30 000. */
  timeout?: number;
  /** Default `'warn'`. */
  logLevel?: LogLevel;
  /** The evidence store (default off). */
  evidence?: EvidenceConfig;
}

export type ConfigLayer = 'default' | 'config-file' | 'cli' | 'env' | 'launch-option';

export interface ResolvedConfigValues {
  profilesDir: string;
  defaultProfile?: string;
  engine: EngineChoice;
  full: {
    headless: boolean;
    browsersPath: string;
    executablePath?: string;
    cdpTransport: CdpTransport;
    sessionsDir?: string;
    build?: BrowserBuild;
    mediaDevices?: MediaDevicesMode;
  };
  lite: LiteEngineConfig;
  clock: ClockMode;
  artifactsDir: string;
  timeout: number;
  logLevel: LogLevel;
  /** `store`: the store directory (`true` resolved to the default directory), or `false` for none. */
  evidence: { store: string | false; reuse: boolean };
}

export interface ResolvedConfig {
  values: ResolvedConfigValues;
  /** Dotted key (`full.headless`) -> the layer that supplied its value. */
  sources: Record<string, ConfigLayer>;
  /** The configuration file that was loaded, if any. */
  file?: string;
  /** Keys that were ignored (plans/09 keys this release does not implement yet). */
  warnings: string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------------------------

type KeyType =
  | { kind: 'string' }
  | { kind: 'path' }
  | { kind: 'boolean' }
  | { kind: 'boolean-or-path' }
  | { kind: 'number'; min: number }
  | { kind: 'enum'; values: readonly string[] };

interface KeySpec {
  key: string;
  type: KeyType;
  env?: readonly string[];
}

const ENGINES = ['auto', 'full', 'lite'] as const;
const CLOCKS = ['real', 'throttled', 'virtual'] as const;
const LOG_LEVELS = ['error', 'warn', 'info', 'debug', 'trace'] as const;

export const CONFIG_KEYS: readonly KeySpec[] = [
  { key: 'profilesDir', type: { kind: 'path' }, env: ['DEVICELAB_PROFILES_DIR'] },
  { key: 'defaultProfile', type: { kind: 'string' }, env: ['DEVICELAB_PROFILE', 'DEVICELAB_DEFAULT_PROFILE'] },
  { key: 'engine', type: { kind: 'enum', values: ENGINES }, env: ['DEVICELAB_ENGINE'] },
  { key: 'full.headless', type: { kind: 'boolean' }, env: ['DEVICELAB_HEADLESS'] },
  // DEVICELAB_CACHE is @devicelab/full's own variable for the cache root (defaultCacheRoot).
  { key: 'full.browsersPath', type: { kind: 'path' }, env: ['DEVICELAB_CACHE', 'DEVICELAB_BROWSERS_PATH'] },
  { key: 'full.executablePath', type: { kind: 'path' }, env: ['DEVICELAB_EXECUTABLE_PATH'] },
  { key: 'full.cdpTransport', type: { kind: 'enum', values: ['pipe', 'websocket'] }, env: ['DEVICELAB_CDP_TRANSPORT'] },
  { key: 'full.sessionsDir', type: { kind: 'path' }, env: ['DEVICELAB_SESSIONS_DIR'] },
  { key: 'full.build', type: { kind: 'enum', values: ['stock', 'devicelab-chromium'] }, env: ['DEVICELAB_BUILD'] },
  { key: 'full.mediaDevices', type: { kind: 'enum', values: ['virtual', 'fake'] }, env: ['DEVICELAB_MEDIA_DEVICES'] },
  {
    key: 'lite.realm',
    type: { kind: 'enum', values: ['auto', 'pinned-v8', 'spidermonkey', 'javascriptcore', 'node-v8'] },
  },
  { key: 'lite.gpu', type: { kind: 'enum', values: ['swiftshader', 'host', 'farm', 'wgpu'] } },
  { key: 'lite.transport', type: { kind: 'enum', values: ['auto', 'cronet', 'gecko-components', 'apple', 'node'] } },
  { key: 'clock', type: { kind: 'enum', values: CLOCKS }, env: ['DEVICELAB_CLOCK'] },
  { key: 'artifactsDir', type: { kind: 'path' }, env: ['DEVICELAB_ARTIFACTS_DIR'] },
  { key: 'timeout', type: { kind: 'number', min: 1 }, env: ['DEVICELAB_TIMEOUT'] },
  { key: 'logLevel', type: { kind: 'enum', values: LOG_LEVELS }, env: ['DEVICELAB_LOG_LEVEL'] },
  { key: 'evidence.store', type: { kind: 'boolean-or-path' }, env: ['DEVICELAB_EVIDENCE_STORE'] },
  { key: 'evidence.reuse', type: { kind: 'boolean' }, env: ['DEVICELAB_EVIDENCE_REUSE'] },
];

/** plans/09 configuration keys that this release accepts in a file but does not implement (they are ignored). */
const PLANNED_KEYS = new Set([
  'netlab',
  'automation',
  'grid',
  'renderFarm',
  'devices',
  'resources',
  'tracing',
  'har',
  'record',
  'report',
  'validate',
  'telemetry',
]);

const OBJECT_KEYS = new Set(['full', 'lite', 'evidence']);
const KEY_BY_NAME = new Map(CONFIG_KEYS.map((k) => [k.key, k]));

/** The environment variable that names a configuration file. */
export const CONFIG_ENV = 'DEVICELAB_CONFIG';
export const CONFIG_FILE_NAMES = [
  'devicelab.config.ts',
  'devicelab.config.mts',
  'devicelab.config.js',
  'devicelab.config.mjs',
  'devicelab.config.json',
] as const;

function defaults(): ResolvedConfigValues {
  return {
    profilesDir: 'profiles',
    engine: 'auto',
    full: { headless: true, browsersPath: defaultCacheRoot({}), cdpTransport: 'pipe' },
    lite: {},
    clock: 'real',
    artifactsDir: 'devicelab-artifacts',
    timeout: 30_000,
    logLevel: 'warn',
    evidence: { store: false, reuse: true },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------

function invalid(where: string, message: string, cause?: unknown): never {
  throw devicelabError('EB_CONFIG_INVALID', `${where}: ${message}`, {
    ...(cause === undefined ? {} : { cause }),
    fix: 'see the configuration keys in plans/09 "Configuration file"',
  });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkValue(spec: KeySpec, value: unknown, where: string): unknown {
  const t = spec.type;
  const bad = (expected: string) =>
    invalid(where, `${spec.key} must be ${expected}, got ${JSON.stringify(value) ?? String(value)}`);
  switch (t.kind) {
    case 'string':
    case 'path':
      if (typeof value !== 'string' || value.length === 0) bad('a non-empty string');
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') bad('true or false');
      return value;
    case 'boolean-or-path':
      if (typeof value !== 'boolean' && (typeof value !== 'string' || value.length === 0))
        bad('true, false or a directory');
      return value;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < t.min) bad(`a number >= ${t.min}`);
      return value;
    case 'enum':
      if (typeof value !== 'string' || !t.values.includes(value)) bad(`one of ${t.values.join(', ')}`);
      return value;
  }
}

/** Flattens a configuration object to dotted keys, validating every known key and collecting unknown ones. */
function flattenConfig(config: unknown, where: string, warnings: string[] | undefined): Map<string, unknown> {
  if (!isObject(config)) invalid(where, 'the configuration must be an object');
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) continue;
    if (OBJECT_KEYS.has(key)) {
      if (!isObject(value)) invalid(where, `${key} must be an object`);
      for (const [sub, v] of Object.entries(value)) {
        if (v === undefined) continue;
        const spec = KEY_BY_NAME.get(`${key}.${sub}`);
        if (!spec) invalid(where, `unknown key ${key}.${sub}`);
        out.set(spec.key, checkValue(spec, v, where));
      }
      continue;
    }
    const spec = KEY_BY_NAME.get(key);
    if (spec) {
      out.set(key, checkValue(spec, value, where));
    } else if (PLANNED_KEYS.has(key) && warnings) {
      warnings.push(`${where}: ${key} is not implemented in this release and is ignored`);
    } else {
      invalid(where, `unknown key ${key}`);
    }
  }
  return out;
}

/** `defineConfig()`: types and validates a configuration object (plans/09). */
export function defineConfig(config: DeviceLabConfig): DeviceLabConfig {
  flattenConfig(config, 'defineConfig()', []);
  return config;
}

// ---------------------------------------------------------------------------------------------------------------
// Environment variables
// ---------------------------------------------------------------------------------------------------------------

function parseEnvValue(spec: KeySpec, name: string, raw: string): unknown {
  const where = `environment variable ${name}`;
  switch (spec.type.kind) {
    case 'boolean': {
      const v = raw.trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(v)) return true;
      if (['0', 'false', 'no', 'off'].includes(v)) return false;
      return invalid(where, `expected true/false or 1/0, got "${raw}"`);
    }
    case 'boolean-or-path': {
      const v = raw.trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(v)) return true;
      if (['0', 'false', 'no', 'off'].includes(v)) return false;
      return raw;
    }
    case 'number': {
      const n = Number(raw);
      return checkValue(spec, Number.isFinite(n) ? n : raw, where);
    }
    default:
      return checkValue(spec, raw, where);
  }
}

function envLayer(env: Record<string, string | undefined>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const spec of CONFIG_KEYS) {
    // Later names in `env` win over earlier ones (DEVICELAB_BROWSERS_PATH over DEVICELAB_CACHE).
    for (const name of spec.env ?? []) {
      const raw = env[name];
      if (raw !== undefined && raw !== '') out.set(spec.key, parseEnvValue(spec, name, raw));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Configuration file
// ---------------------------------------------------------------------------------------------------------------

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Finds `devicelab.config.*` in a directory. */
export async function findConfigFile(dir: string): Promise<string | undefined> {
  for (const name of CONFIG_FILE_NAMES) {
    const p = path.join(dir, name);
    if (await isFile(p)) return p;
  }
  return undefined;
}

/** Loads a configuration file: JSON, or a module whose default export is the configuration (or returns it). */
export async function loadConfigFile(file: string): Promise<unknown> {
  const where = `configuration file ${file}`;
  if (!(await isFile(file))) invalid(where, 'file not found');
  if (file.endsWith('.json')) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (e) {
      return invalid(where, `not valid JSON: ${(e as Error).message}`, e);
    }
  }
  let mod: Record<string, unknown>;
  try {
    // .ts / .mts load through Node's built-in type stripping (Node >= 23.6).
    mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  } catch (e) {
    return invalid(where, `cannot be loaded: ${(e as Error).message}`, e);
  }
  let config = 'default' in mod ? mod.default : mod;
  if (typeof config === 'function') config = await (config as () => unknown)();
  return config;
}

// ---------------------------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------------------------

export interface ResolveConfigInput {
  /** Base directory for relative paths of the cli, env and launch-option layers; default `process.cwd()`. */
  cwd?: string;
  /** Default `process.env`. */
  env?: Record<string, string | undefined>;
  /**
   * The configuration file layer: a path, an object used instead of a file, or `false` for none. Default: the file
   * named by `DEVICELAB_CONFIG`, else `devicelab.config.*` in `cwd`.
   */
  config?: string | DeviceLabConfig | false;
  /** Command-line flags (CLI commands only). */
  cli?: DeviceLabConfig;
  /** `launch()` options mapped to configuration keys. */
  options?: DeviceLabConfig;
}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(homedir(), p.slice(1)) : p;
}

function setAt(target: Record<string, unknown>, key: string, value: unknown): void {
  const [head, sub] = key.split('.') as [string, string | undefined];
  if (sub === undefined) {
    target[head] = value;
    return;
  }
  if (typeof target[head] !== 'object' || target[head] === null) target[head] = {};
  (target[head] as Record<string, unknown>)[sub] = value;
}

/** Resolves the configuration layers (see the module header). */
export async function resolveConfig(input: ResolveConfigInput = {}): Promise<ResolvedConfig> {
  const cwd = path.resolve(input.cwd ?? process.cwd());
  const env = input.env ?? process.env;
  const warnings: string[] = [];
  const base = defaults();
  base.profilesDir = path.resolve(cwd, base.profilesDir);
  base.artifactsDir = path.resolve(cwd, base.artifactsDir);
  const values = base as unknown as Record<string, unknown>;
  const sources: Record<string, ConfigLayer> = {};
  for (const spec of CONFIG_KEYS) sources[spec.key] = 'default';
  // Keys without a default have no source until a layer sets them.
  for (const k of [
    'defaultProfile',
    'full.executablePath',
    'full.sessionsDir',
    'full.build',
    'full.mediaDevices',
    'lite.realm',
    'lite.gpu',
    'lite.transport',
  ])
    delete sources[k];

  const apply = (layer: ConfigLayer, flat: Map<string, unknown>, baseDir: string) => {
    for (const [key, raw] of flat) {
      const spec = KEY_BY_NAME.get(key);
      const isPath = spec?.type.kind === 'path' || (spec?.type.kind === 'boolean-or-path' && typeof raw === 'string');
      const value = isPath ? path.resolve(baseDir, expandHome(raw as string)) : raw;
      setAt(values, key, value);
      sources[key] = layer;
    }
  };

  // 2. configuration file
  let file: string | undefined;
  if (input.config !== false) {
    if (isObject(input.config)) {
      apply('config-file', flattenConfig(input.config, 'configuration object', warnings), cwd);
    } else {
      const named = typeof input.config === 'string' ? input.config : env[CONFIG_ENV];
      file = named ? path.resolve(cwd, named) : await findConfigFile(cwd);
      if (file !== undefined) {
        const loaded = await loadConfigFile(file);
        apply('config-file', flattenConfig(loaded, `configuration file ${file}`, warnings), path.dirname(file));
      }
    }
  }
  // 3. CLI flags, 4. environment variables, 5. launch() options
  if (input.cli) apply('cli', flattenConfig(input.cli, 'command-line flags', warnings), cwd);
  apply('env', envLayer(env), cwd);
  if (input.options) apply('launch-option', flattenConfig(input.options, 'launch() options', warnings), cwd);
  // `evidence.store: true` names the default store directory.
  const evidence = (values as unknown as ResolvedConfigValues).evidence as { store: string | boolean; reuse: boolean };
  if (evidence.store === true) evidence.store = defaultEvidenceDir(env);

  return {
    values: values as unknown as ResolvedConfigValues,
    sources,
    ...(file === undefined ? {} : { file }),
    warnings,
  };
}
