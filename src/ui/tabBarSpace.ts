import { createContext, useContext } from 'react';

/** Height of the floating tab bar pill. */
export const TAB_BAR_H = 72;
/** Smallest gap between the pill and the bottom edge of the screen. */
export const TAB_BAR_GAP = 6;

/**
 * Distance from the bottom edge to the pill: close to the edge, reaching only
 * half into the iPhone's home-indicator area (the indicator still has room).
 */
export function tabBarBottom(safeBottom: number): number {
  return Math.max(Math.round(safeBottom / 2), TAB_BAR_GAP);
}

/**
 * How much of the bottom of a tab screen the floating tab bar covers (0 on
 * screens without it), so scroll content can end above it.
 */
export const TabBarSpace = createContext(0);
export const useTabBarSpace = () => useContext(TabBarSpace);
