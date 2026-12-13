import crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";

/**
 * In-process fixed-window rate limiter for abuse-prone endpoints.
 *
 * Storage: a Map in this process. The backend currently runs as a single
 * Dokploy container, so this is the only store whose availability can be
 * verified today. If the deployment ever scales horizontally it must move to
 * a shared store (e.g. Redis) or limits multiply per instance.
 *
 * Keys are IP addresses and, where an email is submitted, a SHA-256 of the
 * normalized email: the limiter never stores or logs the address itself and
 * behaves identically whether or not an account exists.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

/** Test hook: forget every bucket. */
export function resetRateLimits(): void {
  buckets.clear();
  lastSweep = 0;
}

function sweep(now: number): void {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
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
    const now = Date.now();
    sweep(now);

    const keys: string[] = [];
    if (!keyOnly) keys.push(`${name}:ip:${clientIp(c)}`);
    const extra = key ? await key(c) : null;
    if (extra) keys.push(`${name}:key:${extra}`);
    if (!keys.length) return next();

    for (const bucketKey of keys) {
      const bucket = buckets.get(bucketKey);
      if (bucket && bucket.resetAt > now && bucket.count >= limit) {
        // The window always expires, so a legitimate caller is never locked
        // out permanently.
        const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
        c.header("Retry-After", String(retryAfter));
        return c.json(
          {
            error: "rate_limited",
            message: message || "Too many requests. Please wait a moment and try again.",
            retryAfter,
          },
          429
        );
      }
    }

    for (const bucketKey of keys) {
      const bucket = buckets.get(bucketKey);
      if (!bucket || bucket.resetAt <= now) {
        buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
      } else {
        bucket.count += 1;
      }
    }

    await next();

    // A successful action (e.g. a valid sign-in) gives the budget back, so
    // only genuinely failed attempts count toward the brute-force cap.
    if (skipSuccessful && c.res.status < 400) {
      for (const bucketKey of keys) {
        const bucket = buckets.get(bucketKey);
        if (bucket && bucket.resetAt > Date.now() && bucket.count > 0) bucket.count -= 1;
      }
    }
  };
}
