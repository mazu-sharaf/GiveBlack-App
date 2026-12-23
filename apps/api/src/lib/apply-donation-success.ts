import type { PoolClient } from "pg";
import { db } from "./db.js";
import { broadcastChannel } from "../realtime/hub.js";
import {
  incrementOrgTotalsFromDonation,
  markDonationSucceededWithPayout,
} from "./org-payout-hold.js";

export type DonationSuccessLogger = {
  error: (obj: unknown, msg?: string) => void;
};

/**
 * Native donation path: same DB updates as payment_intent.succeeded webhook.
 * Idempotent when the donation row is already succeeded.
 */
export async function applyDonationFromSucceededPaymentIntent(
  client: PoolClient,
  pi: Record<string, unknown>,
  logger?: DonationSuccessLogger
): Promise<void> {
  const metadata = (pi.metadata || {}) as Record<string, string>;
  const grossCents = Number(pi.amount ?? 0);
  let donationRes = await markDonationSucceededWithPayout(client, String(pi.id), grossCents);

  if (
    (!donationRes.rowCount || donationRes.rowCount === 0) &&
    metadata.checkoutSessionId &&
    String(metadata.checkoutSessionId).startsWith("cs_")
  ) {
    await client.query(
      `update donations
       set stripe_payment_intent_id = $1
       where stripe_payment_intent_id = $2 and status = 'pending'`,
      [String(pi.id), metadata.checkoutSessionId]
    );
    donationRes = await markDonationSucceededWithPayout(client, String(pi.id), grossCents);
  }

  if (donationRes.rowCount && donationRes.rowCount > 0) {
    const donation = donationRes.rows[0] as {
      campaign_id: string | null;
      amount: string;
      org_id: string | null;
    };
    if (donation.campaign_id) {
      await client.query(
        `update campaigns set raised = raised + $1, donor_count = donor_count + 1, updated_at = now() where id = $2`,
        [donation.amount, donation.campaign_id]
      );

      const campRes = await client.query(
        `select id, title, raised, goal, status, organization_id from campaigns where id = $1`,
        [donation.campaign_id]
      );
      const camp = campRes.rows[0] as Record<string, unknown> | undefined;

      if (camp?.organization_id) {
        await incrementOrgTotalsFromDonation(client, camp.organization_id as string, donation.amount);
      }

      if (camp && camp.status === "active" && Number(camp.raised) >= Number(camp.goal) && Number(camp.goal) > 0) {
        await client.query(
          `update campaigns set status = 'completed', updated_at = now() where id = $1`,
          [donation.campaign_id]
        );

        try {
          const orgRes = await client.query(
            `select name, contact_email from organizations where id = $1`,
            [camp.organization_id]
          );
          const org = orgRes.rows[0] as Record<string, unknown> | undefined;
          if (org?.contact_email) {
            const { sendEmail } = await import("../services/email.js");
            const { emailLayout, escapeEmailHtml } = await import("../services/email-template.js");
            const content = `
                        <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Goal Reached!</h2>
                        <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;">Congratulations! <strong>${escapeEmailHtml(camp.title)}</strong> has reached its fundraising goal.</p>
                        <div style="background:#1a1a1a;border:2px solid #1cbf72;border-radius:12px;padding:24px;text-align:center;margin-bottom:24px;">
                          <span style="font-size:32px;font-weight:bold;color:#1cbf72;">$${Number(camp.raised).toLocaleString()}</span>
                          <p style="color:#999999;margin:8px 0 0 0;font-size:14px;">raised of $${Number(camp.goal).toLocaleString()} goal</p>
                        </div>
                        <p style="color:#999999;font-size:14px;">The campaign has been automatically marked as completed. Thank you for making a difference!</p>
                      `;
            await sendEmail({
              to: org.contact_email as string,
              subject: `${camp.title} has reached its goal!`,
              html: emailLayout(content),
              tags: ["giveblack", "campaign-completed"],
            });
          }
        } catch (emailErr) {
          logger?.error({ err: emailErr }, "Failed to send campaign completion email");
        }

        broadcastChannel("campaign_updates", "campaign.completed", { campaignId: donation.campaign_id });
      }
    } else if (donation.org_id) {
      await incrementOrgTotalsFromDonation(client, donation.org_id, donation.amount);
    }

    await client.query(
      `with resolved as (
                   select coalesce(d.user_id, u.id) as uid,
                          d.amount,
                          d.created_at
                   from donations d
                   left join users u
                     on d.user_id is null
                    and u.role = 'donor'
                    and lower(trim(coalesce(u.email, ''))) = lower(trim(coalesce(d.donor_email, '')))
                   where d.stripe_payment_intent_id = $1
                     and d.status = 'succeeded'
                 )
                 insert into donor_stats (user_id, total_amount_cents, donation_count, first_donation_at, last_donation_at)
                 select uid,
                        (amount * 100)::bigint,
                        1,
                        created_at,
                        created_at
                 from resolved
                 where uid is not null
                 on conflict (user_id) do update set
                   total_amount_cents = donor_stats.total_amount_cents + excluded.total_amount_cents,
                   donation_count     = donor_stats.donation_count + 1,
                   first_donation_at  = least(donor_stats.first_donation_at, excluded.first_donation_at),
                   last_donation_at   = greatest(donor_stats.last_donation_at, excluded.last_donation_at)`,
      [pi.id]
    );

    broadcastChannel("donation_updates", "donation.succeeded", { paymentIntentId: pi.id });
  }
}
