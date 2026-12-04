/**
 * End-to-end auth flow test for the CURRENT custom auth API.
 *
 * Uses isolated local servers and json transport (no real email is sent).
 * Requires a reachable local Postgres DATABASE_URL.
 *
 * Covers: registration, duplicate registration, verification send/confirm,
 * invalid/expired verification tokens, resend, verified sign-in, unverified
 * protected-route restriction, and password reset.
 */
import { spawn } from "node:child_process";
import pg from "pg";

const DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:5432/truediet";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const pass = (n, d = "") => {
  results.push({ ok: true, n });
  console.log(`  PASS  ${n}${d ? " - " + d : ""}`);
};
const fail = (n, d = "") => {
  results.push({ ok: false, n, d });
  console.log(`  FAIL  ${n}${d ? " - " + d : ""}`);
};

const pool = new pg.Pool({ connectionString: DATABASE_URL });

function startServer({ port, env }) {
  const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "src/index.ts"], {
    cwd: process.cwd(),
    // Production runs in UTC. Pin the test server to UTC so timestamp-without-
    // timezone columns are read the same way they are in production.
    env: { ...process.env, TZ: "UTC", PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function waitForHealth(port, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) });
      const data = await res.json();
      if (data && data.schema === "complete") return data;
      lastErr = JSON.stringify(data);
    } catch (e) {
      lastErr = e.message;
    }
    await sleep(700);
  }
  throw new Error(`server on :${port} never became healthy (${lastErr})`);
}

