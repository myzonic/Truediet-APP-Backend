/**
 * Live verification of the shared Redis rate-limit store.
 *
 *   REDIS_URL=... node scripts/redis-verify.mjs
 *
 * Reads REDIS_URL from the environment only (never printed), uses a unique
 * temporary namespace, and deletes exactly the keys it created. It does not
 * touch real production rate-limit keys.
 *
 * Requires a built dist/ (the Docker image always has one).
 */
import crypto from "node:crypto";
import { Redis } from "ioredis";
import { createRedisStore } from "../dist/lib/rateLimit.js";

const url = (process.env.REDIS_URL || "").trim();
if (!url) {
  console.error("REDIS_URL is not set - run this inside the deployed environment.");
  process.exit(1);
}

const namespace = `qa:ratelimit:verify:${crypto.randomUUID()}`;
// One fresh key per check: a shared key would carry earlier consumption into
// the next burst (the cause of the first live run's allowed=2 result).
const keys = {
  incr: `${namespace}:incr`,
  concurrency: `${namespace}:concurrency`,
  release: `${namespace}:release`,
};
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
};

const client = new Redis(url, {
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
});

try {
  await client.connect();
  check("Redis connection (PING)", (await client.ping()) === "PONG");

  const store = createRedisStore(client);

  // INCR
  const first = await store.consume(keys.incr, 2, 1500);
  check("INCR increments correctly", first.allowed && (await client.get(keys.incr)) === "1");

  // PEXPIRE / PTTL
  const ttl = await client.pttl(keys.incr);
  check("PEXPIRE applies a TTL and PTTL reports it", ttl > 0 && ttl <= 1500, `ttl=${ttl}ms`);

  // Concurrent increments are atomic (fresh key: exactly the limit allowed)
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () => store.consume(keys.concurrency, 3, 1500))
  );
  check(
    "Concurrent consume is atomic (exactly 3 of 5 allowed at limit 3)",
    concurrent.filter((r) => r.allowed).length === 3,
    `allowed=${concurrent.filter((r) => r.allowed).length}`
  );
  // A second burst inside the same window is denied entirely.
  const burst = await Promise.all(Array.from({ length: 3 }, () => store.consume(keys.concurrency, 3, 1500)));
  check("A second burst in the same window is denied", burst.every((r) => !r.allowed));

  // DECR release
  await store.consume(keys.release, 5, 1500);
  const before = Number(await client.get(keys.release));
  await store.release(keys.release);
  const after = Number(await client.get(keys.release));
  check("DECR release behavior", after === before - 1, `${before} -> ${after}`);

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\nRESULT: FAIL (${failed} checks)` : "\nRESULT: PASS - live Redis store verified");
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.error("Redis verification could not run:", error?.message || "unknown error");
  process.exitCode = 1;
} finally {
  // Remove only this run's keys, then close.
  await client.del(...Object.values(keys)).catch(() => undefined);
  await client.quit().catch(() => client.disconnect());
}
