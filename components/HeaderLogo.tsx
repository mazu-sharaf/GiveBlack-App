import React from "react";
import { Image } from "expo-image";
import { useTheme } from "@/context/ThemeContext";

const LOGO_LIGHT = require("@/assets/images/giveblack-wordmark-light.png");
const LOGO_DARK = require("@/assets/images/giveblack-wordmark-dark.png");

/** Source artboard 300×62 — keep aspect ratio. */
const ASPECT = 300 / 62;

/** Aligns with 36px header icon buttons; compact when a title sits beside the logo. */
const LOGO_HEIGHT = 30;
const LOGO_HEIGHT_COMPACT = 26;

type Props = {
  compact?: boolean;
};

export function HeaderLogo({ compact }: Props) {
  const { isDark } = useTheme();
  const height = compact ? LOGO_HEIGHT_COMPACT : LOGO_HEIGHT;
  const width = Math.round(height * ASPECT);

  return (
    <Image
      source={isDark ? LOGO_DARK : LOGO_LIGHT}
      style={{ width, height }}
      contentFit="contain"
      cachePolicy="memory-disk"
      accessibilityLabel="GiveBlack"
    />
  );
}
