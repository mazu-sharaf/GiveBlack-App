import React from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeInsets } from "@/lib/safe-area";
import { useThemeColors } from "@/context/ThemeContext";
import { useApp } from "@/context/AppContext";
import { HeaderLogo } from "@/components/HeaderLogo";

interface AppHeaderProps {
  variant?: "donor" | "org";
  title?: string;
  showBack?: boolean;
  showNotifications?: boolean;
  showSearch?: boolean;
  rightAction?: React.ReactNode;
  /** Override header background (e.g. green-tinted notifications screen) */
  headerBackgroundColor?: string;
  headerBorderColor?: string;
  /** Pills behind back / search icons when using a custom header background */
  headerSurfaceColor?: string;
}

export default function AppHeader({
  variant = "donor",
  title,
  showBack = false,
  showNotifications = true,
  showSearch = true,
  rightAction,
  headerBackgroundColor,
  headerBorderColor,
  headerSurfaceColor,
}: AppHeaderProps) {
  const insets = useSafeInsets();
  const c = useThemeColors();
  const { unreadNotificationCount } = useApp();

  const barBg = headerBackgroundColor ?? c.background;
  const barBorder = headerBorderColor ?? c.border;
  const pillBg = headerSurfaceColor ?? c.cardBg;
  const dividerColor = headerBorderColor ?? c.border;

  return (
    <View
      style={[
        styles.container,
        {
          paddingTop: insets.top + 4,
          backgroundColor: barBg,
          borderBottomColor: barBorder,
        },
      ]}
    >
      <View style={styles.inner}>
        <View style={styles.leading}>
          {showBack ? (
            <Pressable
              style={[styles.backBtn, { backgroundColor: pillBg }]}
              onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/"))}
              hitSlop={6}
            >
              <Ionicons name="chevron-back" size={20} color={c.text} />
            </Pressable>
          ) : (
            <>
              <HeaderLogo compact={Boolean(title)} />
              {title ? (
                <View style={styles.dividerWrap}>
                  <View style={[styles.divider, { backgroundColor: dividerColor }]} />
                  <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
                    {title}
                  </Text>
                </View>
              ) : null}
            </>
          )}
        </View>

        <View style={styles.trailing}>
          {rightAction}
          {showSearch && (
            <Pressable
              style={[styles.iconBtn, { backgroundColor: pillBg }]}
              onPress={() => router.push("/search")}
              hitSlop={6}
            >
              <Ionicons name="search-outline" size={19} color={c.text} />
            </Pressable>
          )}
          {showNotifications && (
            <Pressable
              style={[styles.iconBtn, { backgroundColor: pillBg }]}
              onPress={() => router.push("/notifications")}
              hitSlop={6}
            >
              <Ionicons name="notifications-outline" size={19} color={c.text} />
              {unreadNotificationCount > 0 ? (
                <View style={[styles.notifDot, { borderColor: pillBg }]} />
              ) : null}
            </Pressable>
          )}
        </View>

        {showBack && title ? (
          <View style={styles.titleOverlay} pointerEvents="none">
            <Text style={[styles.titleCentered, { color: c.text }]} numberOfLines={1}>
              {title}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    zIndex: 10,
  },
  inner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 10,
    minHeight: 36,
    position: "relative",
  },
  leading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    zIndex: 1,
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    zIndex: 1,
  },
  titleOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 80,
  },
  titleCentered: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 15,
    textAlign: "center",
    maxWidth: "100%",
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  dividerWrap: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: 2,
    flex: 1,
    minWidth: 0,
  },
  divider: {
    width: 1,
    height: 18,
    marginRight: 10,
  },
  title: {
    fontFamily: "SpaceGrotesk_600SemiBold",
    fontSize: 15,
    flexShrink: 1,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  notifDot: {
    position: "absolute",
    top: 6,
    right: 7,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#ef4444",
    borderWidth: 1.5,
  },
});
