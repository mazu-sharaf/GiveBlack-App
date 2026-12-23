import type { FastifyPluginAsync } from "fastify";
import { db } from "../lib/db.js";
import { env } from "../config/env.js";
import { getStripe } from "../services/stripe.js";
import { stripeId } from "../lib/stripe-ids.js";
import { stripeCheckoutPaymentFields } from "../lib/stripe-payment-methods.js";
import {
  checkPaymentRateLimit,
  logPaymentSecurityEvent,
  normalizePaymentEmail,
  paymentClientIp,
  stripeSecurityMetadata,
  verifyDonationSessionToken,
} from "../lib/payment-security.js";
import { z } from "zod";
import {
  donationInsertSql,
  donationInsertValues,
  fundSliceMetadata,
  prepareDonationCheckout,
} from "../lib/donation-checkout.js";
import { appendPreservedShareQuery, publicCampaignShareUrl } from "../lib/campaign-share-url.js";
import {
  FinalizeCheckoutDonationError,
  finalizeDonationFromCheckoutSession,
} from "../lib/finalize-checkout-donation.js";
import { sendGuestDonationReceiptEmail } from "../lib/donation-receipt-email.js";
import {
  computeDonationFeeDisplay,
  feeBreakdownReceiptRowsHtml,
  type DonationFeeBreakdown,
} from "../lib/donation-fee-display.js";
import { notifyDonationFromPaymentIntent } from "../services/user-push.js";
import { getStoreUrl } from "../lib/mobile-app-version.js";
import { webDonateWizardPage, webDonateStepNavMarkup, webWizardStepStyles, webGoogleOAuthCallbackPage, type WebCampaignForDonate } from "../lib/web-donate-wizard.js";

const publicDonateSchema = z.object({
  campaignId: z.string().min(1),
  orgId: z.string().min(1),
  amount: z.coerce.number().positive(),
  currency: z.string().default("usd"),
  donorName: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().max(500).optional()
  ),
  donorEmail: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().email().optional()),
  message: z.string().max(2000).optional(),
  isAnonymous: z.boolean().default(false),
  donationSessionToken: z.string().optional(),
  organizationalCode: z.string().optional(),
  educationPartnerCode: z.string().optional(),
  sellerCode: z.string().optional(),
  participantId: z.string().uuid().optional(),
  reinvestOptIn: z.boolean().optional().default(true),
  reinvestPct: z.coerce.number().min(0).max(100).optional().default(5),
  endowmentOptIn: z.boolean().optional().default(true),
  endowmentPct: z.coerce.number().min(0).max(100).optional().default(1),
});

async function optionalDonorUserId(
  app: { jwt: { verify: (t: string) => Promise<unknown> } },
  request: { headers: { authorization?: string } }
): Promise<string | null> {
  const auth = request.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  const token = auth.slice(7);
  try {
    const decoded = (await app.jwt.verify(token)) as { sub?: string; role?: string };
    if (decoded.role === "donor" && decoded.sub) return decoded.sub;
    return null;
  } catch {
    return null;
  }
}

