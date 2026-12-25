/**
 * Per-process token buckets keyed by nothing personal: one global bucket for every upload, plus one bucket per
 * pseudonymous contributor key when an upload carries a verified key. No IP address or other network identity is
 * used. A key that empties its bucket is marked as bursting for `burstMarkMs`; its accepted uploads in that window
 * carry the `burst-key` flag, and consensus does not count them (phase0-plan.md section 5.4 item 3: "none from a
 * rate-limited source").
 */
export interface BucketOptions {
  capacity: number;
  refillPerSecond: number;
}

export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    readonly opts: BucketOptions,
    now: number,
  ) {
    this.tokens = opts.capacity;
    this.last = now;
  }

  take(now: number, n = 1): boolean {
    const elapsed = Math.max(0, now - this.last) / 1000;
    this.tokens = Math.min(this.opts.capacity, this.tokens + elapsed * this.opts.refillPerSecond);
    this.last = now;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

export interface RateLimitOptions {
  global: BucketOptions;
  perKey: BucketOptions;
  /** How long a key stays marked after it hit its limit (ms). */
  burstMarkMs: number;
  /** Most keys tracked at once; the oldest are forgotten first. */
  maxKeys: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitOptions = {
  global: { capacity: 60, refillPerSecond: 1 },
  perKey: { capacity: 5, refillPerSecond: 5 / 3600 },
  burstMarkMs: 24 * 3600 * 1000,
  maxKeys: 10_000,
};

export class RateLimiter {
  private readonly global: TokenBucket;
  private readonly keys = new Map<string, TokenBucket>();
  private readonly burst = new Map<string, number>();

  constructor(
    readonly opts: RateLimitOptions = DEFAULT_RATE_LIMITS,
    private readonly nowMs: () => number = Date.now,
  ) {
    this.global = new TokenBucket(opts.global, nowMs());
  }

  takeGlobal(): boolean {
    return this.global.take(this.nowMs());
  }

  takeKey(key: string): boolean {
    const now = this.nowMs();
    let b = this.keys.get(key);
    if (b) this.keys.delete(key);
    else b = new TokenBucket(this.opts.perKey, now);
    this.keys.set(key, b); // most recent last
    while (this.keys.size > this.opts.maxKeys) {
      const oldest = this.keys.keys().next().value as string;
      this.keys.delete(oldest);
    }
    const ok = b.take(now);
    if (!ok) this.burst.set(key, now + this.opts.burstMarkMs);
    return ok;
  }

  isBursting(key: string): boolean {
    const until = this.burst.get(key);
    if (until === undefined) return false;
    if (until <= this.nowMs()) {
      this.burst.delete(key);
      return false;
    }
    return true;
  }
}
