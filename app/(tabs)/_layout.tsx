import React from "react";
import { View } from "react-native";
import { Tabs } from "expo-router";
import { useThemeColors } from "@/context/ThemeContext";
import AppHeader from "@/components/AppHeader";
import { DonorTabBar } from "@/components/navigation/DonorTabBar";
import { DONOR_TABS } from "@/lib/donor-tabs";

export default function TabsLayout() {
  const c = useThemeColors();
  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <AppHeader variant="donor" />
      <Tabs
        tabBar={(props) => <DonorTabBar {...props} />}
        screenOptions={{ headerShown: false }}
      >
        {DONOR_TABS.map((tab) => (
          <Tabs.Screen key={tab.name} name={tab.name} options={{ title: tab.title }} />
        ))}
        <Tabs.Screen name="give" options={{ title: "Donate", href: null }} />
      </Tabs>
    </View>
  );
}
