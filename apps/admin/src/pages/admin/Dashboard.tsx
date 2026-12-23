import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { format, formatDistanceToNow, parseISO } from "date-fns";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { getCurrentName, getCurrentRole } from "@/lib/admin-auth";
import { canAccessNav } from "@/lib/role-access";
import { fetchAdminOverview, type AdminOverview } from "@/lib/api";
import { PageHeader, StatCard, StatusBadge, formatUsd } from "@/components/admin-ui";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

const BAR_COLOR = "#3fa845";
const PLAN_PRICE: Record<string, number> = { growth: 99, institutional: 249 };

/** Most urgent first. Each row links to the page where it gets handled. */
const ATTENTION: Array<{ key: keyof AdminOverview["attention"]; url: string; one: string; many: string }> = [
  { key: "disputes", url: "/transactions", one: "donation is disputed", many: "donations are disputed" },
  { key: "unconfirmed_payouts", url: "/fund-release", one: "payout was not confirmed by Stripe", many: "payouts were not confirmed by Stripe" },
  { key: "failed_payouts", url: "/fund-release", one: "payout failed", many: "payouts failed" },
  { key: "failed_plan_payments", url: "/subscriptions", one: "plan payment failed", many: "plan payments failed" },
  { key: "charity_requests", url: "/charity-requests", one: "charity request to review", many: "charity requests to review" },
  { key: "orgs_without_bank", url: "/fund-release", one: "organization has money ready but no bank connected", many: "organizations have money ready but no bank connected" },
  { key: "community_campaigns", url: "/community-campaigns", one: "community campaign to verify", many: "community campaigns to verify" },
  { key: "volunteers", url: "/volunteers", one: "volunteer request waiting", many: "volunteer requests waiting" },
];

