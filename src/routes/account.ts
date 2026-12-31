import { Hono } from "hono";
import { db } from "../db/index.js";
import { getVerifiedAuthUserFromRequest, unverifiedEmailResponse } from "../lib/session.js";
import {
  user,
  profile,
  savedItem,
  content,
  messageThread,
  message,
  subscription,
  entitlement,
  preference,
  mealLog,
  hungerCheckin,
  appointment,
  registration,
  weightEntry,
  pushToken,
  resourceProgress,
  verification,
} from "../db/schema.js";
import { eq, inArray } from "drizzle-orm";
import { verifyPassword } from "../lib/password.js";

type Variables = {
  user: { id: string; name: string; email: string; image?: string | null };
  session: { id: string; userId: string; token: string; expiresAt: Date };
};

export const accountRoutes = new Hono<{ Variables: Variables }>();

// Middleware: Authenticate request using the custom bearer-JWT session
accountRoutes.use("*", async (c, next) => {
  const user = await getVerifiedAuthUserFromRequest(c);
  if (!user) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  if ((user as any).__unverified) {
    return unverifiedEmailResponse(c);
  }

  c.set("user", { id: user.id, name: user.name, email: user.email, image: user.image });
  c.set("session", { id: "", userId: user.id, token: "", expiresAt: new Date() });
  await next();
});

