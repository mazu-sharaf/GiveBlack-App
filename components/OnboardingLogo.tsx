import React from "react";
import { Image } from "expo-image";
import { onboardingLogo, ONBOARDING_LOGO_ASPECT } from "@/constants/images";

/** Wordmark for dark onboarding slides — source artboard 300×62. */
const LOGO_HEIGHT = 30;
const LOGO_WIDTH = Math.round(LOGO_HEIGHT * ONBOARDING_LOGO_ASPECT);

export function OnboardingLogo() {
  return (
    <Image
      source={onboardingLogo}
      style={{ width: LOGO_WIDTH, height: LOGO_HEIGHT }}
      contentFit="contain"
      cachePolicy="memory-disk"
      accessibilityLabel="GiveBlack"
    />
  );
}
