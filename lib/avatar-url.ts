import { resolveImageUrl } from "@/lib/resolve-image-url";

/** Turn stored avatar paths (e.g. `/uploads/...`) into absolute URLs for Image `uri`. */
export function resolveAvatarUrl(url: string | null | undefined): string | null {
  return resolveImageUrl(url) ?? null;
}
