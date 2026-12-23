import type Stripe from "stripe";
import { db } from "./db.js";
import { env } from "../config/env.js";
import { stripeId } from "./stripe-ids.js";
import { maybeNotifyOrgSubscriptionPlanUpgrade } from "../services/user-push.js";

/**
 * One place that understands Stripe subscription payloads.
 *
 * Stripe API 2025-03-31 and later moved several fields:
 *  - invoice.subscription      -> invoice.parent.subscription_details.subscription
 *  - invoice.payment_intent    -> invoice.confirmation_secret / invoice.payments
 *  - subscription.current_period_* -> subscription.items.data[].current_period_*
 * Helpers read the current location first and fall back to the old one, because webhook
 * payloads follow the endpoint's API version rather than the SDK's.
 */
export const SUBSCRIPTION_EXPAND = ["latest_invoice.confirmation_secret", "pending_setup_intent"];

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj | undefined => (v && typeof v === "object" ? (v as Obj) : undefined);

const PAID_TIERS = new Set(["growth", "institutional"]);
/** Stripe states where a subscription still exists and can bill the customer. */
export const LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "unpaid", "paused"]);

export function subscriptionIdFromInvoice(invoice: Obj): string | null {
  const details = asObj(asObj(invoice.parent)?.subscription_details);
  return (
    stripeId(details?.subscription as string | { id?: string } | null) ??
    stripeId(invoice.subscription as string | { id?: string } | null)
  );
}

export function orgIdFromInvoice(invoice: Obj): string | null {
  const meta = asObj(asObj(asObj(invoice.parent)?.subscription_details)?.metadata);
  return String(meta?.org_id || "").trim() || null;
}

export function invoiceClientSecret(invoice: unknown): string | null {
  const inv = asObj(invoice);
  if (!inv || inv.status !== "open") return null;
  const secret = asObj(inv.confirmation_secret)?.client_secret ?? asObj(inv.payment_intent)?.client_secret;
  return typeof secret === "string" && secret ? secret : null;
}

export function subscriptionPeriod(subscription: Obj): { start: string | null; end: string | null } {
  const item = asObj((asObj(subscription.items)?.data as unknown[] | undefined)?.[0]);
  const iso = (v: unknown) => (Number(v) > 0 ? new Date(Number(v) * 1000).toISOString() : null);
  return {
    start: iso(item?.current_period_start ?? subscription.current_period_start),
    end: iso(item?.current_period_end ?? subscription.current_period_end),
  };
}

/** The price actually billed decides the plan. Metadata is only a fallback for unknown prices. */
export function tierFromSubscription(subscription: Obj): string {
  const item = asObj((asObj(subscription.items)?.data as unknown[] | undefined)?.[0]);
  const priceId = stripeId(item?.price as string | { id?: string } | null);
  const productId = stripeId(asObj(item?.price)?.product as string | { id?: string } | null);
  if (priceId && priceId === env.STRIPE_PRICE_INSTITUTIONAL) return "institutional";
  if (priceId && priceId === env.STRIPE_PRICE_GROWTH) return "growth";
  if (productId && productId === env.STRIPE_PRODUCT_INSTITUTIONAL) return "institutional";
  if (productId && productId === env.STRIPE_PRODUCT_GROWTH) return "growth";
  const fromMetadata = String(asObj(subscription.metadata)?.tier || "").toLowerCase();
  return PAID_TIERS.has(fromMetadata) ? fromMetadata : "free";
}

/** A trial needs a card on file. Until the card step is finished the plan is not unlocked. */
export function trialAwaitingCard(subscription: Obj): boolean {
  if (subscription.status !== "trialing") return false;
  const setup = subscription.pending_setup_intent;
  if (!setup) return false;
  const status = asObj(setup)?.status;
  return status !== "succeeded" && status !== "processing";
}

