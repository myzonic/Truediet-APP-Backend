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
  // Behind Traefik the client address arrives in X-Forwarded-For. A direct
  // caller could spoof it, which is exactly why account-keyed limits exist too.
  const forwarded = (c.req.header("x-forwarded-for") || "").split(",")[0]?.trim();
  if (forwarded) return forwarded;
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
  message?: string;
}

export function rateLimit(options: RateLimitOptions): MiddlewareHandler {
  const { name, limit, windowMs, key, keyOnly, message } = options;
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
  };
}
