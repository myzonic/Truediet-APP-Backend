/**
 * Server-authoritative Premium access rule.
 *
 * An explicit entitlement is valid only when there is no subscription row
 * (for example, a manually granted staff entitlement). Once a subscription
 * exists, its status and period end control access so stale entitlements do
 * not survive expiry or cancellation.
 */
export function hasPremiumAccess(input: {
  entitled: boolean;
  status?: string | null;
  currentPeriodEnd?: Date | string | null;
  now?: Date;
}): boolean {
  const now = input.now ?? new Date();
  const periodEnd = input.currentPeriodEnd ? new Date(input.currentPeriodEnd).getTime() : null;
  const periodIsValid = periodEnd === null || (!Number.isNaN(periodEnd) && periodEnd > now.getTime());

  if ((input.status === 'active' || input.status === 'trialing') && periodIsValid) return true;
  if (input.status == null && input.entitled) return true;
  return false;
}