export function resolveSubscriptionState(subscription: Obj): {
  tier: string;
  status: string;
  canceledAt: string | null;
} {
  let status = String(subscription.status || "incomplete");
  if (status === "incomplete" && asObj(subscription.latest_invoice)?.status === "paid") status = "active";
  if (trialAwaitingCard(subscription)) status = "incomplete";
  const entitled = status === "active" || status === "trialing";
  // Stripe fills canceled_at as soon as a cancellation is scheduled. Access continues until the
  // subscription really ends, so only record it then.
  const ended = status === "canceled" || status === "incomplete_expired";
  const canceledAt = ended
    ? new Date(Number(subscription.canceled_at) > 0 ? Number(subscription.canceled_at) * 1000 : Date.now()).toISOString()
    : null;
  return { tier: entitled ? tierFromSubscription(subscription) : "free", status, canceledAt };
}

export type SavedSubscription = {
  orgId: string;
  tier: string;
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  subscriptionId: string;
};

export async function upsertOrgSubscriptionFromStripe(
  subscription: Obj,
  fallbackOrgId?: string
): Promise<SavedSubscription> {
  const orgId = String(asObj(subscription.metadata)?.org_id || "") || fallbackOrgId;
  if (!orgId) throw new Error("Missing organization id for subscription");
  const subscriptionId = String(subscription.id || "");
  if (!subscriptionId) throw new Error("Missing subscription id");

  const { tier, status, canceledAt } = resolveSubscriptionState(subscription);
  const period = subscriptionPeriod(subscription);
  const cancelAtPeriodEnd =
    status !== "canceled" && Boolean(subscription.cancel_at_period_end || subscription.cancel_at);
  const customerId = stripeId(subscription.customer as string | { id?: string } | null);

  const prevRes = await db.query(
    `select tier, status from org_subscriptions where stripe_subscription_id = $1 limit 1`,
    [subscriptionId]
  );
  const prev = prevRes.rows[0] as { tier?: string; status?: string } | undefined;

  await db.query(
    `insert into org_subscriptions (org_id, tier, status, stripe_customer_id, stripe_subscription_id,
       current_period_start, current_period_end, cancel_at_period_end, canceled_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     on conflict (stripe_subscription_id) do update set
       tier = excluded.tier,
       status = excluded.status,
       stripe_customer_id = coalesce(excluded.stripe_customer_id, org_subscriptions.stripe_customer_id),
       current_period_start = excluded.current_period_start,
       current_period_end = excluded.current_period_end,
       cancel_at_period_end = excluded.cancel_at_period_end,
       canceled_at = excluded.canceled_at,
       updated_at = now()`,
    [orgId, tier, status, customerId, subscriptionId, period.start, period.end, cancelAtPeriodEnd, canceledAt]
  );

  void maybeNotifyOrgSubscriptionPlanUpgrade({
    orgId,
    stripeSubscriptionId: subscriptionId,
    previousTier: prev?.tier,
    newTier: tier,
    previousStatus: prev?.status,
    newStatus: status,
    currentPeriodEndIso: period.end,
  }).catch((err) => console.warn("[stripe] subscription upgrade notify failed", err));

  return { orgId, tier, status, currentPeriodEnd: period.end, cancelAtPeriodEnd, subscriptionId };
}

/**
 * Subscriptions Stripe is really holding for this customer, newest first. Stripe is asked directly
 * because a missed webhook must never lead to a second paid subscription.
 */
export async function findCustomerSubscriptions(stripe: Stripe, customerId: string, orgId: string) {
  const list = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 20 });
  const mine = list.data.filter((s) => !s.metadata?.org_id || s.metadata.org_id === orgId);
  return {
    live: mine.find((s) => LIVE_SUBSCRIPTION_STATUSES.has(s.status)) ?? null,
    incomplete: mine.filter((s) => s.status === "incomplete"),
  };
}

/** Subscription errors that will never succeed on retry (deleted org, bad data). */
export function isPermanentSyncError(err: unknown): boolean {
  const code = String((err as { code?: string } | null)?.code || "");
  return code === "23503" || code === "22P02" || code === "resource_missing" ||
    (err instanceof Error && err.message.startsWith("Missing "));
}

/** SQL expression: the plan an organization is entitled to right now ('free' when none). */
export function entitledTierSql(orgExpr: string): string {
  return `coalesce((
    select lower(ent.tier) from org_subscriptions ent
    where ent.org_id = ${orgExpr} and ent.status in ('active', 'trialing')
    order by case lower(ent.tier) when 'institutional' then 0 when 'growth' then 1 else 2 end
    limit 1), 'free')`;
}
