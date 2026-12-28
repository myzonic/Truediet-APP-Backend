import { and, eq, gt } from "drizzle-orm";
import { verifyJWT } from "./password.js";
import { drizzleDB } from "../db/index.js";
import { getUserById } from "../db/queries.js";
import { session } from "../db/schema.js";

export type AuthContext = {
  user: any;
  session: any;
  presentedToken: string;
  kind: "jwt" | "opaque";
};

export function getPresentedToken(c: any): string {
  const header = c.req.header("authorization") || "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim();
  const cookie = c.req.header("cookie") || "";
  const match = cookie.match(/(?:^|;\\s*)truediet_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

/**
 * Resolve credentials to one exact, unexpired PostgreSQL session.
 * Signed JWTs must match both userId and jti. Legacy opaque session tokens
 * remain supported because they are random, high-entropy values stored in
 * the exact session row; unsigned JWT payloads are never accepted.
 */
export async function getAuthContextFromRequest(c: any): Promise<AuthContext | null> {
  const token = getPresentedToken(c);
  if (!token) return null;
  const now = new Date();
  const payload = await verifyJWT(token);

  if (payload) {
    const rows = await drizzleDB.select().from(session).where(and(
      eq(session.userId, payload.userId),
      eq(session.jti, payload.jti),
      gt(session.expiresAt, now),
    )).limit(1);
    const matched = rows[0];
    if (!matched) return null;
    const userRecord = await getUserById(payload.userId);
    return userRecord ? { user: userRecord, session: matched, presentedToken: token, kind: "jwt" } : null;
  }

  // Exact opaque-token lookup is retained for clients already using the
  // database session token. This does not accept a JWT without a valid jti.
  const rows = await drizzleDB.select().from(session).where(and(
    eq(session.token, token),
    gt(session.expiresAt, now),
  )).limit(1);
  const matched = rows[0];
  if (!matched) return null;
  const userRecord = await getUserById(matched.userId);
  return userRecord ? { user: userRecord, session: matched, presentedToken: token, kind: "opaque" } : null;
}

export async function getAuthUserFromRequest(c: any): Promise<any | null> {
  return (await getAuthContextFromRequest(c))?.user || null;
}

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
  return c.json({
    error: "email_not_verified",
    code: "EMAIL_NOT_VERIFIED",
    message: "Please verify your email address before accessing this feature. Check your inbox for the verification link.",
  }, 403);
}
