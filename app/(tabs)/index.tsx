import React, { useCallback } from "react";
import {
  Alert,
  BackHandler,
  View,
  Text,
  StyleSheet,
  Pressable,
  RefreshControl,
  useWindowDimensions,
  ActivityIndicator,
} from "react-native";
import { Image } from "expo-image";
import { router, useNavigation, useFocusEffect } from "expo-router";
import { useTabBarScrollPadding } from "@/lib/tab-bar-inset";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import Colors from "@/constants/colors";
import { useThemeColors } from "@/context/ThemeContext";
import { useApp } from "@/context/AppContext";
import { useAuth } from "@/context/AuthContext";
import { getPreferredDisplayName } from "@/lib/user-display";

import { defaultAvatar } from "@/constants/images";
import HeroSection from "@/components/ui/HeroSection";
import SummaryCard from "@/components/ui/SummaryCard";
import SearchBar from "@/components/ui/SearchBar";
import CampaignCard from "@/components/ui/CampaignCard";
import { AnimatedEntrance } from "@/components/motion/AnimatedEntrance";
import {
  CAMPAIGN_CARD_GAP,
  getCampaignCardHeight,
  getFeaturedCampaignCardWidth,
  getFeaturedSnapInterval,
  getGridCampaignCardWidth,
} from "@/lib/campaign-card-layout";

const PADDING_H = 20;

