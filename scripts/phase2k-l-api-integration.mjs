/*
 * Phase 2K-L integration proof. This script intentionally accepts only a
 * loopback QA API and never contains production credentials or user data.
 * Run while scripts/qa-serve-api.mjs is listening on QA_API_URL.
 */
import assert from "node:assert/strict";
import pg from "pg";

const BASE = (process.env.QA_API_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) {
  throw new Error("Refusing to run integration tests against a non-loopback URL");
}

let passed = 0;
let failed = 0;
const failures = [];

async function request(method, path, body, token) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data };
}

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    failures.push({ name, detail });
    console.log(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const users = [
  { name: "QA User A", email: `phase2k-l-a-${suffix}@qa.local`, password: "QA-Only-A-Password-123!" },
  { name: "QA User B", email: `phase2k-l-b-${suffix}@qa.local`, password: "QA-Only-B-Password-123!" },
];
const accounts = [];
const qaDatabaseUrl = process.env.QA_DATABASE_URL || "";
if (!/^postgres(?:ql)?:\/\/[^/]+@(?:127\.0\.0\.1|localhost):\d+\/truediet_qa$/.test(qaDatabaseUrl)) {
  throw new Error("QA_DATABASE_URL must point to loopback database truediet_qa");
}
const fixtureDb = new pg.Pool({ connectionString: qaDatabaseUrl });

try {
  const health = await request("GET", "/health");
  check("health is connected to complete QA schema", health.status === 200 && health.data?.database === "connected" && health.data?.schema === "complete");
  check("QA API has no outbound email transport configured", health.data?.emailSmtpConfigured === false && health.data?.emailTransport === "smtp");

  for (const spec of users) {
    const result = await request("POST", "/api/auth/register", spec);
    accounts.push({ ...spec, id: result.data?.user?.id, token: result.data?.token });
    check(`registration succeeds for ${spec.name}`, [200, 201].includes(result.status) && Boolean(result.data?.user?.id) && Boolean(result.data?.token));
  }

  // Registration deliberately creates unverified accounts. For this local
  // fixture only, mark the synthetic users verified in the disposable DB so
  // protected API behavior can be tested without sending email.
  for (const account of accounts) {
    await fixtureDb.query('UPDATE "user" SET email_verified = true WHERE id = $1', [account.id]);
  }

  const a = accounts[0];
  const b = accounts[1];
  const session = await request("GET", "/api/auth/session", undefined, a.token);
  check("authenticated session restores for User A", session.status === 200 && session.data?.user?.id === a.id);
  const invalid = await request("GET", "/api/profile", undefined, "not-a-valid-token");
  check("malformed bearer token is rejected", invalid.status === 401);

  const profileA = await request("POST", "/api/profile", {
    goal: "Build flexible meals", age: "34", sex: "Prefer not to say",
    height: "5'8\"", weight: "150 lb", allergies: ["None"], dietaryPreferences: ["No Specific Preference"],
  }, a.token);
  const profileB = await request("POST", "/api/profile", { goal: "Improve energy", age: "41" }, b.token);
  check("User A profile is created", [200, 201].includes(profileA.status) && profileA.data?.profile?.goal === "Build flexible meals");
  check("User B profile is created independently", [200, 201].includes(profileB.status) && profileB.data?.profile?.goal === "Improve energy");
  const readA = await request("GET", "/api/profile", undefined, a.token);
  const readB = await request("GET", "/api/profile", undefined, b.token);
  check("User A can read only User A profile", readA.data?.profile?.goal === "Build flexible meals" && readA.data?.user?.id === a.id);
  check("User B can read only User B profile", readB.data?.profile?.goal === "Improve energy" && readB.data?.user?.id === b.id);
  const invalidProfile = await request("POST", "/api/profile", { allergies: "not-an-array" }, a.token);
  check("invalid profile input is rejected", invalidProfile.status === 400);

  const meal = await request("POST", "/api/meals", { mealType: "breakfast", description: "QA oats", source: "manual" }, a.token);
  const hunger = await request("POST", "/api/hunger", { hungerBefore: 2, fullnessAfter: 4, mealLogId: meal.data?.meal?.id }, a.token);
  const weight = await request("POST", "/api/weight", { weight: "70 kg" }, a.token);
  const progress = await request("GET", "/api/progress", undefined, a.token);
  check("User A meal persists", [200, 201].includes(meal.status) && meal.data?.meal?.description === "QA oats");
  check("User A hunger check-in persists", [200, 201].includes(hunger.status));
  check("User A weight entry persists", [200, 201].includes(weight.status));
  check("User A progress summarizes owned tracking rows", progress.status === 200 && progress.data?.week?.meals >= 1);
  const bMeals = await request("GET", "/api/meals", undefined, b.token);
  const bWeights = await request("GET", "/api/weight", undefined, b.token);
  check("User B cannot see User A meals", bMeals.status === 200 && (bMeals.data?.meals || []).every((row) => row.userId !== a.id));
  check("User B cannot see User A weights", bWeights.status === 200 && (bWeights.data?.entries || []).every((row) => row.userId !== a.id));

  const malformedBooking = await request("POST", "/api/appointments", { slot: "QA slot", visitType: "video" }, a.token);
  check("unconfirmed appointment is rejected without creating a row", malformedBooking.status === 409 && malformedBooking.data?.error === "booking_not_confirmed");
  const booking = await request("POST", "/api/appointments", { slot: "QA slot", visitType: "video", bookingId: `qa-booking-${suffix}`, meetingUrl: "https://qa.example/meeting" }, a.token);
  const duplicate = await request("POST", "/api/appointments", { slot: "QA slot", visitType: "video", bookingId: `qa-booking-${suffix}` }, a.token);
  check("synthetic confirmed appointment is stored", booking.status === 201 && booking.data?.appointment?.status === "confirmed");
  check("duplicate booking is idempotent", duplicate.status === 200 && duplicate.data?.appointment?.id === booking.data?.appointment?.id);
  const bAppointments = await request("GET", "/api/appointments", undefined, b.token);
  check("appointment history is user-scoped", bAppointments.status === 200 && (bAppointments.data?.appointments || []).every((row) => row.userId !== a.id));

  const message = await request("POST", "/api/messages", { body: "QA-only message" }, a.token);
  const aThreads = await request("GET", "/api/messages/threads", undefined, a.token);
  const bThreads = await request("GET", "/api/messages/threads", undefined, b.token);
  const threadId = message.data?.threadId;
  const bCrossRead = threadId ? await request("GET", `/api/messages/threads/${threadId}`, undefined, b.token) : { status: 0 };
  check("User A message creates an owned thread", [200, 201].includes(message.status) && Boolean(threadId));
  check("message thread list is isolated", aThreads.status === 200 && bThreads.status === 200 && (bThreads.data?.threads || []).every((row) => row.userId !== a.id));
  check("User B cannot read User A thread", bCrossRead.status === 404);

  const exportA = await request("GET", "/api/account/export", undefined, a.token);
  const exportB = await request("GET", "/api/account/export", undefined, b.token);
  const exportedA = exportA.data || {};
  const exportText = JSON.stringify(exportedA);
  const expectedKeys = ["account", "profile", "savedContent", "messages", "mealLogs", "hungerCheckins", "weightEntries", "appointments", "resourceProgress", "pushTokenRegistrations", "registrations", "subscription", "entitlements", "preferences"];
  check("User A export succeeds", exportA.status === 200 && expectedKeys.every((key) => Object.prototype.hasOwnProperty.call(exportedA, key)));
  check("User B export succeeds independently", exportB.status === 200 && exportB.data?.account?.id === b.id);
  check("export contains User A records only", (exportedA.mealLogs || []).every((row) => row.description !== undefined) && !(exportText.includes(b.email) || exportText.includes(b.id)));
  check("export includes weight and appointment records", (exportedA.weightEntries || []).length >= 1 && (exportedA.appointments || []).length === 1);
  check("export excludes credentials and secrets", !/(password|accessToken|refreshToken|jwtSecret|apiKey|tokenValue)/i.test(exportText));
  check("push export contains metadata but no token value", (exportedA.pushTokenRegistrations || []).every((row) => !Object.prototype.hasOwnProperty.call(row, "token")));

  const plans = await request("GET", "/api/plans");
  const premiumPlan = (plans.data?.plans || []).find((plan) => plan.packageId === "premium-monthly" || plan.code === "premium");
  check("subscription plans are available from QA seed", plans.status === 200 && Boolean(premiumPlan));
  const premiumItems = await request("GET", "/api/content?limit=100");
  const premiumItem = (premiumItems.data?.items || []).find((item) => item.isPremium);
  if (premiumItem) {
    const freeDetail = await request("GET", `/api/content/${encodeURIComponent(premiumItem.slug)}`, undefined, a.token);
    check("Free user is denied premium content", freeDetail.status === 403);
    await fixtureDb.query(
      `INSERT INTO entitlements (user_id, key) VALUES ($1, 'premium_content') ON CONFLICT (user_id, key) DO NOTHING`,
      [a.id],
    );
    await fixtureDb.query(
      `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end)
       SELECT $1, id, 'active', now() + interval '30 days' FROM plans WHERE code = 'premium' LIMIT 1
       ON CONFLICT (user_id) DO UPDATE SET status = EXCLUDED.status, current_period_end = EXCLUDED.current_period_end`,
      [a.id],
    );
    const premiumDetail = await request("GET", `/api/content/${encodeURIComponent(premiumItem.slug)}`, undefined, a.token);
    check("Premium fixture can access premium content", premiumDetail.status === 200 && premiumDetail.data?.item?.body !== undefined);
    await fixtureDb.query(`UPDATE subscriptions SET status = 'canceled' WHERE user_id = $1`, [a.id]);
    const canceledDetail = await request("GET", `/api/content/${encodeURIComponent(premiumItem.slug)}`, undefined, a.token);
    check("canceled subscription loses premium access", canceledDetail.status === 403);
    await fixtureDb.query(`UPDATE subscriptions SET status = 'active', current_period_end = now() - interval '1 day' WHERE user_id = $1`, [a.id]);
    const expiredDetail = await request("GET", `/api/content/${encodeURIComponent(premiumItem.slug)}`, undefined, a.token);
    check("expired subscription loses premium access", expiredDetail.status === 403);
  } else {
    check("premium content fixture exists", false, "no premium item returned by QA seed");
  }

  const refresh = await request("POST", "/api/auth/refresh", undefined, a.token);
  const rotatedToken = refresh.data?.token;
  const oldAfterRefresh = await request("GET", "/api/profile", undefined, a.token);
  const newAfterRefresh = await request("GET", "/api/profile", undefined, rotatedToken);
  check("refresh rotates the session token", refresh.status === 200 && Boolean(rotatedToken));
  check("old token is rejected after refresh rotation", oldAfterRefresh.status === 401);
  check("rotated token authenticates the same user", newAfterRefresh.status === 200 && newAfterRefresh.data?.user?.id === a.id);
  a.token = rotatedToken;
  const logout = await request("POST", "/api/auth/logout", undefined, a.token);
  const afterLogout = await request("GET", "/api/profile", undefined, a.token);
  check("logout succeeds", logout.status === 200 && logout.data?.success === true);
  check("logged-out token cannot access protected data", afterLogout.status === 401);
} finally {
  for (const account of accounts) {
    if (!account.token) continue;
    const login = await request("POST", "/api/auth/login", { email: account.email, password: account.password });
    const cleanupToken = login.data?.token;
    if (cleanupToken) await request("DELETE", "/api/account", { confirm: "DELETE", password: account.password }, cleanupToken);
  }
  await fixtureDb.end();
}

console.log(`RESULT ${passed} passed, ${failed} failed`);
if (failed) {
  console.error(JSON.stringify(failures));
  process.exitCode = 1;
}
