/**
 * The lite path of `launch()` (`engine: 'lite'`): a @devicelab/lite session (plans/05 phase L1 on jsdom) behind the
 * same environment members and report format as full mode, so a test switches engines by changing one option.
 *
 * ```ts
 * await using env = await launch('example-win11-edge-rtx5070ti-1440p', { engine: 'lite' });
 * const { page } = await env.newPage('<script>document.title = String(devicePixelRatio)</script>');
 * await page.evaluate(() => document.title);              // '1.25'
 * env.report().entry('display.scaleFactor')?.status;      // 'exact' after the read-back probe
 * ```
 *
 * What lite phase L1 cannot do through `launch()` is refused with a clear error, never ignored:
 * - full-engine launch options (`executablePath`, `headless: false`, `full`, `hooks`, `host`, `perf: { apply: true }`)
 *   throw `EB_CONFIG_INVALID`;
 * - lite features of later phases (`realm` other than `node-v8`, any `gpu` backend, `transport` other than `node`,
 *   `clock: 'throttled'`) throw `EB_COMPONENT_MISSING`; `realm: 'auto'` and `transport: 'auto'` run as `node-v8` and
 *   `node` with a report warning;
 * - the options no engine has yet (`netlab`, `snapshot`, `record`, `grid`, `seed`, `devices`, `tracing`, `har`) throw
 *   `EB_COMPONENT_MISSING` in launch.ts, as for full mode.
 * Performance shaping (@devicelab/perf) is not planned for lite sessions: they run inside this Node.js process.
 *
 * @devicelab/lite (and jsdom) is imported when a lite launch happens, so full-mode users do not load it (plans/02:
 * `devicelab` loads the engine a test asks for).
 */
import { type HostInfo, hostPlatform } from '@devicelab/full';
import type { LiteEngineInfo, LitePage, LiteSession } from '@devicelab/lite';
import type { Resolution } from '@devicelab/profiles';
import type { ProfileLayer } from '@devicelab/schema';
import type { ResolvedConfig } from './config.js';
import { devicelabError } from './errors.js';
import { evidenceSettings, liteEvidenceKey, SessionEvidence } from './evidence.js';
import type { LaunchOptions, LiteEnvironment, LitePageHandle } from './launch.js';
import { buildLiteReportDocument, type EngineSelection, Report } from './report.js';
import { type RuntimeUpdateRecord, resolveRuntimeUpdate, runtimeUpdateRecord, serialised } from './runtime.js';

/** Page settings of a lite session (@devicelab/lite `LiteSessionOptions`), as `launch()` option `lite`. */
export interface LiteLaunchSettings {
  /** Load subresources (scripts, style sheets) of pages (default true). */
  subresources?: boolean;
  /** Forward page console output to the Node.js console (default false; see `page.console`). */
  forwardConsole?: boolean;
  /** Host time zone the report compares the profile's with (default: this process's). */
  hostTimeZone?: string;
}

/** Launch options that configure a browser process: they apply to the full engine only. */
function fullOnlyOptions(options: LaunchOptions): string[] {
  const set: string[] = [];
  if (options.executablePath !== undefined) set.push('executablePath');
  if (options.headless === false) set.push('headless: false');
  if (options.full !== undefined && Object.keys(options.full).length > 0) set.push('full');
  if (options.hooks !== undefined && Object.keys(options.hooks).length > 0) set.push('hooks');
  if (options.host !== undefined) set.push('host');
  if (options.perf?.apply) set.push('perf.apply');
  return set;
}

function missing(what: string, details: Record<string, unknown>, fix: string): never {
  throw devicelabError('EB_COMPONENT_MISSING', `${what}, which lite phase L1 does not have`, {
    details: { engine: 'lite', phase: 'L1', ...details },
    fix,
  });
}

/**
 * Checks a lite launch before anything starts: refuses what lite phase L1 cannot do, and returns warnings for the
 * `auto` values it resolves to its only realm host and transport.
 */
