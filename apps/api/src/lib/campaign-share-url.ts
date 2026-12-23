/** Canonical public campaign share URL (hybrid: UL → app, else web donate). */
export function publicCampaignShareUrl(
  publicHost: string,
  campaignId: string,
  sellerCode?: string | null
): string {
  const host = publicHost.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const base = `https://${host}/c/${encodeURIComponent(campaignId)}`;
  const code = (sellerCode || "").trim();
  if (!code) return base;
  return `${base}?seller=${encodeURIComponent(code)}`;
}

const PRESERVED_SHARE_QUERY_KEYS = ["seller", "cancelled"] as const;

export function appendPreservedShareQuery(
  url: string,
  query: Record<string, unknown> | undefined
): string {
  if (!query) return url;
  let out = url;
  for (const key of PRESERVED_SHARE_QUERY_KEYS) {
    const val = query[key];
    if (val == null || val === "") continue;
    try {
      const u = new URL(out);
      u.searchParams.set(key, String(val));
      out = u.toString();
    } catch {
      const sep = out.includes("?") ? "&" : "?";
      out = `${out}${sep}${key}=${encodeURIComponent(String(val))}`;
    }
  }
  return out;
}