// GET /api/account/export -> full machine-readable copy of the user's data
accountRoutes.get("/export", async (c) => {
  const authUser = c.get("user") as { id: string };
  const userId = authUser.id;

  const [accountRow] = await db.select().from(user).where(eq(user.id, userId));
  const [profileRow] = await db.select().from(profile).where(eq(profile.userId, userId));
  const [subscriptionRow] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.userId, userId));
  const [preferenceRow] = await db
    .select()
    .from(preference)
    .where(eq(preference.userId, userId));
  const emailVerificationRows = accountRow
    ? await db
        .select({ expiresAt: verification.expiresAt, createdAt: verification.createdAt })
        .from(verification)
        .where(eq(verification.identifier, `email_verification:${accountRow.email.toLowerCase()}`))
    : [];

  const savedRows = await db
    .select({
      savedAt: savedItem.createdAt,
      title: content.title,
      slug: content.slug,
      type: content.type,
    })
    .from(savedItem)
    .innerJoin(content, eq(savedItem.contentId, content.id))
    .where(eq(savedItem.userId, userId));

  const entitlementRows = await db
    .select()
    .from(entitlement)
    .where(eq(entitlement.userId, userId));

  const threadRows = await db
    .select()
    .from(messageThread)
    .where(eq(messageThread.userId, userId));
  const threadIds = threadRows.map((t) => t.id);
  const messageRows = threadIds.length
    ? await db.select().from(message).where(inArray(message.threadId, threadIds))
    : [];

  const mealRows = await db
    .select()
    .from(mealLog)
    .where(eq(mealLog.userId, userId));

  const checkinRows = await db
    .select()
    .from(hungerCheckin)
    .where(eq(hungerCheckin.userId, userId));

  const weightRows = await db
    .select()
    .from(weightEntry)
    .where(eq(weightEntry.userId, userId));

  const appointmentRows = await db
    .select()
    .from(appointment)
    .where(eq(appointment.userId, userId));

  const resourceProgressRows = await db
    .select()
    .from(resourceProgress)
    .where(eq(resourceProgress.userId, userId));

  const pushTokenRows = await db
    .select({
      id: pushToken.id,
      platform: pushToken.platform,
      deviceId: pushToken.deviceId,
      isActive: pushToken.isActive,
      lastSeenAt: pushToken.lastSeenAt,
      lastSuccessAt: pushToken.lastSuccessAt,
      createdAt: pushToken.createdAt,
      updatedAt: pushToken.updatedAt,
    })
    .from(pushToken)
    .where(eq(pushToken.userId, userId));

  const registrationRows = await db
    .select()
    .from(registration)
    .where(eq(registration.userId, userId));

  return c.json({
    exportedAt: new Date().toISOString(),
    account: accountRow
      ? {
          id: accountRow.id,
          name: accountRow.name,
          email: accountRow.email,
          emailVerified: accountRow.emailVerified,
          createdAt: accountRow.createdAt,
        }
      : null,
    // Verification values are credentials and are never exported. This
    // metadata lets a user understand whether a pending verification exists
    // without exposing a reusable link or token.
    emailVerification: {
      verified: Boolean(accountRow?.emailVerified),
      pending: emailVerificationRows.map((row) => ({
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
      })),
    },
    profile: profileRow || null,
    savedContent: savedRows,
    messages: messageRows.map((m) => ({
      threadId: m.threadId,
      authorType: m.authorType,
      body: m.body,
      createdAt: m.createdAt,
    })),
    mealLogs: mealRows.map((m) => ({
      id: m.id,
      mealType: m.mealType,
      description: m.description,
      notes: m.notes,
      source: m.source,
      loggedAt: m.loggedAt,
      createdAt: m.createdAt,
    })),
    hungerCheckins: checkinRows.map((c2) => ({
      id: c2.id,
      mealLogId: c2.mealLogId,
      hungerBefore: c2.hungerBefore,
      fullnessAfter: c2.fullnessAfter,
      note: c2.note,
      createdAt: c2.createdAt,
    })),
    weightEntries: weightRows.map((w) => ({
      id: w.id,
      weight: w.weight,
      recordedAt: w.recordedAt,
      createdAt: w.createdAt,
    })),
    appointments: appointmentRows.map((a) => ({
      id: a.id,
      slot: a.slot,
      visitType: a.visitType,
      bookingId: a.bookingId,
      bookingUid: a.bookingUid,
      meetingUrl: a.meetingUrl,
      status: a.status,
      isoStart: a.isoStart,
      createdAt: a.createdAt,
    })),
    resourceProgress: resourceProgressRows.map((r) => ({
      id: r.id,
      slug: r.slug,
      title: r.title,
      type: r.type,
      progress: r.progress,
      lastViewedAt: r.lastViewedAt,
      completedAt: r.completedAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })),
    // Device push tokens are credentials and are intentionally excluded. The
    // export contains only non-secret device registration metadata.
    pushTokenRegistrations: pushTokenRows,
    registrations: registrationRows.map((r) => ({
      id: r.id,
      title: r.title,
      slug: r.slug,
      kind: r.kind,
      registeredAt: r.registeredAt,
    })),
    subscription: subscriptionRow || null,
    entitlements: entitlementRows.map((e) => e.key),
    preferences: preferenceRow || null,
  });
});

// DELETE /api/account { confirm, password? } -> permanently delete account and
// all owned data (cascade). Requires the explicit confirmation string and, for
// password accounts, fresh re-authentication with the current password.
accountRoutes.delete("/", async (c) => {
  const authUser = c.get("user") as { id: string };
  const body = await c.req.json().catch(() => ({}));

  if (body?.confirm !== "DELETE") {
    return c.json(
      { error: "invalid_request", message: 'Send { confirm: "DELETE" } to delete the account' },
      400
    );
  }

  const [row] = await db.select().from(user).where(eq(user.id, authUser.id)).limit(1);
  if (!row) {
    return c.json({ error: "not_found", message: "Account not found" }, 404);
  }

  // Re-authentication: a password account must prove the password again.
  if (row.password) {
    const password = typeof body?.password === "string" ? body.password : "";
    const valid = password && (await verifyPassword(password, row.password));
    if (!valid) {
      return c.json(
        { error: "invalid_credentials", message: "Your current password is required to delete the account" },
        400
      );
    }
  }

  // Every app table references user.id with ON DELETE cascade,
  // so removing the user row removes the profile, saved items,
  // threads/messages, subscription, entitlements and preferences.
  await db.delete(user).where(eq(user.id, authUser.id));

  return c.json({ deleted: true }, 202);
});
