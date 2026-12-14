import crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";

/**
 * Fixed-window rate limiter for abuse-prone endpoints.
 *
 * Storage is pluggable. The default is in-process memory, which is correct for
 * the current single-container deployment but is NOT shared across instances.
 * When a Redis/Valkey service is provisioned, wire `createRedisStore(client)`
 * through `setRateLimitStore()` so every instance shares the same windows.
 * Limits never fail open: if a store errors, auth endpoints return 503.
 *
 * Keys are IP addresses and, where an email is submitted, a SHA-256 of the
 * normalized email - the limiter never stores or logs the address itself and
 * behaves identically whether or not an account exists.
 */

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until the window resets when not allowed. */
  retryAfter: number;
}

/** Minimal contract a shared store must satisfy. */
export interface RateLimitStore {
  /** Atomically consumes one unit for `key`. */
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitDecision>;
  /** Gives one unit back after a successful request (optional). */
  release?(key: string): Promise<void>;
}

interface Bucket {
  count: number;
  resetAt: number;
}

class MemoryStore implements RateLimitStore {
  private buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  reset(): void {
    this.buckets.clear();
    this.lastSweep = 0;
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitDecision> {
    const now = Date.now();
    this.sweep(now);
    const bucket = this.buckets.get(key);
    if (bucket && bucket.resetAt > now) {
      if (bucket.count >= limit) {
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
      }
      bucket.count += 1;
      return { allowed: true, retryAfter: 0 };
    }
    this.buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfter: 0 };
  }

  async release(key: string): Promise<void> {
    const bucket = this.buckets.get(key);
    if (bucket && bucket.count > 0) bucket.count -= 1;
  }
}

/**
 * The subset of a Redis client this limiter needs. Passing an interface
 * instead of a package keeps the backend dependency-free until a
 * Redis/Valkey service is actually provisioned.
 */
export interface RedisLikeClient {
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
  pttl(key: string): Promise<number>;
  decr?(key: string): Promise<number>;
  /**
   * Optional EVAL. When present (ioredis in production), the limit check,
   * increment and TTL initialisation run as one atomic server-side script.
   */
  eval?(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

/**
 * Atomic consume: INCR, initialise the TTL on first hit, and decide in one
 * indivisible Lua execution (Redis runs scripts atomically). Returns
 * { allowed, ttl }.
 */
export const CONSUME_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if current > tonumber(ARGV[2]) then
  return {0, ttl}
end
return {1, ttl}
`;

/**
 * Shared-store limiter for multi-instance deployments.
 *
 * INCR is atomic, and the expiry is set only when the counter is created, so
 * every instance sees the same window. Wire it once a Redis/Valkey service
 * exists: `setRateLimitStore(createRedisStore(client))`.
 */
export function createRedisStore(client: RedisLikeClient): RateLimitStore {
  return {
    async consume(key, limit, windowMs) {
      if (client.eval) {
        // One atomic round-trip: no window where a key exists without a TTL.
        const [allowed, ttl] = (await client.eval(CONSUME_SCRIPT, 1, key, windowMs, limit)) as [
          number,
          number,
        ];
        return {
          allowed: allowed === 1,
          retryAfter:
            allowed === 1 ? 0 : Math.max(1, Math.ceil((ttl > 0 ? ttl : windowMs) / 1000)),
        };
      }
      // Fallback for minimal clients (tests): INCR is still atomic.
      const count = await client.incr(key);
      if (count === 1) await client.pexpire(key, windowMs);
      if (count > limit) {
        const ttl = await client.pttl(key);
        return {
          allowed: false,
          retryAfter: Math.max(1, Math.ceil((ttl > 0 ? ttl : windowMs) / 1000)),
        };
      }
      return { allowed: true, retryAfter: 0 };
    },
    async release(key) {
      if (client.decr) await client.decr(key);
    },
  };
}

const memoryStore = new MemoryStore();
let store: RateLimitStore = memoryStore;

export function setRateLimitStore(next: RateLimitStore): void {
  store = next;
}

/** Restores the in-memory store (tests and single-instance deployments). */
export function resetRateLimitStore(): void {
  store = memoryStore;
}

/** Forgets every bucket of the current store. */
export function resetRateLimits(): void {
  memoryStore.reset();
}

export function clientIp(c: Context): string {
  // Traefik (the only proxy in front of the API) overwrites X-Real-IP with the
  // peer address, so it is the trustworthy source. Otherwise use the LAST
  // X-Forwarded-For hop - the one our proxy appended - never the first, which
  // a client can forge.
  const realIp = (c.req.header("x-real-ip") || "").trim();
  if (realIp) return realIp;
  const hops = (c.req.header("x-forwarded-for") || "")
    .split(",")
    .map((hop) => hop.trim())
    .filter(Boolean);
  if (hops.length) return hops[hops.length - 1];
  return c.req.header("remote-addr") || "unknown";
}

/** Stable, non-reversible key for an email field - never the address itself. */
export function accountKey(email: unknown): string | null {
  const value = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!value) return null;
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);
}

/** Reads a JSON field from a cloned body so the handler can still parse it. */
export async function peekJson(c: Context): Promise<any> {
  try {
    return await c.req.raw.clone().json();
  } catch {
    return null;
  }
}

export interface RateLimitOptions {
  /** Namespace so different endpoints never share buckets. */
  name: string;
  limit: number;
  windowMs: number;
  /** Optional extra key (for example a hashed account) evaluated per request. */
  key?: (c: Context) => string | null | Promise<string | null>;
  /** When true, only the extra key is limited (no IP bucket). */
  keyOnly?: boolean;
  /**
   * When true, a successful response (status < 400) releases the consumed
   * budget, so legitimate sign-ins never count against the brute-force cap.
   */
  skipSuccessful?: boolean;
  message?: string;
}

export function rateLimit(options: RateLimitOptions): MiddlewareHandler {
  const { name, limit, windowMs, key, keyOnly, skipSuccessful, message } = options;
  return async (c, next) => {
    const keys: string[] = [];
    if (!keyOnly) keys.push(`${name}:ip:${clientIp(c)}`);
    const extra = key ? await key(c) : null;
    if (extra) keys.push(`${name}:key:${extra}`);
    if (!keys.length) return next();

    let decision: RateLimitDecision = { allowed: true, retryAfter: 0 };
    try {
      for (const bucketKey of keys) {
        const result = await store.consume(bucketKey, limit, windowMs);
        if (!result.allowed) {
          decision = result;
          break;
        }
      }
    } catch {
      // Fail closed: an unavailable store must never bypass a limit.
      c.header("Retry-After", "60");
      return c.json(
        { error: "rate_limit_unavailable", message: "Please try again in a moment." },
        503
      );
    }

    if (!decision.allowed) {
      // The window always expires, so a legitimate caller is never locked out
      // permanently.
      c.header("Retry-After", String(decision.retryAfter));
      return c.json(
        {
          error: "rate_limited",
          message: message || "Too many requests. Please wait a moment and try again.",
          retryAfter: decision.retryAfter,
        },
        429
      );
    }

    await next();

    // A successful action (e.g. a valid sign-in) gives the budget back, so
    // only genuinely failed attempts count toward the brute-force cap.
    if (skipSuccessful && c.res.status < 400 && store.release) {
      for (const bucketKey of keys) {
        await store.release(bucketKey).catch(() => undefined);
      }
    }
  };
}
