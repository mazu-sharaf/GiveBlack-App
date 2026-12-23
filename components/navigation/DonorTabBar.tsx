import React, { useEffect, useMemo, useRef } from "react";
import {
  Animated as RNAnimated,
  Keyboard,
  LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  interpolateColor,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme, useThemeColors } from "@/context/ThemeContext";
import { DONOR_TABS } from "@/lib/donor-tabs";
import { TAB_BAR_HEIGHT } from "@/lib/tab-bar-inset";

const TAB_ICONS: Record<
  string,
  { outline: keyof typeof Ionicons.glyphMap; filled: keyof typeof Ionicons.glyphMap }
> = {
  index: { outline: "home-outline", filled: "home" },
  community: { outline: "megaphone-outline", filled: "megaphone" },
  categories: { outline: "grid-outline", filled: "grid" },
  favourite: { outline: "heart-outline", filled: "heart" },
  account: { outline: "person-outline", filled: "person" },
};

/** iOS-style liquid spring for the glass pill glide. */
const FLUID_SPRING = { damping: 19, stiffness: 240, mass: 0.82 };
const FLUID_SETTLE = { damping: 21, stiffness: 280, mass: 0.78 };

const BAR_BLUR_INTENSITY = Platform.OS === "ios" ? 78 : 92;
const PILL_BLUR_INTENSITY = Platform.OS === "ios" ? 55 : 68;

function glassBlurProps(intensity: number) {
  if (Platform.OS !== "android") return { intensity };

  return {
    intensity,
    experimentalBlurMethod: "dimezisBlurView" as const,
    blurReductionFactor: 2,
  };
}

function glassFrostColors(isDark: boolean) {
  if (Platform.OS === "android") {
    return isDark
      ? (["rgba(32,32,34,0.84)", "rgba(26,26,28,0.78)", "rgba(20,20,22,0.74)"] as const)
      : (["rgba(255,255,255,0.84)", "rgba(255,255,255,0.72)", "rgba(255,255,255,0.62)"] as const);
  }

  return isDark
    ? (["rgba(32,32,34,0.62)", "rgba(26,26,28,0.52)", "rgba(20,20,22,0.46)"] as const)
    : (["rgba(255,255,255,0.58)", "rgba(255,255,255,0.44)", "rgba(255,255,255,0.36)"] as const);
}

function glassShineColors(isDark: boolean) {
  return isDark
    ? (["rgba(255,255,255,0.16)", "rgba(255,255,255,0.04)", "rgba(255,255,255,0)"] as const)
    : (["rgba(255,255,255,0.52)", "rgba(255,255,255,0.14)", "rgba(255,255,255,0)"] as const);
}

type TabBarProps = {
  state: { index: number; routes: { key: string; name: string }[] };
  navigation: {
    emit: (event: { type: string; target: string; canPreventDefault?: boolean }) => { defaultPrevented: boolean };
    navigate: (name: string) => void;
  };
};

function useKeyboardSlide(distance: number) {
  const translateY = useRef(new RNAnimated.Value(0)).current;

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const show = Keyboard.addListener(showEvent, () => {
      RNAnimated.timing(translateY, {
        toValue: distance,
        duration: 250,
        useNativeDriver: true,
      }).start();
    });
    const hide = Keyboard.addListener(hideEvent, () => {
      RNAnimated.timing(translateY, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }).start();
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [distance, translateY]);

  return translateY;
}

function TabIcon({
  focused,
  icons,
  color,
  inactiveColor,
}: {
  focused: boolean;
  icons: { outline: keyof typeof Ionicons.glyphMap; filled: keyof typeof Ionicons.glyphMap };
  color: string;
  inactiveColor: string;
}) {
  const scale = useSharedValue(focused ? 1.08 : 1);

  useEffect(() => {
    scale.value = withSpring(focused ? 1.08 : 1, FLUID_SPRING);
  }, [focused, scale]);

  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Animated.View style={iconStyle}>
      <Ionicons name={focused ? icons.filled : icons.outline} size={21} color={focused ? color : inactiveColor} />
    </Animated.View>
  );
}

