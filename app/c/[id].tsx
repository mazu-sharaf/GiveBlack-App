import { useEffect } from "react";
import { router, useLocalSearchParams, useGlobalSearchParams } from "expo-router";
import { View } from "react-native";

/** Universal-link path /c/:id → in-app campaign screen (see +native-intent.tsx). */
export default function CampaignShortLinkForwarder() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const globalParams = useGlobalSearchParams();

  useEffect(() => {
    const cid = typeof id === "string" ? id : Array.isArray(id) ? id[0] : undefined;
    if (!cid || cid === "web" || cid === "thank-you") {
      router.replace("/(tabs)");
      return;
    }

    const params: Record<string, string> = { id: cid };
    const seller = globalParams.seller;
    if (typeof seller === "string" && seller.trim()) params.seller = seller.trim();
    const quickAmount = globalParams.quick_amount;
    if (typeof quickAmount === "string" && quickAmount.trim()) {
      params.quick_amount = quickAmount.trim();
    }

    router.replace({ pathname: "/campaign/[id]", params });
  }, [id, globalParams.seller, globalParams.quick_amount]);

  return <View />;
}
