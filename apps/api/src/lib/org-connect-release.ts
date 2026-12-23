import { createHash } from "node:crypto";
import type Stripe from "stripe";
import type { PoolClient } from "pg";
import { db } from "./db.js";
import { syncDonationRefundState } from "./donation-refunds.js";

export type ConnectReleaseMode = "all_in_hold" | "eligible_only";

export type ConnectReleaseResult =
  | { ok: true; transfer_id: string; amount_cents: number; donation_count: number }
  | { ok: false; error: string; statusCode: number };

type Batch = {
  id: string;
  org_id: string;
  stripe_account_id: string;
  amount_cents: string | number;
  donation_count: number;
  release_mode: string;
  created_at: string | Date;
};

const fail = (error: string, statusCode: number): ConnectReleaseResult => ({ ok: false, error, statusCode });

async function inTx<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    const out = await fn();
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  }
}

/** Stripe definitely did not move money for these; anything else is treated as "unknown". */
function isDefiniteStripeRejection(err: unknown): boolean {
  const type = String((err as { type?: string } | null)?.type || "");
  return ["StripeInvalidRequestError", "StripePermissionError", "StripeAuthenticationError", "StripeRateLimitError"].includes(type);
}

/**
 * Pay one organization the donations GiveBlack is holding for it.
 *
 * Donations are first reserved in a saved payout batch, then Stripe is called with that batch's
 * idempotency key, then the batch is marked paid. If anything stops half way, the next run resumes
 * the same batch, so the same donations can never be transferred twice.
 */
