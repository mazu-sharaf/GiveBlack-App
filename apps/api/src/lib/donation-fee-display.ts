/** Display fee breakdown aligned with mobile donate / web pay step. */

export type DonationFeeBreakdown = {
  total: number;
  platformFee: number;
  educationAmount: number;
  endowmentAmount: number;
  orgAmount: number;
  reinvestOptIn: boolean;
  endowmentOptIn: boolean;
};

function roundMoney(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function computeDonationFeeDisplay(input: {
  amount: number;
  platformFeeAmount?: number | string | null;
  reinvestAmount?: number | string | null;
  endowmentAmount?: number | string | null;
  netAmountCents?: number | null;
  reinvestOptIn?: boolean | null;
  endowmentOptIn?: boolean | null;
}): DonationFeeBreakdown {
  const total = roundMoney(input.amount);
  const platformFee =
    input.platformFeeAmount != null
      ? roundMoney(Number(input.platformFeeAmount))
      : roundMoney(total * 0.03);
  const educationAmount =
    input.reinvestAmount != null ? roundMoney(Number(input.reinvestAmount)) : 0;
  const endowmentAmount =
    input.endowmentAmount != null ? roundMoney(Number(input.endowmentAmount)) : 0;
  const orgAmount =
    input.netAmountCents != null && Number(input.netAmountCents) >= 0
      ? roundMoney(Number(input.netAmountCents) / 100)
      : roundMoney(total - platformFee - educationAmount - endowmentAmount);

  return {
    total,
    platformFee,
    educationAmount,
    endowmentAmount,
    orgAmount,
    reinvestOptIn: input.reinvestOptIn !== false && educationAmount > 0,
    endowmentOptIn: input.endowmentOptIn !== false && endowmentAmount > 0,
  };
}

export function formatUsdAmount(n: number, currency = "USD"): string {
  return roundMoney(n).toLocaleString("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  });
}

function escapeLabel(value?: string | null): string | null {
  return value ? value.replace(/&/g, "&amp;").replace(/</g, "&lt;") : null;
}

export function educationContributionLabel(fundOrgName?: string | null): string {
  return fundOrgName ? `Education → ${fundOrgName}` : "Education Contribution";
}

export function endowmentContributionLabel(fundOrgName?: string | null): string {
  return fundOrgName ? `Endowment → ${fundOrgName}` : "Endowment Contribution";
}

/** HTML rows for dark-themed receipt blocks (thank-you page, emails). */
export function feeBreakdownReceiptRowsHtml(
  fees: DonationFeeBreakdown,
  orgName: string,
  opts?: { fundOrgName?: string | null; currency?: string }
): string {
  const fmt = (n: number) => formatUsdAmount(n, opts?.currency);
  const eduLabel = educationContributionLabel(escapeLabel(opts?.fundOrgName));
  const endLabel = endowmentContributionLabel(escapeLabel(opts?.fundOrgName));
  const orgEsc = orgName.replace(/&/g, "&amp;").replace(/</g, "&lt;");

  let rows = `
    <div class="receipt-row"><span>Platform Fee (3%)</span><span>${fmt(fees.platformFee)}</span></div>`;

  if (fees.educationAmount > 0) {
    rows += `
    <div class="receipt-row"><span>${eduLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</span><span>${fmt(fees.educationAmount)}</span></div>`;
  }
  if (fees.endowmentAmount > 0) {
    rows += `
    <div class="receipt-row"><span>${endLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</span><span>${fmt(fees.endowmentAmount)}</span></div>`;
  }

  rows += `
    <div class="receipt-row fee-org-row"><span>Amount to ${orgEsc}</span><span>${fmt(fees.orgAmount)}</span></div>
    <div class="receipt-row fee-total-row"><span>Total</span><span>${fmt(fees.total)}</span></div>`;

  return rows;
}

/** Inline-styled rows for transactional email bodies. */
export function feeBreakdownEmailBlockHtml(
  fees: DonationFeeBreakdown,
  orgName: string,
  opts?: { fundOrgName?: string | null; currency?: string }
): string {
  const fmt = (n: number) => formatUsdAmount(n, opts?.currency);
  const eduLabel = educationContributionLabel(escapeLabel(opts?.fundOrgName));
  const endLabel = endowmentContributionLabel(escapeLabel(opts?.fundOrgName));
  const orgEsc = orgName.replace(/&/g, "&amp;").replace(/</g, "&lt;");

  const row = (label: string, value: string, valueColor = "#ffffff") =>
    `<p style="color:#cccccc;margin:0 0 8px 0;font-size:15px;display:flex;justify-content:space-between;gap:12px;">
      <span>${label}</span><strong style="color:${valueColor};font-weight:600;">${value}</strong>
    </p>`;

  let html = row("Platform Fee (3%)", fmt(fees.platformFee), "#ffffff");
  if (fees.educationAmount > 0) {
    html += row(
      eduLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;"),
      fmt(fees.educationAmount)
    );
  }
  if (fees.endowmentAmount > 0) {
    html += row(
      endLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;"),
      fmt(fees.endowmentAmount)
    );
  }
  html += row(`Amount to ${orgEsc}`, fmt(fees.orgAmount), "#1cbf72");
  html += `<p style="color:#ffffff;margin:12px 0 0 0;font-size:16px;display:flex;justify-content:space-between;gap:12px;border-top:1px solid #222;padding-top:12px;">
    <strong>Total</strong><strong style="color:#1cbf72;">${fmt(fees.total)}</strong>
  </p>`;
  return html;
}
