export const campaignImages: Record<number, any> = {
  0: require("@/assets/images/campaign-1.webp"),
  1: require("@/assets/images/campaign-2.webp"),
  2: require("@/assets/images/campaign-3.webp"),
  3: require("@/assets/images/campaign-4.webp"),
  4: require("@/assets/images/campaign-5.webp"),
  5: require("@/assets/images/campaign-6.webp"),
};

export function getCampaignImage(index: number) {
  return campaignImages[index % 6];
}

/** Default profile image for guests (before sign in / sign up). */
export const defaultAvatar = require("@/assets/images/default-avatar.png");

export const logoBlack = require("@/assets/images/logo-black.webp");
export const logoWhite = require("@/assets/images/logo-white.webp");
/** Transparent white wordmark for dark backgrounds (onboarding). Artboard 300×62. */
export const onboardingLogo = require("@/assets/images/giveblack-wordmark-dark.png");
export const ONBOARDING_LOGO_ASPECT = 300 / 62;
export const splashLogo = require("@/assets/images/splash-logo-main.webp");

export const onboardingSlides = [
  require("@/assets/images/onboarding-slide-1.webp"),
  require("@/assets/images/onboarding-slide-2.webp"),
  require("@/assets/images/onboarding-slide-3.webp"),
];

export const onboardingPeople = [
  require("@/assets/images/onboarding-person-1.webp"),
  require("@/assets/images/onboarding-person-2.webp"),
  require("@/assets/images/onboarding-person-3.webp"),
  require("@/assets/images/onboarding-person-4.webp"),
  require("@/assets/images/onboarding-person-5.webp"),
  require("@/assets/images/onboarding-person-6.webp"),
  require("@/assets/images/onboarding-person-7.webp"),
  require("@/assets/images/onboarding-person-8.webp"),
];