export function DonorTabBar({ state, navigation }: TabBarProps) {
  const c = useThemeColors();
  const { isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const hideDistance = TAB_BAR_HEIGHT + Math.max(insets.bottom, 8) + 20;
  const translateY = useKeyboardSlide(hideDistance);

  const barWidth = Math.min(screenWidth - 28, 420);
  const activeName = state.routes[state.index]?.name ?? "";
  const getRoute = (name: string) => state.routes.find((r) => r.name === name) ?? null;
  const useBlur = Platform.OS === "ios" || Platform.OS === "android";

  const visibleTabs = useMemo(
    () => DONOR_TABS.filter((tab) => getRoute(tab.name)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.routes]
  );
  const activeIndex = Math.max(
    0,
    visibleTabs.findIndex((tab) => tab.name === activeName)
  );

  const pillX = useSharedValue(0);
  const pillW = useSharedValue(0);
  const pillScale = useSharedValue(1);
  const lastIndex = useSharedValue(activeIndex);

  const animatePill = (index: number, width: number, count: number) => {
    if (width <= 0 || count <= 0) return;
    const tabW = width / count;
    const inset = 5;
    const targetW = tabW - inset * 2;
    const targetX = index * tabW + inset;
    const distance = Math.abs(index - lastIndex.value);

    lastIndex.value = index;

    if (distance > 1) {
      pillW.value = withSequence(
        withSpring(targetW * 1.14, { damping: 16, stiffness: 300, mass: 0.7 }),
        withSpring(targetW, FLUID_SETTLE)
      );
      pillScale.value = withSequence(
        withTiming(1.04, { duration: 120 }),
        withSpring(1, FLUID_SPRING)
      );
    } else {
      pillW.value = withSpring(targetW, FLUID_SPRING);
      pillScale.value = withSpring(1, FLUID_SPRING);
    }

    pillX.value = withSpring(targetX, FLUID_SPRING);
  };

  useEffect(() => {
    animatePill(activeIndex, barWidth, visibleTabs.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, barWidth, visibleTabs.length]);

  const onBarLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0) {
      animatePill(activeIndex, w, visibleTabs.length);
    }
  };

  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: pillX.value }, { scaleY: pillScale.value }],
    width: pillW.value,
  }));

  const pillHighlight = isDark
    ? ["rgba(255,255,255,0.22)", "rgba(255,255,255,0.06)", "rgba(255,255,255,0.02)"]
    : ["rgba(255,255,255,0.72)", "rgba(255,255,255,0.28)", "rgba(255,255,255,0.08)"];

  const inactiveColor = isDark ? "rgba(255,255,255,0.52)" : "rgba(0,0,0,0.42)";
  const borderColor = isDark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.07)";
  const frostColors = glassFrostColors(isDark);
  const shineColors = glassShineColors(isDark);

  const barContent = (
    <View style={styles.barInner} onLayout={onBarLayout}>
      <Animated.View
        style={[
          styles.fluidPill,
          pillStyle,
          {
            borderColor: isDark ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.65)",
            shadowColor: isDark ? "#000" : "#1cbf72",
          },
        ]}
        pointerEvents="none"
      >
        {useBlur ? (
          <BlurView
            tint={isDark ? "dark" : "light"}
            style={StyleSheet.absoluteFill}
            {...glassBlurProps(PILL_BLUR_INTENSITY)}
          />
        ) : null}
        <LinearGradient
          colors={[...frostColors]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        <LinearGradient
          colors={pillHighlight}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>

      {visibleTabs.map((tab) => {
        const route = getRoute(tab.name);
        if (!route) return null;
        const focused = activeName === tab.name;
        const icons = TAB_ICONS[tab.name];

        return (
          <Pressable
            key={tab.name}
            style={styles.tabBtn}
            onPress={() => {
              const ev = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
              if (!focused && !ev.defaultPrevented) navigation.navigate(route.name);
            }}
            onLongPress={() => navigation.emit({ type: "tabLongPress", target: route.key })}
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={tab.title}
          >
            <TabIcon focused={focused} icons={icons} color={c.green} inactiveColor={inactiveColor} />
            <TabLabel focused={focused} title={tab.title} activeColor={c.green} inactiveColor={inactiveColor} />
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <RNAnimated.View
      style={[styles.outer, { paddingBottom: Math.max(insets.bottom, 8) + 8 }, { transform: [{ translateY }] }]}
      pointerEvents="box-none"
    >
      <View style={[styles.barShell, { width: barWidth, borderColor }]}>
        {useBlur ? (
          <BlurView
            tint={isDark ? "dark" : "light"}
            style={[styles.glassBar, { borderColor }]}
            {...glassBlurProps(BAR_BLUR_INTENSITY)}
          >
            <LinearGradient
              colors={[...frostColors]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            <LinearGradient
              colors={[...shineColors]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 0.42 }}
              style={styles.glassShine}
              pointerEvents="none"
            />
            {barContent}
          </BlurView>
        ) : (
          <View
            style={[
              styles.glassBar,
              {
                backgroundColor: isDark ? "rgba(28,28,30,0.9)" : "rgba(255,255,255,0.9)",
                borderColor,
              },
            ]}
          >
            {barContent}
          </View>
        )}
      </View>
    </RNAnimated.View>
  );
}

function TabLabel({
  focused,
  title,
  activeColor,
  inactiveColor,
}: {
  focused: boolean;
  title: string;
  activeColor: string;
  inactiveColor: string;
}) {
  const progress = useSharedValue(focused ? 1 : 0);

  useEffect(() => {
    progress.value = withTiming(focused ? 1 : 0, { duration: 220 });
  }, [focused, progress]);

  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(progress.value, [0, 1], [inactiveColor, activeColor]),
    opacity: 0.72 + progress.value * 0.28,
  }));

  return <Animated.Text style={[styles.label, labelStyle]}>{title}</Animated.Text>;
}

const styles = StyleSheet.create({
  outer: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  barShell: {
    borderRadius: 30,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 22,
    elevation: 14,
  },
  glassBar: {
    borderRadius: 30,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  glassShine: {
    ...StyleSheet.absoluteFillObject,
  },
  barInner: {
    flexDirection: "row",
    height: TAB_BAR_HEIGHT,
    position: "relative",
  },
  fluidPill: {
    position: "absolute",
    top: 6,
    bottom: 6,
    borderRadius: 22,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 4,
  },
  tabBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingVertical: 8,
    zIndex: 1,
  },
  label: {
    fontSize: 10,
    fontFamily: "SpaceGrotesk_600SemiBold",
    letterSpacing: 0.1,
  },
});
