import { db } from "./db.js";
import { env } from "../config/env.js";
import { getStripe } from "../services/stripe.js";
import { releaseHeldFundsForOrg } from "./org-connect-release.js";

/**
 * After the 7/14 day hold, automatically transfer eligible in-hold balances to
 * orgs with Stripe Connect payouts enabled (same transfer as admin release, scoped to past hold).
 */
export async function runAutoReleaseEligibleConnectHolds(): Promise<{
  orgsAttempted: number;
  transfers: number;
  amount_cents: number;
  errors: string[];
}> {
  const errors: string[] = [];
  if (!env.STRIPE_SECRET_KEY) {
    return { orgsAttempted: 0, transfers: 0, amount_cents: 0, errors };
  }

  const stripe = getStripe();
  const orgRes = await db.query<{ id: string }>(
    `select o.id from organizations o
     where exists (select 1 from payout_batches b where b.org_id = o.id and b.status = 'pending')
        or (o.stripe_account_id is not null and o.payouts_enabled = true and exists (
          select 1 from donations d left join campaigns c on c.id = d.campaign_id
          where d.status = 'succeeded' and now() >= d.payout_release_at and (
            (d.payout_transfer_status = 'in_hold' and coalesce(d.net_amount_cents, 0) > 0
              and coalesce(d.org_id, c.organization_id) = o.id)
            or (d.fund_slice_transfer_status = 'in_hold' and coalesce(d.fund_slice_net_cents, 0) > 0
              and d.fund_code_org_id = o.id))))`
  );

  let transfers = 0;
  let amount_cents = 0;

  for (const row of orgRes.rows) {
    try {
      const result = await releaseHeldFundsForOrg(stripe, row.id, "eligible_only");
      if (result.ok) {
        transfers += 1;
        amount_cents += result.amount_cents;
      } else if (result.statusCode !== 409 && !result.error.includes("No funds on hold")) {
        errors.push(`${row.id}: ${result.error}`);
      }
    } catch (e: unknown) {
      errors.push(`${row.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return {
    orgsAttempted: orgRes.rows.length,
    transfers,
    amount_cents,
    errors,
  };
}
