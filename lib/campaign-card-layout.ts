export const CAMPAIGN_CARD_GAP = 16;
export const CAMPAIGN_CARD_PADDING_H = 20;

export const CAMPAIGN_CARD_IMAGE_HEIGHT = 160;
export const CAMPAIGN_CARD_BODY_MIN_HEIGHT = 126;

export const GRID_CAMPAIGN_CARD_IMAGE_HEIGHT = 110;
export const GRID_CAMPAIGN_CARD_BODY_MIN_HEIGHT = 94;

export function getFeaturedCampaignCardWidth(screenWidth: number) {
  const available = screenWidth - CAMPAIGN_CARD_PADDING_H * 2;
  return Math.min(Math.max(Math.round(available * 0.82), 260), 300);
}

export function getGridCampaignCardWidth(
  screenWidth: number,
  columns = 2,
  horizontalPadding = CAMPAIGN_CARD_PADDING_H,
  gap = 14
) {
  return (screenWidth - horizontalPadding * 2 - gap * (columns - 1)) / columns;
}

export function getCampaignCardHeight(imageHeight = CAMPAIGN_CARD_IMAGE_HEIGHT) {
  return imageHeight + CAMPAIGN_CARD_BODY_MIN_HEIGHT;
}

export function getGridCampaignCardHeight() {
  return GRID_CAMPAIGN_CARD_IMAGE_HEIGHT + GRID_CAMPAIGN_CARD_BODY_MIN_HEIGHT;
}

export function getFeaturedSnapInterval(cardWidth: number) {
  return cardWidth + CAMPAIGN_CARD_GAP;
}
