import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, Alert, ActivityIndicator, RefreshControl } from "react-native";
import { useFocusEffect } from "expo-router";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useSafeInsets } from "@/lib/safe-area";
import { useThemeColors } from "@/context/ThemeContext";
import { useAuth } from "@/context/AuthContext";
import AppHeader from "@/components/AppHeader";

type Payout = { transfer_id: string | null; donation_count: number; amount_cents: number; status: string; paid_at: string | null };
type History = {
  balance: { on_hold_cents: number; ready_cents: number; paid_cents: number; next_release_at: string | null; next_release_cents: number };
  payouts: Payout[];
};
type Bank = { connected: boolean; payouts_enabled: boolean };

const usd = (cents: number) =>
  `$${(Number(cents || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";

export default function PayoutsPage() {
  const insets = useSafeInsets();
  const c = useThemeColors();
  const { session, fetchWithAuth } = useAuth();
  const [history, setHistory] = useState<History | null>(null);
  const [bank, setBank] = useState<Bank | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const [historyRes, bankRes] = await Promise.all([
        fetchWithAuth("/api/org/payouts/history", { method: "GET" }),
        fetchWithAuth("/api/org/connect/status", { method: "GET" }),
      ]);
      if (!historyRes.ok || !bankRes.ok) throw new Error("load failed");
      setHistory((await historyRes.json()) as History);
      setBank((await bankRes.json()) as Bank);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setRefreshing(false);
    }
  }, [session, fetchWithAuth]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const connect = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetchWithAuth("/api/org/connect/onboard", { method: "POST" });
      const json = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !json.url) throw new Error(json.error || "Stripe did not open. Please try again.");
      await WebBrowser.openAuthSessionAsync(json.url, Linking.createURL("org-stripe"));
      await fetchWithAuth("/api/org/connect/sync", { method: "POST" }).catch(() => null);
      await load();
    } catch (e) {
      Alert.alert("Bank setup did not open", e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const balance = history?.balance;
  const waiting = (balance?.on_hold_cents ?? 0) + (balance?.ready_cents ?? 0);

  return (
    <View style={[styles.container, { backgroundColor: c.background }]}>
      <AppHeader variant="org" title="Payouts" showBack showSearch={false} showNotifications={false} />
      {!history || !bank ? (
        <View style={styles.center}>
          {failed ? (
            <>
              <Text style={[styles.h2, { color: c.text }]}>Payouts did not load</Text>
              <Pressable style={[styles.button, { backgroundColor: c.green, marginTop: 16, paddingHorizontal: 28 }]} onPress={() => void load()}>
                <Text style={styles.buttonText}>Try again</Text>
              </Pressable>
            </>
          ) : (
            <ActivityIndicator size="large" color={c.green} />
          )}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: insets.bottom + 24 }}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={c.green} />}
        >
          {!bank.payouts_enabled && (
            <View style={[styles.card, { backgroundColor: c.green + "18", borderColor: c.green + "55" }]}>
              <Text style={[styles.h2, { color: c.text }]}>{bank.connected ? "Finish your bank setup" : "Connect your bank"}</Text>
              <Text style={[styles.body, { color: c.textMuted, marginTop: 4 }]}>
                {waiting > 0 ? `${usd(waiting)} is waiting for you. ` : ""}Stripe handles this securely. It takes about 5 minutes.
              </Text>
              <Pressable style={[styles.button, { backgroundColor: c.green, marginTop: 14 }]} onPress={() => void connect()} disabled={busy} accessibilityRole="button">
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{bank.connected ? "Continue setup" : "Connect bank"}</Text>}
              </Pressable>
            </View>
          )}

          <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.border }]}>
            <Text style={[styles.body, { color: c.textMuted }]}>Waiting to be paid out</Text>
            <Text style={[styles.big, { color: c.text }]}>{usd(waiting)}</Text>
            {balance?.next_release_at ? (
              <Text style={[styles.body, { color: c.textMuted }]}>{usd(balance.next_release_cents)} is released {day(balance.next_release_at)}</Text>
            ) : null}
            <View style={[styles.line, { backgroundColor: c.border }]} />
            {([
              ["In the hold period", balance?.on_hold_cents ?? 0],
              ["Ready to send", balance?.ready_cents ?? 0],
              ["Paid out, all time", balance?.paid_cents ?? 0],
            ] as [string, number][]).map(([label, cents]) => (
              <View key={label} style={styles.row}>
                <Text style={[styles.body, { color: c.textMuted }]}>{label}</Text>
                <Text style={[styles.strong, { color: c.text }]}>{usd(cents)}</Text>
              </View>
            ))}
          </View>
          <Text style={[styles.body, { color: c.textMuted, marginBottom: 20 }]}>
            Donations are held for 14 days, or 7 on a paid plan, then sent automatically. Banks usually take 2 more business days.
          </Text>

          <Text style={[styles.section, { color: c.text }]}>Payout history</Text>
          <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.border }]}>
            {history.payouts.length === 0 ? (
              <Text style={[styles.body, { color: c.textMuted }]}>Your first payout will show here.</Text>
            ) : (
              history.payouts.map((p, i) => (
                <View key={p.transfer_id || i} style={[styles.row, styles.payout, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border }]}>
                  <View>
                    <Text style={[styles.strong, { color: c.text }]}>{day(p.paid_at)}</Text>
                    <Text style={[styles.body, { color: c.textMuted }]}>{p.donation_count} {p.donation_count === 1 ? "donation" : "donations"}</Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={[styles.strong, { color: c.text }]}>{usd(p.amount_cents)}</Text>
                    <Text style={[styles.body, { color: p.status === "paid" ? c.green : c.warningAmber }]}>{p.status === "paid" ? "Sent" : "On its way"}</Text>
                  </View>
                </View>
              ))
            )}
          </View>

          {bank.payouts_enabled && (
            <Pressable style={styles.link} onPress={() => void connect()} disabled={busy} accessibilityRole="button">
              <Text style={[styles.strong, { color: c.green }]}>{busy ? "Opening Stripe..." : "Update bank details in Stripe"}</Text>
            </Pressable>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  h2: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 17 },
  section: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 18, marginBottom: 12 },
  big: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 32, marginTop: 4 },
  body: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 14, lineHeight: 20 },
  strong: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 14 },
  card: { borderRadius: 18, borderWidth: 1, padding: 18, marginBottom: 14 },
  line: { height: StyleSheet.hairlineWidth, marginVertical: 14 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 8 },
  payout: { paddingVertical: 10, marginBottom: 0 },
  button: { minHeight: 50, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  buttonText: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 15, color: "#fff" },
  link: { minHeight: 48, alignItems: "center", justifyContent: "center" },
});
