import React, { useEffect, useRef } from "react";
import {
  Modal,
  View,
  Text,
  Pressable,
  StyleSheet,
  Animated,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useThemeColors } from "@/context/ThemeContext";
import type { AppUpdateInfo } from "@/lib/app-update";

type AppUpdateModalProps = {
  visible: boolean;
  info: AppUpdateInfo | null;
  onUpdate: () => void;
  onLater: () => void;
};

export default function AppUpdateModal({
  visible,
  info,
  onUpdate,
  onLater,
}: AppUpdateModalProps) {
  const c = useThemeColors();
  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const cardScale = useRef(new Animated.Value(0.9)).current;
  const cardOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) return;
    backdropOpacity.setValue(0);
    cardScale.setValue(0.9);
    cardOpacity.setValue(0);
    Animated.parallel([
      Animated.timing(backdropOpacity, { toValue: 1, duration: 220, useNativeDriver: true }),
      Animated.spring(cardScale, { toValue: 1, friction: 7, tension: 80, useNativeDriver: true }),
      Animated.timing(cardOpacity, { toValue: 1, duration: 220, useNativeDriver: true }),
    ]).start();
  }, [visible, backdropOpacity, cardScale, cardOpacity]);

  if (!visible || !info) return null;

  const storeLabel =
    Platform.OS === "ios" ? "Open App Store" : Platform.OS === "android" ? "Open Play Store" : "Update";

  return (
    <Modal
      transparent
      visible={visible}
      animationType="none"
      onRequestClose={info.forceUpdate ? undefined : onLater}
    >
      <Animated.View style={[styles.backdrop, { opacity: backdropOpacity }]}>
        <Animated.View
          style={[
            styles.card,
            {
              backgroundColor: c.cardBg,
              transform: [{ scale: cardScale }],
              opacity: cardOpacity,
            },
          ]}
        >
          <View style={[styles.iconWrap, { backgroundColor: `${c.green}22` }]}>
            <Ionicons name="arrow-up-circle" size={40} color={c.green} />
          </View>
          <Text style={[styles.title, { color: c.text }]}>Update Available</Text>
          <Text style={[styles.subtitle, { color: c.textMuted }]}>{info.message}</Text>
          <Text style={[styles.version, { color: c.textMuted }]}>
            Your version: {info.currentVersion} · Latest: {info.latestVersion}
          </Text>

          <Pressable
            style={[styles.primaryBtn, { backgroundColor: c.green }]}
            onPress={onUpdate}
          >
            <Text style={styles.primaryBtnText}>{storeLabel}</Text>
          </Pressable>

          {!info.forceUpdate ? (
            <Pressable style={styles.secondaryBtn} onPress={onLater}>
              <Text style={[styles.secondaryBtnText, { color: c.textMuted }]}>Later</Text>
            </Pressable>
          ) : null}
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 340,
    borderRadius: 24,
    padding: 24,
    alignItems: "center",
  },
  iconWrap: {
    width: 72,
    height: 72,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  title: {
    fontSize: 22,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
    marginBottom: 12,
  },
  version: {
    fontSize: 12,
    textAlign: "center",
    marginBottom: 20,
  },
  primaryBtn: {
    width: "100%",
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
  },
  primaryBtnText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "700",
  },
  secondaryBtn: {
    marginTop: 12,
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  secondaryBtnText: {
    fontSize: 15,
    fontWeight: "600",
  },
});
