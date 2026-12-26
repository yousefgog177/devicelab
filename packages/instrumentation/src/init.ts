import type { CdpSession } from './cdp.js';
import { ConnectionClosedError, ProtocolError } from './errors.js';
import type { ApplyContext } from './target-manager.js';
import { missingCommands } from './version.js';

/**
 * Init planner (plans/13 section 3.4): takes the CDP commands of a launch plan and orders them per target type so the
 * device-profile emulation commands run in the target manager's apply hook, before `Runtime.runIfWaitingForDebugger`.
 * Every command sent (or not sent) gets a result entry for the session report.
 */

/** Structural subset of `@devicelab/full`'s `CdpCommandSpec` (this package does not depend on full). */
export interface PlannedCdpCommand {
  method: string;
  params: Record<string, unknown>;
  /** `browser`: once on the browser session; `page`: every auto-attached target the command applies to. */
  target: 'browser' | 'page';
  fields?: string[];
  /** Only `launch` commands are applied at attach time; `runtime` commands are issued by the test. */
  phase?: 'launch' | 'runtime';
  /**
   * The realm kinds a `page` command goes to, when narrower than `applies` (for example a script evaluated only in
   * workers, whose documents-only counterpart is `Page.addScriptToEvaluateOnNewDocument`).
   */
  realms?: readonly RealmKind[];
}

/** How devicelab groups CDP target types for init. */
export type RealmKind = 'page' | 'iframe' | 'worker' | 'other';

export type InitStatus = 'ok' | 'unsupported' | 'error' | 'not-applicable';

export interface InitCommandResult {
  /** CDP targetId, or `browser` for browser-target commands. */
  targetId: string;
  targetType: string;
  method: string;
  fields: string[];
  status: InitStatus;
  /** Error text for `error`, the reason for `unsupported` and `not-applicable`. */
  detail?: string;
}

export interface InitPlanOptions {
  /**
   * The command set of the negotiated browser version. Commands outside it are recorded `unsupported` (via
   * `missingCommands()`) and not sent.
   */
  available?: ReadonlySet<string>;
  /** Which planned commands a realm kind takes. Default: `defaultApplies`. */
  applies?: (method: string, kind: RealmKind) => boolean;
}

const WORKER_TYPES = new Set(['worker', 'shared_worker', 'service_worker']);
const PAGE_ONLY_DOMAINS = new Set(['Page', 'DOM', 'CSS', 'Overlay', 'Input', 'Accessibility', 'Animation']);

export function realmKind(targetType: string): RealmKind {
  if (targetType === 'page' || targetType === 'tab' || targetType === 'webview') return 'page';
  if (targetType === 'iframe') return 'iframe';
  if (WORKER_TYPES.has(targetType)) return 'worker';
  return 'other';
}

/**
 * Default applicability: pages and out-of-process iframes take every `page` command; workers take everything but the
 * document-only domains (a worker that lacks a command answers with an error, recorded `unsupported`); other targets
 * (worklets, auction worklets) get their values from launch-time switches, so nothing is sent to them.
 */
export function defaultApplies(method: string, kind: RealmKind): boolean {
  if (kind === 'page' || kind === 'iframe') return true;
  if (kind === 'worker') return !PAGE_ONLY_DOMAINS.has(method.slice(0, method.indexOf('.')));
  return false;
}

/**
 * Order within one target: overrides first (`Emulation.*`, `Network.*`, `Security.*`, everything not listed below),
 * then init scripts (`Page.addScriptToEvaluateOnNewDocument`), then evaluations (`Runtime.evaluate`), so scripts
 * already see the emulated values. The plan's order is kept within each rank.
 */
function rank(method: string): number {
  if (method === 'Page.addScriptToEvaluateOnNewDocument') return 1;
  if (method === 'Runtime.evaluate' || method === 'Runtime.callFunctionOn') return 2;
  return 0;
}

export interface InitPlan {
  /** Browser-target commands, plan order. */
  browser: PlannedCdpCommand[];
  /** Ordered per-target commands for a target type, and the ones the type does not take. */
  forTarget(targetType: string): { send: PlannedCdpCommand[]; skipped: PlannedCdpCommand[] };
  /** Planned methods the negotiated version does not have. */
  unsupported: string[];
}

