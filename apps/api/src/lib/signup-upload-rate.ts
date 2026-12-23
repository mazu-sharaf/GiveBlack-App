const buckets = new Map<string, { count: number; windowStart: number }>();

const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_HOUR = 30;

export function assertSignupUploadRateLimit(ip: string): boolean {
  const key = ip || "unknown";
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now - bucket.windowStart > WINDOW_MS) {
    buckets.set(key, { count: 1, windowStart: now });
    return true;
  }
  if (bucket.count >= MAX_PER_HOUR) return false;
  bucket.count += 1;
  return true;
}
