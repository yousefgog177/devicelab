/**
 * `session.clock`: a virtual clock with event-loop control for every page of a session. Real time by default; once
 * installed, time moves only when the test advances it, so timers, `Date.now()` / `new Date()`,
 * `performance.now()` and `requestAnimationFrame` are deterministic.
 *
 * ```ts
 * session.clock.install({ now: new Date('2026-03-08T06:59:00Z') });
 * await page.goto('<script>setTimeout(() => (document.title = Date.now()), 1000)</script>');
 * await session.clock.advance(1000);   // fires the timer; flushes promise jobs after each callback
 * await session.clock.runAll();        // runs every pending timer and frame, in order
 * ```
 *
 * Timers follow the HTML timer model: ordered by due time then by scheduling order, nested timers (level > 5) are
 * clamped to 4 ms, and intervals re-arm after their callback. Animation frames run at 60 Hz on frame boundaries of
 * each window's time origin, all callbacks of a frame with the same timestamp. Promise jobs (microtasks) run after
 * each callback. Timers scheduled before `install()` stay on real time; pending virtual timers are dropped by
 * `uninstall()`. `Intl.DateTimeFormat.prototype.format()` without a date reads V8's own clock, not the virtual one.
 */

type Win = Window & typeof globalThis;
type Callback = (...args: unknown[]) => unknown;

export interface ClockInstallOptions {
  /** Start time (ms since the epoch or a Date; default: the real time at install). */
  now?: number | Date;
}

export interface LiteClock {
  /** True while the virtual clock is installed. */
  readonly installed: boolean;
  install(options?: ClockInstallOptions): void;
  uninstall(): void;
  /** Current time in ms since the epoch (virtual when installed, else real). */
  now(): number;
  /** Moves time forward by `ms`, running the timers and frames due on the way. Resolves with how many ran. */
  advance(ms: number): Promise<number>;
  /** Runs pending timers and frames until none is left (up to `limit`, default 10,000). */
  runAll(limit?: number): Promise<number>;
  /** Number of pending virtual timers and frames. */
  pending(): number;
}

interface Timer {
  id: number;
  win: WindowState;
  due: number;
  seq: number;
  interval?: number;
  nesting: number;
  run: () => void;
}

interface WindowState {
  win: Win;
  /** Virtual time (epoch ms) at which this window's performance.now() is 0. */
  origin: number;
  frames: Map<number, Callback>;
  frameTimer?: number;
  nesting: number;
}

const FRAME_MS = 1000 / 60;
const VIRTUAL_ID_BASE = 1 << 30;

export class VirtualClock implements LiteClock {
  #installed = false;
  #now = 0;
  #seq = 0;
  #nextId = VIRTUAL_ID_BASE;
  #timers = new Map<number, Timer>();
  #windows = new Set<WindowState>();

  get installed(): boolean {
    return this.#installed;
  }

  now(): number {
    return this.#installed ? this.#now : Date.now();
  }

  install(options: ClockInstallOptions = {}): void {
    if (this.#installed) throw new Error('the clock is already installed');
    const start = options.now === undefined ? Date.now() : Number(options.now);
    if (!Number.isFinite(start)) throw new TypeError('clock.install: `now` must be a finite time');
    // Keep each open window's performance.now() continuous.
    for (const w of this.#windows) w.origin = start - w.win.performance.now();
    this.#now = start;
    this.#installed = true;
  }

  uninstall(): void {
    this.#installed = false;
    this.#timers.clear();
    for (const w of this.#windows) {
      w.frames.clear();
      delete w.frameTimer;
    }
  }

  pending(): number {
    return this.#timers.size;
  }

  #assertInstalled(what: string): void {
    if (!this.#installed) throw new Error(`clock.${what}: the clock is not installed (call clock.install() first)`);
  }

  #nextDue(limit: number): Timer | undefined {
    let best: Timer | undefined;
    for (const t of this.#timers.values()) {
      if (t.due > limit) continue;
      if (!best || t.due < best.due || (t.due === best.due && t.seq < best.seq)) best = t;
    }
    return best;
  }

  async #fire(t: Timer): Promise<void> {
    this.#now = Math.max(this.#now, t.due);
    if (t.interval === undefined) this.#timers.delete(t.id);
    else {
      t.due = this.#now + t.interval;
      t.seq = this.#seq++;
    }
    const prev = t.win.nesting;
    t.win.nesting = t.nesting;
    try {
      t.run();
    } catch (e) {
      reportError(t.win.win, e);
    } finally {
      t.win.nesting = prev;
    }
    await new Promise<void>((r) => setImmediate(r));
  }

  async advance(ms: number): Promise<number> {
    this.#assertInstalled('advance');
    const n = Number(ms);
    if (!(n >= 0)) throw new RangeError('clock.advance: ms must be a non-negative number');
    const target = this.#now + n;
    let ran = 0;
    for (let t = this.#nextDue(target); t; t = this.#nextDue(target)) {
      await this.#fire(t);
      ran++;
    }
    this.#now = target;
    return ran;
  }

  async runAll(limit = 10_000): Promise<number> {
    this.#assertInstalled('runAll');
    let ran = 0;
    for (let t = this.#nextDue(Number.POSITIVE_INFINITY); t; t = this.#nextDue(Number.POSITIVE_INFINITY)) {
      if (ran >= limit) throw new Error(`clock.runAll: more than ${limit} timers ran (an interval or a timer loop?)`);
      await this.#fire(t);
      ran++;
    }
    return ran;
  }

