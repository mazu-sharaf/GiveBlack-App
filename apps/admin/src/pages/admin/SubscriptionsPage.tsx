import { useEffect, useState } from "react";
import { adminAddSubscription, adminRemoveSubscription, fetchSubscriptions } from "@/lib/api";
import { ConfirmAction, PageHeader, StatCard, StatusBadge, formatUsd } from "@/components/admin-ui";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { ExternalLink } from "lucide-react";
import { format } from "date-fns";

interface Subscription {
  id: string;
  org_id: string;
  tier: string;
  status: string;
  stripe_subscription_id?: string;
  stripe_customer_id?: string;
  current_period_end?: string;
  cancel_at_period_end?: boolean;
  org_name?: string;
  org_contact_email?: string;
}
type Paid = "growth" | "institutional";
type Pending = { sub: Subscription; tier: Paid | null };

const PRICE: Record<string, number> = { growth: 99, institutional: 249 };
const NAME: Record<string, string> = { free: "Free", growth: "Growth", institutional: "Institutional" };
const isLive = (s: Subscription) => (s.status === "active" || s.status === "trialing") && s.tier !== "free";
const failed = (s: Subscription) => s.status === "past_due" || s.status === "unpaid";

function renewal(s: Subscription) {
  const date = s.current_period_end ? format(new Date(s.current_period_end), "MMM d, yyyy") : null;
  if (failed(s)) return "Waiting for a new card";
  if (!isLive(s)) return "-";
  if (!s.stripe_subscription_id) return "No billing";
  if (!date) return "-";
  if (s.cancel_at_period_end) return `Ends ${date}`;
  return s.status === "trialing" ? `First charge ${date}` : `Renews ${date}`;
}

export default function SubscriptionsPage() {
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await fetchSubscriptions();
      const rank = (s: Subscription) => (failed(s) ? 0 : isLive(s) ? 1 : 2);
      setSubs(((res.subscriptions || []) as unknown as Subscription[]).sort((a, b) => rank(a) - rank(b) || (a.org_name || "").localeCompare(b.org_name || "")));
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not load subscriptions");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const paying = subs.filter((s) => s.status === "active" && isLive(s) && s.stripe_subscription_id);
  const free = subs.filter((s) => isLive(s) && !s.stripe_subscription_id);
  const mrr = paying.reduce((sum, s) => sum + (PRICE[s.tier] || 0), 0);

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      if (pending.tier) await adminAddSubscription(pending.sub.id, pending.tier);
      else await adminRemoveSubscription(pending.sub.id);
      toast.success(pending.tier ? `${NAME[pending.tier]} plan given` : "Plan removed");
      setPending(null);
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "That did not work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const org = pending?.sub.org_name || "this organization";

  return (
    <div className="space-y-5">
      <PageHeader title="Subscriptions" subtitle="Organization plans and what they pay." />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Monthly plan income" value={formatUsd(mrr)} hint="Paying plans only" />
        <StatCard label="Paying" value={paying.length} />
        <StatCard label="On free trial" value={subs.filter((s) => s.status === "trialing" && isLive(s)).length} hint={free.length ? `Plus ${free.length} free of charge` : undefined} />
        <StatCard label="Payment failed" value={subs.filter(failed).length} warn={subs.some(failed)} />
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="space-y-3 p-6">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="min-w-[180px]">Organization</TableHead>
                    <TableHead>Plan</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Monthly</TableHead>
                    <TableHead>Next step</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {subs.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell>
                        <p className="font-medium">{s.org_name || s.org_id}</p>
                        <p className="text-xs text-muted-foreground">{s.org_contact_email}</p>
                      </TableCell>
                      <TableCell>{NAME[s.tier] || s.tier}</TableCell>
                      <TableCell><StatusBadge status={s.status} /></TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">
                        {isLive(s) ? (s.stripe_subscription_id ? formatUsd(PRICE[s.tier] || 0) : "Free of charge") : "-"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{renewal(s)}</TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-2">
                          {(s.stripe_subscription_id || s.stripe_customer_id) && (
                            <Button variant="ghost" size="sm" asChild>
                              <a
                                href={s.stripe_subscription_id ? `https://dashboard.stripe.com/subscriptions/${s.stripe_subscription_id}` : `https://dashboard.stripe.com/customers/${s.stripe_customer_id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Open ${s.org_name || "organization"} in Stripe`}
                              >
                                Stripe <ExternalLink className="ml-1 h-3.5 w-3.5" />
                              </a>
                            </Button>
                          )}
                          {isLive(s) || failed(s) ? (
                            <Button variant="outline" size="sm" onClick={() => setPending({ sub: s, tier: null })}>Remove plan</Button>
                          ) : (
                            (["growth", "institutional"] as Paid[]).map((t) => (
                              <Button key={t} variant="outline" size="sm" onClick={() => setPending({ sub: s, tier: t })}>Give {NAME[t]}</Button>
                            ))
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {subs.length === 0 && (
                    <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No organization has started a plan yet.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmAction
        open={Boolean(pending)}
        title={pending?.tier ? `Give ${org} the ${NAME[pending.tier]} plan?` : `Remove the plan from ${org}?`}
        confirmLabel={pending?.tier ? "Give plan" : "Remove plan"}
        destructive={!pending?.tier}
        busy={busy}
        onConfirm={() => void confirm()}
        onClose={() => setPending(null)}
      >
        {pending?.tier ? (
          <p>They get every {NAME[pending.tier]} feature free of charge. No card is charged, and it stays until you remove it.</p>
        ) : pending?.sub.stripe_subscription_id ? (
          <p>This cancels their Stripe billing now and moves them to Free right away. Past payments are not refunded.</p>
        ) : (
          <p>They move to Free right away. They were not being charged.</p>
        )}
      </ConfirmAction>
    </div>
  );
}
