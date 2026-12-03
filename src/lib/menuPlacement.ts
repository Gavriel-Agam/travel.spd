// Where a dropdown opens: under its control, or above it near the bottom of the screen.

/** Gap between the control and the menu. */
const GAP = 6;

/**
 * Where a menu opens: under its control, or above it when there isn't room
 * below (a control near the bottom of the screen) and there is more room
 * above. `maxHeight` keeps it on screen either way (it scrolls inside).
 */
export function menuPlacement(p: { anchorY: number; anchorH: number; menuH: number; winH: number; insetTop?: number; insetBottom?: number; margin?: number }) {
  const margin = p.margin ?? 16;
  const below = p.winH - (p.anchorY + p.anchorH) - GAP - margin - (p.insetBottom ?? 0);
  const above = p.anchorY - GAP - margin - (p.insetTop ?? 0);
  const up = p.menuH > below && above > below;
  return up
    ? { up: true as const, bottom: p.winH - p.anchorY + GAP, maxHeight: Math.max(120, above) }
    : { up: false as const, top: p.anchorY + p.anchorH + GAP, maxHeight: Math.max(120, below) };
}
