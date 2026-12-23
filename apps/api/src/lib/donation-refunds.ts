import type Stripe from "stripe";
import type { PoolClient } from "pg";
import { db } from "./db.js";

type ChargeState = { refundedCents: number; dispute: "none" | "open" | "lost" };

/**
 * Bring one donation in line with what Stripe says was refunded or disputed.
 * Safe to repeat: only the difference since the last run is applied.
 */
export async function applyDonationRefundState(
  client: PoolClient,
  paymentIntentId: string,
  state: ChargeState
): Promise<{ changed: boolean; alreadyPaidOut: boolean }> {
  const res = await client.query(
    `select d.id, d.amount, d.refunded_amount, d.status, d.user_id, d.campaign_id, d.net_amount_cents,
            d.fund_slice_net_cents, d.payout_transfer_status, d.fund_slice_transfer_status,
            coalesce(d.org_id, c.organization_id) as org_id
     from donations d left join campaigns c on c.id = d.campaign_id
     where d.stripe_payment_intent_id = $1 for update of d`,
    [paymentIntentId]
  );
  const d = res.rows[0];
  if (!d || (d.status !== "succeeded" && d.status !== "refunded")) return { changed: false, alreadyPaidOut: false };

  const grossCents = Math.round(Number(d.amount) * 100);
  const beforeCents = Math.round(Number(d.refunded_amount || 0) * 100);
  const targetCents = state.dispute === "lost" ? grossCents : Math.min(grossCents, state.refundedCents);
  const deltaCents = Math.max(0, targetCents - beforeCents);
  const paidOut =
    ["released", "transferring"].includes(d.payout_transfer_status) ||
    (Number(d.fund_slice_net_cents || 0) > 0 && ["released", "transferring"].includes(d.fund_slice_transfer_status));
  let changed = false;

  if (deltaCents > 0) {
    changed = true;
    const full = targetCents >= grossCents;
    const keep = full ? 0 : (grossCents - targetCents) / (grossCents - beforeCents);
    await client.query(
      `update donations set
         refunded_amount = $2::numeric / 100,
         refunded_at = now(),
         status = case when $3 then 'refunded' else status end,
         net_amount_cents = case when payout_transfer_status in ('in_hold', 'disputed') then floor(coalesce(net_amount_cents, 0) * $4::numeric)::bigint else net_amount_cents end,
         fund_slice_net_cents = case when fund_slice_transfer_status in ('in_hold', 'disputed') then floor(coalesce(fund_slice_net_cents, 0) * $4::numeric)::bigint else fund_slice_net_cents end,
         payout_transfer_status = case when $3 and payout_transfer_status in ('in_hold', 'disputed') then 'refunded' else payout_transfer_status end,
         fund_slice_transfer_status = case when $3 and fund_slice_transfer_status in ('in_hold', 'disputed') then 'refunded' else fund_slice_transfer_status end
       where id = $1`,
      [d.id, targetCents, full, keep]
    );
    const gone = full ? 1 : 0;
    if (d.campaign_id) {
      await client.query(
        `update campaigns set raised = greatest(0, raised - $2::numeric / 100), donor_count = greatest(0, donor_count - $3::int), updated_at = now() where id = $1`,
        [d.campaign_id, deltaCents, gone]
      );
    }
    if (d.org_id) {
      await client.query(
        `update organizations set raised = greatest(0, raised - $2::numeric / 100), donor_count = greatest(0, donor_count - $3::int) where id = $1`,
        [d.org_id, deltaCents, gone]
      );
    }
    if (d.user_id) {
      await client.query(
        `update donor_stats set total_amount_cents = greatest(0, total_amount_cents - $2::bigint),
                donation_count = greatest(0, donation_count - $3::int) where user_id = $1`,
        [d.user_id, deltaCents, gone]
      );
    }
  }

  // An open dispute pauses the payout; winning it puts the money back on its normal schedule.
  if (state.dispute === "open") {
    const r = await client.query(
      `update donations set
         payout_transfer_status = case when payout_transfer_status = 'in_hold' then 'disputed' else payout_transfer_status end,
         fund_slice_transfer_status = case when fund_slice_transfer_status = 'in_hold' then 'disputed' else fund_slice_transfer_status end
       where id = $1 and status = 'succeeded' and 'in_hold' in (payout_transfer_status, fund_slice_transfer_status)`,
      [d.id]
    );
    changed ||= Boolean(r.rowCount);
  } else if (state.dispute === "none") {
    const r = await client.query(
      `update donations set
         payout_transfer_status = case when payout_transfer_status = 'disputed' then 'in_hold' else payout_transfer_status end,
         fund_slice_transfer_status = case when fund_slice_transfer_status = 'disputed' then 'in_hold' else fund_slice_transfer_status end
       where id = $1 and status = 'succeeded' and 'disputed' in (payout_transfer_status, fund_slice_transfer_status)`,
      [d.id]
    );
    changed ||= Boolean(r.rowCount);
  }
  return { changed, alreadyPaidOut: changed && paidOut };
}

/** Ask Stripe for the current refund and dispute state of a payment, then apply it. */
export async function syncDonationRefundState(
  stripe: Stripe,
  paymentIntentId: string,
  existingClient?: PoolClient
): Promise<{ changed: boolean; alreadyPaidOut: boolean }> {
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
  const charge = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  if (!charge) return { changed: false, alreadyPaidOut: false };

  let dispute: ChargeState["dispute"] = "none";
  if (charge.disputed) {
    const disputes = await stripe.disputes.list({ payment_intent: paymentIntentId, limit: 10 });
    const statuses = disputes.data.map((x) => String(x.status));
    if (statuses.includes("lost")) dispute = "lost";
    else if (statuses.some((s) => !["won", "warning_closed", "prevented"].includes(s))) dispute = "open";
  }
  const state: ChargeState = { refundedCents: Number(charge.amount_refunded || 0), dispute };

  if (existingClient) return applyDonationRefundState(existingClient, paymentIntentId, state);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const out = await applyDonationRefundState(client, paymentIntentId, state);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
