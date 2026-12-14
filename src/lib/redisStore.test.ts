import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { rateLimit, resetRateLimitStore } from "./rateLimit.js";
import { initRateLimitStore, type RedisClientLike } from "./redisStore.js";

function appWith(middleware: any) {
  const app = new Hono();
  app.use("*", middleware);
  app.get("/probe", (c) => c.json({ ok: true }));
  return app;
}

function fakeClient(options: { failConnect?: boolean; failIncr?: number } = {}) {
  const counters = new Map<string, number>();
  let incrFailures = options.failIncr ?? 0;
  let quitCalls = 0;
  const client: RedisClientLike = {
    async incr(key: string) {
      // Like ioredis with offline queueing disabled: commands fail while the
      // connection is down.
      if (options.failConnect && incrFailures === 0) throw new Error("connection is closed");
      if (incrFailures > 0) {
        incrFailures -= 1;
        throw new Error("redis down");
      }
      const value = (counters.get(key) ?? 0) + 1;
      counters.set(key, value);
      return value;
    },
    async pexpire() {
      return 1;
    },
    async pttl() {
      return 30_000;
    },
    async decr(key: string) {
      const value = Math.max(0, (counters.get(key) ?? 0) - 1);
      counters.set(key, value);
      return value;
    },
    on() {
      return client;
    },
    async connect() {
      if (options.failConnect) throw new Error("connect refused");
    },
    async ping() {
      return "PONG";
    },
    async quit() {
      quitCalls += 1;
      return "OK";
    },
    disconnect() {},
  };
  return { client, counters, quitCalls: () => quitCalls };
}

test("no REDIS_URL keeps the documented in-memory interim", async () => {
  const init = await initRateLimitStore({ url: "" });
  assert.equal(init.backend, "memory");
  await init.close();
});

test("configured Redis installs the shared store and enforces limits", async () => {
  resetRateLimitStore();
  const { client, counters } = fakeClient();
  const init = await initRateLimitStore({ url: "redis://qa.example:6379", createClient: () => client });
  assert.equal(init.backend, "redis");

  const app = appWith(rateLimit({ name: "redis-shared", limit: 1, windowMs: 60_000 }));
  assert.equal((await app.request("/probe")).status, 200);
  assert.equal((await app.request("/probe")).status, 429);
  // The counter lives in the shared store; the denied attempt also counted,
  // which is intentional for brute-force protection.
  assert.equal(counters.get("redis-shared:ip:unknown"), 2);

  await init.close();
  resetRateLimitStore();
});

test("an unreachable Redis leaves auth limits fail-closed", async () => {
  resetRateLimitStore();
  const { client } = fakeClient({ failConnect: true });
  const init = await initRateLimitStore({
    url: "redis://down.example:6379",
    timeoutMs: 100,
    createClient: () => client,
  });
  // The Redis store stays installed even though the connection failed.
  assert.equal(init.backend, "redis");
  const app = appWith(rateLimit({ name: "redis-down", limit: 5, windowMs: 60_000 }));
  assert.equal((await app.request("/probe")).status, 503);
  await init.close();
  resetRateLimitStore();
});

test("the limiter recovers when Redis reconnects", async () => {
  resetRateLimitStore();
  const { client } = fakeClient({ failIncr: 1 });
  const init = await initRateLimitStore({ url: "redis://qa.example:6379", createClient: () => client });
  const app = appWith(rateLimit({ name: "redis-recover", limit: 2, windowMs: 60_000 }));
  assert.equal((await app.request("/probe")).status, 503); // store down
  assert.equal((await app.request("/probe")).status, 200); // recovered
  await init.close();
  resetRateLimitStore();
});

test("close() quits the Redis connection", async () => {
  resetRateLimitStore();
  const { client, quitCalls } = fakeClient();
  const init = await initRateLimitStore({ url: "redis://qa.example:6379", createClient: () => client });
  await init.close();
  assert.equal(quitCalls(), 1);
  resetRateLimitStore();
});
