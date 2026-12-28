import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import bcrypt from "bcryptjs";
import argon2 from "argon2";

/**
 * Custom authentication password hashing & signed JWT utilities.
 *
 * - New passwords use Argon2id while the release keeps all
 *   existing scrypt/bcrypt hashes verifiable without a data migration.
 * - Verification supports:
 *   1. bcrypt hashes (`$2a$`, `$2b$`, `$2y$`)
 *   2. scrypt hashes (`scrypt:<saltHex>:<keyHex>`)
 *   3. legacy `<saltHex>:<keyHex>` scrypt hashes from the original database
 *   so existing production accounts continue signing in seamlessly without any
 *   database reset.
 * - JWTs are HMAC-SHA256 signed (`header.payload.signature`) with a required
 *   configured secret. Unsigned legacy tokens are deliberately rejected.
 */

const SCRYPT_KEY_LENGTH = 64;

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET || process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  return secret;
}

export function assertJwtSecretConfigured(): void { getJwtSecret(); }

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifyPassword(password: string, hashedPassword: string): Promise<boolean> {
  try {
    if (!hashedPassword) return false;

    if (hashedPassword.startsWith("$argon2id$")) return await argon2.verify(hashedPassword, password);

    // 1. Standard bcrypt hash ($2a$, $2b$, $2y$)
    if (hashedPassword.startsWith("$2a$") || hashedPassword.startsWith("$2b$") || hashedPassword.startsWith("$2y$")) {
      return await bcrypt.compare(password, hashedPassword);
    }

    // 2. scrypt:<salt>:<hash>
    if (hashedPassword.startsWith("scrypt:")) {
      const [, salt, hash] = hashedPassword.split(":");
      if (!salt || !hash) return false;
      const candidate = scryptSync(password, salt, SCRYPT_KEY_LENGTH);
      const expected = Buffer.from(hash, "hex");
      if (candidate.length !== expected.length) return false;
      return timingSafeEqual(candidate, expected);
    }

    // 3. Legacy <salt>:<hash> scrypt format
    if (hashedPassword.includes(":")) {
      const [salt, hash] = hashedPassword.split(":");
      if (!salt || !hash) return false;
      const candidate = scryptSync(password.normalize("NFKC"), salt, SCRYPT_KEY_LENGTH);
      const expected = Buffer.from(hash, "hex");
      if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) {
        return true;
      }
      const candidateRaw = scryptSync(password, salt, SCRYPT_KEY_LENGTH);
      if (candidateRaw.length === expected.length && timingSafeEqual(candidateRaw, expected)) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

export async function createJWT(userId: string, email: string, jti: string): Promise<string> {
  if (!jti) throw new Error("JWT jti is required");
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      userId,
      email,
      jti,
      iat: now,
      exp: now + 60 * 60 * 24 * 7,
    })
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const sig = createHmac("sha256", getJwtSecret()).update(signingInput).digest("base64url");
  return `${signingInput}.${sig}`;
}

export async function verifyJWT(token: string): Promise<{ userId: string; email: string; jti: string; exp: number; iat: number } | null> {
  try {
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length === 3) {
      const [header, payloadB64, sig] = parts;
      const expectedSig = createHmac("sha256", getJwtSecret())
        .update(`${header}.${payloadB64}`)
        .digest("base64url");
      const a = Buffer.from(sig);
      const b = Buffer.from(expectedSig);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return null;
      }
      const parsedHeader = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
      if (parsedHeader.alg !== "HS256" || parsedHeader.typ !== "JWT") return null;
      const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      const now = Math.floor(Date.now() / 1000);
      if (!payload.exp || payload.exp <= now || !payload.userId || !payload.jti || !payload.iat) {
        return null;
      }
      return { userId: String(payload.userId), email: String(payload.email || ""), jti: String(payload.jti), exp: Number(payload.exp), iat: Number(payload.iat) };
    }
    return null;
  } catch {
    return null;
  }
}
