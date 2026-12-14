import { Redis } from "ioredis";
import { createRedisStore, setRateLimitStore, type RedisLikeClient } from "./rateLimit.js";

export type RateLimitBackend = "redis" | "memory";

export interface RateLimitInitResult {
  backend: RateLimitBackend;
  /** Closes the Redis connection (no-op for the in-memory interim). */
  close: () => Promise<void>;
}

/** The client surface this module needs beyond the store contract. */
export interface RedisClientLike extends RedisLikeClient {
  on(event: string, listener: (...args: any[]) => void): unknown;
  connect(): Promise<void>;
  ping(): Promise<string>;
  quit(): Promise<unknown>;
  disconnect(): void;
}

export interface RateLimitInitOptions {
  url?: string;
  timeoutMs?: number;
  /** Test hook: build the client without opening a real connection. */
  createClient?: (url: string) => RedisClientLike;
}

/**
 * Wires the rate-limit store before the API accepts requests.
 *
 * - No REDIS_URL: documented in-memory interim (single instance only).
 * - REDIS_URL set: the Redis store is installed BEFORE connecting, so auth
 *   endpoints are fail-closed (503) until Redis answers. It never silently
 *   falls back to per-instance memory, and ioredis keeps reconnecting in the
 *   background after a startup failure.
 *
 * The URL (which contains the password) is never logged.
 */
export async function initRateLimitStore(options: RateLimitInitOptions = {}): Promise<RateLimitInitResult> {
  const url = (options.url ?? process.env.REDIS_URL ?? "").trim();
  if (!url) {
    console.warn("[rate-limit] REDIS_URL not set - using the in-memory store (single instance only).");
    return { backend: "memory", close: async () => undefined };
  }

  const makeClient =
    options.createClient ??
    ((target: string) =>
      new Redis(target, {
        lazyConnect: true,
        // Fail commands immediately when disconnected instead of queueing
        // them: the limiter then answers 503 instead of hanging.
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        retryStrategy: (times: number) => Math.min(times * 200, 5000),
      }) as unknown as RedisClientLike);

  const client = makeClient(url);
  client.on("error", (error: any) => {
    // Message only - never the URL or credentials.
    console.error("[rate-limit] Redis error:", error?.message || "unknown");
  });
  client.on("ready", () => {
    console.log("[rate-limit] Redis connected - shared rate limiting enabled");
  });

  // Install first: between now and a successful connection every limited
  // endpoint is fail-closed rather than unprotected.
  setRateLimitStore(createRedisStore(client));

  const timeoutMs = options.timeoutMs ?? 5000;
  try {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`connection timeout after ${timeoutMs}ms`)), timeoutMs);
      timer.unref?.();
    });
    try {
      await Promise.race([(async () => { await client.connect(); await client.ping(); })(), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    console.log("[rate-limit] Redis store ready");
  } catch (error: any) {
    // Keep the Redis store installed: the middleware stays fail-closed until
    // the background reconnect succeeds.
    console.error(
      "[rate-limit] Redis unavailable at startup; auth rate limits stay fail-closed until it recovers:",
      error?.message || "unknown"
    );
  }

  return {
    backend: "redis",
    close: async () => {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    },
  };
}
