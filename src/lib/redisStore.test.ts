import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { rateLimit, resetRateLimitStore, createRedisStore } from "./rateLimit.js";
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

test("reusing a key carries earlier consumption into the next burst (root cause of the live failure)", async () => {
  const { client } = fakeClient();
  const store = createRedisStore(client);
  // An earlier check consumed one unit of the same key at limit 2.
  await store.consume("shared-key", 2, 60_000);
  // A 5-request burst at limit 3 on the SAME key only gets 2 remaining slots.
  const burst = await Promise.all(Array.from({ length: 5 }, () => store.consume("shared-key", 3, 60_000)));
  assert.equal(burst.filter((r) => r.allowed).length, 2);
});

test("a fresh key allows exactly the limit under concurrency", async () => {
  const { client } = fakeClient();
  const store = createRedisStore(client);
  const burst = await Promise.all(Array.from({ length: 5 }, () => store.consume("fresh-key", 3, 60_000)));
  assert.equal(burst.filter((r) => r.allowed).length, 3);
});

test("a repeated burst in the same window stays denied", async () => {
  const { client } = fakeClient();
  const store = createRedisStore(client);
  const first = await Promise.all(Array.from({ length: 3 }, () => store.consume("burst-key", 2, 60_000)));
  assert.equal(first.filter((r) => r.allowed).length, 2);
  const second = await Promise.all(Array.from({ length: 3 }, () => store.consume("burst-key", 2, 60_000)));
  assert.equal(second.filter((r) => r.allowed).length, 0);
});

test("the TTL is initialised exactly once on the first hit", async () => {
  const expireCalls: string[] = [];
  const counters = new Map<string, number>();
  const client = {
    async incr(key: string) {
      const value = (counters.get(key) ?? 0) + 1;
      counters.set(key, value);
      return value;
    },
    async pexpire(key: string, ms: number) {
      expireCalls.push(`${key}:${ms}`);
      return 1;
    },
    async pttl() {
      return 1000;
    },
  };
  const store = createRedisStore(client);
  await Promise.all(Array.from({ length: 4 }, () => store.consume("ttl-key", 10, 5000)));
  assert.deepEqual(expireCalls, ["ttl-key:5000"]);
});

test("the Lua path is used when the client supports EVAL", async () => {
  let evalCalls = 0;
  const counters = new Map<string, number>();
  const client = {
    async incr() {
      throw new Error("must not be used when eval exists");
    },
    async pexpire() {
      return 1;
    },
    async pttl() {
      return 500;
    },
    async eval(_script: string, _numKeys: number, key: any, windowMs: any, limit: any) {
      evalCalls += 1;
      const current = (counters.get(String(key)) ?? 0) + 1;
      counters.set(String(key), current);
      return [current <= Number(limit) ? 1 : 0, Number(windowMs)];
    },
  };
  const store = createRedisStore(client);
  assert.equal((await store.consume("lua-key", 1, 1000)).allowed, true);
  assert.equal((await store.consume("lua-key", 1, 1000)).allowed, false);
  assert.equal(evalCalls, 2);
});
