import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/admin-ui";

const GROUPS: Array<{ title: string; note: string; rows: [string, string][] }> = [
  {
    title: "Donation split",
    note: "Taken from each gift. Donors can change or turn off the education and endowment parts.",
    rows: [["Platform fee", "3%"], ["Black education (default)", "5%"], ["Endowment (default)", "1%"]],
  },
  {
    title: "Payouts",
    note: "How long donations are held before they are sent.",
    rows: [["Free plan", "14 days"], ["Growth and Institutional", "7 days"]],
  },
  {
    title: "Organization plans",
    note: "Billed by Stripe each month after a 7-day free trial.",
    rows: [["Free", "$0"], ["Growth", "$99"], ["Institutional", "$249"]],
  },
];

export default function SettingsPage() {
  return (
    <div className="max-w-2xl space-y-5">
      <PageHeader title="Settings" subtitle="The rules the platform runs on today. To protect live payments, these can only be changed by a developer." />
      {GROUPS.map((g) => (
        <Card key={g.title} className="p-4 md:p-5">
          <h3 className="font-semibold">{g.title}</h3>
          <p className="text-sm text-muted-foreground">{g.note}</p>
          <dl className="mt-3 divide-y divide-border/60">
            {g.rows.map(([label, value]) => (
              <div key={label} className="flex justify-between py-2.5 text-sm">
                <dt>{label}</dt>
                <dd className="font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      ))}
    </div>
  );
}
