import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(5000),
  API_HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().default(""),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().default(30),
  CORS_ORIGINS: z.string().default("*"),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PRICE_GROWTH: z.string().default("price_1TA2CPBk2z7Pp8h03aNgWKxt"),
  STRIPE_PRICE_INSTITUTIONAL: z.string().default("price_1TA2DnBk2z7Pp8h0GFcDMfQ3"),
  STRIPE_PRODUCT_GROWTH: z.string().default("prod_U8Iotu17CesgKO"),
  STRIPE_PRODUCT_INSTITUTIONAL: z.string().default("prod_U8IpZXR2R0SNHb"),
  /** Free trial days for first-time Growth / Institutional subscriptions. Card required; 0 disables. */
  STRIPE_GROWTH_TRIAL_DAYS: z.coerce.number().default(7),
  /** Stripe PMC id (pmc_...) for donation checkout; uses account default if unset. */
  STRIPE_PAYMENT_METHOD_CONFIGURATION: z.string().optional(),
  CLOUDFLARE_TURNSTILE_SITE_KEY: z.string().optional(),
  CLOUDFLARE_TURNSTILE_SECRET_KEY: z.string().optional(),
  CLOUDFLARE_TURNSTILE_DEV_BYPASS: z.string().optional(),
  PAYMENT_SECURITY_TOKEN_SECRET: z.string().min(32).optional(),
  PAYMENT_DONATION_SESSION_TTL_SECONDS: z.coerce.number().optional(),
  PAYMENT_RATE_LIMIT_WINDOW_MS: z.coerce.number().optional(),
  PAYMENT_RATE_LIMIT_IP_LIMIT: z.coerce.number().optional(),
  PAYMENT_RATE_LIMIT_IDENTITY_LIMIT: z.coerce.number().optional(),
  /** Tighter caps for unauthenticated / Stripe-create endpoints (guest checkout, public checkout, donation-session). */
  PAYMENT_RATE_LIMIT_STRICT_IP_LIMIT: z.coerce.number().optional(),
  PAYMENT_RATE_LIMIT_STRICT_IDENTITY_LIMIT: z.coerce.number().optional(),
  PAYMENT_FAILED_ATTEMPT_LIMIT: z.coerce.number().optional(),
  /** Log-only: max donation amount (USD) counted as “low” for velocity heuristics. Set 0 to disable. */
  PAYMENT_VELOCITY_LOW_USD_MAX: z.coerce.number().optional(),
  /** Log-only: min number of low-$ attempts from same IP in the window to emit suspicious_low_amount_velocity. */
  PAYMENT_VELOCITY_LOW_IP_LOW_COUNT_MIN: z.coerce.number().optional(),
  /** Log-only: min total attempts from same IP in the window before low-$ alert can fire. */
  PAYMENT_VELOCITY_LOW_IP_TOTAL_MIN: z.coerce.number().optional(),
  /** AWS SES transactional email */
  AWS_REGION: z.string().default("us-east-1"),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  SES_FROM_EMAIL: z.string().email().optional(),
  SES_FROM_NAME: z.string().default("GiveBlack"),
  /** Default Reply-To on outbound mail (falls back to SES_FROM_EMAIL). */
  SES_REPLY_TO: z.string().email().optional(),
  SES_CONFIGURATION_SET: z.string().optional(),
  ADMIN_EMAIL: z.string().email().optional(),
  /** Secondary admin notification recipient (charity requests, campaign reviews, etc.). */
  ADMIN_EMAIL_2: z.string().email().optional(),
  APP_URL: z.string().url().optional(),
  /** Site origin for admin deep links in emails (paths are under /admin/...). Optional; falls back to APP_URL. */
  ADMIN_PANEL_URL: z.string().url().optional(),
  SUPPORT_EMAIL: z.string().email().optional(),
  /** Temporary: BCC this address on every outbound email (testing). Remove when done. */
  EMAIL_DEV_COPY: z.string().optional(),
  EMAIL_LOGO_URL: z.string().url().optional(),
  /** Expo access token used for push delivery (preferred name). */
  EXPO_TOKEN: z.string().min(1).optional(),
  /** Back-compat alias for EXPO_TOKEN (some deploy setups use this name). */
  EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
  EXPO_PUBLIC_API_URL: z.string().optional(),
  /** Public App Store / Play Store links for thank-you and marketing pages */
  APP_STORE_URL: z.string().optional(),
  PLAY_STORE_URL: z.string().optional(),
  /** Optional web URL for donor login (e.g. deep link or landing) */
  DONOR_LOGIN_WEB_URL: z.string().optional(),
  /** Comma-separated Google OAuth client IDs (Web, iOS, Android) for id_token audience checks */
  GOOGLE_OAUTH_CLIENT_IDS: z.string().optional(),
  /** Sign in with Apple: usually the iOS bundle id (e.g. com.giveblack.app) */
  APPLE_CLIENT_ID: z.string().optional(),

  /**
   * Admin 2FA encryption key (base64). Required to enable TOTP 2FA at rest.
   * Generate: `openssl rand -base64 32`
   */
  ADMIN_2FA_ENCRYPTION_KEY: z.string().optional(),

  /** Google OAuth client id for Admin web login (Google Identity Services). */
  ADMIN_GOOGLE_CLIENT_ID: z.string().optional(),

  /**
   * Android App Links verification fingerprints (SHA-256), comma-separated.
   * Example: "AA:BB:...:FF,11:22:...:99"
   */
  ANDROID_APP_LINK_SHA256_FINGERPRINTS: z.string().optional(),

  /**
   * Cloudflare R2 object storage for user uploads (charity logos, campaign images, profile photos).
   * Falls back to local disk under apps/api/uploads/ when any value is missing.
   * R2 dashboard → bucket → Settings → S3 API + API token page.
   */
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  /** Public URL prefix for objects (custom domain, e.g. https://images.giveblackapp.com). No trailing slash. */
  R2_PUBLIC_URL: z.string().optional(),
  /** Explicit S3-compatible endpoint. Derived from R2_ACCOUNT_ID when omitted. */
  R2_ENDPOINT: z.string().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
  throw new Error(`Invalid API environment variables:\n${issues}`);
}

export const env = parsed.data;

export function getCorsOrigins(): string[] | true {
  if (env.CORS_ORIGINS.trim() === "*") return true;
  return env.CORS_ORIGINS.split(",").map((v) => v.trim()).filter(Boolean);
}
