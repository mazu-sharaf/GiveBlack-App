import React from "react";
import { Image, ImageStyle, StyleProp } from "react-native";

// High-res transparent seal (743×743). Bundled via require for instant load.
const LOGO = require("@/assets/images/giveblack-seal-logo.png");

type Props = {
  size: number;
  style?: StyleProp<ImageStyle>;
};

/** GiveBlack circular seal — raster asset for full quality (no SVG upscaling). */
export function GiveBlackSealLogo({ size, style }: Props) {
  return (
    <Image
      source={LOGO}
      style={[{ width: size, height: size }, style]}
      resizeMode="contain"
      accessibilityLabel="GiveBlack"
    />
  );
}
