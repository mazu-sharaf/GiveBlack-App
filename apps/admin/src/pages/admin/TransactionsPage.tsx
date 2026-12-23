import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { toast } from "sonner";
import { fetchPaymentRecords, type PaymentRecord } from "@/lib/api";
import { PageHeader, StatCard, StatusBadge, formatUsd } from "@/components/admin-ui";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";

const TYPE: Record<PaymentRecord["type"], string> = { donation: "Donation", subscription: "Plan payment", payout: "Payout", topup: "Top-up" };

export default function TransactionsPage() {
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchPaymentRecords>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fetchPaymentRecords({ page, limit: 50, search, type: type === "all" ? "" : type, status: status === "all" ? "" : status }));
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not load payments");
    } finally {
      setLoading(false);
    }
  }, [page, search, type, status]);
  useEffect(() => { void load(); }, [load]);

  const records = data?.records || [];

  return (
    <div className="space-y-5">
      <PageHeader title="Transactions" subtitle="Every donation, plan payment and payout in one list." />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Money in" value={formatUsd(data?.totals.money_in || 0)} hint="After refunds" />
        <StatCard label="Paid to organizations" value={formatUsd(data?.totals.paid_out || 0)} />
        <StatCard label="Refunded" value={formatUsd(data?.totals.refunded || 0)} />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); setPage(1); setSearch(text.trim()); }}>
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search payments" placeholder="Name, organization or Stripe ID" value={text} onChange={(e) => setText(e.target.value)} className="pl-9" />
          </div>
          <Button type="submit" variant="secondary">Search</Button>
        </form>
        <div className="grid grid-cols-2 gap-2">
          <Select value={type} onValueChange={(v) => { setType(v); setPage(1); }}>
            <SelectTrigger className="sm:w-40" aria-label="Type"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {Object.entries(TYPE).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={(v) => { setStatus(v); setPage(1); }}>
            <SelectTrigger className="sm:w-40" aria-label="Status"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="succeeded">Paid</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="refunded">Refunded</SelectItem>
              <SelectItem value="failed">Failed</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading && !data ? (
            <div className="space-y-3 p-6">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="min-w-[220px]">From / to</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Stripe ID</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((r) => (
                    <TableRow key={`${r.type}-${r.id}`}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{format(new Date(r.created_at), "MMM d, yyyy h:mm a")}</TableCell>
                      <TableCell className="whitespace-nowrap">{TYPE[r.type] || r.type}</TableCell>
                      <TableCell>
                        <p className="font-medium">{r.party || r.org_name || "-"}</p>
                        <p className="text-xs text-muted-foreground">{[r.party && r.org_name !== r.party ? r.org_name : null, r.detail].filter(Boolean).join(", ")}</p>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <p className="font-semibold tabular-nums">{formatUsd(r.amount)}</p>
                        {r.refunded > 0 && <p className="text-xs text-muted-foreground">{formatUsd(r.refunded)} refunded</p>}
                      </TableCell>
                      <TableCell><StatusBadge status={r.status} /></TableCell>
                      <TableCell className="max-w-[180px] truncate font-mono text-xs text-muted-foreground" title={r.reference || undefined}>{r.reference || "-"}</TableCell>
                    </TableRow>
                  ))}
                  {records.length === 0 && (
                    <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No payments match.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {data && data.totalPages > 1 && (
        <div className="flex items-center justify-center gap-3">
          <Button variant="outline" size="icon" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft className="h-4 w-4" /></Button>
          <span className="text-sm text-muted-foreground">Page {page} of {data.totalPages}</span>
          <Button variant="outline" size="icon" aria-label="Next page" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}><ChevronRight className="h-4 w-4" /></Button>
        </div>
      )}
    </div>
  );
}
