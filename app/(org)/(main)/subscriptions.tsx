import React, { useCallback, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  ActivityIndicator,
  RefreshControl,
  Modal,
  Alert,
  Linking,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useSafeInsets } from "@/lib/safe-area";
import { useThemeColors } from "@/context/ThemeContext";
import { useAuth } from "@/context/AuthContext";
import { apiPost } from "@/lib/query-client";
import { isNativeStripeAvailable, presentNativePaymentSheet } from "@/lib/stripe-confirm";

type Tier = "growth" | "institutional";
type SubData = {
  org_id: string | null;
  subscription_trial?: { eligible: boolean; days: number };
  stripe_subscription_id?: string | null;
  subscription: {
    tier: "free" | Tier;
    status: string;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    limits: { max_community_campaigns: number };
  };
  organization_campaign_count: number;
};
type Invoice = { id: string; date: string; description: string; amount_cents: number; status: string; url: string | null; pdf: string | null };
type Billing = { invoices: Invoice[]; card: { brand: string; last4: string } | null };
type Quote = { trialing: boolean; due_today_cents: number; credit_cents: number; proration_date: number };
type NativeIntent = {
  subscriptionId?: string;
  requiresPayment?: boolean;
  clientSecret?: string;
  setupIntentClientSecret?: string;
  customerId?: string;
  ephemeralKey?: string;
};

const PLANS: { id: "free" | Tier; name: string; price: number; features: string[] }[] = [
  { id: "free", name: "Free", price: 0, features: ["1 campaign", "Goals up to $5,000", "Payouts after 14 days", "Standard support"] },
  { id: "growth", name: "Growth", price: 99, features: ["5 campaigns", "Goals up to $50,000", "Payouts after 7 days", "Volunteer signup", "Priority support"] },
  { id: "institutional", name: "Institutional", price: 249, features: ["Unlimited campaigns", "No goal limit", "Payouts after 7 days", "Volunteer signup", "Dedicated support"] },
];
const planOf = (id: string) => PLANS.find((p) => p.id === id) ?? PLANS[0];
const rank = (id: string) => PLANS.findIndex((p) => p.id === id);
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null;
const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");

