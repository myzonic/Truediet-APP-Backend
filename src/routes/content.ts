import { Hono } from "hono";
import { db } from "../db/index.js";
import { content, entitlement, registration, subscription } from "../db/schema.js";
import { parseLimit } from "../lib/validation.js";
import { and, desc, eq, ilike, sql } from "drizzle-orm";
import { getVerifiedAuthUserFromRequest, unverifiedEmailResponse, isUnverifiedUser } from "../lib/session.js";
import { hasPremiumAccess } from "../lib/premiumAccess.js";

type Variables = {
  user: { id: string; name: string; email: string; image?: string | null };
};

export const contentRoutes = new Hono<{ Variables: Variables }>();

// Map a content type to the mobile route that renders it.
const routeForType: Record<string, string> = {
  article: "Article",
  myth: "MythDetail",
  resource: "ResourceDetail",
  webinar: "WebinarDetail",
  class: "WebinarDetail",
  podcast: "PodcastDetail",
  topic: "Topic",
};

type ContentRow = typeof content.$inferSelect;

function summary(row: ContentRow) {
  const base = {
    id: row.id,
    slug: row.slug,
    type: row.type,
    title: row.title,
    subtitle: row.subtitle,
    category: row.category,
    isPremium: row.isPremium,
    durationMinutes: row.durationMinutes ?? undefined,
    publishedAt: row.publishedAt,
    route: routeForType[row.type] || "Article",
  };
  // The public list never includes a premium body; premium content stays
  // behind the gated detail endpoint. Non-premium bodies ride along with the
  // list so the app needs a single request instead of one per item.
  if (row.isPremium) return base;
  return {
    ...base,
    body: row.body ?? undefined,
    mediaUrl: row.mediaUrl ?? undefined,
    listenUrl: row.listenUrl ?? undefined,
    episodeNumber: row.episodeNumber ?? undefined,
    startsAt: row.startsAt ?? undefined,
  };
}

// GET /api/content?type=&q=&limit=  -> public list (no health data)
contentRoutes.get("/", async (c) => {
  const type = c.req.query("type");
  const q = c.req.query("q");
  const limit = parseLimit(c.req.query("limit"));

  const conditions = [];
  if (type) conditions.push(eq(content.type, type));
  if (q) conditions.push(ilike(content.title, `%${q}%`));

  const rows = await db
    .select()
    .from(content)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(content.publishedAt))
    .limit(limit);

  return c.json({ items: rows.map(summary), nextCursor: null });
});

// GET /api/content/:slug -> detail. Premium items require an active
// subscription or an explicit entitlement. The join_url is only released
// to registrants (or staff). Anonymous users see no join URL.
contentRoutes.get("/:slug", async (c) => {
  const slug = c.req.param("slug");
  const [row] = await db.select().from(content).where(eq(content.slug, slug)).limit(1);

  if (!row) {
    return c.json({ error: "not_found", message: "Content not found" }, 404);
  }

  if (row.isPremium) {
    const user = await getVerifiedAuthUserFromRequest(c);
    if (!user) {
      return c.json({ error: "unauthorized", message: "Authentication required" }, 401);
    }
    if (isUnverifiedUser(user)) {
      return unverifiedEmailResponse(c);
    }

    // A premium body is only released when the account actually has access.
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

  // Determine if the requesting user is registered for this content,
  // so we can optionally expose the join_url. Staff always see it.
  let userId: string | undefined;
  const maybeUser = await getVerifiedAuthUserFromRequest(c);
  if (maybeUser) {
    userId = maybeUser.id;
  }

  // Check registration existence and count for this content.
  // We count all registrations for this content (not just this user's)
  // so the UI can display remaining seat availability.
  const allRegRows = await db
    .select({ count: sql<number>`count(*)` })
    .from(registration)
    .where(eq(registration.slug, slug));
  const currentRegistrations = Number(allRegRows[0]?.count ?? 0);

  const isRegistered = userId
    ? (
        await db
          .select({ id: registration.id })
          .from(registration)
          .where(and(eq(registration.userId, userId), eq(registration.slug, slug)))
          .limit(1)
      ).length > 0
    : false;

  const item: Record<string, unknown> = {
    ...summary(row),
    body: row.body,
    mediaUrl: row.mediaUrl ?? undefined,
    listenUrl: row.listenUrl ?? undefined,
    episodeNumber: row.episodeNumber ?? undefined,
    startsAt: row.startsAt ?? undefined,
    relatedIds: [],
    // Expose current registration count for capacity display.
    // Null capacity means unlimited; currentRegistrations may exceed
    // capacity due to registrations before capacity was enforced.
    currentRegistrations,
  };

  // Release join_url only to registrants or staff. Staff authenticate with the
  // DIETITIAN_API_KEY sent as x-dietitian-key, the same credential the messages
  // and diagnostics routes accept.
  const maybeJoinUrl = row.joinUrl ?? null;
  const providedStaffKey = c.req.raw.headers.get("x-dietitian-key");
  const staffKey = (process.env.DIETITIAN_API_KEY || "").trim();
  const isStaff = Boolean(providedStaffKey && staffKey && providedStaffKey === staffKey);
  if (maybeJoinUrl && isRegistered) {
    ;(item as any).joinUrl = maybeJoinUrl;
  } else if (isStaff && maybeJoinUrl) {
    ;(item as any).joinUrl = maybeJoinUrl;
  } else {
    ;(item as any).joinUrl = undefined;
  }

  return c.json({ item });
});
