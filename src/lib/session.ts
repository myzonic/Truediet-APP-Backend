import { and, eq, gte } from "drizzle-orm";
import { verifyJWT } from "./password.js";
import { drizzleDB } from "../db/index.js";
import { getUserById } from "../db/queries.js";
import { session } from "../db/schema.js";

/**
 * Resolves the current member from:
 * 1. `Authorization: Bearer <JWT or sessionToken>` header (mobile & web API)
 * 2. `truediet_session` HTTP-only cookie (browser / web fallback)
 *
 * Shared by every protected API route so all endpoints validate sessions the
 * same way (missing / invalid / expired token -> null).
 */
export async function getAuthUserFromRequest(c: any): Promise<any | null> {
  const authHeader = c.req.header("authorization") || "";
  let token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  if (!token) {
    const cookieHeader = c.req.header("cookie") || "";
    const match = cookieHeader.match(/(?:^|;\s*)truediet_session=([^;]+)/);
    if (match) {
      token = decodeURIComponent(match[1]);
    }
  }

  if (!token) return null;

  // 1. Signed JWT
  const payload = await verifyJWT(token);
  if (payload?.userId) {
    // A signed JWT is only honoured while the account still has a live
    // session: logout-all and account deletion must revoke access immediately
    // instead of waiting for the JWT to expire.
    const [live] = await drizzleDB
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.userId, payload.userId), gte(session.expiresAt, new Date())))
      .limit(1);
    if (!live) return null;
    const userRecord = await getUserById(payload.userId);
    if (userRecord) return userRecord;
  }

  // 2. Opaque session token stored in the PostgreSQL `session` table
  try {
    const rows = await drizzleDB
      .select()
      .from(session)
      .where(eq(session.token, token))
      .limit(1);
    const s = rows[0];
    if (s && s.expiresAt && new Date(s.expiresAt) > new Date()) {
      const userRecord = await getUserById(s.userId);
      if (userRecord) return userRecord;
    }
  } catch {
    // ignore DB lookup failure
  }

  return null;
}

/**
 * Resolves the current member and enforces email verification for
 * email/password accounts. Google-linked accounts are marked verified by the
 * OAuth callback, so this blocks only unverified accounts.
 *
 * Returns a sentinel when an otherwise valid session belongs to an unverified
 * account so callers can send a distinct 403 instead of treating it as a
 * missing session.
 */
export async function getVerifiedAuthUserFromRequest(c: any): Promise<any | null> {
  const user = await getAuthUserFromRequest(c);
  if (!user) return null;
  if (user.emailVerified === false) return { __unverified: true, id: user.id, email: user.email };
  return user;
}

export function isUnverifiedUser(user: any): boolean {
  return Boolean(user && user.__unverified === true);
}

export function unverifiedEmailResponse(c: any) {
  return c.json(
    {
      error: "email_not_verified",
      code: "EMAIL_NOT_VERIFIED",
      message: "Please verify your email address before accessing this feature. Check your inbox for the verification link.",
    },
    403
  );
}