export function checkLiteOptions(options: LaunchOptions, config: ResolvedConfig): string[] {
  const fullOnly = fullOnlyOptions(options);
  if (fullOnly.length > 0) {
    throw devicelabError(
      'EB_CONFIG_INVALID',
      `launch option${fullOnly.length > 1 ? 's' : ''} ${fullOnly.map((o) => `"${o}"`).join(', ')} appl${fullOnly.length > 1 ? 'y' : 'ies'} to the full engine only (engine "lite")`,
      { details: { engine: 'lite', options: fullOnly }, fix: `remove ${fullOnly.join(', ')}, or use engine: 'full'` },
    );
  }
  const warnings: string[] = [];
  const { realm, gpu, transport } = config.values.lite;
  const from = (key: string) => config.sources[key] ?? 'default';
  if (realm === 'auto') {
    warnings.push(
      `lite.realm "auto" (${from('lite.realm')}) runs on node-v8 (Node's own V8) in phase L1: the profile browser's own engine is a later phase`,
    );
  } else if (realm !== undefined && realm !== 'node-v8') {
    missing(
      `realm "${realm}" (${from('lite.realm')}) needs a lite realm host`,
      { option: 'realm', value: realm },
      "use realm 'node-v8' or leave it unset",
    );
  }
  if (gpu !== undefined) {
    missing(
      `gpu "${gpu}" (${from('lite.gpu')}) needs a lite GPU backend`,
      { option: 'gpu', value: gpu },
      "leave gpu unset: lite phase L1 presents the profile's WebGL values without rendering; use engine: 'full' for a real GPU",
    );
  }
  if (transport === 'auto') {
    warnings.push(
      `lite.transport "auto" (${from('lite.transport')}) uses the node transport (Node's fetch and jsdom's loader) in phase L1`,
    );
  } else if (transport !== undefined && transport !== 'node') {
    missing(
      `transport "${transport}" (${from('lite.transport')}) needs a lite network transport`,
      { option: 'transport', value: transport },
      "use transport 'node' or leave it unset",
    );
  }
  if (config.values.clock === 'throttled') {
    missing(
      `clock "throttled" (${from('clock')}) needs throttled time`,
      { option: 'clock', value: 'throttled' },
      "use clock: 'real' or 'virtual'",
    );
  }
  return warnings;
}

/** The host the lite session runs on: this process. */
function sessionHost(): HostInfo {
  const h = hostPlatform();
  return { os: h.os, arch: h.arch };
}

function sessionSettings(options: LaunchOptions) {
  const l = options.lite ?? {};
  return {
    ...(l.subresources === undefined ? {} : { subresources: l.subresources }),
    ...(l.forwardConsole === undefined ? {} : { forwardConsole: l.forwardConsole }),
    ...(l.hostTimeZone === undefined ? {} : { hostTimeZone: l.hostTimeZone }),
  };
}

/** Opens the lite session (or, with `dryRun`, plans it) and wraps it as a `LiteEnvironment`. */
export async function launchLite(
  resolution: Resolution,
  engine: EngineSelection,
  config: ResolvedConfig,
  options: LaunchOptions,
  warnings: string[],
): Promise<LiteEnvironment> {
  const { createLiteSession, derivePlatform, engineInfo, plannedEntries } = await import('@devicelab/lite');
  const host = sessionHost();
  const settings = sessionSettings(options);
  if (options.dryRun) {
    const platform = derivePlatform(
      resolution.resolved,
      settings.hostTimeZone === undefined ? {} : { hostTimeZone: settings.hostTimeZone },
    );
    const report = new Report(
      buildLiteReportDocument({
        resolution,
        engine,
        config,
        platform,
        liteEngine: engineInfo(),
        host,
        planned: plannedEntries(resolution.resolved, platform),
        warnings,
      }),
    );
    return {
      id: null,
      engine: 'lite',
      dryRun: true,
      profile: resolution,
      plan: platform,
      config,
      session: undefined,
      clock: undefined,
      newPage: async () => {
        throw devicelabError('EB_BROWSER_LAUNCH', 'a dry-run environment has no pages', {
          details: { engine: 'lite' },
          fix: 'launch without dryRun to open the lite session',
        });
      },
      update: async () => {
        throw devicelabError('EB_BROWSER_LAUNCH', 'a dry-run environment has no running session to update', {
          details: { engine: 'lite' },
          fix: 'launch without dryRun, or pass the values as launch() overrides',
        });
      },
      report: () => report,
      close: async () => report,
      [Symbol.asyncDispose]: async () => undefined,
    };
  }

  const session = await createLiteSession(resolution, settings);
  if (config.values.clock === 'virtual') session.clock.install();
  if (options.signal?.aborted) {
    await session.close();
    throw devicelabError('EB_BROWSER_LAUNCH', 'launch was aborted', { cause: options.signal.reason });
  }
  return liteSessionEnvironment(resolution, engine, config, session, engineInfo(), host, warnings, options.signal);
}