async function call(base, path, { method = "GET", body, token } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const stamp = Date.now();
const email = `auth-flow-${stamp}@truediet.test`;
const password = "FlowTest123!";
const newPassword = "NewFlowTest456!";

let server;
try {
  console.log(`\nAuth email flow test (json transport, no real email sent)`);
  console.log(`test account: ${email}\n`);

  server = startServer({
    port: 3015,
    env: {
      EMAIL_TRANSPORT: "json",
      EMAIL_VERIFICATION_ENABLED: "true",
      BETTER_AUTH_URL: "http://localhost:3015",
      AUTH_PUBLIC_URL: "http://localhost:3015",
    },
  });
  const A = "http://127.0.0.1:3015";
  await waitForHealth(3015);
  pass("server healthy");

  // Registration
  let token = "";
  let sessionToken = "";
  let userId = "";
  {
    const r = await call(A, "/api/auth/register", { method: "POST", body: { name: "Flow Test", email, password } });
    userId = r.data?.user?.id || "";
    token = r.data?.token || "";
    sessionToken = r.data?.session?.token || "";
    if ((r.status === 200 || r.status === 201) && userId && token && r.data?.user?.emailVerified === false)
      pass("register creates unverified account and returns session");
    else fail("register creates unverified account and returns session", `status=${r.status}`);
  }

  // Duplicate registration
  {
    const r = await call(A, "/api/auth/register", { method: "POST", body: { name: "Flow Test", email, password } });
    if (r.status === 409 && r.data?.error === "user_exists") pass("duplicate registration rejected");
    else fail("duplicate registration rejected", `status=${r.status} ${r.data?.error || ""}`);
  }

  // Unverified access restriction across representative protected surfaces:
  // profile, tracking, saved items, messaging, registrations, subscription,
  // and full account export. Public content must remain readable.
  {
    const protectedPaths = [
      "/api/auth/me",
      "/api/profile",
      "/api/meals",
      "/api/saved",
      "/api/messages/threads",
      "/api/registrations",
      "/api/subscription",
      "/api/account/export",
      "/api/appointments",
      "/api/preferences",
      "/api/push-tokens",
      "/api/resource/meal-plans",
      "/api/resource/grocery-lists",
      "/api/resource/progress",
    ];
    const outcomes = [];
    for (const path of protectedPaths) {
      const r = await call(A, path, { token });
      outcomes.push({ path, status: r.status, code: r.data?.code });
    }
    const blocked = outcomes.filter((r) => r.status === 403 && r.code === "EMAIL_NOT_VERIFIED");
    if (blocked.length === protectedPaths.length) {
      pass(`unverified user blocked from ${protectedPaths.length} protected routes`);
    } else {
      fail(
        "unverified user blocked from protected routes",
        outcomes.map((r) => `${r.path}=${r.status}/${r.code}`).join(" ")
      );
    }

    const publicPaths = ["/api/content", "/api/resource/worksheets", "/api/resource/checklists"];
    const publicOutcomes = [];
    for (const path of publicPaths) {
      const r = await call(A, path, { token });
      publicOutcomes.push({ path, status: r.status });
    }
    if (publicOutcomes.every((r) => r.status === 200)) {
      pass("public content remains readable while unverified");
    } else {
      fail(
        "public content remains readable while unverified",
        publicOutcomes.map((r) => `${r.path}=${r.status}`).join(" ")
      );
    }
  }

  // Session still readable for verification flow
  {
    const r = await call(A, "/api/auth/session", { token });
    if (r.status === 200 && r.data?.user?.emailVerified === false) pass("session endpoint returns unverified session state");
    else fail("session endpoint returns unverified session state", `status=${r.status} verified=${r.data?.user?.emailVerified}`);
  }

  // Read verification token from DB (never log token)
  let verifyToken = "";
  {
    const q = await pool.query(
      `select value from verification where identifier = $1 and (expires_at > (now() at time zone 'utc') or expires_at > now()) order by created_at desc limit 1`,
      [email.toLowerCase()]
    );
    verifyToken = q.rows[0]?.value || "";
    if (verifyToken) pass("verification token stored");
    else fail("verification token stored", "missing row");
  }

  // Invalid token
  {
    const r = await call(A, "/api/auth/verify-email/confirm", { method: "POST", body: { token: "not-a-real-token" } });
    if (r.status === 400 && (r.data?.code === "INVALID_TOKEN" || r.data?.error === "INVALID_TOKEN")) pass("invalid verification token rejected");
    else fail("invalid verification token rejected", `status=${r.status} code=${r.data?.code || r.data?.error}`);
  }

  // Expired token
  {
    const expiredToken = `expired-${stamp}`;
    await pool.query(
      `insert into verification (id, identifier, value, expires_at, created_at, updated_at)
       values ($1, $2, $3, (now() at time zone 'utc') - interval '1 hour', now() at time zone 'utc', now() at time zone 'utc')`,
      [`vexp-${stamp}`, email.toLowerCase(), expiredToken]
    );
    const r = await call(A, "/api/auth/verify-email/confirm", { method: "POST", body: { token: expiredToken } });
    if (r.status === 400 && (r.data?.code === "TOKEN_EXPIRED" || r.data?.error === "TOKEN_EXPIRED")) pass("expired verification token rejected");
    else fail("expired verification token rejected", `status=${r.status} code=${r.data?.code || r.data?.error}`);
  }

  // Resend verification email (should succeed for unverified user)
  {
    const r = await call(A, "/api/auth/verify-email", { method: "POST", body: { email } });
    if (r.status === 200 && (r.data?.success === true || r.data?.status === true)) pass("resend verification accepted");
    else fail("resend verification accepted", `status=${r.status}`);
  }

  // Confirm valid token
  {
    const r = await call(A, "/api/auth/verify-email/confirm", { method: "POST", body: { token: verifyToken } });
    if (r.status === 200 && (r.data?.success === true || r.data?.status === true)) pass("valid verification token confirms email");
    else fail("valid verification token confirms email", `status=${r.status} code=${r.data?.code || r.data?.error}`);
  }

  // Reuse token should fail
  {
    const r = await call(A, "/api/auth/verify-email/confirm", { method: "POST", body: { token: verifyToken } });
    if (r.status === 400) pass("used verification token cannot be reused");
    else fail("used verification token cannot be reused", `status=${r.status}`);
  }

  // Verified sign-in and protected access
  {
    const login = await call(A, "/api/auth/login", { method: "POST", body: { email, password } });
    token = login.data?.token || token;
    const me = await call(A, "/api/auth/me", { token });
    const profile = await call(A, "/api/profile", { token });
    if (login.status === 200 && me.status === 200 && profile.status === 200 && me.data?.user?.emailVerified === true)
      pass("verified user can sign in and access protected routes");
    else fail("verified user can sign in and access protected routes", `login=${login.status} me=${me.status} profile=${profile.status}`);
  }

  // Resend after verified
  {
    const r = await call(A, "/api/auth/verify-email", { method: "POST", body: { email } });
    if (r.status === 200 && r.data?.alreadyVerified === true) pass("resend reports already verified");
    else fail("resend reports already verified", `status=${r.status} alreadyVerified=${String(r.data?.alreadyVerified)}`);
  }

  // Password reset flow. Clear old verification rows first so the test reads
  // exactly the reset token issued below (never logs the token itself).
  {
    await pool.query(`delete from verification where identifier = $1`, [email.toLowerCase()]);
    const forgot = await call(A, "/api/auth/forgot-password", { method: "POST", body: { email } });
    if (!(forgot.status === 200 && (forgot.data?.success === true || forgot.data?.status === true))) {
      fail("forgot password accepted", `status=${forgot.status}`);
    } else {
      pass("forgot password accepted");
      const q = await pool.query(
        `select value from verification where identifier = $1 order by created_at desc limit 1`,
        [email.toLowerCase()]
      );
      // reset token is stored as value (see auth.ts); identifier is email
      const resetToken = q.rows[0]?.value || "";
      if (!resetToken) {
        fail("password reset token stored", "missing row");
      } else {
        pass("password reset token stored");
        const bad = await call(A, "/api/auth/reset-password", { method: "POST", body: { token: "bad-token", newPassword } });
        if (bad.status === 400) pass("invalid reset token rejected");
        else fail("invalid reset token rejected", `status=${bad.status}`);

        const expiredReset = `expired-reset-${stamp}`;
        await pool.query(
          `insert into verification (id, identifier, value, expires_at, created_at, updated_at)
           values ($1,$2,$3, (now() at time zone 'utc') - interval '1 hour', now() at time zone 'utc', now() at time zone 'utc')`,
          [`rexp-${stamp}`, email.toLowerCase(), expiredReset]
        );
        const exp = await call(A, "/api/auth/reset-password", { method: "POST", body: { token: expiredReset, newPassword } });
        if (exp.status === 400) pass("expired reset token rejected");
        else fail("expired reset token rejected", `status=${exp.status}`);

        const okReset = await call(A, "/api/auth/reset-password", { method: "POST", body: { token: resetToken, newPassword } });
        if (okReset.status === 200) pass("reset password accepts valid token");
        else fail("reset password accepts valid token", `status=${okReset.status}`);

        const oldLogin = await call(A, "/api/auth/login", { method: "POST", body: { email, password } });
        const newLogin = await call(A, "/api/auth/login", { method: "POST", body: { email, password: newPassword } });
        if (oldLogin.status === 401 && newLogin.status === 200) pass("password reset updates credentials");
        else fail("password reset updates credentials", `old=${oldLogin.status} new=${newLogin.status}`);
      }
    }
  }

  // Cleanup
  {
    const login = await call(A, "/api/auth/login", { method: "POST", body: { email, password: newPassword } });
    const t = login.data?.token || "";
    const del = await call(A, "/api/account", { method: "DELETE", token: t });
    if (del.status === 200) pass("cleanup deleted test account");
    else fail("cleanup deleted test account", `status=${del.status}`);
  }
} catch (e) {
  fail("test harness", e.message);
} finally {
  if (server && !server.killed) {
    try { server.kill("SIGTERM"); } catch {}
  }
  await sleep(500);
  await pool.end().catch(() => {});
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
process.exit(bad.length ? 1 : 0);
