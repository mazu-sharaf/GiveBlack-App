import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { fetchDonations, reconcilePendingDonationsWithStripe, bulkDeleteDonations } from "@/lib/api";
import { getCurrentRole } from "@/lib/admin-auth";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import { PageHeader, StatusBadge, formatUsd } from "@/components/admin-ui";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Search, Heart, Download, DollarSign, Trash2, Trophy } from "lucide-react";
import { format } from "date-fns";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import DemoRankSection from "./DemoRankSection";

export default function DonationsPage() {
  const navigate = useNavigate();
  const [donations, setDonations] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [params] = useSearchParams();
  const [search, setSearch] = useState(params.get("search") || "");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [status, setStatus] = useState("succeeded");
  const [feeDetail, setFeeDetail] = useState<Record<string, unknown> | null>(null);
  const [total, setTotal] = useState(0);
  const [reconciling, setReconciling] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState("");
  const role = getCurrentRole();
  const canReconcileStripe = ["admin", "super_admin", "manager"].includes(role);
  const canDeleteDonations = role === "admin" || role === "super_admin";

  const load = async () => {
    setLoading(true);
    try {
      const query: Record<string, string> = status === "all" ? {} : { status };
      if (search) query.search = search;
      if (dateFrom) query.date_from = dateFrom;
      if (dateTo) query.date_to = dateTo;
      const res = await fetchDonations(query);
      setDonations(res.donations || []);
      setTotal(res.total || 0);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to load donations");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [status]);

  const handleSearch = (e: React.FormEvent) => { e.preventDefault(); load(); };

  const handleReconcileStripe = async () => {
    setReconciling(true);
    try {
      const res = await reconcilePendingDonationsWithStripe();
      const repaired = res.repaired_hold ?? 0;
      const repairMsg = repaired > 0 ? ` Repaired ${repaired} payout-hold row(s) and resynced org totals.` : "";
      if (res.errors?.length) {
        toast.warning(
          `Updated ${res.fixed} donation(s).${repairMsg} ${res.errors.length} row(s) had errors; see console.`,
        );
        console.warn("[reconcile]", res.errors);
      } else {
        toast.success(
          res.fixed > 0
            ? `Synced with Stripe: ${res.fixed} donation(s) marked succeeded.${repairMsg}`
            : repaired > 0
              ? `No pending updates.${repairMsg}`.trim()
              : "No pending donations needed updating (or none matched Stripe as paid).",
        );
      }
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setReconciling(false);
    }
  };

  const pageIds = donations.map((d) => String(d.id));
  const selectedCount = selected.size;
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const somePageSelected = pageIds.some((id) => selected.has(id));
  const toggleRowSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const togglePageSelect = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allPageSelected) pageIds.forEach((id) => next.delete(id));
      else pageIds.forEach((id) => next.add(id));
      return next;
    });

  const bulkDeleteSelected = async () => {
    if (!canDeleteDonations || selected.size === 0) return;
    setBulkDeleting(true);
    const ids = Array.from(selected);
    try {
      const res = await bulkDeleteDonations(ids);
      const deletedSet = new Set(res.deletedIds || []);
      if (deletedSet.size) {
        setDonations((prev) => prev.filter((d) => !deletedSet.has(String(d.id))));
        setTotal((prev) => Math.max(0, prev - deletedSet.size));
      }
      const failedIds = new Set([
        ...(res.skipped || []).map((s) => s.id),
        ...(res.notFound || []),
      ]);
      setSelected(failedIds);

      if (res.deleted > 0 && (res.skipped?.length || 0) === 0 && (res.notFound?.length || 0) === 0) {
        toast.success(`Deleted ${res.deleted} donation${res.deleted === 1 ? "" : "s"}`);
      } else if (res.deleted > 0) {
        const firstSkip = res.skipped?.[0]?.reason;
        toast.warning(
          `Deleted ${res.deleted}. Skipped ${res.skipped?.length || 0}. Not found ${res.notFound?.length || 0}.${firstSkip ? ` ${firstSkip}` : ""}`,
        );
      } else {
        toast.error(res.skipped?.[0]?.reason || "No donations were deleted");
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBulkDeleting(false);
    }
  };

  const totalAmount = donations.reduce((s, d) => s + Number(d.amount || 0) - Number(d.refunded_amount || 0), 0);
  const totalFees = donations.reduce((s, d) => s + Number(d.platform_fee || 0) * (1 - Number(d.refunded_amount || 0) / Math.max(0.01, Number(d.amount || 0))), 0);

  const exportCSV = () => {
    const header = "Date,Donor,Email,Organization,Amount,Fee,Net,Status,EducationPartner,PartnerReinvest,GeneralReinvest\n";
    const rows = donations.map((d) =>
      `${d.created_at ? format(new Date(d.created_at as string), "yyyy-MM-dd") : ""},${String(d.donor_name || "").replace(/,/g, "")},${d.user_email || ""},${String(d.org_name || "").replace(/,/g, "")},${d.amount},${d.platform_fee || 0},${d.net_to_org || d.amount},${d.status || "pending"},${String(d.education_partner_name || "").replace(/,/g, "")},${d.partner_reinvest_amount ?? ""},${d.general_reinvest_amount ?? ""}`
    ).join("\n");
    const blob = new Blob([header + rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `donations-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const canEditDemoRank = role === "admin" || role === "super_admin";

  return (
    <div className="space-y-6">
      <PageHeader title="Donations" subtitle="Every gift made through GiveBlack." />

      <Tabs defaultValue="real">
        <TabsList>
          <TabsTrigger value="real">Donations</TabsTrigger>
          <TabsTrigger value="demo-rank" className="gap-1.5">
            <Trophy className="h-4 w-4" /> Demo rank
          </TabsTrigger>
        </TabsList>

        <TabsContent value="real" className="space-y-6 mt-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
{total.toLocaleString()} {total === 1 ? "donation" : "donations"}. {formatUsd(totalAmount)} on this page, {formatUsd(totalFees)} in fees.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canReconcileStripe && (
            <Button variant="secondary" size="sm" disabled={reconciling} onClick={handleReconcileStripe}>
              <DollarSign className="h-4 w-4 mr-1" /> {reconciling ? "Syncing…" : "Sync pending with Stripe"}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={exportCSV}>
            <Download className="h-4 w-4 mr-1" /> Export CSV
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6 space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <form onSubmit={handleSearch} className="flex flex-1 gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input placeholder="Donor, email or organization" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
              </div>
              <Button type="submit" variant="secondary">Search</Button>
            </form>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="sm:ml-auto sm:w-44" aria-label="Status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="succeeded">Paid</SelectItem>
                <SelectItem value="refunded">Refunded</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="all">All</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="flex items-center gap-2 flex-1">
              <span className="text-sm text-muted-foreground whitespace-nowrap">From:</span>
              <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="flex-1" />
            </div>
            <div className="flex items-center gap-2 flex-1">
              <span className="text-sm text-muted-foreground whitespace-nowrap">To:</span>
              <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="flex-1" />
            </div>
            <Button variant="secondary" onClick={load}>Apply Dates</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-6 space-y-3">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    {canDeleteDonations && (
                      <TableHead className="w-10">
                        <Checkbox
                          checked={allPageSelected ? true : somePageSelected && !allPageSelected ? "indeterminate" : false}
                          onCheckedChange={() => togglePageSelect()}
                          aria-label="Select all on this page"
                        />
                      </TableHead>
                    )}
                    <TableHead>Donor</TableHead>
                    <TableHead>Organization</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="text-right">Platform fee</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead className="max-w-[120px]">Education partner</TableHead>
                    <TableHead className="w-16"><span className="sr-only">Breakdown</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {donations.map((d) => (
                    <TableRow key={String(d.id)} className="cursor-pointer hover:bg-muted/50" onClick={() => d.user_email && navigate(`/donors/${encodeURIComponent(String(d.user_email))}`)}>
                      {canDeleteDonations && (
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={selected.has(String(d.id))}
                            onCheckedChange={() => toggleRowSelect(String(d.id))}
                            aria-label={`Select donation ${String(d.id)}`}
                          />
                        </TableCell>
                      )}
                      <TableCell>
                        <div className="min-w-0">
                          <p className="font-medium truncate">
                            {String(d.donor_name || "Unknown")}
                            {d.is_anonymous && <span className="ml-1.5 text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-full font-medium">Anonymous</span>}
                          </p>
                          <p className="text-xs text-muted-foreground truncate">{d.is_anonymous ? "-" : String(d.user_email || "")}</p>
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground truncate max-w-[150px]">{String(d.org_name || "-")}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatUsd(Number(d.amount))}{Number(d.refunded_amount) > 0 && <span className="block text-xs font-normal text-muted-foreground">{formatUsd(Number(d.refunded_amount))} refunded</span>}</TableCell>
                      <TableCell className="text-right text-muted-foreground whitespace-nowrap">${Number(d.platform_fee || 0).toFixed(2)}</TableCell>
                      <TableCell>
                        <StatusBadge status={String(d.status || "pending")} />
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                        {d.created_at ? format(new Date(d.created_at as string), "MMM d, yyyy") : "-"}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-xs truncate max-w-[120px]">
                        {d.education_partner_name ? String(d.education_partner_name) : "-"}
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label="See how this gift was split"
                          onClick={(e) => { e.stopPropagation(); setFeeDetail(d); }}
                        >
                          <DollarSign className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                  {donations.length === 0 && (
                    <TableRow><TableCell colSpan={canDeleteDonations ? 9 : 8} className="text-center py-8 text-muted-foreground">No donations found</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {canDeleteDonations && selectedCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-3 py-2">
          <span className="text-sm text-muted-foreground">
            <strong className="text-foreground">{selectedCount}</strong> selected
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(new Set())} disabled={bulkDeleting}>
              Clear selection
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="destructive" size="sm" disabled={bulkDeleting}>
                  <Trash2 className="h-4 w-4 mr-1" /> Delete selected
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete selected donations?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Pending and failed donations will be removed permanently. Succeeded donations are skipped. Type <strong>DELETE</strong> to confirm.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="pt-2">
                  <Input
                    value={bulkDeleteConfirm}
                    onChange={(e) => setBulkDeleteConfirm(e.target.value)}
                    placeholder='Type "DELETE"'
                    autoComplete="off"
                  />
                </div>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-destructive-foreground"
                    disabled={bulkDeleteConfirm.trim().toUpperCase() !== "DELETE"}
                    onClick={() => {
                      setBulkDeleteConfirm("");
                      void bulkDeleteSelected();
                    }}
                  >
                    Delete
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
      )}

        </TabsContent>

        <TabsContent value="demo-rank" className="mt-4">
          <DemoRankSection canEdit={canEditDemoRank} />
        </TabsContent>
      </Tabs>

      <Dialog open={!!feeDetail} onOpenChange={() => setFeeDetail(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>How this gift was split</DialogTitle>
          </DialogHeader>
          {feeDetail && (() => {
            const amount = Number(feeDetail.amount || 0);
            const platformFee = Number(feeDetail.platform_fee || 0);
            const processingFee = Number(feeDetail.processing_fee || (amount * 0.029 + 0.30));
            const reinvestAmount = Number(feeDetail.reinvest_amount ?? 0);
            const partnerReinvest = Number(feeDetail.partner_reinvest_amount ?? 0);
            const generalReinvest = Number(feeDetail.general_reinvest_amount ?? 0);
            const endowmentAmount = Number(feeDetail.endowment_amount ?? 0);
            const partnerEndowment = Number(feeDetail.partner_endowment_amount ?? 0);
            const fundSliceCents = Number(feeDetail.fund_slice_net_cents ?? 0);
            const netToOrg = Number(feeDetail.net_to_org || (amount - platformFee));
            return (
              <div className="space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Donation Amount</span>
                  <span className="font-semibold">${amount.toLocaleString()}</span>
                </div>
                <div className="border-t border-border pt-2 space-y-2">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">How this gift was split</p>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Platform Fee</span>
                    <span className="text-amber-400">${platformFee.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Stripe fee (estimate, paid by GiveBlack)</span>
                    <span className="text-amber-400">${processingFee.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Black education</span>
                    <span className="text-cyan-400">${reinvestAmount.toFixed(2)}</span>
                  </div>
                  {(partnerReinvest > 0 || generalReinvest > 0) && (
                    <>
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">Attributed partner</span>
                        <span className="text-cyan-300">${partnerReinvest.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">General fund</span>
                        <span className="text-cyan-300">${generalReinvest.toFixed(2)}</span>
                      </div>
                    </>
                  )}
                  {endowmentAmount > 0 && (
                    <>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Endowment (total)</span>
                        <span className="text-purple-400">${endowmentAmount.toFixed(2)}</span>
                      </div>
                      {partnerEndowment > 0 && (
                        <div className="flex justify-between text-xs">
                          <span className="text-muted-foreground">To fund-code org</span>
                          <span className="text-purple-300">${partnerEndowment.toFixed(2)}</span>
                        </div>
                      )}
                    </>
                  )}
                  {fundSliceCents > 0 && (
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">Fund slice transfer</span>
                      <span>${(fundSliceCents / 100).toFixed(2)} ({String(feeDetail.fund_slice_transfer_status || "pending")})</span>
                    </div>
                  )}
                </div>
                <div className="border-t border-border pt-2">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground font-medium">To the organization</span>
                    <span className="text-primary font-semibold">${netToOrg.toFixed(2)}</span>
                  </div>
                </div>
                <div className="border-t border-border pt-2 space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Donor</span>
                    <span>{String(feeDetail.donor_name || "Unknown")}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Organization</span>
                    <span>{String(feeDetail.org_name || "-")}</span>
                  </div>
                  {feeDetail.education_partner_name && (
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">Education partner</span>
                      <span>{String(feeDetail.education_partner_name)}</span>
                    </div>
                  )}
                  {feeDetail.fund_code_org_name && (
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">Fund code org</span>
                      <span>{String(feeDetail.fund_code_org_name)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Status</span>
                    <StatusBadge status={String(feeDetail.status || "pending")} />
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Date</span>
                    <span>{feeDetail.created_at ? format(new Date(feeDetail.created_at as string), "MMM d, yyyy HH:mm") : "-"}</span>
                  </div>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}
