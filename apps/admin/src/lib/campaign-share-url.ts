/**
 * Public donor-facing origin for campaign share links.
 * Never use admin.giveblackapp.com — that exposes the admin panel in shared URLs.
 */
export function getPublicSiteOrigin(): string {
  const fromEnv = String(import.meta.env.VITE_PUBLIC_SITE_URL || "")
    .trim()
    .replace(/\/$/, "");
  if (fromEnv) return fromEnv;

  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return window.location.origin.replace(/\/$/, "");
    }
  }

  return "https://giveblackapp.com";
}

/** Canonical public campaign URL: https://giveblackapp.com/c/:id */
export function getPublicCampaignShareUrl(
  campaignId: string,
  sellerCode?: string | null
): string {
  const base = `${getPublicSiteOrigin()}/c/${encodeURIComponent(campaignId)}`;
  const code = (sellerCode || "").trim();
  if (!code) return base;
  return `${base}?seller=${encodeURIComponent(code)}`;
}

/**
 * Absolute public URL for campaign artwork (OG / share previews).
 * Prefer R2 absolute URLs; map relative /uploads to giveblackapp.com (not admin).
 */
export function resolvePublicAssetUrl(url?: string | null): string {
  if (url == null) return "";
  let s = String(url).trim();
  if (!s) return "";
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  if (s.startsWith("/app/uploads/")) {
    s = `/uploads/${s.slice("/app/uploads/".length)}`;
  } else if (s.startsWith("uploads/")) {
    s = `/${s}`;
  } else if (!s.startsWith("/")) {
    s = `/${s}`;
  }
  return `${getPublicSiteOrigin()}${s}`;
}
