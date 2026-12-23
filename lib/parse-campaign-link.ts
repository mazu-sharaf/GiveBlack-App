import * as Linking from "expo-linking";
import type { Href } from "expo-router";

/** Map universal-link / custom-scheme URLs to in-app campaign route. */
export function campaignHrefFromLinkingUrl(url: string | null | undefined): Href | null {
  if (!url) return null;

  const parsed = Linking.parse(url);
  const path = (parsed.path || "").replace(/^\/+/, "");
  const segments = path.split("/").filter(Boolean);
  if (!segments.length) return null;

  let campaignId: string | undefined;
  if (segments[0] === "c" && segments[1] && segments[1] !== "web" && segments[1] !== "thank-you") {
    campaignId = segments[1];
  } else if (segments[0] === "link" && segments[1] === "c" && segments[2]) {
    campaignId = segments[2];
  } else if (segments[0] === "campaign" && segments[1]) {
    campaignId = segments[1];
  }

  if (!campaignId) return null;

  const params: Record<string, string> = { id: campaignId };
  const qp = parsed.queryParams ?? {};
  if (typeof qp.seller === "string" && qp.seller.trim()) params.seller = qp.seller.trim();
  if (typeof qp.quick_amount === "string" && qp.quick_amount.trim()) {
    params.quick_amount = qp.quick_amount.trim();
  }

  return { pathname: "/campaign/[id]", params } as Href;
}
