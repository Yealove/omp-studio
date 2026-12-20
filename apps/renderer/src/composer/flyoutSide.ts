export type FlyoutSide = "left" | "right" | "over";

const EDGE = 8;
const GAP = 8;

/**
 * Pick the side that fits beside the parent menu. When neither side has room
 * (narrow windows and touch layouts), replace the parent menu in place.
 */
export function flyoutSide(rect: { left: number; right: number }, width: number, viewportWidth: number): FlyoutSide {
  if (rect.right + GAP + width <= viewportWidth - EDGE) return "right";
  if (rect.left - GAP - width >= EDGE) return "left";
  return "over";
}