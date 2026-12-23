import React from "react";
import { StyleProp, ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { screenBodyEntering, screenEntering } from "@/lib/motion";

type Props = {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
};

/** Fade + slide wrapper for pushed screens (stack navigation). */
export function AnimatedScreen({ children, style }: Props) {
  return (
    <Animated.View entering={screenEntering()} style={[{ flex: 1 }, style]}>
      <Animated.View entering={screenBodyEntering()} style={{ flex: 1 }}>
        {children}
      </Animated.View>
    </Animated.View>
  );
}
