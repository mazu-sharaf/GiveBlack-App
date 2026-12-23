import { useEffect, useState } from "react";
import { Platform } from "react-native";
import NetInfo, { type NetInfoState } from "@react-native-community/netinfo";

export function isNetworkOnline(state: NetInfoState): boolean {
  if (state.isConnected !== true) return false;
  if (state.isInternetReachable === false) return false;
  return true;
}

/** Stricter check for update checks — avoids store/network prompts on flaky links. */
export function isInternetConfirmed(state: NetInfoState): boolean {
  if (state.isConnected !== true) return false;
  return state.isInternetReachable === true;
}

export function useNetworkOnline() {
  const [isOnline, setIsOnline] = useState(Platform.OS === "web");
  const [isInternetConfirmedOnline, setIsInternetConfirmedOnline] = useState(Platform.OS === "web");
  const [isNetworkChecked, setIsNetworkChecked] = useState(Platform.OS === "web");

  useEffect(() => {
    if (Platform.OS === "web") return;

    let mounted = true;

    const apply = (state: NetInfoState) => {
      if (!mounted) return;
      setIsOnline(isNetworkOnline(state));
      setIsInternetConfirmedOnline(isInternetConfirmed(state));
      setIsNetworkChecked(true);
    };

    const unsubscribe = NetInfo.addEventListener(apply);
    void NetInfo.fetch().then(apply);

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  return { isOnline, isInternetConfirmedOnline, isNetworkChecked };
}
