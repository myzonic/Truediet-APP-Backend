import { Hono } from "hono";
import { db } from "../db/index.js";
import { entitlement, plan, subscription } from "../db/schema.js";
import { and, eq, or } from "drizzle-orm";
import { getVerifiedAuthUserFromRequest, unverifiedEmailResponse } from "../lib/session.js";
import {
  toPublicPlan,
} from "../lib/subscriptionPackages.js";

type Variables = {
  user: { id: string; name: string; email: string; image?: string | null };
};

export const subscriptionRoutes = new Hono<{ Variables: Variables }>();

// Payments are only functional once the server holds provider credentials.
// Prices are NEVER hardcoded: they come from the `plans` table which is
// populated from provider product IDs supplied by the client.
function paymentsConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY || process.env.PAYMENTS_ENABLED === "true");
}

async function currentUser(c: any) {
  const user = await getVerifiedAuthUserFromRequest(c);
  if ((user as any)?.__unverified) {
    return { __unverified: true };
  }
  return user;
}

async function entitlementsFor(userId: string): Promise<string[]> {
  const rows = await db.select({ key: entitlement.key }).from(entitlement).where(eq(entitlement.userId, userId));
  return rows.map((r) => r.key);
}

type PlanRow = typeof plan.$inferSelect;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const publicPlan = toPublicPlan;

async function findActivePlanByIdentifier(identifier: string): Promise<PlanRow | undefined> {
  const match = UUID_PATTERN.test(identifier)
    ? or(eq(plan.id, identifier), eq(plan.code, identifier))
    : eq(plan.code, identifier);
  const [row] = await db
    .select()
    .from(plan)
    .where(and(eq(plan.active, true), match))
    .limit(1);
  return row;
}

// GET /api/plans -> public catalogue (server-authoritative package terms)
subscriptionRoutes.get("/plans", async (c) => {
  const rows = await db.select().from(plan).where(eq(plan.active, true));
  // A row that drifted from the approved package terms is never served.
  const plans = rows.map(publicPlan).filter((row) => row !== null);
  return c.json({ plans, paymentsConfigured: paymentsConfigured() });
});

// GET /api/plans/:id -> one public plan. `:id` accepts the stable package ID
// (plan code) or the database UUID. Prices are read from the plans table,
// never computed by the client.
subscriptionRoutes.get("/plans/:id", async (c) => {
  const identifier = c.req.param("id");
  const row = await findActivePlanByIdentifier(identifier);
  if (!row) {
    return c.json({ error: "not_found", message: "Plan not found" }, 404);
  }
  const publicRow = publicPlan(row);
  if (!publicRow) {
    return c.json(
      { error: "plan_misconfigured", message: "Plan configuration is not approved" },
      409
    );
  }
  return c.json({ plan: publicRow, paymentsConfigured: paymentsConfigured() });
});

// GET /api/subscription -> current user's access state
subscriptionRoutes.get("/subscription", async (c) => {
  const user = await currentUser(c);
  if (!user) {
    return c.json({ error: "unauthorized", message: "Authentication required" }, 401);
  }
  if ((user as any).__unverified) {
    return unverifiedEmailResponse(c);
  }

  const [sub] = await db.select().from(subscription).where(eq(subscription.userId, user.id)).limit(1);
  const keys = await entitlementsFor(user.id);

  // Expiry is derived from the stored period end; nothing is written here.
  const periodEndMs = sub?.currentPeriodEnd ? new Date(sub.currentPeriodEnd).getTime() : null;
  const isExpired = periodEndMs !== null && periodEndMs <= Date.now();
  const storedStatus = sub?.status || "free";
  const effectiveStatus =
    isExpired && (storedStatus === "active" || storedStatus === "trialing")
      ? "expired"
      : storedStatus;

  let currentPlan = null;
  if (sub?.planId) {
    const [planRow] = await db.select().from(plan).where(eq(plan.id, sub.planId)).limit(1);
    currentPlan = planRow ? publicPlan(planRow) : null;
  }

  return c.json({
    subscription: sub
      ? { ...sub, status: effectiveStatus, storedStatus, isExpired }
      : { status: "free", cancelAtPeriodEnd: false, isExpired: false },
    plan: currentPlan,
    entitlements: keys,
    paymentsConfigured: paymentsConfigured(),
  });
});

