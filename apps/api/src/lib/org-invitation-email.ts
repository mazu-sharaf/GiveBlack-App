import { env } from "../config/env.js";
import { ctaButton, emailLayout } from "../services/email-template.js";

export const ORG_PORTAL_SIGNUP_URL = `${(process.env.ORG_PORTAL_URL || "https://org.giveblackapp.com").trim().replace(/\/$/, "")}/signup`;
export const ORG_PORTAL_LOGIN_URL = `${(process.env.ORG_PORTAL_URL || "https://org.giveblackapp.com").trim().replace(/\/$/, "")}/login`;

const APP_STORE_URL = env.APP_STORE_URL?.trim() || "https://apps.apple.com/app/id1474463975";
const PLAY_STORE_URL = env.PLAY_STORE_URL?.trim() || "https://play.google.com/store/apps/details?id=com.giveblack.app";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export type OrgInvitationEmailInput = {
  contactEmail: string;
  contactName?: string;
  organizationName?: string;
  personalMessage?: string;
};

export function buildOrgInvitationEmail(input: OrgInvitationEmailInput): { subject: string; html: string } {
  const contactName = input.contactName?.trim() || "there";
  const orgName = input.organizationName?.trim();
  const personalMessage = input.personalMessage?.trim();
  const supportEmail = env.SUPPORT_EMAIL || "support@giveblackapp.com";

  const orgLine = orgName
    ? `We would love to welcome <strong>${escapeHtml(orgName)}</strong> to GiveBlack.`
    : "We would love to welcome your organization to GiveBlack.";

  const personalBlock = personalMessage
    ? `<p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;white-space:pre-wrap;">${escapeHtml(personalMessage)}</p>`
    : "";

  const content = `
    <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Join GiveBlack as an organization</h2>
    <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">Hi ${escapeHtml(contactName)},</p>
    <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">${orgLine}</p>
    ${personalBlock}
    <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">
      GiveBlack helps Black-led organizations and community groups register, create fundraising campaigns,
      accept donations through the app and web, and reach supporters who care about your mission.
    </p>
    <div style="background:#1a1a1a;border-radius:12px;padding:20px;margin-bottom:24px;">
      <p style="color:#cccccc;margin:0 0 12px 0;font-weight:600;">Get started in about 5 to 10 minutes:</p>
      <ol style="color:#cccccc;padding-left:20px;margin:0;">
        <li style="margin-bottom:8px;">Organization details</li>
        <li style="margin-bottom:8px;">Branding</li>
        <li style="margin-bottom:8px;">Account setup</li>
        <li style="margin-bottom:8px;">Campaign (optional)</li>
        <li>Review and submit for access</li>
      </ol>
    </div>
    <div style="text-align:center;margin-bottom:24px;">${ctaButton(ORG_PORTAL_SIGNUP_URL, "Register your organization")}</div>
    <p style="color:#999999;margin:0 0 8px 0;font-size:14px;text-align:center;">
      Or copy this link: <a href="${ORG_PORTAL_SIGNUP_URL}" style="color:#1cbf72;">${ORG_PORTAL_SIGNUP_URL}</a>
    </p>
    <p style="color:#999999;margin:0;font-size:14px;text-align:center;">
      After we verify and accept your request, sign in at
      <a href="${ORG_PORTAL_LOGIN_URL}" style="color:#1cbf72;">org.giveblackapp.com/login</a>
      or through the GiveBlack app charity login.
    </p>
    <p style="color:#999999;margin:24px 0 0 0;font-size:14px;text-align:center;">
      Questions? Reply to this email or contact <a href="mailto:${supportEmail}" style="color:#1cbf72;">${supportEmail}</a>.
    </p>
    <p style="color:#999999;margin:16px 0 0 0;font-size:14px;text-align:center;">The GiveBlack Team</p>
  `;

  const subject = orgName
    ? `Invitation to join GiveBlack: ${orgName}`
    : "Invitation to join GiveBlack as an organization";

  return { subject, html: emailLayout(content) };
}

export type CharityApprovedEmailInput = {
  charityName: string;
};

/** Email sent when an admin approves a charity / organization request. */
export function buildCharityApprovedEmail(input: CharityApprovedEmailInput): { subject: string; html: string } {
  const charityName = input.charityName?.trim() || "your organization";
  const supportEmail = env.SUPPORT_EMAIL || "support@giveblackapp.com";

  const content = `
    <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Application Approved</h2>
    <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;">
      Congratulations! <strong>${escapeHtml(charityName)}</strong> has been approved on GiveBlack.
    </p>
    <div style="background:#1a1a1a;border-radius:12px;padding:20px;margin-bottom:24px;">
      <p style="color:#cccccc;margin:0 0 12px 0;font-weight:600;">You can now:</p>
      <ul style="color:#cccccc;padding-left:20px;margin:0;">
        <li style="margin-bottom:8px;">Create campaigns to raise funds</li>
        <li style="margin-bottom:8px;">Manage your organization profile</li>
        <li>Start receiving donations</li>
      </ul>
    </div>
    <div style="background:#1a1a1a;border-radius:12px;padding:20px;margin-bottom:24px;">
      <p style="color:#cccccc;margin:0 0 12px 0;font-weight:600;">How to sign in</p>
      <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">
        Use the email and password you registered with. After you sign in, you will have access to your full
        organization control panel and dashboard.
      </p>
      <p style="color:#cccccc;margin:0 0 12px 0;font-weight:600;">Option 1: Web (recommended)</p>
      <p style="color:#cccccc;margin:0 0 16px 0;font-size:15px;">
        Open
        <a href="${ORG_PORTAL_LOGIN_URL}" style="color:#1cbf72;text-decoration:none;">org.giveblackapp.com/login</a>,
        enter your credentials, and manage campaigns, donations, volunteers, and settings from your browser.
      </p>
      <p style="color:#cccccc;margin:0 0 12px 0;font-weight:600;">Option 2: GiveBlack mobile app</p>
      <p style="color:#cccccc;margin:0 0 12px 0;font-size:15px;">
        Download the GiveBlack app, choose <strong>Charity / Organization login</strong>, and sign in with the same credentials.
      </p>
      <p style="color:#999999;margin:0;font-size:14px;">
        <a href="${APP_STORE_URL}" style="color:#1cbf72;text-decoration:none;">Download on the App Store</a>
        &nbsp;·&nbsp;
        <a href="${PLAY_STORE_URL}" style="color:#1cbf72;text-decoration:none;">Get it on Google Play</a>
      </p>
    </div>
    <div style="text-align:center;margin-bottom:24px;">${ctaButton(ORG_PORTAL_LOGIN_URL, "Log in on the web")}</div>
    <p style="color:#999999;margin:0 0 8px 0;font-size:14px;text-align:center;">
      Web login: <a href="${ORG_PORTAL_LOGIN_URL}" style="color:#1cbf72;">${ORG_PORTAL_LOGIN_URL}</a>
    </p>
    <p style="color:#999999;margin:0;font-size:14px;text-align:center;">
      Questions? Reply to this email or contact <a href="mailto:${supportEmail}" style="color:#1cbf72;">${supportEmail}</a>.
    </p>
    <p style="color:#999999;margin:16px 0 0 0;font-size:14px;text-align:center;">The GiveBlack Team</p>
  `;

  return {
    subject: "Your GiveBlack Application Has Been Approved",
    html: emailLayout(content),
  };
}
