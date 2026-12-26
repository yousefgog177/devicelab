import type { CdpConnection, CdpSession } from './cdp.js';
import type { CdpEvents, TargetFilter } from './cdp-types.js';
import { Emitter } from './emitter.js';
import type { TargetEvents, TargetTracker, TrackedTarget } from './targets.js';

/** Everything except the browser and tab wrappers: pages, OOPIFs and all worker kinds. */
export const DEFAULT_TARGET_FILTER: TargetFilter = [
  { type: 'browser', exclude: true },
  { type: 'tab', exclude: true },
  {},
];

export interface ApplyContext {
  target: TrackedTarget;
  /** The target's own session: send `Emulation.*`, `Page.addScriptToEvaluateOnNewDocument`, `Runtime.evaluate`. */
  session: CdpSession;
}

export interface CdpTargetManagerOptions {
  /**
   * Runs for every new target while it is paused (when the browser paused it), before
   * `Runtime.runIfWaitingForDebugger`. This is where profile emulation commands go.
   */
  apply?: (context: ApplyContext) => void | Promise<void>;
  filter?: TargetFilter;
  /** Pause new targets before their first script. Default true. */
  waitForDebuggerOnStart?: boolean;
}

/**
 * Auto-attach to every target, recursively, with pause-on-start (plans/13 sections 2.1 and 3.4): on each
 * `Target.attachedToTarget` it sets auto-attach on the child session, runs the apply hook, then resumes the target.
 */
export class CdpTargetManager extends Emitter<TargetEvents> implements TargetTracker {
  readonly #targets = new Map<string, TrackedTarget>();
  readonly #bySession = new Map<string, TrackedTarget>();
  readonly #wired = new WeakSet<CdpSession>();
  readonly #filter: TargetFilter;
  readonly #wait: boolean;

  constructor(
    readonly connection: CdpConnection,
    private readonly options: CdpTargetManagerOptions = {},
  ) {
    super();
    this.#filter = options.filter ?? DEFAULT_TARGET_FILTER;
    this.#wait = options.waitForDebuggerOnStart ?? true;
    connection.root.on('Target.targetCrashed', (event) => this.#onCrashed(event.targetId));
    connection.root.on('Target.targetInfoChanged', (event) => {
      const target = this.#targets.get(event.targetInfo.targetId);
      if (!target || target.url === event.targetInfo.url) return;
      target.url = event.targetInfo.url;
      this.emit('target-changed', target);
    });
    connection.lifecycle.on('disconnected', () => this.#closeAll());
    connection.lifecycle.on('closed', () => this.#closeAll());
    connection.lifecycle.on('reconnected', (event) => {
      void this.start().then(
        () => this.emit('reconnected', event),
        () => undefined,
      );
    });
  }

  targets(): TrackedTarget[] {
    return [...this.#targets.values()];
  }

  target(id: string): TrackedTarget | undefined {
    return this.#targets.get(id);
  }

  sessionFor(target: TrackedTarget): CdpSession | undefined {
    return target.sessionId ? this.connection.session(target.sessionId) : undefined;
  }

  /** Enables auto-attach on the browser session; existing targets attach too. */
  async start(): Promise<void> {
    this.#wire(this.connection.root);
    await this.#setAutoAttach(this.connection.root);
  }

  #setAutoAttach(session: CdpSession): Promise<unknown> {
    return session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: this.#wait,
      flatten: true,
      filter: this.#filter,
    });
  }

  #wire(session: CdpSession): void {
    if (this.#wired.has(session)) return;
    this.#wired.add(session);
    session.on('Target.attachedToTarget', (event) => void this.#onAttached(session, event));
    session.on('Target.detachedFromTarget', (event) => this.#onDetached(event.sessionId));
  }

  async #onAttached(parent: CdpSession, event: CdpEvents['Target.attachedToTarget']): Promise<void> {
    const session = this.connection.session(event.sessionId);
    if (!session) return;
    const parentTarget = parent.sessionId ? this.#bySession.get(parent.sessionId) : undefined;
    const info = event.targetInfo;
    const target: TrackedTarget = {
      id: info.targetId,
      type: info.type,
      url: info.url,
      parentId: parentTarget?.id ?? info.openerId,
      sessionId: event.sessionId,
      ...(info.browserContextId === undefined ? {} : { browserContextId: info.browserContextId }),
      state: event.waitingForDebugger ? 'paused' : 'initialising',
      pausedOnStart: event.waitingForDebugger,
    };
    this.#targets.set(target.id, target);
    this.#bySession.set(event.sessionId, target);
    this.#wire(session);
    session.on('Inspector.targetCrashed', () => this.#onCrashed(target.id));
    this.emit('target', target);

    target.state = 'initialising';
    try {
      // Recursive auto-attach first, so nested OOPIFs and workers are paused too.
      await this.#setAutoAttach(session).catch(() => undefined);
      await this.options.apply?.({ target, session });
    } catch (error) {
      this.emit('apply-error', { target, error });
    }
    if (session.detached) return;
    try {
      if (event.waitingForDebugger) await session.send('Runtime.runIfWaitingForDebugger');
    } catch {
      if (session.detached) return;
    }
    if (target.state === 'initialising') {
      target.state = 'running';
      this.emit('target-ready', target);
    }
  }

  #onDetached(sessionId: string): void {
    const target = this.#bySession.get(sessionId);
    if (!target) return;
    this.#bySession.delete(sessionId);
    this.#targets.delete(target.id);
    if (target.state !== 'crashed') target.state = 'closed';
    this.emit('target-closed', target);
  }

  #onCrashed(targetId: string): void {
    const target = this.#targets.get(targetId);
    if (!target || target.state === 'crashed') return;
    target.state = 'crashed';
    this.emit('crash', target);
  }

  #closeAll(): void {
    for (const target of this.#targets.values()) {
      if (target.state !== 'crashed') target.state = 'closed';
      this.emit('target-closed', target);
    }
    this.#targets.clear();
    this.#bySession.clear();
  }
}
