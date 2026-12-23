import { env } from "../config/env.js";

/** GiveBlack brand colors for email — all black for max client compatibility */
export const EMAIL_BRAND = {
  background: "#000000",
  surface: "#000000",
  card: "#000000",
  border: "#222222",
  primary: "#1cbf72",
  primaryHover: "#1cbf72",
  text: "#ffffff",
  textMuted: "#cccccc",
  textDim: "#999999",
  footer: "#888888",
} as const;

/** Escape user-supplied text before placing it in email HTML. */
export function escapeEmailHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const APP_URL = env.APP_URL || "https://giveblackapp.com";
const SUPPORT_EMAIL = env.SUPPORT_EMAIL || "support@giveblackapp.com";
/** PNG with transparent wordmark composited onto #000 (works in all mail clients). */
const DEFAULT_LOGO_URL =
  "https://images.giveblackapp.com/brand/giveblack-email-logo.png";

/** Public HTTPS URL for the email header logo. */
export function emailLogoUrl(): string {
  if (env.EMAIL_LOGO_URL) return env.EMAIL_LOGO_URL;
  return DEFAULT_LOGO_URL;
}

/** Header logo: black bar + image with black baked into the PNG. */
function emailLogoBlock(logoUrl: string): string {
  const bg = EMAIL_BRAND.background;
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${bg}" style="background-color:${bg};">
      <tr>
        <td align="center" bgcolor="${bg}" style="background-color:${bg};padding:0;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" bgcolor="${bg}" style="background-color:${bg};">
            <tr>
              <td align="center" bgcolor="${bg}" style="background-color:${bg};padding:24px 32px 20px;">
                <a href="${APP_URL}" style="text-decoration:none;display:block;line-height:0;">
                  <img
                    src="${logoUrl}"
                    alt="GiveBlack"
                    width="280"
                    height="58"
                    border="0"
                    style="display:block;width:280px;max-width:100%;height:auto;border:0;margin:0 auto;background-color:${bg};"
                  />
                </a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  `.trim();
}

/**
 * GiveBlack branded email layout: black header with logo, dark content, footer.
 * Uses bgcolor + CSS + light/dark media queries for Apple Mail / Gmail.
 */
export function emailLayout(content: string): string {
  const logoUrl = emailLogoUrl();
  const logoBlock = emailLogoBlock(logoUrl);
  const { background, border, primary, text, footer } = EMAIL_BRAND;

  return `
<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>GiveBlack</title>
  <!--[if mso]>
  <style type="text/css">
    body, table, td, div, p, h1, h2, h3, a { background-color: ${background} !important; color: ${text} !important; }
  </style>
  <![endif]-->
  <style type="text/css">
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    body, .email-outer, .email-card, .email-header, .email-body, .email-footer-wrap {
      background-color: ${background} !important;
    }
    body { margin: 0 !important; padding: 0 !important; }
    table { border-collapse: collapse; mso-table-lspace: 0; mso-table-rspace: 0; }
    .email-text, .email-text h1, .email-text h2, .email-text h3,
    .email-text p, .email-text li, .email-text strong, .email-text span {
      color: ${text} !important;
    }
    .email-footer { color: ${footer} !important; }
    .email-link { color: ${primary} !important; text-decoration: none !important; }
    @media (prefers-color-scheme: light) {
      body, .email-outer, .email-card, .email-header, .email-body, .email-footer-wrap {
        background-color: ${background} !important;
      }
      .email-text, .email-text h1, .email-text h2, .email-text h3,
      .email-text p, .email-text li, .email-text strong {
        color: ${text} !important;
      }
    }
    @media (prefers-color-scheme: dark) {
      body, .email-outer, .email-card, .email-header, .email-body, .email-footer-wrap {
        background-color: ${background} !important;
      }
    }
  </style>
</head>
<body bgcolor="${background}" style="margin:0;padding:0;background-color:${background};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Oxygen,Ubuntu,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">GiveBlack</div>
  <table role="presentation" class="email-outer" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${background}" style="background-color:${background};">
    <tr>
      <td align="center" bgcolor="${background}" style="padding:0;background-color:${background};">
        <table role="presentation" class="email-card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${background}" style="max-width:560px;background-color:${background};">
          <tr>
            <td class="email-header" bgcolor="${background}" style="background-color:${background};border-bottom:1px solid ${border};">
              ${logoBlock}
            </td>
          </tr>
          <tr>
            <td class="email-body email-text" bgcolor="${background}" style="padding:28px 32px 24px;color:${text};background-color:${background};">
              ${content}
            </td>
          </tr>
          <tr>
            <td class="email-footer-wrap" bgcolor="${background}" style="border-top:1px solid ${border};padding:24px 32px;background-color:${background};">
              <p class="email-footer" style="margin:0 0 8px 0;font-size:12px;color:${footer};text-align:center;">GiveBlack: empowering communities through giving</p>
              <p class="email-footer" style="margin:0;font-size:12px;color:${footer};text-align:center;">
                <a href="${APP_URL}" class="email-link" style="color:${primary};text-decoration:none;">${APP_URL.replace(/^https?:\/\//, "")}</a>
                &nbsp;&middot;&nbsp;
                <a href="mailto:${SUPPORT_EMAIL}" class="email-link" style="color:${primary};text-decoration:none;">${SUPPORT_EMAIL}</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`.trim();
}

/** Primary CTA button style for emails */
export function ctaButton(href: string, label: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto;">
      <tr>
        <td bgcolor="${EMAIL_BRAND.primary}" style="border-radius:10px;background-color:${EMAIL_BRAND.primary};">
          <a href="${href}" style="display:inline-block;padding:14px 32px;color:#ffffff;text-decoration:none;font-weight:600;font-size:16px;">${label}</a>
        </td>
      </tr>
    </table>
  `.trim();
}