export const campaignPageRoutes: FastifyPluginAsync = async (app) => {
  app.get("/link/c/:campaignId", async (request, reply) => {
    const { campaignId } = request.params as { campaignId: string };
    const proto = (request.headers["x-forwarded-proto"] as string) || request.protocol || "https";
    const host = (request.headers["x-forwarded-host"] as string) || request.hostname;
    const baseUrl = `${proto}://${host}`;
    // Site origin (no /app) so relative /uploads/... and campaign OG images resolve publicly.
    const siteOrigin = requestSiteOrigin(proto, host);
    const defaultOg = `${siteOrigin}${DEFAULT_CAMPAIGN_OG_PATH}`;
    const canonicalHost = host.replace(/\/$/, "");
    const shareUrl = publicCampaignShareUrl(canonicalHost, campaignId);
    const webFallback = appendPreservedShareQuery(
      `${baseUrl}/c/${encodeURIComponent(campaignId)}/web`,
      request.query as Record<string, unknown>
    );

    try {
      const campRes = await db.query(
        `SELECT c.title, c.description, c.main_image_url, o.name AS org_name
         FROM campaigns c
         JOIN organizations o ON o.id = c.organization_id
         WHERE c.id = $1
         LIMIT 1`,
        [campaignId]
      );
      const row =
        (campRes.rows[0] as
          | { title?: string; description?: string | null; org_name?: string; main_image_url?: string | null }
          | undefined) || {};
      const title = row.title || "Campaign";
      const desc =
        stripHtmlForMeta(row.description || `Support ${row.org_name || "this organization"} on Give Black.`).slice(0, 300);

      const appleUrl = env.APP_STORE_URL || "https://apps.apple.com/us/app/give-black/id1474463975";
      const playUrl = env.PLAY_STORE_URL || "https://play.google.com/store/apps/details?id=com.giveblack";
      const deepLink = appendPreservedShareQuery(
        `giveblack://link/c/${encodeURIComponent(campaignId)}`,
        request.query as Record<string, unknown>
      );

      return reply.type("text/html").send(
        deepLinkLandingPage({
          title,
          description: desc,
          ogTitle: `Support ${title} on Give Black`,
          ogDescription: desc,
          ogImage: resolveCampaignOgImage(row.main_image_url, siteOrigin, defaultOg),
          canonicalUrl: shareUrl,
          deepLink,
          webFallback,
          appleUrl,
          playUrl,
        })
      );
    } catch (e) {
      app.log.error(e);
      const appleUrl = env.APP_STORE_URL || "https://apps.apple.com/us/app/give-black/id1474463975";
      const playUrl = env.PLAY_STORE_URL || "https://play.google.com/store/apps/details?id=com.giveblack";
      const deepLink = appendPreservedShareQuery(
        `giveblack://link/c/${encodeURIComponent(campaignId)}`,
        request.query as Record<string, unknown>
      );
      return reply.type("text/html").send(
        deepLinkLandingPage({
          title: "Give Black",
          description: "Open the GiveBlack app to view this campaign.",
          ogTitle: "Give Black",
          ogDescription: "Open the GiveBlack app to view this campaign.",
          ogImage: defaultOg,
          canonicalUrl: shareUrl,
          deepLink,
          webFallback,
          appleUrl,
          playUrl,
        })
      );
    }
  });

  app.get("/link/checkout-result", async (request, reply) => {
    const q = request.query as { session_id?: string; cancelled?: string };
    const proto = (request.headers["x-forwarded-proto"] as string) || request.protocol || "https";
    const host = (request.headers["x-forwarded-host"] as string) || request.hostname;
    const baseUrl = `${proto}://${host}`;
    const defaultOg = `${baseUrl.replace(/\/$/, "")}${DEFAULT_CAMPAIGN_OG_PATH}`;

    const appleUrl = env.APP_STORE_URL || "https://apps.apple.com/us/app/give-black/id1474463975";
    const playUrl = env.PLAY_STORE_URL || "https://play.google.com/store/apps/details?id=com.giveblack";

    const isCancelled = q.cancelled === "1" || q.cancelled === "true";
    const sessionId = q.session_id ? String(q.session_id) : "";

    // Custom scheme works from JS; Universal Link tap from <a href> is handled by deepLinkLandingPage.
    const deepLink = isCancelled
      ? "giveblack://checkout-result?cancelled=1"
      : sessionId
        ? `giveblack://checkout-result?session_id=${encodeURIComponent(sessionId)}`
        : "giveblack://checkout-result";

    const title = isCancelled ? "Payment Cancelled" : "Payment Successful";
    const description = isCancelled
      ? "Your donation was not processed. Open the GiveBlack app to try again."
      : "Thank you for your donation. Your generosity helps Black-led organizations and the communities they serve.";

    return reply.type("text/html").send(
      deepLinkLandingPage({
        title,
        description,
        ogTitle: "Give Black",
        ogDescription: description,
        ogImage: defaultOg,
        canonicalUrl: `${baseUrl}/link/checkout-result`,
        deepLink,
        webFallback: appleUrl,
        appleUrl,
        playUrl,
      })
    );
  });

  app.get("/c/:campaignId/thank-you", async (request, reply) => {
    const { campaignId } = request.params as { campaignId: string };
    const q = request.query as { session_id?: string };
    const sessionId = q.session_id ? String(q.session_id) : "";
    const proto = (request.headers["x-forwarded-proto"] as string) || request.protocol || "https";
    const host = (request.headers["x-forwarded-host"] as string) || request.hostname;
    const baseUrl = `${proto}://${host}`;
    const apiBase = env.EXPO_PUBLIC_API_URL?.replace(/\/$/, "") || baseUrl;
    const webDonateUrl = `${baseUrl}/c/${encodeURIComponent(campaignId)}/web`;

    const campRes = await db.query(
      `SELECT c.title, o.name as org_name, o.id as org_id FROM campaigns c JOIN organizations o ON c.organization_id = o.id WHERE c.id = $1`,
      [campaignId]
    );
    const camp = campRes.rows[0] as { title: string; org_name: string; org_id: string } || {
      title: "Campaign",
      org_name: "Organization",
      org_id: "",
    };

    let amount = 0;
    let currency = "usd";
    let donorName = "Donor";
    let isAnonymous = false;
    let reference = "";
    let donationId = "";
    let donorEmailHint: string | null = null;
    let pageState: "succeeded" | "processing" | "failed" | "missing" = sessionId ? "processing" : "missing";
    let paymentStatus = "";
    let feeBreakdown: DonationFeeBreakdown | null = null;
    let fundOrgName: string | null = null;

    async function loadDonation(stripeKeys: { sid: string; piId: string | null }) {
      const donRes = await db.query(
        `SELECT d.donor_name, d.donor_email, d.is_anonymous, d.id, d.campaign_id, d.status, d.org_id,
                d.amount, d.platform_fee_amount, d.reinvest_amount, d.endowment_amount, d.net_amount_cents,
                d.reinvest_opt_in, d.endowment_opt_in, d.fund_code_org_id,
                fo.name AS fund_org_name
         FROM donations d
         LEFT JOIN organizations fo ON fo.id = d.fund_code_org_id
         WHERE d.campaign_id = $1
           AND (d.stripe_payment_intent_id = $2 OR ($3::text IS NOT NULL AND d.stripe_payment_intent_id = $3))
         LIMIT 1`,
        [campaignId, stripeKeys.sid, stripeKeys.piId]
      );
      if (!donRes.rows.length) return null;
      const d = donRes.rows[0] as {
        donor_name: string | null;
        donor_email: string | null;
        is_anonymous: boolean;
        id: string;
        campaign_id: string | null;
        status: string;
        org_id: string | null;
        amount: string | number | null;
        platform_fee_amount: string | number | null;
        reinvest_amount: string | number | null;
        endowment_amount: string | number | null;
        net_amount_cents: number | null;
        reinvest_opt_in: boolean | null;
        endowment_opt_in: boolean | null;
        fund_org_name: string | null;
      };
      donorName = d.is_anonymous ? "Anonymous" : (d.donor_name || "Donor");
      isAnonymous = d.is_anonymous;
      reference = String(d.id).substring(0, 8).toUpperCase();
      donationId = String(d.id || "");
      donorEmailHint = d.is_anonymous ? null : d.donor_email || null;
      if (d.amount != null && Number(d.amount) > 0) {
        amount = Number(d.amount);
      }
      feeBreakdown = computeDonationFeeDisplay({
        amount: amount || Number(d.amount) || 0,
        platformFeeAmount: d.platform_fee_amount,
        reinvestAmount: d.reinvest_amount,
        endowmentAmount: d.endowment_amount,
        netAmountCents: d.net_amount_cents,
        reinvestOptIn: d.reinvest_opt_in,
        endowmentOptIn: d.endowment_opt_in,
      });
      fundOrgName = d.fund_org_name || null;
      return d;
    }

    if (sessionId) {
      try {
        const stripe = getStripe();
        if (stripe) {
          const session = await stripe.checkout.sessions.retrieve(sessionId);
          paymentStatus = String(session.payment_status || "");
          amount = typeof session.amount_total === "number" ? session.amount_total / 100 : 0;
          currency = session.currency || "usd";

          const piId = stripeId(session.payment_intent as string | { id?: string } | null);
          const sid = session.id;
          const before = await loadDonation({ sid, piId });
          const wasPending = before?.status === "pending";
          const orgIdForReceipt =
            before?.org_id || camp.org_id || (session.metadata?.orgId as string | undefined) || "";

          if (session.payment_status === "paid") {
            try {
              const fin = await finalizeDonationFromCheckoutSession(stripe, sessionId, request.log);
              logPaymentSecurityEvent(request.log, "campaign_page_checkout_finalized", {
                sessionId,
                campaignId,
                paymentIntentId: fin.paymentIntentId,
              });
              notifyDonationFromPaymentIntent(fin.paymentIntentId).catch((err) => {
                request.log.error({ err }, "notifyDonationFromPaymentIntent campaign thank-you");
              });
              if (wasPending && before?.donor_email && orgIdForReceipt) {
                await sendGuestDonationReceiptEmail({
                  to: before.donor_email,
                  orgId: orgIdForReceipt,
                  amount,
                  donationId: before?.id,
                  logger: request.log,
                  tags: ["giveblack", "donation-receipt", "campaign_page"],
                });
              }
            } catch (e: unknown) {
              if (!(e instanceof FinalizeCheckoutDonationError && e.code === "NOT_PAID")) {
                request.log.warn({ err: e, sessionId }, "campaign thank-you: finalize skipped or failed");
              }
            }
          }

          const after = await loadDonation({ sid, piId });
          const donationStatus = after?.status || before?.status || "";

          if (session.payment_status === "paid" && donationStatus === "succeeded") {
            pageState = "succeeded";
          } else if (session.payment_status === "paid") {
            pageState = "processing";
          } else {
            pageState = "failed";
          }
        }
      } catch (e) {
        request.log.warn({ err: e, sessionId }, "campaign thank-you: session lookup failed");
        pageState = "failed";
      }
    }

    const appleUrl = getStoreUrl("ios");
    const playUrl = getStoreUrl("android");
    const loginUrl = env.DONOR_LOGIN_WEB_URL || "https://giveblackapp.com/";
    const supportEmail = env.SUPPORT_EMAIL || "support@giveblackapp.com";

    return reply
      .type("text/html")
      .send(
        thankYouPage({
          camp,
          amount,
          currency,
          donorName,
          isAnonymous,
          reference,
          donationId,
          baseUrl,
          campaignId,
          donorEmailHint,
          appleUrl,
          playUrl,
          loginUrl,
          pageState,
          sessionId,
          apiBase,
          webDonateUrl,
          paymentStatus,
          supportEmail,
          feeBreakdown,
          fundOrgName,
        })
      );
  });

  app.get("/c/:campaignId", async (request, reply) => {
    const { campaignId } = request.params as { campaignId: string };
    const q = request.query as { cancelled?: string };
    const showCancelled = q.cancelled === "1" || q.cancelled === "true";
    const proto = (request.headers["x-forwarded-proto"] as string) || request.protocol || "https";
    const host = (request.headers["x-forwarded-host"] as string) || request.hostname;
    const baseUrl = `${proto}://${host}`;
    const siteOrigin = requestSiteOrigin(proto, host);
    const defaultOg = `${siteOrigin}${DEFAULT_CAMPAIGN_OG_PATH}`;

    try {
      const campRes = await db.query(
        `SELECT c.title, c.description, c.main_image_url, o.name AS org_name
         FROM campaigns c
         JOIN organizations o ON o.id = c.organization_id
         WHERE c.id = $1
         LIMIT 1`,
        [campaignId]
      );
      if (!campRes.rows.length) {
        return reply.type("text/html").send(notFoundPage());
      }
      const row = campRes.rows[0] as {
        title: string;
        description: string | null;
        main_image_url: string | null;
        org_name: string;
      };
      const plainDesc = stripHtmlForMeta(
        row.description || `Support ${row.org_name} on Give Black: ${row.title}.`
      ).slice(0, 300);
      const pageTitle = `Support ${row.title} on Give Black`;
      // Prefer campaign main image for link previews (WhatsApp, iMessage, Slack, etc.).
      const ogImage = resolveCampaignOgImage(row.main_image_url, siteOrigin, defaultOg);
      const canonicalUrl = publicCampaignShareUrl(host.replace(/\/$/, ""), campaignId);
      const webCampaignUrl = appendPreservedShareQuery(
        `${baseUrl}/c/${encodeURIComponent(campaignId)}/web`,
        request.query as Record<string, unknown>
      );
      const brandIconUrl = `${baseUrl.replace(/\/$/, "")}/admin/giveblack-icon.png`;

      const appleUrl = env.APP_STORE_URL || "https://apps.apple.com/app/giveblack";
      const playUrl = env.PLAY_STORE_URL || "https://play.google.com/store/apps/details?id=com.giveblack";

      const html = campaignShareLandingPage({
        pageTitle,
        metaDescription: plainDesc,
        ogTitle: pageTitle,
        ogDescription: plainDesc,
        ogImage,
        canonicalUrl,
        webCampaignUrl,
        campaignTitle: row.title,
        brandIconUrl,
        appleUrl,
        playUrl,
        showCancelled,
      });
      return reply.type("text/html").send(html);
    } catch (e) {
      app.log.error(e);
      return reply.type("text/html").send(notFoundPage());
    }
  });

  app.get("/c/:campaignId/web", async (request, reply) => {
    const { campaignId } = request.params as { campaignId: string };
    const q = request.query as { seller?: string; cancelled?: string };
    const showCancelled = q.cancelled === "1" || q.cancelled === "true";
    const proto = (request.headers["x-forwarded-proto"] as string) || request.protocol || "https";
    const host = (request.headers["x-forwarded-host"] as string) || request.hostname;
    const baseUrl = `${proto}://${host}`;
    const sellerCode = typeof q.seller === "string" ? q.seller.trim() : "";

    try {
      const campRes = await db.query(
        `SELECT c.id, c.title, c.description, c.story, c.about, c.main_image_url, c.location,
                c.organization_id, c.goal, c.status,
                (coalesce(c.raised, 0) + coalesce(cd.raised, 0)) as raised,
                (coalesce(c.donor_count, 0) + coalesce(cd.donor_count, 0))::int as donor_count,
                o.name AS org_name, o.image_url AS org_image_url, o.verified AS org_verified,
                o.description AS org_description, cat.name AS category_name
         FROM campaigns c
         JOIN organizations o ON o.id = c.organization_id
         LEFT JOIN categories cat ON cat.id = o.category_id
         LEFT JOIN LATERAL (
           SELECT coalesce(sum(d.amount), 0)::numeric AS raised, count(*)::int AS donor_count
           FROM donations d WHERE d.campaign_id = c.id AND d.status = 'succeeded'
         ) cd ON true
         WHERE c.id = $1
         LIMIT 1`,
        [campaignId]
      );
      if (!campRes.rows.length) {
        return reply.type("text/html").send(notFoundPage());
      }
      const row = campRes.rows[0] as {
        id: string;
        title: string;
        description: string | null;
        story: string | null;
        about: string | null;
        main_image_url: string | null;
        location: string | null;
        organization_id: string;
        org_name: string;
        org_image_url: string | null;
        org_verified: boolean;
        org_description: string | null;
        category_name: string | null;
        goal: number | string;
        raised: number | string;
        donor_count: number | string;
        status: string;
      };

      const galleryRes = await db.query(
        `SELECT image_url, caption FROM campaign_images WHERE campaign_id = $1 ORDER BY sort_order ASC`,
        [campaignId]
      );

      let fundraiserBanner: string | null = null;
      if (sellerCode) {
        const partRes = await db.query(
          `SELECT display_name FROM campaign_participants
           WHERE campaign_id = $1 AND lower(code) = lower($2) AND active = true
           LIMIT 1`,
          [campaignId, sellerCode]
        );
        const partName = (partRes.rows[0] as { display_name?: string } | undefined)?.display_name?.trim();
        if (partName) {
          fundraiserBanner = `Supporting ${partName}'s fundraiser`;
        }
      }

      const campaign: WebCampaignForDonate = {
        id: row.id,
        orgId: row.organization_id,
        title: row.title,
        description: row.description || `Support ${row.org_name} on GiveBlack.`,
        story: row.story,
        about: row.about,
        mainImageUrl: row.main_image_url,
        location: row.location,
        goal: Number(row.goal ?? 0) || 0,
        raised: Number(row.raised ?? 0) || 0,
        donorCount: Number(row.donor_count ?? 0) || 0,
        orgName: row.org_name,
        orgImageUrl: row.org_image_url,
        orgVerified: Boolean(row.org_verified),
        orgDescription: row.org_description,
        categoryName: row.category_name,
        status: row.status || "active",
        gallery: galleryRes.rows as { image_url: string; caption?: string | null }[],
      };

      return reply.type("text/html").send(
        webDonateWizardPage(
          {
            baseUrl,
            campaign,
            sellerCode: sellerCode || undefined,
            fundraiserBanner,
            showCancelled,
            supportEmail: env.SUPPORT_EMAIL || "support@giveblackapp.com",
            appleUrl: getStoreUrl("ios"),
            playUrl: getStoreUrl("android"),
          },
          webDarkThemeStyles()
        )
      );
    } catch (e) {
      app.log.error(e);
      return reply.type("text/html").send(notFoundPage());
    }
  });

  app.get("/auth/google/web/callback", async (request, reply) => {
    const proto = (request.headers["x-forwarded-proto"] as string) || request.protocol || "https";
    const host = (request.headers["x-forwarded-host"] as string) || request.hostname;
    const baseUrl = `${proto}://${host}`;
    return reply.type("text/html").send(webGoogleOAuthCallbackPage(baseUrl));
  });

  app.post("/api/payments/public-donate-checkout", async (request, reply) => {
    const body = publicDonateSchema.parse(request.body);
    const donorUserId = body.isAnonymous ? null : await optionalDonorUserId(app, request);
    const resolvedEmailForSecurity = normalizePaymentEmail(body.donorEmail);
    const sessionCheck = verifyDonationSessionToken(
      body.donationSessionToken,
      {
        orgId: body.orgId,
        campaignId: body.campaignId,
        amount: body.amount,
        currency: body.currency,
        email: resolvedEmailForSecurity,
        userId: donorUserId,
        source: "campaign_page",
      },
      { consume: true }
    );
    if (!sessionCheck.ok || !sessionCheck.payload) {
      logPaymentSecurityEvent(request.log, "public_donation_session_rejected", {
        reason: sessionCheck.reason,
        orgId: body.orgId,
        campaignId: body.campaignId,
      });
      return reply.code(403).send({ error: sessionCheck.reason || "Donation session is required." });
    }
    const rateCheck = checkPaymentRateLimit({
      action: "public-donate-checkout",
      ip: paymentClientIp(request),
      email: resolvedEmailForSecurity,
      userId: donorUserId,
      sessionId: sessionCheck.payload.sessionId,
      amount: body.amount,
      strict: true,
      logger: request.log,
    });
    if (!rateCheck.allowed) {
      return reply.code(429).send({ error: rateCheck.reason || "Too many payment attempts. Please try again later." });
    }
    const stripe = getStripe();
    if (!stripe) {
      return reply.code(503).send({ error: "Payments not configured" });
    }

    const campRes = await db.query(
      `SELECT c.title, c.organization_id, o.name as org_name
       FROM campaigns c JOIN organizations o ON c.organization_id = o.id
       WHERE c.id = $1 AND c.status = 'active'`,
      [body.campaignId]
    );
    if (!campRes.rows.length) {
      return reply.code(404).send({ error: "Campaign not found or inactive" });
    }
    const camp = campRes.rows[0] as any;
    if (camp.organization_id !== body.orgId) {
      return reply.code(400).send({ error: "Campaign does not belong to this organization" });
    }
    const orgName = camp.org_name;
    const campTitle = camp.title;

    const description = `Donation to ${orgName} - ${campTitle}`;

    const proto = request.headers["x-forwarded-proto"] || request.protocol || "https";
    const host = request.headers["x-forwarded-host"] || request.hostname;
    const baseUrl = `${proto}://${host}`;
    /** Stripe must redirect to a path nginx proxies to Node (e.g. /app/*); bare /c/* hits the static site. */
    const publicBase = env.EXPO_PUBLIC_API_URL?.replace(/\/$/, "") || baseUrl;

    const successUrl = `${publicBase}/c/${encodeURIComponent(body.campaignId)}/thank-you?session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${publicBase}/c/${encodeURIComponent(body.campaignId)}/web?cancelled=1`;

    if (donorUserId && body.donorEmail) {
      const row = await db.query("select lower(trim(email)) as e from users where id = $1", [donorUserId]);
      const accountEmail = (row.rows[0] as { e?: string } | undefined)?.e;
      if (accountEmail && body.donorEmail.toLowerCase() !== accountEmail) {
        return reply.code(400).send({ error: "Donor email must match your account email" });
      }
    }

    let resolvedEmail = (body.donorEmail || "").trim() || null;
    let resolvedName = body.isAnonymous ? null : (body.donorName || "").trim() || null;
    if (!body.isAnonymous && donorUserId) {
      const ures = await db.query("select email, full_name from users where id = $1", [donorUserId]);
      const u = ures.rows[0] as { email?: string; full_name?: string } | undefined;
      if (u?.email && !resolvedEmail) resolvedEmail = u.email;
      if (u?.full_name && !resolvedName) resolvedName = u.full_name;
    }

    if (!body.isAnonymous && !resolvedEmail && !donorUserId) {
      return reply.code(400).send({ error: "Email is required." });
    }

    const fundCode = body.organizationalCode || body.educationPartnerCode;
    const reinvestOptIn = body.reinvestOptIn ?? true;
    const reinvestPct = body.reinvestPct ?? 5;
    const endowmentOptIn = body.endowmentOptIn ?? true;
    const endowmentPct = body.endowmentPct ?? 1;
    const prepared = await prepareDonationCheckout({
      amount: body.amount,
      orgId: body.orgId,
      campaignId: body.campaignId,
      fundCode,
      sellerCode: body.sellerCode,
      participantId: body.participantId,
      reinvestOptIn,
      reinvestPct,
      endowmentOptIn,
      endowmentPct,
    });

    const sliceMeta = fundSliceMetadata(prepared, { reinvestPct, endowmentPct });

    const sessionParams: Record<string, unknown> = {
      mode: "payment" as const,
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
      payment_intent_data: {
        metadata: {
          orgId: body.orgId,
          campaignId: body.campaignId,
          type: "donation",
          isAnonymous: body.isAnonymous ? "true" : "false",
          donorName: body.isAnonymous ? "Anonymous" : (resolvedName || ""),
          donorEmail: resolvedEmail || "",
          source: "campaign_page",
          ...stripeSecurityMetadata({
            donationSessionId: sessionCheck.payload.sessionId,
            donorEmail: resolvedEmail,
            donorName: resolvedName,
            orgId: body.orgId,
            campaignId: body.campaignId,
            source: "campaign_page",
            ip: paymentClientIp(request),
          }),
          ...(donorUserId ? { donorUserId } : {}),
          ...sliceMeta,
        },
      },
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: {
        orgId: body.orgId,
        campaignId: body.campaignId,
        source: "campaign_page",
        donationSessionId: sessionCheck.payload.sessionId,
        ...(donorUserId ? { donorUserId } : {}),
        ...sliceMeta,
      },
    };

    if (resolvedEmail) {
      (sessionParams as { customer_email?: string }).customer_email = resolvedEmail;
    }

    const session = await stripe.checkout.sessions.create(sessionParams as any);

    /** Prefer Payment Intent id so `payment_intent.succeeded` matches this row immediately (session id alone relies on `checkout.session.completed`). */
    const donationStripeKey = stripeId(session.payment_intent) ?? session.id;
    const campPiId = stripeId(session.payment_intent);

    const donInsCamp = await db.query(
      donationInsertSql(),
      donationInsertValues(
        {
          orgId: body.orgId,
          campaignId: body.campaignId,
          userId: donorUserId,
          donorEmail: resolvedEmail,
          donorName: body.isAnonymous ? "Anonymous" : resolvedName,
          amount: body.amount,
          currency: body.currency,
          status: "pending",
          stripePaymentIntentId: donationStripeKey,
          prepared,
          reinvestOptIn,
          endowmentOptIn,
          isAnonymous: body.isAnonymous,
        },
        reinvestPct,
        endowmentPct
      )
    );
    const donationRowIdCamp = (donInsCamp.rows[0] as { id: string } | undefined)?.id;
    if (campPiId && donationRowIdCamp) {
      const piMeta: Record<string, string> = {
        orgId: body.orgId,
        campaignId: body.campaignId,
        type: "donation",
        isAnonymous: body.isAnonymous ? "true" : "false",
        donorName: body.isAnonymous ? "Anonymous" : (resolvedName || ""),
        donorEmail: resolvedEmail || "",
        source: "campaign_page",
        checkoutSessionId: session.id,
        ...stripeSecurityMetadata({
          donationSessionId: sessionCheck.payload.sessionId,
          donationId: donationRowIdCamp,
          userId: donorUserId,
          donorEmail: resolvedEmail,
          donorName: resolvedName,
          orgId: body.orgId,
          campaignId: body.campaignId,
          source: "campaign_page",
          ip: paymentClientIp(request),
        }),
      };
      if (donorUserId) piMeta.donorUserId = donorUserId;
      Object.assign(piMeta, sliceMeta);
      await stripe.paymentIntents.update(campPiId, { metadata: piMeta });
    }
    if (donationRowIdCamp) {
      await stripe.checkout.sessions.update(session.id, {
        metadata: {
          orgId: body.orgId,
          campaignId: body.campaignId,
          source: "campaign_page",
          donationSessionId: sessionCheck.payload.sessionId,
          donationId: donationRowIdCamp,
          ...(donorUserId ? { donorUserId } : {}),
        },
      });
    }

    return { url: session.url, sessionId: session.id };
  });
};

