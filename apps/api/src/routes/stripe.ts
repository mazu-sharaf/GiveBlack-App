import type { FastifyPluginAsync, FastifyReply } from "fastify";
import type { PoolClient } from "pg";
import type Stripe from "stripe";
import { z } from "zod";
import { db } from "../lib/db.js";
import { env } from "../config/env.js";
import { getStripe, verifyStripeWebhook } from "../services/stripe.js";
import { broadcastChannel } from "../realtime/hub.js";
import {
  donationInsertFromMetadata,
  donationInsertSql,
  donationInsertValues,
  fundSliceMetadata,
  prepareDonationCheckout,
} from "../lib/donation-checkout.js";
import {
  incrementOrgTotalsFromDonation,
  markDonationSucceededWithPayout,
  repairSucceededDonationsLegacyHold,
  syncOrganizationRaisedFromSucceededDonations,
} from "../lib/org-payout-hold.js";
import { stripeId } from "../lib/stripe-ids.js";
import { stripeCheckoutPaymentFields, stripePaymentIntentPaymentFields, stripeSubscriptionCheckoutPaymentFields, stripeSubscriptionPaymentIntentFields, stripeSubscriptionPaymentSettings } from "../lib/stripe-payment-methods.js";
import { TIER_LIMITS } from "../lib/tier-limits.js";
import { resolveOrgForCharityUser } from "../lib/charity-org.js";
import {
  growthTrialDaysConfigured,
  isGrowthTrialEligible,
  isSubscriptionTrialEligible,
  resolveGrowthTrialPeriodDays,
  resolveSubscriptionTrialPeriodDays,
  subscriptionTrialDaysConfigured,
} from "../lib/subscription-trial.js";
import { maybeNotifyOrgSubscriptionPlanUpgrade, notifyDonationFromPaymentIntent } from "../services/user-push.js";
import {
  checkPaymentRateLimit,
  createDonationSessionToken,
  hashPaymentIdentifier,
  logPaymentSecurityEvent,
  normalizePaymentEmail,
  paymentClientIp,
  recordPaymentFailure,
  stripeSecurityMetadata,
  verifyDonationSessionToken,
  verifyTurnstileToken,
} from "../lib/payment-security.js";
import { applyDonationFromSucceededPaymentIntent } from "../lib/apply-donation-success.js";
import {
  FinalizeCheckoutDonationError,
  finalizeDonationFromCheckoutSession,
} from "../lib/finalize-checkout-donation.js";
import { sendGuestDonationReceiptEmail } from "../lib/donation-receipt-email.js";
import {
  SUBSCRIPTION_EXPAND,
  findCustomerSubscriptions,
  invoiceClientSecret,
  isPermanentSyncError,
  orgIdFromInvoice,
  subscriptionIdFromInvoice,
  tierFromSubscription,
  trialAwaitingCard,
  upsertOrgSubscriptionFromStripe,
} from "../lib/org-subscription-sync.js";
import { syncDonationRefundState } from "../lib/donation-refunds.js";

export { TIER_LIMITS };

const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const EMAIL_LIMIT = 5;
const IP_LIMIT = 20;

interface RateLimitBucket {
  count: number;
  windowStart: number;
}

const emailRateLimitMap = new Map<string, RateLimitBucket>();
const ipRateLimitMap = new Map<string, RateLimitBucket>();

function pruneRateLimitMap(map: Map<string, RateLimitBucket>, now: number): void {
  for (const [key, bucket] of map.entries()) {
    if (now - bucket.windowStart >= RATE_LIMIT_WINDOW_MS) {
      map.delete(key);
    }
  }
}

