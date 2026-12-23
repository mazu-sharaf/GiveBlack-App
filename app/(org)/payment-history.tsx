import { Redirect } from "expo-router";

/** Payout history now lives on the Payouts screen. Kept so old links still work. */
export default function PaymentHistoryPage() {
  return <Redirect href="/(org)/payouts" />;
}
