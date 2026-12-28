import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import bcrypt from "bcryptjs";

/**
 * Custom authentication password hashing & signed JWT utilities.
 * Existing bcrypt and legacy scrypt password hashes remain supported.
 * JWTs require a configured high-entropy secret and a valid HS256 signature.
 * Unsigned legacy payloads are deliberately rejected.
 */

const SCRYPT_KEY_LENGTH = 64;
const BCRYPT_ROUNDS = 12;

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET || process.env.AUTH_SECRET || process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("A JWT signing secret of at least 32 characters must be configured");
  }
  return secret;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hashedPassword: string): Promise<boolean> {
  try {
    if (!hashedPassword) return false;

    if (hashedPassword.startsWith("$2a$") || hashedPassword.startsWith("$2b$") || hashedPassword.startsWith("$2y$")) {
      return await bcrypt.compare(password, hashedPassword);
    }

    if (hashedPassword.startsWith("scrypt:")) {
      const [, salt, hash] = hashedPassword.split(":");
      if (!salt || !hash) return false;
      const candidate = scryptSync(password, salt, SCRYPT_KEY_LENGTH);
      const expected = Buffer.from(hash, "hex");
      if (candidate.length !== expected.length) return false;
      return timingSafeEqual(candidate, expected);
    }

    if (hashedPassword.includes(":")) {
      const [salt, hash] = hashedPassword.split(":");
      if (!salt || !hash) return false;
      const candidate = scryptSync(password.normalize("NFKC"), salt, SCRYPT_KEY_LENGTH);
      const expected = Buffer.from(hash, "hex");
      if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return true;
      const candidateRaw = scryptSync(password, salt, SCRYPT_KEY_LENGTH);
      if (candidateRaw.length === expected.length && timingSafeEqual(candidateRaw, expected)) return true;
    }

    return false;
  } catch {
    return false;
  }
}

export async function createJWT(userId: string, email: string, jti: string): Promise<string> {
  if (!jti || typeof jti !== "string") throw new Error("JWT jti is required");
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    userId,
    email,
    jti,
    iat: now,
    exp: now + 60 * 60 * 24 * 7,
  })).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", getJwtSecret()).update(signingInput).digest("base64url");
  return `${signingInput}.${signature}`;
}

export async function verifyJWT(token: string): Promise<{ userId: string; email: string; jti: string; exp: number; iat: number } | null> {
  try {
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) return null;

    const [headerB64, payloadB64, signature] = parts;
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;

    const expected = createHmac("sha256", getJwtSecret())
      .update(`${headerB64}.${payloadB64}`)
      .digest();
    const supplied = Buffer.from(signature, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;

    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof payload.userId !== "string" || !payload.userId ||
      typeof payload.jti !== "string" || !payload.jti ||
      typeof payload.iat !== "number" || !Number.isFinite(payload.iat) ||
      typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= now
    ) return null;

    return { userId: payload.userId, email: typeof payload.email === "string" ? payload.email : "", jti: payload.jti, exp: payload.exp, iat: payload.iat };
  } catch {
    return null;
  }
}
