import React from "react";
import { View, Text, StyleSheet, Pressable, ViewStyle, useWindowDimensions, Platform } from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useTheme, useThemeColors } from "@/context/ThemeContext";

const STACK_ACTIONS_BELOW_WIDTH = 380;
const BRAND_GREEN = "#1cbf72";

interface SummaryCardProps {
  label: string;
  amount: string;
  secondaryLabel?: string;
  secondaryValue?: string;
  onPrimaryAction?: () => void;
  primaryLabel?: string;
  onSecondaryAction?: () => void;
  secondaryActionLabel?: string;
  style?: ViewStyle;
  /** Frosted inner panel for hero / glass layouts */
  glass?: boolean;
}

export default function SummaryCard({
  label,
  amount,
  secondaryLabel,
  secondaryValue,
  onPrimaryAction,
  primaryLabel,
  onSecondaryAction,
  secondaryActionLabel,
  style,
  glass = false,
}: SummaryCardProps) {
  const c = useThemeColors();
  const { isDark } = useTheme();
  const { width: screenWidth } = useWindowDimensions();
  const stackActions = screenWidth < STACK_ACTIONS_BELOW_WIDTH;
  const useBlur = Platform.OS === "ios" || Platform.OS === "android";

  const labelColor = glass ? "rgba(255,255,255,0.72)" : c.textLight;
  const amountColor = glass ? "#FFFFFF" : c.text;
  const rankColor = glass ? "#B8F5D4" : c.green;
  const secondaryTextColor = glass ? "#FFFFFF" : c.text;

  const content = (
    <>
      <View style={styles.headerRow}>
        <View>
          <Text style={[styles.label, { color: labelColor }]}>{label}</Text>
          <Text style={[styles.amount, { color: amountColor }]}>{amount}</Text>
        </View>
        {secondaryLabel && secondaryValue && (
          <View style={styles.secondary}>
            <Text style={[styles.secondaryLabel, { color: labelColor }]}>{secondaryLabel}</Text>
            <Text style={[styles.secondaryValue, { color: rankColor }]}>{secondaryValue}</Text>
          </View>
        )}
      </View>
      {(onPrimaryAction || onSecondaryAction) && (
        <View style={[styles.actionsRow, stackActions && styles.actionsColumn]}>
          {onPrimaryAction && primaryLabel && (
            <Pressable
              style={[
                styles.primaryBtn,
                stackActions && styles.actionBtnStacked,
                glass ? styles.glassPrimaryBtn : { backgroundColor: c.green },
              ]}
              onPress={onPrimaryAction}
            >
              <Text
                style={styles.primaryText}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.82}
              >
                {primaryLabel}
              </Text>
            </Pressable>
          )}
          {onSecondaryAction && secondaryActionLabel && (
            <Pressable
              style={[
                styles.secondaryBtn,
                stackActions && styles.actionBtnStacked,
                glass
                  ? styles.glassSecondaryBtn
                  : { borderColor: c.border },
              ]}
              onPress={onSecondaryAction}
            >
              <Text
                style={[styles.secondaryText, { color: secondaryTextColor }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {secondaryActionLabel}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={secondaryTextColor} />
            </Pressable>
          )}
        </View>
      )}
    </>
  );

  if (!glass) {
    return (
      <View style={[styles.card, { backgroundColor: c.cardBg, shadowColor: c.cardShadow }, style]}>
        {content}
      </View>
    );
  }

  return (
    <View style={[styles.glassCard, style]}>
      {useBlur ? (
        <BlurView
          intensity={Platform.OS === "ios" ? 42 : 28}
          tint={isDark ? "dark" : "dark"}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <LinearGradient
        colors={["rgba(8,18,14,0.52)", "rgba(6,14,10,0.62)", "rgba(4,10,8,0.68)"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        colors={["rgba(255,255,255,0.14)", "rgba(255,255,255,0.03)", "rgba(255,255,255,0)"]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 0.35 }}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <View style={styles.glassInner}>{content}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    padding: 18,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 3,
  },
  glassCard: {
    borderRadius: 22,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.16)",
  },
  glassInner: {
    padding: 16,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  label: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 13,
  },
  amount: {
    fontFamily: "SpaceGrotesk_700Bold",
    fontSize: 26,
    marginTop: 4,
  },
  secondary: {
    alignItems: "flex-end",
  },
  secondaryLabel: {
    fontFamily: "SpaceGrotesk_400Regular",
    fontSize: 11,
  },
  secondaryValue: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 15,
    marginTop: 2,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
    marginTop: 14,
  },
  actionsColumn: {
    flexDirection: "column",
  },
  actionBtnStacked: {
    flex: undefined,
    width: "100%",
  },
  primaryBtn: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    borderRadius: 24,
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  glassPrimaryBtn: {
    backgroundColor: BRAND_GREEN,
    shadowColor: BRAND_GREEN,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 4,
  },
  primaryText: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 14,
    color: "#FFFFFF",
    textAlign: "center",
    width: "100%",
  },
  secondaryBtn: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 22,
    borderWidth: 1,
  },
  glassSecondaryBtn: {
    backgroundColor: "rgba(255,255,255,0.1)",
    borderColor: "rgba(255,255,255,0.22)",
  },
  secondaryText: {
    fontFamily: "SpaceGrotesk_500Medium",
    fontSize: 13,
    flexShrink: 1,
    textAlign: "center",
  },
});
