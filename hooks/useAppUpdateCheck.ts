import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Platform } from "react-native";
import {
  fetchAppUpdateInfo,
  markUpdatePromptDismissed,
  shouldShowUpdatePrompt,
  type AppUpdateInfo,
} from "@/lib/app-update";

export function useAppUpdateCheck(enabled: boolean) {
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [visible, setVisible] = useState(false);
  const checkingRef = useRef(false);

  const runCheck = useCallback(async () => {
    if (!enabled || checkingRef.current) return;
    if (Platform.OS !== "ios" && Platform.OS !== "android") return;

    checkingRef.current = true;
    try {
      const result = await fetchAppUpdateInfo();
      if (!result) return;
      setInfo(result);
      const show = await shouldShowUpdatePrompt(result);
      setVisible(show);
    } finally {
      checkingRef.current = false;
    }
  }, [enabled]);

  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void runCheck();
    });
    return () => sub.remove();
  }, [enabled, runCheck]);

  const openStore = useCallback(() => {
    if (!info?.storeUrl) return;
    Linking.openURL(info.storeUrl).catch(() => {});
  }, [info?.storeUrl]);

  const dismiss = useCallback(async () => {
    if (info?.forceUpdate) return;
    if (info?.latestVersion) {
      await markUpdatePromptDismissed(info.latestVersion);
    }
    setVisible(false);
  }, [info?.forceUpdate, info?.latestVersion]);

  return {
    visible,
    info,
    openStore,
    dismiss,
  };
}
