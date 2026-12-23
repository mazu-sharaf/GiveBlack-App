import { Platform } from "react-native";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getApiUrl } from "@/lib/query-client";

const DISMISS_KEY = "@gb_update_dismissed_version";

export const APP_STORE_URL = "https://apps.apple.com/app/id1474463975";
export const PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.giveblack.app";

export type AppUpdateInfo = {
  updateAvailable: boolean;
  forceUpdate: boolean;
  latestVersion: string;
  currentVersion: string;
  storeUrl: string;
  message: string;
};

export function getInstalledAppVersion(): string {
  return Constants.expoConfig?.version?.trim() || "0.0.0";
}

export function getNativeStoreUrl(): string {
  return Platform.OS === "ios" ? APP_STORE_URL : PLAY_STORE_URL;
}

export async function fetchAppUpdateInfo(): Promise<AppUpdateInfo | null> {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return null;

  const currentVersion = getInstalledAppVersion();
  const base = getApiUrl().replace(/\/$/, "");
  const params = new URLSearchParams({
    platform: Platform.OS,
    version: currentVersion,
  });

  try {
    const res = await fetch(`${base}/api/mobile/update-check?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as AppUpdateInfo;
    if (!data?.latestVersion) return null;
    return {
      ...data,
      storeUrl: data.storeUrl || getNativeStoreUrl(),
    };
  } catch {
    return null;
  }
}

export async function shouldShowUpdatePrompt(info: AppUpdateInfo): Promise<boolean> {
  if (!info.updateAvailable) return false;
  if (info.forceUpdate) return true;
  try {
    const dismissed = await AsyncStorage.getItem(DISMISS_KEY);
    if (dismissed === info.latestVersion) return false;
  } catch {
    /* ignore */
  }
  return true;
}

export async function markUpdatePromptDismissed(latestVersion: string): Promise<void> {
  try {
    await AsyncStorage.setItem(DISMISS_KEY, latestVersion);
  } catch {
    /* ignore */
  }
}
