import { test } from "node:test";
import { createHmac } from "node:crypto";
import { createJWT, verifyJWT } from "./password.js";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { rateLimit, resetRateLimits, accountKey, createRedisStore, setRateLimitStore, resetRateLimitStore } from "./rateLimit.js";
import { bodyLimit } from "./bodyLimit.js";
import { securityHeaders } from "./securityHeaders.js";

function appWith(middleware: any) {
  const app = new Hono();
  app.use("*", middleware);
  app.get("/probe", (c) => c.json({ ok: true }));
  app.post("/probe", async (c) => c.json({ ok: true, length: (await c.req.text()).length }));
  return app;
}

function chunkedRequest(body: string): Request {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  return new Request("http://localhost/probe", { method: "POST", body: stream, duplex: "half" } as any);
}

test("rateLimit allows up to the limit, then returns 429 with Retry-After", async () => {
  resetRateLimits();
  const app = appWith(rateLimit({ name: "t1", limit: 3, windowMs: 60_000 }));
  const headers = { "x-forwarded-for": "203.0.113.1" };
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await app.request("/probe", { headers })).status, 200);
  }
  const blocked = await app.request("/probe", { headers });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
  assert.equal((await blocked.json()).error, "rate_limited");
});

test("rateLimit buckets are independent per IP", async () => {
  resetRateLimits();
  const app = appWith(rateLimit({ name: "t2", limit: 1, windowMs: 60_000 }));
  assert.equal((await app.request("/probe", { headers: { "x-forwarded-for": "203.0.113.2" } })).status, 200);
  assert.equal((await app.request("/probe", { headers: { "x-forwarded-for": "203.0.113.2" } })).status, 429);
  assert.equal((await app.request("/probe", { headers: { "x-forwarded-for": "203.0.113.3" } })).status, 200);
});

test("accountKey is a stable hash, never the email itself", () => {
  const key = accountKey("Member@Example.com");
  assert.ok(key);
  assert.equal(key, accountKey(" member@example.com "));
  assert.ok(!key!.includes("@"));
  assert.equal(accountKey(""), null);
  assert.equal(accountKey(undefined), null);
});

test("account buckets limit even when the IP changes", async () => {
  resetRateLimits();
  const app = appWith(
    rateLimit({ name: "t3", limit: 2, windowMs: 60_000, keyOnly: true, key: (c) => accountKey(c.req.header("x-account")) })
  );
  const req = (ip: string, account: string) =>
    app.request("/probe", { headers: { "x-forwarded-for": ip, "x-account": account } });
  assert.equal((await req("203.0.113.4", "a@example.com")).status, 200);
  assert.equal((await req("203.0.113.4", "a@example.com")).status, 200);
  // Same account, different IP: still limited by the account bucket.
  assert.equal((await req("203.0.113.5", "a@example.com")).status, 429);
  // Another account from a throttled IP is not affected by the account bucket.
  assert.equal((await req("203.0.113.5", "b@example.com")).status, 200);
});

test("bodyLimit rejects oversized bodies with 413 before the handler", async () => {
  const app = appWith(bodyLimit(10));
  assert.equal((await app.request("/probe", { method: "POST", body: "small" })).status, 200);
  // Real HTTP clients send Content-Length; in-process requests must set it.
  const big = await app.request("/probe", {
    method: "POST",
    headers: { "content-length": "50" },
    body: "x".repeat(50),
  });
  assert.equal(big.status, 413);
  assert.equal((await big.json()).error, "payload_too_large");
});

test("securityHeaders adds the baseline headers", async () => {
  const app = appWith(securityHeaders());
  const res = await app.request("/probe");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
});

