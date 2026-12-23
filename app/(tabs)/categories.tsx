import React, { useState, useMemo, useCallback } from "react";
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  Pressable,
  TextInput,
} from "react-native";
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import { useTabBarScrollPadding } from "@/lib/tab-bar-inset";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  FadeInDown,
  useSharedValue,
  useAnimatedStyle,
  withSpring,
} from "react-native-reanimated";
import Colors from "@/constants/colors";
import { useTheme, useThemeColors } from "@/context/ThemeContext";
import { useApp, type Category, type Organization } from "@/context/AppContext";
import OrgAvatar from "@/components/OrgAvatar";
import { useAuth } from "@/context/AuthContext";
import { resolveAvatarUrl } from "@/lib/avatar-url";

/** When API has no per-category colors, match admin default. */
const DEFAULT_CATEGORY_THEME = Colors.categoryDefaultAccent;

function CategoryRow({ cat, index }: { cat: Category; index: number }) {
  const c = useThemeColors();
  const { isDark } = useTheme();
  const scale = useSharedValue(1);
  const animStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  const iconLetter = (cat.name ? String(cat.name).trim().charAt(0) : "?").toUpperCase();
  const rowBg = c.cardBg;
  const rowBorder = isDark ? "rgba(255,255,255,0.06)" : c.border;
  const count = cat.count ?? 0;
  const iconBg = cat.iconBgColor || DEFAULT_CATEGORY_THEME;
  const iconBorder = cat.iconBorderColor || DEFAULT_CATEGORY_THEME;
  const letterColor = cat.color || DEFAULT_CATEGORY_THEME;

  return (
    <Animated.View entering={FadeInDown.delay(index * 40).duration(400)} style={animStyle}>
      <Pressable
        onPressIn={() => { scale.value = withSpring(0.97); }}
        onPressOut={() => { scale.value = withSpring(1); }}
        onPress={() => router.push({ pathname: "/category/[id]", params: { id: cat.id } })}
        style={[styles.categoryRow, { backgroundColor: rowBg, borderColor: rowBorder }]}
      >
        <View
          style={[
            styles.catIconWrap,
            { backgroundColor: iconBg, borderColor: iconBorder },
          ]}
        >
          {cat.imageUrl ? (
            <Image
              source={{ uri: cat.imageUrl }}
              style={styles.catImage}
              contentFit="cover"
              cachePolicy="memory-disk"
              priority="high"
              transition={0}
            />
          ) : (
            <Text style={[styles.fallbackLetter, { color: letterColor }]}>{iconLetter}</Text>
          )}
        </View>
        <View style={styles.catTextWrap}>
          <Text style={[styles.catName, { color: c.text }]}>{cat.name}</Text>
          <Text style={[styles.catCount, { color: c.textMuted }]}>{count} {count === 1 ? "organization" : "organizations"}</Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={c.textLight} />
      </Pressable>
    </Animated.View>
  );
}

function OrgResultRow({ org, categoryName, index }: { org: Organization; categoryName?: string; index: number }) {
  const c = useThemeColors();
  const { isDark } = useTheme();
  const rowBorder = isDark ? "rgba(255,255,255,0.06)" : c.border;
  const initials =
    org.initials ||
    org.name
      .split(/\s+/)
      .map((w) => w.charAt(0))
      .join("")
      .slice(0, 2)
      .toUpperCase();

  return (
    <Animated.View entering={FadeInDown.delay(index * 30).duration(300)}>
      <Pressable
        onPress={() => router.push({ pathname: "/organization/[id]", params: { id: org.id } })}
        style={[styles.categoryRow, { backgroundColor: c.cardBg, borderColor: rowBorder }]}
      >
        <OrgAvatar
          imageUrl={org.imageUrl || org.image_url}
          thumbnailUrl={org.thumbnailUrl || org.thumbnail_url}
          initials={initials}
          imageColor={org.imageColor || org.image_color || DEFAULT_CATEGORY_THEME}
          size={48}
          fontSize={14}
        />
        <View style={styles.catTextWrap}>
          <Text style={[styles.catName, { color: c.text }]} numberOfLines={2}>{org.name}</Text>
          {categoryName ? (
            <Text style={[styles.catCount, { color: c.textMuted }]} numberOfLines={1}>{categoryName}</Text>
          ) : null}
        </View>
        <Ionicons name="chevron-forward" size={18} color={c.textLight} />
      </Pressable>
    </Animated.View>
  );
}

