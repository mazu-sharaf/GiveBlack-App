import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";

const IOS_LOOKUP = "https://itunes.apple.com/lookup?bundleId=com.giveblack.app";

let iosStoreCache: { version: string; fetchedAt: number } | null = null;
const IOS_CACHE_MS = 60 * 60 * 1000;

function readAppJsonVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const appJsonPath = path.resolve(here, "../../../../app.json");
    const json = JSON.parse(readFileSync(appJsonPath, "utf8")) as {
      expo?: { version?: string };
    };
    return json.expo?.version?.trim() || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function getConfiguredLatestVersion(): string {
  const fromEnv = process.env.MOBILE_APP_LATEST_VERSION?.trim();
  if (fromEnv) return fromEnv;
  return readAppJsonVersion();
}

export function getConfiguredMinVersion(): string | null {
  const v = process.env.MOBILE_APP_MIN_VERSION?.trim();
  return v || null;
}

export async function fetchIosStoreVersion(): Promise<string | null> {
  if (iosStoreCache && Date.now() - iosStoreCache.fetchedAt < IOS_CACHE_MS) {
    return iosStoreCache.version;
  }
  try {
    const res = await fetch(IOS_LOOKUP, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: Array<{ version?: string }> };
    const version = data.results?.[0]?.version?.match(/\d+(?:\.\d+)*/)?.[0];
    if (!version) return null;
    iosStoreCache = { version, fetchedAt: Date.now() };
    return version;
  } catch {
    return null;
  }
}

export async function resolveLatestVersion(platform: "ios" | "android"): Promise<string> {
  // Only prompt for versions people can actually install: the App Store listing is the truth on iOS.
  if (platform === "ios") {
    const storeVersion = await fetchIosStoreVersion();
    if (storeVersion) return storeVersion;
  }
  return getConfiguredLatestVersion();
}

export function getStoreUrl(platform: "ios" | "android"): string {
  if (platform === "ios") {
    return (
      env.APP_STORE_URL?.trim() ||
      "https://apps.apple.com/app/id1474463975"
    );
  }
  return (
    env.PLAY_STORE_URL?.trim() ||
    "https://play.google.com/store/apps/details?id=com.giveblack.app"
  );
}
