import { findPremiumPackage } from "./subscriptionPackages.js";

/**
 * Adds calendar months, clamping to the last valid day of the target month.
 * This keeps a 31 January start at 28/29 February instead of drifting into
 * March, and correctly handles leap years and month-end starts.
 */
export function addCalendarMonths(start: Date | string | number, months: number): Date {
  if (!Number.isInteger(months) || months <= 0) {
    throw new Error("months must be a positive integer");
  }
  const from = start instanceof Date ? new Date(start.getTime()) : new Date(start);
  if (Number.isNaN(from.getTime())) throw new Error("invalid start date");

  const day = from.getUTCDate();
  const result = new Date(
    Date.UTC(
      from.getUTCFullYear(),
      from.getUTCMonth() + months,
      1,
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
      from.getUTCMilliseconds()
    )
  );
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

/** Period end for a stable package ID. Services and unknown IDs have no term. */
export function periodEndForPackage(
  start: Date | string | number,
  packageId: unknown
): Date | null {
  const selected = findPremiumPackage(packageId);
  return selected ? addCalendarMonths(start, selected.durationMonths) : null;
}
