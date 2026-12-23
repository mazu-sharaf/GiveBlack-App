import React from "react";
import { Platform, StyleSheet, View, ViewStyle } from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { useTheme } from "@/context/ThemeContext";

interface HeroSectionProps {
  children: React.ReactNode;
  style?: ViewStyle;
}

const GREEN_GLASS = {
  light: ["rgba(28,203,114,0.88)", "rgba(22,168,92,0.82)", "rgba(14,118,68,0.9)"] as const,
  dark: ["rgba(22,168,92,0.78)", "rgba(16,122,70,0.84)", "rgba(10,82,48,0.92)"] as const,
};

export default function HeroSection({ children, style }: HeroSectionProps) {
  const { isDark } = useTheme();
  const colors = isDark ? GREEN_GLASS.dark : GREEN_GLASS.light;
  const useBlur = Platform.OS === "ios" || Platform.OS === "android";

  return (
    <View style={[styles.shell, style]}>
      {useBlur ? (
        <BlurView intensity={Platform.OS === "ios" ? 28 : 18} tint={isDark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
      ) : null}

      <LinearGradient
        colors={[...colors]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      <LinearGradient
        colors={["rgba(255,255,255,0.34)", "rgba(255,255,255,0.08)", "rgba(255,255,255,0)"]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 0.45 }}
        style={styles.topShine}
        pointerEvents="none"
      />

      <View style={[styles.edge, styles.edgeTop]} pointerEvents="none" />
      <View style={styles.inner}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    borderRadius: 28,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.28)",
    shadowColor: "#0a5c36",
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.28,
    shadowRadius: 24,
    elevation: 10,
  },
  topShine: {
    ...StyleSheet.absoluteFillObject,
  },
  edge: {
    position: "absolute",
    left: 12,
    right: 12,
    height: 1,
    backgroundColor: "rgba(255,255,255,0.35)",
  },
  edgeTop: {
    top: 0,
  },
  inner: {
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 18,
  },
});