// POST /api/subscription/checkout { packageId | planId } -> provider checkout URL
subscriptionRoutes.post("/subscription/checkout", async (c) => {
  const user = await currentUser(c);
  if (!user) {
    return c.json({ error: "unauthorized", message: "Authentication required" }, 401);
  }
  if ((user as any).__unverified) {
    return unverifiedEmailResponse(c);
  }

  const payload = await c.req.json().catch(() => ({}));
  const packageId = typeof payload?.packageId === "string" ? payload.packageId.trim() : "";
  const planId = typeof payload?.planId === "string" ? payload.planId.trim() : "";
  if (!packageId && !planId) {
    return c.json({ error: "invalid_request", message: "packageId or planId is required" }, 400);
  }
  // Two identities in one request must agree; a mismatch is never resolved by
  // silently preferring one of them.
  if (packageId && planId && packageId !== planId) {
    const rowForPlan = await findActivePlanByIdentifier(planId);
    if (!rowForPlan || rowForPlan.code !== packageId) {
      return c.json(
        { error: "invalid_request", message: "packageId and planId do not match" },
        400
      );
    }
  }

  const selected = await findActivePlanByIdentifier(packageId || planId);
  if (!selected) {
    return c.json({ error: "not_found", message: "Plan not found" }, 404);
  }
  const publicRow = publicPlan(selected);
  if (!publicRow) {
    return c.json(
      { error: "plan_misconfigured", message: "Plan configuration is not approved" },
      409
    );
  }

  if (!paymentsConfigured()) {
    return c.json(
      {
        error: "payments_not_configured",
        message: "Payments are not enabled on this server. Configure a provider before checkout.",
        packageId: publicRow.packageId,
        priceCents: publicRow.priceCents,
        durationMonths: publicRow.durationMonths,
      },
      503
    );
  }

  // Provider integration (Stripe / RevenueCat) goes here. The amount is taken
  // from the selected plan's provider product ID, never from the client.
  return c.json(
    {
      error: "not_implemented",
      message: "Checkout session creation is pending provider integration.",
      packageId: publicRow.packageId,
      priceCents: publicRow.priceCents,
      durationMonths: publicRow.durationMonths,
      entitlements: publicRow.entitlements,
    },
    501
  );
});

// POST /api/subscription/portal -> provider billing portal URL
subscriptionRoutes.post("/subscription/portal", async (c) => {
  const user = await currentUser(c);
  if (!user) {
    return c.json({ error: "unauthorized", message: "Authentication required" }, 401);
  }
  if ((user as any).__unverified) {
    return unverifiedEmailResponse(c);
  }

  if (!paymentsConfigured()) {
    return c.json(
      {
        error: "payments_not_configured",
        message: "Payments are not enabled on this server. Configure a provider before opening the billing portal.",
      },
      503
    );
  }

  // Provider integration (e.g. Stripe billing portal) goes here. It needs the
  // provider customer id stored on the member's subscription row; no URL is
  // ever fabricated.
  return c.json(
    {
      error: "not_implemented",
      message: "Billing portal creation is pending provider integration.",
    },
    501
  );
});

// POST /api/subscription/webhook -> provider events (signature-verified)
subscriptionRoutes.post("/subscription/webhook", async (c) => {
  if (!paymentsConfigured()) {
    return c.json({ error: "payments_not_configured" }, 503);
  }
  // Verify provider signature, then upsert subscription/entitlements.
  return c.json({ error: "not_implemented" }, 501);
});