  #schedule(w: WindowState, delay: number, run: () => void, repeat: boolean): number {
    let d = Number(delay);
    if (!(d > 0)) d = 0;
    const nesting = w.nesting + 1;
    if (nesting > 5 && d < 4) d = 4;
    const id = this.#nextId++;
    this.#timers.set(id, {
      id,
      win: w,
      due: this.#now + d,
      seq: this.#seq++,
      nesting,
      run,
      ...(repeat ? { interval: d } : {}),
    });
    return id;
  }

  /**
   * Prepares a window: its timer functions, `performance.now()` and `requestAnimationFrame` follow the virtual clock
   * while it is installed and the window's own implementations otherwise. Returns the detach function.
   */
  attach(win: Win): () => void {
    const w: WindowState = {
      win,
      origin: this.#installed ? this.#now : Date.now() - win.performance.now(),
      frames: new Map(),
      nesting: 0,
    };
    this.#windows.add(w);
    const g = win as unknown as Record<string, Callback>;
    const orig = {
      setTimeout: g.setTimeout as Callback,
      setInterval: g.setInterval as Callback,
      clearTimeout: g.clearTimeout as Callback,
      clearInterval: g.clearInterval as Callback,
      requestAnimationFrame: g.requestAnimationFrame as Callback | undefined,
      cancelAnimationFrame: g.cancelAnimationFrame as Callback | undefined,
    };
    const toRun = (handler: unknown, args: unknown[]) => () => {
      if (typeof handler === 'function') (handler as Callback).apply(win, args);
      else (win as unknown as { eval(s: string): unknown }).eval(String(handler));
    };
    const define = (name: string, length: number, fn: Callback) => {
      Object.defineProperty(fn, 'name', { value: name });
      Object.defineProperty(fn, 'length', { value: length });
      Object.defineProperty(win, name, { value: fn, writable: true, enumerable: true, configurable: true });
    };
    const clock = this;
    define('setTimeout', 1, function setTimeout(handler: unknown, delay?: unknown, ...args: unknown[]) {
      if (!clock.#installed) return orig.setTimeout.call(win, handler, delay, ...args);
      return clock.#schedule(w, Number(delay), toRun(handler, args), false);
    });
    define('setInterval', 1, function setInterval(handler: unknown, delay?: unknown, ...args: unknown[]) {
      if (!clock.#installed) return orig.setInterval.call(win, handler, delay, ...args);
      return clock.#schedule(w, Number(delay), toRun(handler, args), true);
    });
    const clear = (kind: 'clearTimeout' | 'clearInterval') => (id?: unknown) => {
      const n = Number(id);
      if (n >= VIRTUAL_ID_BASE) {
        const t = clock.#timers.get(n);
        if (t?.win === w) clock.#timers.delete(n);
        return;
      }
      orig[kind].call(win, id);
    };
    define('clearTimeout', 0, clear('clearTimeout'));
    define('clearInterval', 0, clear('clearInterval'));

    const perf = win.performance as Performance & Record<string, unknown>;
    const realNow = perf.now.bind(perf);
    Object.defineProperty(perf, 'now', {
      value: function now() {
        return clock.#installed ? clock.#now - w.origin : realNow();
      },
      writable: true,
      enumerable: true,
      configurable: true,
    });

    if (orig.requestAnimationFrame) {
      let nextFrameId = VIRTUAL_ID_BASE;
      const runFrame = () => {
        delete w.frameTimer;
        const callbacks = [...w.frames.values()];
        w.frames.clear();
        const stamp = clock.#now - w.origin;
        for (const cb of callbacks) {
          try {
            cb.call(win, stamp);
          } catch (e) {
            reportError(win, e);
          }
        }
      };
      define('requestAnimationFrame', 1, function requestAnimationFrame(cb: unknown) {
        if (!clock.#installed) return orig.requestAnimationFrame?.call(win, cb);
        if (typeof cb !== 'function') {
          throw new win.TypeError(
            "Failed to execute 'requestAnimationFrame' on 'Window': The callback provided as parameter 1 is not a function.",
          );
        }
        const id = nextFrameId++;
        w.frames.set(id, cb as Callback);
        if (w.frameTimer === undefined) {
          const elapsed = clock.#now - w.origin;
          const next = (Math.floor(elapsed / FRAME_MS) + 1) * FRAME_MS;
          const fid = clock.#nextId++;
          clock.#timers.set(fid, {
            id: fid,
            win: w,
            due: w.origin + next,
            seq: clock.#seq++,
            nesting: 0,
            run: runFrame,
          });
          w.frameTimer = fid;
        }
        return id;
      });
      define('cancelAnimationFrame', 1, function cancelAnimationFrame(id: unknown) {
        const n = Number(id);
        if (n >= VIRTUAL_ID_BASE) {
          w.frames.delete(n);
          if (w.frames.size === 0 && w.frameTimer !== undefined) {
            clock.#timers.delete(w.frameTimer);
            delete w.frameTimer;
          }
          return;
        }
        orig.cancelAnimationFrame?.call(win, id);
      });
    }

    return () => {
      this.#windows.delete(w);
      for (const [id, t] of this.#timers) if (t.win === w) this.#timers.delete(id);
    };
  }
}

function reportError(win: Win, e: unknown): void {
  const report = (win as unknown as { reportError?: (e: unknown) => void }).reportError;
  if (typeof report === 'function') report.call(win, e);
}
