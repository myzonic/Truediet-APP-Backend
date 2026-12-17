import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PREMIUM_ENTITLEMENT,
  PREMIUM_PACKAGES,
  findPremiumPackage,
  isPremiumPackageId,
  premiumPackageMatchesRow,
  toPublicPlan,
} from "./subscriptionPackages.js";
import { addCalendarMonths, periodEndForPackage } from "./subscriptionPeriod.js";

test("the three premium packages are independent and keep the approved terms", () => {
  assert.equal(PREMIUM_PACKAGES.length, 3);
  const byId = new Map(PREMIUM_PACKAGES.map((item) => [item.packageId, item]));

  assert.deepEqual(
    [...byId.keys()],
    ["premium", "premium-6-months", "premium-12-months"]
  );
  assert.equal(byId.get("premium")!.priceCents, 900);
  assert.equal(byId.get("premium")!.durationMonths, 1);
  assert.equal(byId.get("premium")!.label, "Monthly");
  assert.equal(byId.get("premium-6-months")!.priceCents, 4500);
  assert.equal(byId.get("premium-6-months")!.durationMonths, 6);
  assert.equal(byId.get("premium-6-months")!.label, "6 Months");
  assert.equal(byId.get("premium-12-months")!.priceCents, 8000);
  assert.equal(byId.get("premium-12-months")!.durationMonths, 12);
  assert.equal(byId.get("premium-12-months")!.label, "12 Months");

  // No package may share an identity, price or duration with another.
  for (const field of ["packageId", "priceCents", "durationMonths", "interval", "label"] as const) {
    const values = PREMIUM_PACKAGES.map((item) => String(item[field]));
    assert.equal(new Set(values).size, values.length, `${field} must be unique per package`);
  }
});

test("every premium package maps the same premium entitlement independently", () => {
  for (const item of PREMIUM_PACKAGES) {
    assert.deepEqual([...item.entitlements], [PREMIUM_ENTITLEMENT]);
    assert.ok(item.entitlements.includes("premium_content"));
  }
});

test("unknown or malformed package IDs are rejected", () => {
  for (const value of [undefined, null, "", "premium-yearly", "PREMIUM", 900, {}]) {
    assert.equal(findPremiumPackage(value), undefined);
    assert.equal(isPremiumPackageId(value), false);
  }
  assert.equal(isPremiumPackageId("premium-6-months"), true);
});

test("a stored plan row must match its package identity, price and interval", () => {
  const monthly = findPremiumPackage("premium")!;
  assert.equal(
    premiumPackageMatchesRow(monthly, { code: "premium", priceCents: 900, interval: "month" }),
    true
  );
  // Cross-package leakage is rejected in every direction.
  assert.equal(
    premiumPackageMatchesRow(monthly, { code: "premium", priceCents: 4500, interval: "month" }),
    false
  );
  assert.equal(
    premiumPackageMatchesRow(monthly, { code: "premium", priceCents: 900, interval: "6 months" }),
    false
  );
  assert.equal(
    premiumPackageMatchesRow(monthly, { code: "premium-6-months", priceCents: 900, interval: "month" }),
    false
  );
});

test("the public plan shape keeps each package independent", () => {
  const base = { name: "True Diet Premium", currency: "USD", features: ["Everything in Free"] };
  const monthly = toPublicPlan({ ...base, id: "uuid-1", code: "premium", interval: "month", priceCents: 900 });
  const six = toPublicPlan({ ...base, id: "uuid-6", code: "premium-6-months", interval: "6 months", priceCents: 4500 });
  const twelve = toPublicPlan({ ...base, id: "uuid-12", code: "premium-12-months", interval: "12 months", priceCents: 8000 });

  assert.equal(monthly?.packageId, "premium");
  assert.equal(monthly?.label, "Monthly");
  assert.equal(monthly?.priceCents, 900);
  assert.equal(monthly?.durationMonths, 1);
  assert.equal(six?.packageId, "premium-6-months");
  assert.equal(six?.label, "6 Months");
  assert.equal(six?.priceCents, 4500);
  assert.equal(six?.durationMonths, 6);
  assert.equal(twelve?.packageId, "premium-12-months");
  assert.equal(twelve?.label, "12 Months");
  assert.equal(twelve?.priceCents, 8000);
  assert.equal(twelve?.durationMonths, 12);
  for (const row of [monthly, six, twelve]) {
    assert.deepEqual(row?.entitlements, [PREMIUM_ENTITLEMENT]);
  }

  // A drifted row is never exposed with the wrong commercial terms.
  assert.equal(
    toPublicPlan({ ...base, id: "uuid-6", code: "premium-6-months", interval: "month", priceCents: 4500 }),
    null
  );
  assert.equal(
    toPublicPlan({ ...base, id: "uuid-6", code: "premium-6-months", interval: "6 months", priceCents: 900 }),
    null
  );

  // Services keep their own identity and carry no premium entitlement.
  const service = toPublicPlan({ ...base, id: "uuid-s", code: "foundations", name: "Nutrition Foundations", interval: "", priceCents: null });
  assert.equal(service?.packageId, "foundations");
  assert.equal(service?.durationMonths, null);
  assert.deepEqual(service?.entitlements, []);
});

test("calendar-month expiry handles month ends and leap years", () => {
  assert.equal(
    addCalendarMonths("2026-01-31T10:15:00.000Z", 1).toISOString(),
    "2026-02-28T10:15:00.000Z"
  );
  assert.equal(
    addCalendarMonths("2024-01-31T10:15:00.000Z", 1).toISOString(),
    "2024-02-29T10:15:00.000Z"
  );
  assert.equal(
    addCalendarMonths("2025-08-31T00:00:00.000Z", 6).toISOString(),
    "2026-02-28T00:00:00.000Z"
  );
  assert.equal(
    addCalendarMonths("2024-02-29T08:00:00.000Z", 12).toISOString(),
    "2025-02-28T08:00:00.000Z"
  );
  assert.equal(
    addCalendarMonths("2026-12-15T12:00:00.000Z", 12).toISOString(),
    "2027-12-15T12:00:00.000Z"
  );
  assert.throws(() => addCalendarMonths("2026-01-01T00:00:00.000Z", 0));
  assert.throws(() => addCalendarMonths("not-a-date", 1));
});

test("period end is derived from the selected package, never a fixed day count", () => {
  const start = "2026-01-31T09:00:00.000Z";
  assert.equal(periodEndForPackage(start, "premium")!.toISOString(), "2026-02-28T09:00:00.000Z");
  assert.equal(periodEndForPackage(start, "premium-6-months")!.toISOString(), "2026-07-31T09:00:00.000Z");
  assert.equal(periodEndForPackage(start, "premium-12-months")!.toISOString(), "2027-01-31T09:00:00.000Z");
  assert.equal(periodEndForPackage(start, "foundations"), null);
  assert.equal(periodEndForPackage(start, "unknown"), null);
});
