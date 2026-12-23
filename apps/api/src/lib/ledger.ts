/**
 * Where every donated dollar went, derived from the donation itself so it can never drift.
 * For each donation: platform + org + ecosystem + endowment = amount - refunds.
 *  - org        net owed or paid to organizations, including fund-code shares
 *  - ecosystem  education money still held by GiveBlack
 *  - endowment  endowment money still held by GiveBlack
 *  - platform   the remainder (GiveBlack fee, before Stripe's own card fee)
 */
export const LEDGER_CTE = `ledger_base as (
  select d.id as donation_id, coalesce(d.org_id, c.organization_id) as org_id,
         coalesce(d.paid_at, d.created_at) as created_at,
         d.amount - d.refunded_amount as kept,
         (coalesce(d.net_amount_cents, 0) + coalesce(d.fund_slice_net_cents, 0)) / 100.0 as org_amt,
         round((d.reinvest_amount - case when d.fund_code_org_id is not null then d.partner_reinvest_amount else 0 end)
           * (d.amount - d.refunded_amount) / nullif(d.amount, 0), 2) as eco_amt,
         round((d.endowment_amount - case when d.fund_code_org_id is not null then d.partner_endowment_amount else 0 end)
           * (d.amount - d.refunded_amount) / nullif(d.amount, 0), 2) as endow_amt,
         d.payout_transfer_status = 'released' as org_released
  from donations d left join campaigns c on c.id = d.campaign_id
  where d.status = 'succeeded'
), ledger as (
  select b.donation_id, b.org_id, b.created_at, x.account_type, round(x.amount::numeric, 2) as amount, x.released
  from ledger_base b cross join lateral (values
    ('org', b.org_amt, b.org_released),
    ('platform', b.kept - b.org_amt - b.eco_amt - b.endow_amt, true),
    ('ecosystem', b.eco_amt, false),
    ('endowment', b.endow_amt, false)
  ) as x(account_type, amount, released)
  where x.amount <> 0
)`;

/** Every movement of money in one list, newest first. Positive is money in, negative is money out. */
export const PAYMENT_RECORDS_CTE = `records as (
  select d.id::text as id, 'donation' as type, d.amount::numeric as amount, d.refunded_amount::numeric as refunded,
         d.status, coalesce(d.paid_at, d.created_at) as created_at, d.stripe_payment_intent_id as reference,
         coalesce(d.org_id, c.organization_id) as org_id, o.name as org_name,
         case when d.is_anonymous then 'Anonymous'
              else coalesce(nullif(trim(d.donor_name), ''), u.full_name, d.donor_email, 'Guest') end as party,
         c.title as detail
  from donations d
  left join campaigns c on c.id = d.campaign_id
  left join organizations o on o.id = coalesce(d.org_id, c.organization_id)
  left join users u on u.id = d.user_id
  union all
  select sp.stripe_invoice_id, 'subscription', sp.amount, 0, 'succeeded', coalesce(sp.paid_at, sp.created_at),
         sp.stripe_invoice_id, sp.org_id, o.name, o.name, 'Plan payment'
  from subscription_payments sp left join organizations o on o.id = sp.org_id
  union all
  select b.id::text, 'payout', -b.amount_cents / 100.0, 0,
         case b.status when 'paid' then 'succeeded' else b.status end, coalesce(b.paid_at, b.created_at),
         b.stripe_transfer_id, b.org_id, o.name, o.name, b.donation_count || case when b.donation_count = 1 then ' donation' else ' donations' end
  from payout_batches b left join organizations o on o.id = b.org_id
  union all
  select t.id::text, 'topup', t.amount, 0, 'succeeded', t.created_at, null, null, null,
         coalesce(u.full_name, u.email), 'Wallet top-up'
  from transactions t left join users u on u.id = t.user_id
  where t.type = 'topup'
)`;
