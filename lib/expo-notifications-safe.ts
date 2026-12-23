import Constants, { ExecutionEnvironment } from "expo-constants";
import { Platform } from "react-native";

export type ExpoNotificationsModule = typeof import("expo-notifications");

/**
 * Remote push and several notification APIs are unavailable in Expo Go (SDK 53+).
 * Use a dev client or release APK/AAB instead.
 */
export function isPushNotificationsSupported(): boolean {
  if (Platform.OS === "web") return false;
  return Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
}

let cached: ExpoNotificationsModule | null | undefined;

/** Lazy-load expo-notifications only outside Expo Go to avoid SDK 53+ console errors. */
export function getExpoNotifications(): ExpoNotificationsModule | null {
  if (!isPushNotificationsSupported()) return null;
  if (cached !== undefined) return cached;
  try {
    cached = require("expo-notifications") as ExpoNotificationsModule;
    return cached;
  } catch {
    cached = null;
    return null;
  }
}
