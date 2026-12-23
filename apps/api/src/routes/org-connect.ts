import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../lib/db.js";
import { resolveOrgForCharityUser } from "../lib/charity-org.js";
import { env } from "../config/env.js";
import { getStripe } from "../services/stripe.js";

function publicWebOrigin(): string {
  if (env.APP_URL) return env.APP_URL.replace(/\/$/, "");
  const api = env.EXPO_PUBLIC_API_URL?.replace(/\/app\/?$/, "").replace(/\/$/, "");
  if (api) return api;
  return `https://${process.env.EXPO_PUBLIC_DOMAIN || "giveblackapp.com"}`;
}

function orgPortalUrl(): string {
  const fromEnv = (process.env.ORG_PORTAL_URL || "").trim().replace(/\/$/, "");
  if (fromEnv) return fromEnv;
  return "https://org.giveblackapp.com";
}

function appDeepLinkUrl(input: { state: "refresh" | "complete" }): string {
  // Matches app.json -> expo.scheme = "giveblack"
  return `giveblack://org-stripe?state=${encodeURIComponent(input.state)}`;
}

export const orgConnectRoutes: FastifyPluginAsync = async (app) => {
  // Public endpoint Stripe returns to (must be https). It then deep-links into the app.
  app.get("/api/org/connect/stripe-redirect", async (request, reply) => {
    const q = request.query as { state?: string };
    const state = q.state === "refresh" ? "refresh" : "complete";
    const deepLink = appDeepLinkUrl({ state });
    const webReturn = `${orgPortalUrl()}/payouts?stripe=${encodeURIComponent(state)}`;
    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Returning to GiveBlack</title>
  <style>
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#0d0d0d;color:#fff;margin:0;padding:32px}
    .card{max-width:520px;margin:0 auto;background:#111;border:1px solid #222;border-radius:16px;padding:22px}
    a{color:#34d399;text-decoration:none;font-weight:600}
    .muted{color:#b3b3b3;font-size:14px;line-height:1.6}
    .btn{display:inline-block;margin-top:12px;padding:10px 16px;border-radius:12px;background:#1db954;color:#fff;text-decoration:none;font-weight:600}
  </style>
  <script>
    (function(){
      var isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
      var appUrl = ${JSON.stringify(deepLink)};
      var webUrl = ${JSON.stringify(webReturn)};
      if (isMobile) {
        window.location.href = appUrl;
        setTimeout(function(){ window.location.href = appUrl; }, 900);
      } else {
        window.location.href = webUrl;
      }
    })();
  </script>
</head>
<body>
  <div class="card">
    <h2 style="margin:0 0 8px 0;font-size:20px;">Returning to GiveBlack</h2>
    <p class="muted" style="margin:0 0 14px 0;">Choose where to continue.</p>
    <p style="margin:0;"><a href="${deepLink}">Open mobile app</a></p>
    <p style="margin:12px 0 0 0;"><a class="btn" href="${webReturn}">Organization portal</a></p>
  </div>
</body>
</html>`;
    reply.header("Content-Type", "text/html; charset=utf-8");
    reply.header("Cache-Control", "no-store, max-age=0");
    reply.header("Pragma", "no-cache");
    return reply.send(html);
  });

  app.get(
    "/api/org/connect/status",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const user = request.user as { sub: string };
      const userRes = await db.query("select email from users where id = $1", [user.sub]);
      const email = (userRes.rows[0] as Record<string, unknown> | undefined)?.email as string | undefined;
      if (!email) return reply.code(401).send({ error: "User not found" });

      const resolved = await resolveOrgForCharityUser(user.sub, email);
      if (!resolved) return reply.code(404).send({ error: "No organization linked to your account" });

      const orgRes = await db.query(
        "select id, stripe_account_id, payouts_enabled from organizations where id = $1 limit 1",
        [resolved.id]
      );
      const row = orgRes.rows[0] as
        | { id: string; stripe_account_id?: string | null; payouts_enabled?: boolean }
        | undefined;
      if (!row) return reply.code(404).send({ error: "No organization linked to your account" });

      return {
        connected: Boolean(row.stripe_account_id),
        payouts_enabled: Boolean(row.payouts_enabled),
        details_submitted: Boolean(row.stripe_account_id),
      };
    }
  );

  app.post(
    "/api/org/connect/sync",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      if (!env.STRIPE_SECRET_KEY) return reply.code(503).send({ error: "Stripe not configured" });

      const user = request.user as { sub: string };
      const userRes = await db.query("select email from users where id = $1", [user.sub]);
      const email = (userRes.rows[0] as Record<string, unknown> | undefined)?.email as string | undefined;
      if (!email) return reply.code(401).send({ error: "User not found" });

      const resolved = await resolveOrgForCharityUser(user.sub, email);
      if (!resolved) return reply.code(404).send({ error: "No organization linked to your account" });

      const orgRes = await db.query(
        "select id, stripe_account_id from organizations where id = $1 limit 1",
        [resolved.id]
      );
      const row = orgRes.rows[0] as { id: string; stripe_account_id?: string | null } | undefined;
      if (!row?.stripe_account_id) return reply.code(400).send({ error: "Organization is not connected to Stripe yet." });

      const stripe = getStripe();
      const account = await stripe.accounts.retrieve(row.stripe_account_id);
      const payoutsEnabled = Boolean((account as any).payouts_enabled);
      await db.query("update organizations set payouts_enabled = $1 where id = $2", [payoutsEnabled, row.id]);

      return { connected: true, payouts_enabled: payoutsEnabled };
    }
  );

  app.post(
    "/api/org/connect/onboard",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      if (!env.STRIPE_SECRET_KEY) return reply.code(503).send({ error: "Stripe not configured" });

      const user = request.user as { sub: string };
      const userRes = await db.query("select email from users where id = $1", [user.sub]);
      const email = (userRes.rows[0] as Record<string, unknown> | undefined)?.email as string | undefined;
      if (!email) return reply.code(401).send({ error: "User not found" });

      const resolved = await resolveOrgForCharityUser(user.sub, email);
      if (!resolved) return reply.code(404).send({ error: "No organization linked to your account" });

      const orgRes = await db.query(
        "select id, name, stripe_account_id from organizations where id = $1 limit 1",
        [resolved.id]
      );
      const row = orgRes.rows[0] as { id: string; name: string; stripe_account_id?: string | null } | undefined;
      if (!row) return reply.code(404).send({ error: "No organization linked to your account" });

      const stripe = getStripe();
      let accountId: string | null = row.stripe_account_id ?? null;
      if (!accountId) {
        const account = await stripe.accounts.create({
          type: "express",
          business_type: "company",
          metadata: { org_id: row.id, org_name: row.name },
        }, { idempotencyKey: `connect_${row.id}` });
        accountId = account.id;
        await db.query("update organizations set stripe_account_id = $2 where id = $1", [row.id, accountId]);
      }

      const origin = publicWebOrigin();
      const link = await stripe.accountLinks.create({
        account: accountId,
        type: "account_onboarding",
        refresh_url: `${origin}/api/org/connect/stripe-redirect?state=refresh`,
        return_url: `${origin}/api/org/connect/stripe-redirect?state=complete`,
      });

      return { url: link.url, accountId };
    }
  );

  const manualSchema = z.object({
    stripe_account_id: z.string().trim().min(1).max(128),
  });

  /**
   * Manual Connect linking: set a Stripe Connect account id (acct_...) directly.
   * Useful when onboarding is done outside the app.
   */
  app.post(
    "/api/org/connect/manual",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      if (!env.STRIPE_SECRET_KEY) return reply.code(503).send({ error: "Stripe not configured" });
      const body = manualSchema.parse(request.body);
      const acct = body.stripe_account_id;
      if (!acct.startsWith("acct_")) return reply.code(400).send({ error: "Invalid Stripe account id (must start with acct_)" });

      const user = request.user as { sub: string };
      const userRes = await db.query("select email from users where id = $1", [user.sub]);
      const email = (userRes.rows[0] as Record<string, unknown> | undefined)?.email as string | undefined;
      if (!email) return reply.code(401).send({ error: "User not found" });

      const resolved = await resolveOrgForCharityUser(user.sub, email);
      if (!resolved) return reply.code(404).send({ error: "No organization linked to your account" });

      const stripe = getStripe();
      let payoutsEnabled = false;
      try {
        const account = await stripe.accounts.retrieve(acct);
        const owner = String(account.metadata?.org_id || "");
        const taken = await db.query("select 1 from organizations where stripe_account_id = $1 and id <> $2 limit 1", [
          acct,
          resolved.id,
        ]);
        if ((owner && owner !== resolved.id) || taken.rowCount) {
          return reply.code(409).send({ error: "This Stripe account is already linked to another organization." });
        }
        payoutsEnabled = Boolean(account.payouts_enabled);
      } catch {
        return reply.code(400).send({ error: "Could not load Stripe account. Ensure this acct_ belongs to your platform Connect." });
      }

      await db.query(
        "update organizations set stripe_account_id = $1, payouts_enabled = $2 where id = $3",
        [acct, payoutsEnabled, resolved.id]
      );

      return { connected: true, payouts_enabled: payoutsEnabled, accountId: acct };
    }
  );

  app.get(
    "/api/org/payouts/history",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const user = request.user as { sub: string };
      const userRes = await db.query("select email from users where id = $1", [user.sub]);
      const email = (userRes.rows[0] as Record<string, unknown> | undefined)?.email as string | undefined;
      if (!email) return reply.code(401).send({ error: "User not found" });

      const resolved = await resolveOrgForCharityUser(user.sub, email);
      if (!resolved) return reply.code(404).send({ error: "No organization linked to your account" });

      const [batches, legacy, balance] = await Promise.all([
        db.query(
          `select b.stripe_transfer_id as transfer_id, b.donation_count, b.amount_cents, b.status,
                  coalesce(b.paid_at, b.created_at) as paid_at
           from payout_batches b
           where b.org_id = $1 and b.status in ('paid', 'pending')
           order by b.created_at desc limit 50`,
          [resolved.id]
        ),
        // Payouts made before payout batches were recorded.
        db.query(
          `select d.stripe_transfer_id as transfer_id, count(*)::int as donation_count,
                  coalesce(sum(d.net_amount_cents), 0)::bigint as amount_cents, 'paid' as status, max(d.paid_at) as paid_at
           from donations d left join campaigns c on c.id = d.campaign_id
           where d.payout_transfer_status = 'released' and d.stripe_transfer_id is not null
             and d.payout_batch_id is null and coalesce(d.org_id, c.organization_id) = $1
           group by d.stripe_transfer_id order by max(d.paid_at) desc nulls last limit 50`,
          [resolved.id]
        ),
        db.query(
          `with held as (
             select d.net_amount_cents as cents, d.payout_release_at as at
             from donations d left join campaigns c on c.id = d.campaign_id
             where d.status = 'succeeded' and d.payout_transfer_status = 'in_hold'
               and coalesce(d.org_id, c.organization_id) = $1
             union all
             select d.fund_slice_net_cents, d.payout_release_at from donations d
             where d.status = 'succeeded' and d.fund_slice_transfer_status = 'in_hold' and d.fund_code_org_id = $1
           )
           select coalesce(sum(cents) filter (where at is null or at > now()), 0)::bigint as on_hold_cents,
                  coalesce(sum(cents) filter (where at <= now()), 0)::bigint as ready_cents,
                  min(at) filter (where at > now()) as next_release_at,
                  (select coalesce(sum(cents), 0)::bigint from held h2
                    where h2.at::date = (select min(at)::date from held where at > now())) as next_release_cents
           from held`,
          [resolved.id]
        ),
      ]);
      const payouts = [...batches.rows, ...legacy.rows].map((r) => ({
        transfer_id: r.transfer_id as string | null,
        donation_count: Number(r.donation_count),
        amount_cents: Number(r.amount_cents),
        status: String(r.status),
        paid_at: r.paid_at as string | null,
        // Older app versions read these names.
        first_paid_at: r.paid_at as string | null,
        last_paid_at: r.paid_at as string | null,
      }));
      const b = balance.rows[0] as Record<string, unknown>;
      return {
        org_id: resolved.id,
        balance: {
          on_hold_cents: Number(b.on_hold_cents),
          ready_cents: Number(b.ready_cents),
          paid_cents: payouts.filter((p) => p.status === "paid").reduce((sum, p) => sum + p.amount_cents, 0),
          next_release_at: b.next_release_at ?? null,
          next_release_cents: Number(b.next_release_cents),
        },
        payouts,
      };
    }
  );
};
