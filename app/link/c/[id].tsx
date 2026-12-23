import { useEffect } from "react";
import { router, useLocalSearchParams, useGlobalSearchParams } from "expo-router";
import { View } from "react-native";

export default function CampaignLinkForwarder() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const globalParams = useGlobalSearchParams();

  useEffect(() => {
    const cid = typeof id === "string" ? id : Array.isArray(id) ? id[0] : undefined;
    if (cid) {
      const params: Record<string, string> = { id: cid };
      const seller = globalParams.seller;
      if (typeof seller === "string" && seller.trim()) params.seller = seller.trim();
      router.replace({ pathname: "/campaign/[id]", params });
    } else {
      router.replace("/(tabs)");
    }
  }, [id, globalParams.seller]);

  return <View />;
}

