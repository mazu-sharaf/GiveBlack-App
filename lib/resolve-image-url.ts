import { getApiUrl } from "@/lib/query-client";

/**
 * Turn stored image paths into absolute URLs.
 * `/uploads/*` is served from the site root, while the API base usually ends in `/app`,
 * so that suffix must be dropped for uploads or the image fails to load.
 */
export function resolveImageUrl(url: string | null | undefined): string | undefined {
  const value = url?.trim();
  if (!value) return undefined;
  if (/^https?:\/\//i.test(value)) return value;
  const base = getApiUrl().replace(/\/+$/, "");
  const path = value.startsWith("/") ? value : `/${value}`;
  if (path.startsWith("/uploads/")) return `${base.replace(/\/app$/, "")}${path}`;
  return `${base}${path}`;
}
