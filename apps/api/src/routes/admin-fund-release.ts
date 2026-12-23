import type { FastifyPluginAsync } from "fastify";
import { db } from "../lib/db.js";
import { env } from "../config/env.js";
import { getStripe } from "../services/stripe.js";
import { releaseHeldFundsForOrg } from "../lib/org-connect-release.js";
import { entitledTierSql } from "../lib/org-subscription-sync.js";

export const adminFundReleaseRoutes: FastifyPluginAsync = async (app) => {
  const adminOnly = [app.authenticate, app.requireRole("admin", "super_admin")];
  const orgMetricsReaders = [app.authenticate, app.requireRole("admin", "super_admin", "manager", "staff")];

  app.get(
    "/api/admin/organization-fund-metrics",
    { preHandler: orgMetricsReaders },
    async () => {
      const result = await db.query(
        `select o.id as org_id,
           coalesce((
             select sum(d.amount - d.refunded_amount)
             from donations d
             left join campaigns c on c.id = d.campaign_id
             where d.status = 'succeeded'
               and coalesce(d.org_id, c.organization_id) = o.id
           ), 0)::numeric as raised_from_donations,
           coalesce((
             select sum(coalesce(d.net_amount_cents, 0))
             from donations d
             left join campaigns c on c.id = d.campaign_id
             where d.status = 'succeeded'
               and d.payout_transfer_status = 'in_hold'
               and coalesce(d.org_id, c.organization_id) = o.id
           ), 0)::bigint + coalesce((
             select sum(coalesce(d.fund_slice_net_cents, 0)) from donations d
             where d.status = 'succeeded' and d.fund_slice_transfer_status = 'in_hold' and d.fund_code_org_id = o.id
           ), 0)::bigint as on_hold_cents
         from organizations o`
      );
      const rows = result.rows as Array<{
        org_id: string;
        raised_from_donations: string | number;
        on_hold_cents: string | bigint;
      }>;
      return {
        metrics: rows.map((r) => ({
          org_id: r.org_id,
          raised_from_donations: Number(r.raised_from_donations),
          on_hold_cents: Number(r.on_hold_cents),
        })),
      };
    }
  );

  app.get(
    "/api/admin/fund-release/summary",
    { preHandler: adminOnly },
    async (_request, reply) => {
      const result = await db.query(
        `with held as (
           select coalesce(d.org_id, c.organization_id) as org_id, d.net_amount_cents as cents, d.payout_release_at
           from donations d left join campaigns c on c.id = d.campaign_id
           where d.status = 'succeeded' and d.payout_transfer_status = 'in_hold'
           union all
           select d.fund_code_org_id, d.fund_slice_net_cents, d.payout_release_at
           from donations d
           where d.status = 'succeeded' and d.fund_slice_transfer_status = 'in_hold'
         )
         select o.id as org_id, o.name as org_name, o.stripe_account_id, o.payouts_enabled,
                ${entitledTierSql("o.id")} as plan_tier,
                coalesce(sum(h.cents) filter (where h.payout_release_at is null or now() < h.payout_release_at), 0)::bigint as pending_cents,
                coalesce(sum(h.cents) filter (where now() >= h.payout_release_at), 0)::bigint as eligible_cents,
                min(h.payout_release_at) filter (where now() < h.payout_release_at) as next_release_at
         from organizations o left join held h on h.org_id = o.id
         group by o.id, o.name, o.stripe_account_id, o.payouts_enabled
         order by coalesce(sum(h.cents), 0) desc, o.name asc`
      );
      const recent = await db.query(
        `select b.id, b.org_id, o.name as org_name, b.amount_cents, b.donation_count, b.status, b.error,
                b.stripe_transfer_id, b.created_at, b.paid_at
         from payout_batches b left join organizations o on o.id = b.org_id
         order by b.created_at desc limit 50`
      );

      const rows = result.rows as Array<{
        org_id: string;
        org_name: string;
        stripe_account_id: string | null;
        payouts_enabled: boolean;
        plan_tier: string;
        pending_cents: string | bigint;
        eligible_cents: string | bigint;
        next_release_at: string | null;
      }>;

      return {
        payouts: recent.rows.map((b) => ({ ...b, amount_cents: Number(b.amount_cents) })),
        organizations: rows.map((r) => {
          const pending = Number(r.pending_cents);
          const eligible = Number(r.eligible_cents);
          return {
            org_id: r.org_id,
            org_name: r.org_name,
            stripe_account_id: r.stripe_account_id,
            payouts_enabled: r.payouts_enabled,
            plan_tier: r.plan_tier,
            pending_cents: pending,
            eligible_cents: eligible,
            total_hold_cents: pending + eligible,
            next_release_at: r.next_release_at,
          };
        }),
      };
    }
  );

  app.post(
    "/api/admin/fund-release/:orgId",
    { preHandler: adminOnly },
    async (request, reply) => {
      if (!env.STRIPE_SECRET_KEY) {
        return reply.code(503).send({ error: "Stripe not configured" });
      }
      const { orgId } = request.params as { orgId: string };
      const stripe = getStripe();

      try {
        const result = await releaseHeldFundsForOrg(stripe, orgId, "all_in_hold");
        if (!result.ok) return reply.code(result.statusCode).send({ error: result.error });
        return {
          success: true,
          transfer_id: result.transfer_id,
          amount_cents: result.amount_cents,
          donation_count: result.donation_count,
        };
      } catch (e: unknown) {
        request.log.error({ err: e }, "admin fund release");
        return reply.code(500).send({ error: e instanceof Error ? e.message : "Release failed" });
      }
    }
  );
};
