import type { BidiClient, BidiContextInfo } from './bidi.js';
import { Emitter } from './emitter.js';
import type { TargetEvents, TargetTracker, TrackedTarget } from './targets.js';

export interface BidiTargetManagerOptions {
  /**
   * Preload scripts registered before any context is tracked; BiDi runs them in every window realm before page
   * code, which is how values reach new contexts before their first script (BiDi has no pause-on-start).
   */
  preloadScripts?: Parameters<BidiClient['addPreloadScript']>[0][];
  /**
   * Runs for each new browsing context after creation (per-context commands such as `browsingContext.setViewport`),
   * and again for every already-tracked context still present after a reconnect. A throw is reported as
   * `apply-error` in both cases.
   */
  apply?: (context: { target: TrackedTarget; client: BidiClient }) => void | Promise<void>;
}

const EVENTS = [
  'browsingContext.contextCreated',
  'browsingContext.contextDestroyed',
  'browsingContext.navigationStarted',
  'script.realmCreated',
  'script.realmDestroyed',
];

/** Tracks browsing contexts and worker realms over BiDi behind the same interface as the CDP target manager. */
export class BidiTargetManager extends Emitter<TargetEvents> implements TargetTracker {
  readonly #targets = new Map<string, TrackedTarget>();
  #started = false;

  constructor(
    readonly client: BidiClient,
    private readonly options: BidiTargetManagerOptions = {},
  ) {
    super();
    client.on('browsingContext.contextCreated', (info) => void this.#onContext(info));
    client.on('browsingContext.contextDestroyed', (info) => this.#close(info.context));
    client.on('browsingContext.navigationStarted', (event) => {
      const target = this.#targets.get(event.context);
      if (!target || target.url === event.url) return;
      target.url = event.url;
      this.emit('target-changed', target);
    });
    client.on('script.realmCreated', (realm) => {
      if (realm.type === 'window') return;
      const target: TrackedTarget = {
        id: realm.realm,
        type: realm.type,
        url: realm.origin,
        parentId: realm.context,
        sessionId: undefined,
        state: 'running',
        pausedOnStart: false,
      };
      this.#targets.set(target.id, target);
      this.emit('target', target);
      this.emit('target-ready', target);
    });
    client.on('script.realmDestroyed', (event) => this.#close(event.realm));
    client.lifecycle.on('reconnected', (event) => {
      void this.#sync(true).then(
        () => this.emit('reconnected', event),
        () => undefined,
      );
    });
  }

  targets(): TrackedTarget[] {
    return [...this.#targets.values()];
  }

  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    for (const script of this.options.preloadScripts ?? []) await this.client.addPreloadScript(script);
    await this.client.subscribe(EVENTS);
    await this.#sync();
  }

  /**
   * Adds contexts that exist already (at start and after a reconnect). After a reconnect, contexts that were tracked
   * before the drop and are still in the tree get the apply hook again: per-context state set over the old session
   * may not have survived it (preload scripts are re-sent by the client itself).
   */
  async #sync(reapply = false): Promise<void> {
    const { contexts } = await this.client.send('browsingContext.getTree', {});
    const walk = async (list: BidiContextInfo[] | null | undefined): Promise<void> => {
      for (const info of list ?? []) {
        const tracked = this.#targets.get(info.context);
        if (!tracked) await this.#onContext(info);
        else if (reapply) await this.#reapply(tracked);
        await walk(info.children);
      }
    };
    await walk(contexts);
  }

  async #reapply(target: TrackedTarget): Promise<void> {
    // Skip contexts whose first apply is still running (created while reconnecting) and worker realms.
    if (target.state !== 'running' || (target.type !== 'page' && target.type !== 'iframe')) return;
    try {
      await this.options.apply?.({ target, client: this.client });
    } catch (error) {
      this.emit('apply-error', { target, error });
    }
  }

  async #onContext(info: BidiContextInfo): Promise<void> {
    if (this.#targets.has(info.context)) return;
    const target: TrackedTarget = {
      id: info.context,
      type: info.parent ? 'iframe' : 'page',
      url: info.url,
      parentId: info.parent ?? info.originalOpener ?? undefined,
      sessionId: undefined,
      state: 'initialising',
      pausedOnStart: false,
    };
    this.#targets.set(target.id, target);
    this.emit('target', target);
    try {
      await this.options.apply?.({ target, client: this.client });
    } catch (error) {
      this.emit('apply-error', { target, error });
    }
    if (target.state === 'initialising') {
      target.state = 'running';
      this.emit('target-ready', target);
    }
  }

  #close(id: string): void {
    const target = this.#targets.get(id);
    if (!target) return;
    this.#targets.delete(id);
    target.state = 'closed';
    this.emit('target-closed', target);
  }
}
