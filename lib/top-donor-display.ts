/** Public top-donor row from GET /api/donors/top */
export interface TopDonorNameFields {
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
}

/** Prefer API `name`, then first + last, with a safe fallback. */
export function topDonorDisplayName(d: TopDonorNameFields): string {
  const primary = String(d.name ?? "").trim();
  if (primary) return primary;

  const combined = [d.first_name, d.last_name]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(" ")
    .trim();

  return combined || "Anonymous supporter";
}

export function topDonorInitial(d: TopDonorNameFields): string {
  const label = topDonorDisplayName(d);
  const ch = label.charAt(0);
  return ch && /[a-zA-Z0-9]/.test(ch) ? ch.toUpperCase() : "?";
}
