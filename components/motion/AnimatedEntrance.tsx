import React from "react";
import { StyleProp, ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { carouselItemEntering, itemEntering, sectionEntering } from "@/lib/motion";

type Variant = "item" | "section" | "carousel";

type Props = {
  children: React.ReactNode;
  index?: number;
  variant?: Variant;
  style?: StyleProp<ViewStyle>;
};

export function AnimatedEntrance({
  children,
  index = 0,
  variant = "item",
  style,
}: Props) {
  const entering =
    variant === "section"
      ? sectionEntering(index)
      : variant === "carousel"
        ? carouselItemEntering(index)
        : itemEntering(index);

  return (
    <Animated.View entering={entering} style={style}>
      {children}
    </Animated.View>
  );
}
