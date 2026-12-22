import { Hono } from "hono";
import { db } from "../db/index.js";
import { content, entitlement, registration, subscription } from "../db/schema.js";
import { and, desc, eq, sql } from "drizzle-orm";
import { getVerifiedAuthUserFromRequest, unverifiedEmailResponse } from "../lib/session.js";
import { hasPremiumAccess } from "../lib/premiumAccess.js";

type Variables = {
  user: { id: string; name: string; email: string; image?: string | null };
  session: { id: string; userId: string; token: string; expiresAt: Date };
};

export const registrationRoutes = new Hono<{ Variables: Variables }>();

registrationRoutes.use("*", async (c, next) => {
  const user = await getVerifiedAuthUserFromRequest(c);
  if (!user) {
    return c.json({ error: "unauthorized", message: "Authentication required" }, 401);
  }
  if ((user as any).__unverified) {
    return unverifiedEmailResponse(c);
  }
  c.set("user", { id: user.id, name: user.name, email: user.email, image: user.image });
  c.set("session", { id: "", userId: user.id, token: "", expiresAt: new Date() });
  await next();
});

// GET /api/registrations -> the caller's webinar/class registrations
registrationRoutes.get("/", async (c) => {
  const user = c.get("user") as { id: string };
  const rows = await db
    .select()
    .from(registration)
    .where(eq(registration.userId, user.id))
    .orderBy(desc(registration.registeredAt));

  return c.json({ registrations: rows });
});

// POST /api/registrations { title, slug, kind? } -> register the caller
registrationRoutes.post("/", async (c) => {
  const user = c.get("user") as { id: string };
  const body = await c.req.json().catch(() => null);

  if (!body || typeof body !== "object") {
    return c.json({ error: "invalid_request", message: "A JSON body is required" }, 400);
  }

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
  const slug = typeof body.slug === "string" ? body.slug.trim().slice(0, 200) : "";
  if (!title || !slug) {
    return c.json({ error: "invalid_request", message: "title and slug are required" }, 400);
  }

  const kind = body.kind === "class" ? "class" : "webinar";

  // Screen 26: a premium webinar/class must be gated before registration, not
  // just when its detail body is opened. Keep the existing registration API
  // contract and reuse the same entitlement rule as the content detail route.
  const [contentRow] = await db
    .select()
    .from(content)
    .where(eq(content.slug, slug))
    .limit(1);

  if (contentRow?.isPremium) {
    const [entitled] = await db
      .select({ key: entitlement.key })
      .from(entitlement)
      .where(and(eq(entitlement.userId, user.id), eq(entitlement.key, "premium_content")))
      .limit(1);

    const [sub] = await db
      .select({ status: subscription.status, currentPeriodEnd: subscription.currentPeriodEnd })
      .from(subscription)
      .where(eq(subscription.userId, user.id))
      .limit(1);

    const hasAccess = hasPremiumAccess({
      entitled: Boolean(entitled),
      status: sub?.status,
      currentPeriodEnd: sub?.currentPeriodEnd,
    });

    if (!hasAccess) {
      return c.json(
        { error: "payment_required", message: "This content requires an active True Diet membership." },
        403
      );
    }
  }

  // Atomic capacity enforcement: use a transaction with SELECT FOR UPDATE on
  // the content row to prevent race conditions where two concurrent requests
  // both pass the capacity check and over-subscribe.
  const capacityResult = await db.transaction(async (trx) => {
    // Lock the content row to prevent concurrent capacity races.
    const [lockedContent] = await trx
      .select()
      .from(content)
      .where(eq(content.slug, slug))
      .limit(1)
      .for("update");

    // If capacity is null, treat as unlimited.
    const cap = lockedContent?.capacity ?? null;
    if (cap === null) {
      // Unlimited capacity - proceed to register.
      // Now check if user is already registered (idempotency).
      const existingReg = await trx
        .select()
        .from(registration)
        .where(and(eq(registration.userId, user.id), eq(registration.slug, slug)))
        .limit(1);

      if (existingReg.length > 0) {
        // User already registered - return existing without consuming another seat.
        return { kind: "already_registered", registration: existingReg[0], joinUrl: lockedContent?.joinUrl ?? null };
      }

      // Proceed with registration.
      const [created] = await trx
        .insert(registration)
        .values({ userId: user.id, title, slug, kind, contentId: lockedContent?.id })
        .onConflictDoNothing()
        .returning();

      return { kind: "registered", registration: created, cap, joinUrl: lockedContent?.joinUrl ?? null };
    }

    // Capacity is set (non-null). Count current registrations for this content
    // inside the transaction, under the row lock.
    const [row] = await trx
      .select({ count: sql<number>`count(*)` })
      .from(registration)
      .where(eq(registration.contentId, lockedContent?.id));

    const currentCount = Number(row?.count ?? 0);

    if (currentCount >= cap) {
      // At capacity - return 49 without inserting.
      return { kind: "full", cap };
    }

    // Check if user is already registered (idempotency within the lock).
    const existingReg = await trx
      .select()
      .from(registration)
      .where(and(eq(registration.userId, user.id), eq(registration.slug, slug)))
      .limit(1);

    if (existingReg.length > 0) {
      // User already registered - return existing without consuming another seat.
      return { kind: "already_registered", registration: existingReg[0], cap, joinUrl: lockedContent?.joinUrl ?? null };
    }

    // Proceed with registration.
    const [created] = await trx
      .insert(registration)
      .values({ userId: user.id, title, slug, kind, contentId: lockedContent?.id })
      .onConflictDoNothing()
      .returning();

    return { kind: "registered", registration: created, cap, joinUrl: lockedContent?.joinUrl ?? null };
  });

  if (capacityResult.kind === "full") {
    return c.json(
      { error: "capacity_full", message: "This webinar is at full capacity." },
      409
    );
  }

  if (capacityResult.kind === "already_registered" || capacityResult.kind === "registered") {
    const reg = capacityResult.registration;
    if (reg) {
      // Return the join URL only to the newly registered or already-registered user;
      // it is released per the content detail route policy (registrants only).
      return c.json({ registration: reg, joinUrl: capacityResult.joinUrl ?? null }, 201);
    }
    // Fallback if registration is null somehow.
    return c.json({ error: "registration_failed" }, 500);
  }

  // Should not reach here, but safety net.
  return c.json({ error: "unexpected_error" }, 500);
});

// DELETE /api/registrations/:slug -> remove a registration
registrationRoutes.delete("/:slug", async (c) => {
  const user = c.get("user") as { id: string };
  const slug = c.req.param("slug");

  const deleted = await db
    .delete(registration)
    .where(and(eq(registration.userId, user.id), eq(registration.slug, slug)))
    .returning();

  if (!deleted.length) {
    return c.json({ error: "not_found", message: "Registration not found" }, 404);
  }
  return c.json({ deleted: true });
});