function checkRateLimit(
  map: Map<string, RateLimitBucket>,
  key: string,
  limit: number,
  now: number
): boolean {
  const bucket = map.get(key);
  if (!bucket || now - bucket.windowStart >= RATE_LIMIT_WINDOW_MS) {
    map.set(key, { count: 1, windowStart: now });
    return true;
  }
  if (bucket.count >= limit) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function applyGuestRateLimit(
  email: string,
  ip: string,
): { allowed: boolean; reason?: string } {
  const now = Date.now();
  pruneRateLimitMap(emailRateLimitMap, now);
  pruneRateLimitMap(ipRateLimitMap, now);

  if (!checkRateLimit(ipRateLimitMap, ip, IP_LIMIT, now)) {
    return { allowed: false, reason: "Too many requests from this IP address. Please try again later." };
  }
  if (!checkRateLimit(emailRateLimitMap, email, EMAIL_LIMIT, now)) {
    return { allowed: false, reason: "Too many requests for this email address. Please try again later." };
  }
  return { allowed: true };
}

function priceIdForTier(tier: string): string {
  if (tier === "growth") return env.STRIPE_PRICE_GROWTH;
  if (tier === "institutional") return env.STRIPE_PRICE_INSTITUTIONAL;
  throw new Error(`No price for tier: ${tier}`);
}

function normalizeEmail(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase();
}

function normalizeKey(value: string | null | undefined): string {
  return (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}


const fundCodeFields = {
  organizationalCode: z.string().optional(),
  educationPartnerCode: z.string().optional(),
  sellerCode: z.string().optional(),
  participantId: z.string().uuid().optional(),
  endowmentOptIn: z.boolean().optional().default(false),
  endowmentPct: z.coerce.number().min(0).max(100).optional().default(1),
  isAnonymous: z.boolean().optional().default(false),
};

const createIntentSchema = z.object({
  orgId: z.string().min(1),
  campaignId: z.string().optional(),
  // Coerce from string to number so mobile/web JSON bodies are forgiving
  amount: z.coerce.number().positive(),
  currency: z.string().default("usd"),
  ...fundCodeFields,
  reinvestOptIn: z.boolean().optional().default(false),
  reinvestPct: z.coerce.number().min(0).max(100).optional().default(5),
});

function resolveFundCodeInput(body: {
  organizationalCode?: string;
  educationPartnerCode?: string;
}): string | undefined {
  return body.organizationalCode || body.educationPartnerCode;
}

/** Rejects donations to missing, mismatched, paused or completed campaigns. Sends the reply when invalid. */
async function assertCampaignAcceptsDonations(
  reply: FastifyReply,
  orgId: string,
  campaignId?: string | null
): Promise<boolean> {
  if (!campaignId) return true;
  const res = await db.query(`select status, organization_id from campaigns where id = $1`, [campaignId]);
  const camp = res.rows[0] as { status: string; organization_id: string } | undefined;
  if (!camp) {
    reply.code(404).send({ error: "Campaign not found" });
    return false;
  }
  if (camp.organization_id !== orgId) {
    reply.code(400).send({ error: "Campaign does not belong to this organization" });
    return false;
  }
  if (camp.status !== "active") {
    reply.code(400).send({ error: "This campaign is not accepting donations" });
    return false;
  }
  return true;
}

async function insertPendingDonation(input: {
  orgId: string;
  campaignId?: string | null;
  userId: string | null;
  donorEmail: string | null;
  donorName: string | null;
  amount: number;
  currency: string;
  stripePaymentIntentId: string;
  prepared?: Awaited<ReturnType<typeof prepareDonationCheckout>>;
  organizationalCode?: string;
  educationPartnerCode?: string;
  sellerCode?: string;
  participantId?: string;
  reinvestOptIn?: boolean;
  reinvestPct?: number;
  endowmentOptIn?: boolean;
  endowmentPct?: number;
  isAnonymous?: boolean;
}) {
  const reinvestPct = input.reinvestPct ?? 5;
  const endowmentPct = input.endowmentPct ?? 1;
  const prepared =
    input.prepared ??
    (await prepareDonationCheckout({
    amount: input.amount,
    orgId: input.orgId,
    campaignId: input.campaignId,
    fundCode: resolveFundCodeInput(input),
    sellerCode: input.sellerCode,
    participantId: input.participantId,
    reinvestOptIn: input.reinvestOptIn,
    reinvestPct,
    endowmentOptIn: input.endowmentOptIn,
    endowmentPct,
  }));

  const donIns = await db.query(
    donationInsertSql(),
    donationInsertValues(
      {
        orgId: input.orgId,
        campaignId: input.campaignId || null,
        userId: input.userId,
        donorEmail: input.donorEmail,
        donorName: input.donorName,
        amount: input.amount,
        currency: input.currency,
        status: "pending",
        stripePaymentIntentId: input.stripePaymentIntentId,
        prepared,
        reinvestOptIn: input.reinvestOptIn ?? false,
        endowmentOptIn: input.endowmentOptIn ?? false,
        isAnonymous: input.isAnonymous ?? false,
      },
      reinvestPct,
      endowmentPct
    )
  );

  return {
    donationId: (donIns.rows[0] as { id: string } | undefined)?.id,
    prepared,
  };
}

const donationSessionSchema = z.object({
  orgId: z.string().min(1),
  campaignId: z.string().optional(),
  amount: z.coerce.number().positive(),
  currency: z.string().default("usd"),
  email: z.string().email().optional(),
  source: z.string().max(64).optional().default("donation_form"),
  turnstileToken: z.string().optional(),
  returnUrl: z.string().optional(),
});

const donationCheckoutSchema = z.object({
  orgId: z.string().min(1),
  campaignId: z.string().optional(),
  amount: z.coerce.number().positive(),
  currency: z.string().default("usd"),
  // Optional return URL for mobile deep link back into the app after web checkout
  returnUrl: z.string().min(1).optional(),
  ...fundCodeFields,
  reinvestOptIn: z.boolean().optional().default(false),
  reinvestPct: z.coerce.number().min(0).max(100).optional().default(5),
  donationSessionToken: z.string().optional(),
});

const topupIntentSchema = z.object({
  amount: z.coerce.number().positive(),
  currency: z.string().default("usd"),
});

const checkoutSchema = z.object({
  org_id: z.string().min(1),
  tier: z.enum(["growth", "institutional"]),
  success_url: z.string().url().optional(),
  cancel_url: z.string().url().optional(),
});

const mobileSubscriptionSchema = z.object({
  org_id: z.string().min(1),
  tier: z.enum(["growth", "institutional"]),
});

const syncSubscriptionSchema = z.object({
  org_id: z.string().min(1),
  subscription_id: z.string().min(1).optional(),
});

const syncNativeDonationSchema = z.object({
  paymentIntentId: z.string().min(1),
});

const guestCreateIntentSchema = z.object({
  orgId: z.string().min(1),
  campaignId: z.string().optional(),
  amount: z.coerce.number().positive(),
  currency: z.string().default("usd"),
  email: z.string().email(),
  name: z.string().optional(),
  ...fundCodeFields,
  reinvestOptIn: z.boolean().optional().default(false),
  reinvestPct: z.coerce.number().min(0).max(100).optional().default(5),
  donationSessionToken: z.string().optional(),
});

const guestSyncDonationSchema = z.object({
  paymentIntentId: z.string().min(1),
  email: z.string().email(),
});

const guestDonateCheckoutSchema = z.object({
  orgId: z.string().min(1),
  campaignId: z.string().optional(),
  amount: z.coerce.number().positive(),
  currency: z.string().default("usd"),
  email: z.string().email(),
  name: z.string().optional(),
  ...fundCodeFields,
  reinvestOptIn: z.boolean().optional().default(false),
  reinvestPct: z.coerce.number().min(0).max(100).optional().default(5),
  returnUrl: z.string().optional(),
  donationSessionToken: z.string().optional(),
});

const syncCheckoutSessionSchema = z.object({
  session_id: z.string().min(1),
});

const portalSchema = z.object({
  org_id: z.string().min(1),
  return_url: z.string().url().optional(),
});

function requireStripe(reply: any): ReturnType<typeof getStripe> | null {
  if (!env.STRIPE_SECRET_KEY) {
    reply.code(503).send({ error: "Payment service is not configured. Please contact support." });
    return null;
  }
  return getStripe();
}

export const stripeRoutes: FastifyPluginAsync = async (app) => {
  async function userOwnsOrganization(userId: string, userEmail: string, org: Record<string, unknown>): Promise<boolean> {
    const orgContact = normalizeEmail(org.contact_email as string | null | undefined);
    if (orgContact && orgContact === normalizeEmail(userEmail)) return true;

    // Backward-compatible fallback for organizations created without contact_email:
    // tie ownership through approved charity request(s) for the current user.
    const orgNameKey = normalizeKey(String(org.name || ""));
    const normalizedUserEmail = normalizeEmail(userEmail);
    const fallbackRes = await db.query(
      `select 1
       from charity_requests cr
       where cr.status = 'approved'
         and (
           cr.user_id = $1
           or lower(coalesce(cr.contact_email, '')) = $4
         )
         and (
           regexp_replace(lower(coalesce(cr.charity_name, '')), '[^a-z0-9]', '', 'g') = $2
           or lower(coalesce(cr.contact_email, '')) = $3
         )
       limit 1`,
      [userId, orgNameKey, orgContact, normalizedUserEmail]
    );
    return Boolean(fallbackRes.rowCount && fallbackRes.rowCount > 0);
  }

  async function getOrCreateStripeCustomer(stripe: ReturnType<typeof getStripe>, userId: string): Promise<string> {
    const userRes = await db.query("select email, full_name from users where id = $1", [userId]);
    const u = userRes.rows[0] as { email: string; full_name: string } | undefined;

    const existingRes = await db.query(
      "select stripe_customer_id from user_stripe_customers where user_id = $1",
      [userId]
    );
    const existing = (existingRes.rows[0] as { stripe_customer_id: string } | undefined)?.stripe_customer_id;
    if (existing) {
      try {
        const existingCustomer = await stripe.customers.retrieve(existing);
        if (!("deleted" in existingCustomer) || !existingCustomer.deleted) {
          return existing;
        }
      } catch (err) {
        // Recreate only when Stripe says the customer does not exist for this key.
        if ((err as { code?: string }).code !== "resource_missing") throw err;
      }
    }

    const customer = await stripe.customers.create({
      email: u?.email,
      name: u?.full_name,
      metadata: { userId },
    });

    await db.query(
      `insert into user_stripe_customers (user_id, stripe_customer_id) values ($1, $2)
       on conflict (user_id) do update set stripe_customer_id = excluded.stripe_customer_id`,
      [userId, customer.id]
    );

    return customer.id;
  }

  async function ensureOrgStripeCustomerStored(orgId: string, customerId: string): Promise<void> {
    const subRes = await db.query(
      "select id, stripe_customer_id from org_subscriptions where org_id = $1 order by created_at desc limit 1",
      [orgId]
    );
    const row = subRes.rows[0] as { id: string; stripe_customer_id?: string | null } | undefined;
    if (row?.id) {
      if (!row.stripe_customer_id) {
        await db.query(
          "update org_subscriptions set stripe_customer_id = $2, updated_at = now() where id = $1",
          [row.id, customerId]
        );
      }
      return;
    }
    await db.query(
      `insert into org_subscriptions (org_id, tier, status, stripe_customer_id, updated_at)
       values ($1, 'free', 'active', $2, now())`,
      [orgId, customerId]
    );
  }

  async function getOrCreateOrgStripeCustomer(
    stripe: ReturnType<typeof getStripe>,
    orgId: string,
    orgName: string,
    orgEmail?: string | null
  ): Promise<string> {
    const subRes = await db.query(
      "select stripe_customer_id from org_subscriptions where org_id = $1 and stripe_customer_id is not null order by created_at desc limit 1",
      [orgId]
    );
    const existing = (subRes.rows[0] as Record<string, unknown> | undefined)?.stripe_customer_id as string | null;
    if (existing) {
      try {
        const existingCustomer = await stripe.customers.retrieve(existing);
        if (!("deleted" in existingCustomer) || !existingCustomer.deleted) {
          return existing;
        }
      } catch (err) {
        // Recreate only when Stripe says it does not exist. On a network error a new customer
        // would hide the existing subscription and allow a second one.
        if ((err as { code?: string }).code !== "resource_missing") throw err;
      }
    }

    const customer = await stripe.customers.create({
      name: orgName,
      email: orgEmail || undefined,
      metadata: { org_id: orgId },
    });
    await ensureOrgStripeCustomerStored(orgId, customer.id);
    return customer.id;
  }

  function validateDonationSessionForBody(
    request: typeof app extends never ? never : any,
    reply: any,
    token: string | undefined,
    body: { orgId: string; campaignId?: string; amount: number; currency?: string; email?: string },
    source: string,
    opts?: { consume?: boolean; userId?: string | null }
  ): ReturnType<typeof verifyDonationSessionToken>["payload"] | null {
    const result = verifyDonationSessionToken(
      token,
      {
        orgId: body.orgId,
        campaignId: body.campaignId,
        amount: body.amount,
        currency: body.currency,
        email: body.email,
        userId: opts?.userId || null,
        source,
      },
      { consume: opts?.consume ?? true }
    );
    if (!result.ok) {
      logPaymentSecurityEvent(request.log, "donation_session_rejected", {
        reason: result.reason,
        orgId: body.orgId,
        campaignId: body.campaignId || "",
        emailHash: hashPaymentIdentifier(body.email),
        source,
      });
      reply.code(403).send({ error: result.reason || "Invalid donation session." });
      return null;
    }
    return result.payload || null;
  }

  function assertPaymentRateLimit(
    request: any,
    reply: any,
    action: string,
    input: { email?: string | null; userId?: string | null; sessionId?: string | null; amount?: number | null },
    opts?: { strict?: boolean }
  ): boolean {
    const check = checkPaymentRateLimit({
      action,
      ip: paymentClientIp(request),
      email: input.email,
      userId: input.userId,
      sessionId: input.sessionId,
      amount: input.amount,
      strict: opts?.strict,
      logger: request.log,
    });
    if (!check.allowed) {
      logPaymentSecurityEvent(request.log, "payment_rate_limited", {
        action,
        emailHash: hashPaymentIdentifier(input.email),
        userId: input.userId || "",
        sessionId: input.sessionId || "",
      });
      reply.code(429).send({ error: check.reason || "Too many payment attempts. Please try again later." });
      return false;
    }
    return true;
  }

  async function optionalDonorUserIdFromRequest(request: { headers: { authorization?: string } }): Promise<string | null> {
    const auth = request.headers.authorization;
    if (!auth?.startsWith("Bearer ")) return null;
    try {
      const decoded = (await app.jwt.verify(auth.slice(7))) as { sub?: string; role?: string };
      if (decoded.role === "donor" && decoded.sub) return decoded.sub;
      return null;
    } catch {
      return null;
    }
  }

  app.post("/api/payments/donation-session", async (request, reply) => {
    const body = donationSessionSchema.parse(request.body);
    const ip = paymentClientIp(request);
    const donorUserId = await optionalDonorUserIdFromRequest(request);
    if (!assertPaymentRateLimit(request, reply, "donation-session", {
      email: donorUserId ? null : body.email,
      userId: donorUserId,
      amount: body.amount,
    }, { strict: true })) return;

    const skipTurnstile = body.source === "campaign_page";
    let turnstile: { ok: boolean; reason?: string; bypassed?: boolean };
    if (skipTurnstile) {
      turnstile = { ok: true, bypassed: true };
    } else {
      turnstile = await verifyTurnstileToken({ token: body.turnstileToken, ip, logger: request.log });
      if (!turnstile.ok) {
        return reply.code(403).send({ error: turnstile.reason || "Bot verification failed." });
      }
    }

    const session = createDonationSessionToken({
      orgId: body.orgId,
      campaignId: body.campaignId,
      amount: body.amount,
      currency: body.currency,
      email: donorUserId ? null : body.email,
      userId: donorUserId || null,
      source: body.source,
    });
    logPaymentSecurityEvent(request.log, "donation_session_created", {
      sessionId: session.sessionId,
      orgId: body.orgId,
      campaignId: body.campaignId || "",
      source: body.source,
      emailHash: hashPaymentIdentifier(body.email),
      turnstileBypassed: Boolean(turnstile.bypassed),
    });
    return session;
  });

  app.get("/api/payments/donation-session/challenge", async (request, reply) => {
    const q = donationSessionSchema.parse(request.query);
    const siteKey = env.CLOUDFLARE_TURNSTILE_SITE_KEY || "";
    const returnUrl = q.returnUrl || "";
    const payload = {
      orgId: q.orgId,
      campaignId: q.campaignId,
      amount: q.amount,
      currency: q.currency,
      email: q.email,
      source: q.source || "donation_challenge",
    };
    if (!siteKey && !(env.NODE_ENV !== "production" && env.CLOUDFLARE_TURNSTILE_DEV_BYPASS === "1")) {
      return reply.type("text/html").send("<p>Bot protection is not configured. Please contact support.</p>");
    }
    return reply.type("text/html").send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Verify donation</title><style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;padding:24px;background:#f8fafc;color:#111827}.card{max-width:420px;margin:40px auto;background:#fff;border-radius:16px;padding:24px;box-shadow:0 10px 30px rgba(15,23,42,.12)}button,.btn{display:inline-block;border:0;border-radius:12px;background:#1cbf72;color:#fff;padding:12px 16px;font-weight:700;text-decoration:none}.muted{color:#64748b;font-size:14px;line-height:1.4}.err{color:#b91c1c;margin-top:12px}.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}#widget{min-height:70px;margin-top:16px}</style></head><body><div class="card"><h1>Security check</h1><p>Please complete this quick check before continuing to payment.</p><div id="widget"></div><p id="loading" class="muted">Loading verification...</p><p id="err" class="err"></p><div id="fallback" style="display:none"><p class="muted">If the verification box does not appear, open this page in Safari and continue there.</p><div class="actions"><a class="btn" href="" id="safariLink" target="_blank" rel="noopener">Open in Safari</a><button id="retryBtn" type="button">Retry</button></div></div>${siteKey ? "" : '<button id="devBtn" type="button">Continue in development</button>'}</div><script>
const payload=${JSON.stringify(payload)};
const returnUrl=${JSON.stringify(returnUrl)};
const siteKey=${JSON.stringify(siteKey)};
const errEl=document.getElementById('err');
const loadingEl=document.getElementById('loading');
const fallbackEl=document.getElementById('fallback');
let verificationStarted=false;
let verificationFinished=false;
document.getElementById('safariLink').href=location.href;
function showFallback(msg){
  if(verificationFinished) return;
  if(loadingEl) loadingEl.textContent='';
  if(errEl && msg) errEl.textContent=msg;
  if(fallbackEl) fallbackEl.style.display='block';
}
function finish(token){
  verificationFinished=true;
  const donationSessionPath=location.pathname.replace(/\/challenge\/?$/,'');
  if(loadingEl) loadingEl.textContent='Verification complete. Preparing payment...';
  fetch(donationSessionPath,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...payload,turnstileToken:token||'dev-bypass'})})
    .then(r=>r.json().then(d=>({ok:r.ok,data:d}))).then(({ok,data})=>{
      if(!ok) throw new Error(data.error||'Verification failed');
      if(returnUrl){ const sep=returnUrl.indexOf('?')>=0?'&':'?'; location.href=returnUrl+sep+'donation_session_token='+encodeURIComponent(data.token); }
      else { document.body.innerHTML='<p>Verification complete. Return to GiveBlack to continue.</p>'; }
    }).catch(e=>{showFallback(e.message||'Verification failed');});
}
window.onTurnstile=finish;
window.onTurnstileError=function(){showFallback('Verification could not load. Please open this page in Safari and try again.');};
window.onTurnstileExpired=function(){if(window.turnstile){window.turnstile.reset();}};
window.onTurnstileReady=function(){
  if(!siteKey) return;
  try {
    verificationStarted=true;
    if(loadingEl) loadingEl.textContent='';
    window.turnstile.render('#widget',{
      sitekey: siteKey,
      callback: window.onTurnstile,
      'error-callback': window.onTurnstileError,
      'expired-callback': window.onTurnstileExpired,
      appearance: 'always'
    });
  } catch(e) {
    showFallback('Verification could not start. Please open this page in Safari and try again.');
  }
};
if(siteKey){
  const s=document.createElement('script');
  s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileReady';
  s.async=true;
  s.defer=true;
  s.onerror=function(){showFallback('Verification script could not load. Please open this page in Safari or disable content blockers for this page.');};
  document.head.appendChild(s);
  setTimeout(function(){ if(!verificationFinished && (!window.turnstile || !verificationStarted)){ showFallback('Verification is taking longer than expected. Please open this page in Safari if it does not appear.'); } }, 6000);
  setTimeout(function(){ if(!verificationFinished){ showFallback('The verification box did not appear in this browser. Tap Open in Safari, or tap the compass icon, then continue from Safari.'); } }, 9000);
}
document.getElementById('retryBtn')?.addEventListener('click',()=>location.reload());
document.getElementById('devBtn')?.addEventListener('click',()=>finish('dev-bypass'));
</script></body></html>`);
  });

  app.post(
    "/api/payments/create-intent",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const body = createIntentSchema.parse(request.body);
      const user = request.user as { sub: string };
      const stripe = requireStripe(reply);
      if (!stripe) return;
      if (!assertPaymentRateLimit(request, reply, "create-intent", { userId: user.sub, amount: body.amount })) return;

      const customerId = await getOrCreateStripeCustomer(stripe, user.sub);

      if (!(await assertCampaignAcceptsDonations(reply, body.orgId, body.campaignId))) return;

      const reinvestOptIn = body.reinvestOptIn ?? false;
      const reinvestPct = body.reinvestPct ?? 5;
      const endowmentOptIn = body.endowmentOptIn ?? false;
      const endowmentPct = body.endowmentPct ?? 1;

      const prepared = await prepareDonationCheckout({
        amount: body.amount,
        orgId: body.orgId,
        campaignId: body.campaignId,
        fundCode: resolveFundCodeInput(body),
        sellerCode: body.sellerCode,
        participantId: body.participantId,
        reinvestOptIn,
        reinvestPct,
        endowmentOptIn,
        endowmentPct,
      });

      const donorRow = await db.query(
        `select lower(trim(coalesce(email, ''))) as e, nullif(trim(full_name), '') as full_name
         from users where id = $1`,
        [user.sub]
      );
      const dr = donorRow.rows[0] as { e?: string; full_name?: string } | undefined;
      const donorEmail = String(dr?.e || "").trim() || null;
      const donorName = String(dr?.full_name || "").trim() || null;

      const intentParams: Record<string, unknown> = {
        amount: Math.round(body.amount * 100),
        currency: body.currency,
        customer: customerId,
        ...(await stripePaymentIntentPaymentFields()),
        setup_future_usage: "on_session",
        metadata: {
          orgId: body.orgId,
          campaignId: body.campaignId || "",
          donorUserId: user.sub,
          type: "donation",
          ...stripeSecurityMetadata({
            userId: user.sub,
            donorEmail,
            donorName,
            orgId: body.orgId,
            campaignId: body.campaignId,
            source: "native_donation_intent",
            ip: paymentClientIp(request),
          }),
          ...fundSliceMetadata(prepared, { reinvestPct, endowmentPct }),
          isAnonymous: body.isAnonymous ? "true" : "false",
        },
      };

      const intent = await stripe.paymentIntents.create(intentParams as any);

      const ephemeralKey = await stripe.ephemeralKeys.create(
        { customer: customerId },
        { apiVersion: "2024-04-10" }
      );

      const { donationId: donationRowId } = await insertPendingDonation({
        isAnonymous: body.isAnonymous,
        orgId: body.orgId,
        campaignId: body.campaignId || null,
        userId: user.sub,
        donorEmail,
        donorName,
        amount: body.amount,
        currency: body.currency,
        stripePaymentIntentId: intent.id,
        prepared,
        organizationalCode: body.organizationalCode,
        educationPartnerCode: body.educationPartnerCode,
        sellerCode: body.sellerCode,
        participantId: body.participantId,
        reinvestOptIn,
        reinvestPct,
        endowmentOptIn,
        endowmentPct,
      });
      if (donationRowId) {
        await stripe.paymentIntents.update(intent.id, {
          metadata: {
            ...(intentParams.metadata as Record<string, string>),
            ...stripeSecurityMetadata({
              donationId: donationRowId,
              userId: user.sub,
              donorEmail,
              donorName,
              orgId: body.orgId,
              campaignId: body.campaignId,
              source: "native_donation_intent",
              ip: paymentClientIp(request),
            }),
          },
        });
      }

      return {
        clientSecret: intent.client_secret,
        paymentIntentId: intent.id,
        customerId,
        ephemeralKey: ephemeralKey.secret,
      };
    }
  );

  app.post(
    "/api/payments/donate-checkout",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const body = donationCheckoutSchema.parse(request.body);
      const user = request.user as { sub: string };
      const stripe = requireStripe(reply);
      if (!stripe) return;
      if (!assertPaymentRateLimit(request, reply, "donate-checkout", { userId: user.sub, amount: body.amount })) return;
      if (!(await assertCampaignAcceptsDonations(reply, body.orgId, body.campaignId))) return;

      const customerId = await getOrCreateStripeCustomer(stripe, user.sub);

      const orgRes = await db.query(
        "select name from organizations where id = $1",
        [body.orgId]
      );
      const orgName = (orgRes.rows[0] as Record<string, unknown> | undefined)?.name as string || "Organization";

      let campaignTitle = "";
      if (body.campaignId) {
        const campRes = await db.query(
          "select title from campaigns where id = $1",
          [body.campaignId]
        );
        campaignTitle = (campRes.rows[0] as Record<string, unknown> | undefined)?.title as string || "";
      }

      const description = campaignTitle
        ? `Donation to ${orgName} - ${campaignTitle}`
        : `Donation to ${orgName}`;

      const baseUrl = env.EXPO_PUBLIC_API_URL
        ? env.EXPO_PUBLIC_API_URL.replace(/\/app\/?$/, "").replace(/\/$/, "")
        : `${request.protocol}://${request.hostname}`;

      const successUrl = `${baseUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`;
      const cancelUrl = `${baseUrl}/payment/cancel`;

      const reinvestOptIn = body.reinvestOptIn ?? false;
      const reinvestPct = body.reinvestPct ?? 5;
      const endowmentOptIn = body.endowmentOptIn ?? false;
      const endowmentPct = body.endowmentPct ?? 1;
      const prepared = await prepareDonationCheckout({
        amount: body.amount,
        orgId: body.orgId,
        campaignId: body.campaignId,
        fundCode: resolveFundCodeInput(body),
        sellerCode: body.sellerCode,
        participantId: body.participantId,
        reinvestOptIn,
        reinvestPct,
        endowmentOptIn,
        endowmentPct,
      });

      const checkoutDonorRow = await db.query(
        `select lower(trim(coalesce(email, ''))) as e, nullif(trim(full_name), '') as full_name
         from users where id = $1`,
        [user.sub]
      );
      const cdr = checkoutDonorRow.rows[0] as { e?: string; full_name?: string } | undefined;
      const checkoutDonorEmail = String(cdr?.e || "").trim() || null;
      const checkoutDonorName = String(cdr?.full_name || "").trim() || null;

      const donationMeta = {
        orgId: body.orgId,
        campaignId: body.campaignId || "",
        donorUserId: user.sub,
        type: "donation",
        ...stripeSecurityMetadata({
          userId: user.sub,
          donorEmail: checkoutDonorEmail,
          donorName: checkoutDonorName,
          orgId: body.orgId,
          campaignId: body.campaignId,
          source: "donate_checkout",
          ip: paymentClientIp(request),
        }),
        ...fundSliceMetadata(prepared, { reinvestPct, endowmentPct }),
          isAnonymous: body.isAnonymous ? "true" : "false",
      };

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        customer: customerId,
        ...(await stripeCheckoutPaymentFields()),
        line_items: [
          {
            price_data: {
              currency: body.currency,
              unit_amount: Math.round(body.amount * 100),
              product_data: {
                name: description,
              },
            },
            quantity: 1,
          },
        ],
        payment_intent_data: {
          metadata: donationMeta,
          receipt_email: checkoutDonorEmail || undefined,
        },
        customer_email: customerId ? undefined : checkoutDonorEmail || undefined,
        success_url: successUrl,
        cancel_url: cancelUrl,
        metadata: donationMeta,
      });

      const piIdAfterCreate = stripeId(session.payment_intent);
      const donationStripeKey = piIdAfterCreate ?? session.id;
      if (piIdAfterCreate) {
        await stripe.paymentIntents.update(piIdAfterCreate, {
          metadata: {
            ...Object.fromEntries(Object.entries(donationMeta).map(([k, v]) => [k, String(v ?? "")])),
            checkoutSessionId: session.id,
          },
        });
      }

      const { donationId: donationRowIdCheckout } = await insertPendingDonation({
        isAnonymous: body.isAnonymous,
        orgId: body.orgId,
        campaignId: body.campaignId || null,
        userId: user.sub,
        donorEmail: checkoutDonorEmail,
        donorName: checkoutDonorName,
        amount: body.amount,
        currency: body.currency,
        stripePaymentIntentId: donationStripeKey,
        prepared,
        organizationalCode: body.organizationalCode,
        educationPartnerCode: body.educationPartnerCode,
        sellerCode: body.sellerCode,
        participantId: body.participantId,
        reinvestOptIn,
        reinvestPct,
        endowmentOptIn,
        endowmentPct,
      });
      if (donationRowIdCheckout) {
        const sec = stripeSecurityMetadata({
          donationId: donationRowIdCheckout,
          userId: user.sub,
          donorEmail: checkoutDonorEmail,
          donorName: checkoutDonorName,
          orgId: body.orgId,
          campaignId: body.campaignId,
          source: "donate_checkout",
          ip: paymentClientIp(request),
        });
        const mergedPi = {
          ...Object.fromEntries(Object.entries(donationMeta).map(([k, v]) => [k, String(v ?? "")])),
          ...sec,
          checkoutSessionId: session.id,
        };
        if (piIdAfterCreate) {
          await stripe.paymentIntents.update(piIdAfterCreate, { metadata: mergedPi });
        }
        await stripe.checkout.sessions.update(session.id, {
          metadata: {
            ...Object.fromEntries(Object.entries(donationMeta).map(([k, v]) => [k, String(v ?? "")])),
            donationId: donationRowIdCheckout,
          },
        });
      }

      return { url: session.url, sessionId: session.id };
    }
  );

  app.get("/api/payments/checkout-status", async (request, reply) => {
    const q = request.query as { session_id?: string };
    const sessionId = q.session_id;
    if (!sessionId) {
      return reply.code(400).send({ error: "Missing session_id" });
    }

    const stripe = requireStripe(reply);
    if (!stripe) return;

    try {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      const paymentIntentId = stripeId(session.payment_intent as string | { id?: string } | null);
      type DonationRow = {
        id: string;
        status: string;
        amount: number;
        currency: string;
        org_id: string | null;
        campaign_id: string | null;
        org_name: string | null;
        donor_name: string | null;
        is_anonymous: boolean;
        paid_at: string | null;
        created_at: string | null;
        stripe_payment_intent_id: string | null;
        platform_fee_amount: number | null;
        reinvest_amount: number | null;
        endowment_amount: number | null;
        net_amount_cents: number | null;
      };
      let donationOut: DonationRow | null = null;

      const tryDonationLookup = async (key: string): Promise<void> => {
        const donRes = await db.query(
          `select d.id, d.org_id, d.campaign_id, d.amount, d.currency, d.status,
                  d.stripe_payment_intent_id,
                  d.donor_name, d.is_anonymous, d.paid_at, d.created_at,
                  d.platform_fee_amount, d.reinvest_amount, d.endowment_amount, d.net_amount_cents,
                  o.name as org_name
           from donations
           d
           left join campaigns c on c.id = d.campaign_id
           left join organizations o on o.id = coalesce(d.org_id, c.organization_id)
           where d.stripe_payment_intent_id = $1
           limit 1`,
          [key]
        );
        if (donRes.rowCount && donRes.rows[0]) {
          const row = donRes.rows[0] as Record<string, unknown>;
          const netCents = row.net_amount_cents != null ? Number(row.net_amount_cents) : null;
          donationOut = {
            id: String(row.id ?? ""),
            status: String(row.status ?? ""),
            amount: Number(row.amount),
            currency: String(row.currency ?? "usd"),
            org_id: (row.org_id as string | null) ?? null,
            campaign_id: (row.campaign_id as string | null) ?? null,
            org_name: row.org_name ? String(row.org_name) : null,
            donor_name: row.donor_name ? String(row.donor_name) : null,
            is_anonymous: Boolean(row.is_anonymous),
            paid_at: row.paid_at ? String(row.paid_at) : null,
            created_at: row.created_at ? String(row.created_at) : null,
            stripe_payment_intent_id: row.stripe_payment_intent_id ? String(row.stripe_payment_intent_id) : null,
            platform_fee_amount: row.platform_fee_amount != null ? Number(row.platform_fee_amount) : null,
            reinvest_amount: row.reinvest_amount != null ? Number(row.reinvest_amount) : null,
            endowment_amount: row.endowment_amount != null ? Number(row.endowment_amount) : null,
            net_amount_cents: netCents,
          };
        }
      };

      if (paymentIntentId) {
        await tryDonationLookup(paymentIntentId);
      }
      if (!donationOut) {
        await tryDonationLookup(sessionId);
      }

      const sess = session as { payment_status?: string; amount_total?: number | null; currency?: string | null };
      const donationForResponse = donationOut as DonationRow | null;
      return {
        sessionId,
        paymentStatus: sess.payment_status,
        amountTotal: typeof sess.amount_total === "number" ? sess.amount_total / 100 : null,
        currency: sess.currency || donationForResponse?.currency || "usd",
        donation: donationForResponse,
      };
    } catch (e: any) {
      request.log.error({ err: e }, "Failed to fetch checkout session status");
      return reply.code(400).send({ error: "Invalid or expired session" });
    }
  });

  app.get("/api/payments/checkout-success", async (request, reply) => {
    const q = request.query as { session_id?: string };
    const sessionId = q.session_id ? String(q.session_id) : "";

    if (sessionId && env.STRIPE_SECRET_KEY) {
      try {
        const stripe = getStripe();
        const fin = await finalizeDonationFromCheckoutSession(stripe, sessionId, app.log);
        notifyDonationFromPaymentIntent(fin.paymentIntentId).catch((err) => {
          request.log.error({ err }, "notifyDonationFromPaymentIntent checkout-success");
        });
      } catch (e: unknown) {
        request.log.warn({ err: e, sessionId }, "checkout-success: finalize skipped or failed");
      }
    }

    // Deep link scheme intercepted by ASWebAuthenticationSession (openAuthSessionAsync).
    // giveblack://payment/success is the redirect URL the mobile app listens for.
    const deepLink = sessionId
      ? `giveblack://payment/success?session_id=${encodeURIComponent(sessionId)}`
      : `giveblack://payment/success`;

    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Cache-Control", "no-store, max-age=0")
      .header("Pragma", "no-cache")
      .send(`<!DOCTYPE html>
<html><head><title>Payment Successful</title>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>
  *{margin:0;padding:0;box-sizing:border-box;}
  body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0a0a0a;color:#fff;}
  .card{text-align:center;padding:40px;max-width:480px;}
  .icon{font-size:64px;margin-bottom:16px;}
  h1{font-size:24px;margin-bottom:8px;}
  p{color:#999;font-size:16px;margin-bottom:20px;line-height:1.5;}
  .btn{display:inline-block;background:#1cbf72;color:#fff;padding:14px 32px;border-radius:12px;font-size:16px;text-decoration:none;font-weight:600;}
  .hint{color:#555;font-size:13px;margin-top:16px;}
</style>
<script>window.location.href=${JSON.stringify(deepLink)};</script>
</head><body>
  <div class="card">
    <div class="icon">&#10003;</div>
    <h1>Payment Successful</h1>
    <p>Thank you for your donation. Returning you to the GiveBlack app…</p>
    <a href=${JSON.stringify(deepLink)} class="btn">Open GiveBlack</a>
    <p class="hint">If the app does not open, tap the button above.</p>
  </div>
</body></html>`);
  });

  app.get("/api/payments/checkout-cancel", async (request, reply) => {
    const deepLink = `giveblack://payment/cancel`;

    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Cache-Control", "no-store, max-age=0")
      .header("Pragma", "no-cache")
      .send(`<!DOCTYPE html>
<html><head><title>Payment Cancelled</title>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>
  *{margin:0;padding:0;box-sizing:border-box;}
  body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0a0a0a;color:#fff;}
  .card{text-align:center;padding:40px;max-width:480px;}
  .icon{font-size:64px;margin-bottom:16px;}
  h1{font-size:24px;margin-bottom:8px;}
  p{color:#999;font-size:16px;margin-bottom:20px;line-height:1.5;}
  .btn{display:inline-block;background:#1cbf72;color:#fff;padding:14px 32px;border-radius:12px;font-size:16px;text-decoration:none;font-weight:600;}
  .hint{color:#555;font-size:13px;margin-top:16px;}
</style>
<script>window.location.href=${JSON.stringify(deepLink)};</script>
</head><body>
  <div class="card">
    <div class="icon">&#10007;</div>
    <h1>Payment Cancelled</h1>
    <p>Your donation was not processed. Tap below to return to the app.</p>
    <a href=${JSON.stringify(deepLink)} class="btn">Return to GiveBlack</a>
    <p class="hint">If the app does not open, tap the button above.</p>
  </div>
</body></html>`);
  });

  // Primary Stripe Checkout return pages — used by all mobile (iOS/Android) checkout flows.
  // Nginx routes /payment/* to this API (see deploy/nginx-giveblackapp.com.conf).
  // ASWebAuthenticationSession / Chrome Custom Tab intercepts the giveblack:// redirect below.
  app.get("/payment/success", async (request, reply) => {
    const q = request.query as { session_id?: string };
    const sessionId = q.session_id ? String(q.session_id) : "";

    if (sessionId && env.STRIPE_SECRET_KEY) {
      try {
        const stripe = getStripe();
        const fin = await finalizeDonationFromCheckoutSession(stripe, sessionId, app.log);
        notifyDonationFromPaymentIntent(fin.paymentIntentId).catch((err) => {
          request.log.error({ err }, "notifyDonationFromPaymentIntent payment/success");
        });
      } catch (e: unknown) {
        request.log.warn({ err: e, sessionId }, "payment/success: finalize skipped or failed");
      }
    }

    const deepLink = sessionId
      ? `giveblack://payment/success?session_id=${encodeURIComponent(sessionId)}`
      : `giveblack://payment/success`;

    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Cache-Control", "no-store, max-age=0")
      .header("Pragma", "no-cache")
      .send(`<!DOCTYPE html>
<html><head><title>Payment Successful</title>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta http-equiv="refresh" content="0; url=${deepLink}"/>
<style>
  *{margin:0;padding:0;box-sizing:border-box;}
  body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0a0a0a;color:#fff;}
  .card{text-align:center;padding:40px;max-width:480px;}
  .icon{font-size:64px;margin-bottom:16px;}
  h1{font-size:24px;margin-bottom:8px;}
  p{color:#999;font-size:16px;margin-bottom:20px;line-height:1.5;}
  .btn{display:inline-block;background:#1cbf72;color:#fff;padding:14px 32px;border-radius:12px;font-size:16px;text-decoration:none;font-weight:600;}
  .hint{color:#555;font-size:13px;margin-top:16px;}
</style>
<script>window.location.replace(${JSON.stringify(deepLink)});</script>
</head><body>
  <div class="card">
    <div class="icon">&#10003;</div>
    <h1>Payment Successful</h1>
    <p>Thank you for your donation. Returning you to the GiveBlack app…</p>
    <a href="${deepLink}" class="btn">Open GiveBlack</a>
    <p class="hint">If the app does not open, tap the button above.</p>
  </div>
</body></html>`);
  });

  app.get("/payment/cancel", async (request, reply) => {
    const deepLink = `giveblack://payment/cancel`;

    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Cache-Control", "no-store, max-age=0")
      .header("Pragma", "no-cache")
      .send(`<!DOCTYPE html>
<html><head><title>Payment Cancelled</title>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta http-equiv="refresh" content="0; url=${deepLink}"/>
<style>
  *{margin:0;padding:0;box-sizing:border-box;}
  body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0a0a0a;color:#fff;}
  .card{text-align:center;padding:40px;max-width:480px;}
  .icon{font-size:64px;margin-bottom:16px;}
  h1{font-size:24px;margin-bottom:8px;}
  p{color:#999;font-size:16px;margin-bottom:20px;line-height:1.5;}
  .btn{display:inline-block;background:#1cbf72;color:#fff;padding:14px 32px;border-radius:12px;font-size:16px;text-decoration:none;font-weight:600;}
  .hint{color:#555;font-size:13px;margin-top:16px;}
</style>
<script>window.location.replace(${JSON.stringify(deepLink)});</script>
</head><body>
  <div class="card">
    <div class="icon">&#10007;</div>
    <h1>Payment Cancelled</h1>
    <p>Your donation was not processed. Tap below to return to the app.</p>
    <a href="${deepLink}" class="btn">Return to GiveBlack</a>
    <p class="hint">If the app does not open, tap the button above.</p>
  </div>
</body></html>`);
  });

  app.get("/api/payments/guest-checkout-success", async (request, reply) => {
    const q = request.query as { session_id?: string };
    const sessionId = q.session_id;

    const baseUrl = env.EXPO_PUBLIC_API_URL
      ? env.EXPO_PUBLIC_API_URL.replace(/\/app\/?$/, "").replace(/\/$/, "")
      : `${request.protocol}://${request.hostname}`;
    const signupUrl = `${baseUrl}/donor-signup`;

    const stripe = requireStripe(reply);
    if (!stripe || !sessionId) {
      return reply.type("text/html").send(`
        <!DOCTYPE html>
        <html><head><title>Payment Successful</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #0a0a0a; color: #fff; }
          .card { text-align: center; padding: 40px; max-width: 480px; }
          .icon { font-size: 64px; margin-bottom: 16px; }
          h1 { font-size: 24px; margin-bottom: 8px; }
          p { color: #999; font-size: 16px; margin-bottom: 24px; }
          .btn { background: #1cbf72; color: #fff; border: none; padding: 14px 32px; border-radius: 12px; font-size: 16px; cursor: pointer; text-decoration: none; display: inline-block; margin-top: 8px; }
        </style>
        </head><body>
          <div class="card">
            <div class="icon">&#10003;</div>
            <h1>Payment Successful</h1>
            <p>Thank you for your donation! A receipt will be sent to your email.</p>
            <p>Create a free account to track your donations and access donor features.</p>
            <a href="${signupUrl}" class="btn">Create Free Account</a>
          </div>
        </body></html>
      `);
    }

    let guestEmailForReceipt: string | null = null;
    let orgNameForReceipt: string | null = null;
    let amountForReceipt: number | null = null;
    let guestNotifyPaymentIntentId: string | null = null;

    const escapeHtml = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

    try {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      const md = (session.metadata || {}) as Record<string, string>;
      guestEmailForReceipt = md.donorEmail || null;

      if (session.payment_status === "paid") {
        const piId = stripeId(session.payment_intent as string | { id?: string } | null);
        if (piId) {
          const donStatusRes = await db.query(
            `select status from donations
             where stripe_payment_intent_id = $1 or stripe_payment_intent_id = $2
             order by created_at desc limit 1`,
            [piId, sessionId]
          );
          const wasPending = (donStatusRes.rows[0] as { status?: string } | undefined)?.status === "pending";

          const client = await db.connect();
          let guestFinalizeOk = false;
          try {
            await client.query("BEGIN");
            await client.query(
              `update donations set stripe_payment_intent_id = $1
               where stripe_payment_intent_id = $2 and status = 'pending'`,
              [piId, sessionId]
            );
            const piObj = await stripe.paymentIntents.retrieve(piId);
            await applyDonation(client, piObj as unknown as Record<string, unknown>);
            await client.query("COMMIT");
            guestFinalizeOk = true;
          } catch (e) {
            await client.query("ROLLBACK").catch(() => {});
            request.log.error({ err: e }, "guest-checkout-success: finalize failed");
          } finally {
            client.release();
          }
          if (guestFinalizeOk) guestNotifyPaymentIntentId = piId;

          if (wasPending && guestEmailForReceipt && md.orgId) {
            const amountForReceipt = session.amount_total ? session.amount_total / 100 : null;
            if (amountForReceipt !== null) {
              await sendGuestDonationReceiptEmail({
                to: guestEmailForReceipt,
                orgId: md.orgId,
                amount: amountForReceipt,
                logger: request.log,
              });
            }
          }
        }
      }
    } catch (e) {
      request.log.error({ err: e }, "guest-checkout-success: session retrieval failed");
    }

    if (guestNotifyPaymentIntentId) {
      notifyDonationFromPaymentIntent(guestNotifyPaymentIntentId).catch((err) => {
        request.log.error({ err }, "notifyDonationFromPaymentIntent guest-checkout-success");
      });
    }

    const safeEmail = guestEmailForReceipt ? escapeHtml(guestEmailForReceipt) : null;

    return reply.type("text/html").send(`
      <!DOCTYPE html>
      <html><head><title>Payment Successful</title>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #0a0a0a; color: #fff; }
        .card { text-align: center; padding: 40px; max-width: 480px; width: 100%; box-sizing: border-box; }
        .icon { font-size: 64px; margin-bottom: 16px; color: #1cbf72; }
        h1 { font-size: 24px; margin-bottom: 8px; }
        p { color: #999; font-size: 16px; margin-bottom: 16px; }
        .highlight { color: #1cbf72; }
        .divider { border: none; border-top: 1px solid #222; margin: 24px 0; }
        .upsell { background: #111; border: 1px solid #222; border-radius: 16px; padding: 24px; margin-bottom: 24px; }
        .upsell h2 { font-size: 18px; margin: 0 0 8px 0; color: #fff; }
        .upsell p { color: #999; font-size: 14px; margin: 0 0 16px 0; }
        .btn { background: #1cbf72; color: #fff; border: none; padding: 14px 32px; border-radius: 12px; font-size: 16px; cursor: pointer; text-decoration: none; display: inline-block; font-weight: 600; }
      </style>
      </head><body>
        <div class="card">
          <div class="icon">&#10003;</div>
          <h1>Donation Complete!</h1>
          ${safeEmail ? `<p>A receipt is being sent to <span class="highlight">${safeEmail}</span>.</p>` : "<p>Thank you for your donation!</p>"}
          <hr class="divider" />
          <div class="upsell">
            <h2>Track your giving</h2>
            <p>Create a free GiveBlack account to see your donation history, download receipts, and support more causes.</p>
            <a href="${signupUrl}" class="btn">Create Free Account</a>
          </div>
        </div>
      </body></html>
    `);
  });

  app.post(
    "/api/payments/topup-intent",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const body = topupIntentSchema.parse(request.body);
      const user = request.user as { sub: string };
      const stripe = requireStripe(reply);
      if (!stripe) return;
      if (!assertPaymentRateLimit(request, reply, "topup-intent", { userId: user.sub, amount: body.amount })) return;

      const customerId = await getOrCreateStripeCustomer(stripe, user.sub);

      const intent = await stripe.paymentIntents.create({
        amount: Math.round(body.amount * 100),
        currency: body.currency,
        customer: customerId,
        ...(await stripePaymentIntentPaymentFields()),
        metadata: {
          userId: user.sub,
          type: "wallet_topup",
          ...stripeSecurityMetadata({
            userId: user.sub,
            source: "wallet_topup_intent",
            ip: paymentClientIp(request),
          }),
        },
      });

      const ephemeralKey = await stripe.ephemeralKeys.create(
        { customer: customerId },
        { apiVersion: "2024-04-10" }
      );

      return {
        clientSecret: intent.client_secret,
        paymentIntentId: intent.id,
        customerId,
        ephemeralKey: ephemeralKey.secret,
      };
    }
  );

  app.post(
    "/api/payments/topup-checkout",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const body = topupIntentSchema.parse(request.body);
      const user = request.user as { sub: string };
      const stripe = requireStripe(reply);
      if (!stripe) return;

      const customerId = await getOrCreateStripeCustomer(stripe, user.sub);

      const baseUrl = env.EXPO_PUBLIC_API_URL
        ? env.EXPO_PUBLIC_API_URL.replace(/\/app\/?$/, "").replace(/\/$/, "")
        : `${request.protocol}://${request.hostname}`;

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        customer: customerId,
        ...(await stripeCheckoutPaymentFields()),
        line_items: [
          {
            price_data: {
              currency: body.currency,
              unit_amount: Math.round(body.amount * 100),
              product_data: {
                name: `GiveBlack Wallet Top-up - $${body.amount}`,
              },
            },
            quantity: 1,
          },
        ],
        payment_intent_data: {
          metadata: {
            userId: user.sub,
            type: "wallet_topup",
            ...stripeSecurityMetadata({
              userId: user.sub,
              source: "wallet_topup_checkout",
              ip: paymentClientIp(request),
            }),
          },
        },
        success_url: `${baseUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/payment/cancel`,
      });

      return { url: session.url, sessionId: session.id };
    }
  );

  app.get("/api/account/transactions", { preHandler: [app.authenticate] }, async (request, reply) => {
    const user = request.user as { sub: string };
    const userRes = await db.query(
      "select lower(trim(coalesce(email, ''))) as email from users where id = $1",
      [user.sub]
    );
    const userEmail = String((userRes.rows[0] as { email?: string } | undefined)?.email || "");
    const historyRes = await db.query(
      `select
         d.id::text as id,
         d.amount::numeric as amount,
         'donation'::text as type,
         coalesce(nullif(o.name, ''), nullif(d.message, ''), 'Donation')::text as title,
         d.status::text as status,
         d.created_at as date,
         o.name::text as org_name,
         c.title::text as campaign_title,
         coalesce(d.refunded_amount, 0)::numeric as refunded_amount
       from donations d
       left join campaigns c on c.id = d.campaign_id
       left join organizations o on o.id = coalesce(d.org_id, c.organization_id)
       where (
         d.user_id = $1::uuid
         or (
           $2 <> ''
           and lower(trim(coalesce(d.donor_email, ''))) = $2
           and (d.user_id is null or d.user_id = $1::uuid)
         )
       )

       union all

       select
         t.id::text as id,
         t.amount::numeric as amount,
         coalesce(nullif(t.type, ''), 'topup')::text as type,
         coalesce(nullif(t.description, ''), 'Wallet top-up')::text as title,
         'succeeded'::text as status,
         t.created_at as date,
         null::text as org_name,
         null::text as campaign_title,
         0::numeric as refunded_amount
       from transactions t
       where t.user_id = $1::uuid

       order by date desc`,
      [user.sub, userEmail]
    );

    const transactions = historyRes.rows.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        id: String(r.id ?? ""),
        amount: Number(r.amount ?? 0),
        type: String(r.type ?? "transaction"),
        title: String(r.title ?? "Transaction"),
        status: String(r.status ?? "pending"),
        date: String(r.date ?? ""),
        org_name: r.org_name ? String(r.org_name) : undefined,
        campaign_title: r.campaign_title ? String(r.campaign_title) : undefined,
        refunded_amount: Number(r.refunded_amount ?? 0),
      };
    });

    return { transactions };
  });

  function subscriptionBelongsToOrg(subscription: unknown, orgId: string): boolean {
    const owner = (subscription as Stripe.Subscription | null)?.metadata?.org_id;
    return !owner || owner === orgId;
  }

  function sendCardError(reply: FastifyReply, err: unknown) {
    const e = err as { type?: string; code?: string; message?: string };
    if (e.type === "StripeCardError" || e.code === "subscription_payment_intent_requires_action") {
      return reply.code(402).send({
        error: `Your card was not charged and your plan has not changed. ${
          e.type === "StripeCardError" && e.message ? e.message : "Your bank needs you to confirm this payment."
        } Update your card in Manage billing, then try again.`,
        code: "CARD_DECLINED",
      });
    }
    throw err;
  }

  /** Moves the existing subscription to another plan. If the card fails, Stripe leaves the plan as it was. */
  async function changeSubscriptionPlan(
    stripe: Stripe,
    current: Stripe.Subscription,
    orgId: string,
    tier: string,
    prorationDate?: number
  ): Promise<Stripe.Subscription> {
    const priceId = priceIdForTier(tier);
    const item = current.items.data[0];
    if (!item) throw new Error("Subscription has no plan item");
    if (item.price.id === priceId) {
      return stripe.subscriptions.retrieve(current.id, { expand: SUBSCRIPTION_EXPAND });
    }
    return stripe.subscriptions.update(current.id, {
      items: [{ id: item.id, price: priceId }],
      proration_behavior: "always_invoice",
      payment_behavior: "error_if_incomplete",
      ...(prorationDate && current.status !== "trialing" ? { proration_date: prorationDate } : {}),
      metadata: { org_id: orgId, tier },
      expand: SUBSCRIPTION_EXPAND,
    });
  }

  /** Loads the organization when the caller may manage its billing, otherwise replies with the error. */
  async function authorizeOrgBilling(reply: FastifyReply, userId: string, orgId: string) {
    const orgRes = await db.query("select id, name, contact_email from organizations where id = $1", [orgId]);
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) {
      reply.code(404).send({ error: "Organization not found" });
      return null;
    }
    const userRes = await db.query("select email, role from users where id = $1", [userId]);
    const caller = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!caller) {
      reply.code(401).send({ error: "User not found" });
      return null;
    }
    if (caller.role !== "admin" && !(await userOwnsOrganization(userId, caller.email, org))) {
      reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
      return null;
    }
    const custRes = await db.query(
      `select stripe_customer_id from org_subscriptions
       where org_id = $1 and stripe_customer_id is not null order by created_at desc limit 1`,
      [orgId]
    );
    const customerId = (custRes.rows[0] as { stripe_customer_id: string } | undefined)?.stripe_customer_id ?? null;
    return { org, customerId };
  }

  /** Step 1 (confirm: false) returns today's exact charge. Step 2 (confirm: true) makes the change. */
  app.post("/api/subscriptions/change-plan", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = z
      .object({
        org_id: z.string().min(1),
        tier: z.enum(["growth", "institutional"]),
        confirm: z.boolean().default(false),
        proration_date: z.number().int().positive().optional(),
      })
      .parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;
    const billing = await authorizeOrgBilling(reply, user.sub, body.org_id);
    if (!billing) return reply;
    const live = billing.customerId
      ? (await findCustomerSubscriptions(stripe, billing.customerId, body.org_id)).live
      : null;
    if (!live || trialAwaitingCard(live as unknown as Record<string, unknown>)) {
      return reply.code(400).send({ error: "No paid plan to change. Choose a plan to start one." });
    }
    if (live.status === "past_due" || live.status === "unpaid") {
      return reply.code(409).send({
        error: "Your last payment did not go through. Update your card in Manage billing first.",
        code: "PAYMENT_REQUIRED",
      });
    }
    if (tierFromSubscription(live as unknown as Record<string, unknown>) === body.tier) {
      return reply.code(409).send({ error: "Your organization is already on this plan.", code: "SUBSCRIPTION_EXISTS" });
    }

    const now = Math.floor(Date.now() / 1000);
    if (!body.confirm) {
      const preview = await stripe.invoices.createPreview({
        customer: billing.customerId as string,
        subscription: live.id,
        subscription_details: {
          items: [{ id: live.items.data[0].id, price: priceIdForTier(body.tier) }],
          proration_behavior: "always_invoice",
          ...(live.status === "trialing" ? {} : { proration_date: now }),
        },
      });
      const trialing = live.status === "trialing";
      return {
        tier: body.tier,
        trialing,
        due_today_cents: trialing ? 0 : Math.max(0, preview.amount_due),
        credit_cents: trialing ? 0 : Math.max(0, -preview.total),
        proration_date: now,
      };
    }

    const quoted = body.proration_date;
    const prorationDate = quoted && quoted <= now && now - quoted < 3600 ? quoted : now;
    let updated: Stripe.Subscription;
    try {
      updated = await changeSubscriptionPlan(stripe, live, body.org_id, body.tier, prorationDate);
    } catch (err) {
      return sendCardError(reply, err);
    }
    const saved = await upsertOrgSubscriptionFromStripe(updated as unknown as Record<string, unknown>, body.org_id);
    return { success: true, subscription: { tier: saved.tier, status: saved.status, current_period_end: saved.currentPeriodEnd } };
  });

  /** Billing history and the card on file, straight from Stripe. */
  app.get("/api/subscriptions/billing-history", { preHandler: [app.authenticate] }, async (request, reply) => {
    const { org_id } = z.object({ org_id: z.string().min(1) }).parse(request.query);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;
    const billing = await authorizeOrgBilling(reply, user.sub, org_id);
    if (!billing) return reply;
    if (!billing.customerId) return { invoices: [], card: null };
    const [invoices, methods] = await Promise.all([
      stripe.invoices.list({ customer: billing.customerId, limit: 24 }),
      stripe.paymentMethods.list({ customer: billing.customerId, type: "card", limit: 1 }),
    ]);
    const card = methods.data[0]?.card;
    return {
      invoices: invoices.data
        .filter((inv) => inv.status !== "draft" && inv.status !== "void")
        .map((inv) => ({
          id: inv.id,
          number: inv.number,
          date: new Date(inv.created * 1000).toISOString(),
          description: inv.lines?.data?.[0]?.description || "GiveBlack plan",
          amount_cents: inv.status === "paid" ? inv.amount_paid : inv.amount_due,
          status: inv.status,
          url: inv.hosted_invoice_url ?? null,
          pdf: inv.invoice_pdf ?? null,
        })),
      card: card ? { brand: card.brand, last4: card.last4, exp_month: card.exp_month, exp_year: card.exp_year } : null,
    };
  });

  app.post("/api/subscriptions/create-checkout", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = checkoutSchema.parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;
    if (!assertPaymentRateLimit(request, reply, "subscription-checkout", { userId: user.sub })) return;

    const orgRes = await db.query(
      "select id, name, contact_email, stripe_account_id from organizations where id = $1",
      [body.org_id]
    );
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) return reply.code(404).send({ error: "Organization not found" });

    const userRes = await db.query("select email, role from users where id = $1", [user.sub]);
    const callerUser = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!callerUser) return reply.code(401).send({ error: "User not found" });
    const isAdmin = callerUser.role === "admin";
    const isOrgOwner = await userOwnsOrganization(user.sub, callerUser.email, org);
    if (!isAdmin && !isOrgOwner) {
      return reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
    }

    const customerId = await getOrCreateOrgStripeCustomer(
      stripe,
      body.org_id,
      org.name as string,
      (org.contact_email as string) || null
    );
    await ensureOrgStripeCustomerStored(body.org_id, customerId);

    const existingSubs = await findCustomerSubscriptions(stripe, customerId, body.org_id);
    if (existingSubs.live) {
      const saved = await upsertOrgSubscriptionFromStripe(existingSubs.live as unknown as Record<string, unknown>, body.org_id);
      const needsCard = saved.status === "past_due" || saved.status === "unpaid";
      if (!trialAwaitingCard(existingSubs.live as unknown as Record<string, unknown>)) {
        return reply.code(409).send({
          error: needsCard
            ? "Your last payment did not go through. Update your card in Manage billing to restore your plan."
            : saved.tier === body.tier
              ? "Your organization is already on this plan."
              : "Your organization already has a paid plan. Use Change plan so you are not billed twice.",
          code: needsCard ? "PAYMENT_REQUIRED" : "SUBSCRIPTION_EXISTS",
        });
      }
      // A trial that never got a card: close it so this checkout becomes the only subscription.
      await stripe.subscriptions.cancel(existingSubs.live.id);
    }
    for (const stale of existingSubs.incomplete) {
      await stripe.subscriptions.cancel(stale.id);
    }

    const priceId = priceIdForTier(body.tier);
    const trialPeriodDays = await resolveGrowthTrialPeriodDays(body.org_id, body.tier);
    const successUrl = body.success_url || `${request.headers.origin || request.headers.referer || "https://giveblackapp.com"}/subscription-success?session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = body.cancel_url || `${request.headers.origin || request.headers.referer || "https://giveblackapp.com"}/subscription-cancel`;

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      ...stripeSubscriptionCheckoutPaymentFields(),
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      payment_method_collection: "always",
      metadata: { org_id: body.org_id, tier: body.tier },
      subscription_data: {
        metadata: { org_id: body.org_id, tier: body.tier },
        ...(trialPeriodDays ? { trial_period_days: trialPeriodDays } : {}),
      },
    });

    return { url: session.url, sessionId: session.id, trial_days: trialPeriodDays ?? null };
  });

  app.post("/api/subscriptions/create-native-intent", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = mobileSubscriptionSchema.parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;
    if (!assertPaymentRateLimit(request, reply, "subscription-native-intent", { userId: user.sub })) return;

    const orgRes = await db.query(
      "select id, name, contact_email from organizations where id = $1",
      [body.org_id]
    );
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) return reply.code(404).send({ error: "Organization not found" });

    const userRes = await db.query("select email, role from users where id = $1", [user.sub]);
    const callerUser = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!callerUser) return reply.code(401).send({ error: "User not found" });
    const isAdmin = callerUser.role === "admin";
    const isOrgOwner = await userOwnsOrganization(user.sub, callerUser.email, org);
    if (!isAdmin && !isOrgOwner) {
      return reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
    }

    const customerId = await getOrCreateOrgStripeCustomer(
      stripe,
      body.org_id,
      org.name as string,
      (org.contact_email as string) || null
    );
    await ensureOrgStripeCustomerStored(body.org_id, customerId);

    const priceId = priceIdForTier(body.tier);
    const found = await findCustomerSubscriptions(stripe, customerId, body.org_id);
    let trialPeriodDays: number | undefined;
    let stripeSubscription: Stripe.Subscription;

    if (found.live && !trialAwaitingCard(found.live as unknown as Record<string, unknown>)) {
      if (found.live.status === "past_due" || found.live.status === "unpaid") {
        return reply.code(409).send({
          error: "Your last payment did not go through. Update your card in Manage Billing to restore your plan.",
          code: "PAYMENT_REQUIRED",
        });
      }
      // Paying customer changing plan: charge the saved card for the difference, or change nothing.
      try {
        stripeSubscription = await changeSubscriptionPlan(stripe, found.live, body.org_id, body.tier);
      } catch (err) {
        return sendCardError(reply, err);
      }
    } else {
      // First payment. Reuse an unfinished attempt for the same plan, replace any other.
      const unfinished = [...(found.live ? [found.live] : []), ...found.incomplete];
      const reusable = unfinished.find((s) => s.items.data[0]?.price?.id === priceId);
      for (const old of unfinished) {
        if (old.id !== reusable?.id) await stripe.subscriptions.cancel(old.id);
      }
      if (reusable) {
        stripeSubscription = await stripe.subscriptions.retrieve(reusable.id, { expand: SUBSCRIPTION_EXPAND });
        if (stripeSubscription.status === "trialing") trialPeriodDays = subscriptionTrialDaysConfigured() || undefined;
      } else {
        trialPeriodDays = await resolveGrowthTrialPeriodDays(body.org_id, body.tier);
        stripeSubscription = await stripe.subscriptions.create({
          customer: customerId,
          items: [{ price: priceId }],
          payment_behavior: "default_incomplete",
          ...(trialPeriodDays
            ? {
                trial_period_days: trialPeriodDays,
                trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
              }
            : {}),
          ...stripeSubscriptionPaymentSettings(),
          metadata: { org_id: body.org_id, tier: body.tier },
          expand: SUBSCRIPTION_EXPAND,
        });
      }
    }

    await upsertOrgSubscriptionFromStripe(stripeSubscription as unknown as Record<string, unknown>, body.org_id);

    // Pay now when an invoice is open, otherwise save the card for the end of the trial.
    const clientSecret =
      stripeSubscription.status === "incomplete" ? invoiceClientSecret(stripeSubscription.latest_invoice) : null;
    const pendingSetup = stripeSubscription.pending_setup_intent;
    const setupIntentClientSecret =
      !clientSecret && pendingSetup && typeof pendingSetup === "object" && pendingSetup.status !== "succeeded"
        ? pendingSetup.client_secret
        : null;

    const ephemeralKey = await stripe.ephemeralKeys.create(
      { customer: customerId },
      { apiVersion: "2024-04-10" }
    );

    return {
      customerId,
      ephemeralKey: ephemeralKey.secret,
      clientSecret,
      setupIntentClientSecret,
      subscriptionId: stripeSubscription.id,
      requiresPayment: Boolean(clientSecret || setupIntentClientSecret),
      status: stripeSubscription.status as string,
      tier: body.tier,
      trial_days: trialPeriodDays ?? null,
    };
  });

  app.post("/api/subscriptions/sync-native", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = syncSubscriptionSchema.parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;

    const orgRes = await db.query(
      "select id, name, contact_email from organizations where id = $1",
      [body.org_id]
    );
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) return reply.code(404).send({ error: "Organization not found" });

    const userRes = await db.query("select email, role from users where id = $1", [user.sub]);
    const callerUser = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!callerUser) return reply.code(401).send({ error: "User not found" });
    const isAdmin = callerUser.role === "admin";
    const isOrgOwner = await userOwnsOrganization(user.sub, callerUser.email, org);
    if (!isAdmin && !isOrgOwner) {
      return reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
    }

    let subscriptionId = body.subscription_id || "";
    if (!subscriptionId) {
      const subRes = await db.query(
        `select stripe_subscription_id from org_subscriptions
         where org_id = $1 and stripe_subscription_id is not null
         order by (status in ('active', 'trialing', 'past_due', 'unpaid', 'incomplete')) desc, created_at desc limit 1`,
        [body.org_id]
      );
      subscriptionId = String((subRes.rows[0] as Record<string, unknown> | undefined)?.stripe_subscription_id || "");
    }
    if (!subscriptionId) {
      request.log.warn(
        { orgId: body.org_id, callerUserId: user.sub, providedSubscriptionId: body.subscription_id || null },
        "sync-native: missing subscription id"
      );
      return reply.code(400).send({ error: "No subscription found for this organization" });
    }

    let stripeSub: unknown;
    try {
      stripeSub = await stripe.subscriptions.retrieve(subscriptionId, {
        expand: SUBSCRIPTION_EXPAND,
      });
    } catch (err) {
      request.log.error(
        { err, orgId: body.org_id, callerUserId: user.sub, subscriptionId },
        "sync-native: Stripe subscription retrieve failed"
      );
      return reply.code(502).send({ error: "Unable to sync subscription from Stripe. Please try again." });
    }

    if (!subscriptionBelongsToOrg(stripeSub, body.org_id)) {
      return reply.code(403).send({ error: "This subscription belongs to another organization" });
    }

    const subAsRecord = stripeSub as unknown as Record<string, unknown>;

    let saved: Awaited<ReturnType<typeof upsertOrgSubscriptionFromStripe>>;
    try {
      saved = await upsertOrgSubscriptionFromStripe(subAsRecord, body.org_id);
    } catch (err) {
      request.log.error(
        { err, orgId: body.org_id, callerUserId: user.sub, subscriptionId },
        "sync-native: subscription upsert failed"
      );
      return reply.code(500).send({ error: "Subscription sync failed. Please try again." });
    }
    return {
      org_id: saved.orgId,
      subscription: {
        id: saved.subscriptionId,
        tier: saved.tier,
        status: saved.status,
        current_period_end: saved.currentPeriodEnd,
        cancel_at_period_end: saved.cancelAtPeriodEnd,
      },
    };
  });

  app.post("/api/subscriptions/sync-checkout-session", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = syncCheckoutSessionSchema.parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;

    let session: Record<string, unknown>;
    try {
      session = (await stripe.checkout.sessions.retrieve(body.session_id, {
        expand: ["subscription.latest_invoice"],
      })) as unknown as Record<string, unknown>;
    } catch {
      return reply.code(404).send({ error: "Checkout session not found" });
    }

    if (session.mode !== "subscription") {
      return reply.code(400).send({ error: "Not a subscription checkout session" });
    }

    const metadata = (session.metadata || {}) as Record<string, string>;
    const orgId = metadata.org_id;
    if (!orgId) return reply.code(400).send({ error: "Missing organization on checkout session" });

    const orgRes = await db.query("select id, name, contact_email from organizations where id = $1", [orgId]);
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) return reply.code(404).send({ error: "Organization not found" });

    const userRes = await db.query("select email, role from users where id = $1", [user.sub]);
    const callerUser = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!callerUser) return reply.code(401).send({ error: "User not found" });
    const isAdmin = callerUser.role === "admin";
    const isOrgOwner = await userOwnsOrganization(user.sub, callerUser.email, org);
    if (!isAdmin && !isOrgOwner) {
      return reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
    }

    const rawSub = session.subscription;
    const subscriptionId =
      typeof rawSub === "string"
        ? rawSub
        : rawSub && typeof rawSub === "object" && rawSub !== null && "id" in rawSub
          ? String((rawSub as { id: string }).id)
          : "";
    if (!subscriptionId) {
      return reply.code(400).send({ error: "Subscription not ready yet. Please refresh in a moment." });
    }

    const customerId = typeof session.customer === "string" ? session.customer : null;
    if (customerId) await ensureOrgStripeCustomerStored(orgId, customerId);

    const subAsRecord =
      rawSub && typeof rawSub === "object" && rawSub !== null && "status" in rawSub
        ? (rawSub as Record<string, unknown>)
        : ((await stripe.subscriptions.retrieve(subscriptionId, {
            expand: SUBSCRIPTION_EXPAND,
          })) as unknown as Record<string, unknown>);
    const saved = await upsertOrgSubscriptionFromStripe(subAsRecord, orgId);

    return {
      org_id: saved.orgId,
      subscription: {
        id: saved.subscriptionId,
        tier: saved.tier,
        status: saved.status,
        current_period_end: saved.currentPeriodEnd,
        cancel_at_period_end: saved.cancelAtPeriodEnd,
      },
    };
  });

  async function cancelOrgStripeSubscription(
    stripe: ReturnType<typeof getStripe>,
    subscriptionId: string,
    orgId: string
  ): Promise<{ saved: Awaited<ReturnType<typeof upsertOrgSubscriptionFromStripe>>; canceledImmediately: boolean }> {
    const existing = await stripe.subscriptions.retrieve(subscriptionId);
    const status = String(existing.status || "");
    let updated: Awaited<ReturnType<typeof stripe.subscriptions.retrieve>>;

    // During free trial: cancel immediately so Stripe never creates a paid invoice.
    if (status === "trialing") {
      updated = await stripe.subscriptions.cancel(subscriptionId);
    } else {
      updated = await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
    }

    const saved = await upsertOrgSubscriptionFromStripe(updated as unknown as Record<string, unknown>, orgId);
    return { saved, canceledImmediately: status === "trialing" };
  }

  app.post("/api/subscriptions/cancel-native", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = syncSubscriptionSchema.parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;

    const orgRes = await db.query(
      "select id, name, contact_email from organizations where id = $1",
      [body.org_id]
    );
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) return reply.code(404).send({ error: "Organization not found" });

    const userRes = await db.query("select email, role from users where id = $1", [user.sub]);
    const callerUser = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!callerUser) return reply.code(401).send({ error: "User not found" });
    const isAdmin = callerUser.role === "admin";
    const isOrgOwner = await userOwnsOrganization(user.sub, callerUser.email, org);
    if (!isAdmin && !isOrgOwner) {
      return reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
    }

    let subscriptionId = body.subscription_id || "";
    if (!subscriptionId) {
      const subRes = await db.query(
        `select stripe_subscription_id from org_subscriptions
         where org_id = $1 and stripe_subscription_id is not null
         order by (status in ('active', 'trialing', 'past_due', 'unpaid', 'incomplete')) desc, created_at desc limit 1`,
        [body.org_id]
      );
      subscriptionId = String((subRes.rows[0] as Record<string, unknown> | undefined)?.stripe_subscription_id || "");
    }
    if (!subscriptionId) return reply.code(400).send({ error: "No subscription found for this organization" });

    if (!subscriptionBelongsToOrg(await stripe.subscriptions.retrieve(subscriptionId), body.org_id)) {
      return reply.code(403).send({ error: "This subscription belongs to another organization" });
    }
    const { saved, canceledImmediately } = await cancelOrgStripeSubscription(stripe, subscriptionId, body.org_id);
    return {
      success: true,
      canceled_immediately: canceledImmediately,
      will_be_charged: false,
      org_id: saved.orgId,
      subscription: {
        id: saved.subscriptionId,
        tier: saved.tier,
        status: saved.status,
        current_period_end: saved.currentPeriodEnd,
        cancel_at_period_end: saved.cancelAtPeriodEnd,
      },
    };
  });

  app.post("/api/subscriptions/resume-native", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = syncSubscriptionSchema.parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;

    const orgRes = await db.query(
      "select id, name, contact_email from organizations where id = $1",
      [body.org_id]
    );
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) return reply.code(404).send({ error: "Organization not found" });

    const userRes = await db.query("select email, role from users where id = $1", [user.sub]);
    const callerUser = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!callerUser) return reply.code(401).send({ error: "User not found" });
    const isAdmin = callerUser.role === "admin";
    const isOrgOwner = await userOwnsOrganization(user.sub, callerUser.email, org);
    if (!isAdmin && !isOrgOwner) {
      return reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
    }

    let subscriptionId = body.subscription_id || "";
    if (!subscriptionId) {
      const subRes = await db.query(
        `select stripe_subscription_id from org_subscriptions
         where org_id = $1 and stripe_subscription_id is not null
         order by (status in ('active', 'trialing', 'past_due', 'unpaid', 'incomplete')) desc, created_at desc limit 1`,
        [body.org_id]
      );
      subscriptionId = String((subRes.rows[0] as Record<string, unknown> | undefined)?.stripe_subscription_id || "");
    }
    if (!subscriptionId) return reply.code(400).send({ error: "No subscription found for this organization" });

    if (!subscriptionBelongsToOrg(await stripe.subscriptions.retrieve(subscriptionId), body.org_id)) {
      return reply.code(403).send({ error: "This subscription belongs to another organization" });
    }
    const updated = await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false });
    const saved = await upsertOrgSubscriptionFromStripe(updated as unknown as Record<string, unknown>, body.org_id);
    return {
      success: true,
      org_id: saved.orgId,
      subscription: {
        id: saved.subscriptionId,
        tier: saved.tier,
        status: saved.status,
        current_period_end: saved.currentPeriodEnd,
        cancel_at_period_end: saved.cancelAtPeriodEnd,
      },
    };
  });

  app.post("/api/subscriptions/create-portal-session", { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = portalSchema.parse(request.body);
    const user = request.user as { sub: string };
    const stripe = requireStripe(reply);
    if (!stripe) return;

    const orgRes = await db.query(
      "select id, contact_email from organizations where id = $1",
      [body.org_id]
    );
    const org = orgRes.rows[0] as Record<string, unknown> | undefined;
    if (!org) return reply.code(404).send({ error: "Organization not found" });

    const userRes = await db.query("select email, role from users where id = $1", [user.sub]);
    const callerUser = userRes.rows[0] as { email: string; role: string } | undefined;
    if (!callerUser) return reply.code(401).send({ error: "User not found" });
    const isAdmin = callerUser.role === "admin";
    const isOrgOwner = await userOwnsOrganization(user.sub, callerUser.email, org);
    if (!isAdmin && !isOrgOwner) {
      return reply.code(403).send({ error: "You are not authorized to manage billing for this organization" });
    }

    const subRes = await db.query(
      "select stripe_customer_id from org_subscriptions where org_id = $1 and stripe_customer_id is not null order by created_at desc limit 1",
      [body.org_id]
    );
    const customerId = (subRes.rows[0] as Record<string, unknown> | undefined)?.stripe_customer_id as string | null;
    if (!customerId) return reply.code(400).send({ error: "No billing customer for this organization" });

    const returnUrl = body.return_url || `${request.headers.origin || request.headers.referer || "https://giveblackapp.com"}`;
    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
    });

    return { url: session.url };
  });

  app.get("/api/charity/my-subscription", { preHandler: [app.authenticate] }, async (request, reply) => {
    const user = request.user as { sub: string };
    const userRes = await db.query("select email from users where id = $1", [user.sub]);
    const email = (userRes.rows[0] as { email: string } | undefined)?.email;
    if (!email) return reply.code(401).send({ error: "User not found" });

    const resolvedOrg = await resolveOrgForCharityUser(user.sub, email);
    const orgId = resolvedOrg?.id ?? null;

    if (!orgId) {
      return {
        org_id: null,
        subscription: { tier: "free", status: "active", current_period_end: null, limits: TIER_LIMITS.free },
        stripe_subscription_id: null,
        community_campaign_count: 0,
        organization_campaign_count: 0,
      };
    }

    const subRes = await db.query(
      `select * from org_subscriptions where org_id = $1
       order by
         case when status in ('active', 'trialing') and tier <> 'free' then 0
              when status in ('past_due', 'unpaid') then 1
              when status in ('active', 'trialing') then 2 else 3 end,
         updated_at desc nulls last,
         created_at desc
       limit 1`,
      [orgId]
    );
    const sub = subRes.rows[0] as Record<string, unknown> | undefined;
    const tier = (sub?.tier as string) || "free";
    const limits = TIER_LIMITS[tier] || TIER_LIMITS.free;

    const countRes = await db.query(
      "select count(*)::int as c from community_campaigns where creator_id = $1",
      [user.sub]
    );
    const campaignCount = Number((countRes.rows[0] as Record<string, unknown>)?.c ?? 0);

    const orgCampRes = await db.query(
      "select count(*)::int as c from campaigns where organization_id = $1",
      [orgId]
    );
    const organizationCampaignCount = Number((orgCampRes.rows[0] as Record<string, unknown>)?.c ?? 0);

    const trialEligible = tier === "free" ? await isSubscriptionTrialEligible(orgId) : false;
    const trialDays = trialEligible ? subscriptionTrialDaysConfigured() : 0;

    return {
      org_id: orgId,
      stripe_subscription_id: (sub?.stripe_subscription_id as string | null) ?? null,
      subscription_trial: {
        eligible: trialEligible,
        days: trialDays,
      },
      growth_trial: {
        eligible: trialEligible,
        days: trialDays,
      },
      subscription: {
        tier,
        status: (sub?.status as string) || "active",
        current_period_end: sub?.current_period_end || null,
        cancel_at_period_end: sub?.cancel_at_period_end || false,
        limits,
      },
      community_campaign_count: campaignCount,
      organization_campaign_count: organizationCampaignCount,
    };
  });

  app.get("/api/subscriptions/org/:orgId/features", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };

    const subRes = await db.query(
      `select tier, status from org_subscriptions where org_id = $1 and status in ('active', 'trialing')
       order by
         case tier when 'institutional' then 0 when 'growth' then 1 else 2 end,
         updated_at desc nulls last
       limit 1`,
      [orgId]
    );
    const sub = subRes.rows[0] as Record<string, unknown> | undefined;
    const tier = (sub?.tier as string) || "free";
    const limits = TIER_LIMITS[tier] || TIER_LIMITS.free;

    const featureList: string[] = [];
    if (tier === "free") {
      featureList.push(
        "1 community campaign",
        "Up to $5,000 goal per campaign",
        "14-day payout hold before funds transfer",
        "Standard support"
      );
    } else if (tier === "growth") {
      featureList.push(
        "5 community campaigns",
        "Up to $50,000 goal per campaign",
        "7-day payout hold before funds transfer",
        "Volunteer signup",
        "Everything in Free",
        "Priority support"
      );
    } else if (tier === "institutional") {
      featureList.push(
        "Unlimited community campaigns",
        "Unlimited goal per campaign",
        "7-day payout hold before funds transfer",
        "Volunteer signup",
        "Everything in Growth",
        "Dedicated support"
      );
    }

    return {
      tier,
      status: (sub?.status as string) || "active",
      features: featureList,
      limits,
    };
  });

  /**
   * Native donation path: delegated to shared lib (see apply-donation-success.ts).
   */
  const applyDonation = (client: PoolClient, pi: Record<string, unknown>) =>
    applyDonationFromSucceededPaymentIntent(client, pi, app.log);

  const finalizeCheckoutDonationSchema = z.object({
    sessionId: z.string().min(1),
  });

  /**
   * Browser callback after Stripe Checkout redirect (success URL includes `session_id`).
   * Marks the donation succeeded immediately so the admin UI is not stuck on "pending" when webhooks lag or fail.
   */
  app.post("/api/payments/finalize-checkout-donation", async (request, reply) => {
    let body: z.infer<typeof finalizeCheckoutDonationSchema>;
    try {
      body = finalizeCheckoutDonationSchema.parse(request.body);
    } catch {
      return reply.code(400).send({ error: "sessionId required" });
    }

    const stripe = requireStripe(reply);
    if (!stripe) return;

    if (
      !assertPaymentRateLimit(request, reply, "finalize-checkout-donation", {}, { strict: true })
    ) {
      return;
    }

    let out: { paymentIntentId: string; piStatus?: string };
    try {
      out = await finalizeDonationFromCheckoutSession(stripe, body.sessionId, app.log);
    } catch (e: unknown) {
      if (e instanceof FinalizeCheckoutDonationError) {
        if (e.code === "SESSION_NOT_FOUND" || e.code === "PI_NOT_FOUND") {
          return reply.code(400).send({ error: e.message });
        }
        if (e.code === "NOT_PAID") {
          return reply.code(400).send({
            error: e.message,
            paymentStatus: e.paymentStatus,
          });
        }
        if (e.code === "NO_PAYMENT_INTENT" || e.code === "WALLET_TOPUP") {
          return reply.code(400).send({ error: e.message });
        }
      }
      return reply.code(500).send({ error: e instanceof Error ? e.message : "Finalize failed" });
    }

    notifyDonationFromPaymentIntent(out.paymentIntentId).catch((err) => {
      app.log.error({ err }, "notifyDonationFromPaymentIntent finalize-checkout-donation");
    });

    return { ok: true, paymentIntentId: out.paymentIntentId, piStatus: out.piStatus };
  });

  /**
   * One-shot repair: pending rows whose Stripe Checkout session id (`cs_`) or PI id did not get webhook processing.
   * Safe to run repeatedly (idempotent when already succeeded).
   */
  app.post(
    "/api/admin/reconcile-pending-donations",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager")] },
    async (request, reply) => {
      const stripe = requireStripe(reply);
      if (!stripe) return;

      const pendingRes = await db.query<{ id: string; stripe_payment_intent_id: string | null }>(
        `select id, stripe_payment_intent_id from donations
         where status = 'pending' and stripe_payment_intent_id is not null
         order by created_at desc
         limit 80`
      );

      let fixed = 0;
      const errors: string[] = [];

      for (const row of pendingRes.rows) {
        const key = String(row.stripe_payment_intent_id || "").trim();
        if (!key) continue;

        const client = await db.connect();
        try {
          await client.query("BEGIN");

          if (key.startsWith("cs_")) {
            const session = await stripe.checkout.sessions.retrieve(key);
            const piId = stripeId(session.payment_intent as string | { id?: string } | null);
            if (session.payment_status !== "paid" || !piId) {
              await client.query("ROLLBACK");
              continue;
            }
            const piObj = await stripe.paymentIntents.retrieve(piId);
            const md = (piObj.metadata || {}) as Record<string, string>;
            if (md.type === "wallet_topup") {
              await client.query("ROLLBACK");
              continue;
            }
            await client.query(
              `update donations set stripe_payment_intent_id = $1 where id = $2 and status = 'pending'`,
              [piId, row.id]
            );
            await applyDonation(client, piObj as unknown as Record<string, unknown>);
          } else if (key.startsWith("pi_")) {
            const piObj = await stripe.paymentIntents.retrieve(key);
            const md = (piObj.metadata || {}) as Record<string, string>;
            if (md.type === "wallet_topup") {
              await client.query("ROLLBACK");
              continue;
            }
            if (piObj.status !== "succeeded") {
              await client.query("ROLLBACK");
              continue;
            }
            await applyDonation(client, piObj as unknown as Record<string, unknown>);
          } else {
            await client.query("ROLLBACK");
            continue;
          }

          await client.query("COMMIT");
          fixed++;
        } catch (e: unknown) {
          await client.query("ROLLBACK").catch(() => {});
          const msg = e instanceof Error ? e.message : String(e);
          errors.push(`${row.id}: ${msg}`);
        } finally {
          client.release();
        }
      }

      let repaired_hold = 0;
      const repairClient = await db.connect();
      try {
        await repairClient.query("BEGIN");
        repaired_hold = await repairSucceededDonationsLegacyHold(repairClient);
        await syncOrganizationRaisedFromSucceededDonations(repairClient);
        await repairClient.query("COMMIT");
      } catch (e: unknown) {
        await repairClient.query("ROLLBACK").catch(() => {});
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`post-reconcile repair: ${msg}`);
      } finally {
        repairClient.release();
      }

      return { ok: true, fixed, repaired_hold, checked: pendingRes.rows.length, errors };
    }
  );

  app.post(
    "/api/payments/sync-native-donation",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const body = syncNativeDonationSchema.parse(request.body);
      const user = request.user as { sub: string };
      const stripe = requireStripe(reply);
      if (!stripe) return;

      let pi: Awaited<ReturnType<ReturnType<typeof getStripe>["paymentIntents"]["retrieve"]>>;
      try {
        pi = await stripe.paymentIntents.retrieve(body.paymentIntentId);
      } catch {
        return reply.code(404).send({ error: "Payment not found" });
      }

      if (pi.status !== "succeeded") {
        return reply.code(400).send({ error: "Payment not completed yet" });
      }

      const md = (pi.metadata || {}) as Record<string, string>;
      if (md.type === "wallet_topup") {
        return reply.code(400).send({ error: "Not a donation" });
      }

      const own = await db.query(`select 1 from donations where stripe_payment_intent_id = $1 and user_id = $2`, [
        pi.id,
        user.sub,
      ]);
      if (!own.rowCount) {
        return reply.code(403).send({ error: "No matching donation for this account" });
      }

      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await applyDonation(client, pi as unknown as Record<string, unknown>);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        app.log.error({ err }, "sync-native-donation failed");
        return reply.code(500).send({ error: "Failed to sync donation" });
      } finally {
        client.release();
      }

      void import("../services/user-push.js").then((m) =>
        m.notifyDonationFromPaymentIntent(body.paymentIntentId).catch((err) => {
          app.log.error({ err }, "notifyDonationFromPaymentIntent sync-native");
        })
      );

      return { ok: true };
    }
  );

  app.post("/api/payments/guest-donate-checkout", async (request, reply) => {
    let body: z.infer<typeof guestDonateCheckoutSchema>;
    try {
      body = guestDonateCheckoutSchema.parse(request.body);
    } catch (e: unknown) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "Invalid request" });
    }

    const guestEmail = normalizeEmail(body.email);
    const sessionPayload = validateDonationSessionForBody(
      request,
      reply,
      body.donationSessionToken,
      { orgId: body.orgId, campaignId: body.campaignId, amount: body.amount, currency: body.currency, email: guestEmail },
      "guest_donate_checkout"
    );
    if (!sessionPayload) return;
    if (!assertPaymentRateLimit(request, reply, "guest-donate-checkout", {
      email: guestEmail,
      sessionId: sessionPayload.sessionId,
      amount: body.amount,
    }, { strict: true })) return;

    const stripe = requireStripe(reply);
    if (!stripe) return;

    if (body.campaignId) {
      const campRes = await db.query(
        `select status, organization_id from campaigns where id = $1`,
        [body.campaignId]
      );
      const camp = campRes.rows[0] as { status: string; organization_id: string } | undefined;
      if (!camp) return reply.code(404).send({ error: "Campaign not found" });
      if (camp.organization_id !== body.orgId) return reply.code(400).send({ error: "Campaign does not belong to this organization" });
      if (camp.status !== "active") return reply.code(400).send({ error: "This campaign is not accepting donations" });
    }

    const orgRes = await db.query("select id, name from organizations where id = $1", [body.orgId]);
    if (!orgRes.rowCount) return reply.code(404).send({ error: "Organization not found" });
    const orgName = (orgRes.rows[0] as Record<string, unknown>)?.name as string || "Organization";

    let campaignTitle = "";
    if (body.campaignId) {
      const campRes = await db.query("select title from campaigns where id = $1", [body.campaignId]);
      campaignTitle = (campRes.rows[0] as Record<string, unknown> | undefined)?.title as string || "";
    }

    const description = campaignTitle
      ? `Donation to ${orgName} - ${campaignTitle}`
      : `Donation to ${orgName}`;

    const guestName = body.name ? String(body.name).trim() : null;

    const existingCustomerRes = await db.query(
      "select stripe_customer_id from guest_stripe_customers where email = $1 limit 1",
      [guestEmail]
    );
    let customerId: string | null = (existingCustomerRes.rows[0] as { stripe_customer_id?: string } | undefined)?.stripe_customer_id ?? null;

    if (customerId) {
      try {
        const existingCustomer = await stripe.customers.retrieve(customerId);
        if ("deleted" in existingCustomer && existingCustomer.deleted) customerId = null;
      } catch {
        customerId = null;
      }
    }

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: guestEmail,
        name: guestName || undefined,
        metadata: {
          guest: "1",
          ...stripeSecurityMetadata({
            donationSessionId: sessionPayload.sessionId,
            donorEmail: guestEmail,
            donorName: guestName,
            orgId: body.orgId,
            campaignId: body.campaignId,
            source: "guest_customer",
            ip: paymentClientIp(request),
          }),
        },
      });
      customerId = customer.id;
      await db.query(
        `insert into guest_stripe_customers (email, stripe_customer_id) values ($1, $2)
         on conflict (email) do update set stripe_customer_id = excluded.stripe_customer_id`,
        [guestEmail, customerId]
      );
    }

    const reinvestOptIn = body.reinvestOptIn ?? false;
    const reinvestPct = body.reinvestPct ?? 5;
    const endowmentOptIn = body.endowmentOptIn ?? false;
    const endowmentPct = body.endowmentPct ?? 1;
    const prepared = await prepareDonationCheckout({
      amount: body.amount,
      orgId: body.orgId,
      campaignId: body.campaignId,
      fundCode: resolveFundCodeInput(body),
      sellerCode: body.sellerCode,
      participantId: body.participantId,
      reinvestOptIn,
      reinvestPct,
      endowmentOptIn,
      endowmentPct,
    });

    const baseUrl = env.EXPO_PUBLIC_API_URL
      ? env.EXPO_PUBLIC_API_URL.replace(/\/app\/?$/, "").replace(/\/$/, "")
      : `${request.protocol}://${request.hostname}`;

    const successUrl = `${baseUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${baseUrl}/payment/cancel`;

    const donationMeta: Record<string, string> = {
      orgId: body.orgId,
      campaignId: body.campaignId || "",
      donorEmail: guestEmail,
      guest: "1",
      type: "donation",
      ...stripeSecurityMetadata({
        donationSessionId: sessionPayload.sessionId,
        donorEmail: guestEmail,
        donorName: guestName,
        orgId: body.orgId,
        campaignId: body.campaignId,
        source: "guest_donate_checkout",
        ip: paymentClientIp(request),
      }),
      ...fundSliceMetadata(prepared, { reinvestPct, endowmentPct }),
          isAnonymous: body.isAnonymous ? "true" : "false",
    };

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer: customerId,
      ...(await stripeCheckoutPaymentFields()),
      line_items: [
        {
          price_data: {
            currency: body.currency,
            unit_amount: Math.round(body.amount * 100),
            product_data: { name: description },
          },
          quantity: 1,
        },
      ],
      payment_intent_data: { metadata: donationMeta, receipt_email: guestEmail },
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: donationMeta,
    });

    const piIdAfterCreate = stripeId(session.payment_intent);
    const donationStripeKey = piIdAfterCreate ?? session.id;
    if (piIdAfterCreate) {
      await stripe.paymentIntents.update(piIdAfterCreate, {
        metadata: {
          ...Object.fromEntries(Object.entries(donationMeta).map(([k, v]) => [k, String(v ?? "")])),
          checkoutSessionId: session.id,
        },
      });
    }

    const { donationId: donationRowIdGuest } = await insertPendingDonation({
        isAnonymous: body.isAnonymous,
      orgId: body.orgId,
      campaignId: body.campaignId || null,
      userId: null,
      donorEmail: guestEmail,
      donorName: guestName,
      amount: body.amount,
      currency: body.currency,
      stripePaymentIntentId: donationStripeKey,
      prepared,
      organizationalCode: body.organizationalCode,
      educationPartnerCode: body.educationPartnerCode,
      sellerCode: body.sellerCode,
      participantId: body.participantId,
      reinvestOptIn,
      reinvestPct,
      endowmentOptIn,
      endowmentPct,
    });
    if (donationRowIdGuest) {
      const secG = stripeSecurityMetadata({
        donationSessionId: sessionPayload.sessionId,
        donationId: donationRowIdGuest,
        donorEmail: guestEmail,
        donorName: guestName,
        orgId: body.orgId,
        campaignId: body.campaignId,
        source: "guest_donate_checkout",
        ip: paymentClientIp(request),
      });
      const mergedGuestPi = {
        ...Object.fromEntries(Object.entries(donationMeta).map(([k, v]) => [k, String(v ?? "")])),
        ...secG,
        checkoutSessionId: session.id,
      };
      if (piIdAfterCreate) {
        await stripe.paymentIntents.update(piIdAfterCreate, { metadata: mergedGuestPi });
      }
      await stripe.checkout.sessions.update(session.id, {
        metadata: {
          ...Object.fromEntries(Object.entries(donationMeta).map(([k, v]) => [k, String(v ?? "")])),
          donationId: donationRowIdGuest,
        },
      });
    }

    return { url: session.url, sessionId: session.id };
  });

  app.post("/api/payments/guest-create-intent", async (request, reply) => {
    let body: z.infer<typeof guestCreateIntentSchema>;
    try {
      body = guestCreateIntentSchema.parse(request.body);
    } catch (e: unknown) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "Invalid request" });
    }

    const guestEmail = normalizeEmail(body.email);
    const sessionPayload = validateDonationSessionForBody(
      request,
      reply,
      body.donationSessionToken,
      { orgId: body.orgId, campaignId: body.campaignId, amount: body.amount, currency: body.currency, email: guestEmail },
      "guest_create_intent"
    );
    if (!sessionPayload) return;
    if (!assertPaymentRateLimit(request, reply, "guest-create-intent", {
      email: guestEmail,
      sessionId: sessionPayload.sessionId,
      amount: body.amount,
    }, { strict: true })) return;

    const stripe = requireStripe(reply);
    if (!stripe) return;

    if (body.campaignId) {
      const campRes = await db.query(
        `select status, organization_id from campaigns where id = $1`,
        [body.campaignId]
      );
      const camp = campRes.rows[0] as { status: string; organization_id: string } | undefined;
      if (!camp) return reply.code(404).send({ error: "Campaign not found" });
      if (camp.organization_id !== body.orgId) return reply.code(400).send({ error: "Campaign does not belong to this organization" });
      if (camp.status !== "active") return reply.code(400).send({ error: "This campaign is not accepting donations" });
    }

    const orgRes = await db.query("select id from organizations where id = $1", [body.orgId]);
    if (!orgRes.rowCount) return reply.code(404).send({ error: "Organization not found" });

    const guestName = body.name ? String(body.name).trim() : null;

    const existingCustomerRes = await db.query(
      "select stripe_customer_id from guest_stripe_customers where email = $1 limit 1",
      [guestEmail]
    );
    let customerId: string | null = (existingCustomerRes.rows[0] as { stripe_customer_id?: string } | undefined)?.stripe_customer_id ?? null;

    if (customerId) {
      try {
        const existingCustomer = await stripe.customers.retrieve(customerId);
        if ("deleted" in existingCustomer && existingCustomer.deleted) customerId = null;
      } catch {
        customerId = null;
      }
    }

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: guestEmail,
        name: guestName || undefined,
        metadata: {
          guest: "1",
          ...stripeSecurityMetadata({
            donationSessionId: sessionPayload.sessionId,
            donorEmail: guestEmail,
            donorName: guestName,
            orgId: body.orgId,
            campaignId: body.campaignId,
            source: "guest_customer",
            ip: paymentClientIp(request),
          }),
        },
      });
      customerId = customer.id;
      await db.query(
        `insert into guest_stripe_customers (email, stripe_customer_id) values ($1, $2)
         on conflict (email) do update set stripe_customer_id = excluded.stripe_customer_id`,
        [guestEmail, customerId]
      );
    }

    const reinvestOptIn = body.reinvestOptIn ?? false;
    const reinvestPct = body.reinvestPct ?? 5;
    const endowmentOptIn = body.endowmentOptIn ?? false;
    const endowmentPct = body.endowmentPct ?? 1;
    const prepared = await prepareDonationCheckout({
      amount: body.amount,
      orgId: body.orgId,
      campaignId: body.campaignId,
      fundCode: resolveFundCodeInput(body),
      sellerCode: body.sellerCode,
      participantId: body.participantId,
      reinvestOptIn,
      reinvestPct,
      endowmentOptIn,
      endowmentPct,
    });

    const intent = await stripe.paymentIntents.create({
      amount: Math.round(body.amount * 100),
      currency: body.currency,
      customer: customerId,
      ...(await stripePaymentIntentPaymentFields()),
      metadata: {
        orgId: body.orgId,
        campaignId: body.campaignId || "",
        donorEmail: guestEmail,
        guest: "1",
        type: "donation",
        ...stripeSecurityMetadata({
          donationSessionId: sessionPayload.sessionId,
          donorEmail: guestEmail,
          donorName: guestName,
          orgId: body.orgId,
          campaignId: body.campaignId,
          source: "guest_create_intent",
          ip: paymentClientIp(request),
        }),
        ...fundSliceMetadata(prepared, { reinvestPct, endowmentPct }),
          isAnonymous: body.isAnonymous ? "true" : "false",
      },
    } as any);

    const ephemeralKey = await stripe.ephemeralKeys.create(
      { customer: customerId },
      { apiVersion: "2024-04-10" }
    );

    const { donationId: donationRowGuestPi, prepared: preparedGuest } = await insertPendingDonation({
        isAnonymous: body.isAnonymous,
      orgId: body.orgId,
      campaignId: body.campaignId || null,
      userId: null,
      donorEmail: guestEmail,
      donorName: guestName,
      amount: body.amount,
      currency: body.currency,
      stripePaymentIntentId: intent.id,
      prepared,
      organizationalCode: body.organizationalCode,
      educationPartnerCode: body.educationPartnerCode,
      sellerCode: body.sellerCode,
      participantId: body.participantId,
      reinvestOptIn,
      reinvestPct,
      endowmentOptIn,
      endowmentPct,
    });
    if (donationRowGuestPi) {
      await stripe.paymentIntents.update(intent.id, {
        metadata: {
          orgId: body.orgId,
          campaignId: body.campaignId || "",
          donorEmail: guestEmail,
          guest: "1",
          type: "donation",
          ...stripeSecurityMetadata({
            donationSessionId: sessionPayload.sessionId,
            donationId: donationRowGuestPi,
            donorEmail: guestEmail,
            donorName: guestName,
            orgId: body.orgId,
            campaignId: body.campaignId,
            source: "guest_create_intent",
            ip: paymentClientIp(request),
          }),
          ...fundSliceMetadata(prepared, { reinvestPct, endowmentPct }),
          isAnonymous: body.isAnonymous ? "true" : "false",
        },
      });
    }

    return {
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
      customerId,
      ephemeralKey: ephemeralKey.secret,
    };
  });

  app.post("/api/payments/guest-sync-native-donation", async (request, reply) => {
    let body: z.infer<typeof guestSyncDonationSchema>;
    try {
      body = guestSyncDonationSchema.parse(request.body);
    } catch (e: unknown) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "Invalid request" });
    }

    const rateCheck = applyGuestRateLimit(normalizeEmail(body.email), request.ip);
    if (!rateCheck.allowed) {
      return reply.code(429).send({ error: rateCheck.reason ?? "Too many requests. Please try again later." });
    }

    const stripe = requireStripe(reply);
    if (!stripe) return;

    let pi: Awaited<ReturnType<ReturnType<typeof getStripe>["paymentIntents"]["retrieve"]>>;
    try {
      pi = await stripe.paymentIntents.retrieve(body.paymentIntentId);
    } catch {
      return reply.code(404).send({ error: "Payment not found" });
    }

    if (pi.status !== "succeeded") {
      return reply.code(400).send({ error: "Payment not completed yet" });
    }

    const guestEmail = normalizeEmail(body.email);

    const donationCheck = await db.query(
      `select 1 from donations where stripe_payment_intent_id = $1 and lower(trim(coalesce(donor_email, ''))) = $2`,
      [pi.id, guestEmail]
    );
    if (!donationCheck.rowCount) {
      return reply.code(403).send({ error: "No matching donation for this email" });
    }

    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await applyDonation(client, pi as unknown as Record<string, unknown>);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      app.log.error({ err }, "guest-sync-native-donation failed");
      return reply.code(500).send({ error: "Failed to sync donation" });
    } finally {
      client.release();
    }

    try {
      const donationInfoRes = await db.query(
        `select d.amount, o.name as org_name from donations d
         left join organizations o on o.id = d.org_id
         where d.stripe_payment_intent_id = $1 limit 1`,
        [pi.id]
      );
      const donInfo = donationInfoRes.rows[0] as { amount: string; org_name: string } | undefined;
      if (donInfo) {
        const { sendEmail } = await import("../services/email.js");
        const { emailLayout, ctaButton, escapeEmailHtml } = await import("../services/email-template.js");
        const amountStr = `$${Number(donInfo.amount).toFixed(2)}`;
        const content = `
          <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Thank You for Your Donation!</h2>
          <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;">Your donation of <strong style="color:#1cbf72;">${amountStr}</strong> to <strong>${escapeEmailHtml(donInfo.org_name)}</strong> has been received.</p>
          <div style="background:#1a1a1a;border:1px solid #222222;border-radius:12px;padding:24px;margin-bottom:24px;">
            <p style="color:#999999;margin:0 0 8px 0;font-size:13px;text-transform:uppercase;letter-spacing:0.5px;">Donation Summary</p>
            <p style="color:#ffffff;margin:0 0 4px 0;font-size:16px;"><strong>Organization:</strong> ${escapeEmailHtml(donInfo.org_name)}</p>
            <p style="color:#ffffff;margin:0;font-size:16px;"><strong>Amount:</strong> ${amountStr}</p>
          </div>
          <p style="color:#cccccc;margin:0 0 24px 0;font-size:15px;">Want to track your donations and access exclusive donor features? Create a free GiveBlack account.</p>
          ${ctaButton("https://giveblackapp.com", "Create Free Account")}
          <p style="color:#999999;margin:24px 0 0 0;font-size:13px;">Thank you for making a difference in your community.</p>
        `;
        await sendEmail({
          to: guestEmail,
          subject: `Your donation to ${donInfo.org_name} - Receipt`,
          html: emailLayout(content),
          tags: ["giveblack", "donation-receipt", "guest"],
        });
      }
    } catch (emailErr) {
      app.log.error({ err: emailErr }, "Failed to send guest donation receipt email");
    }

    return { ok: true };
  });

  async function syncSubscriptionById(subscriptionId: string, orgId: string | null): Promise<void> {
    try {
      const sub = await getStripe().subscriptions.retrieve(subscriptionId, { expand: SUBSCRIPTION_EXPAND });
      await upsertOrgSubscriptionFromStripe(sub as unknown as Record<string, unknown>, orgId ?? undefined);
    } catch (err) {
      app.log.error({ err, subscriptionId }, "subscription sync failed");
      if (!isPermanentSyncError(err)) throw err;
    }
  }

  const stripeWebhookHandler = async (request: any, reply: any) => {
    const rawBody = request.rawBody as string | undefined;
    if (!rawBody) {
      return reply.code(400).send({ error: "Missing raw body" });
    }

    const signature = request.headers["stripe-signature"] as string | undefined;
    if (!signature) return reply.code(400).send({ error: "Missing signature" });
    let event: Stripe.Event;
    try {
      event = verifyStripeWebhook(rawBody, signature);
    } catch (err) {
      if ((err as { type?: string }).type !== "StripeSignatureVerificationError") throw err;
      request.log.warn("Stripe webhook signature did not match");
      return reply.code(400).send({ error: "Invalid signature" });
    }

    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Claim the event first. A duplicate delivery waits here and then finds it already handled,
      // so the same payment can never be counted twice.
      const claimed = await client.query(
        `insert into webhook_events (provider, event_id, type, payload)
         values ('stripe', $1, $2, $3::jsonb)
         on conflict (provider, event_id) do nothing`,
        [event.id, event.type, JSON.stringify(event)]
      );
      if (!claimed.rowCount) {
        await client.query("ROLLBACK");
        return { received: true };
      }

      switch (event.type) {
        case "payment_intent.succeeded": {
          const pi = event.data.object as unknown as Record<string, unknown>;
          const metadata = (pi.metadata || {}) as Record<string, string>;

          if (metadata.type === "wallet_topup") {
            const amountUsd = Number(pi.amount ?? 0) / 100;
            await client.query(
              `insert into transactions (user_id, amount, type, description) values ($1, $2, 'topup', 'Wallet top-up via Stripe')`,
              [metadata.userId, amountUsd]
            );
            broadcastChannel("wallet_updates", "wallet.topup", { userId: metadata.userId, amount: amountUsd });
          } else {
            await applyDonation(client, pi);
          }
          break;
        }

        case "payment_intent.payment_failed": {
          const pi = event.data.object as unknown as Record<string, unknown>;
          const metadata = (pi.metadata || {}) as Record<string, string>;
          await client.query(
            "update donations set status = 'failed' where stripe_payment_intent_id = $1 and status = 'pending'",
            [pi.id]
          );
          recordPaymentFailure({
            email: metadata.donorEmail,
            userId: metadata.donorUserId || metadata.userId,
            sessionId: metadata.donationSessionId,
            logger: app.log,
            paymentIntentId: String(pi.id || ""),
            reason: typeof pi.last_payment_error === "object" && pi.last_payment_error
              ? String((pi.last_payment_error as { code?: string }).code || "")
              : "",
          });
          break;
        }

        case "checkout.session.completed":
        case "checkout.session.async_payment_succeeded": {
          const session = event.data.object as unknown as Record<string, unknown>;
          const sessionPaymentIntent = stripeId(session.payment_intent as string | { id?: string } | null);
          const sessionId = session.id as string;
          if (sessionPaymentIntent && session.mode === "payment") {
            const updateRes = await client.query(
              `update donations set stripe_payment_intent_id = $1
               where stripe_payment_intent_id = $2`,
              [sessionPaymentIntent, sessionId]
            );
            if (updateRes.rowCount === 0) {
              const md = (session.metadata || {}) as Record<string, string>;
              if (md.orgId) {
                const donorUserId = md.donorUserId && md.donorUserId.length > 0 ? md.donorUserId : null;
                let whDonorEmail: string | null = null;
                let whDonorName: string | null = null;
                if (donorUserId) {
                  const unr = await client.query(
                    `select lower(trim(coalesce(email, ''))) as e, nullif(trim(full_name), '') as full_name
                     from users where id = $1`,
                    [donorUserId]
                  );
                  const ur = unr.rows[0] as { e?: string; full_name?: string } | undefined;
                  whDonorEmail = String(ur?.e || "").trim() || null;
                  whDonorName = String(ur?.full_name || "").trim() || null;
                }
                await client.query(
                  donationInsertSql({ onConflictDoNothing: true }),
                  donationInsertFromMetadata(md, {
                    orgId: md.orgId,
                    campaignId: md.campaignId || null,
                    userId: donorUserId,
                    donorEmail: whDonorEmail,
                    donorName: whDonorName,
                    amount: Number(session.amount_total ?? 0) / 100,
                    currency: "usd",
                    stripePaymentIntentId: sessionPaymentIntent,
                  })
                );
              }
            }
            if (session.payment_status === "paid") {
              const grossCents =
                typeof session.amount_total === "number" ? session.amount_total : Number(session.amount_total ?? 0);
              const checkoutDonationRes = await markDonationSucceededWithPayout(
                client,
                sessionPaymentIntent,
                grossCents
              );
              if (checkoutDonationRes.rowCount && checkoutDonationRes.rowCount > 0) {
                const cDon = checkoutDonationRes.rows[0] as {
                  campaign_id: string | null;
                  amount: string;
                  org_id: string | null;
                };
                if (cDon.campaign_id) {
                  await client.query(
                    `update campaigns set raised = raised + $1, donor_count = donor_count + 1, updated_at = now() where id = $2`,
                    [cDon.amount, cDon.campaign_id]
                  );
                  const cRes = await client.query(
                    `select id, title, raised, goal, status, organization_id from campaigns where id = $1`,
                    [cDon.campaign_id]
                  );
                  const cCamp = cRes.rows[0] as Record<string, unknown> | undefined;

                  if (cCamp?.organization_id) {
                    await incrementOrgTotalsFromDonation(client, cCamp.organization_id as string, cDon.amount);
                  }

                  if (cCamp && cCamp.status === "active" && Number(cCamp.raised) >= Number(cCamp.goal) && Number(cCamp.goal) > 0) {
                    await client.query(
                      `update campaigns set status = 'completed', updated_at = now() where id = $1`,
                      [cDon.campaign_id]
                    );
                    try {
                      const orgRes = await client.query(
                        `select name, contact_email from organizations where id = $1`,
                        [cCamp.organization_id]
                      );
                      const org = orgRes.rows[0] as Record<string, unknown> | undefined;
                      if (org?.contact_email) {
                        const { sendEmail } = await import("../services/email.js");
                        const { emailLayout, escapeEmailHtml } = await import("../services/email-template.js");
                        const content = `
                          <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Goal Reached!</h2>
                          <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;">Congratulations! <strong>${escapeEmailHtml(cCamp.title)}</strong> has reached its fundraising goal.</p>
                          <div style="background:#1a1a1a;border:2px solid #1cbf72;border-radius:12px;padding:24px;text-align:center;margin-bottom:24px;">
                            <span style="font-size:32px;font-weight:bold;color:#1cbf72;">$${Number(cCamp.raised).toLocaleString()}</span>
                            <p style="color:#999999;margin:8px 0 0 0;font-size:14px;">raised of $${Number(cCamp.goal).toLocaleString()} goal</p>
                          </div>
                          <p style="color:#999999;font-size:14px;">The campaign has been automatically marked as completed. Thank you for making a difference!</p>
                        `;
                        await sendEmail({
                          to: org.contact_email as string,
                          subject: `${cCamp.title} has reached its goal!`,
                          html: emailLayout(content),
                          tags: ["giveblack", "campaign-completed"],
                        });
                      }
                    } catch (emailErr) {
                      app.log.error({ err: emailErr }, "Failed to send campaign completion email");
                    }
                    broadcastChannel("campaign_updates", "campaign.completed", { campaignId: cDon.campaign_id });
                  }
                } else if (cDon.org_id) {
                  await incrementOrgTotalsFromDonation(client, cDon.org_id, cDon.amount);
                }
              }
            }
          }
          if (session.mode === "subscription" && env.STRIPE_SECRET_KEY) {
            const rawSub = session.subscription;
            const sid =
              typeof rawSub === "string"
                ? rawSub
                : rawSub && typeof rawSub === "object" && rawSub !== null && "id" in rawSub
                  ? String((rawSub as { id: string }).id)
                  : "";
            if (sid) {
              try {
                const stripe = getStripe();
                const stripeSub = await stripe.subscriptions.retrieve(sid, {
                  expand: SUBSCRIPTION_EXPAND,
                });
                const subRecord = stripeSub as unknown as Record<string, unknown>;
                await upsertOrgSubscriptionFromStripe(subRecord);
              } catch (err) {
                app.log.error({ err }, "checkout.session.completed: subscription sync failed");
                if (!isPermanentSyncError(err)) throw err;
              }
            }
          }
          break;
        }

        case "customer.subscription.created":
        case "customer.subscription.updated": {
          const sub = event.data.object as unknown as Record<string, unknown>;
          const metadata = (sub.metadata || {}) as Record<string, string>;
          const orgId = metadata.org_id;
          if (!orgId || !env.STRIPE_SECRET_KEY) break;

          try {
            const stripe = getStripe();
            const subscriptionId = String(sub.id || "");
            if (!subscriptionId) break;
            const fullSub = await stripe.subscriptions.retrieve(subscriptionId, {
              expand: SUBSCRIPTION_EXPAND,
            });
            const subRecord = fullSub as unknown as Record<string, unknown>;
            await upsertOrgSubscriptionFromStripe(subRecord, orgId);
          } catch (err) {
            app.log.error({ err, orgId }, "customer.subscription.*: sync failed");
            if (!isPermanentSyncError(err)) throw err;
          }
          break;
        }

        case "customer.subscription.deleted": {
          const sub = event.data.object as unknown as Record<string, unknown>;
          const subscriptionId = String(sub.id || "");
          const metadata = (sub.metadata || {}) as Record<string, string>;
          const orgId = metadata.org_id;
          if (subscriptionId && orgId && env.STRIPE_SECRET_KEY) {
            try {
              await upsertOrgSubscriptionFromStripe(sub, orgId);
            } catch (err) {
              app.log.error({ err, orgId, subscriptionId }, "customer.subscription.deleted: sync failed");
              if (!isPermanentSyncError(err)) throw err;
            }
          } else if (subscriptionId) {
            await client.query(
              `update org_subscriptions
               set tier = 'free', status = 'canceled', cancel_at_period_end = false,
                   canceled_at = coalesce(canceled_at, now()), updated_at = now()
               where stripe_subscription_id = $1`,
              [subscriptionId]
            );
          }
          break;
        }

        case "invoice.paid": {
          const invoice = event.data.object as unknown as Record<string, unknown>;
          const subscriptionId = subscriptionIdFromInvoice(invoice);
          if (!subscriptionId) break;
          const amountPaid = Number(invoice.amount_paid ?? 0);
          // $0 trial invoices are not revenue.
          if (amountPaid > 0) {
            const transitions = invoice.status_transitions as { paid_at?: number } | undefined;
            const paidAt = transitions?.paid_at ? new Date(transitions.paid_at * 1000).toISOString() : new Date().toISOString();
            await client.query(
              `insert into subscription_payments
                 (stripe_invoice_id, org_id, stripe_subscription_id, stripe_customer_id, currency, amount, paid_at)
               values ($1,
                 (select o.id from organizations o where o.id = coalesce($2,
                   (select s.org_id from org_subscriptions s where s.stripe_subscription_id = $3 limit 1))),
                 $3, $4, $5, $6, $7)
               on conflict (stripe_invoice_id) do nothing`,
              [
                String(invoice.id || ""),
                orgIdFromInvoice(invoice),
                subscriptionId,
                stripeId(invoice.customer as string | { id?: string } | null),
                String(invoice.currency || "usd").toLowerCase(),
                amountPaid / 100,
                paidAt,
              ]
            );
          }
          await syncSubscriptionById(subscriptionId, orgIdFromInvoice(invoice));
          break;
        }

        case "invoice.payment_failed": {
          const invoice = event.data.object as unknown as Record<string, unknown>;
          const subscriptionId = subscriptionIdFromInvoice(invoice);
          if (subscriptionId) await syncSubscriptionById(subscriptionId, orgIdFromInvoice(invoice));
          break;
        }

        case "charge.refunded":
        case "charge.dispute.created":
        case "charge.dispute.closed": {
          const object = event.data.object as unknown as Record<string, unknown>;
          const paymentIntentId = stripeId(object.payment_intent as string | { id?: string } | null);
          if (!paymentIntentId) break;
          const result = await syncDonationRefundState(getStripe(), paymentIntentId, client);
          if (result.alreadyPaidOut) {
            app.log.error(
              { paymentIntentId, type: event.type },
              "Refund or dispute on a donation that was already paid out: recover it from the organization in Stripe"
            );
          }
          break;
        }

        case "account.updated": {
          const account = event.data.object as unknown as Record<string, unknown>;
          const accountId = account.id as string;
          const payoutsEnabled = Boolean(account.payouts_enabled);
          await client.query(
            `update organizations set payouts_enabled = $1 where stripe_account_id = $2`,
            [payoutsEnabled, accountId]
          );
          break;
        }
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    if (event.type === "payment_intent.succeeded") {
      const pi = event.data.object as unknown as Record<string, unknown>;
      const metadata = (pi.metadata || {}) as Record<string, string>;
      if (metadata.type !== "wallet_topup") {
        const piId = String(pi.id || "");
        if (piId) {
          void import("../services/user-push.js").then((m) =>
            m.notifyDonationFromPaymentIntent(piId).catch((err) => {
              app.log.error({ err }, "notifyDonationFromPaymentIntent webhook");
            })
          );
        }
      }
    }

    return { received: true };
  };

  app.post("/api/webhooks/stripe", stripeWebhookHandler);
  /** Legacy/alternate dashboard URL — same handler + raw body as `/api/webhooks/stripe`. */
  app.post("/api/stripe/webhook", stripeWebhookHandler);
};
