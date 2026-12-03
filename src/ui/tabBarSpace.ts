import { createContext, useContext } from 'react';

/** Height of the floating tab bar pill. */
export const TAB_BAR_H = 64;
/** Gap between the pill and the bottom of the screen (above the safe area). */
export const TAB_BAR_GAP = 8;

/**
 * How much of the bottom of a tab screen the floating tab bar covers (0 on
 * screens without it), so scroll content can end above it.
 */
export const TabBarSpace = createContext(0);
export const useTabBarSpace = () => useContext(TabBarSpace);
