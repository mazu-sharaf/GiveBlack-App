import React, { useState, useEffect, useRef, useCallback } from "react";
import { View, Text, TextInput, StyleSheet, Pressable, ScrollView, ActivityIndicator, KeyboardAvoidingView, Platform, Keyboard } from "react-native";
import { useSafeInsets } from "@/lib/safe-area";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import { useApp } from "@/context/AppContext";
import { useThemeColors } from "@/context/ThemeContext";
import { getCampaignImage } from "@/constants/images";
import { getApiUrl } from "@/lib/query-client";
import OrgAvatar from "@/components/OrgAvatar";
import AppHeader from "@/components/AppHeader";

interface SearchResult {
  id: string;
  title: string;
  orgName?: string;
  raised: number;
  goal: number;
  mainImageUrl?: string;
}

interface OrgResult {
  id: string;
  name: string;
  description?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  initials: string;
  imageColor: string;
}

export default function SearchScreen() {
  const insets = useSafeInsets();
  const c = useThemeColors();
  const { campaigns, organizations, setLastMeaningfulRoute } = useApp();
  const [query, setQuery] = useState("");

  useFocusEffect(
    useCallback(() => {
      setLastMeaningfulRoute("/search");
    }, [setLastMeaningfulRoute])
  );
  const [results, setResults] = useState<SearchResult[]>([]);
  const [orgResults, setOrgResults] = useState<OrgResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (query.trim().length < 2) {
      setResults([]);
      setOrgResults([]);
      setSearched(false);
      return;
    }

    debounceRef.current = setTimeout(() => {
      setLoading(true);
      setSearched(true);
      const q = query.trim().toLowerCase();
      setOrgResults(
        organizations
          .filter(
            (o) =>
              (o.name || "").toLowerCase().includes(q) ||
              (o.description || "").toLowerCase().includes(q)
          )
          .map((o) => ({
            id: o.id,
            name: o.name,
            description: o.description,
            imageUrl: o.imageUrl || o.image_url,
            thumbnailUrl: o.thumbnailUrl || o.thumbnail_url,
            initials: o.initials || "",
            imageColor: o.imageColor || o.image_color || "",
          }))
      );
      const filtered = campaigns.filter(
        (c) =>
          (c.title || "").toLowerCase().includes(q) ||
          (c.orgName || "").toLowerCase().includes(q) ||
          (c.description || "").toLowerCase().includes(q)
      );
      setResults(
        filtered.map((c) => ({
          id: c.id,
          title: c.title,
          orgName: c.orgName,
          raised: c.raised,
          goal: c.goal,
          mainImageUrl: c.mainImageUrl,
        }))
      );
      setLoading(false);
    }, 200);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, campaigns, organizations]);

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
    <View style={[styles.container, { backgroundColor: c.background }]}>
      <AppHeader showBack title="Search" showSearch={false} />
      <View style={styles.header}>
        <View style={[styles.searchBox, { backgroundColor: c.inputBg }]}>
          <Ionicons name="search-outline" size={20} color={c.textMuted} />
          <TextInput
            style={[styles.searchInput, { color: c.text }]}
            placeholder="Search organizations and campaigns..."
            placeholderTextColor={c.textMuted}
            value={query}
            onChangeText={setQuery}
            autoFocus
            returnKeyType="search"
            onSubmitEditing={() => Keyboard.dismiss()}
          />
          {loading && <ActivityIndicator size="small" color={c.textMuted} />}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.results, { flexGrow: 1 }]}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
      >
        {orgResults.length > 0 && (
          <Text style={[styles.sectionTitle, { color: c.textMuted }]}>Organizations</Text>
        )}
        {orgResults.map((org) => (
          <Pressable
            key={`org-${org.id}`}
            style={[styles.resultCard, { backgroundColor: c.cardBg, alignItems: "center" }]}
            onPress={() => router.push({ pathname: "/organization/[id]", params: { id: org.id } })}
          >
            <OrgAvatar
              imageUrl={org.imageUrl}
              thumbnailUrl={org.thumbnailUrl}
              initials={org.initials}
              imageColor={org.imageColor}
              size={56}
              fontSize={16}
            />
            <View style={styles.resultBody}>
              <Text style={[styles.resultName, { color: c.text, marginBottom: 4 }]} numberOfLines={2}>{org.name}</Text>
              {!!org.description && (
                <Text style={[styles.resultMeta, { color: c.textMuted }]} numberOfLines={2}>{org.description}</Text>
              )}
            </View>
          </Pressable>
        ))}
        {results.length > 0 && (
          <Text style={[styles.sectionTitle, { color: c.textMuted }]}>Campaigns</Text>
        )}
        {results.map((item, i) => {
          const pct = item.goal > 0 ? Math.min((item.raised / item.goal) * 100, 100) : 0;
          return (
            <Pressable
              key={item.id}
              style={[styles.resultCard, { backgroundColor: c.cardBg }]}
              onPress={() => router.push({ pathname: "/campaign/[id]", params: { id: item.id } })}
            >
              <Image source={item.mainImageUrl ? { uri: item.mainImageUrl } : getCampaignImage(i)} style={styles.resultImage} contentFit="cover" cachePolicy="memory-disk" recyclingKey={item.id} transition={200} placeholder={{ blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4" }} />
              <View style={styles.resultBody}>
                <Text style={[styles.resultName, { color: c.text }]} numberOfLines={2}>{item.title}</Text>
                {item.orgName && <Text style={[styles.resultMeta, { color: c.textMuted }]} numberOfLines={1}>{item.orgName}</Text>}
                <View style={[styles.progressBar, { backgroundColor: c.border }]}>
                  <View style={[styles.progressFill, { width: `${pct}%`, backgroundColor: c.green }]} />
                </View>
                <Text style={[styles.resultMeta, { color: c.textMuted }]}>
                  ${item.raised.toLocaleString()} raised
                </Text>
              </View>
            </Pressable>
          );
        })}
        {searched && results.length === 0 && orgResults.length === 0 && !loading && (
          <View style={styles.empty}>
            <Ionicons name="search-outline" size={48} color={c.textMuted} />
            <Text style={[styles.emptyText, { color: c.textMuted }]}>No results found</Text>
          </View>
        )}
      </ScrollView>
    </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingBottom: 12, gap: 12 },
  backBtn: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  searchBox: { flex: 1, flexDirection: "row", alignItems: "center", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
  searchInput: { flex: 1, fontFamily: "SpaceGrotesk_400Regular", fontSize: 15 },
  results: { padding: 16, gap: 12 },
  sectionTitle: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 13, textTransform: "uppercase", letterSpacing: 0.5 },
  resultCard: { flexDirection: "row", borderRadius: 12, overflow: "hidden", padding: 12, gap: 12 },
  resultImage: { width: 80, height: 80, borderRadius: 8 },
  resultBody: { flex: 1, justifyContent: "center" },
  resultName: { fontFamily: "SpaceGrotesk_600SemiBold", fontSize: 14, marginBottom: 8 },
  progressBar: { height: 4, borderRadius: 2, overflow: "hidden", marginBottom: 6 },
  progressFill: { height: 4 },
  resultMeta: { fontFamily: "SpaceGrotesk_400Regular", fontSize: 12 },
  empty: { alignItems: "center", justifyContent: "center", paddingVertical: 60, gap: 12 },
  emptyText: { fontFamily: "SpaceGrotesk_500Medium", fontSize: 16 },
});
