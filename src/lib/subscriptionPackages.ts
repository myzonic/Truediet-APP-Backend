/**
 * Server-authoritative True Diet Premium package catalogue.
 *
 * These are stable package identities. The database `plans.id` column remains a
 * UUID for schema compatibility, but clients select and send the stable
 * `packageId` (the plan `code`). Prices, durations and entitlement mappings are
 * defined here once and seeded into the `plans` table, so no package can
 * accidentally inherit another package's commercial terms.
 */
export const PREMIUM_ENTITLEMENT = "premium_content";

export const PREMIUM_FEATURES = [
  "Everything in Free",
  "Expanded article and resource library",
  "Live and recorded classes",
  "Podcast episodes and notes",
  "Saved-content library",
] as const;

export const PREMIUM_PACKAGES = [
  {
    packageId: "premium",
    label: "Monthly",
    durationMonths: 1,
    interval: "month",
    priceCents: 900,
    entitlements: [PREMIUM_ENTITLEMENT],
  },
  {
    packageId: "premium-6-months",
    label: "6 Months",
    durationMonths: 6,
    interval: "6 months",
    priceCents: 4500,
    entitlements: [PREMIUM_ENTITLEMENT],
  },
  {
    packageId: "premium-12-months",
    label: "12 Months",
    durationMonths: 12,
    interval: "12 months",
    priceCents: 8000,
    entitlements: [PREMIUM_ENTITLEMENT],
  },
] as const;

export type PremiumPackage = (typeof PREMIUM_PACKAGES)[number];

export function findPremiumPackage(packageId: unknown): PremiumPackage | undefined {
  if (typeof packageId !== "string") return undefined;
  return PREMIUM_PACKAGES.find((item) => item.packageId === packageId);
}

export function isPremiumPackageId(packageId: unknown): boolean {
  return Boolean(findPremiumPackage(packageId));
}

/**
 * Fail closed if a stored plan row drifts from the approved package terms.
 * The client can never supply these values.
 */
export function premiumPackageMatchesRow(
  selected: PremiumPackage,
  row: { priceCents?: number | null; interval?: string | null; code?: string | null }
): boolean {
  return (
    row.code === selected.packageId &&
    row.priceCents === selected.priceCents &&
    (row.interval || "").trim().toLowerCase() === selected.interval
  );
}

export type PlanRowLike = {
  id: string;
  code: string;
  name: string;
  interval: string;
  priceCents: number | null;
  currency: string | null;
  features: string[] | null;
};

/**
 * Public shape of one plan row. A premium row that drifted from the approved
 * terms returns null so it is never displayed or sold with wrong values.
 */
export function toPublicPlan(row: PlanRowLike) {
  const selected = findPremiumPackage(row.code);
  if (selected && !premiumPackageMatchesRow(selected, row)) return null;
  return {
    id: row.id,
    packageId: row.code,
    code: row.code,
    name: row.name,
    label: selected?.label ?? row.name,
    interval: row.interval,
    durationMonths: selected?.durationMonths ?? null,
    priceCents: row.priceCents,
    currency: row.currency ?? "USD",
    features: row.features ?? [],
    entitlements: selected ? [...selected.entitlements] : [],
  };
}
