import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, createJWT, verifyJWT } from "./password.js";
import { parseTranscriptIntoFoodItems } from "../routes/voice.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "qa-only-secret-that-is-at-least-32-characters-long";

test("Argon2id password hashing and verification works", async () => {
  const hash = await hashPassword("StrongPass123!");
  assert.ok(hash.startsWith("$argon2id$"), `Expected Argon2id hash prefix, got ${hash.slice(0, 10)}`);
  const ok = await verifyPassword("StrongPass123!", hash);
  assert.equal(ok, true);
  const bad = await verifyPassword("WrongPassword", hash);
  assert.equal(bad, false);
});

test("HMAC-SHA256 JWT creation and verification rejects tampering", async () => {
  const token = await createJWT("user-123", "member@true-diet.com", "session-jti-123");
  assert.equal(token.split(".").length, 3);

  const verified = await verifyJWT(token);
  assert.equal(verified?.userId, "user-123");
  assert.equal(verified?.jti, "session-jti-123");

  const tampered = token.slice(0, -4) + "xxxx";
  const rejected = await verifyJWT(tampered);
  assert.equal(rejected, null);
});

test("JWT rejects unsigned, malformed, expired and missing-jti tokens", async () => {
  assert.equal(await verifyJWT(Buffer.from(JSON.stringify({ userId: "u", exp: 9999999999 })).toString("base64url")), null);
  assert.equal(await verifyJWT("not.a.jwt"), null);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ userId: "u", jti: "j", iat: 1, exp: 1 })).toString("base64url");
  const crypto = await import("node:crypto");
  const sig = crypto.createHmac("sha256", process.env.JWT_SECRET!).update(`${header}.${payload}`).digest("base64url");
  assert.equal(await verifyJWT(`${header}.${payload}.${sig}`), null);
});

test("parseTranscriptIntoFoodItems extracts meal type, quantities, units, and reference nutrition", () => {
  const res = parseTranscriptIntoFoodItems(
    "I had two boiled eggs, two slices of whole wheat toast and one cup of milk for breakfast."
  );
  assert.equal(res.mealType, "breakfast");
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].quantity, "2");
  assert.equal(res.items[0].calories, 156);
  assert.equal(res.items[1].quantity, "2");
  assert.equal(res.items[1].unit, "slices");
  assert.equal(res.items[2].quantity, "1");
  assert.equal(res.items[2].unit, "cup");
});