export async function releaseHeldFundsForOrg(
  stripe: Stripe,
  orgId: string,
  mode: ConnectReleaseMode
): Promise<ConnectReleaseResult> {
  const client = await db.connect();
  const lockKey = createHash("sha256").update(`payout:${orgId}`).digest().readInt32BE(0);
  let locked = false;
  try {
    const lock = await client.query("select pg_try_advisory_lock(7411, $1) as ok", [lockKey]);
    locked = Boolean(lock.rows[0]?.ok);
    if (!locked) return fail("A payout for this organization is already running. Try again in a moment.", 409);

    const pending = await client.query(
      `select * from payout_batches where org_id = $1 and status = 'pending' order by created_at limit 1`,
      [orgId]
    );
    let batch = pending.rows[0] as Batch | undefined;
    let transferId: string | null = null;

    if (batch) {
      // Interrupted earlier. Stripe forgets idempotency keys after a day, so look before paying.
      const found = await stripe.transfers.list({ transfer_group: `payout_${batch.id}`, limit: 1 });
      transferId = found.data[0]?.id ?? null;
    } else {
      const orgRes = await client.query(
        "select id, stripe_account_id, payouts_enabled from organizations where id = $1",
        [orgId]
      );
      const org = orgRes.rows[0] as { stripe_account_id: string | null; payouts_enabled: boolean } | undefined;
      if (!org) return fail("Organization not found", 404);
      if (!org.stripe_account_id) return fail("Organization has no Stripe Connect account", 400);
      if (!org.payouts_enabled) return fail("Stripe payouts are not enabled for this organization", 400);

      const past = mode === "eligible_only" ? "and d.payout_release_at is not null and now() >= d.payout_release_at" : "";
      const candidatesSql = `
        select d.id, d.stripe_payment_intent_id
        from donations d left join campaigns c on c.id = d.campaign_id
        where d.status = 'succeeded' ${past} and (
          (d.payout_transfer_status = 'in_hold' and coalesce(d.net_amount_cents, 0) > 0
            and coalesce(d.org_id, c.organization_id) = $1)
          or (d.fund_slice_transfer_status = 'in_hold' and coalesce(d.fund_slice_net_cents, 0) > 0
            and d.fund_code_org_id = $1))`;

      // Never pay out money that has gone back to the donor, even if a refund webhook was missed.
      const candidates = await client.query(candidatesSql, [orgId]);
      for (const row of candidates.rows as Array<{ id: string; stripe_payment_intent_id: string | null }>) {
        if (row.stripe_payment_intent_id?.startsWith("pi_")) {
          await syncDonationRefundState(stripe, row.stripe_payment_intent_id);
        }
      }

      batch = await inTx(client, async () => {
        const ids = candidates.rows.map((r) => r.id as string);
        const primary = await client.query(
          `select d.id, d.net_amount_cents as cents from donations d left join campaigns c on c.id = d.campaign_id
           where d.id = any($2::uuid[]) and d.status = 'succeeded' and d.payout_transfer_status = 'in_hold'
             and coalesce(d.net_amount_cents, 0) > 0 and coalesce(d.org_id, c.organization_id) = $1
           for update of d`,
          [orgId, ids]
        );
        const slices = await client.query(
          `select d.id, d.fund_slice_net_cents as cents from donations d
           where d.id = any($2::uuid[]) and d.status = 'succeeded' and d.fund_slice_transfer_status = 'in_hold'
             and coalesce(d.fund_slice_net_cents, 0) > 0 and d.fund_code_org_id = $1
           for update`,
          [orgId, ids]
        );
        const total = [...primary.rows, ...slices.rows].reduce((sum, r) => sum + Number(r.cents), 0);
        if (total <= 0) return undefined;
        const ins = await client.query(
          `insert into payout_batches (org_id, stripe_account_id, amount_cents, donation_count, release_mode)
           values ($1, $2, $3, $4, $5) returning *`,
          [orgId, org.stripe_account_id, total, primary.rows.length + slices.rows.length, mode]
        );
        const created = ins.rows[0] as Batch;
        await client.query(
          `update donations set payout_transfer_status = 'transferring', payout_batch_id = $2 where id = any($1::uuid[])`,
          [primary.rows.map((r) => r.id), created.id]
        );
        await client.query(
          `update donations set fund_slice_transfer_status = 'transferring', fund_slice_batch_id = $2 where id = any($1::uuid[])`,
          [slices.rows.map((r) => r.id), created.id]
        );
        return created;
      });
      if (!batch) return fail("No funds on hold to release for this organization", 400);
    }

    const amount = Number(batch.amount_cents);
    if (!transferId) {
      try {
        const transfer = await stripe.transfers.create(
          {
            amount,
            currency: "usd",
            destination: batch.stripe_account_id,
            transfer_group: `payout_${batch.id}`,
            metadata: {
              org_id: orgId,
              payout_batch_id: batch.id,
              donation_count: String(batch.donation_count),
              release_mode: batch.release_mode,
            },
          },
          { idempotencyKey: `payout_${batch.id}` }
        );
        transferId = transfer.id;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!isDefiniteStripeRejection(err)) {
          await client.query("update payout_batches set error = $2 where id = $1", [batch.id, message.slice(0, 500)]);
          return fail("Stripe did not confirm this payout yet. It will be checked again automatically and cannot be paid twice.", 502);
        }
        const batchId = batch.id;
        await inTx(client, async () => {
          await client.query("update payout_batches set status = 'failed', error = $2 where id = $1", [batchId, message.slice(0, 500)]);
          await client.query(
            `update donations set payout_transfer_status = 'in_hold', payout_batch_id = null
             where payout_batch_id = $1 and payout_transfer_status = 'transferring'`,
            [batchId]
          );
          await client.query(
            `update donations set fund_slice_transfer_status = 'in_hold', fund_slice_batch_id = null
             where fund_slice_batch_id = $1 and fund_slice_transfer_status = 'transferring'`,
            [batchId]
          );
        });
        return fail(message, 400);
      }
    }

    const done = batch;
    await inTx(client, async () => {
      await client.query(
        `update payout_batches set status = 'paid', stripe_transfer_id = $2, error = null, paid_at = now() where id = $1`,
        [done.id, transferId]
      );
      await client.query(
        `update donations set payout_transfer_status = 'released', stripe_transfer_id = $2
         where payout_batch_id = $1 and payout_transfer_status = 'transferring'`,
        [done.id, transferId]
      );
      await client.query(
        `update donations set fund_slice_transfer_status = 'released', fund_slice_stripe_transfer_id = $2
         where fund_slice_batch_id = $1 and fund_slice_transfer_status = 'transferring'`,
        [done.id, transferId]
      );
    });
    return { ok: true, transfer_id: transferId, amount_cents: amount, donation_count: Number(done.donation_count) };
  } finally {
    if (locked) await client.query("select pg_advisory_unlock(7411, $1)", [lockKey]).catch(() => {});
    client.release();
  }
}
