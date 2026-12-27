export interface RateLimitStatus {
  allowed: boolean;
  retryAfterSec: number;
}

export interface RateLimiter {
  check(key: string): RateLimitStatus;
  recordFailure(key: string): void;
  reset(key: string): void;
}

export function createRateLimiter(opts: {
  maxAttempts: number;
  windowMs: number;
  now?: () => number;
}): RateLimiter {
  const now = opts.now ?? (() => Date.now());
  const buckets = new Map<string, number[]>();

  function prune(key: string, current: number): number[] {
    const cutoff = current - opts.windowMs;
    const list = (buckets.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length === 0) buckets.delete(key);
    else buckets.set(key, list);
    return list;
  }

  return {
    check(key: string): RateLimitStatus {
      const current = now();
      const list = prune(key, current);
      if (list.length < opts.maxAttempts) {
        return { allowed: true, retryAfterSec: 0 };
      }
      const oldest = list[0];
      const retryAfterMs = Math.max(1000, oldest + opts.windowMs - current);
      return {
        allowed: false,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      };
    },
    recordFailure(key: string): void {
      const current = now();
      const list = prune(key, current);
      list.push(current);
      buckets.set(key, list);
    },
    reset(key: string): void {
      buckets.delete(key);
    },
  };
}