function RankList({ title, empty, rows }: { title: string; empty: string; rows: { key: string; to: string; name: string; amount: number; count: number }[] }) {
  return (
    <Card className="min-w-0 p-4 md:p-5">
      <h3 className="mb-2 font-semibold">{title}</h3>
      {rows.length === 0 && <p className="py-6 text-sm text-muted-foreground">{empty}</p>}
      <ol className="divide-y divide-border/60">
        {rows.map((r, i) => (
          <li key={r.key}>
            <Link to={r.to} className="flex items-center gap-3 py-2.5 hover:text-primary">
              <span className="w-4 shrink-0 text-sm text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{r.name}</span>
              <span className="hidden text-xs text-muted-foreground sm:inline">{r.count} {r.count === 1 ? "gift" : "gifts"}</span>
              <span className="text-sm font-semibold tabular-nums">{formatUsd(r.amount)}</span>
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  );
}

export default function Dashboard() {
  const role = getCurrentRole();
  const firstName = (getCurrentName() || "").split(" ")[0];
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await fetchAdminOverview());
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the dashboard");
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => document.visibilityState === "visible" && void load(), 60_000);
    return () => window.clearInterval(id);
  }, [load]);

  if (!data) {
    if (error) {
      return (
        <Card className="p-8 text-center">
          <p className="font-semibold">The dashboard did not load</p>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">{error}</p>
          <Button onClick={() => void load()}>Try again</Button>
        </Card>
      );
    }
    return (
      <div className="space-y-4" role="status" aria-label="Loading">
        <Skeleton className="h-9 w-48" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}</div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  const { totals, attention } = data;
  const todo = ATTENTION.filter((a) => attention[a.key] > 0 && canAccessNav(role, a.url));
  const change = totals.prev_30 > 0 ? Math.round(((totals.last_30 - totals.prev_30) / totals.prev_30) * 100) : null;
  const mrr = data.plans.reduce((sum, p) => sum + (PLAN_PRICE[p.tier] || 0) * p.count, 0);
  const paying = data.plans.reduce((sum, p) => sum + p.count, 0);
  const seesPlans = canAccessNav(role, "/subscriptions");

  return (
    <div className="min-w-0 space-y-5">
      <PageHeader title={firstName ? `Welcome back, ${firstName}` : "Dashboard"} subtitle="What needs you today, and how giving is going." />
      {error && <p role="alert" className="text-sm text-amber-400">Could not refresh. Showing the last numbers loaded.</p>}

      <Card className="min-w-0 p-4 md:p-5">
        <h3 className="mb-1 font-semibold">Needs attention</h3>
        {todo.length === 0 ? (
          <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-primary" /> You are all caught up.
          </p>
        ) : (
          <ul className="divide-y divide-border/60">
            {todo.map((a) => (
              <li key={a.key}>
                <Link to={a.url} className="flex items-center gap-3 py-3 text-sm hover:text-primary">
                  <span className="min-w-8 rounded-full bg-amber-500/20 px-2 py-0.5 text-center text-xs font-bold text-amber-400">{attention[a.key]}</span>
                  <span className="flex-1">{attention[a.key] === 1 ? a.one : a.many}</span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Donations, last 30 days"
          value={formatUsd(totals.last_30)}
          hint={change === null ? `${totals.last_30_count} ${totals.last_30_count === 1 ? "gift" : "gifts"}` : `${change >= 0 ? "Up" : "Down"} ${Math.abs(change)}% on the 30 days before`}
        />
        <StatCard label="Donations, all time" value={formatUsd(totals.all_time)} hint={`${totals.all_time_count} gifts after refunds`} />
        <StatCard label="Donors" value={totals.donors.toLocaleString()} hint="People who have given" />
        {seesPlans ? (
          <StatCard label="Monthly plan income" value={formatUsd(mrr)} hint={`${paying} paying ${paying === 1 ? "organization" : "organizations"}`} />
        ) : (
          <StatCard label="Gifts, last 30 days" value={totals.last_30_count.toLocaleString()} />
        )}
      </div>

      <Card className="min-w-0 p-4 md:p-5">
        <h3 className="font-semibold">Donations per day</h3>
        <p className="mb-4 text-xs text-muted-foreground">Last 30 days, after refunds</p>
        {totals.last_30_count === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">No donations in the last 30 days.</p>
        ) : (
          <div className="h-56 md:h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.daily} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barCategoryGap={2}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeOpacity={0.6} />
                <XAxis dataKey="date" tickFormatter={(d) => format(parseISO(d), "MMM d")} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={36} />
                <YAxis width={52} tickFormatter={(v) => `$${Number(v).toLocaleString()}`} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip
                  cursor={{ fill: "hsl(var(--muted))" }}
                  content={({ active, payload }) => {
                    const d = payload?.[0]?.payload as AdminOverview["daily"][number] | undefined;
                    if (!active || !d) return null;
                    return (
                      <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs">
                        <p className="text-muted-foreground">{format(parseISO(d.date), "EEE, MMM d")}</p>
                        <p className="text-sm font-semibold">{formatUsd(d.amount)}</p>
                        <p className="text-muted-foreground">{d.count} {d.count === 1 ? "gift" : "gifts"}</p>
                      </div>
                    );
                  }}
                />
                <Bar dataKey="amount" fill={BAR_COLOR} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card className="min-w-0 p-4 md:p-5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-semibold">Latest donations</h3>
            <Link to="/donations" className="text-sm text-primary hover:underline">See all</Link>
          </div>
          {data.recent.length === 0 && <p className="py-6 text-sm text-muted-foreground">Donations will show here.</p>}
          <ul className="divide-y divide-border/60">
            {data.recent.map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{d.donor_name}</p>
                  <p className="truncate text-xs text-muted-foreground">{d.org_name || "GiveBlack"}, {formatDistanceToNow(parseISO(d.created_at), { addSuffix: true })}</p>
                </div>
                {d.status === "refunded" && <StatusBadge status="refunded" />}
                <span className="text-sm font-semibold tabular-nums">{formatUsd(d.amount)}</span>
              </li>
            ))}
          </ul>
        </Card>
        <RankList title="Top organizations" empty="No donations yet." rows={data.top_orgs.map((o) => ({ ...o, key: o.id, to: `/organizations/${o.id}` }))} />
        <RankList title="Top donors" empty="No donors yet." rows={data.top_donors.map((d) => ({ ...d, key: d.email, to: `/donors/${encodeURIComponent(d.email)}` }))} />
      </div>
    </div>
  );
}
