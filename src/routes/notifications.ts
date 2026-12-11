import { Hono } from "hono";
import { db } from "../db/index.js";
import { notification, pushToken } from "../db/schema.js";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { getVerifiedAuthUserFromRequest, unverifiedEmailResponse } from "../lib/session.js";

type Variables = {
  user: { id: string; name: string; email: string; image?: string | null };
};

/**
 * Member notifications inbox + device registration.
 *
 * Mounted at /api so the official endpoints are:
 *   GET  /api/notifications
 *   POST /api/notifications/:id/read
 *   POST /api/notifications/read-all
 *   POST /api/devices
 *
 * Every read and write is scoped to the authenticated member: one member can
 * never see or mark another member's notifications.
 */
export const notificationRoutes = new Hono<{ Variables: Variables }>();

const requireMember = async (c: any, next: any) => {
  const user = await getVerifiedAuthUserFromRequest(c);
  if (!user) {
    return c.json({ error: "unauthorized", message: "Authentication required" }, 401);
  }
  if ((user as any).__unverified) {
    return unverifiedEmailResponse(c);
  }
  c.set("user", { id: user.id, name: user.name, email: user.email, image: user.image });
  await next();
};

// Scope auth to this router's own paths: the router is mounted at /api, and a
// blanket use("*") would also guard unrelated /api routes (plans, saved, ...).
notificationRoutes.use("/notifications", requireMember);
notificationRoutes.use("/notifications/*", requireMember);
notificationRoutes.use("/devices", requireMember);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/notifications -> own inbox (newest first) and the true unread count.
notificationRoutes.get("/notifications", async (c) => {
  const user = c.get("user");
  const items = await db
    .select()
    .from(notification)
    .where(eq(notification.userId, user.id))
    .orderBy(desc(notification.createdAt))
    .limit(50);

  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(notification)
    .where(and(eq(notification.userId, user.id), isNull(notification.readAt)));

  return c.json({ items, unread: Number(row?.count ?? 0) });
});

// POST /api/notifications/:id/read -> mark one notification read (owner only).
notificationRoutes.post("/notifications/:id/read", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  // A malformed id is "not found", not a database error.
  if (!UUID_PATTERN.test(id)) {
    return c.json({ error: "not_found", message: "Notification not found" }, 404);
  }

  const [updated] = await db
    .update(notification)
    .set({ readAt: new Date() })
    .where(and(eq(notification.id, id), eq(notification.userId, user.id)))
    .returning({ id: notification.id });

  if (!updated) {
    return c.json({ error: "not_found", message: "Notification not found" }, 404);
  }
  return c.json({ read: true });
});

// POST /api/notifications/read-all -> clear the unread count for this member.
notificationRoutes.post("/notifications/read-all", async (c) => {
  const user = c.get("user");
  const updated = await db
    .update(notification)
    .set({ readAt: new Date() })
    .where(and(eq(notification.userId, user.id), isNull(notification.readAt)))
    .returning({ id: notification.id });

  return c.json({ read: true, updated: updated.length });
});

/**
 * POST /api/devices { expoPushToken, platform } -> register this device.
 * A push token is globally unique: it can only belong to one account, so a
 * token registered to another member is rejected instead of being reassigned.
 */
notificationRoutes.post("/devices", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const expoPushToken = typeof body?.expoPushToken === "string" ? body.expoPushToken.trim() : "";
  const platform = typeof body?.platform === "string" ? body.platform.trim().toLowerCase().slice(0, 20) : "unknown";
  const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim().slice(0, 200) : null;

  if (!/^Expo(nent)?PushToken\[[^\]]+\]$/.test(expoPushToken)) {
    return c.json({ error: "invalid_request", message: "A valid Expo push token is required" }, 400);
  }
  if (!["ios", "android", "web"].includes(platform)) {
    return c.json({ error: "invalid_request", message: "platform must be ios, android or web" }, 400);
  }

  const existing = await db
    .select({ userId: pushToken.userId })
    .from(pushToken)
    .where(eq(pushToken.token, expoPushToken))
    .limit(1);
  if (existing[0] && existing[0].userId !== user.id) {
    return c.json({ error: "conflict", message: "This device token is registered to another account" }, 409);
  }

  await db
    .insert(pushToken)
    .values({ userId: user.id, token: expoPushToken, platform, deviceId, isActive: true, lastSeenAt: new Date() })
    .onConflictDoUpdate({
      target: pushToken.token,
      set: {
        isActive: true,
        platform,
        deviceId: deviceId ?? undefined,
        lastSeenAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      },
    });

  return c.json({ registered: true }, 201);
});
