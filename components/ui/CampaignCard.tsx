import React from "react";
import { View, Text, StyleSheet, Pressable, ViewStyle } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useThemeColors } from "@/context/ThemeContext";
import { getCampaignImage } from "@/constants/images";
import { carouselItemEntering, itemEntering } from "@/lib/motion";
import {
  CAMPAIGN_CARD_BODY_MIN_HEIGHT,
  CAMPAIGN_CARD_IMAGE_HEIGHT,
  GRID_CAMPAIGN_CARD_BODY_MIN_HEIGHT,
  GRID_CAMPAIGN_CARD_IMAGE_HEIGHT,
  getCampaignCardHeight,
  getGridCampaignCardHeight,
} from "@/lib/campaign-card-layout";

interface CampaignCardProps {
  id: string;
  title: string;
  orgName?: string;
  mainImageUrl?: string | null;
  raised: number;
  goal: number;
  donors?: number;
  index?: number;
  compact?: boolean;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPress?: () => void;
  style?: ViewStyle;
  animate?: boolean;
  layout?: "carousel" | "list" | "grid";
}

export default function CampaignCard({
  id,
  title,
  orgName,
  mainImageUrl,
  raised,
  goal,
  donors,
  index = 0,
  compact,
  isFavorite,
  onToggleFavorite,
  onPress,
  style,
  animate = true,
  layout = "carousel",
}: CampaignCardProps) {
  const c = useThemeColors();
  const pct = goal > 0 ? Math.min((raised / goal) * 100, 100) : 0;
  const imageSource = mainImageUrl
    ? { uri: mainImageUrl }
    : getCampaignImage(index);

  const isGrid = layout === "grid";
  const imageHeight = isGrid ? GRID_CAMPAIGN_CARD_IMAGE_HEIGHT : CAMPAIGN_CARD_IMAGE_HEIGHT;
  const bodyMinHeight = isGrid ? GRID_CAMPAIGN_CARD_BODY_MIN_HEIGHT : CAMPAIGN_CARD_BODY_MIN_HEIGHT;
  const cardHeight = isGrid ? getGridCampaignCardHeight() : getCampaignCardHeight();

  const entering =
    layout === "carousel" ? carouselItemEntering(index) : itemEntering(index);

  const card = (
    <Pressable
      onPress={onPress}
      style={[
        styles.card,
        { backgroundColor: c.cardBg, shadowColor: c.cardShadow, height: cardHeight },
        compact && styles.cardCompact,
        !animate && style,
      ]}
    >
      <View style={[styles.imageWrap, { height: imageHeight }, compact && styles.imageWrapCompact]}>
        <Image
          source={imageSource}
          style={styles.image}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={id}
          transition={200}
          placeholder={{ blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4" }}
        />
        {onToggleFavorite && (
          <Pressable
            style={[styles.heartBtn, isGrid && styles.heartBtnGrid]}
            onPress={(e) => {
              e.stopPropagation();
              onToggleFavorite();
            }}
          >
            <Ionicons
              name={isFavorite ? "heart" : "heart-outline"}
              size={isGrid ? 14 : compact ? 16 : 18}
              color={isFavorite ? c.green : "#FFFFFF"}
            />
          </Pressable>
        )}
      </View>
      <View style={[styles.body, { minHeight: bodyMinHeight }]}>
        <Text
          style={[
            styles.title,
            isGrid && styles.titleGrid,
            { color: c.text },
          ]}
          numberOfLines={2}
        >
          {title}
        </Text>
        {!isGrid ? (
          <Text
            style={[styles.orgName, { color: c.textMuted }]}
            numberOfLines={1}
          >
            {orgName || " "}
          </Text>
        ) : null}
        <View
          style={[styles.progressBar, isGrid && styles.progressBarGrid, { backgroundColor: c.border }]}
        >
          <View
            style={[
              styles.progressFill,
              { width: `${pct}%`, backgroundColor: c.green },
            ]}
          />
        </View>
        {isGrid ? (
          <Text style={[styles.gridPct, { color: c.green }]}>{pct.toFixed(0)}% raised</Text>
        ) : (
          <View style={styles.footerRow}>
            <Text style={[styles.raisedText, { color: c.text }]}>
              ${raised.toLocaleString()}{" "}
              <Text style={[styles.goalText, { color: c.textMuted }]}>
                / ${goal.toLocaleString()}
              </Text>
            </Text>
            {typeof donors === "number" && (
              <Text style={[styles.donorsText, { color: c.textMuted }]}>
                {donors} donors
              </Text>
            )}
          </View>
        )}
      </View>
    </Pressable>
  );

  if (!animate) return card;

  return (
    <Animated.View entering={entering} style={[styles.cardShell, { height: cardHeight }, style]}>
      {card}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cardShell: {
    overflow: "hidden",
  },
  card: {
    borderRadius: 18,
    overflow: "hidden",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 2,
    width: "100%",
  },
  cardCompact: {
    flexDirection: "row",
  },
  imageWrap: {
    width: "100%",
    position: "relative",
  },
  imageWrapCompact: {
    width: 110,
    height: 110,
  },
  image: {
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
    backgroundColor: "rgba(0,0,0,0.35)",
    alignItems: "center",
    justifyContent: "center",
  },
  heartBtnGrid: {
    top: 8,
    right: 8,
    width: 26,
    height: 26,
    borderRadius: 13,
  },
  body: {
    padding: 14,
    flexGrow: 1,
    justifyContent: "flex-start",
  },
  title: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 14,
    lineHeight: 20,
    minHeight: 40,
    marginBottom: 4,
  },
  titleGrid: {
    fontSize: 12,
    lineHeight: 18,
    minHeight: 36,
    paddingHorizontal: 0,
  },
  orgName: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 12,
    lineHeight: 16,
    minHeight: 16,
    marginBottom: 8,
  },
  progressBar: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
    marginBottom: 8,
  },
  progressBarGrid: {
    height: 4,
    borderRadius: 2,
    marginBottom: 6,
  },
  progressFill: {
    height: "100%",
    borderRadius: 3,
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  raisedText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 12,
  },
  goalText: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 11,
  },
  donorsText: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 11,
  },
  gridPct: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 11,
  },
});

