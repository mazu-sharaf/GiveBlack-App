import { db } from "./db.js";
import { env } from "../config/env.js";

const PAID_TRIAL_TIERS = new Set(["growth", "institutional"]);

export function isPaidTrialTier(tier: string): boolean {
  return PAID_TRIAL_TIERS.has(tier);
}

/** Configured trial length for paid plans (0 = disabled). */
export function subscriptionTrialDaysConfigured(): number {
  const days = env.STRIPE_GROWTH_TRIAL_DAYS;
  return days > 0 ? days : 0;
}

/** @deprecated Use subscriptionTrialDaysConfigured */
export const growthTrialDaysConfigured = subscriptionTrialDaysConfigured;

/** First-time orgs only — no prior Stripe subscription on record. */
export async function isSubscriptionTrialEligible(orgId: string): Promise<boolean> {
  if (subscriptionTrialDaysConfigured() <= 0) return false;
  const prior = await db.query(
    `select 1 from org_subscriptions where org_id = $1 and stripe_subscription_id is not null
       and status not in ('incomplete', 'incomplete_expired')
     limit 1`,
    [orgId]
  );
  return !(prior.rowCount && prior.rowCount > 0);
}

/** @deprecated Use isSubscriptionTrialEligible */
export const isGrowthTrialEligible = isSubscriptionTrialEligible;

/** Returns trial days for Stripe when org is eligible for Growth or Institutional. */
export async function resolveSubscriptionTrialPeriodDays(
  orgId: string,
  tier: string
): Promise<number | undefined> {
  if (!isPaidTrialTier(tier)) return undefined;
  if (!(await isSubscriptionTrialEligible(orgId))) return undefined;
  return subscriptionTrialDaysConfigured();
}

/** @deprecated Use resolveSubscriptionTrialPeriodDays */
export const resolveGrowthTrialPeriodDays = resolveSubscriptionTrialPeriodDays;