// Served by Fastify at /assets/ → nginx maps /app/assets/* → Fastify /assets/*
const DEFAULT_CAMPAIGN_OG_PATH = "/app/assets/og-image.png";

function stripHtmlForMeta(s: string): string {
  return s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Public site origin (never .../app) for absolute upload / OG image URLs. */
function requestSiteOrigin(proto: string, host: string): string {
  const fromReq = `${proto}://${host}`.replace(/\/$/, "").replace(/\/app$/i, "");
  if (fromReq && !/^https?:\/\/$/i.test(fromReq)) return fromReq;
  const fromEnv = (env.APP_URL || env.EXPO_PUBLIC_API_URL || "https://giveblackapp.com")
    .replace(/\/$/, "")
    .replace(/\/app$/i, "");
  return fromEnv || "https://giveblackapp.com";
}

/**
 * Absolute OG image URL. Uses campaign `main_image_url` when set (R2 or /uploads/...).
 * Never prefixes uploads with `/app` (that 404s under EXPO_PUBLIC_API_URL).
 */
function resolveCampaignOgImage(
  mainImageUrl: string | null | undefined,
  siteOrigin: string,
  fallbackAbsolute: string
): string {
  if (!mainImageUrl || !String(mainImageUrl).trim()) return fallbackAbsolute;
  let u = String(mainImageUrl).trim();
  if (u.startsWith("http://") || u.startsWith("https://")) return u;
  if (u.startsWith("/app/uploads/")) {
    u = `/uploads/${u.slice("/app/uploads/".length)}`;
  } else if (u.startsWith("uploads/")) {
    u = `/${u}`;
  } else if (!u.startsWith("/")) {
    u = `/${u}`;
  }
  const origin = siteOrigin.replace(/\/$/, "").replace(/\/app$/i, "");
  return `${origin}${u}`;
}

function cancelBannerHtml(webUrl: string): string {
  const web = escHtml(webUrl);
  return `<div class="cancel-banner" id="cancelBanner" role="status">
  Payment cancelled. <a href="${web}">Try again</a>
  <button type="button" class="cancel-dismiss" onclick="this.parentElement.remove()" aria-label="Dismiss">×</button>
</div>`;
}

function campaignShareLandingPage(opts: {
  pageTitle: string;
  metaDescription: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  canonicalUrl: string;
  webCampaignUrl: string;
  campaignTitle: string;
  brandIconUrl: string;
  appleUrl: string;
  playUrl: string;
  showCancelled?: boolean;
}): string {
  const t = escHtml(opts.pageTitle);
  const d = escHtml(opts.metaDescription);
  const ogT = escHtml(opts.ogTitle);
  const ogD = escHtml(opts.ogDescription);
  const img = escHtml(opts.ogImage);
  const canon = escHtml(opts.canonicalUrl);
  const web = escHtml(opts.webCampaignUrl);
  const cTitle = escHtml(opts.campaignTitle);
  const iconHref = escHtml(opts.brandIconUrl);
  const appleHref = escHtml(opts.appleUrl);
  const playHref = escHtml(opts.playUrl);
  const appStoreId = "1474463975";
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${t}</title>
<meta name="description" content="${d}"/>
<link rel="canonical" href="${canon}"/>
<link rel="icon" type="image/png" href="${iconHref}"/>
<link rel="apple-touch-icon" href="${iconHref}"/>
<meta name="apple-itunes-app" content="app-id=${appStoreId}, app-argument=${canon}"/>
<meta property="og:title" content="${ogT}"/>
<meta property="og:description" content="${ogD}"/>
<meta property="og:type" content="website"/>
<meta property="og:url" content="${canon}"/>
<meta property="og:image" content="${img}"/>
<meta property="og:image:secure_url" content="${img}"/>
<meta property="og:image:alt" content="${ogT}"/>
<meta property="og:site_name" content="Give Black"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${ogT}"/>
<meta name="twitter:description" content="${ogD}"/>
<meta name="twitter:image" content="${img}"/>
<style>
*{margin:0;padding:0;box-sizing:border-box;}
body{font-family:system-ui,-apple-system,sans-serif;background:#fafafa;color:#111;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;}
.brand{color:#1cbf72;font-weight:800;font-size:18px;margin-bottom:16px;}
h1{font-size:22px;font-weight:700;margin-bottom:12px;line-height:1.25;max-width:420px;}
p{color:#6b7280;font-size:15px;margin-bottom:24px;max-width:400px;line-height:1.45;}
a.btn{display:inline-block;padding:14px 28px;background:#1cbf72;color:#fff;border-radius:12px;font-weight:700;text-decoration:none;font-size:16px;}
a.btn:hover{background:#1cbf72;}
.cancel-banner{position:fixed;top:0;left:0;right:0;background:#fef3c7;border-bottom:1px solid #fcd34d;color:#92400e;padding:10px 40px 10px 16px;font-size:14px;z-index:100;text-align:center;}
.cancel-banner a{color:#b45309;font-weight:700;text-decoration:none;}
.cancel-dismiss{position:absolute;right:12px;top:50%;transform:translateY(-50%);border:0;background:transparent;font-size:20px;line-height:1;cursor:pointer;color:#92400e;padding:4px 8px;}
</style>
<script>
(function(){
  var ua=(navigator.userAgent||'').toLowerCase();
  var bot=/bot|facebookexternalhit|whatsapp|twitterbot|linkedinbot|slackbot|telegrambot|discordbot|googlebot|bingpreview|embedly|pinterest|applebot|iMessage|preview/i.test(ua);
  if(!bot){ window.location.replace(${JSON.stringify(opts.webCampaignUrl)}); }
})();
</script>
</head><body>
${opts.showCancelled ? cancelBannerHtml(opts.webCampaignUrl) : ""}
<div class="brand">Give Black</div>
<h1>${cTitle}</h1>
<p>${d}</p>
<p><a class="btn" href="${web}">View campaign &amp; donate</a></p>
<p style="margin-top:-8px;font-size:13px;color:#6b7280;">
  Prefer the app? <a href="${appleHref}" rel="noopener" style="color:#1cbf72;text-decoration:none;">iOS</a> ·
  <a href="${playHref}" rel="noopener" style="color:#1cbf72;text-decoration:none;">Android</a>
</p>
</body></html>`;
}

function deepLinkLandingPage(opts: {
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  canonicalUrl: string;
  deepLink: string;
  webFallback: string;
  appleUrl: string;
  playUrl: string;
}): string {
  const title = escHtml(opts.title);
  const desc = escHtml(opts.description);
  const ogT = escHtml(opts.ogTitle);
  const ogD = escHtml(opts.ogDescription);
  const img = escHtml(opts.ogImage);
  const canon = escHtml(opts.canonicalUrl);
  const deep = escHtml(opts.deepLink);
  const web = escHtml(opts.webFallback);
  const apple = escHtml(opts.appleUrl);
  const play = escHtml(opts.playUrl);
  const deepJs = JSON.stringify(opts.deepLink);
  const webJs = JSON.stringify(opts.webFallback);

  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
<meta name="description" content="${desc}"/>
<link rel="canonical" href="${canon}"/>
<meta property="og:title" content="${ogT}"/>
<meta property="og:description" content="${ogD}"/>
<meta property="og:type" content="website"/>
<meta property="og:url" content="${canon}"/>
<meta property="og:image" content="${img}"/>
<meta property="og:image:width" content="1200"/>
<meta property="og:image:height" content="630"/>
<meta property="og:image:alt" content="${ogT}"/>
<meta property="og:site_name" content="Give Black"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${ogT}"/>
<meta name="twitter:description" content="${ogD}"/>
<meta name="twitter:image" content="${img}"/>
<style>${baseStyles()}
.center{display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;}
.center h1{font-size:22px;margin-bottom:10px;}
.center p{color:#6b7280;margin-bottom:18px;line-height:1.45;max-width:420px;}
.row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:10px;}
.btn-link{display:inline-block;padding:12px 18px;border-radius:12px;font-weight:700;text-decoration:none;font-size:15px;}
.btn-app{background:#1cbf72;color:#fff;}
.btn-app:hover{background:#1cbf72;}
.btn-store{background:#111;color:#fff;}
.btn-store:hover{opacity:0.92;}
.btn-web{background:#fff;border:1px solid #e5e7eb;color:#111;}
.btn-web:hover{background:#f3f4f6;}
.hint{font-size:12px;color:#9ca3af;margin-top:10px;}
</style>
<script>
(function(){
  var started = Date.now();
  function goWeb(){
    window.location.replace(${webJs});
  }
  window.location.href = ${deepJs};
  setTimeout(function(){
    if(document.hidden) return;
    if(Date.now() - started < 800) return;
    goWeb();
  }, 1200);
})();
</script>
</head><body>
<div class="center">
  <div>
    <div class="brand">Give Black</div>
    <h1>${title}</h1>
    <p>${desc}</p>
    <div class="row">
      <a class="btn-link btn-app" href="${deep}">Open in app</a>
      <a class="btn-link btn-web" href="${web}">Donate on web</a>
    </div>
    <div class="hint">If the app doesn&apos;t open, you&apos;ll continue to secure web checkout.</div>
    <div class="row" style="margin-top:12px;">
      <a class="btn-link btn-store" href="${apple}">iOS</a>
      <a class="btn-link btn-store" href="${play}">Android</a>
    </div>
  </div>
</div>
</body></html>`;
}


function notFoundPage() {
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Campaign Not Found | GiveBlack</title>
<style>${baseStyles()}
.center{display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;}
.center h1{font-size:24px;margin-bottom:8px;}
.center p{color:#6b7280;margin-bottom:24px;}
</style>
</head><body>
<div class="center">
  <div>
    <h1>Campaign Not Found</h1>
    <p>This campaign may have ended or the link is incorrect.</p>
    <a href="https://giveblackapp.com/" class="btn-primary" style="display:inline-block;text-decoration:none;">Go Home</a>
  </div>
</div>
</body></html>`;
}


function thankYouPage(opts: {
  camp: { title: string; org_name: string };
  amount: number;
  currency: string;
  donorName: string;
  isAnonymous: boolean;
  reference: string;
  donationId: string;
  baseUrl: string;
  campaignId: string;
  donorEmailHint: string | null;
  appleUrl: string;
  playUrl: string;
  loginUrl: string;
  pageState: "succeeded" | "processing" | "failed" | "missing";
  sessionId: string;
  apiBase: string;
  webDonateUrl: string;
  paymentStatus: string;
  supportEmail?: string;
  feeBreakdown?: DonationFeeBreakdown | null;
  fundOrgName?: string | null;
}) {
  const {
    camp,
    amount,
    currency,
    donorName,
    isAnonymous,
    reference,
    donationId,
    baseUrl,
    campaignId,
    donorEmailHint,
    appleUrl,
    playUrl,
    loginUrl,
    pageState,
    sessionId,
    apiBase,
    webDonateUrl,
    supportEmail = "support@giveblackapp.com",
    feeBreakdown = null,
    fundOrgName = null,
  } = opts;

  const baseTrimmed = baseUrl.replace(/\/$/, "");
  const logoUrl = escHtml(`${baseTrimmed}/app/assets/giveblack-wordmark-dark.png`);
  const supportMail = escHtml(supportEmail);

  const amtStr = amount.toLocaleString("en-US", { style: "currency", currency: currency.toUpperCase() });
  const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  const feeBreakdownHtml =
    feeBreakdown && pageState === "succeeded"
      ? `<div class="fee-breakdown-card">
      <h3 class="fee-breakdown-title">Fee Breakdown</h3>
      <div class="receipt-details fee-breakdown-details">
        ${feeBreakdownReceiptRowsHtml(feeBreakdown, camp.org_name, { fundOrgName, currency })}
      </div>
    </div>`
      : "";
  const receiptUrl =
    donationId && pageState === "succeeded" ? `/c/receipt-pdf?donationId=${encodeURIComponent(donationId)}` : "";
  const receiptAbs = receiptUrl ? `${baseUrl.replace(/\/$/, "")}${receiptUrl}` : "";
  const accountBlock =
    pageState === "succeeded" && !isAnonymous && donorEmailHint
      ? `<div class="account-hint glass-card">
      <h3>Track your impact</h3>
      <p>Download the GiveBlack app and sign in with <strong>${escHtml(donorEmailHint)}</strong> to see this donation in your history.</p>
      <p class="claim-note">New account? Use <strong>Profile → Link donation</strong> if this gift does not appear automatically.</p>
      <a href="${escHtml(loginUrl)}" class="btn-outline" target="_blank" rel="noopener">Open GiveBlack</a>
    </div>`
      : pageState === "succeeded" && !isAnonymous
        ? `<div class="account-hint glass-card">
      <h3>Track your impact</h3>
      <p><a href="${escHtml(loginUrl)}" class="link-violet" target="_blank" rel="noopener">Open GiveBlack</a> and sign in with the same email you used at checkout.</p>
    </div>`
        : pageState === "succeeded" && isAnonymous
          ? `<div class="account-hint glass-card">
      <h3>Receipt on the way</h3>
      <p>Your gift was recorded anonymously. Check your email for a receipt from Stripe.</p>
    </div>`
          : "";

  let mainContent = "";
  if (pageState === "processing") {
    mainContent = `
    <div class="success-header processing-header">
      <div class="check-circle processing"><div class="spinner"></div></div>
      <h1>Confirming your donation…</h1>
      <p class="subtitle">Payment received. Finishing up (usually a few seconds)</p>
    </div>
    <div class="receipt-section">
      <div class="amount-display">${amtStr}</div>
      <p class="note" style="text-align:center;">Please keep this page open while we confirm your gift.</p>
    </div>`;
  } else if (pageState === "failed" || pageState === "missing") {
    mainContent = `
    <div class="success-header failed-header">
      <div class="check-circle failed">!</div>
      <h1>${pageState === "missing" ? "Session not found" : "Payment not completed"}</h1>
      <p class="subtitle">${pageState === "missing" ? "We could not find your checkout session." : "Your payment was not completed or was cancelled."}</p>
    </div>
    <div class="receipt-section" style="text-align:center;">
      <a class="btn-primary" href="${escHtml(webDonateUrl)}" style="text-decoration:none;display:inline-block;width:auto;padding:14px 28px;">Try donating again</a>
    </div>`;
  } else {
    mainContent = `
    <div class="success-header">
      <div class="check-circle">
        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      </div>
      <h1>Thank You for Your Donation!</h1>
      <p class="subtitle">Your generosity makes a real difference</p>
    </div>

    <div class="receipt-section">
      <div class="amount-display">${amtStr}</div>

      <div class="receipt-details">
        <div class="receipt-row"><span>Status</span><span style="color:#1cbf72;">Confirmed</span></div>
        <div class="receipt-row"><span>Donor</span><span>${isAnonymous ? "Anonymous" : escHtml(donorName)}</span></div>
        <div class="receipt-row"><span>Campaign</span><span>${escHtml(camp.title)}</span></div>
        <div class="receipt-row"><span>Organization</span><span>${escHtml(camp.org_name)}</span></div>
        <div class="receipt-row"><span>Date</span><span>${today}</span></div>
        ${reference ? `<div class="receipt-row"><span>Reference</span><span style="font-family:monospace">${reference}</span></div>` : ""}
      </div>

      ${feeBreakdownHtml}

      ${receiptUrl ? `<div class="receipt-actions">
        <a class="btn-primary" href="${receiptUrl}" download>Download receipt (PDF)</a>
        <button type="button" class="btn-secondary-outline" id="shareReceiptBtn">Share receipt</button>
        <a class="btn-secondary-outline" href="${receiptUrl}" target="_blank" rel="noopener">Open receipt</a>
        <div class="receipt-link-wrap">
          <div class="receipt-link-label">Receipt link</div>
          <input class="receipt-link" id="receiptLinkInput" readonly value="${escHtml(receiptAbs)}" />
          <div class="copy-hint" id="copyHint">Tap Share or copy the link to save your receipt.</div>
        </div>
      </div>` : ""}
    </div>`;
  }

  const apiBaseTrimmed = apiBase.replace(/\/$/, "");
  const pollScript =
    pageState === "processing" && sessionId
      ? `<script>
(function(){
  var sessionId=${JSON.stringify(sessionId)};
  var apiBase=${JSON.stringify(apiBaseTrimmed)};
  var attempts=0;
  async function tick(){
    attempts++;
    try{
      await fetch(apiBase + '/api/payments/finalize-checkout-donation', {
        method:'POST',
        headers:{'content-type':'application/json'},
        body: JSON.stringify({ sessionId: sessionId })
      });
    }catch(e){}
    try{
      var res=await fetch(apiBase + '/api/payments/checkout-status?session_id=' + encodeURIComponent(sessionId));
      if(res.ok){
        var data=await res.json();
        if(data.paymentStatus==='paid' && data.donation && data.donation.status==='succeeded'){
          location.reload();
          return;
        }
      }
    }catch(e){}
    if(attempts < 12){ setTimeout(tick, 650); }
    else { location.reload(); }
  }
  setTimeout(tick, 400);
})();
</script>`
      : "";

  const showAppSection = pageState === "succeeded";

  const shareScript =
    pageState === "succeeded" && receiptAbs
      ? `<script>
(function(){
  var receiptUrl=${JSON.stringify(receiptAbs)};
  var receiptTitle=${JSON.stringify(`Donation receipt - ${camp.title}`)};
  var btn=document.getElementById('shareReceiptBtn');
  var hint=document.getElementById('copyHint');
  var input=document.getElementById('receiptLinkInput');
  if(!btn) return;
  btn.addEventListener('click', async function(){
    try{
      if(navigator.share){
        await navigator.share({ title: receiptTitle, text: 'Thank you for your gift on GiveBlack.', url: receiptUrl });
        if(hint) hint.textContent = 'Shared successfully.';
        return;
      }
    }catch(e){ if(e && e.name === 'AbortError') return; }
    if(input){
      input.select();
      input.setSelectionRange(0, 99999);
      try{
        if(navigator.clipboard && navigator.clipboard.writeText){
          await navigator.clipboard.writeText(receiptUrl);
          if(hint) hint.textContent = 'Receipt link copied to clipboard.';
          return;
        }
      }catch(e2){}
    }
    if(hint) hint.textContent = 'Copy the receipt link above to share it.';
  });
})();
</script>`
      : "";

  return `<!DOCTYPE html>
<html lang="en" class="dark"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/>
<meta name="theme-color" content="#09090b"/>
<title>Thank You | GiveBlack</title>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" rel="stylesheet"/>
<style>${webDarkThemeStyles()}${webWizardStepStyles()}${thankYouStyles()}</style>
</head><body class="has-floating-dock">

<div class="sticky-top-stack">
<header class="sticky-header">
  <a href="${escHtml(loginUrl)}" class="logo-link" aria-label="GiveBlack home">
    <img src="${logoUrl}" alt="GiveBlack" class="wordmark" width="140" height="32"/>
  </a>
</header>
<nav class="wizard-step-nav" role="list" aria-label="Donation steps">
  ${webDonateStepNavMarkup({ activeStep: 4 })}
</nav>
<p class="wizard-current-label">Step <strong>4</strong> of 4: <strong>Thank you</strong></p>
</div>

<main class="page">
  <div class="glass-card thank-you-card">

    ${mainContent}

    ${showAppSection ? `<div class="app-section">
      <div class="app-icon">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#1cbf72" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect>
          <line x1="12" y1="18" x2="12.01" y2="18"></line>
        </svg>
      </div>
      <h2>Download the GiveBlack app</h2>
      <p class="hint">Track donations, view your impact, and discover more campaigns to support.</p>
    </div>` : ""}

    ${accountBlock}

    ${showAppSection ? `<div class="support-section glass-card">
      <h3>Help &amp; support</h3>
      <p class="hint">Questions about your donation or receipt? Our team is here to help.</p>
      <p class="hint"><a href="mailto:${supportMail}" class="link-violet">${supportMail}</a></p>
    </div>` : ""}

    <div class="back-link">
      <a href="/c/${encodeURIComponent(campaignId)}/web">← Donate again</a>
    </div>
  </div>

  <footer class="page-footer">
    <p>Need help? Email <a href="mailto:${supportMail}">${supportMail}</a></p>
    <p class="footer-muted">GiveBlack: simplifying giving for Black organizations globally</p>
  </footer>
</main>
${pollScript}
${shareScript}
</body></html>`;
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function webDarkThemeStyles() {
  return `
*{margin:0;padding:0;box-sizing:border-box;}
html,body{min-height:100%;background:#09090b;color:#fafafa;}
body{font-family:'Poppins',system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased;}
a{color:inherit;}
.sticky-header{position:sticky;top:0;z-index:50;background:rgba(9,9,11,0.88);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-bottom:1px solid rgba(255,255,255,0.08);padding:14px 20px;}
.logo-link{display:inline-flex;align-items:center;text-decoration:none;}
.wordmark{display:block;height:28px;width:auto;max-width:160px;object-fit:contain;}
.page{max-width:640px;margin:0 auto;padding:20px 16px 48px;}
.glass-card{background:rgba(39,39,42,0.45);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,0.1);border-radius:24px;padding:20px;margin-bottom:16px;}
.glass-input-wrap{border-radius:16px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.05);backdrop-filter:blur(6px);transition:border-color 0.2s,background 0.2s;}
.glass-input-wrap:focus-within{border-color:rgba(167,139,250,0.65);background:rgba(139,92,246,0.08);}
.glass-input{width:100%;background:transparent;border:none;padding:16px;font-size:16px;color:#fafafa;outline:none;font-family:inherit;-webkit-appearance:none;border-radius:16px;}
.glass-input::placeholder{color:rgba(161,161,170,0.85);}
.field{display:flex;flex-direction:column;gap:8px;margin-bottom:16px;}
.label{font-size:13px;font-weight:600;color:rgba(161,161,170,0.95);}
.hint{font-size:12px;color:rgba(161,161,170,0.9);line-height:1.5;}
.link-violet{color:#a78bfa;text-decoration:none;}
.link-violet:hover{text-decoration:underline;}
.btn-primary{display:block;width:100%;padding:16px;background:#1cbf72;color:#fff;border:none;border-radius:16px;font-size:16px;font-weight:700;cursor:pointer;font-family:inherit;transition:background 0.2s,opacity 0.2s;}
.btn-primary:hover{background:#17a864;}
.btn-primary:disabled{background:rgba(113,113,122,0.6);cursor:not-allowed;}
.btn-outline{display:inline-flex;align-items:center;justify-content:center;padding:10px 16px;border-radius:14px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.04);color:#fafafa;font-size:13px;font-weight:600;text-decoration:none;transition:background 0.2s;}
.btn-outline:hover{background:rgba(255,255,255,0.08);}
.btn-store-sm{font-size:12px;padding:8px 12px;}
.hero-card{padding:0;overflow:hidden;}
.hero-image-wrap{width:100%;aspect-ratio:16/9;background:#18181b;overflow:hidden;}
.hero-image{width:100%;height:100%;object-fit:cover;display:block;}
.hero-body{padding:18px 20px 20px;}
.hero-body h1{font-size:22px;font-weight:700;line-height:1.25;margin-bottom:8px;}
.hero-desc{font-size:14px;color:rgba(212,212,216,0.92);line-height:1.55;margin-bottom:12px;}
.beneficiary{font-size:12px;color:rgba(161,161,170,0.95);}
.beneficiary strong{color:#e4e4e7;}
.progress-wrap{margin:12px 0 4px;}
.progress-meta{display:flex;justify-content:space-between;font-size:12px;color:rgba(161,161,170,0.95);margin-bottom:6px;}
.progress-track{height:8px;border-radius:999px;background:rgba(255,255,255,0.08);overflow:hidden;}
.progress-fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#1cbf72,#22d87a);}
.raised-only{font-size:13px;color:#1cbf72;font-weight:600;margin:8px 0;}
.form-card{padding:22px 20px;}
.form-heading{font-size:20px;font-weight:600;line-height:1.3;margin-bottom:6px;}
.form-heading-light{font-weight:400;color:rgba(212,212,216,0.9);}
.form-sub{font-size:13px;color:rgba(161,161,170,0.95);margin-bottom:18px;line-height:1.45;}
.amount-chips{display:flex;flex-wrap:wrap;gap:8px;}
.chip{border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.04);border-radius:999px;padding:10px 16px;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;color:#fafafa;transition:all 0.15s;}
.chip.active{background:rgba(28,191,114,0.15);border-color:rgba(28,191,114,0.65);color:#86efac;}
.anon-row{margin-bottom:14px;}
.checkbox-label{display:flex;align-items:flex-start;gap:10px;cursor:pointer;font-size:14px;color:rgba(250,250,250,0.92);}
.custom-checkbox{width:18px;height:18px;margin-top:2px;accent-color:#1cbf72;flex-shrink:0;}
.account-section{margin:8px 0 18px;padding:16px!important;}
.account-title{font-size:15px;font-weight:700;margin-bottom:6px;}
.account-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;}
.account-foot{margin-top:10px;}
.turnstile-wrap{margin:12px 0 4px;}
.actions{margin-top:8px;}
.err{color:#f87171;font-size:13px;margin-top:10px;min-height:18px;text-align:center;}
.cancel-banner{background:rgba(234,179,8,0.12);border:1px solid rgba(234,179,8,0.35);color:#fde68a;border-radius:14px;padding:12px 14px;font-size:14px;margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:8px;}
.cancel-dismiss{border:0;background:transparent;font-size:22px;line-height:1;cursor:pointer;color:#fde68a;padding:0 4px;}
.fundraiser-banner{background:rgba(28,191,114,0.12);border:1px solid rgba(28,191,114,0.35);color:#86efac;border-radius:14px;padding:12px 14px;font-size:14px;font-weight:600;margin-bottom:14px;}
.page-footer{text-align:center;padding:20px 0 0;font-size:13px;color:rgba(161,161,170,0.95);}
.page-footer a{color:#a78bfa;text-decoration:none;}
.page-footer a:hover{text-decoration:underline;}
.footer-muted{font-size:11px;margin-top:6px;color:rgba(113,113,122,0.95);}
`;
}

function baseStyles() {
  return `
*{margin:0;padding:0;box-sizing:border-box;}
body{font-family:'Poppins',sans-serif;background:#f5f5f5;color:#111;min-height:100vh;}
.top-bar{background:#111;padding:16px 24px;display:flex;align-items:center;}
.logo{color:#1cbf72;font-weight:800;font-size:20px;letter-spacing:0.5px;}
.page{max-width:520px;margin:0 auto;padding:24px 16px 40px;}
.card{background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);}
.btn-primary{display:block;width:100%;padding:16px;background:#1cbf72;color:#fff;border:none;border-radius:12px;font-size:16px;font-weight:700;cursor:pointer;font-family:inherit;transition:background 0.2s;}
.btn-primary:hover{background:#1cbf72;}
.btn-primary:disabled{background:#9ca3af;cursor:not-allowed;}
.page-footer{text-align:center;padding:24px 0 0;font-size:12px;color:#9ca3af;}
.error-msg{color:#dc2626;font-size:13px;margin-top:8px;text-align:center;min-height:18px;}
`;
}


function thankYouStyles() {
  return `
.thank-you-card{padding:0;overflow:hidden;}
.success-header{background:linear-gradient(135deg,rgba(28,191,114,0.35),rgba(28,191,114,0.12));padding:36px 24px;text-align:center;border-bottom:1px solid rgba(255,255,255,0.08);}
.processing-header{background:linear-gradient(135deg,rgba(14,165,233,0.35),rgba(2,132,199,0.12));}
.failed-header{background:linear-gradient(135deg,rgba(113,113,122,0.35),rgba(75,85,99,0.12));}
.check-circle{width:64px;height:64px;background:rgba(255,255,255,0.12);border-radius:50%;display:flex;align-items:center;justify-content:center;margin:0 auto 16px;}
.check-circle.failed{font-size:28px;font-weight:800;color:#fafafa;}
.check-circle.processing{background:rgba(255,255,255,0.1);}
.spinner{width:28px;height:28px;border:3px solid rgba(255,255,255,0.25);border-top-color:#fff;border-radius:50%;animation:spin 0.8s linear infinite;}
@keyframes spin{to{transform:rotate(360deg);}}
.success-header h1{font-size:22px;font-weight:700;margin-bottom:6px;}
.subtitle{opacity:0.85;font-size:14px;color:rgba(212,212,216,0.9);}
.receipt-section{padding:24px;}
.amount-display{text-align:center;font-size:36px;font-weight:800;color:#1cbf72;margin-bottom:20px;}
.receipt-details{background:rgba(255,255,255,0.04);border-radius:14px;padding:16px;border:1px solid rgba(255,255,255,0.08);}
.receipt-row{display:flex;justify-content:space-between;padding:10px 0;font-size:13px;border-bottom:1px solid rgba(255,255,255,0.06);}
.receipt-row:last-child{border-bottom:none;}
.receipt-row span:first-child{color:rgba(161,161,170,0.95);}
.receipt-row span:last-child{font-weight:600;color:#fafafa;}
.fee-breakdown-card{margin-top:16px;}
.fee-breakdown-title{font-size:16px;font-weight:700;color:#fafafa;margin-bottom:10px;}
.fee-breakdown-details{margin-top:0;}
.receipt-row.fee-org-row span:last-child{color:#1cbf72;}
.receipt-row.fee-total-row span{font-size:15px;font-weight:800;color:#fafafa;}
.receipt-actions{display:flex;flex-direction:column;gap:10px;margin-top:16px;}
.btn-secondary-outline{display:block;width:100%;padding:14px 16px;background:rgba(255,255,255,0.04);color:#fafafa;border:1px solid rgba(255,255,255,0.12);border-radius:14px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;text-decoration:none;text-align:center;transition:background 0.2s;}
.btn-secondary-outline:hover{background:rgba(255,255,255,0.08);}
.copy-hint{min-height:18px;font-size:12px;color:rgba(161,161,170,0.9);text-align:center;}
.receipt-link-wrap{border:1px solid rgba(255,255,255,0.1);border-radius:14px;padding:12px;background:rgba(255,255,255,0.03);}
.receipt-link-label{font-size:12px;color:rgba(161,161,170,0.95);margin-bottom:6px;font-weight:600;}
.receipt-link{width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.08);background:rgba(9,9,11,0.5);color:#e4e4e7;font-size:12px;outline:none;font-family:monospace;}
.app-section{padding:0 24px 24px;text-align:center;}
.app-icon{width:56px;height:56px;background:rgba(28,191,114,0.12);border-radius:14px;display:flex;align-items:center;justify-content:center;margin:0 auto 12px;}
.app-section h2{font-size:18px;font-weight:700;margin-bottom:6px;}
.store-buttons{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;}
.store-btn{display:flex;align-items:center;gap:8px;padding:10px 16px;border-radius:12px;text-decoration:none;color:#fff;font-size:13px;transition:opacity 0.2s;border:1px solid rgba(255,255,255,0.1);}
.store-btn:hover{opacity:0.92;}
.store-btn small{font-size:10px;opacity:0.8;display:block;line-height:1;}
.store-btn div div{font-weight:600;font-size:14px;line-height:1.2;}
.apple-btn,.google-btn{background:#18181b;}
.back-link{text-align:center;padding:16px 24px 24px;}
.back-link a{color:#a78bfa;font-size:14px;font-weight:500;text-decoration:none;}
.back-link a:hover{text-decoration:underline;}
.account-hint{margin:0 24px 20px;padding:16px!important;text-align:left;}
.account-hint h3{font-size:16px;font-weight:700;margin-bottom:8px;}
.support-section{margin:0 24px 20px;padding:16px!important;text-align:left;}
.support-section h3{font-size:16px;font-weight:700;margin-bottom:8px;}
.claim-note{font-size:12px!important;color:rgba(113,113,122,0.95)!important;}
@media (max-width:420px){
  .btn-primary,.btn-secondary-outline{padding:14px;}
}
`;
}
