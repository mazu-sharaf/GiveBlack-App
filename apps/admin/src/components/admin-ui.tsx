import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const formatUsd = (n: number) => usd.format(n);

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-2xl font-bold">{title}</h2>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function StatCard({ label, value, hint, warn }: { label: string; value: ReactNode; hint?: ReactNode; warn?: boolean }) {
  return (
    <Card className="min-w-0 p-4 md:p-5">
      <p className="text-xs text-muted-foreground md:text-sm">{label}</p>
      <p className={cn("mt-1 truncate text-xl font-bold md:text-2xl", warn && "text-amber-400")}>{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

const GOOD = "bg-primary/20 text-primary border-primary/30";
const WAIT = "bg-amber-500/20 text-amber-400 border-amber-500/30";
const BAD = "bg-red-500/20 text-red-400 border-red-500/30";
const INFO = "bg-blue-500/20 text-blue-400 border-blue-500/30";
const STATUS: Record<string, [string, string]> = {
  succeeded: ["Paid", GOOD],
  paid: ["Paid", GOOD],
  active: ["Active", GOOD],
  trialing: ["Free trial", INFO],
  pending: ["Pending", WAIT],
  past_due: ["Payment failed", WAIT],
  unpaid: ["Payment failed", WAIT],
  incomplete: ["Not finished", WAIT],
  disputed: ["Disputed", WAIT],
  refunded: ["Refunded", INFO],
  failed: ["Failed", BAD],
  canceled: ["Canceled", BAD],
  incomplete_expired: ["Expired", BAD],
};

export function StatusBadge({ status }: { status: string }) {
  const [label, style] = STATUS[status] || [status.replace(/_/g, " "), ""];
  return <Badge variant="outline" className={cn("whitespace-nowrap", style)}>{label}</Badge>;
}

export function ConfirmAction({
  open, title, children, confirmLabel, destructive, busy, onConfirm, onClose,
}: {
  open: boolean; title: string; children: ReactNode; confirmLabel: string; destructive?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Go back</AlertDialogCancel>
          <Button variant={destructive ? "destructive" : "default"} disabled={busy} onClick={onConfirm}>
            {busy ? "Please wait..." : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
