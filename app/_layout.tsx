import React, { useState, useCallback, useEffect } from "react";
import { View, Platform } from "react-native";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useFonts } from "expo-font";
import {
  SpaceGrotesk_400Regular,
  SpaceGrotesk_500Medium,
  SpaceGrotesk_600SemiBold,
  SpaceGrotesk_700Bold,
} from "@expo-google-fonts/space-grotesk";
import { Ionicons } from "@expo/vector-icons";
import { ThemeProvider, useTheme } from "@/context/ThemeContext";
import { AuthProvider } from "@/context/AuthContext";
import { AppProvider } from "@/context/AppContext";
import { AppPreloaderProvider, useAppPreloaderState } from "@/context/AppPreloaderContext";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import StripeProviderWrapper from "@/components/StripeProviderWrapper";
import { NotificationNavigationHandler } from "@/components/NotificationNavigationHandler";
import { AppPreloader } from "@/components/AppPreloader";
import { AppUpdateGate } from "@/components/AppUpdateGate";

void SplashScreen.preventAutoHideAsync().catch(() => {});

function InnerLayout() {
  const { isDark, colors: c } = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <StatusBar style={isDark ? "light" : "dark"} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: c.background },
          animation: "slide_from_right",
          animationDuration: 280,
        }}
      >
        <Stack.Screen name="index" options={{ animation: "none" }} />
        <Stack.Screen name="(tabs)" options={{ animation: "none" }} />
        <Stack.Screen name="donate/[orgId]" options={{ animation: "slide_from_bottom" }} />
        <Stack.Screen name="topup" options={{ animation: "slide_from_bottom" }} />
        <Stack.Screen name="checkout-result" options={{ animation: "fade" }} />
        <Stack.Screen name="search" options={{ animation: "fade_from_bottom" }} />
        <Stack.Screen name="community/create" options={{ animation: "slide_from_bottom" }} />
      </Stack>
      <NotificationNavigationHandler />
      {__DEV__ && Platform.OS !== "web" && (
        <View
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            height: 26,
            backgroundColor: "transparent",
            zIndex: 9999,
            pointerEvents: "none",
          }}
        />
      )}
    </View>
  );
}

function RootWithPreloader({ fontsLoaded }: { fontsLoaded: boolean }) {
  const { ready: bootstrapReady, isOnline, isInternetConfirmedOnline, isNetworkChecked } =
    useAppPreloaderState();
  const [preloaderDone, setPreloaderDone] = useState(false);
  const [updateChecksEnabled, setUpdateChecksEnabled] = useState(false);
  const onPreloaderComplete = useCallback(() => setPreloaderDone(true), []);

  const appReady = fontsLoaded && isNetworkChecked && bootstrapReady;
  const showPreloader = !preloaderDone;

  useEffect(() => {
    if (!preloaderDone || !fontsLoaded || !isInternetConfirmedOnline) {
      setUpdateChecksEnabled(false);
      return;
    }
    const timer = setTimeout(() => setUpdateChecksEnabled(true), 2500);
    return () => clearTimeout(timer);
  }, [preloaderDone, fontsLoaded, isInternetConfirmedOnline]);

  return (
    <SafeAreaProvider>
      {fontsLoaded ? <InnerLayout /> : <View style={{ flex: 1 }} />}
      {showPreloader && (
        <AppPreloader
          appReady={appReady}
          isOnline={isOnline}
          isNetworkChecked={isNetworkChecked}
          onComplete={onPreloaderComplete}
        />
      )}
      <AppUpdateGate enabled={updateChecksEnabled} />
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    SpaceGrotesk_400Regular,
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
  });

  useFonts(Ionicons.font);

  return (
    <ThemeProvider>
      <AuthProvider>
        <AppPreloaderProvider>
          <AppProvider>
            <StripeProviderWrapper>
              <RootWithPreloader fontsLoaded={fontsLoaded} />
            </StripeProviderWrapper>
          </AppProvider>
        </AppPreloaderProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
