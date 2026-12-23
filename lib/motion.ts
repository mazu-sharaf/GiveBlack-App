import { FadeIn, FadeInDown, FadeInRight, FadeInUp } from "react-native-reanimated";

export const MOTION = {
  duration: {
    fast: 280,
    normal: 380,
    slow: 480,
  },
  stagger: 45,
  maxStaggerIndex: 12,
} as const;

function capIndex(index: number) {
  return Math.min(Math.max(index, 0), MOTION.maxStaggerIndex);
}

/** List / grid item — slight rise + fade. */
export function itemEntering(index = 0) {
  return FadeInDown.delay(capIndex(index) * MOTION.stagger)
    .duration(MOTION.duration.normal)
    .springify()
    .damping(20)
    .stiffness(140);
}

/** Horizontal carousel card — slide in from the right. */
export function carouselItemEntering(index = 0) {
  return FadeInRight.delay(capIndex(index) * MOTION.stagger)
    .duration(MOTION.duration.normal)
    .springify()
    .damping(20)
    .stiffness(140);
}

/** Screen section block on scroll. */
export function sectionEntering(index = 0) {
  return FadeInUp.delay(capIndex(index) * (MOTION.stagger + 15))
    .duration(MOTION.duration.slow)
    .springify()
    .damping(22)
    .stiffness(120);
}

/** Full screen content after navigation push. */
export function screenEntering() {
  return FadeIn.duration(MOTION.duration.fast);
}

export function screenBodyEntering() {
  return FadeInDown.duration(MOTION.duration.normal).springify().damping(22).stiffness(130);
}