export default function CategoriesScreen() {
  const { categories, organizations, setLastMeaningfulRoute } = useApp();
  const c = useThemeColors();
  const tabBarScrollPadding = useTabBarScrollPadding();
  const { user, avatarUrl } = useAuth();
  const [search, setSearch] = useState("");

  useFocusEffect(
    useCallback(() => {
      setLastMeaningfulRoute("/categories");
    }, [setLastMeaningfulRoute])
  );

  const query = search.trim().toLowerCase();

  const filtered = useMemo(
    () => (query ? categories.filter((ct) => ct.name.toLowerCase().includes(query)) : categories),
    [query, categories]
  );

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    categories.forEach((ct) => map.set(String(ct.id), ct.name));
    return map;
  }, [categories]);

  // Search every organization, not just those inside one category.
  const matchingOrgs = useMemo(() => {
    if (!query) return [];
    const byName: Organization[] = [];
    const byDescription: Organization[] = [];
    for (const o of organizations) {
      if ((o.name || "").toLowerCase().includes(query)) byName.push(o);
      else if ((o.description || "").toLowerCase().includes(query)) byDescription.push(o);
    }
    const sortByName = (a: Organization, b: Organization) => a.name.localeCompare(b.name);
    return [...byName.sort(sortByName), ...byDescription.sort(sortByName)];
  }, [query, organizations]);

  const rawName = user?.name?.trim();
  const derivedFromName = rawName ? rawName.split(" ")[0] : "";
  const derivedFromEmail = !derivedFromName && user?.email ? user.email.split("@")[0] : "";
  const firstName = derivedFromName || derivedFromEmail || "Friend";
  const avatarInitial = firstName[0]?.toUpperCase() || "F";
  const displayAvatarUrl = resolveAvatarUrl(avatarUrl);

  return (
    <View style={[styles.container, { backgroundColor: c.background }]}>
      <View style={styles.profileRow}>
        <View style={[styles.avatar, { backgroundColor: c.green, overflow: "hidden" }]}>
          {displayAvatarUrl ? (
            <Image
              source={{ uri: displayAvatarUrl }}
              style={styles.avatarImage}
              contentFit="cover"
              cachePolicy="memory-disk"
              transition={200}
            />
          ) : (
            <Text style={styles.avatarText}>{avatarInitial}</Text>
          )}
        </View>
        <View>
          <Text style={[styles.greeting, { color: c.text }]}>Hello, {firstName}</Text>
          <Text style={[styles.subGreeting, { color: c.textMuted }]}>Browse by charity category</Text>
        </View>
      </View>
      <View style={[styles.searchWrap, { backgroundColor: c.inputBg }]}>
        <Ionicons name="search" size={18} color={c.textMuted} style={styles.searchIcon} />
        <TextInput
          style={[styles.searchInput, { color: c.text }]}
          placeholder="Search organizations or categories"
          placeholderTextColor={c.textLight}
          value={search}
          onChangeText={setSearch}
        />
        {search.length > 0 && (
          <Pressable onPress={() => setSearch("")}>
            <Ionicons name="close-circle" size={18} color={c.textLight} />
          </Pressable>
        )}
      </View>

      <View style={styles.titleSection}>
        <Text style={[styles.pageTitle, { color: c.text }]}>Select Charity Category</Text>
        <Text style={[styles.pageSubtitle, { color: c.green }]}>You are donating</Text>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.listContent, { paddingBottom: tabBarScrollPadding }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        {matchingOrgs.length > 0 && (
          <>
            <Text style={[styles.sectionLabel, { color: c.textMuted }]}>Organizations</Text>
            {matchingOrgs.map((org, i) => (
              <OrgResultRow
                key={`org-${org.id}`}
                org={org}
                index={i}
                categoryName={categoryNameById.get(String(org.categoryId ?? org.category_id ?? ""))}
              />
            ))}
            {filtered.length > 0 && (
              <Text style={[styles.sectionLabel, { color: c.textMuted, marginTop: 8 }]}>Categories</Text>
            )}
          </>
        )}
        {filtered.length === 0 && matchingOrgs.length === 0 ? (
          <View style={styles.emptyState}>
            <Ionicons name="search-outline" size={48} color={c.border} />
            <Text style={[styles.emptyText, { color: c.textMuted }]}>No organizations or categories found</Text>
          </View>
        ) : (
          filtered.map((cat, i) => (
            <CategoryRow key={cat.id} cat={cat} index={i} />
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: 8,
  },
  profileRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 8,
    gap: 12,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarImage: {
    width: 40,
    height: 40,
    borderRadius: 20,
  },
  avatarText: {
    fontFamily: "SpaceGrotesk_700Bold",
    fontSize: 18,
    color: Colors.white,
  },
  greeting: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 15,
  },
  subGreeting: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    marginTop: 2,
  },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 20,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 16,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 15,
  },
  titleSection: {
    paddingHorizontal: 20,
    marginBottom: 12,
  },
  pageTitle: {
    fontFamily: "SpaceGrotesk_700Bold",
    fontSize: 20,
  },
  pageSubtitle: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 14,
    marginTop: 2,
  },
  listContent: {
    paddingHorizontal: 20,
    gap: 10,
  },
  categoryRow: {
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 7,
    elevation: 2,
  },
  catIconWrap: {
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden" as const,
  },
  catImage: {
    width: 58,
    height: 58,
    borderRadius: 29,
  },
  fallbackLetter: {
    fontSize: 22,
    fontWeight: "700",
  },
  catTextWrap: {
    flex: 1,
  },
  catName: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 15,
    lineHeight: 23,
  },
  catCount: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    marginTop: 1,
  },
  sectionLabel: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 12,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 60,
    gap: 12,
  },
  emptyText: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 16,
  },
});