export function planInit(commands: readonly PlannedCdpCommand[], options: InitPlanOptions = {}): InitPlan {
  const launch = commands.filter((command) => (command.phase ?? 'launch') === 'launch');
  const browser = launch.filter((command) => command.target === 'browser');
  const perTarget = launch
    .filter((command) => command.target === 'page')
    .map((command, index) => ({ command, index }))
    .sort((a, b) => rank(a.command.method) - rank(b.command.method) || a.index - b.index)
    .map(({ command }) => command);
  const applies = options.applies ?? defaultApplies;
  const unsupported = options.available
    ? missingCommands(
        launch.map((command) => command.method),
        options.available,
      )
    : [];
  return {
    browser,
    unsupported,
    forTarget(targetType) {
      const kind = realmKind(targetType);
      const send: PlannedCdpCommand[] = [];
      const skipped: PlannedCdpCommand[] = [];
      for (const command of perTarget) {
        const ok = applies(command.method, kind) && (!command.realms || command.realms.includes(kind));
        (ok ? send : skipped).push(command);
      }
      return { send, skipped };
    },
  };
}

/** True when the browser said it does not know the method (CDP -32601 "'X' wasn't found"). */
export function isUnsupportedError(error: unknown): boolean {
  if (!(error instanceof ProtocolError)) return false;
  return error.code === -32601 || /wasn't found|method not found|unknown command/i.test(error.message);
}

/**
 * Applies an init plan. Use `apply` as `CdpTargetManagerOptions.apply` and call `applyBrowser` once on the browser
 * session before navigating. Failures are recorded, never thrown, so the target is always resumed.
 */
export class InitApplier {
  readonly results: InitCommandResult[] = [];
  readonly #unsupported: Set<string>;

  constructor(readonly plan: InitPlan) {
    this.#unsupported = new Set(plan.unsupported);
  }

  async applyBrowser(session: CdpSession): Promise<InitCommandResult[]> {
    const out: InitCommandResult[] = [];
    for (const command of this.plan.browser) out.push(await this.#send(session, command, 'browser', 'browser'));
    return out;
  }

  /** The apply hook: sends the target type's commands, in order, while the target is paused. */
  apply = async ({ target, session }: ApplyContext): Promise<void> => {
    const { send, skipped } = this.plan.forTarget(target.type);
    for (const command of skipped) {
      this.#record(target.id, target.type, command, 'not-applicable', `not sent to ${target.type} targets`);
    }
    for (const command of send) {
      if (session.detached) return;
      await this.#send(session, command, target.id, target.type);
    }
  };

  /** Results for one target. */
  forTarget(targetId: string): InitCommandResult[] {
    return this.results.filter((result) => result.targetId === targetId);
  }

  async #send(
    session: CdpSession,
    command: PlannedCdpCommand,
    targetId: string,
    targetType: string,
  ): Promise<InitCommandResult> {
    if (this.#unsupported.has(command.method)) {
      return this.#record(targetId, targetType, command, 'unsupported', 'not in the negotiated version');
    }
    try {
      await session.send(command.method, command.params);
      return this.#record(targetId, targetType, command, 'ok');
    } catch (error) {
      if (isUnsupportedError(error)) {
        return this.#record(targetId, targetType, command, 'unsupported', (error as Error).message);
      }
      const detail = error instanceof ConnectionClosedError ? `target closed: ${error.reason}` : String(error);
      return this.#record(targetId, targetType, command, 'error', detail);
    }
  }

  #record(
    targetId: string,
    targetType: string,
    command: PlannedCdpCommand,
    status: InitStatus,
    detail?: string,
  ): InitCommandResult {
    const result: InitCommandResult = {
      targetId,
      targetType,
      method: command.method,
      fields: command.fields ?? [],
      status,
      ...(detail === undefined ? {} : { detail }),
    };
    this.results.push(result);
    return result;
  }
}
