import { db } from "./db.js";
import type { DonationSuccessLogger } from "./apply-donation-success.js";
import {
  computeDonationFeeDisplay,
  feeBreakdownEmailBlockHtml,
  formatUsdAmount,
} from "./donation-fee-display.js";

export async function sendGuestDonationReceiptEmail(opts: {
  to: string;
  orgId: string;
  amount: number;
  donationId?: string;
  logger?: DonationSuccessLogger;
  tags?: string[];
}): Promise<void> {
  let orgName: string | undefined;
  let fundOrgName: string | null = null;
  let feeBreakdown = computeDonationFeeDisplay({ amount: opts.amount });

  if (opts.donationId) {
    const donRes = await db.query(
      `SELECT d.amount, d.platform_fee_amount, d.reinvest_amount, d.endowment_amount, d.net_amount_cents,
              d.reinvest_opt_in, d.endowment_opt_in, o.name AS org_name, fo.name AS fund_org_name
       FROM donations d
       LEFT JOIN organizations o ON o.id = d.org_id
       LEFT JOIN organizations fo ON fo.id = d.fund_code_org_id
       WHERE d.id = $1
       LIMIT 1`,
      [opts.donationId]
    );
    const row = donRes.rows[0] as
      | {
          amount: string | number;
          platform_fee_amount: string | number | null;
          reinvest_amount: string | number | null;
          endowment_amount: string | number | null;
          net_amount_cents: number | null;
          reinvest_opt_in: boolean | null;
          endowment_opt_in: boolean | null;
          org_name: string | null;
          fund_org_name: string | null;
        }
      | undefined;
    if (row) {
      orgName = row.org_name || undefined;
      fundOrgName = row.fund_org_name || null;
      feeBreakdown = computeDonationFeeDisplay({
        amount: Number(row.amount) || opts.amount,
        platformFeeAmount: row.platform_fee_amount,
        reinvestAmount: row.reinvest_amount,
        endowmentAmount: row.endowment_amount,
        netAmountCents: row.net_amount_cents,
        reinvestOptIn: row.reinvest_opt_in,
        endowmentOptIn: row.endowment_opt_in,
      });
    }
  }

  if (!orgName) {
    const orgRes = await db.query("select name from organizations where id = $1", [opts.orgId]);
    orgName = (orgRes.rows[0] as Record<string, unknown> | undefined)?.name as string | undefined;
  }
  if (!orgName) return;

  const amountStr = formatUsdAmount(feeBreakdown.total);
  const { sendEmail } = await import("../services/email.js");
  const { emailLayout, ctaButton, escapeEmailHtml } = await import("../services/email-template.js");
  const breakdownHtml = feeBreakdownEmailBlockHtml(feeBreakdown, orgName, { fundOrgName });

  const content = `
    <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Thank You for Your Donation!</h2>
    <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;">Your donation of <strong style="color:#1cbf72;">${amountStr}</strong> to <strong>${escapeEmailHtml(orgName)}</strong> has been received.</p>
    <div style="background:#1a1a1a;border:1px solid #222222;border-radius:12px;padding:24px;margin-bottom:24px;">
      <p style="color:#999999;margin:0 0 12px 0;font-size:13px;text-transform:uppercase;letter-spacing:0.5px;">Fee Breakdown</p>
      ${breakdownHtml}
    </div>
    <p style="color:#cccccc;margin:0 0 24px 0;font-size:15px;">Want to track your donations and access exclusive donor features? Create a free GiveBlack account.</p>
    ${ctaButton("https://giveblackapp.com", "Create Free Account")}
    <p style="color:#999999;margin:24px 0 0 0;font-size:13px;">Thank you for making a difference in your community.</p>
  `;

  try {
    await sendEmail({
      to: opts.to,
      subject: `Your donation to ${orgName} - Receipt`,
      html: emailLayout(content),
      tags: opts.tags || ["giveblack", "donation-receipt", "guest"],
    });
  } catch (emailErr) {
    opts.logger?.error({ err: emailErr }, "donation receipt email failed");
  }
}