test("HSTS is sent in production mode and absent otherwise", async () => {
  const app = appWith(securityHeaders());
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    const prod = await app.request("/probe");
    assert.equal(prod.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
    process.env.NODE_ENV = "development";
    const dev = await app.request("/probe");
    assert.equal(dev.headers.get("strict-transport-security"), null);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("chunked multipart uploads are restored intact", async () => {
  const app = new Hono();
  app.use("*", bodyLimit(1024));
  app.post("/upload", async (c) => {
    const form = await c.req.formData();
    const file = form.get("file") as File;
    return c.json({ text: await file.text(), type: file.type });
  });
  const boundary = "----qaBoundary";
  const payload =
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello upload\r\n--${boundary}--\r\n`;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
  const req = new Request("http://localhost/upload", {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: stream,
    duplex: "half",
  } as any);
  const res = await app.request(req);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.text, "hello upload");
  assert.equal(body.type, "text/plain");
});

test("chunked bodies within the limit are restored for the handler", async () => {
  const app = appWith(bodyLimit(100));
  const res = await app.request(chunkedRequest("hello world"));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).length, 11);
});

test("chunked bodies over the limit are rejected with 413", async () => {
  const app = appWith(bodyLimit(10));
  const res = await app.request(chunkedRequest("x".repeat(100)));
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error, "payload_too_large");
});

test("clientIp ignores forged leading X-Forwarded-For hops", async () => {
  resetRateLimits();
  const app = appWith(rateLimit({ name: "t4", limit: 1, windowMs: 60_000 }));
  assert.equal(
    (await app.request("/probe", { headers: { "x-forwarded-for": "1.2.3.4, 203.0.113.20" } })).status,
    200
  );
  // Different forged prefix, same proxy-appended hop -> same bucket.
  assert.equal(
    (await app.request("/probe", { headers: { "x-forwarded-for": "5.6.7.8, 203.0.113.20" } })).status,
    429
  );
});

test("the proxy's X-Real-IP wins over forwarded headers", async () => {
  resetRateLimits();
  const app = appWith(rateLimit({ name: "t5", limit: 1, windowMs: 60_000 }));
  assert.equal(
    (await app.request("/probe", { headers: { "x-real-ip": "203.0.113.30", "x-forwarded-for": "1.2.3.4" } })).status,
    200
  );
  assert.equal(
    (await app.request("/probe", { headers: { "x-real-ip": "203.0.113.30", "x-forwarded-for": "9.9.9.9" } })).status,
    429
  );
});

test("successful responses release the rate-limit budget", async () => {
  resetRateLimits();
  const app = new Hono();
  app.use("*", rateLimit({ name: "t6", limit: 1, windowMs: 60_000, skipSuccessful: true }));
  app.get("/ok", (c) => c.json({ ok: true }));
  app.get("/fail", (c) => c.json({ error: "no" }, 401));
  const headers = { "x-forwarded-for": "203.0.113.40" };
  assert.equal((await app.request("/ok", { headers })).status, 200);
  // The success did not consume the budget.
  assert.equal((await app.request("/ok", { headers })).status, 200);
  assert.equal((await app.request("/fail", { headers })).status, 401);
  assert.equal((await app.request("/fail", { headers })).status, 429);
});

test("the window expires and allows traffic again", async () => {
  resetRateLimits();
  const app = appWith(rateLimit({ name: "exp", limit: 1, windowMs: 50 }));
  const headers = { "x-forwarded-for": "203.0.113.61" };
  assert.equal((await app.request("/probe", { headers })).status, 200);
  assert.equal((await app.request("/probe", { headers })).status, 429);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal((await app.request("/probe", { headers })).status, 200);
});

test("concurrent requests cannot exceed the limit", async () => {
  resetRateLimits();
  const app = appWith(rateLimit({ name: "conc", limit: 3, windowMs: 60_000 }));
  const headers = { "x-forwarded-for": "203.0.113.62" };
  const responses = await Promise.all(Array.from({ length: 5 }, () => app.request("/probe", { headers })));
  const codes = responses.map((r) => r.status);
  assert.equal(codes.filter((code) => code === 200).length, 3);
  assert.equal(codes.filter((code) => code === 429).length, 2);
});

test("a shared store carries limits across app instances", async () => {
  resetRateLimits();
  const counters = new Map<string, number>();
  const fakeRedis = {
    async incr(key: string) {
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
  };
  setRateLimitStore(createRedisStore(fakeRedis));
  try {
    const appA = appWith(rateLimit({ name: "shared", limit: 1, windowMs: 60_000 }));
    const appB = appWith(rateLimit({ name: "shared", limit: 1, windowMs: 60_000 }));
    const headers = { "x-forwarded-for": "203.0.113.63" };
    assert.equal((await appA.request("/probe", { headers })).status, 200);
    // The second "instance" sees the first instance's consumption.
    assert.equal((await appB.request("/probe", { headers })).status, 429);
  } finally {
    resetRateLimitStore();
  }
});

test("an unavailable store fails closed with 503, never bypassing the limit", async () => {
  setRateLimitStore({
    async consume() {
      throw new Error("store down");
    },
  });
  try {
    const app = appWith(rateLimit({ name: "down", limit: 5, windowMs: 60_000 }));
    const res = await app.request("/probe");
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, "rate_limit_unavailable");
  } finally {
    resetRateLimitStore();
  }
});


test("JWTs require a signed three-part token and a matching session jti", async () => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "test-only-jwt-signing-secret-at-least-32-chars";
  try {
    const token = await createJWT("member-1", "member@example.com", "session-jti-1");
    const payload = await verifyJWT(token);
    assert.equal(payload?.userId, "member-1");
    assert.equal(payload?.jti, "session-jti-1");
    assert.ok((payload?.exp ?? 0) > Math.floor(Date.now() / 1000));

    const parts = token.split(".");
    const changedSignature = (parts[2][0] === "a" ? "b" : "a") + parts[2].slice(1);
    const tampered = `${parts[0]}.${parts[1]}.${changedSignature}`;
    assert.equal(await verifyJWT(tampered), null);

    const unsigned = Buffer.from(JSON.stringify({ userId: "member-1", exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url");
    assert.equal(await verifyJWT(unsigned), null);
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
});

test("JWT verifier rejects a correctly signed payload without a jti", async () => {
  const previous = process.env.JWT_SECRET;
  const secret = "test-only-jwt-signing-secret-at-least-32-chars";
  process.env.JWT_SECRET = secret;
  try {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({
      userId: "member-1",
      email: "member@example.com",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
    })).toString("base64url");
    const input = `${header}.${payload}`;
    const signature = createHmac("sha256", secret).update(input).digest("base64url");
    assert.equal(await verifyJWT(`${input}.${signature}`), null);
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
});
