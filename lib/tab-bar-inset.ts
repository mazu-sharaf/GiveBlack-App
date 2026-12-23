import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Floating glass tab bar pill height. */
export const TAB_BAR_HEIGHT = 64;

const TAB_BAR_BOTTOM_MIN = 8;
const TAB_BAR_BOTTOM_EXTRA = 8;
const TAB_BAR_SCROLL_CLEARANCE = 28;

/** Bottom padding for tab ScrollViews so content clears the floating tab bar. */
export function useTabBarScrollPadding() {
  const insets = useSafeAreaInsets();
  return (
    TAB_BAR_HEIGHT +
    Math.max(insets.bottom, TAB_BAR_BOTTOM_MIN) +
    TAB_BAR_BOTTOM_EXTRA +
    TAB_BAR_SCROLL_CLEARANCE
  );
}
