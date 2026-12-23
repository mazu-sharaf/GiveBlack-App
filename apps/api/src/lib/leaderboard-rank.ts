import { db } from "./db.js";

/**
 * SQL fragment: per-user rank totals. Demo entries are for admin previews only and must never
 * appear to the public as real donations.
 */
export const leaderboardCte = (includeDemo: boolean): string => `
with real_stats as (
  -- Anonymous gifts stay in the donor's private summary but never count under their public name.
  select ds.user_id,
         greatest(0, coalesce(ds.total_amount_cents, 0) - coalesce(a.amount_cents, 0))::bigint as amount_cents,
         greatest(0, coalesce(ds.donation_count, 0) - coalesce(a.donation_count, 0))::int as donation_count,
         ds.last_donation_at
  from donor_stats ds
  left join (
    select user_id,
           sum((amount * 100)::bigint)::bigint as amount_cents,
           count(*)::int as donation_count
    from donations
    where status = 'succeeded' and is_anonymous and user_id is not null
    group by user_id
  ) a on a.user_id = ds.user_id
),
demo_stats as (
  select user_id,
         coalesce(sum(floor(amount * 100)), 0)::bigint as amount_cents,
         coalesce(sum(donation_count), 0)::int as donation_count,
         max(updated_at) as last_donation_at
  from demo_rank_donations
  where ${includeDemo}
  group by user_id
),
all_user_ids as (
  select user_id from real_stats
  union
  select user_id from demo_stats
),
combined as (
  select u.user_id,
         coalesce(r.amount_cents, 0) + coalesce(d.amount_cents, 0) as total_amount_cents,
         coalesce(r.donation_count, 0) + coalesce(d.donation_count, 0) as donation_count,
         greatest(
           coalesce(r.last_donation_at, '1970-01-01'::timestamptz),
           coalesce(d.last_donation_at, '1970-01-01'::timestamptz)
         ) as last_donation_at
  from all_user_ids u
  left join real_stats r on r.user_id = u.user_id
  left join demo_stats d on d.user_id = u.user_id
)`;

export type LeaderboardRow = {
  id: string;
  email?: string | null;
  full_name?: string | null;
  avatar_url?: string | null;
  total_amount_cents: number | string | bigint;
  donation_count: number;
  last_donation_at?: string | null;
  real_amount_cents?: number | string | bigint;
  demo_amount_cents?: number | string | bigint;
};

export async function queryCombinedTopDonorRows(limit: number, includeBreakdown = false): Promise<LeaderboardRow[]> {
  const breakdownCols = includeBreakdown
    ? `, coalesce(r.amount_cents, 0) as real_amount_cents,
         coalesce(d.amount_cents, 0) as demo_amount_cents`
    : "";
  const breakdownJoins = includeBreakdown
    ? `
  left join real_stats r on r.user_id = c.user_id
  left join demo_stats d on d.user_id = c.user_id`
    : "";

  const res = await db.query(
    `${leaderboardCte(includeBreakdown)}
     select u.id,
            u.email,
            u.full_name,
            u.avatar_url,
            c.total_amount_cents,
            c.donation_count,
            nullif(c.last_donation_at, '1970-01-01'::timestamptz) as last_donation_at
            ${breakdownCols}
     from combined c
     join users u on u.id = c.user_id
     ${breakdownJoins}
     where c.total_amount_cents > 0
     order by c.total_amount_cents desc,
              c.donation_count desc,
              c.last_donation_at desc nulls last,
              c.user_id desc
     limit $1`,
    [limit]
  );
  return res.rows as LeaderboardRow[];
}

export async function queryCombinedRank(userId: string): Promise<number | null> {
  const res = await db.query(
    `${leaderboardCte(false)},
     me as (
       select total_amount_cents, donation_count, last_donation_at
       from combined
       where user_id = $1::uuid
     )
     select (1 + count(*)::int) as rank
     from combined c, me
     where
       (c.total_amount_cents > me.total_amount_cents)
       or (
         c.total_amount_cents = me.total_amount_cents
         and c.donation_count > me.donation_count
       )
       or (
         c.total_amount_cents = me.total_amount_cents
         and c.donation_count = me.donation_count
         and coalesce(c.last_donation_at, '1970-01-01'::timestamptz) >
             coalesce(me.last_donation_at, '1970-01-01'::timestamptz)
       )
       or (
         c.total_amount_cents = me.total_amount_cents
         and c.donation_count = me.donation_count
         and coalesce(c.last_donation_at, '1970-01-01'::timestamptz) =
             coalesce(me.last_donation_at, '1970-01-01'::timestamptz)
         and c.user_id::text > $1::text
       )`,
    [userId]
  );
  const row = res.rows[0] as { rank: number } | undefined;
  return row?.rank ?? null;
}
