/** Target registry types shared by the CDP and BiDi target managers (plans/13 section 3.1). */
export type TargetState = 'paused' | 'initialising' | 'running' | 'crashed' | 'closed';

export interface TrackedTarget {
  /** CDP targetId or BiDi browsing-context / realm id. */
  id: string;
  /** CDP target type, or `page` / `iframe` for BiDi contexts and the BiDi realm type for realms. */
  type: string;
  url: string;
  parentId: string | undefined;
  /** CDP session id; undefined for BiDi. */
  sessionId: string | undefined;
  /**
   * CDP browser context the target belongs to (`targetInfo.browserContextId`: the default context's id, or one made
   * with `Target.createBrowserContext`). Undefined for BiDi targets and when the browser did not name one.
   */
  browserContextId?: string;
  state: TargetState;
  /** True when the target was paused before its first script and resumed by devicelab after the apply hook. */
  pausedOnStart: boolean;
}

export interface TargetEvents {
  /** A target appeared (still paused if it was waiting for the debugger). */
  target: TrackedTarget;
  /** The apply hook finished and the target was resumed. */
  'target-ready': TrackedTarget;
  'target-closed': TrackedTarget;
  'target-changed': TrackedTarget;
  crash: TrackedTarget;
  /** The apply hook threw; the target is still resumed so the page does not hang. */
  'apply-error': { target: TrackedTarget; error: unknown };
  reconnected: { gapMs: number; attempts: number };
}

/** The interface both managers implement. */
export interface TargetTracker {
  start(): Promise<void>;
  targets(): TrackedTarget[];
  on<K extends keyof TargetEvents>(event: K, listener: (payload: TargetEvents[K]) => void): () => void;
}
