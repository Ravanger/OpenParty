/** Sustained refill (tokens per second) and burst capacity of one bucket. */
export interface TokenBucket {
  /** Tokens added per second while the bucket is below capacity. */
  rate: number;
  /** Maximum tokens held at once; a fresh key starts full. */
  burst: number;
}

/** Per-purpose limits for `GameServerOptions.rateLimits`. */
export interface RateLimits {
  /** Actions per player. Default 10/s, burst 20. */
  action?: TokenBucket;
  /** SET_NAME per player. Default 2/s, burst 2. */
  setName?: TokenBucket;
  /** `/api/resolve-code` per remote address. Default 1/s, burst 10. */
  resolveCode?: TokenBucket;
  /** EXPORT_REPLAY per host seat (the only caller that builds a bundle). Default one per 5 s, burst 1. */
  exportReplay?: TokenBucket;
  /** WebSocket connections per remote address. Default 2/s, burst 30. */
  join?: TokenBucket;
  /** "enforce" refuses over-limit traffic; "observe" only reports it. Default "enforce". */
  mode?: "observe" | "enforce";
}

/** {@link RateLimits} with every field resolved to a concrete value. */
export interface ResolvedRateLimits {
  action: TokenBucket;
  setName: TokenBucket;
  resolveCode: TokenBucket;
  exportReplay: TokenBucket;
  join: TokenBucket;
  mode: "observe" | "enforce";
}

/** Default action limit per player: 10/s, burst 20. */
export const DEFAULT_ACTION_BUCKET: TokenBucket = { rate: 10, burst: 20 };
/** Default SET_NAME limit per player: 2/s, burst 2. */
export const DEFAULT_SET_NAME_BUCKET: TokenBucket = { rate: 2, burst: 2 };
/** Default `/api/resolve-code` limit per remote address: 1/s, burst 10. */
export const DEFAULT_RESOLVE_CODE_BUCKET: TokenBucket = { rate: 1, burst: 10 };
/** Default EXPORT_REPLAY limit per host seat: one per 5 s, burst 1. */
export const DEFAULT_EXPORT_REPLAY_BUCKET: TokenBucket = { rate: 0.2, burst: 1 };
/** Default WebSocket-connection limit per remote address: 2/s, burst 30 — a shared router NAT of ~12 phones is unaffected. */
export const DEFAULT_JOIN_BUCKET: TokenBucket = { rate: 2, burst: 30 };

/** Resolve `rateLimits` against the defaults, which leave a normal party unaffected. */
export function resolveRateLimits(options?: RateLimits): ResolvedRateLimits {
  return {
    action: options?.action ?? DEFAULT_ACTION_BUCKET,
    setName: options?.setName ?? DEFAULT_SET_NAME_BUCKET,
    resolveCode: options?.resolveCode ?? DEFAULT_RESOLVE_CODE_BUCKET,
    exportReplay: options?.exportReplay ?? DEFAULT_EXPORT_REPLAY_BUCKET,
    join: options?.join ?? DEFAULT_JOIN_BUCKET,
    mode: options?.mode ?? "enforce",
  };
}

interface BucketState {
  tokens: number;
  lastSeen: number;
  /** The bucket's rate and burst at creation: a refilled-to-burst bucket is indistinguishable from a never-seen one. */
  rate: number;
  burst: number;
}

/** Map size past which {@link RateLimiter.take} sweeps refilled buckets. */
const DEFAULT_SWEEP_AT = 1024;

/**
 * Token-bucket rate limiter with an injectable clock (milliseconds, monotonic). Keys are opaque —
 * the room passes `(roomId, playerId, messageType)` so a reconnect cannot reset a bucket. In
 * observe mode an exhausted take is reported through `onObserve` and still allowed; enforce mode
 * refuses it.
 *
 * Memory stays bounded: once the map grows past `sweepAt`, a take sweeps every bucket that has
 * refilled to its burst — such a bucket answers exactly like a never-seen key, so eviction never
 * changes an allow/deny result.
 */
export class RateLimiter {
  private readonly clock: () => number;
  private readonly mode: "observe" | "enforce";
  private readonly onObserve: (key: string) => void;
  private readonly sweepAt: number;
  private readonly buckets = new Map<string, BucketState>();

  constructor(
    options: {
      clock?: () => number;
      mode?: "observe" | "enforce";
      onObserve?: (key: string) => void;
      /** Map size past which refilled buckets are swept on a take. Default {@link DEFAULT_SWEEP_AT}. */
      sweepAt?: number;
    } = {},
  ) {
    this.clock = options.clock ?? Date.now;
    this.mode = options.mode ?? "enforce";
    this.onObserve = options.onObserve ?? (() => {});
    this.sweepAt = options.sweepAt ?? DEFAULT_SWEEP_AT;
  }

  /** Number of keys currently tracked (for metrics and tests). */
  get size(): number {
    return this.buckets.size;
  }

  /** Take one token for `key` under `bucket`; false only when exhausted in enforce mode. */
  take(key: string, bucket: TokenBucket): boolean {
    const now = this.clock();
    let state = this.buckets.get(key);
    if (state === undefined) {
      state = { tokens: bucket.burst, lastSeen: now, rate: bucket.rate, burst: bucket.burst };
      this.buckets.set(key, state);
    } else {
      state.tokens = Math.min(
        bucket.burst,
        state.tokens + ((now - state.lastSeen) * bucket.rate) / 1000,
      );
      state.lastSeen = now;
    }
    let allowed: boolean;
    if (state.tokens >= 1) {
      state.tokens -= 1;
      allowed = true;
    } else if (this.mode === "observe") {
      this.onObserve(key);
      allowed = true;
    } else {
      allowed = false;
    }
    if (this.buckets.size > this.sweepAt) this.sweep(now);
    return allowed;
  }

  /** Forget every bucket that has refilled to its burst by `now`: it now answers like a never-seen key. */
  private sweep(now: number): void {
    for (const [key, state] of this.buckets) {
      const refilled = Math.min(
        state.burst,
        state.tokens + ((now - state.lastSeen) * state.rate) / 1000,
      );
      if (refilled >= state.burst) this.buckets.delete(key);
    }
  }

  /**
   * Milliseconds until `key` holds at least one token under `bucket`, counting the refill that has
   * already happened: 0 when it already does or has never been seen, Infinity for an exhausted
   * rate-0 bucket. Does not consume a token.
   */
  waitMs(key: string, bucket: TokenBucket): number {
    const state = this.buckets.get(key);
    if (state === undefined) return 0;
    const now = this.clock();
    const tokens = Math.min(
      bucket.burst,
      state.tokens + ((now - state.lastSeen) * bucket.rate) / 1000,
    );
    if (tokens >= 1) return 0;
    if (bucket.rate <= 0) return Number.POSITIVE_INFINITY;
    return Math.ceil(((1 - tokens) * 1000) / bucket.rate);
  }

  /** Forget every key starting with `prefix` (e.g. all of a room's keys when it is disposed). */
  drop(prefix: string): void {
    for (const key of this.buckets.keys()) {
      if (key.startsWith(prefix)) this.buckets.delete(key);
    }
  }
}
