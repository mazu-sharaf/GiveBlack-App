import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { fetchFundReleaseSummary, releaseOrgFunds, type FundReleaseOrgRow, type PayoutRow } from "@/lib/api";
import { ConfirmAction, PageHeader, StatCard, StatusBadge, formatUsd } from "@/components/admin-ui";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";

const usd = (cents: number) => formatUsd(cents / 100);

function bankStatus(r: FundReleaseOrgRow) {
  if (r.payouts_enabled) return <span className="text-primary">Connected</span>;
  return <span className="text-amber-400">{r.stripe_account_id ? "Setup not finished" : "Not connected"}</span>;
}

export default function FundReleasePage() {
  const [rows, setRows] = useState<FundReleaseOrgRow[]>([]);
  const [payouts, setPayouts] = useState<PayoutRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [target, setTarget] = useState<FundReleaseOrgRow | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (quiet = false) => {
    try {
      const res = await fetchFundReleaseSummary();
      setRows([...(res.organizations || [])].sort((a, b) => b.total_hold_cents - a.total_hold_cents || a.org_name.localeCompare(b.org_name)));
      setPayouts(res.payouts || []);
    } catch (err: unknown) {
      if (!quiet) toast.error(err instanceof Error ? err.message : "Could not load balances");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => document.visibilityState === "visible" && void load(true), 30_000);
    return () => window.clearInterval(id);
  }, [load]);

  const release = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const res = await releaseOrgFunds(target.org_id);
      toast.success(`${usd(res.amount_cents)} sent to ${target.org_name}`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "The payout did not go through");
    } finally {
      setBusy(false);
      setTarget(null);
      void load(true);
    }
  };

  const total = (key: "pending_cents" | "eligible_cents") => rows.reduce((sum, r) => sum + r[key], 0);
  const withMoney = rows.filter((r) => r.total_hold_cents > 0);
  const shown = showAll ? rows : withMoney;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Payouts"
        subtitle="Donations are held for 14 days, or 7 on a paid plan, then sent to connected organizations automatically. You can also pay early."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Still on hold" value={usd(total("pending_cents"))} />
        <StatCard label="Ready to send" value={usd(total("eligible_cents"))} />
        <StatCard label="Organizations owed" value={withMoney.length} />
        <StatCard label="Owed, no bank connected" value={withMoney.filter((r) => !r.payouts_enabled).length} warn={withMoney.some((r) => !r.payouts_enabled)} />
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="flex items-center justify-between gap-3 p-4">
            <h3 className="font-semibold">{showAll ? "All organizations" : "Organizations with money waiting"}</h3>
            <Button variant="ghost" size="sm" onClick={() => setShowAll(!showAll)}>{showAll ? "Only money waiting" : `Show all ${rows.length}`}</Button>
          </div>
          {loading ? (
            <div className="space-y-3 p-6">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="min-w-[180px]">Organization</TableHead>
                    <TableHead>Bank</TableHead>
                    <TableHead className="text-right">On hold</TableHead>
                    <TableHead className="text-right">Ready</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((r) => (
                    <TableRow key={r.org_id}>
                      <TableCell>
                        <p className="font-medium">{r.org_name || "-"}</p>
                        {r.next_release_at && r.pending_cents > 0 && (
                          <p className="text-xs text-muted-foreground">Next release {format(new Date(r.next_release_at), "MMM d")}</p>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{bankStatus(r)}</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(r.pending_cents)}</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(r.eligible_cents)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{usd(r.total_hold_cents)}</TableCell>
                      <TableCell className="text-right">
                        {r.total_hold_cents > 0 && r.payouts_enabled && <Button size="sm" onClick={() => setTarget(r)}>Pay now</Button>}
                      </TableCell>
                    </TableRow>
                  ))}
                  {shown.length === 0 && (
                    <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No money is waiting to be sent.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <h3 className="p-4 font-semibold">Payout history</h3>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="min-w-[180px]">Organization</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Stripe transfer</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payouts.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{format(new Date(p.paid_at || p.created_at), "MMM d, yyyy h:mm a")}</TableCell>
                    <TableCell>
                      <p className="font-medium">{p.org_name || p.org_id}</p>
                      {p.error && <p className="max-w-xs text-xs text-red-400">{p.error}</p>}
                    </TableCell>
                    <TableCell className="text-right">
                      <p className="font-semibold tabular-nums">{usd(p.amount_cents)}</p>
                      <p className="text-xs text-muted-foreground">{p.donation_count} {p.donation_count === 1 ? "gift" : "gifts"}</p>
                    </TableCell>
                    <TableCell><StatusBadge status={p.status} /></TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{p.stripe_transfer_id || "-"}</TableCell>
                  </TableRow>
                ))}
                {payouts.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="py-10 text-center text-muted-foreground">No payouts have been sent yet.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <ConfirmAction
        open={Boolean(target)}
        title={`Send ${target ? usd(target.total_hold_cents) : ""} to ${target?.org_name || ""}?`}
        confirmLabel="Send payout"
        busy={busy}
        onConfirm={() => void release()}
        onClose={() => setTarget(null)}
      >
        <p>This moves real money to their Stripe account now.</p>
        {target && target.pending_cents > 0 && (
          <p className="text-amber-400">{usd(target.pending_cents)} of this is still in the hold period. If a donor asks for a refund later, GiveBlack covers it.</p>
        )}
      </ConfirmAction>
    </div>
  );
}
