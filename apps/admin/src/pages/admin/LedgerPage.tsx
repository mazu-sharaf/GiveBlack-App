import { useEffect, useState } from "react";
import { fetchLedger } from "@/lib/api";
import { PageHeader, StatCard, formatUsd } from "@/components/admin-ui";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { format } from "date-fns";

const ACCOUNT: Record<string, string> = { platform: "GiveBlack fee", org: "Organization", ecosystem: "Black education", endowment: "Endowment" };

interface AccountSummary {
  platform: number;
  org: number;
  endowment: number;
  ecosystem: number;
}

export default function LedgerPage() {
  const [entries, setEntries] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [accountType, setAccountType] = useState("all");
  const [summary, setSummary] = useState<AccountSummary>({ platform: 0, org: 0, endowment: 0, ecosystem: 0 });
  const limit = 50;

  const load = async () => {
    setLoading(true);
    try {
      const params: Record<string, unknown> = { page, limit };
      if (accountType !== "all") params.account_type = accountType;
      const res = await fetchLedger(params);
      setEntries(res.entries || []);
      setTotal(res.total || 0);
      if (res.summary) {
        setSummary(res.summary as AccountSummary);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to load ledger");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [page, accountType]);

  const totalPages = Math.ceil(total / limit);

  const cards: [string, number][] = [
    ["GiveBlack fees", summary.platform],
    ["Organizations", summary.org],
    ["Black education", summary.ecosystem],
    ["Endowment", summary.endowment],
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <PageHeader title="Ledger" subtitle={`How every donated dollar is divided. ${total.toLocaleString()} entries.`} />
        <Select value={accountType} onValueChange={(v) => { setAccountType(v); setPage(1); }}>
          <SelectTrigger className="w-[160px]"><SelectValue placeholder="Account Type" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Everything</SelectItem>
            <SelectItem value="platform">GiveBlack fees</SelectItem>
            <SelectItem value="org">Organizations</SelectItem>
            <SelectItem value="ecosystem">Black education</SelectItem>
            <SelectItem value="endowment">Endowment</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, value]) => <StatCard key={label} label={label} value={formatUsd(Number(value))} />)}
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-6 space-y-3">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Goes to</TableHead>
                    <TableHead>Organization</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Paid out</TableHead>
                    <TableHead>Donation ID</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((e) => {
                    const amt = Number(e.amount || 0);
                    return (
                      <TableRow key={String(e.id)}>
                        <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                          {e.created_at ? format(new Date(e.created_at as string), "MMM d, yyyy HH:mm") : "-"}
                        </TableCell>
                        <TableCell>
                          {ACCOUNT[String(e.account_type)] || String(e.account_type || "-")}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{String(e.org_name || "-")}</TableCell>
                        <TableCell className={`text-right font-medium ${amt >= 0 ? "text-primary" : "text-red-400"}`}>
                          {formatUsd(amt)}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={e.released ? "bg-primary/20 text-primary border-primary/30" : "bg-amber-500/20 text-amber-400 border-amber-500/30"}>
                            {e.released ? "Yes" : "Not yet"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs font-mono truncate max-w-[120px]">
                          {e.donation_id ? String(e.donation_id).slice(0, 12) + "..." : "-"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {entries.length === 0 && (
                    <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No ledger entries</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-sm text-muted-foreground">Page {page} of {totalPages}</span>
          <Button variant="outline" size="sm" aria-label="Next page" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}
