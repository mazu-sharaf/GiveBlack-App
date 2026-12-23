import { db } from "../lib/db.js";
import { env } from "../config/env.js";
import { isEmailConfigured, sendEmail } from "./email.js";
import { emailLayout, ctaButton } from "./email-template.js";

/** Origin for the admin panel (no trailing slash). Strips a trailing `/admin` or `/backoffice` if present. */
export function getAdminAppBase(): string {
  const fromEnv = env.ADMIN_PANEL_URL?.replace(/\/$/, "");
  if (fromEnv) return stripTrailingAdminPath(fromEnv);
  if (env.APP_URL) return stripTrailingAdminPath(env.APP_URL.replace(/\/$/, ""));
  const api = env.EXPO_PUBLIC_API_URL?.replace(/\/$/, "").replace(/\/app\/?$/, "");
  if (api) return api;
  return "https://giveblackapp.com";
}

function stripTrailingAdminPath(originOrUrl: string): string {
  try {
    const u = new URL(originOrUrl);
    let p = u.pathname.replace(/\/$/, "");
    if (p === "/admin" || p.endsWith("/admin")) p = p.replace(/\/admin$/, "") || "/";
    if (p === "/backoffice" || p.endsWith("/backoffice")) p = p.replace(/\/backoffice$/, "") || "/";
    u.pathname = p;
    u.search = "";
    u.hash = "";
    return u.origin;
  } catch {
    return originOrUrl
      .replace(/\/admin\/?$/, "")
      .replace(/\/backoffice\/?$/, "")
      .replace(/\/$/, "");
  }
}

/** Absolute URL into the admin SPA at admin.giveblackapp.com (root-mounted). */
function adminSpaUrl(pathname: string): string {
  const base = getAdminAppBase();
  const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return `${base}${path}`;
}

async function getAdminRecipientEmails(): Promise<string[]> {
  const list: string[] = [];
  if (env.ADMIN_EMAIL) list.push(env.ADMIN_EMAIL.trim());
  if (env.ADMIN_EMAIL_2) {
    const second = env.ADMIN_EMAIL_2.trim();
    if (second && !list.some((x) => x.toLowerCase() === second.toLowerCase())) list.push(second);
  }
  const rows = await db.query("select email from admin_emails order by created_at asc");
  for (const row of rows.rows as { email: string }[]) {
    const e = row?.email?.trim();
    if (e && !list.some((x) => x.toLowerCase() === e.toLowerCase())) list.push(e);
  }
  return list;
}

async function notifyAdmins(subject: string, html: string, tags: string[]): Promise<void> {
  if (!isEmailConfigured()) {
    console.warn("[admin-notify] Email not configured; skipping admin email:", subject);
    return;
  }
  const emails = await getAdminRecipientEmails();
  if (emails.length === 0) {
    console.warn("[admin-notify] No admin emails configured; skipping:", subject);
    return;
  }
  const [first, ...rest] = emails;
  await sendEmail({
    to: first,
    subject,
    html: emailLayout(html),
    bcc: rest.length ? rest.map((email) => ({ email })) : undefined,
    tags,
  });
  console.info(`[admin-notify] Sent "${subject}" to ${first}${rest.length ? ` (+${rest.length} admin BCC)` : ""}`);
}

export async function notifyAdminsNewCharityRequest(input: {
  requestId: string;
  charityName: string;
  contactName: string;
  contactEmail: string;
}): Promise<void> {
  const reviewUrl = adminSpaUrl("/charity-requests");
  const content = `
    <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">New charity signup request</h2>
    <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">Someone submitted an application to join GiveBlack as a charity organization.</p>
    <div style="background:#1a1a1a;border-radius:12px;padding:20px;margin-bottom:24px;">
      <p style="color:#cccccc;margin:0 0 8px 0;"><strong>Organization:</strong> ${escapeHtml(input.charityName)}</p>
      <p style="color:#cccccc;margin:0 0 8px 0;"><strong>Contact:</strong> ${escapeHtml(input.contactName)}</p>
      <p style="color:#cccccc;margin:0 0 8px 0;"><strong>Email:</strong> ${escapeHtml(input.contactEmail)}</p>
      <p style="color:#999999;margin:12px 0 0 0;font-size:14px;">Request ID: <code style="color:#cccccc;">${escapeHtml(input.requestId)}</code></p>
    </div>
    <div style="text-align:center;margin-bottom:8px;">${ctaButton(reviewUrl, "Review in admin")}</div>
  `;
  await notifyAdmins("New charity request: GiveBlack admin", content, ["giveblack", "admin-charity-request"]);
}

export async function notifyAdminsNewCampaign(input: {
  campaignId: string;
  title: string;
  orgName: string;
}): Promise<void> {
  const detailUrl = adminSpaUrl(`/campaigns/${encodeURIComponent(input.campaignId)}`);
  const content = `
    <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">New campaign pending review</h2>
    <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">A charity created a campaign that needs approval before it goes live.</p>
    <div style="background:#1a1a1a;border-radius:12px;padding:20px;margin-bottom:24px;">
      <p style="color:#cccccc;margin:0 0 8px 0;"><strong>Campaign:</strong> ${escapeHtml(input.title)}</p>
      <p style="color:#cccccc;margin:0 0 8px 0;"><strong>Organization:</strong> ${escapeHtml(input.orgName)}</p>
      <p style="color:#999999;margin:12px 0 0 0;font-size:14px;">Campaign ID: <code style="color:#cccccc;">${escapeHtml(input.campaignId)}</code></p>
    </div>
    <div style="text-align:center;margin-bottom:8px;">${ctaButton(detailUrl, "Review campaign")}</div>
  `;
  await notifyAdmins("New campaign pending approval: GiveBlack admin", content, ["giveblack", "admin-campaign-pending"]);
}

/** Email volunteer when their request is approved by the organization (mobile org dashboard). */
export async function notifyVolunteerApproved(input: {
  volunteerEmail: string;
  volunteerName: string;
  orgName: string;
}): Promise<void> {
  if (!isEmailConfigured()) {
    console.warn("[volunteer-notify] Email not configured; skipping volunteer approval email");
    return;
  }
  const content = `
    <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">You're approved to volunteer</h2>
    <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">
      ${escapeHtml(input.orgName)} has approved your volunteer request on GiveBlack.
    </p>
    <div style="background:#1a1a1a;border-radius:12px;padding:20px;margin-bottom:24px;">
      <p style="color:#cccccc;margin:0;">Hi ${escapeHtml(input.volunteerName || "there")},</p>
      <p style="color:#999999;margin:12px 0 0 0;font-size:14px;">
        The organization may reach out with next steps. Thank you for supporting the community.
      </p>
    </div>
  `;
  await sendEmail({
    to: input.volunteerEmail.trim(),
    subject: `${input.orgName} approved your volunteer request`,
    html: emailLayout(content),
    tags: ["giveblack", "volunteer-approved"],
  });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
