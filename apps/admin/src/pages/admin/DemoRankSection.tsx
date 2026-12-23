import { useEffect, useState } from "react";
import {
  createDemoRankDonation,
  deleteDemoRankDonation,
  fetchDemoRankDonations,
  searchDemoRankDonors,
  updateDemoRankDonation,
  type DemoRankEntry,
} from "@/lib/api";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, Search, Trophy } from "lucide-react";
import { format } from "date-fns";

type DonorOption = { id: string; full_name: string | null; email: string };

interface DemoRankSectionProps {
  canEdit: boolean;
}

export default function DemoRankSection({ canEdit }: DemoRankSectionProps) {
  const [entries, setEntries] = useState<DemoRankEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [total, setTotal] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<DemoRankEntry | null>(null);
  const [donorQuery, setDonorQuery] = useState("");
  const [donorOptions, setDonorOptions] = useState<DonorOption[]>([]);
  const [selectedDonor, setSelectedDonor] = useState<DonorOption | null>(null);
  const [amount, setAmount] = useState("");
  const [donationCount, setDonationCount] = useState("1");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetchDemoRankDonations({ search: search || undefined, limit: 200 });
      setEntries(res.entries || []);
      setTotal(res.total || 0);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to load demo rank entries");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const q = donorQuery.trim();
    if (q.length < 2) {
      setDonorOptions([]);
      return;
    }
    const t = setTimeout(() => {
      searchDemoRankDonors(q)
        .then((res) => setDonorOptions(res.users || []))
        .catch(() => setDonorOptions([]));
    }, 250);
    return () => clearTimeout(t);
  }, [donorQuery]);

  const resetForm = () => {
    setEditing(null);
    setSelectedDonor(null);
    setDonorQuery("");
    setAmount("");
    setDonationCount("1");
    setNote("");
  };

  const openCreate = () => {
    resetForm();
    setDialogOpen(true);
  };

  const openEdit = (entry: DemoRankEntry) => {
    setEditing(entry);
    setSelectedDonor({
      id: entry.user_id,
      full_name: entry.donor_name,
      email: entry.donor_email || "",
    });
    setDonorQuery(entry.donor_email || entry.donor_name || "");
    setAmount(String(entry.amount));
    setDonationCount(String(entry.donation_count));
    setNote(entry.note || "");
    setDialogOpen(true);
  };

  const handleSave = async () => {
    const parsedAmount = Number(amount);
    const parsedCount = Number(donationCount);
    if (!editing && !selectedDonor) {
      toast.error("Select a donor account");
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      toast.error("Enter a valid amount");
      return;
    }
    if (!Number.isInteger(parsedCount) || parsedCount < 0) {
      toast.error("Enter a valid donation count");
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await updateDemoRankDonation(editing.id, {
          amount: parsedAmount,
          donation_count: parsedCount,
          note: note.trim() || null,
        });
        toast.success("Demo rank entry updated");
      } else {
        await createDemoRankDonation({
          user_id: selectedDonor!.id,
          amount: parsedAmount,
          donation_count: parsedCount,
          note: note.trim() || null,
        });
        toast.success("Demo rank entry added");
      }
      setDialogOpen(false);
      resetForm();
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteDemoRankDonation(id);
      toast.success("Demo rank entry removed");
      setEntries((prev) => prev.filter((e) => e.id !== id));
      setTotal((prev) => Math.max(0, prev - 1));
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            Demo rank gifts appear on the My Impact leaderboard only. They are not tied to any campaign or
            organization, and they do not change raised totals, donation reports, or Stripe records.
          </p>
          <p className="text-xs text-muted-foreground mt-1">{total} demo rank entr{total === 1 ? "y" : "ies"}</p>
        </div>
        {canEdit && (
          <Button size="sm" onClick={openCreate}>
            <Plus className="h-4 w-4 mr-1" /> Add demo rank entry
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="pt-6 space-y-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void load();
            }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search donor name, email, or note..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Button type="submit" variant="secondary">
              Search
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-6 space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Donor</TableHead>
                  <TableHead>Demo amount</TableHead>
                  <TableHead>Demo count</TableHead>
                  <TableHead>Note</TableHead>
                  <TableHead>Updated</TableHead>
                  {canEdit && <TableHead className="w-24" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <div className="font-medium">{e.donor_name || "Unknown"}</div>
                      <div className="text-xs text-muted-foreground">{e.donor_email}</div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="bg-amber-500/10 text-amber-500 border-amber-500/30">
                        ${Number(e.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Badge>
                    </TableCell>
                    <TableCell>{e.donation_count}</TableCell>
                    <TableCell className="max-w-[200px] truncate text-muted-foreground">{e.note || "—"}</TableCell>
                    <TableCell className="text-muted-foreground text-sm">
                      {e.updated_at ? format(new Date(e.updated_at), "MMM d, yyyy") : "—"}
                    </TableCell>
                    {canEdit && (
                      <TableCell>
                        <div className="flex gap-1">
                          <Button variant="ghost" size="icon" aria-label="Edit entry" className="h-8 w-8" onClick={() => openEdit(e)}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button variant="ghost" size="icon" aria-label="Remove entry" className="h-8 w-8 text-destructive">
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Remove demo rank entry?</AlertDialogTitle>
                                <AlertDialogDescription>
                                  This only affects leaderboard display for {e.donor_name || e.donor_email}. Real
                                  donations are unchanged.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction onClick={() => void handleDelete(e.id)}>Remove</AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                {entries.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={canEdit ? 6 : 5} className="text-center py-10 text-muted-foreground">
                      <Trophy className="h-8 w-8 mx-auto mb-2 opacity-40" />
                      No demo rank entries yet. Add entries to shape the Top 20 leaderboard without affecting real
                      totals.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) resetForm(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit demo rank entry" : "Add demo rank entry"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {!editing && (
              <div className="space-y-2">
                <Label>Donor account</Label>
                <Input
                  placeholder="Search by name or email..."
                  value={donorQuery}
                  onChange={(e) => {
                    setDonorQuery(e.target.value);
                    setSelectedDonor(null);
                  }}
                />
                {donorOptions.length > 0 && !selectedDonor && (
                  <div className="border rounded-md max-h-40 overflow-y-auto">
                    {donorOptions.map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        className="w-full text-left px-3 py-2 text-sm hover:bg-muted"
                        onClick={() => {
                          setSelectedDonor(u);
                          setDonorQuery(u.email);
                          setDonorOptions([]);
                        }}
                      >
                        <div className="font-medium">{u.full_name || u.email}</div>
                        <div className="text-xs text-muted-foreground">{u.email}</div>
                      </button>
                    ))}
                  </div>
                )}
                {selectedDonor && (
                  <p className="text-sm text-muted-foreground">
                    Selected: <strong>{selectedDonor.full_name || selectedDonor.email}</strong>
                  </p>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Demo amount (USD)</Label>
                <Input type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Demo donation count</Label>
                <Input
                  type="number"
                  min={0}
                  step="1"
                  value={donationCount}
                  onChange={(e) => setDonationCount(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Note (optional)</Label>
              <Input placeholder="e.g. Launch demo rank" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button disabled={saving} onClick={() => void handleSave()}>
                {saving ? "Saving…" : editing ? "Save changes" : "Add entry"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