function liteSessionEnvironment(
  launchProfile: Resolution,
  engine: EngineSelection,
  config: ResolvedConfig,
  session: LiteSession,
  liteEngine: LiteEngineInfo,
  host: HostInfo,
  warnings: string[],
  signal: AbortSignal | undefined,
): LiteEnvironment {
  // The current profile: runtime updates (env.update) replace it.
  let profile = launchProfile;
  const history: RuntimeUpdateRecord[] = [];
  // The evidence store (opt-in): applied to and fed by every report, after the read-back probe.
  const settings = evidenceSettings(config);
  const store = settings ? new SessionEvidence(settings) : undefined;
  const build = (report: ReturnType<LiteSession['report']>) => {
    const doc = buildLiteReportDocument({
      resolution: profile,
      engine,
      config,
      platform: session.platform,
      liteEngine,
      host,
      session: report,
      warnings,
    });
    if (history.length > 0) doc.runtimeUpdates = structuredClone(history);
    store?.apply(doc, liteEvidenceKey(profile, doc, liteEngine));
    return new Report(doc);
  };
  let pageCount = 0;
  let firstHandedOut = false;
  let closing: Promise<Report> | undefined;
  const close = () => {
    closing ??= session.close().then(build);
    return closing;
  };
  signal?.addEventListener('abort', () => void close().catch(() => undefined), { once: true });

  const newPage = async (url?: string): Promise<LitePageHandle> => {
    if (closing) {
      throw devicelabError('EB_PROTOCOL', `the lite session ${session.id} is closed`, {
        details: { engine: 'lite', session: session.id },
        fix: 'open pages before env.close()',
      });
    }
    let page: LitePage;
    if (!firstHandedOut && !session.page.closed) {
      page = session.page;
      firstHandedOut = true;
    } else {
      page = await session.newPage();
    }
    pageCount += 1;
    if (url !== undefined) await page.goto(url);
    return { engine: 'lite', targetId: `${session.id}/page-${pageCount}`, sessionId: session.id, page };
  };

  const update = serialised(async (patch: ProfileLayer): Promise<RuntimeUpdateRecord> => {
    if (closing) {
      throw devicelabError('EB_PROTOCOL', `the lite session ${session.id} is closed`, {
        details: { engine: 'lite', session: session.id },
        fix: 'call update() before env.close()',
      });
    }
    const r = await resolveRuntimeUpdate(profile, patch);
    const at = new Date();
    const result = r.changes.length > 0 ? session.update(r.resolution) : undefined;
    profile = r.resolution;
    // The read-back of the changed entries: the report's probe runs in the first page now (and again for every
    // report, so the lite record cites no evidence ids: each report has its own).
    const doc = build(session.report()).toJSON();
    const fields = result?.fields ?? [];
    const warnings = fields
      .filter((f) => doc.entries[f]?.status === 'unsupported')
      .map((f) => `runtime update: ${f} has no lite mechanism (${doc.entries[f]?.reason?.detail ?? 'no-mechanism'})`);
    const record = runtimeUpdateRecord({
      seq: history.length + 1,
      at,
      ...r,
      patch,
      entries: fields,
      mechanisms: result?.mechanisms ?? [],
      targets: result?.windows ?? 0,
      warnings,
    });
    history.push(record);
    return structuredClone(record);
  });

  return {
    id: session.id,
    engine: 'lite',
    dryRun: false,
    get profile() {
      return profile;
    },
    update,
    plan: session.platform,
    config,
    session,
    clock: session.clock,
    newPage,
    report: () => build(session.report()),
    close,
    [Symbol.asyncDispose]: async () => {
      await close();
    },
  };
}
