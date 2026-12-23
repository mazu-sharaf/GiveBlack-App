import React from "react";
import { Platform } from "react-native";
import { useAppUpdateCheck } from "@/hooks/useAppUpdateCheck";
import AppUpdateModal from "@/components/AppUpdateModal";

type AppUpdateGateProps = {
  enabled: boolean;
};

export function AppUpdateGate({ enabled }: AppUpdateGateProps) {
  const { visible, info, openStore, dismiss } = useAppUpdateCheck(
    enabled && (Platform.OS === "ios" || Platform.OS === "android"),
  );

  return (
    <AppUpdateModal
      visible={visible}
      info={info}
      onUpdate={openStore}
      onLater={dismiss}
    />
  );
}
