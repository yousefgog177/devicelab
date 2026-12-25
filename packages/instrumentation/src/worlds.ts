import type { BidiClient } from './bidi.js';
import type { CdpSession } from './cdp.js';
import { ProtocolError } from './errors.js';

/**
 * Worlds for devicelab's own read-back probes (plans/13 section 3.3). Probes run in an isolated world (CDP) or a
 * sandbox (BiDi) named `__devicelab`, so they read what the page would see without adding globals to the page's
 * main world. They read values only; they change nothing in the page.
 */
export const DEVICELAB_WORLD = '__devicelab';

export type ProbeResult = { ok: true; value: unknown } | { ok: false; error: string };

/** Sessions that already got `Runtime.enable` (or a pending one), shared by every probe world on the session. */
const runtimeEnabled = new WeakMap<CdpSession, Promise<void>>();

/** True for the CDP error a stale execution context id produces (its document navigated away). */
function isStaleContextError(error: unknown): boolean {
  return error instanceof ProtocolError && /cannot find context with specified id/i.test(error.message);
}

/**
 * CDP: one isolated world per frame, created with `Page.createIsolatedWorld`, re-created after navigation.
 * `Runtime.enable` is sent once per session before the first world is created, because the
 * `Runtime.executionContextsCleared` / `Runtime.executionContextDestroyed` events that drop the cached context id
 * only arrive on sessions with the Runtime domain enabled. If a probe still hits a stale context id ("Cannot find
 * context with specified id"), the world is re-created once and the probe retried.
 */
export class CdpProbeWorld {
  readonly #contexts = new Map<string, number>();

  constructor(
    readonly session: CdpSession,
    readonly worldName = DEVICELAB_WORLD,
  ) {
    // Contexts die with their document; drop the cache so the next probe creates a fresh world.
    session.on('Runtime.executionContextsCleared', () => this.#contexts.clear());
    session.on('Runtime.executionContextDestroyed', (event) => {
      const id = (event as { executionContextId?: number }).executionContextId;
      for (const [frameId, contextId] of this.#contexts) if (contextId === id) this.#contexts.delete(frameId);
    });
  }

  /**
   * Sends `Runtime.enable` on the session once (shared across worlds on the same session). A failure is not
   * fatal: the stale-context retry in `evaluate` still covers missed navigations.
   */
  #enableRuntime(): Promise<void> {
    let pending = runtimeEnabled.get(this.session);
    if (!pending) {
      pending = this.session.send('Runtime.enable').then(
        () => undefined,
        () => undefined,
      );
      runtimeEnabled.set(this.session, pending);
    }
    return pending;
  }

  /** The isolated world's execution context id for a frame (a page target's main frame id equals its target id). */
  async contextId(frameId: string): Promise<number> {
    await this.#enableRuntime();
    const cached = this.#contexts.get(frameId);
    if (cached !== undefined) return cached;
    const { executionContextId } = await this.session.send('Page.createIsolatedWorld', {
      frameId,
      worldName: this.worldName,
      grantUniveralAccess: false,
    });
    this.#contexts.set(frameId, executionContextId);
    return executionContextId;
  }

  /** Evaluates a probe expression in the frame's isolated world and returns its value. */
  async evaluate(frameId: string, expression: string): Promise<ProbeResult> {
    try {
      return await this.#evaluateOnce(frameId, expression);
    } catch (error) {
      if (!isStaleContextError(error)) throw error;
      // The cached context belonged to a document that is gone; re-create the world once and retry.
      this.#contexts.delete(frameId);
      return this.#evaluateOnce(frameId, expression);
    }
  }

  async #evaluateOnce(frameId: string, expression: string): Promise<ProbeResult> {
    const contextId = await this.contextId(frameId);
    const response = await this.session.send('Runtime.evaluate', {
      expression,
      contextId,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) return { ok: false, error: response.exceptionDetails.text };
    return { ok: true, value: response.result.value };
  }
}

interface RemoteValue {
  type: string;
  value?: unknown;
}

/** Converts a BiDi `script.RemoteValue` (serialized with `resultOwnership: none`) to a plain value. */
export function fromRemoteValue(remote: RemoteValue): unknown {
  switch (remote.type) {
    case 'undefined':
      return undefined;
    case 'null':
      return null;
    case 'string':
    case 'boolean':
      return remote.value;
    case 'number':
      if (remote.value === 'NaN') return Number.NaN;
      if (remote.value === '-0') return -0;
      if (remote.value === 'Infinity') return Number.POSITIVE_INFINITY;
      if (remote.value === '-Infinity') return Number.NEGATIVE_INFINITY;
      return remote.value;
    case 'bigint':
      return BigInt(remote.value as string);
    case 'array':
      return ((remote.value as RemoteValue[] | undefined) ?? []).map(fromRemoteValue);
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [key, value] of (remote.value as [string | RemoteValue, RemoteValue][] | undefined) ?? []) {
        if (typeof key === 'string') out[key] = fromRemoteValue(value);
      }
      return out;
    }
    default:
      return { type: remote.type };
  }
}

/** BiDi: probes run with `script.callFunction` in the `__devicelab` sandbox of a browsing context. */
export class BidiProbeSandbox {
  constructor(
    readonly client: BidiClient,
    readonly sandbox = DEVICELAB_WORLD,
  ) {}

  async evaluate(context: string, functionDeclaration: string, args: unknown[] = []): Promise<ProbeResult> {
    const response = (await this.client.send('script.callFunction', {
      functionDeclaration,
      awaitPromise: true,
      target: { context, sandbox: this.sandbox },
      arguments: args.map(toLocalValue),
      resultOwnership: 'none',
    })) as { type: 'success'; result: RemoteValue } | { type: 'exception'; exceptionDetails: { text: string } };
    if (response.type === 'exception') return { ok: false, error: response.exceptionDetails.text };
    return { ok: true, value: fromRemoteValue(response.result) };
  }
}

function toLocalValue(value: unknown): unknown {
  if (value === undefined) return { type: 'undefined' };
  if (value === null) return { type: 'null' };
  if (typeof value === 'string') return { type: 'string', value };
  if (typeof value === 'boolean') return { type: 'boolean', value };
  if (typeof value === 'number') return { type: 'number', value: Number.isNaN(value) ? 'NaN' : value };
  if (Array.isArray(value)) return { type: 'array', value: value.map(toLocalValue) };
  if (typeof value === 'object') {
    return { type: 'object', value: Object.entries(value).map(([key, item]) => [key, toLocalValue(item)]) };
  }
  return { type: 'string', value: String(value) };
}
