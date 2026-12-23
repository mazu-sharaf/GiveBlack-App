import React, { useLayoutEffect, useEffect, useState } from "react";
import { View, StyleSheet } from "react-native";
import { Redirect, type Href } from "expo-router";
import * as Linking from "expo-linking";
import { useAuth } from "@/context/AuthContext";
import { useAppPreloaderState } from "@/context/AppPreloaderContext";
import { resetNavigationStackThenReplace } from "@/lib/auth-navigation";
import { campaignHrefFromLinkingUrl } from "@/lib/parse-campaign-link";

function CharityAuthedBootstrap() {
  useLayoutEffect(() => {
    resetNavigationStackThenReplace("/(org)");
  }, []);
  return <View style={styles.centered} />;
}

export default function Index() {
  const { isAuthenticated, user } = useAuth();
  const { ready, seenOnboarding, donorHomeHref } = useAppPreloaderState();
  const [pendingCampaignHref, setPendingCampaignHref] = useState<Href | null>(null);
  const [initialUrlChecked, setInitialUrlChecked] = useState(false);

  useEffect(() => {
    let active = true;
    void Linking.getInitialURL().then((url) => {
      if (!active) return;
      setPendingCampaignHref(campaignHrefFromLinkingUrl(url));
      setInitialUrlChecked(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const sub = Linking.addEventListener("url", ({ url }) => {
      const href = campaignHrefFromLinkingUrl(url);
      if (href) setPendingCampaignHref(href);
    });
    return () => sub.remove();
  }, []);

  if (!ready || !initialUrlChecked) {
    return <View style={styles.centered} />;
  }

  if (pendingCampaignHref) {
    return <Redirect href={pendingCampaignHref} />;
  }

  if (!isAuthenticated && !seenOnboarding) {
    return <Redirect href="/(auth)/onboarding" />;
  }

  if (user?.type === "charity") {
    return <CharityAuthedBootstrap />;
  }

  return <Redirect href={donorHomeHref as Href} />;
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
  },
});
