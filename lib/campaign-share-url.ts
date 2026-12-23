/** Canonical public campaign share URL (hybrid: app if installed, else web donate). */
export function getCampaignShareUrl(campaignId: string, sellerCode?: string | null): string {
  const host = (process.env.EXPO_PUBLIC_DOMAIN || "giveblackapp.com").replace(/^https?:\/\//, "").replace(/\/$/, "");
  const base = `https://${host}/c/${encodeURIComponent(campaignId)}`;
  const code = (sellerCode || "").trim();
  if (!code) return base;
  return `${base}?seller=${encodeURIComponent(code)}`;
}