export default function HomeScreen() {
  const navigation = useNavigation();
  const {
    totalDonated,
    organizations,
    campaigns,
    categories,
    walletBalance,
    isFavorite,
    toggleFavorite,
    isLoadingFeed,
    refresh,
    userProfile,
  } = useApp();
  const { user, logout, guestLogin, avatarUrl, donationSummary, isGuest } = useAuth();
  const tabBarScrollPadding = useTabBarScrollPadding();
  const c = useThemeColors();
  const { width: screenWidth } = useWindowDimensions();
  const CARD_WIDTH = getFeaturedCampaignCardWidth(screenWidth);
  const CARD_HEIGHT = getCampaignCardHeight();
  const LATEST_CARD_WIDTH = getGridCampaignCardWidth(screenWidth);

  const [refreshing, setRefreshing] = React.useState(false);
  const onRefresh = React.useCallback(async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }, [refresh]);

  const exitConfirmShownRef = React.useRef(false);

  const showExitConfirmation = useCallback(() => {
    if (exitConfirmShownRef.current) return;
    exitConfirmShownRef.current = true;

    Alert.alert(
      "Exit GiveBlack?",
      "Do you want to exit the app?",
      [
        {
          text: "No",
          style: "cancel",
          onPress: () => {
            exitConfirmShownRef.current = false;
          },
        },
        {
          text: "Yes",
          style: "destructive",
          onPress: () => {
            exitConfirmShownRef.current = false;
            // On iOS there isn't a true "exit app" pattern, but we try anyway.
            const maybeExit = (BackHandler as any)?.exitApp;
            if (typeof maybeExit === "function") maybeExit();
          },
        },
      ],
      { cancelable: true }
    );
  }, []);

  // UX: When on the Home tab, prevent back navigation to login/welcome.
  // Instead, show an exit confirmation. Works for Android hardware back,
  // and iOS navigation back gestures (via beforeRemove where available).
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        showExitConfirmation();
        return true; // prevent default back behavior
      });

      const unsubscribeBeforeRemove = (() => {
        try {
          return navigation?.addListener?.("beforeRemove", (e: any) => {
            e?.preventDefault?.();
            showExitConfirmation();
          });
        } catch {
          return undefined;
        }
      })();

      return () => {
        sub.remove();
        if (typeof unsubscribeBeforeRemove === "function") unsubscribeBeforeRemove();
      };
    }, [navigation, showExitConfirmation])
  );
  
  const isEmpty = campaigns.length === 0 && categories.length === 0;
  const showFeedLoading = isLoadingFeed && isEmpty;
  const [search, setSearch] = React.useState("");
  const filteredCampaigns = React.useMemo(() => {
    if (!search.trim()) return campaigns;
    return campaigns.filter((c) => (c.title || "").toLowerCase().includes(search.toLowerCase()));
  }, [campaigns, search]);
  const featuredCampaigns = React.useMemo(
    () => filteredCampaigns.filter((c: any) => Boolean(c?.featured)).slice(0, 8),
    [filteredCampaigns]
  );
  const latest = React.useMemo(() => {
    const list = [...filteredCampaigns];
    list.sort((a: any, b: any) => {
      const at = a?.createdAt ? new Date(String(a.createdAt)).getTime() : 0;
      const bt = b?.createdAt ? new Date(String(b.createdAt)).getTime() : 0;
      return bt - at;
    });
    return list.slice(0, 6);
  }, [filteredCampaigns]);

  const rawName = getPreferredDisplayName(userProfile.fullName as string | undefined, user?.email, "").trim();
  const derivedFromName = rawName ? rawName.split(" ")[0] : "";
  const derivedFromEmail = !derivedFromName && user?.email ? user.email.split("@")[0] : "";
  const firstName = derivedFromName || derivedFromEmail || "Friend";
  const avatarInitial = firstName[0]?.toUpperCase() || "F";
  
  // Create category map for lookup
  const categoryMap = React.useMemo(() => {
    const map: Record<string, any> = {};
    categories.forEach(cat => {
      map[cat.id] = cat;
    });
    return map;
  }, [categories]);

  const renderCampaignCard = useCallback((camp: any, i: number) => {
    return (
      <CampaignCard
        key={camp.id}
        id={camp.id}
        title={camp.title}
        orgName={camp.orgName || categories.find((ct) => ct.id === camp.categoryId)?.name || "Charity"}
        mainImageUrl={camp.mainImageUrl}
        raised={camp.raised}
        goal={camp.goal}
        donors={camp.donorCount}
        index={i}
        isFavorite={isFavorite(camp.id)}
        onToggleFavorite={() => toggleFavorite(camp.id)}
        onPress={() =>
          router.push({
            pathname: "/campaign/[id]",
            params: { id: camp.id },
          })
        }
        style={{ width: CARD_WIDTH, height: CARD_HEIGHT }}
      />
    );
  }, [isFavorite, toggleFavorite, categories, router, CARD_WIDTH, CARD_HEIGHT]);

  return (
    <View style={[styles.container, { backgroundColor: c.background }]}>
      <Animated.ScrollView
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: 10, paddingBottom: tabBarScrollPadding },
        ]}
      >
        <AnimatedEntrance index={0} variant="section">
        <HeroSection>
          <View style={styles.heroHeaderRow}>
            <View style={styles.heroHeaderText}>
              <Text style={[styles.heroGreeting, { color: Colors.white }]} numberOfLines={1}>
                {(() => {
                  const h = new Date().getHours();
                  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : h < 21 ? "Good evening" : "Good night";
                })()}
                ,
              </Text>
              <Text
                style={[styles.heroName, { color: Colors.white }]}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {firstName}
              </Text>
              <Text style={[styles.heroSub, { color: c.heroBannerSubtext }]} numberOfLines={2}>
                Thank you for supporting Black philanthropy
              </Text>
            </View>
            <View style={styles.avatar}>
              {isGuest ? (
                <Image source={defaultAvatar} style={styles.avatarImage} contentFit="cover" />
              ) : avatarUrl ? (
                <Image source={{ uri: avatarUrl }} style={styles.avatarImage} cachePolicy="memory-disk" transition={200} />
              ) : (
                <Text style={styles.avatarText}>{avatarInitial}</Text>
              )}
            </View>
          </View>
          <SummaryCard
            glass
            label="Total donated"
            amount={
              donationSummary
                ? `$${(donationSummary.total_amount_cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : `$${totalDonated.toFixed(2)}`
            }
            secondaryLabel={donationSummary?.rank ? "Global rank" : undefined}
            secondaryValue={donationSummary?.rank ? `#${donationSummary.rank}` : undefined}
            primaryLabel="Donate"
            onPrimaryAction={() => router.push("/all-campaigns")}
            secondaryActionLabel="View impact"
            onSecondaryAction={() => router.push("/(account)/impact")}
            style={{ marginTop: 16 }}
          />
        </HeroSection>
        </AnimatedEntrance>

        {showFeedLoading && (
          <View style={[styles.feedLoading, { backgroundColor: c.cardBg }]}>
            <ActivityIndicator size="small" color={c.green} />
            <Text style={[styles.feedLoadingText, { color: c.textMuted }]}>Loading campaigns…</Text>
          </View>
        )}

        {isEmpty && !isLoadingFeed && (
          <View style={[styles.emptyState, { backgroundColor: c.cardBg }]}>
            <Ionicons name="heart-outline" size={40} color={c.textMuted} />
            <Text style={[styles.emptyStateTitle, { color: c.text }]}>No campaigns yet</Text>
            <Text style={[styles.emptyStateDesc, { color: c.textMuted }]}>Pull down to refresh and discover organizations making a difference</Text>
          </View>
        )}
        <AnimatedEntrance index={1} variant="section">
        <View style={{ marginTop: 16, marginBottom: 16 }}>
          <SearchBar
            placeholder="Search campaigns..."
            value={search}
            onChangeText={setSearch}
            onClear={() => setSearch("")}
          />
        </View>
        </AnimatedEntrance>

        <AnimatedEntrance index={2} variant="section">
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Featured campaigns</Text>
          <Pressable onPress={() => router.push("/all-campaigns?featured=1")}>
            <Text style={[styles.seeAll, { color: c.green }]}>See all</Text>
          </Pressable>
        </View>
        {featuredCampaigns.length === 0 ? (
          showFeedLoading ? null : (
          <View style={[styles.emptyState, { backgroundColor: c.cardBg }]}>
            <Ionicons name="star-outline" size={34} color={c.textMuted} />
            <Text style={[styles.emptyStateTitle, { color: c.text }]}>New campaigns are on the way</Text>
            <Text style={[styles.emptyStateDesc, { color: c.textMuted }]}>
              Browse the latest campaigns below.
            </Text>
          </View>
          )
        ) : (
          <Animated.ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.featuredRow}
            decelerationRate="fast"
            snapToAlignment="start"
            disableIntervalMomentum
            snapToInterval={getFeaturedSnapInterval(CARD_WIDTH)}
          >
            {featuredCampaigns.map((camp, i) => {
              return renderCampaignCard(camp, i);
            })}
          </Animated.ScrollView>
        )}
        </AnimatedEntrance>

        <AnimatedEntrance index={3} variant="section">
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Categories</Text>
          <Pressable onPress={() => router.push("/categories")}>
            <Text style={[styles.seeAll, { color: c.green }]}>See all</Text>
          </Pressable>
        </View>
        <Animated.ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillRow}
        >
          {categories.map((cat, catIndex) => (
            <AnimatedEntrance key={cat.id} index={catIndex} variant="carousel">
            <Pressable
              style={[styles.categoryPill, { backgroundColor: c.cardBg, borderColor: c.border }]}
              onPress={() =>
                router.push({
                  pathname: "/category/[id]",
                  params: { id: cat.id },
                })
              }
            >
              <Text style={[styles.categoryPillText, { color: c.text }]}>{cat.name}</Text>
            </Pressable>
            </AnimatedEntrance>
          ))}
        </Animated.ScrollView>
        </AnimatedEntrance>

        <AnimatedEntrance index={4} variant="section">
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Latest campaigns</Text>
          <Pressable onPress={() => router.push("/all-campaigns")}>
            <Text style={[styles.seeAll, { color: c.green }]}>See all</Text>
          </Pressable>
        </View>
        <View style={styles.latestGrid}>
          {latest.map((camp, i) => (
            <CampaignCard
              key={camp.id}
              id={camp.id}
              title={camp.title}
              orgName={camp.orgName || categories.find((ct) => ct.id === camp.categoryId)?.name || "Charity"}
              mainImageUrl={camp.mainImageUrl}
              raised={camp.raised}
              goal={camp.goal}
              index={i}
              layout="grid"
              isFavorite={isFavorite(camp.id)}
              onToggleFavorite={() => toggleFavorite(camp.id)}
              onPress={() =>
                router.push({
                  pathname: "/campaign/[id]",
                  params: { id: camp.id },
                })
              }
              style={{ width: LATEST_CARD_WIDTH }}
            />
          ))}
        </View>
        <Pressable
          style={[styles.showAllCampaignsBtn, { backgroundColor: c.green }]}
          onPress={() => router.push("/community")}
          accessibilityRole="button"
          accessibilityLabel="Show all campaigns"
        >
          <Text style={styles.showAllCampaignsText}>Show all campaigns</Text>
          <Ionicons name="arrow-forward" size={18} color={Colors.white} />
        </Pressable>
        </AnimatedEntrance>
      </Animated.ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.cream,
  },
  scrollContent: {
    paddingHorizontal: 20,
  },
  profileCard: {
    marginHorizontal: 20,
    marginTop: 10,
    marginBottom: 12,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    shadowColor: Colors.cardShadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 2,
  },
  profileLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.18)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.32)",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    overflow: "hidden",
  },
  avatarImage: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  avatarText: {
    fontFamily: "SpaceGrotesk_700Bold",
    fontSize: 18,
    color: Colors.white,
  },
  profileAvatarImage: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  profileName: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 16,
  },
  profileEmail: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    marginTop: 2,
  },
  profileRank: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 12,
    marginTop: 2,
  },
  profileImpactBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginLeft: 12,
  },
  profileImpactText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 13,
  },
  heroHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  heroHeaderText: {
    flex: 1,
    minWidth: 0,
  },
  heroGreeting: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 18,
  },
  heroName: {
    fontFamily: "SpaceGrotesk_700Bold",
    fontSize: 18,
    marginTop: 2,
  },
  heroSub: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    marginTop: 4,
  },
  greeting: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 16,
    color: Colors.primary,
  },
  donatedLabel: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    color: Colors.textMuted,
  },
  donatedAmount: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    color: Colors.green,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: Colors.white,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: Colors.cardShadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 1,
    shadowRadius: 4,
    elevation: 2,
  },
  notifDot: {
    position: "absolute",
    top: 8,
    right: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Colors.danger,
    borderWidth: 1.5,
    borderColor: Colors.white,
  },
  walletCard: {
    backgroundColor: Colors.green,
    borderRadius: 20,
    padding: 20,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 16,
    marginBottom: 24,
  },
  walletLeft: {
    flex: 1,
  },
  walletLabel: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 13,
    color: "rgba(255,255,255,0.8)",
    marginBottom: 4,
  },
  walletBalance: {
    fontFamily: "SpaceGrotesk_700Bold",
    fontSize: 36,
    color: Colors.white,
    lineHeight: 42,
  },
  walletRight: {
    alignItems: "center",
    gap: 10,
  },
  walletIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "rgba(255,255,255,0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  topUpBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: Colors.white,
    borderRadius: 20,
    paddingVertical: 6,
    paddingHorizontal: 14,
    gap: 4,
  },
  topUpText: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 12,
    color: Colors.green,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
    marginTop: 4,
  },
  sectionTitle: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 18,
    color: Colors.primary,
  },
  seeAll: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 13,
    color: Colors.green,
  },
  featuredRow: {
    paddingBottom: 20,
    paddingRight: CAMPAIGN_CARD_GAP,
    gap: CAMPAIGN_CARD_GAP,
  },
  featuredCard: {
    backgroundColor: Colors.white,
    borderRadius: 16,
    overflow: "hidden",
    shadowColor: Colors.cardShadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 8,
    elevation: 3,
  },
  featuredImageWrap: {
    width: "100%",
    height: 160,
    position: "relative",
  },
  featuredImage: {
    width: "100%",
    height: "100%",
  },
  heartBtn: {
    position: "absolute",
    top: 10,
    right: 10,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(0,0,0,0.3)",
    alignItems: "center",
    justifyContent: "center",
  },
  featuredBody: {
    padding: 14,
  },
  featuredName: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 14,
    color: Colors.primary,
    marginBottom: 2,
  },
  featuredOrg: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    color: Colors.textMuted,
    marginBottom: 10,
  },
  progressBar: {
    height: 6,
    borderRadius: 3,
    marginBottom: 8,
    overflow: "hidden",
  },
  progressFill: {
    height: 6,
    backgroundColor: Colors.green,
    borderRadius: 3,
  },
  featuredStats: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  featuredPct: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 12,
    color: Colors.green,
  },
  featuredDonors: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    color: Colors.textMuted,
  },
  pillRow: {
    paddingBottom: 20,
    gap: 8,
  },
  categoryPill: {
    backgroundColor: Colors.white,
    borderRadius: 20,
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  categoryPillText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 13,
    color: Colors.primary,
  },
  latestGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
  },
  showAllCampaignsBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 20,
    marginBottom: 8,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 20,
  },
  showAllCampaignsText: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 15,
    color: Colors.white,
  },
  latestCard: {
    backgroundColor: Colors.white,
    borderRadius: 14,
    overflow: "hidden",
    shadowColor: Colors.cardShadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 6,
    elevation: 2,
  },
  latestImageWrap: {
    width: "100%",
    height: 110,
    position: "relative",
  },
  latestImage: {
    width: "100%",
    height: "100%",
  },
  heartBtnSmall: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "rgba(0,0,0,0.3)",
    alignItems: "center",
    justifyContent: "center",
  },
  latestName: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 12,
    color: Colors.primary,
    paddingHorizontal: 10,
    paddingTop: 8,
    lineHeight: 18,
  },
  progressBarSmall: {
    height: 4,
    borderRadius: 2,
    marginHorizontal: 10,
    marginTop: 8,
    marginBottom: 6,
    overflow: "hidden",
  },
  progressFillSmall: {
    height: 4,
    backgroundColor: Colors.green,
    borderRadius: 2,
  },
  latestPct: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 11,
    color: Colors.green,
    paddingHorizontal: 10,
    paddingBottom: 10,
  },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 8,
  },
  searchInput: {
    flex: 1,
    marginLeft: 8,
    paddingRight: 12,
    fontFamily: "SpaceGrotesk_400Regular",
  },
  feedLoading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    borderRadius: 14,
    paddingVertical: 16,
    marginBottom: 8,
  },
  feedLoadingText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 14,
  },

  emptyState: {
    alignItems: "center",
    margin: 20,
    padding: 32,
    borderRadius: 16,
    gap: 10,
  },
  emptyStateTitle: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 18,
  },
  emptyStateDesc: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
  },
});