export default function SubscriptionsTab() {
  const insets = useSafeInsets();
  const c = useThemeColors();
  const { session, fetchWithAuth } = useAuth();
  const token = session?.accessToken ?? "";
  const [data, setData] = useState<SubData | null>(null);
  const [billing, setBilling] = useState<Billing | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<(typeof PLANS)[number] | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    const read = async () => {
      const res = await fetchWithAuth("/api/charity/my-subscription", { method: "GET" });
      if (!res.ok) throw new Error("load failed");
      return (await res.json()) as SubData;
    };
    try {
      let next = await read();
      // A payment may have finished while the app was closed: check with Stripe.
      if (next.org_id && next.subscription.status === "incomplete") {
        await apiPost("/api/subscriptions/sync-native", { org_id: next.org_id }, token)
          .then(async () => { next = await read(); })
          .catch(() => {});
      }
      setData(next);
      setLoadError(false);
      if (next.org_id) {
        const res = await fetchWithAuth(`/api/subscriptions/billing-history?org_id=${encodeURIComponent(next.org_id)}`, { method: "GET" });
        if (res.ok) setBilling((await res.json()) as Billing);
      }
    } catch {
      setLoadError(true);
    } finally {
      setRefreshing(false);
    }
  }, [token, fetchWithAuth]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!data) {
    return (
      <View style={[styles.center, { backgroundColor: c.background }]}>
        {loadError ? (
          <>
            <Text style={[styles.h2, { color: c.text }]}>Your plan did not load</Text>
            <Text style={[styles.body, { color: c.textMuted, marginVertical: 8 }]}>Check your connection and try again.</Text>
            <Pressable style={[styles.button, { backgroundColor: c.green, paddingHorizontal: 28 }]} onPress={() => void load()}>
              <Text style={styles.buttonText}>Try again</Text>
            </Pressable>
          </>
        ) : (
          <ActivityIndicator size="large" color={c.green} />
        )}
      </View>
    );
  }

  const sub = data.subscription;
  const orgId = data.org_id;
  const current = planOf(sub.tier);
  const failed = sub.status === "past_due" || sub.status === "unpaid";
  const trialing = sub.status === "trialing";
  const ending = sub.cancel_at_period_end;
  const until = day(sub.current_period_end);
  const billed = Boolean(data.stripe_subscription_id) && (sub.tier !== "free" || failed);
  const complimentary = sub.tier !== "free" && !data.stripe_subscription_id;
  const trialDays = data.subscription_trial?.eligible ? data.subscription_trial.days : 0;
  const limit = sub.limits.max_community_campaigns;

  const run = async (title: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      Alert.alert(title, messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const openBilling = () =>
    run("Billing did not open", async () => {
      const { url } = await apiPost<{ url?: string }>("/api/subscriptions/create-portal-session", { org_id: orgId }, token);
      if (url) await WebBrowser.openBrowserAsync(url);
      await load();
    });

  const choose = (plan: (typeof PLANS)[number]) =>
    run("Plan not available", async () => {
      if (!orgId) throw new Error("Your organization is not linked yet. Plans open up once it is approved.");
      setQuote(billed ? await apiPost<Quote>("/api/subscriptions/change-plan", { org_id: orgId, tier: plan.id }, token) : null);
      setTarget(plan);
    });

  const closeSummary = () => {
    if (busy) return;
    setTarget(null);
    setQuote(null);
  };

  const confirmPlan = async () => {
    if (!target || busy) return;
    setBusy(true);
    let done = "";
    let problem = "";
    try {
      if (quote) {
        await apiPost("/api/subscriptions/change-plan", { org_id: orgId, tier: target.id, confirm: true, proration_date: quote.proration_date }, token);
        done = `You are now on the ${target.name} plan.`;
      } else if (Platform.OS === "web" || !(await isNativeStripeAvailable())) {
        const { url } = await apiPost<{ url?: string }>(
          "/api/subscriptions/create-checkout",
          {
            org_id: orgId,
            tier: target.id,
            success_url: "https://org.giveblackapp.com/subscriptions?session_id={CHECKOUT_SESSION_ID}",
            cancel_url: "https://org.giveblackapp.com/subscriptions",
          },
          token
        );
        if (!url) throw new Error("Checkout did not open. Please try again.");
        await WebBrowser.openBrowserAsync(url);
      } else {
        const intent = await apiPost<NativeIntent>("/api/subscriptions/create-native-intent", { org_id: orgId, tier: target.id }, token);
        if (intent.requiresPayment) {
          const result = await presentNativePaymentSheet({
            clientSecret: intent.clientSecret,
            setupIntentClientSecret: intent.setupIntentClientSecret,
            customerId: intent.customerId,
            ephemeralKey: intent.ephemeralKey,
            merchantName: "GiveBlack",
            allowsDelayedPaymentMethods: false,
          } as Parameters<typeof presentNativePaymentSheet>[0]);
          // Closing the payment sheet keeps the summary open. Nothing was charged.
          if (result.status === "canceled") return;
          if (result.status !== "success") throw new Error(result.message || "The payment did not go through. You were not charged.");
        }
        await apiPost("/api/subscriptions/sync-native", { org_id: orgId, subscription_id: intent.subscriptionId }, token);
        done = trialDays ? `Your ${trialDays}-day free trial of ${target.name} has started.` : `You are now on the ${target.name} plan.`;
      }
      setTarget(null);
      setQuote(null);
    } catch (e) {
      problem = messageOf(e);
    } finally {
      setBusy(false);
      void load();
    }
    if (done) Alert.alert("All set", done);
    if (problem) Alert.alert("Plan not changed", problem);
  };

  const cancelPlan = () =>
    Alert.alert(
      `Cancel ${current.name}?`,
      trialing
        ? "Your free trial ends now and you will not be charged."
        : `You keep ${current.name} until ${until || "the end of the billing period"}, then move to Free.`,
      [
        { text: "Keep plan", style: "cancel" },
        {
          text: "Cancel plan",
          style: "destructive",
          onPress: () =>
            void run("Plan not canceled", async () => {
              await apiPost("/api/subscriptions/cancel-native", { org_id: orgId }, token);
              await load();
            }),
        },
      ]
    );

  const resumePlan = () =>
    run("Plan not resumed", async () => {
      await apiPost("/api/subscriptions/resume-native", { org_id: orgId }, token);
      await load();
    });

  const statusLabel = failed ? "Payment failed" : ending ? "Ending" : trialing ? "Free trial" : "Active";
  const statusColor = failed || ending ? c.warningAmber : c.green;
  const summary = complimentary
    ? "Provided by GiveBlack at no charge."
    : failed
      ? "Paid features are paused until the payment goes through."
      : sub.tier === "free"
        ? "No monthly charge."
        : ending
          ? `Ends ${until || "soon"}. You will not be charged again.`
          : trialing
            ? `Free until ${until || "the trial ends"}, then $${current.price} a month.`
            : `$${current.price} a month${until ? `. Renews ${until}` : ""}.`;
  const dueToday = quote ? quote.due_today_cents : trialDays ? 0 : (target?.price ?? 0) * 100;

  return (
    <View style={[styles.container, { backgroundColor: c.background }]}>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 90 }}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={c.green} />}
      >
        <Text style={[styles.h1, { color: c.text }]}>Plan & billing</Text>

        {failed && (
          <View style={[styles.card, { backgroundColor: c.warningAmber + "18", borderColor: c.warningAmber + "55" }]}>
            <Text style={[styles.h2, { color: c.text }]}>Your last payment did not go through</Text>
            <Text style={[styles.body, { color: c.textMuted, marginTop: 4 }]}>Update your card to get your plan back.</Text>
            <Pressable style={[styles.button, { backgroundColor: c.green, marginTop: 14 }]} onPress={() => void openBilling()} disabled={busy}>
              <Text style={styles.buttonText}>Update card</Text>
            </Pressable>
          </View>
        )}

        <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.border }]}>
          <View style={styles.between}>
            <Text style={[styles.planName, { color: c.text }]}>{current.name}</Text>
            <View style={[styles.pill, { backgroundColor: statusColor + "20" }]}>
              <Text style={[styles.pillText, { color: statusColor }]}>{statusLabel}</Text>
            </View>
          </View>
          <Text style={[styles.body, { color: c.textMuted, marginTop: 4 }]}>{summary}</Text>
          <View style={[styles.line, { backgroundColor: c.border }]} />
          <View style={styles.between}>
            <Text style={[styles.body, { color: c.textMuted }]}>Campaigns</Text>
            <Text style={[styles.strong, { color: c.text }]}>
              {limit >= 999999 ? `${data.organization_campaign_count} used, no limit` : `${data.organization_campaign_count} of ${limit}`}
            </Text>
          </View>
          {billing?.card ? (
            <View style={[styles.between, { marginTop: 10 }]}>
              <Text style={[styles.body, { color: c.textMuted }]}>Card</Text>
              <Text style={[styles.strong, { color: c.text }]}>{billing.card.brand.charAt(0).toUpperCase() + billing.card.brand.slice(1)} ending {billing.card.last4}</Text>
            </View>
          ) : null}
          {billed && !failed ? (
            <View style={styles.actions}>
              <Pressable style={[styles.outline, { borderColor: c.border }]} onPress={() => void openBilling()} disabled={busy}>
                <Text style={[styles.strong, { color: c.text }]}>Manage billing</Text>
              </Pressable>
              {ending ? (
                <Pressable style={[styles.outline, { borderColor: c.green, backgroundColor: c.green }]} onPress={() => void resumePlan()} disabled={busy}>
                  <Text style={styles.buttonText}>Keep my plan</Text>
                </Pressable>
              ) : (
                <Pressable style={[styles.outline, { borderColor: "transparent" }]} onPress={cancelPlan} disabled={busy}>
                  <Text style={[styles.strong, { color: c.danger }]}>Cancel plan</Text>
                </Pressable>
              )}
            </View>
          ) : null}
        </View>

        <Text style={[styles.section, { color: c.text }]}>Plans</Text>
        {PLANS.map((plan) => {
          const isCurrent = plan.id === sub.tier && !failed;
          const selectable = plan.id !== "free" && !isCurrent && !complimentary && !failed;
          const label = billed
            ? `${rank(plan.id) < rank(sub.tier) ? "Switch" : "Upgrade"} to ${plan.name}`
            : trialDays
              ? `Start ${trialDays}-day free trial`
              : `Choose ${plan.name}`;
          return (
            <View key={plan.id} style={[styles.card, { backgroundColor: c.cardBg, borderColor: isCurrent ? c.green : c.border }]}>
              <View style={styles.between}>
                <Text style={[styles.h2, { color: c.text }]}>{plan.name}</Text>
                {isCurrent ? (
                  <Text style={[styles.pillText, { color: c.green }]}>Current plan</Text>
                ) : plan.id === "growth" && sub.tier === "free" && !failed ? (
                  <Text style={[styles.pillText, { color: c.green }]}>Recommended</Text>
                ) : null}
              </View>
              <Text style={[styles.price, { color: c.text }]}>
                ${plan.price}
                <Text style={[styles.body, { color: c.textMuted }]}> / month</Text>
              </Text>
              {plan.features.map((f) => (
                <View key={f} style={styles.feature}>
                  <Ionicons name="checkmark" size={16} color={c.green} />
                  <Text style={[styles.body, { color: c.text, flex: 1 }]}>{f}</Text>
                </View>
              ))}
              {selectable && (
                <Pressable
                  style={[styles.button, { backgroundColor: c.green, marginTop: 16, opacity: busy || ending ? 0.5 : 1 }]}
                  onPress={() => void choose(plan)}
                  disabled={busy || ending}
                  accessibilityRole="button"
                >
                  <Text style={styles.buttonText}>{label}</Text>
                </Pressable>
              )}
              {selectable && ending ? (
                <Text style={[styles.small, { color: c.textMuted }]}>Keep your plan first to change it.</Text>
              ) : null}
            </View>
          );
        })}

        <Text style={[styles.section, { color: c.text }]}>Invoices</Text>
        <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.border }]}>
          {!billing?.invoices.length ? (
            <Text style={[styles.body, { color: c.textMuted }]}>Your plan receipts will show here.</Text>
          ) : (
            billing.invoices.map((inv, i) => (
              <Pressable
                key={inv.id}
                style={[styles.between, styles.invoice, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border }]}
                disabled={!inv.url && !inv.pdf}
                onPress={() => void Linking.openURL((inv.url || inv.pdf) as string)}
                accessibilityRole="link"
                accessibilityLabel={`Invoice from ${day(inv.date)}, ${usd(inv.amount_cents)}`}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.strong, { color: c.text }]}>{day(inv.date)}</Text>
                  <Text style={[styles.body, { color: inv.status === "paid" ? c.textMuted : c.warningAmber }]}>{inv.status === "paid" ? "Paid" : "Unpaid"}</Text>
                </View>
                <Text style={[styles.strong, { color: c.text }]}>{usd(inv.amount_cents)}</Text>
                <Ionicons name="chevron-forward" size={16} color={c.textMuted} style={{ marginLeft: 8 }} />
              </Pressable>
            ))
          )}
        </View>
      </ScrollView>

      <Modal visible={Boolean(target)} animationType="slide" transparent onRequestClose={closeSummary}>
        <View style={styles.overlay}>
          <View style={[styles.sheet, { backgroundColor: c.background, paddingBottom: insets.bottom + 20 }]}>
            <View style={styles.between}>
              <Text style={[styles.planName, { color: c.text }]}>{target?.name} plan</Text>
              <Pressable onPress={closeSummary} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={c.textMuted} />
              </Pressable>
            </View>
            <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.border, marginTop: 16 }]}>
              <View style={styles.between}>
                <Text style={[styles.h2, { color: c.text }]}>Due today</Text>
                <Text style={[styles.h2, { color: c.text }]}>{usd(dueToday)}</Text>
              </View>
              <View style={[styles.between, { marginTop: 10 }]}>
                <Text style={[styles.body, { color: c.textMuted }]}>
                  {quote ? (quote.trialing ? "After your trial" : "Then each month") : trialDays ? `After ${trialDays} days, each month` : "Each month"}
                </Text>
                <Text style={[styles.strong, { color: c.text }]}>{usd((target?.price ?? 0) * 100)}</Text>
              </View>
            </View>
            <Text style={[styles.body, { color: c.textMuted, marginBottom: 16 }]}>
              {quote
                ? quote.credit_cents > 0
                  ? `${usd(quote.credit_cents)} of unused time is credited to your next invoice.`
                  : quote.due_today_cents > 0
                    ? "This covers the rest of the current month and goes on your saved card."
                    : "Nothing is charged today."
                : trialDays
                  ? "We need a card to start. Cancel before the trial ends and you pay nothing."
                  : "Cancel any time. You keep the plan until the end of the month you paid for."}
            </Text>
            <Pressable style={[styles.button, { backgroundColor: c.green }]} onPress={() => void confirmPlan()} disabled={busy} accessibilityRole="button">
              {busy ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.buttonText}>
                  {quote ? (dueToday > 0 ? `Pay ${usd(dueToday)}` : "Confirm change") : trialDays ? "Add card and start trial" : "Continue to payment"}
                </Text>
              )}
            </Pressable>
            <Text style={[styles.small, { color: c.textMuted }]}>Secure payment by Stripe</Text>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  h1: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 26, marginTop: 8, marginBottom: 16 },
  h2: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 17 },
  section: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 18, marginTop: 12, marginBottom: 12 },
  planName: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 22 },
  price: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 28, marginTop: 6, marginBottom: 12 },
  body: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 14, lineHeight: 20 },
  strong: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 14 },
  small: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 12, textAlign: "center", marginTop: 10 },
  card: { borderRadius: 18, borderWidth: 1, padding: 18, marginBottom: 14 },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  pill: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 },
  pillText: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 12 },
  line: { height: StyleSheet.hairlineWidth, marginVertical: 14 },
  actions: { flexDirection: "row", gap: 10, marginTop: 18 },
  outline: { flex: 1, minHeight: 46, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  button: { minHeight: 50, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  buttonText: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 15, color: "#fff" },
  feature: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 },
  invoice: { minHeight: 56, paddingVertical: 8 },
  overlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.6)" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20 },
});
