import React, { useEffect, useRef, useCallback, useState } from "react";
import { Animated, StyleSheet, View, Platform } from "react-native";
import * as SplashScreen from "expo-splash-screen";
import LottieView, { type LottieViewProps } from "lottie-react-native";
import { useTheme } from "@/context/ThemeContext";

/** Standard Lottie JSON — used on all platforms (avoids DotLottie native SPM on iOS). */
const SPLASH_JSON_LIGHT = require("@/assets/lottie/giveblack-splash-light.json");
const SPLASH_JSON_DARK = require("@/assets/lottie/giveblack-splash-dark.json");

const SPLASH_BG_DARK = "#131313";
const SPLASH_BG_LIGHT = "#FFFFFF";

const LOGO_SIZE = 300;

const HOLD_AFTER_MS = 250;
const FADE_OUT_MS = 320;
const SPLASH_MAX_MS = 15000;

type RenderMode = NonNullable<LottieViewProps["renderMode"]>;

type SplashSource = {
  primary: LottieViewProps["source"];
  fallback: LottieViewProps["source"];
};

function getSplashSources(isDark: boolean): SplashSource {
  const json = isDark ? SPLASH_JSON_DARK : SPLASH_JSON_LIGHT;
  return { primary: json, fallback: json };
}

type Props = {
  /** Fonts loaded + auth/onboarding bootstrap finished (network optional). */
  appReady: boolean;
  isOnline: boolean;
  isNetworkChecked: boolean;
  onComplete: () => void;
};

export function AppPreloader({ appReady, isOnline, isNetworkChecked, onComplete }: Props) {
  const { isDark } = useTheme();
  const sources = getSplashSources(isDark);

  const overlayOpacity = useRef(new Animated.Value(1)).current;
  const nativeHiddenRef = useRef(false);
  const finishedRef = useRef(false);
  const lottieRef = useRef<LottieView>(null);
  const [shouldLoop, setShouldLoop] = useState(true);
  const [source, setSource] = useState(sources.primary);
  const [renderMode, setRenderMode] = useState<RenderMode>(
    Platform.OS === "android" ? "SOFTWARE" : "AUTOMATIC"
  );
  const [sourceKey, setSourceKey] = useState(0);

  const hideNativeSplash = useCallback(() => {
    if (nativeHiddenRef.current) return;
    nativeHiddenRef.current = true;
    void SplashScreen.hideAsync().catch(() => {});
  }, []);

  const finishPreloader = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    Animated.timing(overlayOpacity, {
      toValue: 0,
      duration: FADE_OUT_MS,
      useNativeDriver: true,
    }).start(() => onComplete());
  }, [onComplete, overlayOpacity]);

  const onLottieFinish = useCallback(
    (isCancelled?: boolean) => {
      if (isCancelled || !appReady) return;
      setTimeout(finishPreloader, HOLD_AFTER_MS);
    },
    [appReady, finishPreloader]
  );

  const onLottieLoaded = useCallback(() => {
    hideNativeSplash();
    requestAnimationFrame(() => lottieRef.current?.play());
  }, [hideNativeSplash]);

  const onLottieFailure = useCallback(
    (error: string) => {
      if (__DEV__) console.warn("[preloader] Lottie failed:", error, { renderMode, source });

      if (source !== sources.fallback) {
        setSource(sources.fallback);
        setSourceKey((k) => k + 1);
        return;
      }

      if (renderMode !== "SOFTWARE") {
        setRenderMode("SOFTWARE");
        setSourceKey((k) => k + 1);
        return;
      }

      if (appReady) finishPreloader();
    },
    [appReady, finishPreloader, renderMode, source, sources.fallback]
  );

  useEffect(() => {
    setSource(sources.primary);
    setRenderMode(Platform.OS === "android" ? "SOFTWARE" : "AUTOMATIC");
    setSourceKey((k) => k + 1);
  }, [isDark, sources.primary]);

  useEffect(() => {
    if (appReady) {
      setShouldLoop(false);
    } else {
      setShouldLoop(true);
    }
  }, [appReady]);

  useEffect(() => {
    if (Platform.OS === "web") {
      finishPreloader();
      return;
    }
    hideNativeSplash();
  }, [hideNativeSplash, finishPreloader]);

  useEffect(() => {
    if (!appReady) return;
    const maxTimer = setTimeout(finishPreloader, SPLASH_MAX_MS);
    return () => clearTimeout(maxTimer);
  }, [finishPreloader, appReady]);

  /** Offline cold start: don't block on network-dependent bootstrap forever. */
  useEffect(() => {
    if (!isNetworkChecked || isOnline || appReady) return;
    const offlineTimer = setTimeout(finishPreloader, 8000);
    return () => clearTimeout(offlineTimer);
  }, [isNetworkChecked, isOnline, appReady, finishPreloader]);

  if (Platform.OS === "web") {
    return null;
  }

  const logoStyle = { width: LOGO_SIZE, height: LOGO_SIZE };

  return (
    <Animated.View
      style={[styles.root, { opacity: overlayOpacity, backgroundColor: isDark ? SPLASH_BG_DARK : SPLASH_BG_LIGHT }]}
      pointerEvents="auto"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.center} pointerEvents="none">
        <LottieView
          key={`${isDark ? "splash-dark" : "splash-light"}-${sourceKey}-${renderMode}`}
          ref={lottieRef}
          source={source}
          style={logoStyle}
          autoPlay
          loop={shouldLoop || !isOnline}
          speed={1}
          cacheComposition
          renderMode={renderMode}
          enableSafeModeAndroid
          hardwareAccelerationAndroid={renderMode !== "SOFTWARE"}
          onAnimationLoaded={onLottieLoaded}
          onAnimationFinish={onLottieFinish}
          onAnimationFailure={onLottieFailure}
          accessibilityLabel="GiveBlack"
        />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 999999,
    elevation: 999999,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});

/** @deprecated Use AppPreloader */
export const SplashAnimation = AppPreloader;
